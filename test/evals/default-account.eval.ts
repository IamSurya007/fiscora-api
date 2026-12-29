import { randomUUID } from 'crypto';
import { Evals, startApp } from './harness';

/**
 * The account every user starts with ("Unassigned (from SMS)" on phones) has
 * the client id "default_bank" for everyone. One user also owns that text as
 * the row's id; for all others the id is a UUID. After it is removed, nothing
 * may write over it or make a second account with its client id.
 */
let e: Evals;
beforeAll(async () => {
  e = await startApp();
});
afterAll(() => e?.close());

const DATE = '2026-12-05T04:30:00.000Z';
const push = async (uid: string, type: string, operations: object[]) =>
  (await e.as(uid).post(`/sync/${type}/batch`).send({ operations }).expect(201))
    .body as any[];
const accounts = async (uid: string) =>
  (await e.as(uid).get('/accounts').expect(200)).body as any[];
const removedList = async (uid: string) =>
  (await e.as(uid).get('/accounts/removed').expect(200)).body as any[];
const rows = (uid: string) =>
  e.db.query(`SELECT * FROM accounts WHERE "userId" = $1 ORDER BY "createdAt"`, [uid]);
const total = async (uid: string) =>
  (await accounts(uid)).reduce((sum, a) => sum + a.currentBalance, 0);
const add = async (uid: string, amount: number, extra: object = {}) =>
  (
    await e
      .as(uid)
      .post('/expenses')
      .send({ amount, category: 'Food', date: DATE, method: 'UPI', source: 'MANUAL', ...extra })
      .expect(201)
  ).body;
const synced = (id: string, amount: number, accountId?: string) => ({
  clientId: id,
  operationType: 'CREATE',
  clientVersion: 1,
  payload: { amount, categoryId: 'food', category: 'Food', date: DATE, accountId },
});

/** The start account, renamed and given a balance, with one 100 expense; then both are removed. */
async function removedDefault(uid: string) {
  const [start] = await accounts(uid);
  await e
    .as(uid)
    .patch(`/accounts/${start.id}`)
    .send({ name: 'SBI 4124', accountNumberLast4: '4124', currentBalance: 5000 })
    .expect(200);
  const tx = randomUUID();
  await push(uid, 'expense', [synced(tx, 100, 'default_bank')]);
  await push(uid, 'expense', [
    { clientId: tx, operationType: 'DELETE', clientVersion: 1, payload: {} },
  ]);
  await e.as(uid).delete(`/accounts/${start.id}`);
  expect(await accounts(uid)).toEqual([]);
  return { id: start.id as string, tx };
}

/** As createDefaultAccount left it before the fix. */
async function twin(uid: string, id: string = randomUUID()) {
  await e.db.query(
    `INSERT INTO accounts (id, "userId", name, type, "clientId", "openingBalance", "accountNumberLast4")
     VALUES ($1, $2, 'Default Bank Account', 'bank', 'default_bank', 0, '0000')`,
    [id, uid],
  );
  return id;
}

// The first account ever made owns the id "default_bank", the others a UUID.
describe.each([
  ['owns the id default_bank', 'user-first'],
  ['has a UUID', 'user-second'],
])('a removed default account whose user %s', (_name, uid) => {
  let old: { id: string; tx: string };
  beforeAll(async () => {
    old = await removedDefault(uid);
    expect(old.id === 'default_bank').toBe(uid === 'user-first');
  });

  it('is left alone by a web transaction without an account', async () => {
    const before = (await rows(uid)).find((a: any) => a.id === old.id);
    await add(uid, 50, { accountId: 'default_bank' });
    await add(uid, 25);
    const after = await rows(uid);
    expect(after.find((a: any) => a.id === old.id)).toEqual(before);
    expect(after.filter((a: any) => a.clientId === 'default_bank')).toHaveLength(1);
    // Both went to one new account, not to one each.
    const live = await accounts(uid);
    expect(live).toEqual([
      expect.objectContaining({ name: 'Default Bank Account', currentBalance: -75 }),
    ]);
    expect(live[0].clientId).toBe(live[0].id);
    expect(live[0].id).not.toBe('default_bank');
  });

  it('can still be restored, and nothing is counted twice', async () => {
    expect(await removedList(uid)).toEqual([
      expect.objectContaining({ id: old.id, name: 'SBI 4124', transactionCount: 1 }),
    ]);
    const { body } = await e.as(uid).post(`/accounts/${old.id}/restore`).expect(201);
    expect(body.restoredTransactions).toBe(1);
    expect(body.account).toMatchObject({
      name: 'SBI 4124', accountNumberLast4: '4124', openingBalance: 5000, currentBalance: 4900, clientId: 'default_bank',
    });
    expect(await total(uid)).toBe(4825);
  });
});

