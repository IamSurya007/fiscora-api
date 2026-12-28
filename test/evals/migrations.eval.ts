import { createDatabase, dataSourceFor, withClient } from './harness';
import { DataSource } from 'typeorm';

const schema = (db: string) =>
  withClient(db, async (c) => ({
    columns: (
      await c.query(
        `SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema='public' ORDER BY 1,2`,
      )
    ).rows,
    indexes: (
      await c.query(
        `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname='public' ORDER BY 1`,
      )
    ).rows,
  }));

async function upTo(ds: DataSource, last: string | null) {
  const names = ds.migrations
    .map((m) => m.name ?? m.constructor.name)
    .sort((a, b) => Number(a.slice(-13)) - Number(b.slice(-13)));
  return last === null
    ? names
    : names.slice(0, names.findIndex((n) => n.endsWith(last)) + 1);
}

describe('API-70 migrations', () => {
  let db: string;
  let ds: DataSource;
  beforeEach(async () => {
    db = await createDatabase();
    ds = await dataSourceFor(db).initialize();
  });
  afterEach(() => ds.destroy());

  it('match the entities exactly (nothing left to generate)', async () => {
    await ds.runMigrations();
    const pending = await ds.driver.createSchemaBuilder().log();
    expect(pending.upQueries.map((q) => q.query)).toEqual([]);
  });

  it('are additive, safe to run twice, and can be undone', async () => {
    const all = await upTo(ds, null);
    const added = all.filter((n) => Number(n.slice(-13)) > 1798600000000);
    expect(added.length).toBeGreaterThan(0);
    const byName = new Map(
      ds.migrations.map((m) => [m.name ?? m.constructor.name, m]),
    );
    const run = async (name: string, dir: 'up' | 'down') => {
      const qr = ds.createQueryRunner();
      try {
        await byName.get(name)![dir](qr);
      } finally {
        await qr.release();
      }
    };
    for (const n of all.filter((x) => !added.includes(x))) await run(n, 'up');
    await ds.query(
      `INSERT INTO users (id,email,name) VALUES ('u1','a@example.com','A')`,
    );
    await ds.query(
      `INSERT INTO parties (id,"userId",name) VALUES ('p1','u1','P')`,
    );
    await ds.query(
      `INSERT INTO ledger_entries (id,"userId","partyId",date,amount,direction) VALUES ('e1','u1','p1','2026-12-01',5.55,'gave')`,
    );
    const before = await schema(db);
    const rows = () =>
      ds.query(
        `SELECT p.*, e.id AS entry, e.amount FROM parties p JOIN ledger_entries e ON e."partyId" = p.id`,
      );
    const [old] = await rows();

    for (const n of added) await run(n, 'up');
    const after = await schema(db);
    for (const c of before.columns) expect(after.columns).toContainEqual(c);
    for (const i of before.indexes) expect(after.indexes).toContainEqual(i);
    for (const n of added) await run(n, 'up');
    expect(await schema(db)).toEqual(after);
    expect((await rows())[0]).toMatchObject(old);

    for (const n of [...added].reverse()) await run(n, 'down');
    for (const n of [...added].reverse()) await run(n, 'down');
    expect(await schema(db)).toEqual(before);
    expect(await rows()).toEqual([old]);
  });
});
