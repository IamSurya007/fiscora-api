import { Injectable, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Account } from '../../database/entities/account.entity';
import { Loan } from '../../database/entities/loan.entity';
import { Investment } from '../../database/entities/investment.entity';
import { LoanStatus, LoanType, InvestmentType } from '../../database/enums';
import { ExpensesService } from '../../expenses/expenses.service';
import { LoansService } from '../../loans/loans.service';
import { InvestmentsService } from '../../investments/investments.service';
import { istDateOf, istMonthOf } from '../../utils/ledger';
import { outstanding, nextDueRow } from '../../loans/emi';

/** Max items listed per section; the rest are summarised in one line. */
export const MAX_ITEMS_PER_SECTION = 25;
/** Days of day-by-day spending given to the assistant. */
export const DAILY_SPEND_DAYS = 31;
/** Individual purchases are listed for this many of the most recent days. */
export const PURCHASE_DAYS = 7;
const MAX_PURCHASES = 50;

const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
/**
 * Names and notes come from shops, banks and imports. Keep each one short, on
 * its own line and without the marks that separate the parts of the prompt, so
 * text inside a name cannot pass for a new section or a question.
 */
const plain = (text: string | null | undefined, max = 60) =>
  (text ?? '').replace(/[\s<>[\]{}|:=]+/g, ' ').trim().slice(0, max);
/** IST calendar day: users are in India, the server runs in UTC. */
const day = (d: Date | string | null | undefined) => (d ? istDateOf(d) : null);
const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole IST calendar days from [from] to [to]. */
function daysBetween(from: Date, to: Date): number {
  return Math.round((Date.parse(istDateOf(to)) - Date.parse(istDateOf(from))) / DAY_MS);
}

