import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadTs } from './load-ts.mjs';

const link = { default: ({ children, ...props }) => React.createElement('a', props, children) };
const ui = loadTs('../components/research/ui.tsx', { 'next/link': link, './shared': loadTs('../components/research/shared.ts') });
const { StudiesTable } = loadTs('../components/studies-table.tsx', {
  '@/components/research/ui': ui,
  '@/components/research/modal': { Modal: () => null },
  'next/navigation': { useRouter: () => ({ refresh() {} }) },
  'next/link': link,
});
const studies = ['draft', 'active', 'stopped'].map((status) => ({
  id: status, name: `Estudio largo ${status}`, slug: status, status, studyType: 'task',
  integration: 'vercel', participantCount: 125, ownerEmail: 'owner.with.a.long.address@example.test',
}));

test('every role keeps the study data and links; only editors and owners get all row actions', () => {
  const { canEdit } = loadTs('../lib/roles.ts');
  for (const role of ['viewer', 'editor', 'owner']) {
    const html = renderToStaticMarkup(React.createElement(StudiesTable, { studies, editor: canEdit(role) }));
    for (const study of studies) {
      assert.ok(html.includes(study.name));
      assert.ok(html.includes(`href="/projects/${study.id}"`));
      assert.ok(html.includes(study.ownerEmail));
    }
    for (const [action, count] of [['Copiar código', 3], ['Activar', 2], ['Detener', 2], ['Eliminar', 3]]) {
      assert.equal(html.split(`>${action}</button>`).length - 1, role === 'viewer' ? 0 : count, `${role}: ${action}`);
    }
  }
});

test('empty studies keep the current role-specific guidance', () => {
  for (const editor of [false, true]) {
    const html = renderToStaticMarkup(React.createElement(StudiesTable, { studies: [], editor }));
    assert.ok(html.includes(editor ? 'Nuevo estudio' : 'Cuando el equipo cree uno'));
    assert.ok(!html.includes('<ul'));
  }
});
