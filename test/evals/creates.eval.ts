import { randomUUID } from 'crypto';
import { Evals, startApp } from './harness';

let e: Evals;
beforeAll(async () => {
  e = await startApp();
});
afterAll(() => e?.close());

const day = '2026-12-05T10:00:00+05:30';
const count = async (table: string, uid: string) =>
  (
    await e.db.query(
      `SELECT count(*)::int AS n FROM ${table} WHERE "userId" = $1`,
      [uid],
    )
  )[0].n as number;

type Case = {
  table: string;
  path: (uid: string) => Promise<string>;
  body: object;
};
const party = async (uid: string) =>
  (await e.as(uid).post('/parties').send({ name: 'P' }).expect(201)).body
    .id as string;
const cases: Record<string, Case> = {
  expense: {
    table: 'expenses',
    path: async () => '/expenses',
    body: { amount: 10, category: 'Groceries', date: day },
  },
  loan: {
    table: 'loans',
    path: async () => '/loans',
    body: { type: 'TAKEN', name: 'L', principal: 5, total: 5 },
  },
  investment: {
    table: 'investments',
    path: async () => '/investments',
    body: {
      type: 'FD',
      name: 'F',
      monthlyAmount: 0,
      principal: 5,
      maturityAmount: 6,
      durationMonths: 1,
      startDate: day,
      maturityDate: day,
    },
  },
  account: {
    table: 'accounts',
    path: async () => '/accounts',
    body: { name: 'Bank', currentBalance: 10 },
  },
  customer: {
    table: 'parties',
    path: async () => '/parties',
    body: { name: 'Sharma' },
  },
  'customer entry': {
    table: 'ledger_entries',
    path: async (u) => `/parties/${await party(u)}/entries`,
    body: { date: '2026-12-05', amount: 5, direction: 'gave' },
  },
};

describe.each(Object.entries(cases))('API-20 %s', (_name, c) => {
  it('sent again after a lost reply is one record with the same id', async () => {
    const path = await c.path('alice');
    const before = await count(c.table, 'alice');
    const body = { ...c.body, clientId: randomUUID() };
    const first = await e.as('alice').post(path).send(body).expect(201);
    const again = await e.as('alice').post(path).send(body).expect(201);
    expect(again.body.id).toBe(first.body.id);
    expect(first.body.clientId).toBe(body.clientId);
    // Creating an expense also creates the default account; that is not a repeat.
    expect(await count(c.table, 'alice')).toBe(before + 1);
  });

  it('sent ten times at once is one record with one id', async () => {
    const path = await c.path('bob');
    const before = await count(c.table, 'bob');
    const body = { ...c.body, clientId: randomUUID() };
    const replies = await Promise.all(
      Array.from({ length: 10 }, () => e.as('bob').post(path).send(body)),
    );
    expect(replies.map((r) => r.status)).toEqual(Array(10).fill(201));
    expect(new Set(replies.map((r) => r.body.id)).size).toBe(1);
    expect(await count(c.table, 'bob')).toBe(before + 1);
  });

  it('keeps two users with the same client id apart', async () => {
    const clientId = randomUUID();
    const a = await e
      .as('alice')
      .post(await c.path('alice'))
      .send({ ...c.body, clientId })
      .expect(201);
    const b = await e
      .as('bob')
      .post(await c.path('bob'))
      .send({ ...c.body, clientId })
      .expect(201);
    expect(b.body.id).not.toBe(a.body.id);
    expect([a.body.userId, b.body.userId]).toEqual(['alice', 'bob']);
  });

  it('still makes two records when an older app sends no client id', async () => {
    const path = await c.path('alice');
    const [x, y] = [
      await e.as('alice').post(path).send(c.body).expect(201),
      await e.as('alice').post(path).send(c.body).expect(201),
    ];
    expect(x.body.id).not.toBe(y.body.id);
  });

  it('refuses a client id that is not a plain id', async () => {
    const path = await c.path('alice');
    for (const clientId of [
      '',
      'short',
      'x'.repeat(65),
      5,
      "a'; DROP TABLE expenses; --",
      { $ne: 1 },
    ]) {
      await e
        .as('alice')
        .post(path)
        .send({ ...c.body, clientId })
        .expect(400);
    }
  });
});

