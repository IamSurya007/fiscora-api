import { rm } from 'node:fs/promises';

export default async function teardown() {
  await globalThis.__EVAL_PG__?.stop();
  // A single file runs in this process, which isolate.ts moved into the folder;
  // Windows does not delete the folder a process stands in.
  process.chdir(globalThis.__EVAL_HOME__);
  // Not rmSync: Jest may still be ending a worker that stands there, and waiting
  // without letting it go on would keep the folder in use.
  await rm(globalThis.__EVAL_DIR__, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
