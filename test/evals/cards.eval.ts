import { randomUUID } from 'crypto';
import { at, Evals, realClock, startApp } from './harness';

let e: Evals;
beforeAll(async () => {
  e = await startApp();
});
afterEach(realClock);
afterAll(() => e?.close());

const op = (
  clientId: string,
  operationType: string,
  clientVersion: number,
  payload: object,
) => ({ clientId, operationType, clientVersion, payload });
const push = async (uid: string, type: string, ops: object[]) =>
  (
    await e
      .as(uid)
      .post(`/sync/${type}/batch`)
      .send({ operations: ops })
      .expect(201)
  ).body as any[];
const pull = async (uid: string, type: string, clientId: string) =>
  (await e.as(uid).get(`/sync/${type}`).expect(200)).body.records.find(
    (r: any) => r.clientId === clientId,
  );

const loan = (over: object = {}) => ({
  type: 'TAKEN',
  name: 'Ravi',
  principal: 10000,
  total: 10000,
  status: 'ACTIVE',
  ...over,
});
const owed = async (uid: string) =>
  (await e.as(uid).get('/loans/summary').expect(200)).body.totalOwed;

describe('CARD-24 (C3) loans without EMI', () => {
  it('uses the agreed total when it is more than what was borrowed, from web and phone alike', async () => {
    await e.as('user-c3a').post('/loans').send({
      type: 'TAKEN',
      name: 'Ravi',
      principal: 10000,
      total: 12000,
      interestRate: 12,
    });
    expect(await owed('user-c3a')).toBe(12000);
    await push('user-c3b', 'loan', [
      op(
        randomUUID(),
        'CREATE',
        1,
        loan({ total: 12000, interestRate: 12, createdAt: '2025-01-01T00:00:00Z' }),
      ),
    ]);
    expect(await owed('user-c3b')).toBe(12000);
    expect((await e.as('user-c3b').get('/networth').expect(200)).body.liabilities).toBe(
      12000,
    );
  });

  it('otherwise adds simple interest from the start date to today, everywhere', async () => {
    at('2026-12-28T10:00:00');
    const u = e.as('user-c3c');
    const { body } = await u
      .post('/loans')
      .send({
        type: 'TAKEN',
        name: 'Ravi',
        principal: 10000,
        total: 10000,
        interestRate: 12,
        createdAt: '2025-12-28T00:00:00+05:30',
        repaymentDate: '2027-01-05',
      })
      .expect(201);
    expect(new Date(body.createdAt).toISOString()).toBe(
      '2025-12-27T18:30:00.000Z',
    );
    expect(await owed('user-c3c')).toBe(11200);
    expect((await u.get('/networth')).body.liabilities).toBe(11200);
    expect((await u.get('/bills/upcoming?days=45')).body[0].amount).toBe(11200);
    // Recording a repayment leaves the interest owed.
    await u
      .post(`/loans/${body.id}/repayments`)
      .send({ date: '2026-12-28', amount: 10000 })
      .expect(201);
    expect(await owed('user-c3c')).toBe(1200);
  });

  it('keeps the start date and total through phone sync and an old edit', async () => {
    const id = randomUUID();
    await push('user-c3d', 'loan', [
      op(id, 'CREATE', 1, loan({ createdAt: '2025-01-01T00:00:00.000Z' })),
    ]);
    const row = await pull('user-c3d', 'loan', id);
    expect([row.createdAt, row.total]).toEqual([
      '2025-01-01T00:00:00.000Z',
      10000,
    ]);
    // The current live web app does not know createdAt.
    await e
      .as('user-c3d')
      .patch(`/loans/${row.id}`)
      .send({ name: 'Ravi K', total: 10500 })
      .expect(200);
    const after = await pull('user-c3d', 'loan', id);
    expect([after.createdAt, after.total, after.name]).toEqual([
      '2025-01-01T00:00:00.000Z',
      10500,
      'Ravi K',
    ]);
  });

  it('moves the start date and clears an optional repayment date', async () => {
    const u = e.as('user-c3e');
    const { body } = await u
      .post('/loans')
      .send({ ...loan(), status: undefined, repaymentDate: '2027-01-05' })
      .expect(201);
    const { body: edited } = await u
      .patch(`/loans/${body.id}`)
      .send({ createdAt: '2026-01-10T00:00:00Z', repaymentDate: null })
      .expect(200);
    expect(edited.repaymentDate).toBeNull();
    const again = (await u.get(`/loans/${body.id}`)).body;
    expect([again.createdAt, again.repaymentDate]).toEqual([
      '2026-01-10T00:00:00.000Z',
      null,
    ]);
    await u.patch(`/loans/${body.id}`).send({ createdAt: 'soon' }).expect(400);
  });

  it('never owes less than nothing', async () => {
    const u = e.as('user-c3f');
    const { body } = await u
      .post('/loans')
      .send({ type: 'TAKEN', name: 'x', principal: 100, total: 100 });
    const paid = await u
      .post(`/loans/${body.id}/repayments`)
      .send({ date: '2026-12-01', amount: 500 })
      .expect(201);
    expect(paid.body.status).toBe('PAID');
    await u.patch(`/loans/${body.id}`).send({ status: 'ACTIVE' }).expect(200);
    expect(await owed('user-c3f')).toBe(0);
  });
});

