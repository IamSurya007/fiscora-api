import { at, Evals, realClock, startApp } from './harness';

let e: Evals;
beforeAll(async () => {
  e = await startApp();
});
afterEach(realClock);
afterAll(() => e?.close());

const spend = (uid: string, amount: number, date: string, extra: object = {}) =>
  e
    .as(uid)
    .post('/expenses')
    .send({ amount, category: 'Groceries', date, ...extra })
    .expect(201)
    .then((r) => r.body);
const summary = (uid: string, month: string) =>
  e
    .as(uid)
    .get(`/expenses/summary?month=${month}`)
    .expect(200)
    .then((r) => r.body);

describe('API-03 amounts', () => {
  const day = '2026-12-05T10:00:00+05:30';
  it.each([0, -1, 'abc', null, 0.001, '12', {}, []])(
    'refuses %j when creating',
    async (bad) => {
      const u = e.as('alice');
      const party = (await u.post('/parties').send({ name: 'P' })).body.id;
      const fd = {
        type: 'FD',
        name: 'F',
        monthlyAmount: 0,
        principal: 1,
        durationMonths: 1,
        maturityAmount: 1,
        startDate: day,
        maturityDate: day,
      };
      const tries: [string, object][] = [
        ['/expenses', { amount: bad, category: 'Groceries', date: day }],
        ['/loans', { type: 'TAKEN', name: 'x', principal: bad, total: 5 }],
        ['/loans', { type: 'TAKEN', name: 'x', principal: 5, total: bad }],
        [
          `/parties/${party}/entries`,
          { amount: bad, date: '2026-12-05', direction: 'gave' },
        ],
        [
          '/invoices',
          {
            partyId: party,
            date: '2026-12-05',
            items: [{ description: 'x', qty: 1, rate: bad }],
          },
        ],
        // An investment may be 0 (nothing paid in yet), so only the others are checked.
        ...(bad === 0 || bad === 0.001
          ? []
          : ([['/investments', { ...fd, principal: bad }]] as [
              string,
              object,
            ][])),
      ];
      const wrong: string[] = [];
      for (const [path, body] of tries) {
        const r = await u.post(path).send(body);
        if (r.status !== 400)
          wrong.push(`${path} ${JSON.stringify(body)} -> ${r.status}`);
      }
      expect(wrong).toEqual([]);
    },
  );

  it.each([0, -1, 'abc', null, 0.001])(
    'refuses %j when editing',
    async (bad) => {
      const u = e.as('alice');
      const x = await spend('alice', 50, day);
      const loan = (
        await u
          .post('/loans')
          .send({ type: 'TAKEN', name: 'x', principal: 5, total: 5 })
      ).body;
      const inv = (
        await u
          .post('/investments')
          .send({
            type: 'FD',
            name: 'F',
            monthlyAmount: 0,
            principal: 5,
            durationMonths: 1,
            maturityAmount: 5,
            startDate: day,
            maturityDate: day,
          })
      ).body;
      await u.patch(`/expenses/${x.id}`).send({ amount: bad }).expect(400);
      await u.patch(`/loans/${loan.id}`).send({ principal: bad }).expect(400);
      await u.patch(`/loans/${loan.id}`).send({ total: bad }).expect(400);
      await u
        .post(`/loans/${loan.id}/repayments`)
        .send({ amount: bad, date: '2026-12-05' })
        .expect(400);
      if (bad !== 0 && bad !== 0.001)
        await u
          .patch(`/investments/${inv.id}`)
          .send({ principal: bad })
          .expect(400);
      expect((await u.get(`/expenses/${x.id}`)).body.amount).toBe(50);
      expect((await u.get(`/loans/${loan.id}`)).body).toMatchObject({
        principal: 5,
        total: 5,
      });
    },
  );

  it('never stores NaN, whichever way it is sent', async () => {
    const r = await e
      .as('alice')
      .post('/sync/expense/batch')
      .send({
        operations: [
          {
            clientId: 'nan-1',
            operationType: 'CREATE',
            clientVersion: 1,
            payload: { amount: 'abc', category: 'Groceries', date: day },
          },
        ],
      })
      .expect(201);
    expect(r.body[0].status).toBe('rejected');
    const rows = await e.db.query(
      `SELECT count(*)::int AS n FROM expenses WHERE amount = 'NaN'`,
    );
    expect(rows[0].n).toBe(0);
  });
});

