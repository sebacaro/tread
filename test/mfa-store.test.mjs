// The statements that make a code single-use, as Drizzle renders them. Their behaviour against a real
// PostgreSQL (PGlite) was checked by hand when written; here the predicates that carry the guarantee
// are pinned so a refactor cannot quietly drop one, and the migration is checked against the schema.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createRequire } from 'node:module';
import { loadTs } from './load-ts.mjs';

const require = createRequire(import.meta.url);
const { drizzle } = require('drizzle-orm/neon-http');
const schema = loadTs('../db/schema.ts');

function store(rows = []) {
  const statements = [];
  const client = { query: async (text, params) => { statements.push({ text, params }); return { rows, rowCount: rows.length, fields: [] }; } };
  return { statements, ...loadTs('../lib/mfa/store.ts', { '@/lib/db': { db: drizzle(client, { schema }) }, '@/db/schema': schema }) };
}
const normalize = (text) => text.replace(/\s+/g, ' ').trim();

test('a time step is accepted only if newer than the last one, in the UPDATE itself', async () => {
  const s = store([{ adminId: 'a' }]);
  assert.equal(await s.consumeStep('a', 7), true);
  const { text, params } = s.statements[0];
  assert.match(normalize(text), /^update "app"\."admin_mfa" set "last_used_step" = \$1, "updated_at" = now\(\) where \("app"\."admin_mfa"\."admin_id" = \$2 and "app"\."admin_mfa"\."enabled_at" is not null and \("app"\."admin_mfa"\."last_used_step" is null or "app"\."admin_mfa"\."last_used_step" < \$3\)\) returning "admin_id"$/);
  assert.deepEqual([...params], [7, 'a', 7]);
  assert.equal(await store([]).consumeStep('a', 7), false, 'no row updated: replay or lost race');
});

test('a recovery entry is removed by the same statement that checks it is still there', async () => {
  const s = store([{ adminId: 'a' }]);
  assert.equal(await s.consumeRecovery('a', 'salt:digest'), true);
  const { text, params } = s.statements[0];
  assert.match(normalize(text), /set "recovery_hashes" = array_remove\("app"\."admin_mfa"\."recovery_hashes", \$1::text\), "updated_at" = now\(\) where \("app"\."admin_mfa"\."admin_id" = \$2 and "app"\."admin_mfa"\."enabled_at" is not null and \$3::text = any\("app"\."admin_mfa"\."recovery_hashes"\)\) returning/);
  assert.deepEqual([...params], ['salt:digest', 'a', 'salt:digest']);
  assert.equal(await store([]).consumeRecovery('a', 'salt:digest'), false);
});

test('activation is guarded by the exact pending ciphertext and its age, and clears the pending one', async () => {
  const s = store([{ adminId: 'a' }]);
  assert.equal(await s.activatePending('a', 'pending-ct', 12, ['s:h']), true);
  const { text, params } = s.statements[0];
  const sql = normalize(text);
  assert.match(sql, /set "secret_ciphertext" = \$1, "enabled_at" = now\(\), "last_used_step" = \$2, "recovery_hashes" = \$3, "pending_secret_ciphertext" = \$4, "pending_at" = \$5/);
  assert.match(sql, /"pending_secret_ciphertext" = \$7 and "app"\."admin_mfa"\."pending_at" > now\(\) - interval '15 minutes'\) returning/);
  assert.equal(params[0], 'pending-ct');
  assert.equal(params[1], 12);
  assert.equal(params[3], null);
  assert.equal(params[4], null);
  assert.equal(params[6], 'pending-ct');
  assert.equal(await store([]).activatePending('a', 'x', 1, []), false);
});