it('uses the oldest bank account when there is one, as the phone does', async () => {
  const uid = 'user-main';
  await removedDefault(uid);
  await e.as(uid).post('/accounts').send({ name: 'Card', type: 'credit_card' }).expect(201);
  const { body: main } = await e.as(uid).post('/accounts').send({ name: 'HDFC', currentBalance: 1000 }).expect(201);
  await e.as(uid).post('/accounts').send({ name: 'ICICI', currentBalance: 10 }).expect(201);
  expect((await add(uid, 50)).accountId).toBe(main.clientId);
  expect(await rows(uid)).toHaveLength(4);
});

it('makes one account when several transactions arrive at once', async () => {
  const uid = 'user-race';
  await removedDefault(uid);
  await Promise.all(Array.from({ length: 6 }, () => add(uid, 10)));
  expect(await rows(uid)).toHaveLength(2);
  expect(await total(uid)).toBe(-60);
});

it('GET /accounts does not bring it back or make another', async () => {
  const uid = 'user-list';
  await removedDefault(uid);
  expect(await accounts(uid)).toEqual([]);
  expect(await rows(uid)).toHaveLength(1);
});

it('POST /accounts naming its id or client id does not write over it', async () => {
  const uid = 'user-post';
  const { id } = await removedDefault(uid);
  await e.as(uid).post('/accounts').send({ id, name: 'New', currentBalance: 7 }).expect(201);
  await e.as(uid).post('/accounts').send({ clientId: 'default_bank', name: 'Newer' }).expect(201);
  const all = await rows(uid);
  expect(all.find((a: any) => a.id === id)).toMatchObject({ name: 'SBI 4124', isDeleted: true });
  expect(all.filter((a: any) => a.clientId === 'default_bank')).toHaveLength(1);
});

describe('phones', () => {
  // 1.3.0 leaves the account out or sends ""; the new app names it.
  it.each([
    ['one', 1, 'default_bank'],
    ['one from 1.3.0', 1, ''],
    ['one with no account', 1, undefined],
    ['many', 5, 'default_bank'],
    ['many from 1.3.0', 5, ''],
  ])('%s synced: kept, not counted until the restore, then once', async (name, n, accountId) => {
    const uid = `user-sync${name.replace(/\W/g, '')}`;
    const { id } = await removedDefault(uid);
    const replies = await push(uid, 'expense', Array.from({ length: n }, () => synced(randomUUID(), 10, accountId)));
    expect(replies.every((r) => r.status === 'applied')).toBe(true);
    const all = await rows(uid);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ id, name: 'SBI 4124', accountNumberLast4: '4124', openingBalance: 5000, isDeleted: true });
    await e.as(uid).post(`/accounts/${id}/restore`).expect(201);
    expect(await total(uid)).toBe(4900 - 10 * n);
  });

  it('one synced days later does not cut the restore short', async () => {
    const uid = 'user-days';
    const { id } = await removedDefault(uid);
    for (const table of ['accounts', 'expenses']) {
      await e.db.query(`UPDATE ${table} SET "updatedAt" = "updatedAt" - interval '2 days' WHERE "userId" = $1`, [uid]);
    }
    await push(uid, 'expense', [synced(randomUUID(), 10, 'default_bank')]);
    expect(await removedList(uid)).toEqual([expect.objectContaining({ id, transactionCount: 1 })]);
    const { body } = await e.as(uid).post(`/accounts/${id}/restore`).expect(201);
    expect(body).toMatchObject({ restoredTransactions: 1, account: { currentBalance: 4890 } });
  });

  it('a phone that creates "Unassigned" again gets the removed one, unchanged', async () => {
    const uid = 'user-unassigned';
    const { id } = await removedDefault(uid);
    const [reply] = await push(uid, 'account', [
      { clientId: 'default_bank', operationType: 'CREATE', clientVersion: 1,
        payload: { id: 'default_bank', name: 'Unassigned (from SMS)', type: 'bank', currentBalance: 0 } },
    ]);
    expect(reply).toMatchObject({ status: 'applied', isDeleted: true });
    expect(await rows(uid)).toEqual([expect.objectContaining({ id, name: 'SBI 4124', isDeleted: true })]);
  });
});

