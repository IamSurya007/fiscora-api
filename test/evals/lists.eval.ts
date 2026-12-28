import { Evals, startApp } from './harness';

let e: Evals;
const same = '2026-12-10T10:00:00+05:30';
const ids = (rows: any[]) => rows.map((r) => r.id);

beforeAll(async () => {
  e = await startApp();
  await e.as('alice').get('/accounts').expect(200);
  const row = (i: number, x: object) => ({
    clientId: `row-${i}`,
    operationType: 'CREATE',
    clientVersion: 1,
    payload: {
      amount: i + 1,
      category: 'Groceries',
      categoryId: 'groceries',
      date: same,
      source: 'MANUAL',
      merchant: `Shop ${i}`,
      ...x,
    },
  });
  const operations = [
    ...Array.from({ length: 130 }, (_, i) =>
      row(i, i % 3 === 0 ? { source: 'SMS', needsReview: true } : {}),
    ),
    row(200, {
      merchant: 'Cafe 50% off',
      category: 'Food & Dining',
      categoryId: 'food',
      subcategoryId: 'food.delivery',
      date: '2026-11-01T10:00:00+05:30',
    }),
    row(201, {
      merchant: 'Cafe 500 off',
      category: 'Food & Dining',
      categoryId: 'food',
      date: '2026-10-01T10:00:00+05:30',
    }),
    row(202, {
      merchant: 'a_b',
      note: 'back\\slash',
      categoryId: 'food',
      date: '2026-10-02T10:00:00+05:30',
    }),
    row(203, {
      merchant: 'aXb',
      categoryId: 'food',
      date: '2026-10-03T10:00:00+05:30',
    }),
  ];
  const r = await e
    .as('alice')
    .post('/sync/expense/batch')
    .send({ operations })
    .expect(201);
  expect(r.body.every((x: any) => x.status === 'applied')).toBe(true);
});
afterAll(() => e?.close());

async function all(query: string, limit = 50) {
  const pages: any[][] = [];
  let cursor = '';
  for (let i = 0; i < 20; i++) {
    const rows = (
      await e
        .as('alice')
        .get(`/expenses?${query}&limit=${limit}${cursor}`)
        .expect(200)
    ).body as any[];
    pages.push(rows);
    if (rows.length < limit) break;
    cursor = `&cursor=${rows[rows.length - 1].id}`;
  }
  return pages.flat();
}

it('API-21 pages through 130 rows with the same time, no repeats or gaps', async () => {
  const rows = await all('month=2026-12');
  expect(rows).toHaveLength(130);
  expect(new Set(ids(rows)).size).toBe(130);
});

describe('API-22 search', () => {
  it('pages through every match', async () => {
    const rows = await all('q=shop');
    expect(rows).toHaveLength(130);
    expect(new Set(ids(rows)).size).toBe(130);
  });

  it('crosses months in order', async () => {
    const rows = await all('q=cafe', 1);
    expect(rows.map((r) => r.merchant)).toEqual([
      'Cafe 50% off',
      'Cafe 500 off',
    ]);
  });

  it('applies category, source and to-review together, on every page', async () => {
    const rows = await all(
      'q=shop&categoryId=groceries&source=SMS&needsReview=true',
      10,
    );
    expect(rows).toHaveLength(44);
    expect(
      rows.every(
        (r) =>
          r.source === 'SMS' && r.needsReview && r.categoryId === 'groceries',
      ),
    ).toBe(true);
    expect(await all('q=shop&categoryId=food')).toEqual([]);
    expect(await all('q=shop&source=OCR')).toEqual([]);
  });

  it('matches a subcategory id, and the old category name', async () => {
    expect(
      (await all('q=cafe&categoryId=food.delivery')).map((r) => r.merchant),
    ).toEqual(['Cafe 50% off']);
    expect(await all('q=cafe&categoryId=food')).toHaveLength(2);
    expect(
      await all(`q=cafe&category=${encodeURIComponent('Food & Dining')}`),
    ).toHaveLength(2);
  });

  it('treats %, _ and backslash as text', async () => {
    expect(
      (await all(`q=${encodeURIComponent('50%')}`)).map((r) => r.merchant),
    ).toEqual(['Cafe 50% off']);
    expect((await all('q=a_b')).map((r) => r.merchant)).toEqual(['a_b']);
    expect(
      (await all(`q=${encodeURIComponent('k\\s')}`)).map((r) => r.merchant),
    ).toEqual(['a_b']);
  });

  it('finds an amount typed the Indian way', async () => {
    await e
      .as('alice')
      .post('/expenses')
      .send({
        amount: 123456.5,
        category: 'Rent',
        date: '2026-09-01T10:00:00+05:30',
      })
      .expect(201);
    expect(
      (await all(`q=${encodeURIComponent('₹1,23,456.50')}`)).map(
        (r) => r.amount,
      ),
    ).toEqual([123456.5]);
  });

  it("refuses a cursor that is not one of the user's rows, instead of starting again", async () => {
    await e.as('alice').get('/expenses?q=shop&cursor=nope').expect(400);
    await e.as('alice').get('/expenses?month=2026-12&cursor=nope').expect(400);
    const [mine] = await all('month=2026-12');
    await e
      .as('bob')
      .get(`/expenses?month=2026-12&cursor=${mine.id}`)
      .expect(400);
  });

  it('keeps going when the row at the cursor was just deleted', async () => {
    const first = (
      await e.as('alice').get('/expenses?q=shop&limit=50').expect(200)
    ).body;
    const last = first[49];
    await e.as('alice').delete(`/expenses/${last.id}`).expect(200);
    const next = (
      await e
        .as('alice')
        .get(`/expenses?q=shop&limit=50&cursor=${last.id}`)
        .expect(200)
    ).body;
    expect(next).toHaveLength(50);
    expect(ids(next).some((i: string) => ids(first).includes(i))).toBe(false);
  });
});
