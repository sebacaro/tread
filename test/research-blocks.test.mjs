import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';

// Values built inside the vm have other prototypes; compare as plain data.
const plain = (value) => JSON.parse(JSON.stringify(value));
const globals = { crypto: globalThis.crypto };
const logic = loadTs('../lib/research/logic.ts', {}, globals);
const blocks = loadTs('../lib/research/blocks.ts', { '@/lib/research/logic': logic }, globals);
const results = loadTs('../lib/research/results.ts', { '@/lib/research/blocks': blocks, '@/lib/research/logic': logic }, globals);

test('templates have the expected blocks and are publishable except for the missing prototype URL', () => {
  assert.deepEqual(plain(blocks.templateBlocks('survey').map((b) => b.type)), ['welcome', 'open_question', 'opinion_scale', 'thank_you']);
  assert.deepEqual(plain(blocks.templateBlocks('usability').map((b) => b.type)), ['welcome', 'context', 'prototype', 'open_question', 'thank_you']);
  assert.equal(blocks.validateBlocks(blocks.templateBlocks('survey')).length, 0);
  assert.equal(blocks.validateBlocks(blocks.templateBlocks('blank')).length, 0);
  assert.equal(blocks.validateBlocks(blocks.templateBlocks('usability')).length, 1);
  assert.equal(blocks.blocksSchema.safeParse(blocks.templateBlocks('usability')).success, true);
});

test('validation rejects missing titles, bad scales, unsafe URLs and misplaced screens', () => {
  const list = blocks.templateBlocks('survey');
  const with_ = (index, patch) => list.map((b, i) => i === index ? { ...b, ...patch } : b);
  assert.equal(blocks.validateBlocks(with_(1, { title: '  ' })).length, 1);
  assert.equal(blocks.validateBlocks(with_(2, { config: { min: 5, max: 5 } })).length, 1);
  assert.equal(blocks.validateBlocks([...list].reverse()).length, 1);
  assert.equal(blocks.validateBlocks(list.slice(1)).length, 1);
  for (const url of ['', 'javascript:alert(1)', 'https://user:pw@example.com', 'ftp://example.com']) {
    const prototype = blocks.newBlock('prototype', 'Tarea');
    prototype.config.url = url;
    assert.equal(blocks.validateBlocks([list[0], prototype, list.at(-1)]).length, 1, url);
  }
  assert.equal(blocks.blocksSchema.safeParse([list[0], list[0]]).success, false);
  assert.equal(blocks.blocksSchema.safeParse([{ ...list[0], config: { script: 'x' } }]).success, false);
});

test('answers are checked against the block they belong to', () => {
  const scale = blocks.newBlock('opinion_scale', 'x');
  assert.deepEqual(plain(blocks.checkAnswer(scale, 'completed', { value: 5 })), { value: { value: 5 } });
  for (const value of [{ value: 0 }, { value: 6 }, { value: 2.5 }, { value: '3' }, {}, undefined]) {
    assert.equal(blocks.checkAnswer(scale, 'completed', value), null);
  }
  assert.equal(blocks.checkAnswer(scale, 'skipped'), null);
  assert.deepEqual(plain(blocks.checkAnswer({ ...scale, required: false }, 'skipped')), { value: null });
  const open = blocks.newBlock('open_question', 'x');
  assert.equal(blocks.checkAnswer(open, 'completed', { text: '   ' }), null);
  assert.equal(blocks.checkAnswer(open, 'completed', { text: 'a'.repeat(20001) }), null);
  assert.equal(blocks.checkAnswer(open, 'completed', { text: 'a\u0000' }), null);
  assert.equal(blocks.checkAnswer(blocks.newBlock('prototype', 'x'), 'completed', {}), null);
  assert.equal(blocks.checkAnswer(blocks.newBlock('welcome', 'x'), 'completed', {}), null);
});

test('public snapshot drops the internal project reference', () => {
  const prototype = blocks.newBlock('prototype', 'x');
  prototype.config = { projectId: crypto.randomUUID(), url: 'https://example.com' };
  assert.deepEqual(plain(blocks.publicBlocks([prototype])[0].config), { url: 'https://example.com' });
});

function fixture() {
  const list = blocks.templateBlocks('survey');
  const [, open, scale] = list;
  const at = (s) => new Date(Date.UTC(2026, 0, 1, 12, 0, s));
  const session = (id, isTest, status, start) => ({
    id, version: 1, status, isTest, userAgent: null, viewportW: 400, viewportH: 800,
    consentedAt: at(start), startedAt: at(start), finishedAt: status === 'completed' ? at(start + 30) : null,
  });
  const response = (sessionId, block, status, value) => ({ sessionId, blockId: block.id, status, value, durationMs: 1000, createdAt: at(0) });
  return {
    open, scale,
    data: {
      versions: [{ version: 1, snapshot: { title: 't', blocks: list } }],
      sessions: [session('a', false, 'completed', 0), session('b', true, 'completed', 1), session('c', false, 'in_progress', 2)],
      responses: [
        response('a', open, 'completed', { text: '=HYPERLINK("x")' }),
        response('a', scale, 'completed', { value: 4 }),
        response('b', scale, 'completed', { value: 1 }),
        response('c', open, 'skipped', null),
      ],
    },
  };
}

test('summary excludes test sessions by default and keeps participant numbers stable', () => {
  const { data } = fixture();
  const summary = results.summarize(data, false);
  assert.equal(summary.started, 2);
  assert.equal(summary.completed, 1);
  assert.equal(summary.completionRate, 0.5);
  assert.equal(summary.averageSeconds, 30);
  assert.equal(summary.blocks[0].skipped, 1);
  assert.equal(summary.blocks[1].mean, 4);
  assert.deepEqual(plain(summary.blocks[1].distribution), [[1, 0], [2, 0], [3, 0], [4, 1], [5, 0]]);
  assert.deepEqual(plain(results.participants(data, false).map((p) => p.number)), [1, 3]);
  assert.equal(results.summarize(data, true).blocks[1].mean, 2.5);
});

test('CSV neutralizes formulas and escapes quotes; raw export keeps responses per session', () => {
  const { data } = fixture();
  const csv = results.exportCsv(data, false);
  assert.ok(csv.startsWith('﻿"participante"'));
  assert.ok(csv.includes('"\'=HYPERLINK(""x"")"'));
  assert.ok(csv.includes('"Omitida"'));
  assert.equal(csv.trim().split('\r\n').length, 3);
  const raw = results.exportRaw({ id: 's', title: 't' }, data, false);
  assert.deepEqual(plain(raw.sessions.map((s) => s.responses.length)), [2, 1]);
  assert.equal(JSON.stringify(raw).includes('tokenHash'), false);
});
