import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';

const { projectFilterHref } = loadTs('../lib/project-filters.ts', {}, { URLSearchParams });

test('replacing a repeated key keeps only its new value and preserves other filters', () => {
  const query = { protocolVersion: ['8', '9'], pruebas: '1', screen: ['home', 'detail'] };
  const url = new URL(projectFilterHref('project', query, 'protocolVersion', '10'), 'http://localhost');
  assert.deepEqual(url.searchParams.getAll('protocolVersion'), ['10']);
  assert.equal(url.searchParams.get('pruebas'), '1');
  assert.deepEqual(url.searchParams.getAll('screen'), ['home', 'detail']);
  assert.deepEqual(query.protocolVersion, ['8', '9']);
});

test('deleting a repeated key removes all copies and avoids an empty query separator', () => {
  assert.equal(projectFilterHref('project', { withReplay: ['1', '0'], protocolVersion: '8', pruebas: '1' }, 'withReplay', null), '/projects/project?protocolVersion=8&pruebas=1');
  assert.equal(projectFilterHref('project', { withReplay: ['1', '0'] }, 'withReplay', null), '/projects/project');
  assert.equal(projectFilterHref('project', { unused: undefined }, 'withReplay', null), '/projects/project');
});

test('special characters in keys and values survive without becoming other parameters', () => {
  const key = 'versión +&=x';
  const other = 'pantalla?&#';
  const value = 'a+b & c=?#%/ñ';
  const url = new URL(projectFilterHref('project', { [key]: ['old', 'older'], [other]: 'inicio & fin' }, key, value), 'http://localhost');
  assert.deepEqual([...url.searchParams], [[key, value], [other, 'inicio & fin']]);
});
