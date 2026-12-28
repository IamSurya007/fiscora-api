import { Repository } from 'typeorm';
import { Account } from '../database/entities/account.entity';
import { AccountType } from '../database/enums';
import { lockUserRecords } from '../utils/create-once';
import { ownAccountId } from './account-id.util';

/**
 * The account every user starts with. A new user's first page asks for several
 * things at once, and each used to create its own copy, so look again under a
 * lock before creating it.
 */
export async function createDefaultAccount(
  accounts: Repository<Account>,
  userId: string,
  opts: { mustBeLive?: boolean } = {},
): Promise<Account> {
  return accounts.manager.transaction(async (m) => {
    await lockUserRecords(m, userId, 'account');
    const repo = m.getRepository(Account);
    const live = opts.mustBeLive ? { isDeleted: false } : {};
    const existing = await repo.findOne({
      where: [
        { id: 'default_bank', userId, ...live },
        { clientId: 'default_bank', userId, ...live },
      ],
    });
    if (existing) return existing;
    return repo.save(
      repo.create({
        id: await ownAccountId(repo, userId, 'default_bank'),
        clientId: 'default_bank',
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
      }),
    );
  });
}
