import { at, Evals, realClock, startApp } from './harness';

let e: Evals;
beforeEach(async () => {
  e = await startApp();
});
afterEach(async () => {
  realClock();
  await e?.close();
});
const bills = async (q = '') =>
  (await e.as('alice').get(`/bills/upcoming${q}`).expect(200)).body as any[];
const loan = (body: object) =>
  e
    .as('alice')
    .post('/loans')
    .send({
      type: 'TAKEN',
      name: 'Ravi',
      principal: 10000,
      total: 10000,
      ...body,
    })
    .expect(201);
const card = (dueDay: number, currentBalance = 500) =>
  e
    .as('alice')
    .post('/accounts')
    .send({ name: 'Card', type: 'credit_card', currentBalance, dueDay })
    .expect(201);

describe('API-11 today is the IST date', () => {
  it('at 02:00 IST a loan due today is not overdue and a card due today is still this month', async () => {
    at('2026-12-28T02:00:00'); // 20:30 on the 27th in UTC
    await loan({ repaymentDate: '2026-12-28' });
    await card(28);
    await card(27);
    expect((await bills()).map((b) => [b.kind, b.dueDate])).toEqual([
      ['card', '2026-12-28'],
      ['loan', '2026-12-28'],
      ['card', '2027-01-27'],
    ]);
  });

  it('the last day of the window is counted in IST too', async () => {
    at('2026-12-28T02:00:00');
    await loan({ repaymentDate: '2026-12-31' });
    await loan({ name: 'Later', repaymentDate: '2027-01-01' });
    expect((await bills('?days=3')).map((b) => b.name)).toEqual(['Ravi']);
  });

  it('dates a payment made at 00:30 IST on the right day', async () => {
    at('2026-12-28T10:00:00');
    for (const m of ['2026-09', '2026-10', '2026-11', '2026-12']) {
      await e
        .as('alice')
        .post('/expenses')
        .send({
          amount: 649,
          merchant: 'Netflix',
          category: 'Entertainment',
          date: `${m}-05T00:30:00+05:30`,
        })
        .expect(201);
    }
    expect(await bills()).toEqual([
      expect.objectContaining({
        kind: 'recurring',
        name: 'Netflix',
        dueDate: '2027-01-05',
        cadence: 'monthly',
      }),
    ]);
  });
});

describe('API-12 loans', () => {
  beforeEach(() => at('2026-12-28T10:00:00'));

  it('includes a loan that is overdue, first in the list', async () => {
    await card(2);
    await loan({ repaymentDate: '2026-12-26' });
    expect((await bills()).map((b) => [b.kind, b.dueDate, b.amount])).toEqual([
      ['loan', '2026-12-26', 10000],
      ['card', '2027-01-02', 500],
    ]);
  });

  it('asks for one instalment of an EMI loan, not the whole loan', async () => {
    await loan({
      name: 'Car loan',
      principal: 120000,
      total: 120000,
      isEmi: true,
      interestRate: 0,
      tenureMonths: 12,
      emiStartDate: '2027-01-07',
    });
    const [b] = await bills();
    expect(b).toMatchObject({
      kind: 'loan',
      name: 'Car loan',
      amount: 10000,
      dueDate: '2027-01-07',
    });
    expect(b.loanId).toEqual(expect.any(String));
  });

  it('moves to the next instalment once one is paid, and reports a missed one', async () => {
    const l = (
      await loan({
        name: 'Car loan',
        principal: 120000,
        total: 120000,
        isEmi: true,
        interestRate: 0,
        tenureMonths: 12,
        emiStartDate: '2026-12-20',
      })
    ).body;
    expect((await bills()).map((b) => b.dueDate)).toEqual(['2026-12-20']);
    await e
      .as('alice')
      .post(`/loans/${l.id}/repayments`)
      .send({ date: '2026-12-28', amount: 10000 })
      .expect(201);
    expect((await bills()).map((b) => [b.dueDate, b.amount])).toEqual([
      ['2027-01-20', 10000],
    ]);
  });

  it('asks for what is left after repayments, and drops paid or fully repaid loans', async () => {
    const l = (await loan({ repaymentDate: '2027-01-02' })).body;
    await e
      .as('alice')
      .post(`/loans/${l.id}/repayments`)
      .send({ date: '2026-12-28', amount: 4000 })
      .expect(201);
    expect((await bills())[0].amount).toBe(6000);
    await e
      .as('alice')
      .patch(`/loans/${l.id}`)
      .send({ status: 'PAID' })
      .expect(200);
    expect(await bills()).toEqual([]);
    await loan({ name: 'No date' });
    expect(await bills()).toEqual([]);
  });

  it('marks money owed to the user as incoming and keeps it out of safe to spend', async () => {
    await loan({
      type: 'GIVEN',
      name: 'Meera',
      principal: 900,
      total: 900,
      repaymentDate: '2026-12-30',
    });
    await loan({ repaymentDate: '2026-12-26', principal: 400, total: 400 });
    expect((await bills()).map((b) => [b.name, b.direction])).toEqual([
      ['Ravi', 'out'],
      ['Meera', 'in'],
    ]);
    const s = (await e.as('alice').get('/budgets/2026-12/status').expect(200))
      .body.safeToSpend;
    expect(s.upcomingBills).toBe(400);
  });
});

describe('API-13 card due on the 31st', () => {
  it.each([
    ['2027-02-10T10:00:00', '2027-02-28'],
    ['2028-02-10T10:00:00', '2028-02-29'],
    ['2027-04-10T10:00:00', '2027-04-30'],
    ['2027-04-30T23:50:00', '2027-04-30'],
    ['2027-05-01T00:10:00', '2027-05-31'],
  ])('at %s it is due %s', async (now, due) => {
    at(now);
    await card(31);
    expect((await bills()).map((b) => b.dueDate)).toEqual([due]);
  });
});