describe('API-20 invoice', () => {
  it('is one invoice, one number and one ledger entry, in turn and at once', async () => {
    const partyId = await party('alice');
    const body = {
      partyId,
      date: '2026-12-05',
      items: [{ description: 'Rice', qty: 2, rate: 50 }],
      clientId: randomUUID(),
    };
    const first = await e.as('alice').post('/invoices').send(body).expect(201);
    const replies = await Promise.all(
      Array.from({ length: 6 }, () =>
        e.as('alice').post('/invoices').send(body),
      ),
    );
    for (const r of replies)
      expect([r.status, r.body.id, r.body.number, r.body.totals.total]).toEqual(
        [201, first.body.id, first.body.number, 100],
      );
    expect(
      (await e.as('alice').get(`/invoices?partyId=${partyId}`)).body,
    ).toHaveLength(1);
    expect((await e.as('alice').get(`/parties/${partyId}`)).body.balance).toBe(
      100,
    );
  });

  it('gives different invoices made at once different numbers', async () => {
    const partyId = await party('bob');
    const replies = await Promise.all(
      Array.from({ length: 6 }, () =>
        e
          .as('bob')
          .post('/invoices')
          .send({
            partyId,
            date: '2026-12-05',
            items: [{ description: 'x', qty: 1, rate: 1 }],
            clientId: randomUUID(),
          }),
      ),
    );
    expect(replies.map((r) => r.status)).toEqual(Array(6).fill(201));
    expect(new Set(replies.map((r) => r.body.number)).size).toBe(6);
  });
});

it('marking an invoice paid several times at once records one payment', async () => {
  const partyId = await party('alice');
  const inv = (
    await e
      .as('alice')
      .post('/invoices')
      .send({
        partyId,
        date: '2026-12-05',
        items: [{ description: 'x', qty: 1, rate: 80 }],
      })
      .expect(201)
  ).body;
  const replies = await Promise.all(
    Array.from({ length: 5 }, () =>
      e
        .as('alice')
        .patch(`/invoices/${inv.id}/status`)
        .send({ status: 'paid' }),
    ),
  );
  expect(replies.map((r) => [r.status, r.body.status])).toEqual(
    Array(5).fill([200, 'paid']),
  );
  expect((await e.as('alice').get(`/parties/${partyId}`)).body.balance).toBe(0);
});

it('a recurring deposit at 0% matures at what was paid in', async () => {
  const c = cases.investment;
  const r = await e
    .as('alice')
    .post('/investments')
    .send({
      ...c.body,
      type: 'RD',
      monthlyAmount: 500,
      durationMonths: 12,
      interestRate: 0,
      maturityAmount: undefined,
    })
    .expect(201);
  expect(r.body.maturityAmount).toBe(6000);
});

describe('API-20 repayment', () => {
  it('is logged once, in turn and at once', async () => {
    const l = (
      await e
        .as('alice')
        .post('/loans')
        .send({ type: 'TAKEN', name: 'L', principal: 100, total: 100 })
        .expect(201)
    ).body;
    const body = { id: randomUUID(), date: '2026-12-05', amount: 40 };
    const replies = [
      await e.as('alice').post(`/loans/${l.id}/repayments`).send(body),
    ];
    replies.push(
      ...(await Promise.all(
        Array.from({ length: 6 }, () =>
          e.as('alice').post(`/loans/${l.id}/repayments`).send(body),
        ),
      )),
    );
    for (const r of replies)
      expect([r.status, r.body.id, r.body.repayments.length]).toEqual([
        201,
        l.id,
        1,
      ]);
    const loan = (await e.as('alice').get(`/loans/${l.id}`)).body;
    expect(loan.repayments).toEqual([
      { id: body.id, date: '2026-12-05', amount: 40, note: null },
    ]);
    expect(loan.version).toBe(2);
  });

  it('keeps every one of several different repayments made at once', async () => {
    const l = (
      await e
        .as('alice')
        .post('/loans')
        .send({ type: 'TAKEN', name: 'L', principal: 100, total: 100 })
        .expect(201)
    ).body;
    await Promise.all(
      [10, 20, 30].map((amount) =>
        e
          .as('alice')
          .post(`/loans/${l.id}/repayments`)
          .send({ date: '2026-12-05', amount })
          .expect(201),
      ),
    );
    const loan = (await e.as('alice').get(`/loans/${l.id}`)).body;
    expect(loan.repayments.map((r: any) => r.amount).sort()).toEqual([
      10, 20, 30,
    ]);
  });
});

it('a new user can open several pages at once', async () => {
  const u = e.as('carol');
  const replies = await Promise.all([
    u.get('/accounts'),
    u.get('/accounts'),
    u.get('/expenses/summary'),
    u.get('/loans'),
    u.get('/networth'),
    u.post('/expenses').send({ amount: 1, category: 'Groceries', date: day }),
    u.post('/expenses').send({ amount: 2, category: 'Groceries', date: day }),
  ]);
  expect(replies.map((r) => r.status)).toEqual([
    200, 200, 200, 200, 200, 201, 201,
  ]);
  expect((await u.get('/accounts')).body).toHaveLength(1);
});
