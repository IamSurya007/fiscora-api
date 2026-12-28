import { randomUUID } from 'crypto';
import { startApp, Evals, USERS } from './harness';

/** Made-up records of every kind for one user, through the public API. */
export async function seed(e: Evals, uid: string) {
  const u = e.as(uid);
  const ok = async (r: any) => {
    const res = await r;
    if (res.status >= 300)
      throw new Error(
        `${res.req.method} ${res.req.path}: ${res.status} ${JSON.stringify(res.body)}`,
      );
    return res.body;
  };
  await ok(u.get('/accounts'));
  const account = await ok(
    u
      .post('/accounts')
      .send({ name: 'HDFC Salary', type: 'bank', currentBalance: 5000 }),
  );
  const expense = await ok(
    u
      .post('/expenses')
      .send({
        amount: 100,
        category: 'Groceries',
        date: '2026-12-20T10:00:00+05:30',
        accountId: account.id,
        merchant: 'BigBasket',
      }),
  );
  const loan = await ok(
    u
      .post('/loans')
      .send({ type: 'TAKEN', name: 'Ravi', principal: 1000, total: 1000 }),
  );
  const investment = await ok(
    u.post('/investments').send({
      type: 'FD',
      name: 'SBI FD',
      monthlyAmount: 0,
      principal: 1000,
      maturityAmount: 1100,
      durationMonths: 12,
      startDate: '2026-01-01',
      maturityDate: '2027-01-01',
    }),
  );
  const party = await ok(
    u.post('/parties').send({ name: 'Sharma Stores', phone: '9876543210' }),
  );
  const entry = await ok(
    u
      .post(`/parties/${party.id}/entries`)
      .send({ date: '2026-12-01', amount: 500, direction: 'gave' }),
  );
  const invoice = await ok(
    u
      .post('/invoices')
      .send({
        partyId: party.id,
        date: '2026-12-02',
        items: [{ description: 'Rice', qty: 1, rate: 250 }],
      }),
  );
  await ok(
    u
      .put('/budgets/all')
      .send({ budgets: [{ category: 'groceries', limit: 5000 }] }),
  );
  await ok(u.put('/business-profile').send({ businessName: 'Asha Traders' }));
  await ok(u.put('/business-card').send({ name: 'Asha', theme: 'navy' }));
  await ok(
    u
      .put('/tax/profile')
      .send({
        regime: '44ADA',
        businessType: 'services',
        setAsidePercent: 20,
        gstRegistered: false,
      }),
  );
  const chat = (
    await e.db.query(
      `INSERT INTO chat_conversations (id, "userId", title, "lastMessageAt") VALUES ($1,$2,'Private plan',now()) RETURNING id`,
      [randomUUID(), uid],
    )
  )[0];
  await e.db.query(
    `INSERT INTO chat_messages (id, "conversationId", "userId", role, content) VALUES ($1,$2,$3,'user','secret question')`,
    [randomUUID(), chat.id, uid],
  );
  return { account, expense, loan, investment, party, entry, invoice, chat };
}

let e: Evals;
let a: Awaited<ReturnType<typeof seed>>;
beforeAll(async () => {
  e = await startApp();
  a = await seed(e, 'alice');
});
afterAll(() => e?.close());

/** Every route Express knows about, with parameters filled in. */
function routes(): { method: string; path: string }[] {
  const stack: any[] = (e.app.getHttpAdapter().getInstance() as any).router
    .stack;
  return stack
    .filter((l) => l.route)
    .flatMap((l) =>
      Object.keys(l.route.methods).map((method) => ({
        method,
        path: l.route.path as string,
      })),
    );
}
const PUBLIC = new Set([
  '/',
  '/health',
  '/privacy/contact',
  '/public/cards/:slug',
]);

