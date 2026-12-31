import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadTs } from './load-ts.mjs';

test('deletion shows progress, disables row actions and announces success or failure', async () => {
  for (const result of [{ ok: true }, { ok: false }, null]) {
    const states = [];
    let cursor = 0;
    let finish;
    const { StudiesTable } = loadTs('../components/studies-table.tsx', {
      react: { useState(initial) { const i = cursor++; if (!(i in states)) states[i] = initial; return [states[i], value => { states[i] = value; }]; } },
      'next/link': { default: ({ children }) => React.createElement('a', null, children) },
      'next/navigation': { useRouter: () => ({ refresh() {} }) },
      '@/components/research/modal': { Modal: ({ children }) => React.createElement('div', null, children) },
    }, { fetch: () => new Promise((resolve, reject) => { finish = () => result ? resolve(result) : reject(new Error('offline')); }) });
    const study = { id: 'one', name: 'Estudio', status: 'stopped', studyType: 'task', participantCount: 4 };
    const render = (studies = [study]) => { cursor = 0; return StudiesTable({ studies, editor: true }); };
    const buttons = node => !node || typeof node !== 'object' ? [] : [ ...(node.type === 'button' ? [node] : []), ...React.Children.toArray(node.props?.children).flatMap(buttons) ];
    buttons(render()).find(b => b.props.children === 'Eliminar').props.onClick();
    const pending = buttons(render()).find(b => b.props.children === 'Eliminar estudio').props.onClick();
    const tree = render();
    const html = renderToStaticMarkup(tree);
    assert.match(html, /Eliminando…/);
    assert.match(html, /animate-spin/);
    assert.equal(buttons(tree).filter(b => b.props.disabled).length, 2);
    finish();
    await pending;
    const completed = renderToStaticMarkup(render(result?.ok ? [] : [study]));
    assert.doesNotMatch(completed, /Eliminando…/);
    assert.match(completed, result?.ok ? /Estudio eliminado/ : /No se pudo eliminar/);
  }
});
