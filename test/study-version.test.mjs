import assert from 'node:assert/strict';
import test from 'node:test';
import { sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { loadTs } from './load-ts.mjs';

const { ofStudyVersion } = loadTs('../lib/study-version.ts');
const render = (version) => new PgDialect().sqlToQuery(ofStudyVersion(version, sql`s.study_progress`));

test('a version keeps only the sessions that ran that version', () => {
  const query = render(3);
  assert.equal(query.sql, "s.study_progress->'protocol'->>'version' = $1");
  assert.deepEqual([...query.params], ['3']);
});

test('version 0 is the history without activities', () => {
  assert.equal(render(0).sql, 's.study_progress is null');
});
