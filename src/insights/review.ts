import { isPersonalIncome, isPersonalSpend, istDateOf, LedgerEntry, SplitLine } from '../utils/ledger';

export interface ReviewTx extends LedgerEntry {
  id: string;
  date: Date;
  merchant?: string | null;
  note?: string | null;
  splits?: SplitLine[] | null;
}

/** Months in the review's trend, the reviewed month included. */
export const TREND_MONTHS = 6;

const round = (n: number) => Math.round(n * 100) / 100;
const pct = (now: number, before: number) => (before > 0 ? Math.round(((now - before) / before) * 100) : null);
const parentOf = (t: LedgerEntry) => (t.categoryId ?? 'misc').split('.')[0];

function totals(txs: ReviewTx[]) {
  const spent = txs.filter(isPersonalSpend).reduce((s, t) => s + t.amount, 0);
  const income = txs.filter(isPersonalIncome).reduce((s, t) => s - t.amount, 0);
  return { spent: round(spent), income: round(income) };
}

/** Spend per parent category; a split transaction counts in each of its categories. */
function byCategory(txs: ReviewTx[]) {
  const m = new Map<string, number>();
  const add = (id: string, amount: number) => m.set(id, (m.get(id) ?? 0) + amount);
  for (const t of txs.filter(isPersonalSpend)) {
    const lines = (t.splits ?? []).filter((l) => l?.amount > 0);
    const total = lines.reduce((s, l) => s + l.amount, 0);
    if (total <= 0) add(parentOf(t), t.amount);
    else for (const l of lines) add((l.categoryId || 'misc').split('.')[0], (t.amount * l.amount) / total);
  }
  return m;
}

/**
 * Month in review: totals against the month before, the categories that moved
 * most, spending per day, a six-month trend and the largest purchases. Uses the
 * same spend/income rules as the app.
 *
 * [byMonth] holds the transactions of the reviewed month and the months before
 * it, oldest first; [today] is the IST date. A month still in progress is
 * compared with the same days of the month before, not with all of it.
 */
export function monthReview(
  month: string,
  byMonth: Map<string, ReviewTx[]>,
  nameOf: (categoryId: string) => string,
  today: string,
) {
  const months = [...byMonth.keys()];
  const current = byMonth.get(month) ?? [];
  const lastMonth = byMonth.get(months[months.indexOf(month) - 1]) ?? [];

  const [y, m] = month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const inProgress = today.startsWith(month) && Number(today.slice(8)) < daysInMonth;
  const daysElapsed = inProgress ? Number(today.slice(8)) : daysInMonth;
  const dayOf = (t: ReviewTx) => Number(istDateOf(t.date).slice(8));
  const previous = inProgress ? lastMonth.filter((t) => dayOf(t) <= daysElapsed) : lastMonth;

  const now = totals(current);
  const before = totals(previous);
  const cats = byCategory(current);
  const prevCats = byCategory(previous);

  const categories = [...new Set([...cats.keys(), ...prevCats.keys()])]
    .map((id) => {
      const spent = round(cats.get(id) ?? 0);
      const prevSpent = round(prevCats.get(id) ?? 0);
      return {
        categoryId: id,
        name: nameOf(id),
        spent,
        prevSpent,
        change: round(spent - prevSpent),
        changePct: pct(spent, prevSpent),
        share: now.spent > 0 ? Math.round((spent / now.spent) * 100) : 0,
      };
    })
    .filter((c) => c.spent > 0 || c.prevSpent > 0)
    .sort((a, b) => b.spent - a.spent);

  const biggest = current
    .filter(isPersonalSpend)
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 5)
    .map((t) => ({
      id: t.id,
      date: istDateOf(t.date),
      amount: round(t.amount),
      merchant: t.merchant || t.note || nameOf(parentOf(t)),
      category: nameOf(parentOf(t)),
    }));

  const perDay = new Array<number>(daysInMonth).fill(0);
  for (const t of current.filter(isPersonalSpend)) perDay[dayOf(t) - 1] += t.amount;
  const daily = perDay.map((spent, i) => ({ day: i + 1, spent: round(spent) }));

  const net = round(now.income - now.spent);
  return {
    month,
    income: now.income,
    spent: now.spent,
    net,
    savingsRate: now.income > 0 ? Math.round((net / now.income) * 100) : null,
    previous: { income: before.income, spent: before.spent },
    /** 'sameDays': the first `daysElapsed` days of last month; 'fullMonth': all of it. */
    comparedWith: inProgress ? ('sameDays' as const) : ('fullMonth' as const),
    spentChangePct: pct(now.spent, before.spent),
    incomeChangePct: pct(now.income, before.income),
    daysInMonth,
    daysElapsed,
    dailyAverage: round(now.spent / daysElapsed),
    noSpendDays: daily.slice(0, daysElapsed).filter((d) => d.spent === 0).length,
    daily,
    trend: months.map((key) => ({ month: key, ...totals(byMonth.get(key) ?? []) })),
    topCategories: categories.filter((c) => c.spent > 0).slice(0, 8),
    biggestUp: [...categories].filter((c) => c.change > 0).sort((a, b) => b.change - a.change)[0] ?? null,
    biggestDown: [...categories].filter((c) => c.change < 0).sort((a, b) => a.change - b.change)[0] ?? null,
    biggest,
    /** Only what the totals count: no transfers, business or excluded entries. */
    transactionCount: current.filter((t) => isPersonalSpend(t) || isPersonalIncome(t)).length,
  };
}

/** One-line weekly recap for a push notification; null when nothing happened. */
export function weeklyRecap(thisWeek: ReviewTx[], lastWeek: ReviewTx[], nameOf: (id: string) => string) {
  const spent = totals(thisWeek).spent;
  if (spent <= 0) return null;
  const before = totals(lastWeek).spent;
  const cats = [...byCategory(thisWeek).entries()].sort((a, b) => b[1] - a[1]);
  const top = cats[0];
  const change = pct(spent, before);
  const fmt = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
  const trend = change === null ? '' : change === 0 ? ', same as last week' : `, ${Math.abs(change)}% ${change > 0 ? 'more' : 'less'} than last week`;
  return {
    spent,
    changePct: change,
    topCategory: top ? { name: nameOf(top[0]), spent: round(top[1]) } : null,
    title: 'Your week in Fiscora',
    body: `You spent ${fmt(spent)} this week${trend}.${top ? ` Most went to ${nameOf(top[0])} (${fmt(top[1])}).` : ''}`,
  };
}
