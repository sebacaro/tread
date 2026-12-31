import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';

for (const failure of [false, true]) test(`migration settings, DDL and record share one transaction (failure=${failure})`, async () => {
  const queries = [];
  const source = "set local lock_timeout = '2s';\nset local statement_timeout = '30s';\ncreate function test() returns void language plpgsql as $$\nbegin\n perform 1;\nend;\n$$;";
  const client = { query: async (text, params) => {
    queries.push({text,params});
    if(text.includes('pg_try_advisory_lock'))return {rows:[{locked:true}]};
    if(failure&&text.startsWith('create function'))throw new Error('DDL failed');
    return {rows:[]};
  }};
  const api=loadTs('../scripts/migrate.ts', {
    'node:fs': { readdirSync: () => [{name:'fixture.sql',isDirectory:()=>false}], readFileSync: () => source },
  }, { console: { log() {}, error() {} } });
  if(failure)await assert.rejects(api.runMigrations(client,'/fixture'),/DDL failed/);
  else await api.runMigrations(client,'/fixture');
  const start=queries.findIndex(q=>q.text==='begin');
  assert.ok(start>=0);
  const batch=queries.slice(start+1,-1);
  assert.match(batch[0].text,/set local lock_timeout/);
  assert.match(batch[1].text,/set local statement_timeout/);
  assert.match(batch[2].text,/create function[\s\S]*perform 1/,'dollar-quoted function remains a single statement');
  if(failure){assert.equal(batch.at(-1).text,'rollback');assert.ok(!batch.some(q=>q.text.startsWith('insert')));}
  else {assert.match(batch[3].text,/insert into public\._migrations/);assert.deepEqual(Array.from(batch[3].params),['fixture.sql']);assert.equal(batch[4].text,'commit');}
  assert.match(queries.at(-1).text,/pg_advisory_unlock/);
});