describe('API-04 adding money up', () => {
  it('adds ₹0.10 ten times to exactly ₹1', async () => {
    for (let i = 0; i < 10; i++)
      await spend('bob', 0.1, '2026-09-05T10:00:00+05:30');
    const s = await summary('bob', '2026-09');
    expect(s.totalExpenses).toBe(1);
    expect(s.balance).toBe(-1);
    expect(s.byCategory[0].total).toBe(1);
    const b = await e.as('bob').get('/budgets/2026-09/status').expect(200);
    expect(b.body.budgets).toEqual([]);
    await e
      .as('bob')
      .put('/budgets/2026-09')
      .send({ budgets: [{ category: 'groceries', limit: 1 }] })
      .expect(200);
    const [line] = (await e.as('bob').get('/budgets/2026-09/status')).body
      .budgets;
    expect(line).toMatchObject({ spent: 1, remaining: 0, percentUsed: 100 });
    const accounts = (await e.as('bob').get('/accounts')).body;
    expect(accounts[0].currentBalance).toBe(-1);
  });

  it('keeps the paise in totals above ₹100 crore', async () => {
    await spend('bob', 999999999.99, '2026-08-05T10:00:00+05:30');
    await spend('bob', 999999999.99, '2026-08-05T10:00:00+05:30');
    await spend('bob', 0.03, '2026-08-05T10:00:00+05:30');
    const s = await summary('bob', '2026-08');
    expect(s.totalExpenses).toBe(2000000000.01);
    const u = e.as('bob');
    for (let i = 0; i < 3; i++)
      await u
        .post('/loans')
        .send({ type: 'TAKEN', name: 'x', principal: 0.1, total: 0.1 })
        .expect(201);
    expect((await u.get('/loans/summary')).body.totalOwed).toBe(0.3);
  });
});

describe('API-10 month edges in IST', () => {
  it('puts 31 Dec 23:59:59 in December and 1 Jan 00:00:00 in January everywhere', async () => {
    at('2027-01-02T10:00:00');
    const u = e.as('carol');
    await u
      .put('/budgets/all')
      .send({ budgets: [{ category: 'groceries', limit: 5000 }] })
      .expect(200);
    await spend('carol', 11, '2026-12-31T23:59:59+05:30', {
      merchant: 'Old Year',
    });
    await spend('carol', 22, '2027-01-01T00:00:00+05:30', {
      merchant: 'New Year',
    });
    for (const [month, amount, merchant] of [
      ['2026-12', 11, 'Old Year'],
      ['2027-01', 22, 'New Year'],
    ] as const) {
      const list = (await u.get(`/expenses?month=${month}`).expect(200)).body;
      expect(list.map((x: any) => x.merchant)).toEqual([merchant]);
      expect((await summary('carol', month)).totalExpenses).toBe(amount);
      const budgets = (await u.get(`/budgets/${month}/status`).expect(200)).body
        .budgets;
      expect(budgets[0].spent).toBe(amount);
      const review = (
        await u.get(`/insights/month-review?month=${month}`).expect(200)
      ).body;
      expect(review.spent).toBe(amount);
      expect(review.daily.find((d: any) => d.spent > 0).day).toBe(
        month === '2026-12' ? 31 : 1,
      );
    }
  });
});

describe('API-14 financial year edges', () => {
  it.each([
    ['2027-03-31T23:59:00', '2026-27'],
    ['2027-04-01T00:01:00', '2027-28'],
  ])('at %s IST the year is %s', async (now, fy) => {
    at(now);
    expect((await e.as('alice').get('/tax/summary').expect(200)).body.fy).toBe(
      fy,
    );
  });
});

describe('API-15 months that are not months', () => {
  it.each(['2026-13', '2026-00', 'abc', '%20', ''])(
    'refuses "%s" everywhere',
    async (m) => {
      const u = e.as('alice');
      const calls: [string, any][] = [
        [`/expenses?month=${m}`, u.get(`/expenses?month=${m}`)],
        [`/expenses/summary?month=${m}`, u.get(`/expenses/summary?month=${m}`)],
        [
          `/insights/month-review?month=${m}`,
          u.get(`/insights/month-review?month=${m}`),
        ],
        [`/business/pnl?month=${m}`, u.get(`/business/pnl?month=${m}`)],
        [
          `/business/pnl?from=${m}&to=2026-12`,
          u.get(`/business/pnl?from=${m}&to=2026-12`),
        ],
        [`/tax/summary?fy=${m}`, u.get(`/tax/summary?fy=${m}`)],
        ...(m === ''
          ? []
          : ([
              [`/budgets/${m}`, u.get(`/budgets/${m}`)],
              [`/budgets/${m}/status`, u.get(`/budgets/${m}/status`)],
              [
                `PUT /budgets/${m}`,
                u.put(`/budgets/${m}`).send({ budgets: [] }),
              ],
              [
                `PATCH /budgets/${m}/groceries`,
                u.patch(`/budgets/${m}/groceries`).send({ limit: 1 }),
              ],
            ] as [string, any][])),
      ];
      const wrong: string[] = [];
      for (const [name, c] of calls) {
        const r = await c;
        if (r.status !== 400) wrong.push(`${name} -> ${r.status}`);
      }
      expect(wrong).toEqual([]);
    },
  );

  it('still uses the current month when none is sent', async () => {
    at('2027-01-01T00:10:00');
    expect(
      (await e.as('alice').get('/expenses/summary').expect(200)).body.month,
    ).toBe('2027-01');
  });
});

