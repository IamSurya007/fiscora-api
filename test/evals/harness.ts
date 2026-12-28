import type { NestExpressApplication } from '@nestjs/platform-express';
import { Client } from 'pg';
import request from 'supertest';
import { DataSource } from 'typeorm';

jest.mock('../../src/database/data-source', () => {
  const real = jest.requireActual('../../src/database/data-source');
  // The throwaway server has no TLS; everything else is the real configuration.
  return {
    ...real,
    databaseOptions: (url?: string) => ({
      ...real.databaseOptions(url),
      ssl: false,
    }),
  };
});
// Ingestion needs Redis. It is an admin-only queue and no eval touches it.
jest.mock('../../src/rag/queue/ingestion.processor', () => ({
  INGESTION_QUEUE: 'rag-ingestion',
  IngestionProcessor: class {},
}));
jest.mock('@nestjs/bullmq', () => {
  class Bull {}
  return {
    BullModule: {
      registerQueueAsync: () => ({
        module: Bull,
        providers: [{ provide: 'BullQueue_rag-ingestion', useValue: {} }],
        exports: ['BullQueue_rag-ingestion'],
      }),
    },
    InjectQueue: () =>
      jest.requireActual('@nestjs/common').Inject('BullQueue_rag-ingestion'),
  };
});

const url = (db: string) =>
  `postgres://postgres:postgres@127.0.0.1:${process.env.EVAL_PG_PORT}/${db}`;

/** Runs `fn` with a plain connection to the throwaway server. */
export async function withClient<T>(
  db: string,
  fn: (c: Client) => Promise<T>,
): Promise<T> {
  const c = new Client({ connectionString: url(db) });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

export async function createDatabase(): Promise<string> {
  const name = `eval_${process.pid}_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  await withClient('postgres', (c) => c.query(`CREATE DATABASE "${name}"`));
  return name;
}

export const dataSourceFor = (db: string) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { databaseOptions } = require('../../src/database/data-source');
  return new DataSource(databaseOptions(url(db)));
};

/** Tokens are "<uid>" and "expired"; also "user-..."; anything else is refused, like Firebase would. */
export const USERS = ['alice', 'bob', 'carol'];
/** Extra users for files whose tests each need an empty account. */
const isUser = (uid: string) => USERS.includes(uid) || /^user-\w+$/.test(uid);

export interface Evals {
  app: NestExpressApplication;
  db: DataSource;
  /** Supertest calls signed in as `uid`. */
  as: (
    uid: string,
  ) => Record<
    'get' | 'post' | 'patch' | 'put' | 'delete',
    (path: string) => request.Test
  >;
  anon: () => ReturnType<typeof request>;
  close: () => Promise<void>;
}

/** The real AppModule, its migrations and pipes, on a fresh database. */
export async function startApp(
  opts: { throttle?: boolean } = {},
): Promise<Evals> {
  process.env.DATABASE_URL = url(await createDatabase());
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { Test } = require('@nestjs/testing');
  const { AppModule } = require('../../src/app.module');
  const { configureApp } = require('../../src/bootstrap');
  const {
    FirebaseAdminService,
  } = require('../../src/auth/firebase-admin.service');
  const { ThrottlerStorage } = require('@nestjs/throttler');
  /* eslint-enable @typescript-eslint/no-require-imports */
  let builder = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(FirebaseAdminService)
    .useValue({
      verifyToken: async (t: string) => {
        if (!isUser(t))
          throw new Error('auth/argument-error secret-detail');
        return { uid: t, sub: t, email: `${t}@example.com`, name: t };
      },
      deleteUser: async () => {},
    });
  if (!opts.throttle) {
    const free = {
      totalHits: 0,
      timeToExpire: 0,
      isBlocked: false,
      timeToBlockExpire: 0,
    };
    builder = builder
      .overrideProvider(ThrottlerStorage)
      .useValue({ increment: async () => free });
  }
  const module = await builder.compile();
  const app: NestExpressApplication = module.createNestApplication({
    logger: ['error'],
  });
  configureApp(app, { NODE_ENV: 'production' });
  await app.init();
  await app.listen(0, '127.0.0.1');
  const server = app.getHttpServer();
  const as: Evals['as'] = (uid) =>
    new Proxy({} as any, {
      get: (_t, method: string) => (path: string) =>
        (request(server) as any)
          [method](path)
          .set('Authorization', `Bearer ${uid}`),
    });
  return {
    app,
    db: app.get(DataSource),
    as,
    anon: () => request(server),
    close: () => app.close(),
  };
}

/** Freezes only the clock, so timers and sockets keep working. */
export function at(istTime: string) {
  jest.useFakeTimers({
    now: new Date(`${istTime}+05:30`),
    doNotFake: [
      'hrtime',
      'nextTick',
      'performance',
      'queueMicrotask',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'requestIdleCallback',
      'cancelIdleCallback',
      'setImmediate',
      'clearImmediate',
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
    ],
  });
}
export const realClock = () => jest.useRealTimers();
