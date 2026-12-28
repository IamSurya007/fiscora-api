/**
 * Runs before anything is imported. The app reads `.env` from the working
 * directory and that file can point at production, so evals run from an empty
 * folder, with no credentials in the environment, and refuse any connection
 * that leaves this machine.
 */
import { Socket } from 'net';

process.chdir(process.env.EVAL_CWD!);
for (const key of Object.keys(process.env)) {
  if (
    /DATABASE|FIREBASE|GEMINI|GROQ|GOOGLE|QDRANT|REDIS|EMBEDDING|SHEETS|ENCRYPTION|RAG_|GRIEVANCE/.test(
      key,
    )
  ) {
    delete process.env[key];
  }
}
process.env.NODE_ENV = 'test';
process.env.QDRANT_URL = 'http://127.0.0.1:9';
process.env.EMBEDDING_SERVICE_URL = 'http://127.0.0.1:9';

const LOCAL = new Set(['127.0.0.1', 'localhost', '::1']);
const connect = Socket.prototype.connect;
export const blocked: string[] = [];
(Socket.prototype as any).connect = function (...args: any[]) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host =
    first && typeof first === 'object'
      ? (first.host ?? 'localhost')
      : typeof args[1] === 'string'
        ? args[1]
        : 'localhost';
  if (!(first && typeof first === 'object' && first.path) && !LOCAL.has(host)) {
    blocked.push(host);
    throw new Error(`Eval tried to reach ${host}`);
  }
  return (connect as any).apply(this, args);
};