describe('editing a transaction on the removed account', () => {
  it('keeps it there when the account is sent back unchanged', async () => {
    const uid = 'user-edit';
    await removedDefault(uid);
    const id = randomUUID();
    await push(uid, 'expense', [synced(id, 10, 'default_bank')]);
    const [{ id: serverId }] = await e.db.query(`SELECT id FROM expenses WHERE "clientId" = $1`, [id]);
    const { body } = await e.as(uid).patch(`/expenses/${serverId}`).send({ accountId: 'default_bank', note: 'x' }).expect(200);
    expect(body).toMatchObject({ accountId: 'default_bank', note: 'x' });
    expect(await rows(uid)).toHaveLength(1);
  });

  it.each([null, ''])('an account of %p leaves it there, and is not an error', async (accountId) => {
    const uid = `user-null${accountId === null ? 1 : 2}`;
    await removedDefault(uid);
    const id = randomUUID();
    await push(uid, 'expense', [synced(id, 10, 'default_bank')]);
    const [{ id: serverId }] = await e.db.query(`SELECT id FROM expenses WHERE "clientId" = $1`, [id]);
    const { body } = await e.as(uid).patch(`/expenses/${serverId}`).send({ accountId, note: 'x' }).expect(200);
    expect(body).toMatchObject({ accountId: 'default_bank', note: 'x' });
  });

  it('refuses a transfer into it', async () => {
    const uid = 'user-transfer';
    await removedDefault(uid);
    const { body: from } = await e.as(uid).post('/accounts').send({ name: 'HDFC' }).expect(201);
    await e.as(uid).post('/expenses')
      .send({ amount: 5, category: 'Transfer', date: DATE, method: 'UPI', source: 'MANUAL', accountId: from.clientId, transferAccountId: 'default_bank' })
      .expect(400);
    expect(await rows(uid)).toHaveLength(2);
  });
});