/** "YYYY-MM" of the IST month [back] months before the one containing [now]. */
function istMonthBefore(now: Date, back: number): string {
  const [y, m] = istMonthOf(now).split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 - back, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Whole months from [start] to [now], counting the start month as the first installment. */
export function installmentsPaid(start: Date, now: Date, durationMonths: number): number {
  if (now < start) return 0;
  const months = (now.getFullYear() - start.getFullYear()) * 12 + (now.getMonth() - start.getMonth()) + (now.getDate() >= start.getDate() ? 1 : 0);
  return Math.max(0, Math.min(durationMonths || months, months));
}

export function describeLoan(loan: Loan, index: number, now: Date): string {
  const direction = loan.type === LoanType.TAKEN ? 'borrowed — you owe' : 'lent — owed to you';
  const parts = [
    `L${index}. ${plain(loan.name)} (${direction})`,
    `principal ${inr(loan.principal)}`,
    `total to repay ${inr(loan.total)}`,
  ];
  // What is left after logged repayments; quoting the full total after the
  // user had repaid most of it was wrong.
  const left = Math.max(0, outstanding(loan as any));
  if (left !== (loan.total || loan.principal)) parts.push(`still outstanding ${inr(left)}`);
  if (loan.isEmi && loan.emiAmount) {
    parts.push(`EMI ${inr(loan.emiAmount)}/month${loan.tenureMonths ? ` for ${loan.tenureMonths} months` : ''}`);
    const next = nextDueRow(loan as any);
    if (next) {
      const d = daysBetween(now, new Date(`${next.dueDate}T12:00:00+05:30`));
      parts.push(`next EMI ${next.dueDate} (${d < 0 ? `${-d} days overdue` : d === 0 ? 'due today' : `due in ${d} days`})`);
    }
  }
  if (loan.interestRate) parts.push(`interest ${loan.interestRate}% p.a.`);
  if (loan.repaymentDate) {
    const due = new Date(loan.repaymentDate);
    const d = daysBetween(now, due);
    const when = d < 0 ? `${-d} days overdue` : d === 0 ? 'due today' : `due in ${d} days`;
    parts.push(`repayment date ${day(due)} (${when})`);
  } else {
    parts.push('no repayment date set');
  }
  parts.push(`status ${loan.status}`);
  if (loan.notes) parts.push(`notes: "${plain(loan.notes, 120)}"`);
  return `- ${parts.join('; ')}`;
}

export function describeInvestment(inv: Investment, index: number, now: Date): string {
  const start = new Date(inv.startDate);
  const maturity = new Date(inv.maturityDate);
  const parts = [`I${index}. ${plain(inv.name)} (${inv.type}${inv.institution ? `, ${plain(inv.institution)}` : ''})`];

  const recurring = inv.type === InvestmentType.RD || inv.type === InvestmentType.SIP;
  if (recurring && inv.monthlyAmount > 0) {
    const paid = installmentsPaid(start, now, inv.durationMonths);
    parts.push(`${inr(inv.monthlyAmount)}/month for ${inv.durationMonths} months`);
    parts.push(`${paid} installments so far ≈ ${inr(paid * inv.monthlyAmount)} invested`);
    parts.push(`total planned ${inr(inv.monthlyAmount * inv.durationMonths)}`);
  } else {
    parts.push(`invested ${inr(inv.principal)}`);
  }
  if (inv.interestRate) parts.push(`rate ${inv.interestRate}% p.a.`);
  parts.push(`expected maturity value ${inr(inv.maturityAmount)}`);
  parts.push(`started ${day(start)}`);

  const d = daysBetween(now, maturity);
  if (d < 0) {
    parts.push(`matured on ${day(maturity)}`);
  } else {
    const months = Math.round(d / 30.44);
    parts.push(`matures ${day(maturity)} (${months >= 1 ? `~${months} months` : `${d} days`} left)`);
  }
  return `- ${parts.join('; ')}`;
}

/**
 * Builds the "[User Live Personal Financial Records]" block of the prompt from
 * live database state: spending by category, and every loan, investment and
 * account individually so the assistant can answer about a specific one.
 */
@Injectable()
export class PersonalContextService {
  constructor(
    private readonly expensesService: ExpensesService,
    @InjectRepository(Account)
    private readonly accountRepo: Repository<Account>,
    @Optional() private readonly loansService?: LoansService,
    @Optional() private readonly investmentsService?: InvestmentsService,
  ) {}

  async build(userId: string, now = new Date()): Promise<string> {
    const [expenses, daily, loans, investments, accounts] = await Promise.all([
      this.expensesSection(userId, now).catch(() => ''),
      this.dailySpendSection(userId, now).catch(() => ''),
      this.loansSection(userId, now).catch(() => ''),
      this.investmentsSection(userId, now).catch(() => ''),
      this.accountsSection(userId).catch(() => ''),
    ]);
    return [
      '[User Live Personal Financial Records from PostgreSQL Database]',
      `Today is ${day(now)}.`,
      expenses,
      daily,
      loans,
      investments,
      accounts,
    ]
      .filter(Boolean)
      .join('\n');
  }

  private async expensesSection(userId: string, now: Date): Promise<string> {
    // Current IST month (partial) plus the three before it.
    const months = [0, 1, 2, 3].map((i) => istMonthBefore(now, i));
    const currentMonth = months[0];
    const summaries = (
      await Promise.all(months.map((m) => this.expensesService.getSummary(userId, m).catch(() => null)))
    ).filter((s): s is NonNullable<typeof s> => s !== null && (s.totalExpenses > 0 || s.totalIncome > 0));

    if (summaries.length === 0) {
      return 'Income & Expenses: No transactions recorded yet.';
    }

    // Averages use completed months only: mixing in a few days of the
    // current month dragged the "monthly average" far below reality.
    const complete = summaries.filter((s) => s.month !== currentMonth);
    const avgOf = (pick: (s: (typeof summaries)[number]) => number) =>
      complete.reduce((t, s) => t + pick(s), 0) / Math.max(1, complete.length);
    const lines = summaries.map((s) => {
      const top = (s.byCategory || [])
        .slice(0, 5)
        .map((c) => {
          const subs = (c.subcategories || [])
            .slice(0, 3)
            .map((sc) => `${plain(sc.subcategory)} ${inr(sc.total)}`)
            .join(', ');
          return `${plain(c.category)}: ${inr(c.total)}${subs ? ` (${subs})` : ''}`;
        })
        .join('; ');
      const label = s.month === currentMonth ? `${s.month} (month to date, up to ${day(now)})` : s.month;
      return `- ${label}: Spend ${inr(s.totalExpenses)}, Income ${inr(s.totalIncome)} (Top spend categories: ${top || 'None'})`;
    });
    return [
      'Income & Expenses (transfers between own accounts and card bill payments are excluded):',
      complete.length
        ? `- Average over the last ${complete.length} completed month(s): spend ${inr(avgOf((s) => s.totalExpenses))}/month, income ${inr(avgOf((s) => s.totalIncome))}/month`
        : '- No completed month on record yet; only the current month has data.',
      '- Monthly Breakdowns:',
      ...lines,
    ].join('\n');
  }

  /**
   * Spending per day with a running total, so "how much in the last N days"
   * is read off one line instead of being added up by the model.
   */
  private async dailySpendSection(userId: string, now: Date): Promise<string> {
    const days = await this.expensesService.getDailySpend(userId, DAILY_SPEND_DAYS, now);
    let running = 0;
    const lines = days.map((d, i) => {
      running += d.total;
      const n = i + 1;
      return `- ${d.date}${i === 0 ? ' (today)' : ''}: spent ${inr(d.total)}; last ${n} day${n > 1 ? 's' : ''} total ${inr(running)}`;
    });
    const purchases = days.slice(0, PURCHASE_DAYS).flatMap((d) =>
      d.items.map((e) => {
        const merchant = plain(e.merchant);
        return `- ${d.date}: ${inr(e.amount)} ${plain(e.category)}${merchant ? ` at ${merchant}` : ''}`;
      }),
    );
    const out = [
      `Daily Spending, last ${days.length} days (newest first; "last N days" includes today):`,
      ...lines,
    ];
    if (purchases.length > 0) {
      out.push(`Individual purchases, last ${PURCHASE_DAYS} days:`, ...purchases.slice(0, MAX_PURCHASES));
      if (purchases.length > MAX_PURCHASES) {
        out.push(`- …and ${purchases.length - MAX_PURCHASES} more purchases not listed.`);
      }
    }
    return out.join('\n');
  }

  private async loansSection(userId: string, now: Date): Promise<string> {
    if (!this.loansService) return '';
    const all = await this.loansService.findAll(userId);
    const open = all.filter((l) => l.status !== LoanStatus.PAID);
    const paid = all.length - open.length;

    if (all.length === 0) return 'Loans: No loans recorded.';

    const left = (l: Loan) => Math.max(0, outstanding(l as any));
    const owed = open.filter((l) => l.type === LoanType.TAKEN).reduce((s, l) => s + left(l), 0);
    const receivable = open.filter((l) => l.type === LoanType.GIVEN).reduce((s, l) => s + left(l), 0);

    // Soonest (or most overdue) repayment first; undated loans last.
    const sorted = [...open].sort((a, b) => {
      const ad = a.repaymentDate ? new Date(a.repaymentDate).getTime() : Infinity;
      const bd = b.repaymentDate ? new Date(b.repaymentDate).getTime() : Infinity;
      return ad - bd;
    });
    const listed = sorted.slice(0, MAX_ITEMS_PER_SECTION);

    const lines = [
      'Loans & Debt Position:',
      `- Total you owe (loans taken): ${inr(owed)}`,
      `- Total owed to you (loans given): ${inr(receivable)}`,
      `- Net position: ${inr(receivable - owed)}`,
      `- ${open.length} open loan(s), ${paid} fully paid.`,
      'Individual open loans:',
      ...listed.map((l, i) => describeLoan(l, i + 1, now)),
    ];
    if (sorted.length > listed.length) {
      lines.push(`- …and ${sorted.length - listed.length} more open loans not listed.`);
    }
    return lines.join('\n');
  }

  private async investmentsSection(userId: string, now: Date): Promise<string> {
    if (!this.investmentsService) return '';
    const all = await this.investmentsService.findAll(userId);
    if (all.length === 0) return 'Investments: No investments recorded.';

    const sorted = [...all].sort(
      (a, b) => new Date(a.maturityDate).getTime() - new Date(b.maturityDate).getTime(),
    );
    const listed = sorted.slice(0, MAX_ITEMS_PER_SECTION);
    const totalInvested = all.reduce((s, i) => s + i.principal, 0);
    const totalMaturity = all.reduce((s, i) => s + i.maturityAmount, 0);

    const lines = [
      'Investments Summary:',
      `- Total Invested: ${inr(totalInvested)}`,
      `- Total Expected Maturity Value: ${inr(totalMaturity)}`,
      'Individual investments:',
      ...listed.map((inv, i) => describeInvestment(inv, i + 1, now)),
    ];
    if (sorted.length > listed.length) {
      lines.push(`- …and ${sorted.length - listed.length} more investments not listed.`);
    }
    return lines.join('\n');
  }

  private async accountsSection(userId: string): Promise<string> {
    const accounts = await this.accountRepo.find({ where: { userId, isDeleted: false } });
    if (accounts.length === 0) return '';
    const lines = accounts.slice(0, MAX_ITEMS_PER_SECTION).map((a) => {
      const last4 = a.accountNumberLast4 && a.accountNumberLast4 !== '0000' ? ` ••${a.accountNumberLast4}` : '';
      const limit = a.type === 'credit_card' && a.creditLimit ? `, credit limit ${inr(a.creditLimit)}` : '';
      // A card's balance is money owed, not money the user has.
      if (a.type === 'credit_card') {
        return `- ${plain(a.name)}${last4} (credit card): outstanding owed ${inr(a.currentBalance)}${limit}`;
      }
      return `- ${plain(a.name)}${last4} (${a.type}): balance ${inr(a.currentBalance)}`;
    });
    return ['Accounts (as tracked in the app; credit card amounts are debt, not available money):', ...lines].join('\n');
  }
}
