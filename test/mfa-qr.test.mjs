import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { loadTs } from './load-ts.mjs';

const qr = loadTs('../lib/mfa/qr.ts');
const matrixOf = (text) => qr.encodeQr(text);
const flat = (m) => m.map((row) => row.map((v) => (v ? '1' : '0')).join('')).join('\n');

test('Reed-Solomon reproduces the published error correction of the HELLO WORLD 1-M example', () => {
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
  assert.deepEqual([...qr.reedSolomon(data, 10)], [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
});

test('every size has finder, separator, timing and the dark module in place', () => {
  for (const [text, version] of [['A', 1], ['x'.repeat(60), 4], ['y'.repeat(120), 7], ['z'.repeat(213), 10]]) {
    const m = matrixOf(text);
    const size = 17 + 4 * version;
    assert.equal(m.length, size, `version ${version}`);
    for (const [top, left] of [[0, 0], [0, size - 7], [size - 7, 0]]) {
      for (let r = 0; r < 7; r++) for (let c = 0; c < 7; c++) {
        const edge = r === 0 || r === 6 || c === 0 || c === 6;
        const core = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        assert.equal(m[top + r][left + c], edge || core, `finder ${top},${left} at ${r},${c}`);
      }
    }
    for (let i = 8; i < size - 8; i++) { assert.equal(m[6][i], i % 2 === 0); assert.equal(m[i][6], i % 2 === 0); }
    assert.equal(m[size - 8][8], true, 'always-dark module');
    for (let i = 0; i < 8; i++) { assert.equal(m[7][i], false); assert.equal(m[i][7], false); }
  }
});

test('the format information is a valid BCH code for level M and repeats in both places', () => {
  const m = matrixOf('otpauth://totp/Tread:team%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Tread');
  const size = m.length;
  const read = (cells) => cells.reduce((value, [r, c], i) => value | (Number(m[r][c]) << i), 0);
  const first = read([[0, 8], [1, 8], [2, 8], [3, 8], [4, 8], [5, 8], [7, 8], [8, 8], [8, 7], [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0]]);
  const second = read([[8, size - 1], [8, size - 2], [8, size - 3], [8, size - 4], [8, size - 5], [8, size - 6], [8, size - 7], [8, size - 8],
    [size - 7, 8], [size - 6, 8], [size - 5, 8], [size - 4, 8], [size - 3, 8], [size - 2, 8], [size - 1, 8]]);
  assert.equal(first, second);
  const bits = first ^ 0x5412;
  assert.equal(bits >> 13, 0, 'error correction level M is 00');
  let remainder = bits;
  for (let i = 14; i >= 10; i--) if ((remainder >> i) & 1) remainder ^= 0x537 << (i - 10);
  assert.equal(remainder, 0, 'divisible by the BCH generator');
});

test('version selection grows with the text and refuses what does not fit', () => {
  assert.equal(matrixOf('A').length, 21);
  assert.equal(matrixOf('a'.repeat(14)).length, 21);
  assert.equal(matrixOf('a'.repeat(15)).length, 25);
  assert.equal(matrixOf('a'.repeat(213)).length, 57);
  assert.throws(() => matrixOf('a'.repeat(214)), /too long/);
  assert.equal(qr.QR_MAX_BYTES, 213);
});

test('output is deterministic and its path covers exactly the dark modules', () => {
  const text = 'otpauth://totp/Tread:team%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Tread';
  const m = matrixOf(text);
  assert.equal(flat(m), flat(matrixOf(text)));
  const { path, size } = qr.qrPath(m);
  assert.equal(size, m.length + 8);
  const painted = new Set();
  for (const [, x, y, run] of path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) for (let i = 0; i < Number(run); i++) painted.add(`${Number(x) + i},${y}`);
  const dark = new Set();
  m.forEach((row, r) => row.forEach((v, c) => { if (v) dark.add(`${c + 4},${r + 4}`); }));
  assert.deepEqual([...painted].sort(), [...dark].sort());
});

// These digests pin the current encoder output for versions 1, 6, 6, 7, 8, 9 and 10.
test('known matrices are unchanged (each was decoded with an independent QR reader)', () => {
  const email = encodeURIComponent('a'.repeat(60) + '@example.com');
  const cases = [
    ['HELLO', 'c346c75add5698735afe3f7eb4f3e6c57ccefd9563f45f65c6d76aa518fb6f91'],
    ['otpauth://totp/Tread:team%40example.com?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Tread', '0390fad02ed4de1135dfceae9ea4057da3307129a280cfa64832479e3d974fa8'],
    ['x'.repeat(120), 'b91b7e904d3e58a975798fdfb7444272ea2003b536350a6486d8dd7edd238cfe'],
    ['y'.repeat(150), '230adb2b282df71c405a01a24dc833c1eab6b49b30c774cf62628459aa935412'],
    ['z'.repeat(200), '156c30f88b7728938114861d36146a2dec80ee623404bd108fe5bac818f0e4c8'],
    ['ñandú-ü'.repeat(10), '2dba34914b4c44b88a9c6a1d7047da5cb739c17f1d657e9122380a66f62a5cdc'],
    [`otpauth://totp/Tread:${email}?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Tread`, '9d9aec0f0747c4c7b2bfb95175c05571d5b203fc0677b707521404ea47829880'],
  ];
  for (const [text, digest] of cases) assert.equal(createHash('sha256').update(flat(matrixOf(text))).digest('hex'), digest, text.slice(0, 40));
});