describe('users who already have two accounts with one client id', () => {
  it('a restore separates them, keeps every rupee once, and tells phones', async () => {
    const uid = 'user-dup';
    const old = await removedDefault(uid);
    // Kept when the account was removed, so it belongs to the old one.
    const kept = randomUUID();
    await push(uid, 'expense', [synced(kept, 7, 'default_bank')]);
    const second = await twin(uid);
    const mine = randomUUID();
    await push(uid, 'expense', [synced(mine, 50, 'default_bank')]);
    // Deleted after the first account was: it comes back too, on the second
    // account. Better that than a transaction nobody can get back.
    const gone = randomUUID();
    await push(uid, 'expense', [synced(gone, 1000, 'default_bank')]);
    await push(uid, 'expense', [{ clientId: gone, operationType: 'DELETE', clientVersion: 1, payload: {} }]);
    const { body: card } = await e.as(uid).post('/accounts').send({ name: 'HDFC', currentBalance: 100 }).expect(201);
    const transfer = randomUUID();
    await push(uid, 'expense', [
      { ...synced(transfer, 20, card.clientId), payload: { ...synced(transfer, 20, card.clientId).payload, transferAccountId: 'default_bank' } },
    ]);

    expect(await removedList(uid)).toEqual([expect.objectContaining({ id: old.id, transactionCount: 2 })]);
    const { body } = await e.as(uid).post(`/accounts/${old.id}/restore`).expect(201);
    expect(body.restoredTransactions).toBe(2);
    expect(body.account).toMatchObject({ name: 'SBI 4124', clientId: old.id, currentBalance: 5000 - 100 - 7 });
    const all = await accounts(uid);
    expect(all.find((a) => a.id === second)).toMatchObject({ clientId: 'default_bank', currentBalance: -1050 + 20 });
    expect(new Set(all.map((a) => a.clientId)).size).toBe(all.length);
    expect(await total(uid)).toBe(5000 + 100 - 100 - 7 - 1050);

    const { records } = (await e.as(uid).get('/sync/expense').expect(200)).body;
    const at = (id: string) => records.find((r: any) => r.clientId === id);
    expect(at(old.tx)).toMatchObject({ accountId: old.id, version: 4 });
    expect(at(kept)).toMatchObject({ accountId: old.id, version: 2 });
    expect(at(mine)).toMatchObject({ accountId: 'default_bank', version: 1 });
    const pulled = (await e.as(uid).get('/sync/account').expect(200)).body;
    expect(pulled.records.map((r: any) => r.clientId)).toEqual(expect.arrayContaining([old.id, 'default_bank']));
    expect(pulled.tombstones).toEqual([]);

    // Again changes nothing.
    await e.as(uid).post(`/accounts/${old.id}/restore`).expect(201);
    expect(await total(uid)).toBe(5000 + 100 - 100 - 7 - 1050);
  });

  it('also when the live one owns the id default_bank, or the removed one does', async () => {
    const free = async () => {
      await e.db.query(`UPDATE accounts SET id = $1 WHERE id = 'default_bank'`, [randomUUID()]);
    };
    await free();
    const a = 'user-dupa';
    await e.db.query(`INSERT INTO users (id, email, name) VALUES ('user-hold', 'hold@example.com', 'Hold') ON CONFLICT DO NOTHING`);
    await twin('user-hold', 'default_bank');
    const oldA = await removedDefault(a);
    await free();
    await twin(a, 'default_bank');
    await add(a, 50);
    await e.as(a).post(`/accounts/${oldA.id}/restore`).expect(201);
    expect(await total(a)).toBe(5000 - 100 - 50);

    await free();
    const b = 'user-dupb';
    const oldB = await removedDefault(b);
    expect(oldB.id).toBe('default_bank');
    const secondB = await twin(b);
    await add(b, 50);
    const { body } = await e.as(b).post('/accounts/default_bank/restore').expect(201);
    expect(body.account).toMatchObject({ clientId: 'default_bank', currentBalance: 4900 });
    expect((await accounts(b)).find((x) => x.id === secondB)).toMatchObject({ clientId: secondB, currentBalance: -50 });
    expect(await total(b)).toBe(4850);
  });

  /** Two start accounts, then four transactions: one from before the second, three from after. */
  async function two(uid: string) {
    const [{ id: older }] = await accounts(uid);
    const tx = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await push(uid, 'expense', [synced(tx[0], 1, 'default_bank')]);
    const newer = await twin(uid);
    await push(uid, 'expense', tx.slice(1).map((id, i) => synced(id, 10 * (i + 1), 'default_bank')));
    return { older, newer, tx };
  }
  const drop = (uid: string, ids: string[]) =>
    push(uid, 'expense', ids.map((clientId) => ({ clientId, operationType: 'DELETE', clientVersion: 1, payload: {} })));
  /** Restores and checks the promise of the removed list. */
  async function restore(uid: string, id: string) {
    const listed = (await removedList(uid)).find((a) => a.id === id);
    const { body } = await e.as(uid).post(`/accounts/${id}/restore`).expect(201);
    expect(body.restoredTransactions).toBe(listed.transactionCount);
    return body.restoredTransactions as number;
  }
  const balances = async (uid: string) =>
    Object.fromEntries((await accounts(uid)).map((a) => [a.id, a.currentBalance]));

  it.each(['older', 'newer'] as const)('the %s one removed with all transactions: all come back, each once', async (which) => {
    const uid = `user-with${which}`;
    const t = await two(uid);
    await drop(uid, t.tx);
    await e.as(uid).delete(`/accounts/${t[which]}`);
    expect(await restore(uid, t[which])).toBe(4);
    expect(await balances(uid)).toEqual({ [t.older]: -1, [t.newer]: -60 });
    expect(await removedList(uid)).toEqual([]);

    // Again: nothing changes. Then removed once more with its own transactions.
    const { body } = await e.as(uid).post(`/accounts/${t[which]}/restore`).expect(201);
    expect(body.restoredTransactions).toBe(0);
    const own = which === 'older' ? t.tx.slice(0, 1) : t.tx.slice(1);
    await drop(uid, own);
    await e.as(uid).delete(`/accounts/${t[which]}`);
    expect(await restore(uid, t[which])).toBe(own.length);
    expect(await balances(uid)).toEqual({ [t.older]: -1, [t.newer]: -60 });
  });

  it.each([['older first', 0], ['newer first', 1]] as const)('both removed, then restored, %s', async (_name, first) => {
    const uid = `user-both${first}`;
    const t = await two(uid);
    await drop(uid, t.tx);
    const order = first ? [t.newer, t.older] : [t.older, t.newer];
    for (const id of order) await e.as(uid).delete(`/accounts/${id}`);
    expect(await restore(uid, order[0])).toBe(4);
    expect(await restore(uid, order[1])).toBe(0);
    expect(await balances(uid)).toEqual({ [t.older]: -1, [t.newer]: -60 });
  });

  it('three accounts: the one restored takes only what is its own', async () => {
    const uid = 'user-three';
    const t = await two(uid);
    const third = await twin(uid);
    const last = randomUUID();
    await push(uid, 'expense', [synced(last, 100, 'default_bank')]);
    await drop(uid, [...t.tx, last]);
    await e.as(uid).delete(`/accounts/${t.newer}`);
    expect(await restore(uid, t.newer)).toBe(5);
    expect((await balances(uid))[t.newer]).toBe(-60);
    expect((await rows(uid)).filter((a: any) => a.clientId === 'default_bank').map((a: any) => a.id)).toEqual([t.older, third]);
  });
});

