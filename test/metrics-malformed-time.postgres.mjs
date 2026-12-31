// Run explicitly against a disposable local database; never loads application credentials.
import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { PgDialect } from 'drizzle-orm/pg-core';
import { loadTs } from './load-ts.mjs';
import { securityTestDatabase } from './local-pg.mjs';

test('malformed legacy t values do not take down screen or element metrics', async () => {
  const url = new URL(securityTestDatabase());
  const client = new pg.Client({ connectionString: url.href });
  await client.connect();
  try {
    await client.query('begin');
    await client.query(`
      create schema app; create schema analytics;
      create table analytics.sessions (id uuid primary key, is_test boolean, study_progress jsonb);
      create table analytics.events (id int, session_id uuid, project_id uuid, screen text, hit_type text,
        hotspot_id text, meta jsonb, ts timestamptz, type text);
      create table app.task_steps (project_id uuid, hotspot_id text, label text);
    `);
    const project = '11111111-1111-4111-8111-111111111111';
    const values = [0, 100, 'abc', '100', null, {}, [], true];
    for (let i = 0; i < values.length; i++) {
      const session = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      await client.query('insert into analytics.sessions values ($1, false, null)', [session]);
      await client.query(`insert into analytics.events values ($1,$2,$3,'home','hit',null,$4,now(),'click')`,
        [i, session, project, JSON.stringify({ t: values[i], label: 'button' })]);
    }
    const service = loadTs('../lib/project-detail.ts', {
      '@/lib/db': { db: { execute: query => {
        const { sql, params } = new PgDialect().sqlToQuery(query);
        return client.query(sql, params);
      } } }, '@/db/schema': {},
    });
    const results = await service.getScreenMetrics(project, 0);
    assert.equal(results.length, 1);
    assert.equal(results[0].participants, values.length);
    assert.equal(results[0].avgDurationMs, 50);
    assert.equal(results[0].elements[0].avgDurationMs, 50);
  } finally {
    await client.query('rollback');
    await client.end();
  }
});
