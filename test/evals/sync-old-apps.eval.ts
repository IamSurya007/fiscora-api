import { randomUUID } from 'crypto';
import { Evals, startApp } from './harness';

/**
 * Edits from phones, with every key they really send: `released` is toSyncJson() of mobile v1.3.0, `current` that of
 * the version in development. Neither knows every field the web can set, and none of those may be lost.
 */
let e: Evals;
beforeAll(async () => {
  e = await startApp();
});
afterAll(() => e?.close());

const at = '2026-12-05T04:30:00.000Z';
const phone = {
  account: (r: any) => ({
    name: r.name,
    type: r.type,
    institution: '',
    currentBalance: r.currentBalance,
    current_balance: r.currentBalance,
    creditLimit: r.creditLimit,
    credit_limit: r.creditLimit,
    colorValue: r.colorValue,
    color_value: r.colorValue,
    iconName: 'account_balance',
    icon_name: 'account_balance',
    isArchived: false,
    is_archived: false,
    createdAt: r.createdAt,
    created_at: r.createdAt,
  }),
  loan: (r: any) => ({
    type: r.type,
    name: r.name,
    principal: r.principal,
    total: r.total,
    interestRate: r.interestRate,
    repaymentDate: r.repaymentDate,
    status: r.status,
    notes: r.notes,
    createdAt: r.createdAt,
  }),
  investment: (r: any) => ({
    type: r.type,
    name: r.name,
    monthlyAmount: r.monthlyAmount,
    principal: r.principal,
    maturityAmount: r.maturityAmount,
    durationMonths: r.durationMonths,
    startDate: r.startDate,
    maturityDate: r.maturityDate,
    institution: r.institution,
  }),
  expense: (r: any) => ({
    amount: r.amount,
    category: r.category,
    subcategory: r.subcategory,
    categoryId: r.categoryId,
    subcategoryId: r.subcategoryId,
    note: r.note,
    date: r.date,
    method: r.method,
    source: r.source,
    merchant: r.merchant,
    accountId: r.accountId,
    createdAt: r.createdAt,
    isCountedAsSpend: r.isCountedAsSpend,
    is_counted_as_spend: r.isCountedAsSpend,
  }),
};
const current = {
  account: (r: any) => ({
    ...phone.account(r),
    openingBalance: r.openingBalance,
    statementDay: r.statementDay,
    dueDay: r.dueDay,
    ownership: r.ownership,
  }),
  investment: (r: any) => ({
    ...phone.investment(r),
    currentValue: r.currentValue,
  }),
};

type Kind = keyof typeof phone;
const table: Record<Kind, string> = {
  account: 'accounts',
  loan: 'loans',
  investment: 'investments',
  expense: 'expenses',
};
const web: Record<Kind, object> = {
  account: {
    name: 'SBI',
    type: 'credit_card',
    currentBalance: 500,
    creditLimit: 90000,
    accountNumberLast4: '4132',
    statementDay: 5,
    dueDay: 20,
    ownership: 'business',
    colorValue: 4278190335,
  },
  loan: {
    type: 'TAKEN',
    name: 'Car',
    principal: 700000,
    total: 861720,
    interestRate: 8.5,
    isEmi: true,
    tenureMonths: 60,
    emiAmount: 14362,
    emiStartDate: '2026-04-26',
    emiDayOfMonth: 26,
    notes: 'n',
  },
  investment: {
    type: 'MF',
    name: 'Fund',
    monthlyAmount: 0,
    principal: 50000,
    maturityAmount: 61605,
    durationMonths: 24,
    startDate: '2026-01-01',
    maturityDate: '2028-01-01',
    interestRate: 11,
    currentValue: 58200,
    institution: 'Zed',
  },
  expense: {
    amount: 300,
    category: 'Groceries',
    categoryId: 'groceries',
    date: at,
    merchant: 'M',
    splits: [
      { categoryId: 'food', amount: 100 },
      { categoryId: 'groceries', amount: 200 },
    ],
    spreadMonths: 3,
    scope: 'business',
    tdsAmount: 30,
    note: 'n',
  },
};
/** Changed by any edit. */
const STAMPS = ['version', 'updatedAt'];

