import assert from 'node:assert/strict';
import test from 'node:test';
import { PgDialect } from 'drizzle-orm/pg-core';
import { loadTs } from './load-ts.mjs';

test('both screen and element metrics guard every timestamp cast for legacy malformed events', async () => {
  const queries = [];
  const service = loadTs('../lib/project-detail.ts', {
    '@/lib/db': { db: { execute: async query => {
      queries.push(new PgDialect().sqlToQuery(query));
      return { rows: [] };
    } } },
    '@/db/schema': {},
  });
  await service.getScreenMetrics('11111111-1111-4111-8111-111111111111', 0);
  assert.equal(queries.length, 2);
  for (const { sql } of queries) {
    assert.equal((sql.match(/::numeric/g) ?? []).length, 2);
    assert.equal((sql.match(/case when jsonb_typeof\(e.meta -> 't'\) = 'number' then \(e.meta ->> 't'\)::numeric end/g) ?? []).length, 2);
  }
});
