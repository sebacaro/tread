// Where a connection string really connects, and whether that is this machine.
//
// A Postgres URL's host is not always the one in its authority part: node-postgres reads
// query parameters too (`?host=other.example.com` wins over `localhost`), and other clients
// read `hostaddr` or `service`. Checks on the database a script may touch therefore look at
// the target the driver will use, parsed the way node-postgres parses it.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// The parser node-postgres itself uses, resolved from pg so both always agree.
const { parse } = createRequire(require.resolve('pg'))('pg-connection-string');

const LOOPBACK = ['localhost', '127.0.0.1', '::1', '[::1]'];
// Read by other clients (libpq, psql) to pick the server; never accepted in a local check.
const REDIRECTS = ['hostaddr', 'service', 'servicefile'];
// Query parameters that only tune the connection. Any other one (host, port, user, dbname,
// options, ssl files...) can change where a client connects or as whom, so a check refuses it.
const TUNING = ['sslmode', 'channel_binding', 'connect_timeout', 'application_name'];

/**
 * Query parameters of a connection string that could override its target, in order of appearance.
 * @param {string} connectionString
 */
export function targetOverrides(connectionString) {
  const url = new URL(connectionString);
  return [...new Set(url.searchParams.keys())].filter((key) => !TUNING.includes(key));
}

/**
 * The host, port, user and database node-postgres connects to for this URL.
 * @param {string} connectionString
 */
export function effectiveTarget(connectionString) {
  const url = new URL(connectionString);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('Expected a postgres:// connection string');
  const config = parse(connectionString);
  return {
    host: String(config.host ?? ''),
    port: String(config.port || '5432'),
    user: String(config.user ?? ''),
    password: String(config.password ?? ''),
    database: String(config.database ?? ''),
    redirects: REDIRECTS.filter((key) => url.searchParams.has(key)),
  };
}

/**
 * Whether the URL's real target is a Postgres on this machine (loopback or a Unix socket), with no
 * query parameter that could send a client elsewhere.
 * @param {string} connectionString
 */
export function isLocalPostgres(connectionString) {
  try {
    const { host, redirects } = effectiveTarget(connectionString);
    return !redirects.length && !targetOverrides(connectionString).length && (LOOPBACK.includes(host) || host.startsWith('/'));
  } catch {
    return false;
  }
}

class DatabaseTargetError extends Error {}

/** Operational errors from drivers can contain query text, bindings and connection strings. */
export function databaseScriptMessage(error, fallback) {
  return error instanceof DatabaseTargetError ? 'Database URL contains a disallowed query parameter' : fallback;
}

/**
 * The connection string, or an error when a query parameter could override its target. For
 * scripts allowed to reach a remote database: they still decide on what the URL itself names.
 * @param {string} connectionString
 * @param {string} name the variable it came from, for the message
 */
export function withoutOverrides(connectionString, name) {
  let overrides;
  try { overrides = targetOverrides(connectionString); } catch { throw new Error(`${name} is not a valid connection URL`); }
  if (overrides.length) throw new DatabaseTargetError('Database URL contains a disallowed query parameter');
  return connectionString;
}

/**
 * The local Neon HTTP proxy endpoint, or an error. The Neon driver sends the whole connection
 * string, password included, to this endpoint on every query, so it must be on this machine.
 * @param {string} value
 */
export function localProxyEndpoint(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('NEON_LOCAL_PROXY must be a URL such as http://127.0.0.1:4444/sql');
  }
  if (!['http:', 'https:'].includes(url.protocol) || !LOOPBACK.includes(url.hostname) || url.username || url.password) {
    throw new Error('NEON_LOCAL_PROXY must point at this machine (127.0.0.1, localhost or [::1]); the connection string is never sent elsewhere');
  }
  return url.href;
}