const push = async (uid: string, type: string, operations: object[]) =>
  (await e.as(uid).post(`/sync/${type}/batch`).send({ operations }).expect(201))
    .body as any[];
const update = (clientId: string, clientVersion: number, payload: object) => ({
  clientId,
  operationType: 'UPDATE',
  clientVersion,
  payload,
});
const pulled = async (uid: string, type: string, clientId: string) =>
  (await e.as(uid).get(`/sync/${type}`).expect(200)).body.records.find(
    (r: any) => r.clientId === clientId,
  );
const stored = async (type: Kind, clientId: string) =>
  (
    await e.db.query(`SELECT * FROM ${table[type]} WHERE "clientId" = $1`, [
      clientId,
    ])
  )[0];
const onWeb = async (uid: string, type: Kind, over: object = {}) => {
  const clientId = randomUUID();
  const { body } = await e
    .as(uid)
    .post(`/${table[type]}`)
    .send({ ...web[type], clientId, ...over })
    .expect(201);
  return { id: body.id as string, clientId };
};

describe('an edit from the released app keeps what only the web sets', () => {
  // One operation runs on its own, several run together: different code writes them.
  describe.each([1, 3])('%i at a time', (n) => {
    it.each(Object.keys(web) as Kind[])('%s', async (type) => {
      const uid = `user-old${type}${n}`;
      const made: { id: string; clientId: string }[] = [];
      for (let i = 0; i < n; i++) made.push(await onWeb(uid, type));
      const before = await Promise.all(
        made.map((m) => stored(type, m.clientId)),
      );
      const ops: object[] = [];
      for (const m of made) {
        const r = await pulled(uid, type, m.clientId);
        ops.push(
          update(m.clientId, r.version, {
            ...phone[type](r.payload),
            [type === 'expense' ? 'note' : 'name']: 'Edited',
          }),
        );
      }
      const replies = await push(uid, type, ops);
      expect(replies.map((r) => r.status)).toEqual(made.map(() => 'applied'));
      for (const [i, m] of made.entries()) {
        const after = await stored(type, m.clientId);
        const changed = Object.keys(after).filter(
          (k) =>
            !STAMPS.includes(k) &&
            JSON.stringify(after[k]) !== JSON.stringify(before[i][k]),
        );
        expect(changed).toEqual([type === 'expense' ? 'note' : 'name']);
        expect(after.version).toBe(before[i].version + 1);
      }
    });
  });
});

describe('accountNumberLast4', () => {
  it.each([
    ['missing', {}],
    ['blank', { accountNumberLast4: '' }],
    ['null', { accountNumberLast4: null }],
  ])('%s from a phone leaves the stored digits', async (_, over) => {
    const { clientId } = await onWeb('user-digits', 'account');
    const r = await pulled('user-digits', 'account', clientId);
    await push('user-digits', 'account', [
      update(clientId, r.version, {
        ...current.account(r.payload),
        name: 'X',
        ...over,
      }),
    ]);
    expect(await stored('account', clientId)).toMatchObject({
      name: 'X',
      accountNumberLast4: '4132',
      dueDay: 20,
    });
  });

  it('a phone that does send digits sets them', async () => {
    const { clientId } = await onWeb('user-digits', 'account');
    await push('user-digits', 'account', [
      update(clientId, 1, {
        ...phone.account(web.account),
        accountNumberLast4: '9999',
      }),
    ]);
    expect((await stored('account', clientId)).accountNumberLast4).toBe('9999');
  });

  it('the web can still clear them, and a phone edit afterwards does not bring them back', async () => {
    const { id, clientId } = await onWeb('user-digits', 'account');
    await e
      .as('user-digits')
      .patch(`/accounts/${id}`)
      .send({ accountNumberLast4: '' })
      .expect(200);
    expect((await stored('account', clientId)).accountNumberLast4).toBeFalsy();
    const r = await pulled('user-digits', 'account', clientId);
    await push('user-digits', 'account', [
      update(clientId, r.version, { ...phone.account(r.payload), name: 'Y' }),
    ]);
    expect(await stored('account', clientId)).toMatchObject({ name: 'Y' });
    expect((await stored('account', clientId)).accountNumberLast4).toBeFalsy();
  });
});

