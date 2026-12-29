/**
 * Database evals (API-xx in design/EVALS.md): the whole app over a real,
 * throwaway Postgres that is created for the run and deleted after it.
 *
 *   npm --prefix test/evals ci   (once; downloads the Postgres binaries)
 *   npm run test:evals
 */
// Date columns hold no zone; in UTC the app and the database agree on them.
process.env.TZ = 'UTC';

module.exports = {
  rootDir: '../..',
  roots: ['<rootDir>/test/evals'],
  testRegex: '\\.eval\\.ts$',
  moduleFileExtensions: ['js', 'json', 'ts'],
  transform: { '^.+\\.(t|j)s$': 'ts-jest' },
  testEnvironment: 'node',
  globalSetup: '<rootDir>/test/evals/global-setup.mjs',
  globalTeardown: '<rootDir>/test/evals/global-teardown.mjs',
  setupFiles: ['<rootDir>/test/evals/isolate.ts'],
  testTimeout: 60_000,
  maxWorkers: 2,
};
