import { NotFoundException } from '@nestjs/common';
import { Account } from '../database/entities/account.entity';
import { AccountsService, DELETED_WITH_ACCOUNT_MS } from './accounts.service';

describe('AccountsService.restore', () => {
  const removedAt = new Date('2026-12-28T16:00:00Z');

  function setup(account: any) {
    const accounts: any = {
      findOne: jest.fn().mockResolvedValue(account),
      find: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockImplementation(() => {
        account.isDeleted = false;
        return { affected: 1 };
      }),
    };
    const expenses: any = {
      update: jest.fn().mockResolvedValue({ affected: 3 }),
      find: jest.fn().mockResolvedValue([]),
    };
    const manager = {
      query: jest.fn(),
      getRepository: (e: unknown) => (e === Account ? accounts : expenses),
    };
    accounts.manager = { transaction: (fn: any) => fn(manager) };
    return { service: new AccountsService(accounts, expenses), accounts, expenses };
  }

  it('restores the account and only the transactions deleted along with it', async () => {
    const t = setup({ id: 'srv', clientId: 'sbi', userId: 'u1', isDeleted: true, updatedAt: removedAt });
    expect((await t.service.restore('u1', 'srv')).restoredTransactions).toBe(3);

    const [where, change] = t.expenses.update.mock.calls[0];
    expect(where).toMatchObject({ userId: 'u1', isDeleted: true });
    expect(where.accountId.value).toEqual(['srv', 'sbi']);
    expect(where.updatedAt.value.getTime()).toBe(removedAt.getTime() - DELETED_WITH_ACCOUNT_MS);
    expect(change.isDeleted).toBe(false);
    // Devices only take a record whose version has moved on.
    expect(change.version()).toBe('"version" + 1');
  });

  it('changes nothing when the account is not removed', async () => {
    const t = setup({ id: 'srv', clientId: 'sbi', userId: 'u1', isDeleted: false, updatedAt: removedAt });
    expect((await t.service.restore('u1', 'srv')).restoredTransactions).toBe(0);
    expect(t.accounts.update).not.toHaveBeenCalled();
    expect(t.expenses.update).not.toHaveBeenCalled();
  });

  it("does not find another user's account", async () => {
    const t = setup(null);
    await expect(t.service.restore('u2', 'srv')).rejects.toThrow(NotFoundException);
    expect(t.accounts.findOne).toHaveBeenCalledWith({ where: { id: 'srv', userId: 'u2' } });
  });
});
