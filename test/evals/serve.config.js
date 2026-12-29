/**
 * The same app and throwaway Postgres as the evals, kept running for the web's
 * browser tests (fiscora-web/e2e/real). Started by them, never on its own.
 */
module.exports = {
  ...require('./jest.config'),
  testRegex: '/serve\\.ts$',
};
