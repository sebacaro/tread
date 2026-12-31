// Where destructive database tests may run: a Postgres on this machine, named by the URL itself.
// Tests that create, drop or wipe databases and schemas call these before connecting. A query
// string is refused outright (node-postgres reads ?host=, ?port=, ?user= and more from it), and
// the decision uses the target the driver really connects to (scripts/local-target.mjs).
import { effectiveTarget, isLocalPostgres } from '../scripts/local-target.mjs';

/**
 * The validated connection string, or an error.
 * @param {string | undefined} value
 * @param {string} name the variable it came from
 * @param {string} [database] the only database name allowed
 */
export function localTestUrl(value, name, database) {
  let url;
  try { url = new URL(value ?? ''); } catch { throw new Error(`${name} must be a postgres:// URL of a local disposable server`); }
  if (url.search || url.hash) throw new Error(`${name} must not have a query string or fragment: it can change the server the driver connects to`);
  if (!isLocalPostgres(url.href)) throw new Error(`${name} must point at a Postgres on this machine (127.0.0.1, localhost, ::1 or a socket)`);
  if (database !== undefined && effectiveTarget(url.href).database !== database) throw new Error(`${name} must name the database ${database}`);
  return url.href;
}

/** RESEARCH_TEST_PG_URL validated, or undefined when it is not set (the tests then skip). */
export function localTestServer(env = process.env) {
  return env.RESEARCH_TEST_PG_URL ? localTestUrl(env.RESEARCH_TEST_PG_URL, 'RESEARCH_TEST_PG_URL') : undefined;
}

/** SECURITY_TEST_DATABASE_URL validated: local and exactly the security_disposable database. */
export function securityTestDatabase(env = process.env) {
  return localTestUrl(env.SECURITY_TEST_DATABASE_URL, 'SECURITY_TEST_DATABASE_URL', 'security_disposable');
}

/** The URL of another database on the same validated server. */
export function databaseOn(serverUrl, database) {
  if (!/^[a-z0-9_]+$/.test(database)) throw new Error('Test database names are lowercase letters, digits and underscores');
  const url = new URL(localTestUrl(serverUrl, 'the test server URL'));
  url.pathname = `/${database}`;
  return url.href;
}
