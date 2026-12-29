import { existsSync, writeFileSync } from 'fs';
import type { AddressInfo } from 'net';
import { startApp } from './harness';

/** Writes its address to SERVE_FILE and runs until that file is deleted. */
it(
  'serves the API',
  async () => {
    const file = process.env.SERVE_FILE!;
    const e = await startApp();
    const { port } = e.app.getHttpServer().address() as AddressInfo;
    writeFileSync(file, `http://127.0.0.1:${port}`);
    const end = Date.now() + 15 * 60_000;
    while (existsSync(file) && Date.now() < end) {
      await new Promise((r) => setTimeout(r, 300));
    }
    await e.close();
  },
  16 * 60_000,
);
