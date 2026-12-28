import { describeInvestment, describeLoan, installmentsPaid, PersonalContextService } from './personal-context.service';
import { ExpensesService } from '../../expenses/expenses.service';
import { InvestmentType, LoanStatus, LoanType } from '../../database/enums';

const now = new Date(2026, 8, 30, 12); // 30 Sep 2026, local time

describe('personal context formatting', () => {
  it('describes a loan with every stored detail and days to repayment', () => {
    const line = describeLoan(
      {
        name: 'HDFC Personal Loan',
        type: LoanType.TAKEN,
        principal: 200000,
        total: 236000,
        interestRate: 11.5,
        repaymentDate: new Date(2026, 9, 10, 12),
        status: LoanStatus.ACTIVE,
        notes: 'EMI on 5th',
      } as any,
      1,
      now,
    );
    expect(line).toContain('L1. HDFC Personal Loan (borrowed — you owe)');
    expect(line).toContain('principal ₹2,00,000');
    expect(line).toContain('total to repay ₹2,36,000');
    expect(line).toContain('interest 11.5% p.a.');
    expect(line).toContain('due in 10 days');
    expect(line).toContain('status ACTIVE');
    expect(line).toContain('notes: "EMI on 5th"');
  });

  it('marks overdue loans and loans without a date', () => {
    const overdue = describeLoan(
      { name: 'Ravi', type: LoanType.GIVEN, principal: 5000, total: 5000, interestRate: 0, repaymentDate: new Date(2026, 8, 25, 12), status: LoanStatus.OVERDUE, notes: null } as any,
      2,
      now,
    );
    expect(overdue).toContain('lent — owed to you');
    expect(overdue).toContain('5 days overdue');
    expect(overdue).not.toContain('interest');

    const undated = describeLoan(
      { name: 'Mom', type: LoanType.TAKEN, principal: 1000, total: 1000, interestRate: 0, repaymentDate: null, status: LoanStatus.ACTIVE, notes: null } as any,
      3,
      now,
    );
    expect(undated).toContain('no repayment date set');
  });

  it('counts RD installments paid so far', () => {
    expect(installmentsPaid(new Date(2026, 0, 5), now, 24)).toBe(9); // Jan..Sep
    expect(installmentsPaid(new Date(2026, 8, 30), now, 24)).toBe(1);
    expect(installmentsPaid(new Date(2027, 0, 1), now, 24)).toBe(0);
    expect(installmentsPaid(new Date(2020, 0, 1), now, 12)).toBe(12); // capped at duration
  });

  it('describes a recurring investment with amount invested so far and time to maturity', () => {
    const line = describeInvestment(
      {
        name: 'SBI RD',
        type: InvestmentType.RD,
        institution: 'SBI',
        monthlyAmount: 5000,
        principal: 120000,
        maturityAmount: 128900,
        durationMonths: 24,
        interestRate: 6.8,
        startDate: new Date(2026, 0, 5),
        maturityDate: new Date(2028, 0, 5),
      } as any,
      1,
      now,
    );
    expect(line).toContain('I1. SBI RD (RD, SBI)');
    expect(line).toContain('₹5,000/month for 24 months');
    expect(line).toContain('9 installments so far ≈ ₹45,000 invested');
    expect(line).toContain('rate 6.8% p.a.');
    expect(line).toContain('expected maturity value ₹1,28,900');
    expect(line).toMatch(/matures 2028-01-0\d \(~15 months left\)/);
  });

  it('describes a lump-sum investment and a matured one', () => {
    const line = describeInvestment(
      {
        name: 'HDFC FD', type: InvestmentType.FD, institution: null, monthlyAmount: 0, principal: 100000,
        maturityAmount: 107000, durationMonths: 12, interestRate: 0,
        startDate: new Date(2025, 0, 1), maturityDate: new Date(2026, 0, 1),
      } as any,
      2,
      now,
    );
    expect(line).toContain('invested ₹1,00,000');
    expect(line).toContain('matured on');
  });
});

