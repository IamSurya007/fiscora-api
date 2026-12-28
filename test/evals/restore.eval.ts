import { randomUUID } from 'crypto';
import { Evals, startApp } from './harness';

/** Restoring a removed account, together with what phones send before and after it. */
let e: Evals;
beforeAll(async () => {
  e = await startApp();
});
afterAll(() => e?.close());

const push = async (uid: string, type: string, operations: object[]) =>
  (await e.as(uid).post(`/sync/${type}/batch`).send({ operations }).expect(201))
    .body as any[];
const pulled = async (uid: string, type: string) =>
  (await e.as(uid).get(`/sync/${type}`).expect(200)).body;
const op = (
  clientId: string,
  operationType: string,
  clientVersion: number,
  payload: object = {},
) => ({ clientId, operationType, clientVersion, payload });

async function removed(uid: string) {
  const clientId = randomUUID();
  const { body } = await e
    .as(uid)
    .post('/accounts')
    .send({
      name: 'SBI',
      type: 'bank',
      currentBalance: 1000,
      accountNumberLast4: '4124',
      clientId,
    })
    .expect(201);
  const tx = [randomUUID(), randomUUID(), randomUUID()];
  await push(
    uid,
    'expense',
    tx.map((id) =>
      op(id, 'CREATE', 1, {
        amount: 100,
        categoryId: 'food',
        category: 'Food',
        date: '2026-12-05T04:30:00.000Z',
        accountId: clientId,
      }),
    ),
  );
  // The first was deleted long before the account, so it stays deleted.
  await push(uid, 'expense', [op(tx[0], 'DELETE', 1)]);
  await e.db.query(
    `UPDATE expenses SET "updatedAt" = now() - interval '2 days' WHERE "clientId" = $1`,
    [tx[0]],
  );
  // A phone removes the account: the transactions in one batch, then the account.
  await push(
    uid,
    'expense',
    tx.slice(1).map((id) => op(id, 'DELETE', 1)),
  );
  await push(uid, 'account', [op(clientId, 'DELETE', 1)]);
  return { id: body.id as string, clientId, tx };
}

it('brings back the account and its transactions, and phones receive them', async () => {
  const uid = 'user-back1';
  const { id, clientId, tx } = await removed(uid);
  const list = (await e.as(uid).get('/accounts/removed').expect(200)).body;
  expect(list).toEqual([
    expect.objectContaining({ id, name: 'SBI', transactionCount: 2 }),
  ]);
  const { body } = await e.as(uid).post(`/accounts/${id}/restore`).expect(201);
  expect(body.restoredTransactions).toBe(2);
  expect(body.account).toMatchObject({
    currentBalance: 800,
    accountNumberLast4: '4124',
    isDeleted: false,
    version: 3,
  });

  const accounts = await pulled(uid, 'account');
  expect(accounts.records).toEqual([
    expect.objectContaining({ clientId, version: 3, isDeleted: false }),
  ]);
  expect(accounts.tombstones).toEqual([]);
  const expenses = await pulled(uid, 'expense');
  expect(
    expenses.records.map((r: any) => [r.clientId, r.version]).sort(),
  ).toEqual(
    tx
      .slice(1)
      .map((c) => [c, 3])
      .sort(),
  );
  expect(expenses.tombstones).toEqual([tx[0]]);
  expect((await e.as(uid).get('/accounts/removed')).body).toEqual([]);
});

it('a restored account can be edited from a phone that has pulled it, and an old edit is a conflict', async () => {
  const uid = 'user-back2';
  const { id, clientId, tx } = await removed(uid);
  // While it is removed, an edit does not bring it back.
  const [ignored] = await push(uid, 'account', [
    op(clientId, 'UPDATE', 1, {
      name: 'Edited',
      type: 'bank',
      currentBalance: 5,
    }),
  ]);
  expect(ignored).toMatchObject({ status: 'applied', isDeleted: true });
  await e.as(uid).post(`/accounts/${id}/restore`).expect(201);
  const [old] = await push(uid, 'account', [
    op(clientId, 'UPDATE', 1, { name: 'Old', type: 'bank' }),
  ]);
  expect(old).toMatchObject({
    status: 'conflict',
    serverVersion: 3,
    remotePayload: { name: 'SBI', accountNumberLast4: '4124' },
  });
  const [now] = await push(uid, 'account', [
    op(clientId, 'UPDATE', 3, {
      name: 'New',
      type: 'bank',
      currentBalance: 500,
    }),
  ]);
  expect(now).toMatchObject({ status: 'applied', serverVersion: 4 });
  // Several at once, which takes the grouped path.
  const replies = await push(
    uid,
    'expense',
    tx
      .slice(1)
      .map((c) =>
        op(c, 'UPDATE', 3, {
          amount: 50,
          categoryId: 'food',
          category: 'Food',
          date: '2026-12-05T04:30:00.000Z',
          accountId: clientId,
        }),
      ),
  );
  expect(replies.map((r) => [r.status, r.serverVersion])).toEqual([
    ['applied', 4],
    ['applied', 4],
  ]);
  expect((await e.as(uid).get(`/accounts/${id}`)).body).toMatchObject({
    name: 'New',
    accountNumberLast4: '4124',
    currentBalance: 600,
  });
});

it('the same create sent again after a restore does not undo it', async () => {
  const uid = 'user-back3';
  const { id, clientId } = await removed(uid);
  await e.as(uid).post(`/accounts/${id}/restore`).expect(201);
  const [again] = await push(uid, 'account', [
    op(clientId, 'CREATE', 1, {
      name: 'SBI',
      type: 'bank',
      currentBalance: 1000,
    }),
  ]);
  expect(again).toMatchObject({
    status: 'applied',
    isDeleted: false,
    serverVersion: 3,
  });
});

it('another user cannot see or restore it, and restoring twice does nothing more', async () => {
  const uid = 'user-back4';
  const { id } = await removed(uid);
  expect(
    (await e.as('user-other4').get('/accounts/removed').expect(200)).body,
  ).toEqual([]);
  await e.as('user-other4').post(`/accounts/${id}/restore`).expect(404);
  const both = await Promise.all(
    [1, 2].map(() => e.as(uid).post(`/accounts/${id}/restore`)),
  );
  expect(both.map((r) => r.status)).toEqual([201, 201]);
  expect(both.map((r) => r.body.restoredTransactions).sort()).toEqual([0, 2]);
});

it('uploads and restores at the same moment all succeed', async () => {
  for (let round = 0; round < 8; round++) {
    const uid = `user-race${round}`;
    const { id } = await removed(uid);
    // Without a default account yet, this upload creates one while it holds the lock on transactions.
    const upload = push(uid, 'expense', [
      op(randomUUID(), 'CREATE', 1, {
        amount: 5,
        categoryId: 'food',
        date: '2026-12-05T04:30:00.000Z',
      }),
    ]);
    const [replies, restored] = await Promise.all([
      upload,
      e.as(uid).post(`/accounts/${id}/restore`),
    ]);
    expect([
      replies[0].status,
      restored.status,
      restored.body.restoredTransactions,
    ]).toEqual(['applied', 201, 2]);
  }
});
