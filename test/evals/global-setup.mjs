import EmbeddedPostgres from 'embedded-postgres';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

export default async function setup() {
  const port = await freePort();
  const dir = mkdtempSync(join(process.env.EVAL_TMP ?? tmpdir(), 'fiscora-evals-'));
  mkdirSync(join(dir, 'cwd'));
  const pg = new EmbeddedPostgres({
    databaseDir: join(dir, 'data'),
    user: 'postgres',
    password: 'postgres',
    port,
    // Removed in global-teardown, which waits for Windows to release the files.
    persistent: true,
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    postgresFlags: ['-c', 'listen_addresses=127.0.0.1', '-c', 'fsync=off', '-c', 'timezone=UTC'],
    onLog: () => {},
    onError: () => {},
  });
  await pg.initialise();
  await pg.start();
  globalThis.__EVAL_PG__ = pg;
  globalThis.__EVAL_DIR__ = dir;
  globalThis.__EVAL_HOME__ = process.cwd();
  process.env.EVAL_CWD = join(dir, 'cwd');
  process.env.EVAL_PG_PORT = String(port);
}
