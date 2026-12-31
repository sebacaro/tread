import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { inspect } from 'node:util';
import { loadTs } from './load-ts.mjs';

const require = createRequire(import.meta.url);
const schema = loadTs('../db/schema.ts');

test('failed writes and batches discard bindings and driver diagnostics before logging', async () => {
  const sentinel = 'synthetic private answer';
  const fail = () => Promise.reject(Object.assign(new Error(sentinel), { code: '23505', detail: sentinel }));
  const driver = Object.assign(fail, { query: fail, transaction: fail });
  const { db } = loadTs('../lib/db.ts', {
    '@/db/schema': schema, '@neondatabase/serverless': { neonConfig: {}, neon: () => driver },
  });
  const write = () => db.execute(require('drizzle-orm').sql`select ${sentinel}`);
  const check = (error) => {
    assert.equal(error.code, '23505');
    assert.doesNotMatch(inspect(error, { depth: null }), /synthetic private answer|Failed query|params:/);
    return true;
  };
  await assert.rejects(async () => await write(), check);
  // Neon batches use deferred query objects and fail when the transaction is awaited.
  driver.query = () => ({});
  const { db: batchDb } = loadTs('../lib/db.ts', {
    '@/db/schema': schema, '@neondatabase/serverless': { neonConfig: {}, neon: () => driver },
  });
  await assert.rejects(batchDb.batch([batchDb.execute(require('drizzle-orm').sql`select ${sentinel}`)]), check);
});
