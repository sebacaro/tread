import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Client } from '@neondatabase/serverless';
import pg from 'pg';
import { loadEnvFile } from './load-env';
import { effectiveTarget, isLocalPostgres, databaseScriptMessage, withoutOverrides } from './local-target.mjs';

type MigrationClient = { query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> };
const INDEX_PHASE = '0025_replay_invitations/03_index.sql';
const INDEX_NAME = 'analytics.sessions_replay_invitation_idx';

export function migrationFiles(directory: string, prefix = ''): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? migrationFiles(join(directory, entry.name), prefix + entry.name + '/')
      : entry.name.endsWith('.sql') ? [prefix + entry.name] : [],
  ).sort();
}

function splitStatements(sqlFile: string): string[] {
  const statements: string[] = [];
  let current = '', inDollarQuote = false;
  for (const line of sqlFile.split('\n')) {
    if (line.trim().startsWith('--')) continue;
    current += (current ? '\n' : '') + line;
    const matches = line.match(/\$\$/g) ?? [];
    for (let i = 0; i < matches.length; i++) inDollarQuote = !inDollarQuote;
    if (!inDollarQuote && /;\s*$/.test(line)) { statements.push(current.trim()); current = ''; }
  }
  if (current.trim()) statements.push(current.trim());
  return statements.filter(Boolean);
}

async function indexValid(client: MigrationClient) {
  const { rows } = await client.query('select indisvalid from pg_index where indexrelid=to_regclass($1)', [INDEX_NAME]);
  return rows[0]?.indisvalid === true;
}

// Requires one connected client: transactions, session settings and the advisory lock share it.
export async function runMigrations(client: MigrationClient, directory = resolve('db/migrations')) {
  const lock = await client.query("select pg_try_advisory_lock(hashtext('tread:migrations')) as locked");
  if (lock.rows[0]?.locked !== true) throw new Error('Another migration runner is active');
  try {
    await client.query('create table if not exists public._migrations (filename text primary key, applied_at timestamptz not null default now())');
    const applied = new Set((await client.query('select filename from public._migrations')).rows.map(row => String(row.filename)));
    for (const filename of migrationFiles(directory)) {
      const concurrentIndex = filename === INDEX_PHASE;
      const valid = concurrentIndex && await indexValid(client);
      if (applied.has(filename) && (!concurrentIndex || valid)) continue;
      if (concurrentIndex && applied.has(filename)) {
        await client.query('delete from public._migrations where filename=$1', [filename]);
      }
      const statements = splitStatements(readFileSync(join(directory, filename), 'utf8'));
      console.log('-- applying ' + filename);
      if (concurrentIndex) {
        // Interrupted concurrent builds leave an invalid index; IF NOT EXISTS cannot repair it.
        for (const statement of statements) {
          if (/^create index concurrently/i.test(statement)) {
            const existing = await client.query('select indisvalid from pg_index where indexrelid=to_regclass($1)', [INDEX_NAME]);
            if (existing.rows[0]?.indisvalid === false) await client.query('drop index concurrently ' + INDEX_NAME);
          }
          await client.query(statement);
        }
        if (!await indexValid(client)) throw new Error(filename + ': index is not valid');
        await client.query('insert into public._migrations (filename) values ($1)', [filename]);
      } else {
        await client.query('begin');
        try {
          for (const statement of statements) await client.query(statement);
          await client.query('insert into public._migrations (filename) values ($1)', [filename]);
          await client.query('commit');
        } catch (error) { await client.query('rollback'); throw error; }
      }
      console.log('-- applied ' + filename);
    }
    console.log('All migrations applied.');
  } finally {
    await client.query("select pg_advisory_unlock(hashtext('tread:migrations'))");
  }
}

async function main() {
  loadEnvFile();
  // Prefer the direct URL. A pooled hostname is refused because migrations need one session.
  const databaseUrl = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL_UNPOOLED or DATABASE_URL is not set');
  // Migrations change the schema: only where the URL itself points (sslmode and the like stay allowed).
  withoutOverrides(databaseUrl, process.env.DATABASE_URL_UNPOOLED ? 'DATABASE_URL_UNPOOLED' : 'DATABASE_URL');
  // The host the driver really uses: a `?host=` query parameter wins over the URL's authority.
  if (effectiveTarget(databaseUrl).host.includes('-pooler.')) throw new Error('Migrations require a direct, unpooled database URL');
  const local = isLocalPostgres(databaseUrl);
  const client = local ? new pg.Client({ connectionString: databaseUrl }) : new Client({ connectionString: databaseUrl });
  await client.connect();
  try { await runMigrations(client); } finally { await client.end(); }
}

if (require.main === module) main().catch((error) => {
  console.error(databaseScriptMessage(error, 'Migration failed'));
  process.exitCode = 1;
});