describe('API-01 sign-in is required', () => {
  it('finds the routes', () => {
    expect(routes().length).toBeGreaterThan(60);
  });

  it.each(['no token', 'a bad token', 'an expired token'])(
    'refuses every private route with %s',
    async (kind) => {
      const failures: string[] = [];
      for (const { method, path } of routes()) {
        if (PUBLIC.has(path)) continue;
        let r = (e.anon() as any)[method](path.replace(/:\w+/g, '2026-12'));
        if (kind !== 'no token')
          r = r.set(
            'Authorization',
            `Bearer ${kind === 'a bad token' ? 'nope' : 'expired'}`,
          );
        const res = await r;
        const text = JSON.stringify(res.body);
        if (res.status !== 401 || /secret-detail|alice|Ravi/.test(text))
          failures.push(`${method} ${path} -> ${res.status} ${text}`);
      }
      expect(failures).toEqual([]);
    },
  );

  it('keeps only the known routes public', async () => {
    const open: string[] = [];
    for (const { method, path } of routes()) {
      const res = await (e.anon() as any)[method](path.replace(/:\w+/g, 'x'));
      if (res.status !== 401) open.push(path);
    }
    expect(open.filter((p) => !PUBLIC.has(p))).toEqual([]);
  });
});

describe('API-02 one user cannot reach another', () => {
  const targets = (): [string, string, object?][] => [
    ['get', `/expenses/${a.expense.id}`],
    ['patch', `/expenses/${a.expense.id}`, { amount: 1 }],
    ['delete', `/expenses/${a.expense.id}`],
    ['get', `/accounts/${a.account.id}`],
    ['patch', `/accounts/${a.account.id}`, { name: 'Mine now' }],
    ['delete', `/accounts/${a.account.id}`],
    ['get', `/loans/${a.loan.id}`],
    ['patch', `/loans/${a.loan.id}`, { name: 'Mine now' }],
    [
      'post',
      `/loans/${a.loan.id}/repayments`,
      { date: '2026-12-01', amount: 5 },
    ],
    ['delete', `/loans/${a.loan.id}`],
    ['get', `/investments/${a.investment.id}`],
    ['patch', `/investments/${a.investment.id}`, { name: 'Mine now' }],
    ['delete', `/investments/${a.investment.id}`],
    ['get', `/parties/${a.party.id}`],
    ['patch', `/parties/${a.party.id}`, { name: 'Mine now' }],
    ['get', `/parties/${a.party.id}/reminder`],
    ['get', `/parties/${a.party.id}/entries`],
    [
      'post',
      `/parties/${a.party.id}/entries`,
      { date: '2026-12-01', amount: 5, direction: 'got' },
    ],
    ['delete', `/parties/${a.party.id}/entries/${a.entry.id}`],
    ['delete', `/parties/${a.party.id}`],
    ['get', `/invoices/${a.invoice.id}`],
    ['patch', `/invoices/${a.invoice.id}/status`, { status: 'paid' }],
    ['delete', `/invoices/${a.invoice.id}`],
    [
      'post',
      '/invoices',
      {
        partyId: a.party.id,
        date: '2026-12-02',
        items: [{ description: 'x', qty: 1, rate: 1 }],
      },
    ],
    ['get', `/rag/conversations/${a.chat.id}/messages`],
    ['patch', `/rag/conversations/${a.chat.id}`, { title: 'Mine now' }],
    ['delete', `/rag/conversations/${a.chat.id}`],
    [
      'post',
      '/rag/ask',
      { question: 'What did I ask before?', conversationId: a.chat.id },
    ],
  ];

  it('answers 403 or 404 and changes nothing', async () => {
    const dump = async () =>
      JSON.stringify(
        await Promise.all(
          [
            'expenses',
            'accounts',
            'loans',
            'investments',
            'parties',
            'ledger_entries',
            'invoices',
            'chat_conversations',
            'chat_messages',
          ].map((t) =>
            e.db.query(
              `SELECT * FROM ${t} WHERE "userId" = 'alice' ORDER BY id`,
            ),
          ),
        ),
      );
    const before = await dump();
    const wrong: string[] = [];
    for (const [method, path, body] of targets()) {
      const res = await (e.as('bob') as any)[method](path).send(body);
      if (![403, 404].includes(res.status))
        wrong.push(`${method} ${path} -> ${res.status}`);
      if (
        /Ravi|BigBasket|Sharma|secret question/.test(JSON.stringify(res.body))
      )
        wrong.push(`${method} ${path} leaked`);
    }
    expect(wrong).toEqual([]);
    expect(await dump()).toBe(before);
  });

  it("does not list or search another user's records", async () => {
    const paths = [
      '/expenses?month=2026-12',
      '/expenses?q=BigBasket',
      `/expenses?month=2026-12&categoryId=groceries`,
      '/loans',
      '/investments',
      '/parties',
      '/invoices',
      `/invoices?partyId=${a.party.id}`,
      '/rag/conversations',
      '/bills/upcoming',
      '/sync/expense',
      '/sync/loan',
      '/users/me/export',
    ];
    for (const p of paths) {
      const res = await e.as('bob').get(p).expect(200);
      expect(JSON.stringify(res.body)).not.toMatch(
        /Ravi|BigBasket|Sharma|alice|secret question/,
      );
    }
  });

  it('cannot take over an account by choosing its id', async () => {
    const res = await e
      .as('bob')
      .post('/accounts')
      .send({ id: a.account.id, name: 'Mine now' })
      .expect(201);
    expect(res.body.id).not.toBe(a.account.id);
    expect(
      (await e.as('alice').get(`/accounts/${a.account.id}`).expect(200)).body
        .name,
    ).toBe('HDFC Salary');
  });
});

