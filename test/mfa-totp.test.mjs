import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';

const t = loadTs('../lib/mfa/totp.ts');
const SECRETS = { sha1: '12345678901234567890', sha256: '12345678901234567890123456789012', sha512: '1234567890123456789012345678901234567890123456789012345678901234' };

// RFC 6238 Appendix B, 8 digits. The RFC lists them per hash with that hash's own secret.
const VECTORS = [
  [59, '94287082', '46119246', '90693936'],
  [1111111109, '07081804', '68084774', '25091201'],
  [1111111111, '14050471', '67062674', '99943326'],
  [1234567890, '89005924', '91819424', '93441116'],
  [2000000000, '69279037', '90698825', '38618901'],
  [20000000000, '65353130', '77737706', '47863826'],
];

test('TOTP matches every RFC 6238 test vector for SHA-1, SHA-256 and SHA-512', () => {
  for (const [seconds, sha1, sha256, sha512] of VECTORS) {
    for (const [algorithm, expected] of [['sha1', sha1], ['sha256', sha256], ['sha512', sha512]]) {
      assert.equal(t.totp(Buffer.from(SECRETS[algorithm]), seconds * 1000, 8, algorithm), expected, `${algorithm} at T=${seconds}`);
    }
  }
});

test('HOTP matches the RFC 4226 test vectors', () => {
  const expected = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
  expected.forEach((code, counter) => assert.equal(t.hotp(Buffer.from(SECRETS.sha1), counter), code));
});

test('Base32 follows RFC 4648 and rejects what is not Base32', () => {
  for (const [text, encoded] of [['f', 'MY'], ['fo', 'MZXQ'], ['foo', 'MZXW6'], ['foob', 'MZXW6YQ'], ['fooba', 'MZXW6YTB'], ['foobar', 'MZXW6YTBOI']]) {
    assert.equal(t.base32Encode(Buffer.from(text)), encoded);
    assert.equal(t.base32Decode(encoded).toString(), text);
    assert.equal(t.base32Decode(`${encoded.toLowerCase().replace(/(..)/g, '$1 ')}${'='.repeat((8 - (encoded.length % 8)) % 8)}`).toString(), text, 'case, spaces and padding are ignored');
  }
  for (const bad of ['', '1', 'MZXW6!', 'MZXW6YTB0']) assert.equal(t.base32Decode(bad), null);
  const secret = t.generateSecret();
  assert.equal(secret.length, 20, '160 bits');
  assert.deepEqual([...t.base32Decode(t.base32Encode(secret))], [...secret]);
  assert.notDeepEqual([...secret], [...t.generateSecret()]);
});

test('a code is accepted within one step either side of now and not beyond', () => {
  const secret = Buffer.from(SECRETS.sha1);
  const now = 1_700_000_010_000;
  const step = t.timeStep(now);
  for (const offset of [-1, 0, 1]) assert.equal(t.matchTotp(secret, t.hotp(secret, step + offset), now), step + offset);
  for (const offset of [-3, -2, 2, 3]) assert.equal(t.matchTotp(secret, t.hotp(secret, step + offset), now), null);
  assert.equal(t.matchTotp(secret, t.hotp(secret, step), now, 0), step);
  assert.equal(t.matchTotp(secret, t.hotp(secret, step + 1), now, 0), null);
});

test('the window slides with the clock: a step stays valid for 30 s after the next one begins', () => {
  const secret = Buffer.from(SECRETS.sha1);
  const last = 30_000 * 1_000_000 + 29_999; // last millisecond of step 1,000,000
  const code = t.hotp(secret, 999_999);
  assert.equal(t.matchTotp(secret, code, last), 999_999);
  assert.equal(t.matchTotp(secret, code, last + 1), null, 'step 1,000,001 no longer reaches back two steps');
});

test('only six digits count: other lengths, spaces, letters and non-strings never match', () => {
  const secret = Buffer.from(SECRETS.sha1);
  const now = 1_700_000_010_000;
  const good = t.hotp(secret, t.timeStep(now));
  for (const bad of ['', good.slice(1), `${good}0`, ` ${good}`, `${good} `, good.replace(/\d$/, 'x'), '000000'.replace(/0/g, '٠')]) {
    if (bad !== good) assert.equal(t.matchTotp(secret, bad, now), null, JSON.stringify(bad));
  }
});

test('the otpauth URI carries the secret, issuer and a safely encoded account', () => {
  const secret = Buffer.from(SECRETS.sha1);
  const uri = new URL(t.otpauthUri(secret, 'a b+c@example.com', 'Tread'));
  assert.equal(uri.protocol, 'otpauth:');
  assert.equal(uri.hostname, 'totp');
  assert.equal(decodeURIComponent(uri.pathname), '/Tread:a b+c@example.com');
  assert.equal(uri.searchParams.get('secret'), t.base32Encode(secret));
  assert.equal(uri.searchParams.get('issuer'), 'Tread');
});
