import assert from 'node:assert/strict';
import test from 'node:test';
import { PgDialect } from 'drizzle-orm/pg-core';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadTs } from './load-ts.mjs';

const schema = loadTs('../db/schema.ts');
const ownerId = 'a1111111-1111-4111-8111-111111111111';
const memberId = '22222222-2222-4222-8222-222222222222';
const owner = { user: { id: ownerId, role: 'owner' } };
const path = '../app/(dashboard)/admin/accounts/';
function redirect(url) { throw new Error(`redirect:${url}`); }
function form(values) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

function setup(session = owner, returned = [{ id: memberId }]) {
  const writes = [];
  const invalidated = [];
  const revoked = [];
  const db = {
    execute: async (query) => { writes.push(new PgDialect().sqlToQuery(query)); return { rows: returned }; },
    update: () => ({ set: (values) => { writes.push({ values }); return { where: () => ({ returning: () => returned instanceof Error ? Promise.reject(returned) : Promise.resolve(returned) }) }; } }),
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ email: 'team@example.com' }] }) }) }),
  };
  const stubs = {
    '@/auth': { auth: async () => session }, '@/db/schema': schema, '@/lib/db': { db },
    'next/navigation': { redirect }, 'next/cache': { revalidatePath: (value) => invalidated.push(value) },
    '@/lib/api-tokens': { revokeTokensOf: async (id) => revoked.push(id) },
  };
  return { api: loadTs(`${path}actions.ts`, stubs), writes, invalidated, revoked, stubs };
}

test('every admin action rejects anonymous users and every role below owner before any write', async () => {
  for (const session of [null, ...['editor', 'viewer', 'member'].map((role) => ({ user: { id: memberId, role } }))]) {
    const s = setup(session);
    assert.equal(typeof s.api.addAdminAction, 'function');
    for (const [method, input] of [['addAdminAction', { email: 'team@example.com', role: 'owner' }], ['updateAdminAction', { id: memberId, operation: 'owner' }]]) {
      await assert.rejects(s.api[method](form(input)), /redirect:\/(login)?$/);
    }
    assert.deepEqual(s.writes, []);
  }
});

test('adding email validates, normalizes, takes the chosen role and reactivates only inactive accounts', async () => {
  const s = setup();
  assert.equal(typeof s.api.addAdminAction, 'function');
  await assert.rejects(s.api.addAdminAction(form({ email: '  TEAM@example.com ', role: 'editor' })), /redirect:\/admin\/accounts\?success=added/);
  assert.deepEqual(s.writes[0].params, ['team@example.com', 'editor']);
  assert.match(s.writes[0].sql, /values \(\$1, '', \$2, true\)/);
  assert.match(s.writes[0].sql, /on conflict \(lower\(btrim\(email\)\)\)/);
  assert.match(s.writes[0].sql, /set is_active = true, role = excluded\.role/);
  assert.match(s.writes[0].sql, /where.*is_active = false/, 'active duplicates must not be modified');
  assert.deepEqual(s.invalidated, ['/admin/accounts']);
  for (const input of [...['', 'invalid', 'a@', 'x'.repeat(255) + '@example.com'].map((email) => ({ email, role: 'viewer' })),
    { email: 'team@example.com' }, { email: 'team@example.com', role: 'member' }, { email: 'team@example.com', role: 'admin' }]) {
    const invalid = setup();
    await assert.rejects(invalid.api.addAdminAction(form(input)), /error=invalid/);
    assert.deepEqual(invalid.writes, []);
  }
  const duplicate = setup(owner, []);
  await assert.rejects(duplicate.api.addAdminAction(form({ email: 'team@example.com', role: 'viewer' })), /error=duplicate/);
});

test('owner can change the role of another account or remove it, which ends its tokens', async () => {
  for (const operation of ['owner', 'editor', 'viewer', 'remove']) {
    const s = setup();
    await assert.rejects(s.api.updateAdminAction(form({ id: memberId, operation })), /success=updated/);
    assert.deepEqual({ ...s.writes[0].values }, operation === 'remove' ? { isActive: false } : { role: operation });
    assert.deepEqual(s.revoked, operation === 'remove' ? [memberId] : []);
    assert.deepEqual(s.invalidated, ['/admin/accounts']);
  }
  for (const input of [{ id: 'bad', operation: 'owner' }, { id: memberId, operation: 'admin' }, { id: memberId, operation: 'member' }]) {
    const s = setup();
    await assert.rejects(s.api.updateAdminAction(form(input)), /error=invalid/);
    assert.deepEqual(s.writes, []);
  }
  for (const operation of ['viewer', 'remove']) {
    const s = setup();
    await assert.rejects(s.api.updateAdminAction(form({ id: ownerId, operation })), /error=self/);
    await assert.rejects(s.api.updateAdminAction(form({ id: ownerId.toUpperCase(), operation })), /error=self/);
    assert.deepEqual(s.writes, []);
  }
  const missing = setup(owner, []);
  await assert.rejects(missing.api.updateAdminAction(form({ id: memberId, operation: 'owner' })), /error=missing/);
});

