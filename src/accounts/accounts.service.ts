import { Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { And, EntityManager, FindOptionsWhere, In, LessThan, MoreThan, MoreThanOrEqual, Repository } from 'typeorm';
import { Account } from '../database/entities/account.entity';
import { CreateAccountDto } from './dto/create-account.dto';
import { UpdateAccountDto } from './dto/update-account.dto';
import { AccountType } from '../database/enums';
import { ownAccountId } from './account-id.util';
import { Expense } from '../database/entities/expense.entity';
import { createDefaultAccount } from './default-account';
import { createOnce } from '../utils/create-once';
import { openingForTarget, recomputeBalances } from './account-balance';

/**
 * Removing an account with its transactions deletes them one by one, and a
 * phone uploads those deletes in batches. Transactions deleted no longer than
 * this before the account's last change count as deleted along with it.
 */
export const DELETED_WITH_ACCOUNT_MS = 30 * 60 * 1000;

@Injectable()
export class AccountsService {
  constructor(
    @InjectRepository(Account)
    private readonly accountsRepository: Repository<Account>,
    @InjectRepository(Expense)
    private readonly expensesRepository: Repository<Expense>,
  ) {}

  async ensureDefaultAccount(userId: string): Promise<Account> {
    const account = await this.accountsRepository.findOne({
      where: [
        { id: 'default_bank', userId },
        { clientId: 'default_bank', userId },
      ],
    });

    return account ?? createDefaultAccount(this.accountsRepository, userId);
  }

  async validateAccountExists(userId: string, accountId: string): Promise<boolean> {
    const targetId = accountId || 'default_bank';
    const account = await this.accountsRepository.findOne({
      where: [
        { id: targetId, userId, isDeleted: false },
        { clientId: targetId, userId, isDeleted: false },
      ],
    });

    if (account) return true;

    if (targetId === 'default_bank') {
      await this.ensureDefaultAccount(userId);
      return true;
    }

    return false;
  }

  async create(userId: string, dto: CreateAccountDto): Promise<Account> {
    const id = await ownAccountId(this.accountsRepository, userId, dto.id);
    const account = this.accountsRepository.create({
      ...dto,
      id,
      userId,
      type: dto.type || AccountType.BANK,
      currentBalance: dto.currentBalance ?? 0,
      // A new account has no transactions yet, so its balance is its opening balance.
      openingBalance: dto.currentBalance ?? 0,
      creditLimit: dto.creditLimit ?? 0,
      accountNumberLast4: dto.accountNumberLast4 || null,
      colorValue: dto.colorValue ?? 4280962800,
      version: 1,
      isDeleted: false,
    });

    const { record } = await createOnce(this.accountsRepository, 'account', userId, dto.clientId, (m) => m.save(account));
    return record;
  }

  async findAll(userId: string): Promise<Account[]> {
    await this.ensureDefaultAccount(userId);
    await recomputeBalances(this.accountsRepository, this.expensesRepository, userId);
    return this.accountsRepository.find({
      where: { userId, isDeleted: false },
      order: { createdAt: 'ASC' },
    });
  }

  async findOne(userId: string, id: string): Promise<Account> {
    const account = await this.accountsRepository.findOne({ where: { id } });
    if (!account || account.isDeleted) {
      throw new NotFoundException('Account not found');
    }
    if (account.userId !== userId) {
      throw new ForbiddenException("You cannot access another user's account");
    }
    return account;
  }

  async update(userId: string, id: string, dto: UpdateAccountDto): Promise<Account> {
    const account = await this.findOne(userId, id);

    if (dto.name !== undefined) account.name = dto.name;
    const typeChanged = dto.type !== undefined && dto.type !== account.type;
    if (typeChanged || dto.currentBalance !== undefined) {
      // "Set balance to X" moves the opening balance; the balance stays derived.
      // A type change (bank <-> card) flips how transactions count, so keep the
      // balance the user sees by re-deriving the opening balance too.
      await recomputeBalances(this.accountsRepository, this.expensesRepository, userId);
      const fresh = await this.accountsRepository.findOne({ where: { id: account.id } });
      const target = dto.currentBalance ?? fresh?.currentBalance ?? account.currentBalance;
      if (dto.type !== undefined) account.type = dto.type;
      account.openingBalance = await openingForTarget(this.expensesRepository, userId, account, target);
      account.currentBalance = target;
    }
    if (dto.creditLimit !== undefined) account.creditLimit = dto.creditLimit;
    if (dto.accountNumberLast4 !== undefined) account.accountNumberLast4 = dto.accountNumberLast4;
    if (dto.statementDay !== undefined) account.statementDay = dto.statementDay;
    if (dto.dueDay !== undefined) account.dueDay = dto.dueDay;
    if (dto.ownership !== undefined) account.ownership = dto.ownership;
    if (dto.colorValue !== undefined) account.colorValue = dto.colorValue;

    account.version = (account.version || 1) + 1;
    account.updatedAt = new Date();

    return this.accountsRepository.save(account);
  }

  async remove(userId: string, id: string): Promise<void> {
    const account = await this.findOne(userId, id);
    account.isDeleted = true;
    account.version = (account.version || 1) + 1;
    account.updatedAt = new Date();
    await this.accountsRepository.save(account);
  }

  /** Removed accounts, with how many transactions a restore would bring back. */
  async findRemoved(userId: string) {
    const accounts = await this.accountsRepository.find({
      where: { userId, isDeleted: true },
      order: { updatedAt: 'DESC' },
    });
    return Promise.all(
      accounts.map(async (account) => ({
        id: account.id,
        clientId: account.clientId,
        name: account.name,
        type: account.type,
        removedAt: account.updatedAt,
        transactionCount: await this.expensesRepository.count({ where: this.deletedWith(account) }),
        recordedSince: await this.recordedSince(account),
      })),
    );
  }

  /**
   * Brings back a removed account and the transactions deleted along with it.
   * Versions and updatedAt move on so every device pulls the records again.
   * Restoring an account that is not removed changes nothing.
   */
  async restore(userId: string, id: string): Promise<{ account: Account; restoredTransactions: number }> {
    const restoredTransactions = await this.accountsRepository.manager.transaction(async (manager: EntityManager) => {
      // The same locks as sync, so a phone's upload can't interleave.
      // Transactions first: an upload of them may go on to create the default account.
      for (const type of ['expense', 'account']) {
        await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`sync:${userId}:${type}`]);
      }
      const accounts = manager.getRepository(Account);
      const account = await accounts.findOne({ where: { id, userId } });
      if (!account) throw new NotFoundException('Account not found');
      if (!account.isDeleted) return 0;

      const now = new Date();
      const bump = { isDeleted: false, updatedAt: now, version: () => '"version" + 1' };
      // All of them, also with another live account under the same client id:
      // once this one is off the removed list nobody could bring back the rest.
      const expenses = await manager.getRepository(Expense).update(this.deletedWith(account), bump);
      const twins = await this.liveTwins(accounts, account);
      if (twins.length) await this.separate(manager, account, twins, now);
      await accounts.update({ id: account.id, userId }, bump);
      return expenses.affected ?? 0;
    });
    await recomputeBalances(this.accountsRepository, this.expensesRepository, userId);
    return { account: await this.findOne(userId, id), restoredTransactions };
  }

  /**
   * Other live accounts that transactions on the removed [account] also match,
   * oldest first. Earlier versions made a second "default_bank" account after
   * the first was removed, or two at once; with both live, each would count
   * the same transactions.
   */
  private async liveTwins(accounts: Repository<Account>, account: Account): Promise<Account[]> {
    const ids = In(this.idsOf(account));
    const { userId } = account;
    const matches = await accounts.find({
      where: [
        { userId, isDeleted: false, clientId: ids },
        { userId, isDeleted: false, id: ids },
      ],
      order: { createdAt: 'ASC' },
    });
    return matches.filter((a) => a.id !== account.id);
  }

  /**
   * Gives accounts that share a client id one each, and shares their
   * transactions out by date: an account's are those made from when it was
   * created until the next one was. The removed account moves to its own id,
   * because phones already show a live one under the shared id, unless that
   * text is the removed account's own id: then the live ones move.
   */
  private async separate(manager: EntityManager, removed: Account, twins: Account[], now: Date) {
    const all = [removed, ...twins].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    const shared = In(this.idsOf(removed));
    const change = { updatedAt: now, version: () => '"version" + 1' };
    const expenses = manager.getRepository(Expense);
    const movers = twins.some((t) => this.idsOf(t).includes(removed.id)) ? twins : [removed];
    for (const mover of movers) {
      const at = all.indexOf(mover);
      const made = [
        ...(at > 0 ? [MoreThanOrEqual(mover.createdAt)] : []),
        ...(at < all.length - 1 ? [LessThan(all[at + 1].createdAt)] : []),
      ];
      const where = { userId: removed.userId, isDeleted: false, createdAt: And(...made) };
      await expenses.update({ ...where, accountId: shared }, { ...change, accountId: mover.id });
      await expenses.update({ ...where, transferAccountId: shared }, { ...change, transferAccountId: mover.id });
      await manager.getRepository(Account).update({ id: mover.id, userId: mover.userId }, { ...change, clientId: mover.id });
    }
  }

  /**
   * Transactions recorded after the account was removed, such as by a phone
   * that had not heard of it. They count as spending but are in no balance.
   */
  private async recordedSince(account: Account): Promise<number> {
    if ((await this.liveTwins(this.accountsRepository, account)).length) return 0;
    const where = { userId: account.userId, isDeleted: false, createdAt: MoreThan(account.updatedAt) };
    const ids = In(this.idsOf(account));
    return this.expensesRepository.count({ where: [{ ...where, accountId: ids }, { ...where, transferAccountId: ids }] });
  }

  private idsOf(account: Account): string[] {
    return [account.id, account.clientId].filter((x): x is string => !!x);
  }

  private deletedWith(account: Account): FindOptionsWhere<Expense> {
    return {
      userId: account.userId,
      isDeleted: true,
      accountId: In(this.idsOf(account)),
      updatedAt: MoreThanOrEqual(new Date(account.updatedAt.getTime() - DELETED_WITH_ACCOUNT_MS)),
    };
  }
}
