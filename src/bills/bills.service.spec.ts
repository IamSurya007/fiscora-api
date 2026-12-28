import { BillsService } from './bills.service';

const repo = (rows: any[]) => ({ find: jest.fn(() => Promise.resolve(rows)) });
const service = (loans: any[], accounts: any[] = []) =>
  new BillsService(
    repo([]) as any,
    {
      ...repo(accounts),
      update: jest.fn(() => Promise.resolve()),
    } as any,
    repo(loans) as any,
  );
const loan = (over: object) => ({
  id: 'l1',
  name: 'Ravi',
  type: 'TAKEN',
  status: 'ACTIVE',
  principal: 10000,
  total: 10000,
  repayments: [],
  ...over,
});
/** 02:00 IST on 28 Dec, still the 27th in UTC. */
const now = new Date('2026-12-28T02:00:00+05:30');

describe('BillsService.upcoming', () => {
  it('uses the IST date for today', async () => {
    const [b] = await service([
      loan({ repaymentDate: new Date('2026-12-28') }),
    ]).upcoming('u1', 45, now);
    expect(b).toMatchObject({ dueDate: '2026-12-28', overdue: false });
  });

  it('keeps an overdue loan and asks for what is left', async () => {
    const [b] = await service([
      loan({
        repaymentDate: new Date('2026-12-26'),
        repayments: [{ id: 'r', date: '2026-12-01', amount: 4000 }],
      }),
    ]).upcoming('u1', 45, now);
    expect(b).toMatchObject({
      dueDate: '2026-12-26',
      amount: 6000,
      overdue: true,
      direction: 'out',
    });
  });

  it('asks for one instalment of an EMI loan', async () => {
    const [b] = await service([
      loan({
        isEmi: true,
        interestRate: 0,
        tenureMonths: 10,
        emiStartDate: '2027-01-07',
        repaymentDate: new Date('2027-10-07'),
      }),
    ]).upcoming('u1', 45, now);
    expect(b).toMatchObject({ dueDate: '2027-01-07', amount: 1000 });
  });

  it('leaves out paid, fully repaid and undated loans', async () => {
    const date = new Date('2026-12-30');
    const bills = await service([
      loan({ repaymentDate: date, status: 'PAID' }),
      loan({
        repaymentDate: date,
        repayments: [{ id: 'r', date: '2026-12-01', amount: 10000 }],
      }),
      loan({}),
    ]).upcoming('u1', 45, now);
    expect(bills).toEqual([]);
  });
});
