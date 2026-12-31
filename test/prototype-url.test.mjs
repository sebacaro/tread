// Participants are sent to a project's prototype address, so every way in and out of Tread takes
// only a plain http or https address, without a user name or password.
import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';

const { prototypeUrl } = loadTs('../lib/prototype-url.ts');
const BAD = [
  'https://user:secret@prototype.example/', 'https://user@prototype.example/', 'https://:secret@prototype.example/',
  'javascript:alert(1)', 'data:text/html,hi', 'ftp://prototype.example/', 'file:///etc/passwd', '/relative', 'not a URL', '',
  `https://prototype.example/${'a'.repeat(2048)}`, 42, null,
];

test('the rule takes plain http and https addresses only', () => {
  assert.equal(prototypeUrl('  https://prototype.example/app?x=1#screen '), 'https://prototype.example/app?x=1#screen');
  assert.equal(prototypeUrl('http://localhost:3000/demo/kora'), 'http://localhost:3000/demo/kora');
  for (const value of BAD) assert.equal(prototypeUrl(value), null, String(value));
  const { isHttpUrl } = loadTs('../lib/research/blocks.ts', { '@/lib/research/logic': loadTs('../lib/research/logic.ts', {}, { crypto: globalThis.crypto }) }, { crypto: globalThis.crypto });
  for (const value of BAD.filter((v) => typeof v === 'string')) assert.equal(isHttpUrl(value), false, value);
});

test('project creation and editing refuse a prototype address with credentials before writing', async () => {
  let writes = 0;
  const stubs = {
    '@/auth': { auth: async () => ({ user: { id: 'admin', role: 'editor' } }) },
    '@/lib/projects': { createProject: async () => { writes++; return {}; }, updateProjectPrototypeUrl: async () => { writes++; return {}; }, getProjectById: async () => ({ id: 'p' }) },
    '@/lib/snippet': { buildSnippet: () => ({}) },
    '@/lib/sessions': { isSessionId: () => true },
  };
  const create = loadTs('../app/api/projects/route.ts', stubs, { File, process: { env: {} } });
  const edit = loadTs('../app/api/projects/[id]/route.ts', stubs, { File, process: { env: {} } });
  for (const value of BAD.filter((v) => typeof v === 'string' && v)) {
    const form = new FormData(); form.set('name', 'Study'); form.set('study_type', 'task'); form.set('prototype_url', value);
    const created = await create.POST(new Request('https://app.test/api/projects', { method: 'POST', body: form }));
    assert.equal(created.status, 400, value);
    assert.equal((await created.json()).code, 'invalid_prototype_url');
    const edited = await edit.PATCH(new Request('https://app.test/api/projects/p', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prototypeUrl: value }) }), { params: Promise.resolve({ id: '11111111-1111-4111-8111-111111111111' }) });
    assert.equal(edited.status, 400, value);
  }
  assert.equal(writes, 0);
});

test('the store refuses one too, and moderator links and research blocks skip a stored one', async () => {
  const values = [];
  const db = {
    insert: () => ({ values: (row) => { values.push(row.prototypeUrl); return { returning: async () => [row] }; } }),
    update: () => ({ set: (row) => { values.push(row.prototypeUrl); return { where: () => ({ returning: async () => [row] }) }; } }),
  };
  const projects = loadTs('../lib/projects.ts', { '@/lib/db': { db }, '@/db/schema': { projects: {} }, '@/lib/replay': {}, '@/lib/storage': { objectStorageEnabled: () => false } }, { process: { env: {} } });
  await assert.rejects(projects.createProject({ name: 'X', studyType: 'task', prototypeUrl: 'https://u:p@prototype.example/', createdBy: 'a' }), /invalid_prototype_url/);
  await assert.rejects(projects.updateProjectPrototypeUrl('p', 'javascript:alert(1)'), /invalid_prototype_url/);
  await projects.updateProjectPrototypeUrl('p', 'https://prototype.example/ok');
  assert.deepEqual(values, ['https://prototype.example/ok']);
});

test('a moderator link is never built on a stored address that breaks the rule', async () => {
  for (const [url, ok] of [['https://user:secret@prototype.example/', false], ['javascript:alert(1)', false], ['https://prototype.example/app', true]]) {
    let reads = 0;
    const rows = [[{ id: 'p', prototypeUrl: url, taskProtocol: { tasks: [{ id: 't' }] } }], [{ id: 'a', role: 'editor' }]];
    const db = { select: () => ({ from: () => ({ where: async () => rows[reads++] }) }) };
    const study = loadTs('../lib/study-service.ts', { '@/lib/study-protocol': loadTs('../lib/study-protocol.ts'), '@/lib/db': { db }, '@/db/schema': { projects: {}, admins: {}, sessions: {} }, 'drizzle-orm': { eq: () => true, and: () => true, sql: () => ({}) } },
      { process: { env: { AUTH_SECRET: 's'.repeat(40) } }, crypto: globalThis.crypto, TextEncoder });
    const link = study.createModeratorLink('p', 'a').then((value) => value, (error) => error);
    const result = await link;
    if (ok) assert.match(result.url, /^https:\/\/prototype\.example\/app#pt_moderator=/);
    else assert.equal(result.message, 'invalid_prototype_url', url);
  }
});
