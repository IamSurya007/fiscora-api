import { rmSync } from 'node:fs';

export default async function teardown() {
  await globalThis.__EVAL_PG__?.stop();
  rmSync(globalThis.__EVAL_DIR__, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