describe('FORM-17 clearing an investment’s current value', () => {
  const fund = {
    type: 'MF',
    name: 'Index fund',
    monthlyAmount: 0,
    principal: 60000,
    maturityAmount: 60000,
    durationMonths: 12,
    startDate: '2026-01-05',
    maturityDate: '2027-01-05',
  };

  it('stays cleared after a web edit and reaches the phone as null', async () => {
    const u = e.as('user-inv1');
    const { body } = await u
      .post('/investments')
      .send({ ...fund, currentValue: 71500 })
      .expect(201);
    expect((await pull('user-inv1', 'investment', body.clientId)).currentValue).toBe(
      71500,
    );
    await u
      .patch(`/investments/${body.id}`)
      .send({ currentValue: null })
      .expect(200);
    const list = (await u.get('/investments')).body;
    expect(list[0].currentValue).toBeNull();
    const row = await pull('user-inv1', 'investment', body.clientId);
    expect([row.currentValue, row.version]).toEqual([null, body.version + 1]);
    expect((await u.get('/networth')).body.assets).toBe(60000);
  });

  it('stays cleared after a phone edit and reaches the web', async () => {
    const id = randomUUID();
    await push('user-inv2', 'investment', [
      op(id, 'CREATE', 1, { ...fund, currentValue: 71500 }),
    ]);
    const [r] = await push('user-inv2', 'investment', [
      op(id, 'UPDATE', 2, { ...fund, currentValue: null }),
    ]);
    expect(r.status).toBe('applied');
    expect(
      (await e.as('user-inv2').get('/investments')).body[0].currentValue,
    ).toBeNull();
    expect((await pull('user-inv2', 'investment', id)).currentValue).toBeNull();
  });

  it('keeps the value when an edit does not mention it, and its date when it is unchanged', async () => {
    const u = e.as('user-inv3');
    const { body } = await u
      .post('/investments')
      .send({ ...fund, currentValue: 71500 })
      .expect(201);
    const first = (
      await u.patch(`/investments/${body.id}`).send({ currentValue: 72000 })
    ).body.valueUpdatedAt;
    const { body: edited } = await u
      .patch(`/investments/${body.id}`)
      .send({ name: 'Renamed', currentValue: 72000 })
      .expect(200);
    expect([edited.currentValue, edited.valueUpdatedAt]).toEqual([
      72000,
      first,
    ]);
  });
});

describe('CARD-11 merchant rules from the web', () => {
  it('stores, changes and removes a rule through the existing sync route', async () => {
    const id = randomUUID();
    const rule = (categoryId: string) => ({
      merchant: 'BigBasket',
      category: 'Food',
      categoryId,
      subcategoryId: '',
    });
    await push('user-rules', 'category_rule', [op(id, 'CREATE', 1, rule('food'))]);
    const first = await pull('user-rules', 'category_rule', id);
    expect([first.merchant, first.categoryId]).toEqual(['BigBasket', 'food']);
    const [r] = await push('user-rules', 'category_rule', [
      op(id, 'UPDATE', first.version + 1, rule('shopping')),
    ]);
    expect(r.status).toBe('applied');
    await push('user-rules', 'category_rule', [op(id, 'DELETE', 9, {})]);
    expect(await pull('user-rules', 'category_rule', id)).toBeUndefined();
  });
});