test('starting an enrollment never touches the active secret', async () => {
  const s = store();
  await s.storePending('a', 'ct');
  const sql = normalize(s.statements[0].text);
  assert.match(sql, /on conflict \("admin_id"\) do update set "pending_secret_ciphertext" = \$3, "pending_at" = now\(\), "updated_at" = now\(\)$/);
  assert.doesNotMatch(sql.split('do update')[1], /secret_ciphertext" = \$\d.*"secret_ciphertext"|"enabled_at"|"last_used_step"|"recovery_hashes"/);
});

test('only an activated row counts as enrolled', async () => {
  assert.equal(await store([[null]]).isMfaEnabled('a'), false);
  assert.equal(await store([]).isMfaEnabled('a'), false);
  assert.equal(await store([['2026-01-01T00:00:00Z']]).isMfaEnabled('a'), true);
});

test('a challenge is claimed by one INSERT ... ON CONFLICT DO NOTHING that also purges expired claims', async () => {
  const won = store([{ jti: 'a'.repeat(16) }]);
  assert.equal(await won.claimChallenge('a'.repeat(16), 'admin-id', 1_700_000_300), true);
  const { text, params } = won.statements[0];
  const sql = normalize(text);
  assert.match(sql, /^with purge as \(delete from app\.admin_mfa_challenges where expires_at < now\(\)\) insert into app\.admin_mfa_challenges \(jti, admin_id, expires_at\) values \(\$1, \$2, to_timestamp\(\$3::double precision\)\) on conflict \(jti\) do nothing returning jti$/);
  assert.deepEqual([...params], ['a'.repeat(16), 'admin-id', 1_700_000_300]);
  assert.equal(await store([]).claimChallenge('a'.repeat(16), 'admin-id', 1_700_000_300), false, 'conflict: nothing inserted, nothing returned');
});

test('migration 0024 is additive, idempotent, time-boxed and matches the Drizzle table', () => {
  const sql = readFileSync(new URL('../db/migrations/0024_admin_mfa.sql', import.meta.url), 'utf8');
  const code = sql.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');
  assert.match(code, /^\s*set local lock_timeout = '2s';\s*set local statement_timeout = '30s';/);
  assert.match(code, /create table if not exists app\.admin_mfa/);
  assert.doesNotMatch(code, /\b(drop|truncate|delete\s+from|alter\s+table\s+app\.admins|update\s)/i);
  assert.doesNotMatch(code, /^\s*(begin|commit);/im, 'the runner wraps the file in one transaction');
  assert.match(code, /admin_id uuid primary key references app\.admins\(id\) on delete cascade/);
  assert.match(code, /check \(\(enabled_at is null\) = \(secret_ciphertext is null\)\)/);
  const table0025 = code.slice(code.indexOf('create table if not exists app.admin_mfa ('), code.indexOf('create table if not exists app.admin_mfa_challenges'));
  const columns = [...table0025.matchAll(/^\s{2}([a-z_]+) (?:uuid|text|timestamptz|bigint|text\[\])/gm)].map((m) => m[1]);
  const table = Object.values(schema.adminMfa).filter((column) => typeof column === 'object' && column?.name).map((column) => column.name);
  assert.deepEqual(columns.sort(), table.sort());
  assert.match(code, /recovery_hashes text\[\] not null default '\{\}'/);
});

test('migration 0024 creates the challenge table with an expiry index, still additive', () => {
  const sql = readFileSync(new URL('../db/migrations/0024_admin_mfa.sql', import.meta.url), 'utf8');
  assert.match(sql, /create table if not exists app\.admin_mfa_challenges \(\s*jti text primary key,\s*admin_id uuid not null references app\.admins\(id\) on delete cascade,\s*expires_at timestamptz not null\s*\);/);
  assert.match(sql, /create index if not exists admin_mfa_challenges_expires_idx on app\.admin_mfa_challenges \(expires_at\);/);
  assert.equal((sql.match(/^set local/gm) ?? []).length, 2, 'one pair of timeouts for the whole file');
});

test('the previous deployment is unaffected: nothing else reads or alters the table or app.admins', () => {
  const sql = readFileSync(new URL('../db/migrations/0024_admin_mfa.sql', import.meta.url), 'utf8');
  assert.doesNotMatch(sql, /app\.admins\s+(add|alter|drop)/i);
});