test('the database refusal to lose the last owner is shown, and revokes nothing', async () => {
  const refusal = new Error('Failed query', { cause: new Error('last_owner') });
  const s = setup(owner, refusal);
  await assert.rejects(s.api.updateAdminAction(form({ id: memberId, operation: 'remove' })), /error=last_owner/);
  assert.deepEqual(s.revoked, []);
  const other = setup(owner, new Error('connection lost'));
  await assert.rejects(other.api.updateAdminAction(form({ id: memberId, operation: 'viewer' })), /connection lost/);
});

test('user management page protects its list from everybody but owners', async () => {
  for (const session of [null, ...['editor', 'viewer', 'member'].map((role) => ({ user: { id: memberId, role } }))]) {
    const s = setup(session);
    const page = loadTs(`${path}page.tsx`, { ...s.stubs, 'next/server': { connection: async () => {} }, './actions': {}, './user-controls': {} });
    assert.equal(typeof page.default, 'function');
    await assert.rejects(page.default({ searchParams: Promise.resolve({}) }), /redirect:\/(login)?$/);
  }
});
test('owner page only selects public account fields and tolerates unrecognized error codes', async () => {
  const s = setup();
  let selected;
  const db = { select: (fields) => {
    selected = Object.keys(fields);
    return { from: () => ({ where: () => ({ orderBy: async () => [{ id: memberId, email: 'team@example.com', role: 'member', createdAt: new Date('2026-10-31') }] }) }) };
  } };
  const page = loadTs(`${path}page.tsx`, {
    ...s.stubs, '@/lib/db': { db }, 'next/server': { connection: async () => {} },
    './actions': { addAdminAction: '/add', updateAdminAction: '/update' },
    './user-controls': loadTs(`${path}user-controls.tsx`, {
      './actions': { updateAdminAction: '/update' }, '@/components/research/modal': { Modal: () => null },
    }),
  });
  for (const error of ['unknown', 'constructor', '__proto__']) {
    const html = renderToStaticMarkup(await page.default({ searchParams: Promise.resolve({ error }) }));
    assert.match(html, /No se pudo realizar el cambio/);
    assert.match(html, /team@example.com/);
    assert.match(html, /aria-label="Rol de team@example.com"/);
    assert.match(html, /value="editor" selected/);
  }
  assert.deepEqual(selected, ['id', 'email', 'role', 'createdAt']);
});

test('the demo guest row offers no controls, since the actions always refuse it', async () => {
  const s = setup();
  const rows = [
    { id: memberId, email: 'team@example.com', role: 'editor', createdAt: new Date('2026-10-31') },
    { id: '33333333-3333-4333-8333-333333333333', email: 'guest@example.com', role: 'viewer', createdAt: new Date('2026-10-31') },
  ];
  const db = { select: () => ({ from: () => ({ where: () => ({ orderBy: async () => rows }) }) }) };
  const page = loadTs(`${path}page.tsx`, {
    ...s.stubs, '@/lib/db': { db }, 'next/server': { connection: async () => {} },
    './actions': { addAdminAction: '/add', updateAdminAction: '/update' },
    './user-controls': loadTs(`${path}user-controls.tsx`, {
      './actions': { updateAdminAction: '/update' }, '@/components/research/modal': { Modal: () => null },
    }),
  });
  const html = renderToStaticMarkup(await page.default({ searchParams: Promise.resolve({}) }));
  assert.match(html, /Invitado de la demo/);
  assert.match(html, /aria-label="Rol de team@example.com"/);
  assert.match(html, /aria-label="Quitar acceso: team@example.com"/);
  assert.doesNotMatch(html, /Rol de guest@example\.com/);
  assert.doesNotMatch(html, /Quitar acceso: guest@example\.com/);
});
