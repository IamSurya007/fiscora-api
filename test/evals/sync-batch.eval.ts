import { request as httpRequest } from 'http';
import type { AddressInfo } from 'net';
import { PostgresQueryRunner } from 'typeorm/driver/postgres/PostgresQueryRunner';
import { Expense } from '../../src/database/entities/expense.entity';
import { SyncService } from '../../src/sync/sync.service';
import { Evals, startApp } from './harness';

let e: Evals;
let sync: SyncService;
beforeAll(async () => {
  e = await startApp();
  sync = e.app.get(SyncService);
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterAll(async () => {
  jest.restoreAllMocks();
  await e?.close();
});

type Op = {
  clientId: string;
  operationType: string;
  clientVersion: number;
  payload?: any;
};
const op = (
  clientId: string,
  operationType: string,
  clientVersion: number,
  payload?: object,
): Op => ({
  clientId,
  operationType,
  clientVersion,
  payload,
});
const day = '2026-12-05T04:30:00.000Z';
const tx = (over: object = {}) => ({
  amount: 100,
  category: 'Groceries',
  categoryId: 'groceries',
  date: day,
  merchant: 'M',
  accountId: 'default_bank',
  createdAt: day,
  ...over,
});
const cid = (n: number | string) => `client-${n}-0000`;
let users = 0;
const newUser = async () => {
  const uid = `user-batch${++users}`;
  await e.db.query(`INSERT INTO users (id, email, name) VALUES ($1, $1, $1)`, [
    uid,
  ]);
  return uid;
};
const push = async (uid: string, type: string, operations: Op[]) =>
  (await e.as(uid).post(`/sync/${type}/batch`).send({ operations }).expect(201))
    .body as any[];

/** Statements sent to Postgres while [fn] runs. */
async function count(fn: () => Promise<unknown>): Promise<number> {
  const spy = jest.spyOn(PostgresQueryRunner.prototype, 'query');
  try {
    await fn();
    return spy.mock.calls.length;
  } finally {
    spy.mockRestore();
  }
}

const TABLES: Record<string, string> = {
  expense: 'expenses',
  loan: 'loans',
  investment: 'investments',
  budget: 'budgets',
  category_rule: 'category_rules',
  account: 'accounts',
  category: 'categories',
};
/** Times filled in with "now" differ between any two runs. */
const timeless = (row: any) =>
  Object.fromEntries(
    Object.entries(row).map(([k, v]) => [
      k,
      v instanceof Date && Math.abs(v.getTime() - Date.now()) < 6 * 3600_000
        ? 'now'
        : v,
    ]),
  );
/** The user's rows without what differs between any two runs: ids and times of writing. */
const rows = async (uid: string, type: string) =>
  (
    await e.db.query(
      `SELECT * FROM ${TABLES[type]} WHERE "userId" = $1 ORDER BY "clientId", version`,
      [uid],
    )
  ).map(({ id: _i, userId: _u, updatedAt: _t, ...r }: any) =>
    timeless(r),
  ) as any[];
const plain = (reply: any) =>
  JSON.parse(
    JSON.stringify(reply, (k, v) =>
      ['serverId', 'serverUpdatedAt', 'id'].includes(k) ||
      (typeof v === 'string' &&
        /^\d{4}-.*T/.test(v) &&
        Math.abs(Date.parse(v) - Date.now()) < 6 * 3600_000)
        ? typeof v
        : v,
    ),
  );

/** A repeatable stream of operations with every awkward case in it. */
function mixed(type: string, n: number, seed: number): Op[] {
  let s = seed;
  const rnd = (k: number) => (s = (s * 1103515245 + 12345) % 2147483648) % k;
  const payload = (): any => {
    const v = rnd(5);
    const createdAt = day;
    switch (type) {
      case 'expense':
        return tx({
          amount: [100, -250.5, '75.25', 'abc', 0.1][v],
          date: ['2026-12-05T04:30:00Z', day, 'garbage', day, day][rnd(5)],
          note: ['', 'n', 'bad\u0000byte', null, 'm'][rnd(5)],
          accountId: [
            'default_bank',
            undefined,
            'no-such-account',
            'default_bank',
            'default_bank',
          ][rnd(5)],
          ...(v === 1 && { splits: [{ categoryId: 'food', amount: 5 }] }),
          ...(v === 2 && { splits: [], spreadMonths: 6, scope: 'business' }),
        });
      case 'loan':
        return {
          name: 'L',
          principal: [1, 2, 'x', 4, 5][v],
          total: 9,
          createdAt,
          repaymentDate: v ? '2027-01-01' : null,
          ...(v > 2 && {
            isEmi: true,
            emiAmount: '12.5',
            tenureMonths: 12,
            emiStartDate: '2026-01-31',
            repayments: [{ id: 'r', date: '2026-02-01', amount: v }],
          }),
        };
      case 'investment':
        return {
          type: 'SIP',
          name: 'I',
          monthlyAmount: v,
          principal: v,
          startDate: '2026-01-01',
          maturityDate: '2027-01-01',
          createdAt,
          ...(v > 2 && {
            currentValue: v === 3 ? null : 7,
            interestRate: '7.5',
          }),
        };
      case 'category_rule':
        return {
          merchant: `m${v}`,
          category: 'Groceries',
          createdAt,
          ...(v > 2 && { categoryId: 'food', subcategoryId: 'food.cafe' }),
        };
      case 'category':
        return {
          name: `c${v}`,
          color: '#112233',
          kind: 'expense',
          sortOrder: v,
          parentId: v ? null : 'food',
        };
      case 'budget':
        return {
          month: ['2026-12', '2026-11'][rnd(2)],
          category: ['food', 'Groceries', 'transport', 'food', 'shopping'][v],
          limit: v * 100,
          createdAt,
          rollover: !!rnd(2),
        };
      default:
        return {
          name: `a${v}`,
          type: ['bank', 'credit_card'][rnd(2)],
          createdAt,
          ...(v > 2 ? { openingBalance: v } : { currentBalance: v * 10 }),
        };
    }
  };
  return Array.from({ length: n }, () => {
    const t = ['CREATE', 'CREATE', 'UPDATE', 'UPDATE', 'DELETE'][rnd(5)];
    return op(
      cid(rnd(Math.ceil(n / 3))),
      t,
      1 + rnd(3),
      t === 'DELETE' ? {} : payload(),
    );
  });
}

describe('a large sync batch', () => {
  it('300 new transactions take a few statements, not thousands', async () => {
    const uid = await newUser();
    const ops = Array.from({ length: 300 }, (_, i) =>
      op(cid(i), 'CREATE', 1, tx({ amount: i + 1 })),
    );
    const created = await count(() => sync.processBatch(uid, 'expense', ops));
    const replayed = await count(() => sync.processBatch(uid, 'expense', ops));
    const edited = await count(() =>
      sync.processBatch(
        uid,
        'expense',
        ops.map((o) => ({
          ...o,
          operationType: 'UPDATE',
          payload: tx({ amount: 7 }),
        })),
      ),
    );
    const deleted = await count(() =>
      sync.processBatch(
        uid,
        'expense',
        ops.map((o) => ({ ...o, operationType: 'DELETE', payload: {} })),
      ),
    );
    process.stdout.write(
      `\nstatements for 300 operations: create ${created}, replay ${replayed}, edit ${edited}, delete ${deleted}\n`,
    );
    for (const n of [created, replayed, edited, deleted])
      expect(n).toBeLessThan(50);
    expect(
      await e.db.query(
        `SELECT count(*)::int n, count(*) FILTER (WHERE "isDeleted")::int d, sum(amount) s FROM expenses WHERE "userId" = $1`,
        [uid],
      ),
    ).toEqual([{ n: 300, d: 300, s: 2100 }]);
  });

  it('the time in the reply is the time phones pull', async () => {
    const uid = await newUser();
    const ids = Array.from({ length: 5 }, (_, i) => cid(i));
    for (const [type, version] of [
      ['CREATE', 1],
      ['UPDATE', 1],
      ['DELETE', 2],
    ] as const) {
      const replies = await push(
        uid,
        'expense',
        ids.map((id) => op(id, type, version, tx({ amount: version }))),
      );
      const saved = await e.db
        .getRepository(Expense)
        .find({ where: { userId: uid } });
      for (const reply of replies) {
        const row = saved.find((x) => x.clientId === reply.clientId)!;
        expect([
          row.id,
          row.version,
          row.updatedAt.toISOString(),
          row.isDeleted,
        ]).toEqual([
          reply.serverId,
          reply.serverVersion,
          reply.serverUpdatedAt,
          type === 'DELETE',
        ]);
      }
    }
  });

  it('one refused operation costs a few more statements, not a slow batch', async () => {
    const uid = await newUser();
    const ops = Array.from({ length: 300 }, (_, i) =>
      op(cid(i), 'CREATE', 1, tx(i === 150 ? { note: 'bad\u0000byte' } : {})),
    );
    let replies: any[] = [];
    const n = await count(async () => {
      replies = await sync.processBatch(uid, 'expense', ops);
    });
    expect(
      replies.map((r, i) => r.status === 'rejected' && i).filter(Boolean),
    ).toEqual([150]);
    expect(replies.map((r) => r.clientId)).toEqual(ops.map((o) => o.clientId));
    expect(n).toBeLessThan(150);
  });

  // A batch of one goes through the original code, one query after another.
  it.each(
    Object.keys(TABLES).flatMap((type) =>
      [1, 2, 3].map((seed) => [type, seed] as [string, number]),
    ),
  )(
    'gives the same replies and rows as one operation at a time: %s, seed %i',
    async (type, seed) => {
      const [together, singly] = [await newUser(), await newUser()];
      const ops = mixed(type, 120, seed * 7919);
      const a = await push(together, type, ops);
      const b: any[] = [];
      for (const o of ops) b.push(...(await push(singly, type, [o])));
      // Balances are worked out after a request, so separate requests see newer ones.
      const settled = (r: any) => {
        const reply = plain(r);
        for (const p of [reply.serverPayload, reply.remotePayload])
          delete p?.currentBalance;
        return reply;
      };
      expect(a.map(settled)).toEqual(b.map(settled));
      expect(new Set(a.map((r) => r.status)).has('applied')).toBe(true);
      expect(await rows(together, type)).toEqual(await rows(singly, type));
      expect(await rows(together, 'account')).toEqual(
        await rows(singly, 'account'),
      );
    },
  );

  it('creates, edits and deletes of one record keep their order', async () => {
    const uid = await newUser();
    const r = await push(uid, 'expense', [
      op(cid('a'), 'CREATE', 1, tx({ amount: 1 })),
      op(cid('b'), 'CREATE', 1, tx({ amount: 5 })),
      op(cid('a'), 'UPDATE', 1, tx({ amount: 2 })),
      op(cid('b'), 'DELETE', 1, {}),
      op(cid('a'), 'UPDATE', 2, tx({ amount: 3 })),
      op(cid('b'), 'UPDATE', 1, tx({ amount: 9 })),
    ]);
    expect(
      r.map((x) => [
        x.clientId,
        x.status,
        x.serverVersion,
        x.isDeleted ?? false,
      ]),
    ).toEqual([
      [cid('a'), 'applied', 1, false],
      [cid('b'), 'applied', 1, false],
      [cid('a'), 'applied', 2, false],
      [cid('b'), 'applied', 2, false],
      [cid('a'), 'applied', 3, false],
      [cid('b'), 'applied', 2, true],
    ]);
    const [account] = await rows(uid, 'account');
    expect(account).toMatchObject({
      clientId: 'default_bank',
      openingBalance: 0,
      currentBalance: -3,
    });
  });

  it('never touches another user with the same client ids', async () => {
    const [a, b] = [await newUser(), await newUser()];
    const ops = Array.from({ length: 20 }, (_, i) =>
      op(cid(i), 'CREATE', 1, tx()),
    );
    await push(a, 'expense', ops);
    const before = await rows(a, 'expense');
    await push(
      b,
      'expense',
      ops.map((o) => ({ ...o, operationType: 'UPDATE' })),
    );
    await push(
      b,
      'expense',
      ops.map((o) => ({ ...o, operationType: 'DELETE', payload: {} })),
    );
    expect(await rows(a, 'expense')).toEqual(before);
  });

  it('a web edit made during a batch is not lost', async () => {
    const uid = await newUser();
    const ids = Array.from({ length: 200 }, (_, i) => cid(i));
    const made = await push(
      uid,
      'expense',
      ids.map((id) => op(id, 'CREATE', 1, tx())),
    );
    const edits = [3, 60, 120, 199];
    // The phone changes the merchant and the web the budget spread, which the phone leaves out.
    const [replies] = await Promise.all([
      push(
        uid,
        'expense',
        ids.map((id) => op(id, 'UPDATE', 9, tx({ merchant: 'Phone' }))),
      ),
      ...edits.map((i) =>
        e
          .as(uid)
          .patch(`/expenses/${made[i].serverId}`)
          .send({ spreadMonths: 6 })
          .expect(200),
      ),
    ]);
    expect(replies.every((r) => r.status === 'applied')).toBe(true);
    const saved = await rows(uid, 'expense');
    expect(
      ids
        .map((id, i) =>
          saved.find((r: any) => r.clientId === id).spreadMonths === 6 ? i : -1,
        )
        .filter((i) => i >= 0),
    ).toEqual(edits);
  });

  it('looks records up by an index', async () => {
    for (const table of Object.values(TABLES)) {
      const [{ n }] = await e.db.query(
        `SELECT count(*)::int n FROM pg_indexes WHERE tablename = $1 AND indexdef LIKE '%("clientId")%'`,
        [table],
      );
      expect([table, n]).toEqual([table, 1]);
    }
    await e.db.query('ANALYZE expenses');
    const r = e.db.createQueryRunner();
    await r.query('SET enable_seqscan = off'); // the test table is tiny
    const plan = JSON.stringify(
      await r.query(
        `EXPLAIN SELECT * FROM expenses WHERE "userId" = 'user-batch1' AND "clientId" IN ('${cid(1)}', '${cid(2)}')`,
      ),
    );
    await r.query('RESET enable_seqscan');
    await r.release();
    expect(plan).toMatch(/Index/);
    expect(plan).not.toMatch(/Seq Scan/);
  });
});

describe('a phone that gave up waiting and sends the batch again', () => {
  const payloads: Record<string, (i: number) => object> = {
    expense: (i) => tx({ amount: i + 1 }),
    loan: (i) => ({
      type: 'TAKEN',
      name: `L${i}`,
      principal: 5,
      total: 6,
      repayments: [{ id: 'r', date: '2026-02-01', amount: 1 }],
      createdAt: day,
    }),
    // What the phone sends: a current value, but not when it was set.
    investment: (i) => ({
      type: 'MF',
      name: `I${i}`,
      monthlyAmount: 0,
      principal: 5,
      currentValue: 9,
      startDate: '2026-01-01',
      maturityDate: '2027-01-01',
      createdAt: day,
    }),
    category_rule: (i) => ({ merchant: `m${i}`, category: 'Groceries' }),
    category: (i) => ({ name: `c${i}` }),
    budget: (i) => ({
      month: `2026-${String((i % 12) + 1).padStart(2, '0')}`,
      category: ['food', 'transport', 'shopping'][Math.floor(i / 12) % 3],
      limit: i + 1,
    }),
    account: (i) => ({ name: `a${i}`, type: 'bank', openingBalance: i }),
  };

  it.each(Object.keys(payloads))(
    'has no duplicates or false conflicts: %s',
    async (type) => {
      const uid = await newUser();
      const n = 30;
      const seen = Array.from({ length: n }, (_, i) => cid(i));
      const first = seen.map((id, i) => op(id, 'CREATE', 1, payloads[type](i)));
      await push(uid, type, first.slice(0, 10));
      const batch = [
        ...first.slice(0, 5).map((o, i) =>
          op(o.clientId, 'UPDATE', 1, {
            ...o.payload,
            name: `new${i}`,
            merchant: `new${i}`,
            limit: 99,
            amount: 99,
          }),
        ),
        ...first.slice(5, 8).map((o) => op(o.clientId, 'DELETE', 1, {})),
        ...first.slice(10),
      ];
      const server = e.app.getHttpServer().address() as AddressInfo;
      // The connection is dropped as soon as the request is sent; the server carries on.
      await new Promise<void>((done) => {
        const body = JSON.stringify({ operations: batch });
        const req = httpRequest(
          {
            port: server.port,
            host: '127.0.0.1',
            path: `/sync/${type}/batch`,
            method: 'POST',
            headers: {
              authorization: `Bearer ${uid}`,
              'content-type': 'application/json',
              'content-length': Buffer.byteLength(body),
            },
          },
          () => {},
        );
        req.on('error', () => {});
        req.on('close', () => done());
        req.end(body, () => setTimeout(() => req.destroy(), 5));
      });
      const again = await push(uid, type, batch);
      const third = await push(uid, type, batch);
      for (const replies of [again, third])
        expect(replies.map((r) => r.status)).toEqual(
          batch.map(() => 'applied'),
        );
      expect(third.map((r) => r.serverId)).toEqual(
        again.map((r) => r.serverId),
      );
      const [{ all, ids, gone }] = await e.db.query(
        `SELECT count(*)::int "all", count(DISTINCT "clientId")::int ids, count(*) FILTER (WHERE "isDeleted")::int gone FROM ${TABLES[type]} WHERE "userId" = $1 AND "clientId" <> 'default_bank'`,
        [uid],
      );
      expect({ all, ids, gone }).toEqual({ all: n, ids: n, gone: 3 });
    },
  );
});
