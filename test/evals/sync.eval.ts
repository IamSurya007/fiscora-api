import { randomUUID } from 'crypto';
import { Evals, startApp } from './harness';

let e: Evals;
beforeAll(async () => {
  e = await startApp();
});
afterAll(() => e?.close());

const day = '2026-12-05T04:30:00.000Z';
const tx = (over: object = {}) => ({
  amount: 100,
  category: 'Groceries',
  categoryId: 'groceries',
  date: day,
  merchant: 'M',
  accountId: 'default_bank',
  ...over,
});
const op = (
  clientId: string,
  operationType: string,
  clientVersion: number,
  payload?: object,
) => ({ clientId, operationType, clientVersion, payload });
const push = async (uid: string, ops: object[], type = 'expense') =>
  (
    await e
      .as(uid)
      .post(`/sync/${type}/batch`)
      .send({ operations: ops })
      .expect(201)
  ).body as any[];

describe('API-30 sync', () => {
  it('replays a create as one record', async () => {
    const id = randomUUID();
    const [a] = await push('alice', [op(id, 'CREATE', 1, tx())]);
    const [b] = await push('alice', [op(id, 'CREATE', 1, tx())]);
    expect([a.status, b.status, b.serverId]).toEqual([
      'applied',
      'applied',
      a.serverId,
    ]);
    expect(
      await e.db.query('SELECT id FROM expenses WHERE "clientId" = $1', [id]),
    ).toHaveLength(1);
  });

  it('answers a stale edit with a conflict and the server copy', async () => {
    const id = randomUUID();
    await push('alice', [op(id, 'CREATE', 1, tx())]);
    await push('alice', [op(id, 'UPDATE', 1, tx({ amount: 200 }))]);
    const [r] = await push('alice', [op(id, 'UPDATE', 1, tx({ amount: 300 }))]);
    expect(r).toMatchObject({
      status: 'conflict',
      remotePayload: { amount: 200 },
    });
  });

  it('does not bring back a deleted record', async () => {
    const id = randomUUID();
    await push('alice', [op(id, 'CREATE', 1, tx())]);
    await push('alice', [op(id, 'DELETE', 1)]);
    const [r] = await push('alice', [op(id, 'UPDATE', 1, tx({ amount: 5 }))]);
    expect(r).toMatchObject({ status: 'applied', isDeleted: true });
    expect(
      (
        await e.db.query(
          'SELECT "isDeleted" FROM expenses WHERE "clientId" = $1',
          [id],
        )
      )[0].isDeleted,
    ).toBe(true);
  });

  it('rejects only the bad item in a batch', async () => {
    const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
    const r = await push('alice', [
      op(a, 'CREATE', 1, tx()),
      op(b, 'CREATE', 1, tx({ amount: 'abc' })),
      op(c, 'CREATE', 1, tx()),
    ]);
    expect(r.map((x) => x.status)).toEqual(['applied', 'rejected', 'applied']);
  });
});

describe('API-31 web and phone', () => {
  const balance = async () =>
    (await e.as('bob').get('/accounts')).body.find(
      (a: any) => a.clientId === 'default_bank',
    ).currentBalance;

  it('a record made on the web is edited on the phone', async () => {
    const clientId = randomUUID();
    const web = (
      await e
        .as('bob')
        .post('/expenses')
        .send({ amount: 100, category: 'Groceries', date: day, clientId })
        .expect(201)
    ).body;
    const pulled = (
      await e.as('bob').get('/sync/expense').expect(200)
    ).body.records.find((r: any) => r.clientId === clientId);
    expect(pulled).toMatchObject({
      id: web.id,
      version: 1,
      payload: { amount: 100 },
    });
    const [r] = await push('bob', [
      op(clientId, 'UPDATE', 1, { ...pulled.payload, amount: 150 }),
    ]);
    expect(r).toMatchObject({ status: 'applied', serverId: web.id });
    expect((await e.as('bob').get(`/expenses/${web.id}`)).body.amount).toBe(
      150,
    );
    expect(await balance()).toBe(-150);
  });

  it('a record made on the phone is edited on the web', async () => {
    const id = randomUUID();
    const [made] = await push('bob', [op(id, 'CREATE', 1, tx({ amount: 50 }))]);
    await e
      .as('bob')
      .patch(`/expenses/${made.serverId}`)
      .send({ amount: 75 })
      .expect(200);
    const pulled = (await e.as('bob').get('/sync/expense')).body.records.find(
      (r: any) => r.clientId === id,
    );
    expect(pulled).toMatchObject({ version: 2, payload: { amount: 75 } });
    expect(await balance()).toBe(-225);
  });
});

describe('API-32 two devices at the same moment', () => {
  it('makes no duplicates and does not deadlock', async () => {
    const ids = Array.from({ length: 30 }, () => randomUUID());
    const ops = ids.map((id) => op(id, 'CREATE', 1, tx()));
    const replies = await Promise.all([
      push('carol', ops),
      push('carol', [...ops].reverse()),
      push('carol', ops),
      push('carol', [...ops].reverse()),
    ]);
    expect(replies.flat().every((r) => r.status === 'applied')).toBe(true);
    const [{ n }] = await e.db.query(
      `SELECT count(*)::int AS n FROM expenses WHERE "userId" = 'carol'`,
    );
    expect(n).toBe(30);
  });

  it('a web create and a phone create with the same client id are one record', async () => {
    for (let i = 0; i < 5; i++) {
      const clientId = randomUUID();
      await Promise.all([
        e
          .as('carol')
          .post('/expenses')
          .send({ amount: 100, category: 'Groceries', date: day, clientId }),
        push('carol', [op(clientId, 'CREATE', 1, tx())]),
        e
          .as('carol')
          .post('/expenses')
          .send({ amount: 100, category: 'Groceries', date: day, clientId }),
      ]);
      expect(
        await e.db.query('SELECT id FROM expenses WHERE "clientId" = $1', [
          clientId,
        ]),
      ).toHaveLength(1);
    }
  });
});
