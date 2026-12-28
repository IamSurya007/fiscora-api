import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThanOrEqual, Repository } from 'typeorm';
import { Account } from '../database/entities/account.entity';
import { Expense } from '../database/entities/expense.entity';
import { Loan } from '../database/entities/loan.entity';
import { AccountType, LoanStatus, LoanType } from '../database/enums';
import { nextDueRow, outstanding } from '../loans/emi';
import { istDateOf } from '../utils/ledger';
import { recomputeBalances } from '../accounts/account-balance';
import { detectRecurring, nextDueForDay } from './recurring';

export interface UpcomingBill {
  kind: 'recurring' | 'card' | 'loan';
  name: string;
  amount: number;
  dueDate: string; // YYYY-MM-DD
  cadence?: string;
  categoryId?: string | null;
  accountId?: string;
  loanId?: string;
  /** Loans only: 'in' when someone owes the user. */
  direction?: 'in' | 'out';
  /** True when the due date has passed. */
  overdue?: boolean;
}

const iso = (d: Date) => d.toISOString().substring(0, 10);

/**
 * The same moment with its IST calendar date in the UTC fields, which is what
 * the date maths in recurring.ts reads. At 02:00 IST it is still yesterday in UTC.
 */
const ist = (d: Date) => new Date(d.getTime() + 330 * 60 * 1000);

@Injectable()
export class BillsService {
  constructor(
    @InjectRepository(Expense) private readonly expenses: Repository<Expense>,
    @InjectRepository(Account) private readonly accounts: Repository<Account>,
    @InjectRepository(Loan) private readonly loans: Repository<Loan>,
  ) {}

  /** Recurring payments seen in the last 15 months. */
  async recurring(userId: string, now = new Date()) {
    const since = new Date(now.getTime() - 460 * 24 * 60 * 60 * 1000);
    const txs = await this.expenses.find({
      where: { userId, isDeleted: false, date: MoreThanOrEqual(since) },
      select: { id: true, date: true, amount: true, merchant: true, categoryId: true, transferAccountId: true },
    });
    return detectRecurring(txs.map((t) => ({ ...t, date: ist(t.date) })), ist(now));
  }

  /** Everything due in the next [days] days, and loans already overdue: subscriptions, card bills and loan dues. */
  async upcoming(userId: string, days = 45, now = new Date()): Promise<UpcomingBill[]> {
    const horizon = iso(ist(new Date(now.getTime() + days * 24 * 60 * 60 * 1000)));
    const today = iso(ist(now));
    const out: UpcomingBill[] = [];

    for (const r of await this.recurring(userId, now)) {
      if (r.nextDueDate <= horizon) {
        out.push({
          kind: 'recurring',
          name: r.merchant,
          amount: r.lastAmount,
          dueDate: r.nextDueDate,
          cadence: r.cadence,
          categoryId: r.categoryId,
        });
      }
    }

    await recomputeBalances(this.accounts, this.expenses, userId);
    const cards = await this.accounts.find({ where: { userId, isDeleted: false, type: AccountType.CREDIT_CARD } });
    for (const c of cards) {
      if (!c.dueDay || c.currentBalance <= 0) continue;
      const due = iso(nextDueForDay(c.dueDay, ist(now)));
      if (due <= horizon) {
        out.push({ kind: 'card', name: c.name, amount: c.currentBalance, dueDate: due, accountId: c.clientId ?? c.id });
      }
    }

    const loans = await this.loans.find({ where: { userId, isDeleted: false } });
    for (const l of loans) {
      const left = outstanding(l);
      if (l.status === LoanStatus.PAID || left <= 0) continue;
      // An EMI loan asks for its next unpaid instalment, others for what is left.
      const emi = nextDueRow(l);
      const dueDate = emi?.dueDate ?? (l.repaymentDate ? istDateOf(l.repaymentDate) : null);
      if (!dueDate || dueDate > horizon) continue;
      out.push({
        kind: 'loan',
        name: l.name,
        amount: emi?.emi ?? left,
        dueDate,
        loanId: l.id,
        direction: l.type === LoanType.GIVEN ? 'in' : 'out',
        overdue: dueDate < today,
      });
    }

    return out.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  }
}