describe('API-40 every total agrees', () => {
  it('handles a transfer, split, spread, business, not counted and refund in one month', async () => {
    at('2026-12-28T10:00:00');
    const u = e.as('bob');
    const m = '2026-12';
    const d = `${m}-10T10:00:00+05:30`;
    const card = (
      await u
        .post('/accounts')
        .send({ name: 'Card', type: 'credit_card' })
        .expect(201)
    ).body;
    await u
      .put('/budgets/2026-12')
      .send({
        budgets: [
          { category: 'groceries', limit: 9000 },
          { category: 'shopping', limit: 9000 },
        ],
      })
      .expect(200);
    const post = (b: object) =>
      u
        .post('/expenses')
        .send({ category: 'Groceries', categoryId: 'groceries', date: d, ...b })
        .expect(201);
    await post({ amount: 1000 });
    await post({
      amount: 300,
      splits: [
        { categoryId: 'groceries', amount: 100 },
        { categoryId: 'shopping', amount: 200 },
      ],
    });
    await post({ amount: 1200, spreadMonths: 12 });
    await post({ amount: 5000, scope: 'business' });
    await post({ amount: 700, isCountedAsSpend: false });
    await post({ amount: 2000, transferAccountId: card.id });
    await post({
      amount: 150,
      isCredit: true,
      category: 'Refund',
      categoryId: 'income',
    });

    const s = await summary('bob', m);
    expect(s).toMatchObject({
      totalExpenses: 2500,
      totalIncome: 150,
      balance: -2350,
    });
    const review = (await u.get(`/insights/month-review?month=${m}`)).body;
    expect(review).toMatchObject({ spent: 2500, income: 150, net: -2350 });
    const status = (await u.get(`/budgets/${m}/status`)).body;
    const by = Object.fromEntries(
      status.budgets.map((b: any) => [b.categoryId, b.spent]),
    );
    // Budgets spread the ₹1,200 over 12 months and split the ₹300; nothing else differs.
    expect(by).toEqual({ groceries: 1000 + 100 + 100, shopping: 200 });
    const pnl = (await u.get(`/business/pnl?month=${m}`)).body;
    expect(pnl.expenses).toBe(5000);
  });
});

describe('API-41 balances', () => {
  it('is right after each create, edit, move, delete and change of type', async () => {
    const u = e.as('alice');
    const mk = (name: string, type: string, currentBalance: number) =>
      u
        .post('/accounts')
        .send({ name, type, currentBalance })
        .expect(201)
        .then((r) => r.body);
    const bank = await mk('Bank', 'bank', 1000);
    const card = await mk('Card', 'credit_card', 0);
    const bal = async (id: string) =>
      (await u.get('/accounts')).body.find((x: any) => x.id === id)
        .currentBalance;
    const x = await spend('alice', 100.55, '2026-12-05T10:00:00+05:30', {
      accountId: bank.id,
    });
    expect(await bal(bank.id)).toBe(899.45);
    await u.patch(`/expenses/${x.id}`).send({ amount: 200 }).expect(200);
    expect(await bal(bank.id)).toBe(800);
    await u.patch(`/expenses/${x.id}`).send({ accountId: card.id }).expect(200);
    expect([await bal(bank.id), await bal(card.id)]).toEqual([1000, 200]);
    await u.patch(`/expenses/${x.id}`).send({ isCredit: true }).expect(200);
    expect(await bal(card.id)).toBe(-200);
    await u
      .patch(`/expenses/${x.id}`)
      .send({ isCredit: false, accountId: bank.id })
      .expect(200);
    // Changing bank to card flips how spending counts; the balance the user sees must stay.
    await u
      .patch(`/accounts/${bank.id}`)
      .send({ type: 'credit_card' })
      .expect(200);
    expect(await bal(bank.id)).toBe(800);
    await u.patch(`/accounts/${bank.id}`).send({ type: 'bank' }).expect(200);
    expect(await bal(bank.id)).toBe(800);
    await u.delete(`/expenses/${x.id}`).expect(200);
    expect(await bal(bank.id)).toBe(1000);
  });

  it('refuses to edit something that was deleted, and deleting twice is harmless', async () => {
    const u = e.as('alice');
    const x = await spend('alice', 10, '2026-12-05T10:00:00+05:30');
    await u.delete(`/expenses/${x.id}`).expect(200);
    await u.patch(`/expenses/${x.id}`).send({ amount: 99 }).expect(404);
    await u.get(`/expenses/${x.id}`).expect(404);
    await u.delete(`/expenses/${x.id}`).expect(200);
    const [row] = await e.db.query(
      'SELECT version, amount, "isDeleted" FROM expenses WHERE id = $1',
      [x.id],
    );
    expect(row).toEqual({ version: 2, amount: 10, isDeleted: true });
  });
});
