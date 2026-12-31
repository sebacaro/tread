import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadTs } from './load-ts.mjs';

const ui = () => loadTs('../components/research/ui.tsx', { './shared': loadTs('../components/research/shared.ts') });
const task = { id: 'remember', title: 'Recuerdo', instructions: 'Sin mirar la app', criterion: 'Nombra servicios', evaluation: 'manual', completionActor: 'moderator' };

test('session results distinguish an unrated attempt from zero and preserve assessment authors', () => {
  const { StudyResults } = loadTs('../components/study-results.tsx', { '@/components/moderator-link': { ModeratorLink: () => null }, '@/components/research/ui': ui(), '@/components/error-text': loadTs('../components/error-text.ts') });
  assert.equal(typeof StudyResults, 'function');
  const study = { sessionId: 'session', protocol: { version: 2, tasks: [task, { ...task, id: 'find', title: 'Encontrar' }] }, status: 'completed', revision: 4, currentTaskId: null, interruptions: [], tasks: [
    { id: 'remember', status: 'completed', score: null, source: null, startedAt: null, endedAt: null, startOffsetMs: 0, endOffsetMs: 1000, history: [] },
    { id: 'find', status: 'completed', score: 0, source: 'moderator', startedAt: null, endedAt: null, startOffsetMs: 1000, endOffsetMs: 2000, note: 'No encontró el destino', history: [{ score: 0, note: 'No encontró el destino', author: 'admin-1', at: '2026-11-02T12:00:00Z' }] },
  ] };
  const html = renderToStaticMarkup(React.createElement(StudyResults, { projectId: 'project', initialStudy: study, editor: true }));
  assert.match(html, /Sin calificar/);
  assert.match(html, /0 · No logrado/);
  assert.match(html, /admin-1/);
  assert.match(html, /No encontró el destino/);
});

test('every recent session can open its detail even without recording consent', () => {
  const { RecentSessionsTable } = loadTs('../components/recent-sessions-table.tsx', { '@/components/research/ui': ui(), '@/components/error-text': loadTs('../components/error-text.ts') });
  const html = renderToStaticMarkup(React.createElement(RecentSessionsTable, { sessions: [{ id: 'session', projectId: 'project', participant: 'P01', startedAt: new Date(), finishedAt: null, totalTimeMs: null, successKind: null, isTest: false, replayChunkCount: 0, replayBytes: 0, studyProgress: null }] }));
  assert.match(html, /href="\/projects\/project\/sessions\/session"/);
});


test('recent sessions show designer tests and real participants with detail and replay links', () => {
  const { RecentSessionsTable } = loadTs('../components/recent-sessions-table.tsx');
  const session = { projectId: 'project', startedAt: new Date(), finishedAt: null, totalTimeMs: null, successKind: null, replayChunkCount: 1, replayBytes: 100, studyProgress: null };
  const html = renderToStaticMarkup(React.createElement(RecentSessionsTable, { sessions: [
    { ...session, id: 'test', participant: 'Diseñador', isTest: true },
    { ...session, id: 'real', participant: 'P01', isTest: false },
  ] }));
  assert.match(html, /Diseñador/);
  assert.match(html, /P01/);
  assert.equal((html.match(/>Prueba</g) ?? []).length, 1);
  assert.doesNotMatch(html, /Prueba del agente/);
  assert.equal((html.match(/href="\/projects\/project\/sessions\/test"/g) ?? []).length, 2);
  assert.equal((html.match(/Ver grabación/g) ?? []).length, 2);
});
