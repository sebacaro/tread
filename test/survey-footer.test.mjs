import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';

const runner = loadTs('../components/research/runner.tsx', {
  react: {},
  '@/lib/participation': {},
  '@/lib/research/blocks': {},
  '@/lib/research/logic': {},
  '@/lib/research/tasks': {},
  '@/lib/research/i18n': {},
  '@/lib/research/settings': {},
  './block-view': {},
  './language': {},
  './ui': {},
});

test('only survey questions pin Continuar', () => {
  for (const type of ['context', 'open_question', 'opinion_scale', 'multiple_choice', 'yes_no', 'simple_input', 'legal', 'ranking', 'matrix']) {
    assert.equal(runner.pinsSurveyActions(type), true, type);
  }
  for (const type of ['prototype', 'variant_comparison', 'first_click', 'five_second', 'tree_test', 'card_sort', 'welcome', 'thank_you']) {
    assert.equal(runner.pinsSurveyActions(type), false, type);
  }
});

test('a pinned survey step scrolls the question and keeps the actions outside', () => {
  const source = readFileSync(new URL('../components/research/runner.tsx', import.meta.url), 'utf8');
  const step = source.slice(source.indexOf('function Step('), source.indexOf('function answerOf('));
  assert.match(step, /pinsSurveyActions\(block\.type\)/);
  const scrollAt = step.indexOf('data-survey-scroll');
  const actionsAt = step.indexOf('data-survey-actions');
  assert.ok(scrollAt >= 0 && actionsAt > scrollAt);
  const scroll = step.slice(scrollAt, actionsAt);
  const actions = step.slice(actionsAt);
  assert.match(scroll, /overflow-y-auto/);
  // The Otro ring is 2px and overflow clips it unless the scrollport keeps space on every side.
  assert.match(scroll, /overflow-y-auto p-1/);
  assert.match(scroll, /\{question\}/);
  assert.match(step, /const question = \([\s\S]*<BlockView/);
  assert.equal(scroll.includes('Continuar'), false);
  assert.match(actions, /\{blocked\}/);
  assert.match(step, /hint\(block, draft\)/);
  assert.match(actions, /\{actions\}/);
  assert.match(step, /Continuar/);
  assert.match(step, /Omitir/);
  assert.match(actions, /safe-area-inset-bottom/);
  // Task screens keep the button in the document flow.
  assert.match(step, /mt-auto pt-8/);
  // The builder's preview card fills the modal. The participant card, and the guest's preview of
  // a public link, are sized to the viewport.
  const sourceAll = readFileSync(new URL('../components/research/runner.tsx', import.meta.url), 'utf8');
  assert.match(sourceAll, /const embedded = !!preview && !slug;/);
  assert.match(sourceAll, /embedded \? '' : 'sm:h-\[calc\(100dvh-4rem\)\]'/);
  const page = readFileSync(new URL('../app/s/[slug]/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /viewportFit:\s*'cover'/);
});
