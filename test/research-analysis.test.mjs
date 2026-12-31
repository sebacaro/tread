// Settings, filters, usability scores and the participant translations. Pure, except for the check
// of the scores against an independent SQL statement of their formulas, which needs RESEARCH_TEST_PG_URL.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import pg from 'pg';
import { loadTs } from './load-ts.mjs';
import { localTestServer } from './local-pg.mjs';

const globals = { crypto: globalThis.crypto, URLSearchParams };
const plain = (value) => JSON.parse(JSON.stringify(value));
const logic = loadTs('../lib/research/logic.ts', {}, globals);
const blocks = loadTs('../lib/research/blocks.ts', { '@/lib/research/logic': logic }, globals);
const stubs = { '@/lib/research/blocks': blocks, '@/lib/research/logic': logic };
const settings = loadTs('../lib/research/settings.ts', stubs, globals);
const scores = loadTs('../lib/research/scores.ts', stubs, globals);
const filters = loadTs('../lib/research/filters.ts', stubs, globals);
const results = loadTs('../lib/research/results.ts', stubs, globals);
const i18n = loadTs('../lib/research/i18n.ts', stubs, globals);

test('redirect accepts only https addresses of public domains', () => {
  for (const url of ['https://example.com', 'https://panel.example.com/fin?id=1#x']) assert.ok(settings.safeRedirect(url), url);
  for (const url of ['http://example.com', 'javascript:alert(1)', 'data:text/html,x', '//evil.example', '/relative', 'https://user:pw@example.com',
    'https://localhost', 'https://localhost/x', 'https://127.0.0.1', 'https://2130706433', 'https://[::1]', 'https://intranet', 'https://a.local',
    'https://a.internal', ' https://example.com', 'https:example.com', `https://example.com/${'a'.repeat(2000)}`]) {
    assert.equal(settings.safeRedirect(url), null, url);
  }
});

test('device comes from the user agent, then from the window', () => {
  assert.equal(settings.deviceKind('iPhone Mobile/15E148', 1920), 'mobile');
  assert.equal(settings.deviceKind('Mozilla/5.0 (iPad; CPU OS 18_0)', 390), 'tablet');
  assert.equal(settings.deviceKind('Mozilla/5.0 (Macintosh)', 390), 'mobile');
  assert.equal(settings.deviceKind(null, 800), 'tablet');
  assert.equal(settings.deviceKind('Mozilla/5.0 (Windows NT 10.0)', 1440), 'desktop');
  assert.equal(settings.deviceKind(null, null), null);
});

