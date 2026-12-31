// Local development only. The app talks to Neon over HTTP; this answers that
// protocol on top of a regular local Postgres so it can run without Neon.
//   LOCAL_PG_URL=postgres://user:password@127.0.0.1:5432/my_db node scripts/local-neon-proxy.mjs
//   then run the app with NEON_LOCAL_PROXY=http://127.0.0.1:4444/sql and the same DATABASE_URL
//
// NEON_LOCAL_PROXY must name this machine: the driver sends the whole connection string,
// password included, with every query, and the app and scripts refuse any other host.
//
// It listens on loopback only and answers a request only when the connection string the
// driver sends (Neon-Connection-String) names the same user, password, host, port and
// database as LOCAL_PG_URL, as node-postgres reads them (query parameters included). A caller therefore needs the credentials Postgres itself asks
// for. Requests from a browser page (with an Origin header) or for another Host are refused.
import { timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { effectiveTarget, isLocalPostgres, targetOverrides } from './local-target.mjs';

/** The parts of a connection string that identify who may connect to which database. */
function identity(value) {
  try {
    // The target the driver would really use: a query parameter can name another host or database.
    const { user, password, host, port, database, redirects } = effectiveTarget(value);
    if (!user || !password || !database || redirects.length || targetOverrides(value).length) return null;
    return JSON.stringify([user, password, host === 'localhost' ? '127.0.0.1' : host, port, database]);
  } catch {
    return null;
  }
}

function sameIdentity(expected, header) {
  const actual = typeof header === 'string' ? identity(header) : null;
  if (!actual) return false;
  const [a, b] = [Buffer.from(expected), Buffer.from(actual)];
  return a.length === b.length && timingSafeEqual(a, b);
}

/** accept: the connection string clients must send; tests pass the one their driver uses. */
export function startProxy(connectionString, port = 4444, { accept = connectionString } = {}) {
  // The host node-postgres will really use, query parameters included.
  if (!isLocalPostgres(connectionString)) throw new Error('local-neon-proxy only connects to a local Postgres');
  const expected = identity(accept);
  if (!identity(connectionString) || !expected) throw new Error('local-neon-proxy requires an explicit user, password and database');
  const pool = new pg.Pool({ connectionString, port: Number(effectiveTarget(connectionString).port) });

  async function run(client, { query, params }, arrayMode) {
    // The driver parses values itself, so hand it the raw Postgres text.
    const result = await client.query({ text: query, values: params, rowMode: arrayMode ? 'array' : undefined, types: { getTypeParser: () => (value) => value } });
    return {
      command: result.command, rowCount: result.rowCount, rows: result.rows,
      fields: result.fields.map(({ name, dataTypeID }) => ({ name, dataTypeID })),
    };
  }

  const server = createServer(async (request, response) => {
    const send = (status, body) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (request.method !== 'POST' || request.url !== '/sql') return send(404, { message: 'not found' });
    const hostHeader = (request.headers.host ?? '').replace(/:\d+$/, '');
    if (request.headers.origin !== undefined || !['127.0.0.1', 'localhost'].includes(hostHeader)) {
      return send(403, { message: 'forbidden' });
    }
    if (!sameIdentity(expected, request.headers['neon-connection-string'])) return send(401, { message: 'unauthorized' });
    let client;
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const arrayMode = request.headers['neon-array-mode'] === 'true';
      client = await pool.connect();
      if (!body.queries) return send(200, await run(client, body, arrayMode));
      await client.query('begin');
      try {
        const results = [];
        for (const item of body.queries) results.push(await run(client, item, arrayMode));
        await client.query('commit');
        send(200, { results });
      } catch (error) {
        await client.query('rollback');
        throw error;
      }
    } catch (error) {
      send(400, { message: error.message, code: error.code });
    } finally {
      client?.release();
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${server.address().port}/sql`,
      close: async () => {
        await new Promise((done) => server.close(done));
        await pool.end();
      },
    }));
  });
}

/** PROXY_PORT as a port number: empty or unset means 4444, never an ephemeral port. */
export function proxyPort(value) {
  if (value === undefined || value.trim() === '') return 4444;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PROXY_PORT must be a port number between 1 and 65535');
  return port;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (existsSync('.env.local')) process.loadEnvFile('.env.local');
  const { url } = await startProxy(process.env.LOCAL_PG_URL ?? '', proxyPort(process.env.PROXY_PORT));
  console.log(`Neon-compatible proxy on ${url}`);
}
