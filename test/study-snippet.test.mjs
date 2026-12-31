import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';
const { buildSnippet } = loadTs('../lib/snippet.ts');
test('configured task protocols gate tracker startup even without replay', () => {
  const project = { id:'project',ingestToken:'token',slug:'study',studyType:'task' };
  assert.equal(buildSnippet(project).snippet.includes('data-study-protocol'), false);
  assert.ok(buildSnippet({...project,taskProtocol:{version:1,tasks:[{id:'t1'}]}}).snippet.includes('data-study-protocol="1"'));
});

test('snippet requests the participant scrim version', () => {
  assert.ok(buildSnippet({id:'project',ingestToken:'token',slug:'study',studyType:'task'}).snippet.includes('tracker.js?v=8'));
});