test('every participant string has an English translation', () => {
  const folder = new URL('../components/research/', import.meta.url);
  let checked = 0;
  for (const name of readdirSync(folder)) {
    const source = readFileSync(new URL(name, folder), 'utf8');
    for (const [, , text] of source.matchAll(/\bt\((['"])((?:(?!\1)[^\\]|\\.)*)\1/g)) {
      checked += 1;
      assert.ok(Object.hasOwn(i18n.EN, text.replaceAll('\\', '')), `${name}: ${text}`);
    }
  }
  assert.ok(checked > 30);
});

test('filters are read from the query and bad values are ignored', () => {
  const id = randomUUID();
  const parsed = filters.parseFilters({ outcome: 'direct', device: 'fridge', from: '2026-01-02', to: 'ayer', answer: [`${id}:yes`, 'x', `${id}:yes`] });
  assert.deepEqual(plain(parsed), { outcome: 'direct', from: '2026-01-02', answer: [`${id}:yes`] });
  assert.deepEqual(plain(filters.parseFilters(new URLSearchParams(filters.filtersQuery(parsed, true)))), plain(parsed));
  assert.equal(filters.hasFilters(filters.parseFilters({})), false);
});

test('filters by date, device and every chosen answer, keeping participant numbers', () => {
  const yes = blocks.newBlock('yes_no', 'A');
  const scale = blocks.newBlock('opinion_scale', 'B');
  const session = (id, startedAt, userAgent) => ({ id, version: 1, status: 'completed', isTest: false, startedAt: new Date(startedAt), finishedAt: new Date(startedAt), userAgent, viewportW: 1280, viewportH: 800 });
  const response = (sessionId, block, value) => ({ sessionId, blockId: block.id, status: 'completed', value, durationMs: 1, createdAt: new Date() });
  const data = {
    versions: [{ version: 1, snapshot: { title: 'x', blocks: [yes, scale] } }],
    // Day filters use the UTC calendar date.
    sessions: [session('a', '2026-03-10T02:00:00Z', 'Macintosh'), session('b', '2026-03-10T15:00:00Z', 'iPhone'), session('c', '2026-03-11T15:00:00Z', 'Macintosh')],
    responses: [response('a', yes, { answer: true }), response('a', scale, { value: 5 }), response('b', yes, { answer: true }), response('b', scale, { value: 2 }), response('c', yes, { answer: false })],
  };
  const numbers = (chosen) => plain(results.participants(data, false, chosen).map((item) => item.number));
  assert.deepEqual(numbers({}), [1, 2, 3]);
  assert.deepEqual(numbers({ from: '2026-03-10' }), [1, 2, 3]);
  assert.deepEqual(numbers({ to: '2026-03-09' }), []);
  assert.deepEqual(numbers({ to: '2026-03-10' }), [1, 2]);
  assert.deepEqual(numbers({ device: 'mobile' }), [2]);
  assert.deepEqual(numbers({ answer: [`${yes.id}:yes`] }), [1, 2]);
  assert.deepEqual(numbers({ answer: [`${yes.id}:yes`, `${scale.id}:5`] }), [1]);
  assert.deepEqual(numbers({ answer: [`${yes.id}:no`] }), [3]);
});

/** A path mission A → B → C, with a detour screen D outside the expected path. */
function mission() {
  const [a, b, c, d] = Array.from({ length: 4 }, () => randomUUID());
  const screen = (id, name) => ({ id, name, image: 'x', hotspots: [] });
  const block = { id: randomUUID(), type: 'prototype', config: { start: a, goal: { type: 'path', paths: [[a, b, c]] }, screens: [screen(a, 'A'), screen(b, 'B'), screen(c, 'C'), screen(d, 'D')] } };
  const attempt = (outcome, path, clicks, ms) => ({ sessionId: randomUUID(), block, variant: undefined, outcome, ms, run: { screen: path.at(-1), path, clicks: clicks.map(([hit, t]) => ({ hit, t, s: a, x: 0, y: 0 })) } });
  return {
    a, b, c,
    attempts: [
      attempt('direct', [a, b, c], [[true, 4000], [true, 6000]], 6500),
      attempt('indirect', [a, d, a, b, c], [[false, 1000], [true, 2000], [true, 3000], [true, 30000], [true, 33000]], 34000),
      attempt('abandoned', [a, b], [[true, 2000], [false, 20000]], 40000),
      attempt('open', [a], [], null),
    ],
  };
}

test('SCUS, MIUS and MAUS follow their formulas', () => {
  const { attempts, b } = mission();
  const score = scores.missionScore(attempts);
  assert.equal(score.attempts, 3);
  const screen = score.screens.find((item) => item.id === b);
  // Visited three times; one attempt ended there, with a click outside, after (2 + 3 + 38) / 3 s.
  assert.equal(screen.visits, 3);
  assert.ok(Math.abs(screen.dor - 100 / 3) < 1e-9);
  assert.ok(Math.abs(screen.seconds - 43 / 3) < 1e-9);
  assert.ok(Math.abs(screen.scus - (100 - 100 / 3 - 100 / 6 - (43 / 3 - 5) / 2)) < 1e-9);
  assert.equal(score.screens.some((item) => item.name === 'D'), false);
  assert.ok(Math.abs(score.dsr - 100 / 3) < 1e-9);
  assert.ok(Math.abs(score.mius - (score.dsr + score.idsr / 2 - score.misclickPenalty - score.durationPenalty)) < 1e-9);
  assert.equal(scores.studyScore([score, null, { mius: 0 }]), score.mius / 2);
  assert.equal(scores.studyScore([null]), null);
});

const adminUrl = localTestServer();

test('the scores match the same formulas written in SQL', { skip: !adminUrl && 'RESEARCH_TEST_PG_URL not set' }, async (t) => {
  const name = `research_test_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`create database ${name}`);
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const client = new pg.Client({ connectionString: url.href });
  t.after(async () => {
    await client.end();
    await admin.query(`drop database ${name} with (force)`);
    await admin.end();
  });
  await client.connect();
  await client.query('create schema reference');
  await client.query(readFileSync(new URL('./fixtures/research-scores-reference.sql', import.meta.url), 'utf8'));

  const { attempts, a, b, c } = mission();
  const counted = attempts.filter((attempt) => attempt.outcome !== 'open');
  const [block, study] = [counted[0].block.id, randomUUID()];
  for (const screen of [a, b, c]) await client.query('insert into reference.expected_screens values ($1, $2)', [block, screen]);
  for (const attempt of counted) {
    const id = randomUUID();
    await client.query('insert into reference.attempts(id, block_id, study_id, outcome, duration_ms) values ($1, $2, $3, $4, $5)',
      [id, block, study, attempt.outcome, attempt.ms]);
    const steps = scores.visits(attempt);
    for (const [index, step] of steps.entries()) {
      await client.query('insert into reference.visits values ($1, $2, $3, $4, $5)',
        [id, step.screen, step.ms, step.misses, attempt.outcome === 'abandoned' && index === steps.length - 1]);
    }
  }

  const score = scores.missionScore(attempts);
  const close = (actual, expected) => assert.ok(Math.abs(actual - Number(expected)) < 1e-6, `${actual} != ${expected}`);
  const { rows: screens } = await client.query('select * from reference.screen_scores');
  assert.equal(screens.length, score.screens.length);
  for (const row of screens) {
    const screen = score.screens.find((item) => item.id === row.screen_id);
    close(screen.visits, row.visits);
    close(screen.scus, row.scus);
    close(screen.dor, row.dor);
    close(screen.mcr, row.mcr);
  }
  const { rows: [mius] } = await client.query('select * from reference.mission_scores');
  close(score.mius, mius.mius);
  close(score.dsr, mius.dsr);
  close(score.idsr, mius.idsr);
  const { rows: [maus] } = await client.query('select * from reference.study_scores');
  close(scores.studyScore([score]), maus.maus);
});
