import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomBytes } from 'node:crypto';
import { loadTs } from './load-ts.mjs';

const c = loadTs('../lib/mfa/crypto.ts');
const key = randomBytes(32);
const other = randomBytes(32);
const ADMIN = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

test('a secret round-trips through AES-256-GCM, with a new IV each time and no plaintext in the output', () => {
  const secret = randomBytes(20);
  const a = c.encryptSecret(secret, ADMIN, key);
  const b = c.encryptSecret(secret, ADMIN, key);
  assert.notEqual(a, b, 'random IV');
  assert.match(a, /^v1\.[\w-]{16}\.[\w-]+\.[\w-]{22}$/, 'version, 96-bit IV, ciphertext, 128-bit tag');
  assert.deepEqual([...c.decryptSecret(a, ADMIN, key)], [...secret]);
  assert.ok(!a.includes(secret.toString('base64url')) && !a.includes(secret.toString('hex')));
});

test('altered, relocated or re-keyed ciphertext does not decrypt', () => {
  const stored = c.encryptSecret(randomBytes(20), ADMIN, key);
  assert.equal(c.decryptSecret(stored, OTHER, key), null, 'bound to its admin row');
  assert.equal(c.decryptSecret(stored, ADMIN, other), null, 'bound to the key');
  const [version, iv, ciphertext, tag] = stored.split('.');
  const flip = (text) => (text[0] === 'A' ? 'B' : 'A') + text.slice(1);
  for (const forged of [`${version}.${flip(iv)}.${ciphertext}.${tag}`, `${version}.${iv}.${flip(ciphertext)}.${tag}`, `${version}.${iv}.${ciphertext}.${flip(tag)}`,
    `v2.${iv}.${ciphertext}.${tag}`, `${stored}.x`, `${version}.${iv}.${ciphertext}`, '', 'garbage']) {
    assert.equal(c.decryptSecret(forged, ADMIN, key), null, forged);
  }
});

test('the key comes only from MFA_ENCRYPTION_KEY and a missing or malformed one fails closed', () => {
  assert.throws(() => c.loadEncryptionKey({}), { message: /MFA_ENCRYPTION_KEY is not set/ });
  assert.throws(() => c.loadEncryptionKey({ MFA_ENCRYPTION_KEY: '   ' }), /not set/);
  assert.throws(() => c.loadEncryptionKey({ NODE_ENV: 'production' }), /not set/, 'production has no fallback either');
  for (const bad of ['short', randomBytes(16).toString('base64'), randomBytes(31).toString('hex'), 'z'.repeat(64), randomBytes(33).toString('base64')]) {
    assert.throws(() => c.loadEncryptionKey({ MFA_ENCRYPTION_KEY: bad }), /32 bytes/, bad);
  }
  assert.deepEqual([...c.loadEncryptionKey({ MFA_ENCRYPTION_KEY: key.toString('base64') })], [...key]);
  assert.deepEqual([...c.loadEncryptionKey({ MFA_ENCRYPTION_KEY: ` ${key.toString('hex')} ` })], [...key]);
  assert.deepEqual([...c.loadEncryptionKey({ MFA_ENCRYPTION_KEY: key.toString('base64url') })], [...key]);
  assert.throws(() => c.encryptSecret(randomBytes(20), ADMIN), /not set/, 'no key, no encryption');
});

test('ten recovery codes: 80 bits each, unambiguous alphabet, hashed with a per-code salt', () => {
  const codes = c.generateRecoveryCodes();
  assert.equal(codes.length, 10);
  assert.equal(new Set(codes).size, 10);
  for (const code of codes) assert.match(code, /^[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){3}$/);
  const hashes = codes.map(c.hashRecoveryCode);
  for (const [i, hash] of hashes.entries()) {
    assert.match(hash, /^[0-9a-f]{32}:[0-9a-f]{64}$/);
    assert.ok(!hash.includes(codes[i].replaceAll('-', '').toLowerCase()));
  }
  assert.notEqual(c.hashRecoveryCode(codes[0]), c.hashRecoveryCode(codes[0]), 'same code, different salt');
  const [salt, digest] = hashes[3].split(':');
  assert.equal(digest, createHash('sha256').update(Buffer.from(salt, 'hex')).update(codes[3].replaceAll('-', '')).digest('hex'));
});

test('a recovery code matches only its own entry, however it was typed', () => {
  const codes = c.generateRecoveryCodes();
  const hashes = codes.map(c.hashRecoveryCode);
  codes.forEach((code, i) => {
    assert.equal(c.findRecoveryMatch(hashes, code), hashes[i]);
    assert.equal(c.findRecoveryMatch(hashes, code.toLowerCase().replaceAll('-', ' ')), hashes[i], 'case, spaces and hyphens are ignored');
    assert.equal(c.findRecoveryMatch(hashes.filter((_, j) => j !== i), code), null, 'a spent entry matches nothing');
  });
  const wrong = codes[0].slice(0, -1) + (codes[0].endsWith('A') ? 'B' : 'A');
  for (const bad of ['', '123456', wrong, codes[0].slice(0, 14), `${codes[0]}A`, 'O0O0-1111-IIII-AAAA']) assert.equal(c.findRecoveryMatch(hashes, bad), null, bad);
  assert.equal(c.findRecoveryMatch(['nonsense', 'a:b', ':'], codes[0]), null, 'malformed stored entries are skipped');
  assert.throws(() => c.hashRecoveryCode('short'));
});