describe('personal context figures', () => {
  it('shows what is still outstanding after repayments', () => {
    const line = describeLoan(
      { name: 'Car', type: LoanType.TAKEN, principal: 500000, total: 500000, interestRate: 0, repaymentDate: null,
        status: LoanStatus.ACTIVE, notes: null, repayments: [{ id: 'r1', date: '2026-08-01', amount: 300000 }] } as any,
      1,
      now,
    );
    expect(line).toContain('still outstanding ₹2,00,000');
  });

  it('averages completed months only and labels the current month as partial, in IST', async () => {
    const summary = (month: string, spend: number, income: number) =>
      ({ month, totalExpenses: spend, totalIncome: income, byCategory: [] });
    const data: Record<string, any> = {
      '2026-12': summary('2026-12', 4000, 0),
      '2026-11': summary('2026-11', 40000, 90000),
      '2026-10': summary('2026-10', 38000, 90000),
    };
    const service = new PersonalContextService(
      { getSummary: async (_: string, m: string) => data[m] ?? summary(m, 0, 0) } as any,
      { find: async () => [{ name: 'HDFC Card', type: 'credit_card', currentBalance: 30000, creditLimit: 100000, accountNumberLast4: '1234' }] } as any,
    );
    // 1 Dec 2026, 02:00 IST is still 30 Nov in UTC.
    const text = await service.build('u1', new Date('2026-11-30T20:30:00Z'));
    expect(text).toContain('Today is 2026-12-01.');
    expect(text).toContain('2026-12 (month to date');
    expect(text).toContain('Average over the last 2 completed month(s): spend ₹39,000/month, income ₹90,000/month');
    expect(text).toContain('outstanding owed ₹30,000');
  });
});

describe('spending over the last few days', () => {
  // 28 Dec 2026, 02:00 IST is still 27 Dec in UTC.
  const at = new Date('2026-12-27T20:30:00Z');
  const row = (date: string, amount: number, extra = {}) => ({
    date: new Date(date), amount, categoryId: 'food', merchant: 'Cafe', isCountedAsSpend: true, scope: 'personal', ...extra,
  });
  const rows = [
    row('2026-12-27T19:00:00Z', 100), // 28 Dec 00:30 IST
    row('2026-12-27T10:00:00Z', 200),
    row('2026-12-26T10:00:00Z', 300),
    row('2026-12-25T10:00:00Z', 400),
    row('2026-12-26T11:00:00Z', 5000, { categoryId: 'transfers' }),
    row('2026-12-26T12:00:00Z', 6000, { scope: 'business' }),
    row('2026-12-26T13:00:00Z', -7000), // credit
  ];
  const find = jest.fn(async () => rows);
  const expenses = new ExpensesService(
    { find } as any, {} as any, {} as any, {} as any,
    { namesForUser: async () => ({ name: () => 'Food' }) } as any,
  );

  it('gives exact totals for the last 3 and 4 days, counting personal spend only', async () => {
    const service = new PersonalContextService(expenses, { find: async () => [] } as any);
    const text = await service.build('u1', at);
    expect(text).toContain('2026-12-28 (today): spent ₹100; last 1 day total ₹100');
    expect(text).toContain('2026-12-26: spent ₹300; last 3 days total ₹600');
    expect(text).toContain('2026-12-25: spent ₹400; last 4 days total ₹1,000');
    expect(text).toContain('- 2026-12-27: ₹200 Food at Cafe');
    expect(text).not.toContain('₹5,000');
  });

  it('queries whole IST days and includes days without spending', async () => {
    find.mockClear();
    const days = await expenses.getDailySpend('u1', 5, at);
    expect(days.map((d) => d.total)).toEqual([100, 200, 300, 400, 0]);
    const range = (find.mock.calls as any)[0][0].where.date.value;
    expect(range.map((d: Date) => d.toISOString())).toEqual(['2026-12-23T18:30:00.000Z', '2026-12-28T18:29:59.999Z']);
  });
});
