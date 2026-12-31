import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import * as jose from 'jose';
import { loadTs } from './load-ts.mjs';

test('invitations bind project, expiry, revocation and versioned rotation keys', async () => {
  const env = { INVITATION_SIGNING_KEY: 'a'.repeat(32) };
  const api = loadTs('../lib/invitation-token.ts', { jose }, { process: { env } });
  const row = { id: '11111111-1111-4111-8111-111111111111', projectId: 'project', keyVersion: '1', createdAt: new Date(Date.now()-10000), expiresAt: new Date(Date.now()+60000) };
  const token = await api.signInvitation(row);
  assert.equal((await api.verifyInvitation(token, 'project')).reason, null);
  assert.equal((await api.verifyInvitation(token, 'other')).reason, 'invitation_invalid');
  assert.equal((await api.verifyInvitation(token.slice(0,-8)+'aaaaaaaa', 'project')).reason, 'invitation_invalid');
  assert.equal((await api.verifyInvitation(null, 'project')).reason, 'invitation_missing');
  assert.equal((await api.verifyInvitation(await api.signInvitation({...row, expiresAt: new Date(Date.now()-1000)}), 'project')).reason, 'invitation_expired');
  assert.equal(api.invitationState({...row, revokedAt: new Date()}, 'project', '1'), 'invitation_revoked');
  env.INVITATION_SIGNING_KEY_VERSION = '2'; env.INVITATION_SIGNING_KEY = 'b'.repeat(32);
  env.INVITATION_SIGNING_PREVIOUS_KEYS = JSON.stringify({1: 'a'.repeat(32)});
  assert.equal((await api.verifyInvitation(token, 'project')).reason, null);
  const rotated = await api.signInvitation({...row, keyVersion:'2'});
  assert.equal((await api.verifyInvitation(rotated, 'project')).reason, null);
  delete env.INVITATION_SIGNING_KEY;
  assert.equal(api.invitationKeyConfigured(), false);
  assert.equal((await api.verifyInvitation(token, 'project')).reason, null, 'previous key remains cryptographically verifiable; admission mode controls fail-closed policy');
  await assert.rejects(api.signInvitation({...row,keyVersion:'2'}), /key_missing/);
  env.INVITATION_SIGNING_KEY = 'b'.repeat(32);
  delete env.INVITATION_SIGNING_PREVIOUS_KEYS;
  assert.equal((await api.verifyInvitation(token, 'project')).reason, 'key_missing');
  delete env.INVITATION_SIGNING_KEY;
  assert.equal((await api.verifyInvitation(rotated, 'project')).reason, 'key_missing');
  assert.equal(api.invitationMode(), 'off');
});

test('empty invitation settings, as .env.example leaves them, take their defaults', async () => {
  const template = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
  assert.match(template, /^INVITATION_SIGNING_KEY_VERSION=1$/m);
  assert.match(template, /^INVITATION_SIGNING_PREVIOUS_KEYS=\{\}$/m);
  const env = { INVITATION_SIGNING_KEY: 'a'.repeat(32), INVITATION_SIGNING_KEY_VERSION: '', INVITATION_SIGNING_PREVIOUS_KEYS: '', REPLAY_INVITATION_MODE: '' };
  const api = loadTs('../lib/invitation-token.ts', { jose }, { process: { env } });
  assert.equal(api.invitationKeyVersion(), '1');
  assert.equal(api.invitationMode(), 'off');
  const row = { id: '11111111-1111-4111-8111-111111111111', projectId: 'project', keyVersion: '1', createdAt: new Date(Date.now() - 10000), expiresAt: new Date(Date.now() + 60000) };
  const token = await api.signInvitation(row);
  assert.equal((await api.verifyInvitation(token, 'project')).reason, null);
  Object.assign(env, { INVITATION_SIGNING_KEY_VERSION: '  ', INVITATION_SIGNING_PREVIOUS_KEYS: ' \n' });
  assert.equal((await api.verifyInvitation(token, 'project')).reason, null, 'whitespace counts as empty');
  // A previous-keys value that is not a JSON object is a missing key, not a crash or a lookup on the prototype.
  for (const bad of ['{', '[]', 'null', '"x"']) {
    env.INVITATION_SIGNING_PREVIOUS_KEYS = bad;
    await assert.rejects(api.signInvitation(row), /key_missing/, bad);
  }
  env.INVITATION_SIGNING_PREVIOUS_KEYS = '{}';
  env.INVITATION_SIGNING_KEY_VERSION = '2';
  await assert.rejects(api.signInvitation({ ...row, keyVersion: 'constructor' }), /key_missing/);
  assert.equal((await api.verifyInvitation(token, 'project')).reason, 'key_missing');
  env.REPLAY_INVITATION_MODE = 'sometimes';
  assert.throws(() => api.invitationMode(), /invalid invitation mode/);
});

test('other settings the template leaves empty fall back to their defaults', () => {
  for (const [file, pattern] of [
    ['../lib/snippet.ts', /NEXT_PUBLIC_APP_URL\?\.trim\(\) \|\| 'http:\/\/localhost:3000'/],
    ['../mcp-server/src/index.ts', /TREAD_API_BASE\?\.trim\(\) \|\| 'http:\/\/localhost:3000'/],
    ['../mcp-server/src/research.ts', /RESEARCH_API_BASE\?\.trim\(\) \|\| process\.env\.TREAD_API_BASE\?\.trim\(\) \|\|/],
    ['../mcp-server/src/safety.ts', /MCP_WORKSPACE_ROOT\?\.trim\(\) \|\| process\.cwd\(\)/],
  ]) assert.match(readFileSync(new URL(file, import.meta.url), 'utf8'), pattern, file);
});