describe('what the removed list says about money outside the balances', () => {
  it('counts what was recorded after the account was removed, not what was left on it', async () => {
    const uid = 'user-since';
    const { id } = await removedDefault(uid);
    expect((await removedList(uid))[0].recordedSince).toBe(0);
    await push(uid, 'expense', [synced(randomUUID(), 10, ''), synced(randomUUID(), 20, 'default_bank')]);
    expect((await removedList(uid))[0].recordedSince).toBe(2);
    // With a second live account they are in its balance.
    const second = await twin(uid);
    expect((await removedList(uid))[0].recordedSince).toBe(0);
    await e.as(uid).delete(`/accounts/${second}`);
    expect((await removedList(uid)).find((a) => a.id === id).recordedSince).toBe(2);

    const kept = 'user-since2';
    const { body: account } = await e.as(kept).post('/accounts').send({ name: 'HDFC' }).expect(201);
    await add(kept, 5, { accountId: account.clientId });
    // The database and the app read different clocks, milliseconds apart.
    await e.db.query(`UPDATE expenses SET "createdAt" = "createdAt" - interval '1 minute' WHERE "userId" = $1`, [kept]);
    await e.as(kept).delete(`/accounts/${account.id}`);
    expect((await removedList(kept))[0].recordedSince).toBe(0);
  });
});
