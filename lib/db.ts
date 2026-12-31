import { neon, neonConfig } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-http';
import * as schema from '@/db/schema';

// Local development only: point the Neon HTTP driver at scripts/local-neon-proxy.mjs. The driver
// sends the connection string, password included, with every query, so any endpoint that is not
// on this machine is ignored (scripts/local-target.mjs applies the same rule to the scripts).
const localProxy = URL.parse(process.env.NEON_LOCAL_PROXY ?? '');
if (localProxy && ['http:', 'https:'].includes(localProxy.protocol) && ['127.0.0.1', 'localhost', '[::1]'].includes(localProxy.hostname)
  && !localProxy.username && !localProxy.password) {
  neonConfig.fetchEndpoint = localProxy.href;
}

// HTTP queries reuse Neon gateway connections; no per-invocation TCP pool.
// DATABASE_URL should be the Neon pooled URL (hostname containing -pooler).
function databaseClient() {
  try { return neon(process.env.DATABASE_URL!); }
  catch { throw new Error('Invalid DATABASE_URL'); }
}
const sql = databaseClient();

export const db = drizzle(sql, { schema });

// Drizzle wraps a failed query with its SQL and bindings. Framework handlers may log unhandled
// errors, so discard those fields here and retain only the database conditions used by callers.
function safeDatabaseError(error: unknown): never {
  let cause = error;
  while (cause instanceof Error && cause.cause) cause = cause.cause;
  const code = (cause as { code?: unknown } | null)?.code;
  const message = cause instanceof Error ? cause.message : '';
  const condition = message === 'last_owner' ? 'last_owner' : code === '23514' &&
    ['campaign storage quota', 'session storage quota', 'recording disabled', 'global storage quota', 'project storage quota']
      .find((value) => message.startsWith('replay chunk rejected:') && message.includes(value));
  throw Object.assign(new Error(condition || 'Database operation failed'), {
    code: typeof code === 'string' && /^[A-Z0-9]{5}$/.test(code) ? code : undefined,
  });
}

const session = db._.session;
const prepare = session.prepareQuery.bind(session);
session.prepareQuery = function (...args: Parameters<typeof prepare>) {
  const query = prepare(...args);
  const execute = query.execute.bind(query);
  query.execute = (...values) => execute(...values).catch(safeDatabaseError);
  return query;
} as typeof prepare;
const batch = db.batch.bind(db);
db.batch = (...args) => batch(...args).catch(safeDatabaseError);
