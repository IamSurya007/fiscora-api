import { randomUUID } from 'crypto';
import { Repository } from 'typeorm';
import { Account } from '../database/entities/account.entity';
import { AccountType } from '../database/enums';
import { lockUserRecords } from '../utils/create-once';
import { ownAccountId } from './account-id.util';

export const DEFAULT_ACCOUNT = 'default_bank';

const newAccount = (id: string, clientId: string, userId: string) => ({
  id,
  clientId,
  userId,
  name: 'Default Bank Account',
  type: AccountType.BANK,
  currentBalance: 0,
  // Without this the first transaction is taken for part of the opening balance.
  openingBalance: 0,
  creditLimit: 0,
  accountNumberLast4: '0000',
  colorValue: 4280962800,
  version: 1,
  isDeleted: false,
});

/** The user's default account, also when they removed it; made if they never had one. */
async function findOrCreate(
  repo: Repository<Account>,
  userId: string,
): Promise<Account> {
  const existing = await repo.find({
    where: [
      { id: DEFAULT_ACCOUNT, userId },
      { clientId: DEFAULT_ACCOUNT, userId },
    ],
  });
  if (existing.length) return existing.find((a) => !a.isDeleted) ?? existing[0];
  const id = await ownAccountId(repo, userId, DEFAULT_ACCOUNT);
  return repo.save(repo.create(newAccount(id, DEFAULT_ACCOUNT, userId)));
}

/**
 * The account every user starts with. A new user's first page asks for several
 * things at once, and each used to create its own copy, so look again under a
 * lock before creating it. A removed one is returned as it is: a second account
 * with the same client id would count the same transactions.
 */
export async function createDefaultAccount(
  accounts: Repository<Account>,
  userId: string,
): Promise<Account> {
  return accounts.manager.transaction(async (m) => {
    await lockUserRecords(m, userId, 'account');
    return findOrCreate(m.getRepository(Account), userId);
  });
}

/**
 * A live account for a transaction that names none. When the user removed the
 * default account it stays removed, and the transaction goes to their oldest
 * bank account, as on the phone, or else to a new account with its own ids.
 */
export async function accountForUnassigned(
  accounts: Repository<Account>,
  userId: string,
): Promise<Account> {
  return accounts.manager.transaction(async (m) => {
    await lockUserRecords(m, userId, 'account');
    const repo = m.getRepository(Account);
    const usual = await findOrCreate(repo, userId);
    if (!usual.isDeleted) return usual;
    const live = await repo.find({
      where: { userId, isDeleted: false },
      order: { createdAt: 'ASC' },
    });
    const main = live.find((a) => a.type !== AccountType.CREDIT_CARD);
    if (main) return main;
    const id = randomUUID();
    return repo.save(repo.create(newAccount(id, id, userId)));
  });
}
