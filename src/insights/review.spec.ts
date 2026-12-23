import { monthReview, ReviewTx, weeklyRecap } from './review';

const tx = (id: string, amount: number, categoryId: string, date = '2026-11-05') => ({
  id,
  amount,
  categoryId,
  date: new Date(`${date}T10:00:00Z`),
  merchant: id,
});
/** The old two-list shape, reviewed after the month has ended. */
const review = (current: ReviewTx[], previous: ReviewTx[], today = '2026-12-10') =>
  monthReview('2026-11', new Map([['2026-10', previous], ['2026-11', current]]), names, today);
const names = (id: string) => ({ food: 'Food', rent: 'Rent', income: 'Income', transfers: 'Transfers' })[id] ?? id;

describe('monthReview', () => {
  const current = [tx('salary', -100000, 'income'), tx('rent', 30000, 'rent'), tx('swiggy', 6000, 'food'), tx('atm', 5000, 'transfers')];
  const previous = [tx('salary', -100000, 'income', '2026-10-05'), tx('rent', 30000, 'rent', '2026-10-05'), tx('swiggy', 4000, 'food', '2026-10-05')];
  const r = review(current, previous);

  it('totals with transfers excluded', () => {
    expect(r.income).toBe(100000);
    expect(r.spent).toBe(36000);
    expect(r.net).toBe(64000);
    expect(r.savingsRate).toBe(64);
  });

  it('compares with last month', () => {
    expect(r.spentChangePct).toBe(6);
    expect(r.biggestUp?.categoryId).toBe('food');
    expect(r.biggestUp?.change).toBe(2000);
  });

  it('lists the largest purchases', () => {
    expect(r.biggest[0].merchant).toBe('rent');
    expect(r.biggest.find((b) => b.merchant === 'atm')).toBeUndefined();
  });
});

describe('monthReview days and trend', () => {
  it('compares a month in progress with the same days of last month', () => {
    const current = [tx('a', 1000, 'food', '2026-11-03')];
    const previous = [tx('b', 500, 'food', '2026-10-02'), tx('late', 9000, 'food', '2026-10-28')];
    const during = review(current, previous, '2026-11-10');
    expect(during).toMatchObject({ comparedWith: 'sameDays', previous: { spent: 500 }, spentChangePct: 100, daysElapsed: 10, dailyAverage: 100, noSpendDays: 9 });
    const after = review(current, previous);
    expect(after).toMatchObject({ comparedWith: 'fullMonth', previous: { spent: 9500 }, daysElapsed: 30, noSpendDays: 29 });
    // The trend always shows whole months.
    expect(during.trend).toEqual([{ month: '2026-10', spent: 9500, income: 0 }, { month: '2026-11', spent: 1000, income: 0 }]);
  });

  it('uses IST days, and counts splits in each category', () => {
    const early = { ...tx('early', 300, 'food'), date: new Date('2026-11-04T20:00:00Z') }; // 01:30 on the 5th
    const split = { ...tx('mart', 1000, 'food', '2026-11-06'), splits: [{ categoryId: 'food', amount: 400 }, { categoryId: 'rent.x', amount: 600 }] };
    const r = review([early, split], []);
    expect(r.daily[4]).toEqual({ day: 5, spent: 300 });
    expect(r.biggest[1].date).toBe('2026-11-05');
    expect(r.topCategories.map((c) => [c.categoryId, c.spent, c.share])).toEqual([['food', 700, 54], ['rent', 600, 46]]);
    expect(r.daily).toHaveLength(30);
  });

  it('counts only transactions that are in the totals', () => {
    const off = { ...tx('ravi', -2000, 'income'), isCountedAsSpend: false };
    const r = review([tx('a', 100, 'food'), tx('atm', 500, 'transfers'), off], []);
    expect(r.transactionCount).toBe(1);
    expect(r.income).toBe(0);
  });
});

describe('weeklyRecap', () => {
  it('summarises the week', () => {
    const r = weeklyRecap([tx('a', 1500, 'food'), tx('b', 500, 'rent')], [tx('c', 1000, 'food')], names);
    expect(r?.body).toBe('You spent ₹2,000 this week, 100% more than last week. Most went to Food (₹1,500).');
  });

  it('stays quiet when nothing was spent', () => {
    expect(weeklyRecap([], [], names)).toBeNull();
  });
});

describe('monthReview with business transactions', () => {
  it('leaves business-scope spend and revenue out of personal totals', () => {
    const current = [
      tx('salary', -100000, 'income'),
      tx('swiggy', 6000, 'food'),
      { ...tx('client', -40000, 'income'), scope: 'business' },
      { ...tx('office', 9000, 'shopping'), scope: 'business' },
    ];
    const r = review(current, []);
    expect(r.income).toBe(100000);
    expect(r.spent).toBe(6000);
    expect(r.biggest.map((b) => b.id)).toEqual(['swiggy']);
  });
});