describe('what a phone does know, it can still clear', () => {
  it('billing days, notes, repayment date and current value', async () => {
    const acc = await onWeb('user-clear', 'account');
    const a = await pulled('user-clear', 'account', acc.clientId);
    await push('user-clear', 'account', [
      update(acc.clientId, a.version, {
        ...current.account(a.payload),
        statementDay: null,
        dueDay: null,
      }),
    ]);
    expect(await stored('account', acc.clientId)).toMatchObject({
      statementDay: null,
      dueDay: null,
      accountNumberLast4: '4132',
    });

    const loan = await onWeb('user-clear', 'loan', {
      isEmi: false,
      tenureMonths: undefined,
      emiAmount: undefined,
      emiStartDate: undefined,
      emiDayOfMonth: undefined,
      repaymentDate: '2027-01-01',
    });
    const l = await pulled('user-clear', 'loan', loan.clientId);
    await push('user-clear', 'loan', [
      update(loan.clientId, l.version, {
        ...phone.loan(l.payload),
        notes: '',
        repaymentDate: null,
      }),
    ]);
    expect(await stored('loan', loan.clientId)).toMatchObject({
      notes: null,
      repaymentDate: null,
    });

    const inv = await onWeb('user-clear', 'investment');
    const i = await pulled('user-clear', 'investment', inv.clientId);
    await push('user-clear', 'investment', [
      update(inv.clientId, i.version, {
        ...current.investment(i.payload),
        currentValue: null,
      }),
    ]);
    expect(await stored('investment', inv.clientId)).toMatchObject({
      currentValue: null,
      valueUpdatedAt: null,
      interestRate: 11,
    });
  });
});

it('the date of an investment value moves with the value only', async () => {
  const { clientId } = await onWeb('user-value', 'investment');
  await e.db.query(
    `UPDATE investments SET "valueUpdatedAt" = '2026-01-15T06:00:00Z' WHERE "clientId" = $1`,
    [clientId],
  );
  const first = (await stored('investment', clientId)).valueUpdatedAt.getTime();
  const r = await pulled('user-value', 'investment', clientId);
  const send = (version: number, over: object) =>
    push('user-value', 'investment', [
      update(clientId, version, { ...current.investment(r.payload), ...over }),
    ]);
  await send(1, { name: 'Renamed' });
  expect((await stored('investment', clientId)).valueUpdatedAt.getTime()).toBe(
    first,
  );
  await send(2, { currentValue: 60000 });
  expect(
    (await stored('investment', clientId)).valueUpdatedAt.getTime(),
  ).toBeGreaterThan(first);
});

describe('transfers edited in the released app', () => {
  const transfer = async (uid: string) => {
    const from = await onWeb(uid, 'account', {
      type: 'bank',
      name: 'From',
      currentBalance: 1000,
    });
    const to = await onWeb(uid, 'account', {
      type: 'bank',
      name: 'To',
      currentBalance: 0,
    });
    const t = await onWeb(uid, 'expense', {
      amount: 400,
      accountId: from.clientId,
      transferAccountId: to.clientId,
      splits: undefined,
      spreadMonths: undefined,
      scope: undefined,
      tdsAmount: undefined,
    });
    const balances = async () => {
      const list = (await e.as(uid).get('/accounts').expect(200)).body as any[];
      return [from, to].map(
        (a) => list.find((x) => x.id === a.id).currentBalance,
      );
    };
    return { t, to, balances, r: await pulled(uid, 'expense', t.clientId) };
  };

  it('a new note leaves both balances alone', async () => {
    const { t, balances, r } = await transfer('user-move1');
    const before = await balances();
    expect(before).toEqual([600, 400]);
    await push('user-move1', 'expense', [
      update(t.clientId, r.version, { ...phone.expense(r.payload), note: 'x' }),
    ]);
    expect(await balances()).toEqual(before);
  });

  it('another category makes it an ordinary payment', async () => {
    const { t, balances, r } = await transfer('user-move2');
    await push('user-move2', 'expense', [
      update(t.clientId, r.version, {
        ...phone.expense(r.payload),
        category: 'Groceries',
        categoryId: 'groceries',
        subcategoryId: '',
      }),
    ]);
    expect(await balances()).toEqual([600, 0]);
    expect((await stored('expense', t.clientId)).transferAccountId).toBeNull();
  });
});

