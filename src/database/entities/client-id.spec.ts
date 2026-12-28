import { Account } from './account.entity';
import { Budget } from './budget.entity';
import { CategoryRule } from './category-rule.entity';
import { Expense } from './expense.entity';
import { Investment } from './investment.entity';
import { Loan } from './loan.entity';

describe('clientId of synced records', () => {
  it.each([Expense, Loan, Investment, Budget, Account, CategoryRule])(
    'a web-created %p gets one, so the mobile app does not skip it',
    (Entity) => {
      const record = new Entity();
      record.generateId();
      expect(record.id).toBeTruthy();
      expect(record.clientId).toBe(record.id);
    },
  );

  it('keeps the clientId a device sent', () => {
    const expense = Object.assign(new Expense(), { clientId: 'from-phone' });
    expense.generateId();
    expect(expense.clientId).toBe('from-phone');
    expect(expense.id).not.toBe('from-phone');
  });
});