describe('API-61 and API-62 replies and unknown fields', () => {
  it('always answers errors with statusCode and message, and never with internals', async () => {
    const u = e.as('carol');
    const calls = [
      u.get('/expenses?month=nope'),
      u.post('/expenses').send({}),
      u.get('/expenses/none'),
      u.patch('/expenses/none').send({ amount: 5 }),
      u.get('/accounts/none'),
      u.post('/accounts').send({}),
      u.get('/loans/none'),
      u.post('/loans').send({}),
      u.get('/investments/none'),
      u.post('/investments').send({}),
      u.get('/budgets/nope'),
      u.put('/budgets/2026-12').send({ budgets: [{}] }),
      u.get('/budgets/2026-13/status'),
      u.get('/parties/none'),
      u.post('/parties').send({}),
      u.post('/parties').send({ name: 'x', phone: '12' }),
      u.get('/invoices/none'),
      u.post('/invoices').send({}),
      u.get('/business/pnl?month=nope'),
      u.get('/tax/summary?fy=nope'),
      u.put('/tax/profile').send({ regime: 'x' }),
      u.get('/insights/month-review?month=x'),
      u.post('/rag/ask').send({}),
      u.get('/rag/conversations/not-a-uuid/messages'),
      u.post('/sync/nope/batch').send({ operations: [] }),
      u.get('/sync/nope'),
      u.post('/sheets/connect').send({}),
      u.post('/users/me').send({}),
      u.put('/business-card').send({ email: 'x' }),
      u.get('/no-such-route'),
      u.post('/users/me/consent').send({}),
      u.get('/categories/none'),
      e.anon().get('/public/cards/none'),
      u
        .post('/expenses')
        .set('Content-Type', 'application/json')
        .send('{"amount":'),
    ];
    const bad: string[] = [];
    for (const c of calls) {
      const res = await c;
      const text = JSON.stringify(res.body);
      const shaped =
        res.status >= 400 &&
        res.status < 500 &&
        res.body.statusCode === res.status &&
        !!res.body.message;
      if (
        !shaped ||
        /select |insert |typeorm|node_modules|at \w+ \(|Bearer|\.ts:/i.test(
          text,
        )
      ) {
        bad.push(
          `${(res as any).req.method} ${(res as any).req.path} -> ${res.status} ${text}`,
        );
      }
    }
    expect(bad).toEqual([]);
  });

  it('ignores unknown fields, including the owner', async () => {
    const evil = {
      userId: 'bob',
      id: 'chosen',
      isAdmin: true,
      version: 99,
      isDeleted: true,
    };
    const x = await e
      .as('alice')
      .post('/expenses')
      .send({
        ...evil,
        amount: 7,
        category: 'Groceries',
        date: '2026-11-01T10:00:00+05:30',
      })
      .expect(201);
    expect(x.body).toMatchObject({
      userId: 'alice',
      version: 1,
      isDeleted: false,
    });
    expect(x.body.id).not.toBe('chosen');
    const y = await e
      .as('alice')
      .patch(`/expenses/${x.body.id}`)
      .send(evil)
      .expect(200);
    expect(y.body).toMatchObject({
      userId: 'alice',
      isDeleted: false,
      id: x.body.id,
    });
    for (const [path, body] of [
      ['/loans', { type: 'TAKEN', name: 'L', principal: 1, total: 1 }],
      ['/parties', { name: 'P' }],
    ] as const) {
      const r = await e
        .as('alice')
        .post(path)
        .send({ ...evil, ...body })
        .expect(201);
      expect(r.body.userId).toBe('alice');
      expect(r.body.id).not.toBe('chosen');
    }
    expect((await e.as('bob').get('/loans')).body).toEqual([]);
  });

  it('never sends stored credentials back', async () => {
    await e.db.query(
      `UPDATE users SET "sheetsToken" = 'enc-secret', "fcmToken" = 'device-secret' WHERE id = 'alice'`,
    );
    const u = e.as('alice');
    const replies = [
      await u.get('/users/me'),
      await u
        .post('/users/me')
        .send({ name: 'Alice', email: 'alice@example.com' }),
      await u.post('/users/me/consent').send({ version: '1', isAdult: true }),
      await u.get('/users/me/export'),
      await u.get('/sheets/status'),
    ];
    for (const r of replies)
      expect(JSON.stringify(r.body)).not.toMatch(/enc-secret|device-secret/);
    const fcm = await u
      .patch('/users/me/fcm')
      .send({ fcmToken: 'new-device-secret' })
      .expect(200);
    expect(JSON.stringify(fcm.body)).not.toMatch(/enc-secret/);
  });
});

describe('API-63 export and delete', () => {
  it('exports every record type, then leaves nothing behind', async () => {
    const c = await seed(e, 'carol');
    const out = (await e.as('carol').get('/users/me/export').expect(200)).body;
    for (const key of [
      'accounts',
      'expenses',
      'budgets',
      'loans',
      'investments',
      'customers',
      'customerEntries',
      'invoices',
      'taxProfiles',
    ]) {
      expect([key, out[key].length > 0]).toEqual([key, true]);
    }
    expect(out.businessProfile.businessName).toBe('Asha Traders');
    expect(out.businessCard).toBeTruthy();
    expect(JSON.stringify(out)).toContain('secret question');
    expect(JSON.stringify(out)).not.toMatch(/sheetsToken|fcmToken/);
    expect(out.expenses[0].id).toBe(c.expense.id);

    await e.as('carol').delete('/users/me').expect(200);
    const tables: { table_name: string }[] = await e.db.query(
      `SELECT table_name FROM information_schema.columns WHERE column_name = 'userId' AND table_schema = 'public'`,
    );
    expect(tables.length).toBeGreaterThan(12);
    for (const { table_name } of tables) {
      const [{ n }] = await e.db.query(
        `SELECT count(*)::int AS n FROM "${table_name}" WHERE "userId" = 'carol'`,
      );
      expect([table_name, n]).toEqual([table_name, 0]);
    }
    expect(await e.db.query(`SELECT id FROM users WHERE id = 'carol'`)).toEqual(
      [],
    );
    expect((await e.as('alice').get('/loans')).body.length).toBeGreaterThan(0);
  });
});

describe('API-60 rate limit', () => {
  it('answers 429 after 100 requests in a minute, then recovers', async () => {
    const t = await startApp({ throttle: true });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 103; i++)
        codes.push((await t.as('alice').get('/loans')).status);
      expect(codes.slice(0, 100).every((c) => c === 200)).toBe(true);
      expect(codes.slice(100)).toEqual([429, 429, 429]);
      const blocked = await t.as('alice').get('/loans');
      expect(blocked.body).toMatchObject({
        statusCode: 429,
        message: expect.any(String),
      });
      // The limiter keeps its own timers, so wait out the real minute.
      await new Promise((r) => setTimeout(r, 61_000));
      await t.as('alice').get('/loans').expect(200);
    } finally {
      await t.close();
    }
  }, 120_000);
});

describe('API-01 database down', () => {
  it('answers 5xx, not 401, when the database is gone', async () => {
    const t = await startApp();
    await t.as(USERS[0]).get('/loans').expect(200);
    const pool = (t.db.driver as any).master;
    pool.connect = (cb?: any) =>
      cb
        ? cb(new Error('connect ECONNREFUSED'))
        : Promise.reject(new Error('connect ECONNREFUSED'));
    const res = await t.as(USERS[0]).get('/loans');
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(JSON.stringify(res.body)).not.toContain('ECONNREFUSED');
    await t.close().catch(() => {});
  });
});