describe('version and conflict rules with real payloads', () => {
  it('an out-of-date edit is a conflict that shows the digits, and changes nothing', async () => {
    const { id, clientId } = await onWeb('user-rules', 'account');
    const r = await pulled('user-rules', 'account', clientId);
    await e
      .as('user-rules')
      .patch(`/accounts/${id}`)
      .send({ name: 'Web' })
      .expect(200);
    const [reply] = await push('user-rules', 'account', [
      update(clientId, r.version, {
        ...phone.account(r.payload),
        name: 'Phone',
      }),
    ]);
    expect(reply).toMatchObject({
      status: 'conflict',
      serverVersion: 2,
      remotePayload: { name: 'Web', accountNumberLast4: '4132', dueDay: 20 },
    });
    expect(await stored('account', clientId)).toMatchObject({
      name: 'Web',
      version: 2,
    });
    // The user keeps the phone's version: sent again on top of the one just seen.
    const [kept] = await push('user-rules', 'account', [
      update(clientId, reply.serverVersion, {
        ...phone.account(r.payload),
        name: 'Phone',
      }),
    ]);
    expect(kept).toMatchObject({ status: 'applied', serverVersion: 3 });
    expect(await stored('account', clientId)).toMatchObject({
      name: 'Phone',
      accountNumberLast4: '4132',
      dueDay: 20,
    });
  });

  it('fields the phone does not send are no conflict of their own', async () => {
    const { id, clientId } = await onWeb('user-rules', 'account');
    const r = await pulled('user-rules', 'account', clientId);
    await e
      .as('user-rules')
      .patch(`/accounts/${id}`)
      .send({ accountNumberLast4: '1111', dueDay: 9 })
      .expect(200);
    const [reply] = await push('user-rules', 'account', [
      update(clientId, r.version, phone.account(r.payload)),
    ]);
    expect(reply.status).toBe('applied');
    expect(await stored('account', clientId)).toMatchObject({
      accountNumberLast4: '1111',
      dueDay: 9,
    });
  });

  it('a create sent again does not count as an edit, and a second edit on an old version is a conflict', async () => {
    const clientId = randomUUID();
    const p = {
      ...phone.account({ ...web.account, createdAt: at }),
      name: 'New',
    };
    const create = {
      clientId,
      operationType: 'CREATE',
      clientVersion: 1,
      payload: p,
    };
    await push('user-rules', 'account', [create]);
    const { id } = await stored('account', clientId);
    await e.db.query(
      `UPDATE accounts SET "accountNumberLast4" = '4132' WHERE id = $1`,
      [id],
    );
    const [again] = await push('user-rules', 'account', [create]);
    expect(again).toMatchObject({ status: 'applied', serverVersion: 1 });
    expect((await stored('account', clientId)).accountNumberLast4).toBe('4132');
    const two = await push('user-rules', 'account', [
      update(clientId, 1, { ...p, name: 'One' }),
      update(clientId, 1, { ...p, name: 'Two' }),
    ]);
    expect(two.map((x) => x.status)).toEqual(['applied', 'conflict']);
    expect((await stored('account', clientId)).name).toBe('One');
  });
});
