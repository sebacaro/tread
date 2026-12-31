// Minimal QR Code encoder (ISO/IEC 18004): byte mode, error correction M, versions 1-10 (up to 213
// bytes). It exists so the TOTP secret is drawn on our own server and never sent to a QR service or
// added as a dependency. The matrix is pinned by test/mfa-qr.test.mjs (structure and Reed-Solomon)
// and was decoded with an independent reader when written.

// Per version, level M: [EC codewords per block, [blocks, data codewords] groups].
const BLOCKS: Record<number, [number, [number, number][]]> = {
  1: [10, [[1, 16]]], 2: [16, [[1, 28]]], 3: [26, [[1, 44]]], 4: [18, [[2, 32]]], 5: [24, [[2, 43]]],
  6: [16, [[4, 27]]], 7: [18, [[4, 31]]], 8: [22, [[2, 38], [2, 39]]], 9: [22, [[3, 36], [2, 37]]], 10: [26, [[4, 43], [1, 44]]],
};
const ALIGNMENT: Record<number, number[]> = {
  1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50],
};

const dataCodewords = (version: number) => BLOCKS[version][1].reduce((sum, [blocks, size]) => sum + blocks * size, 0);
export const QR_MAX_BYTES = dataCodewords(10) - 3;

// GF(256) with the QR polynomial 0x11D.
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x <<= 1;
  if (x & 256) x ^= 0x11d;
}
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const mul = (a: number, b: number) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

/** Remainder of data(x)·x^n divided by the generator polynomial of degree n. */
export function reedSolomon(data: number[], degree: number): number[] {
  let generator = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(generator.length + 1).fill(0);
    generator.forEach((coefficient, j) => {
      next[j] ^= coefficient;
      next[j + 1] ^= mul(coefficient, EXP[i]);
    });
    generator = next;
  }
  const remainder = new Array(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ remainder.shift();
    remainder.push(0);
    generator.slice(1).forEach((coefficient, i) => { remainder[i] ^= mul(coefficient, factor); });
  }
  return remainder;
}

function encodeData(bytes: Uint8Array, version: number): number[] {
  const bits: number[] = [];
  const push = (value: number, length: number) => { for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
  push(0b0100, 4);
  push(bytes.length, version < 10 ? 8 : 16);
  bytes.forEach((byte) => push(byte, 8));
  const capacity = dataCodewords(version) * 8;
  push(0, Math.min(4, capacity - bits.length));
  while (bits.length % 8) bits.push(0);
  const codewords: number[] = [];
  for (let i = 0; i < bits.length; i += 8) codewords.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; codewords.length < dataCodewords(version); pad ^= 0xec ^ 0x11) codewords.push(pad);
  return codewords;
}

function interleave(data: number[], version: number): number[] {
  const [ecLength, groups] = BLOCKS[version];
  const blocks: { data: number[]; ec: number[] }[] = [];
  let offset = 0;
  for (const [count, size] of groups) {
    for (let i = 0; i < count; i++) {
      const block = data.slice(offset, offset + size);
      offset += size;
      blocks.push({ data: block, ec: reedSolomon(block, ecLength) });
    }
  }
  const out: number[] = [];
  for (let i = 0; i < Math.max(...blocks.map((block) => block.data.length)); i++) {
    for (const block of blocks) if (i < block.data.length) out.push(block.data[i]);
  }
  for (let i = 0; i < ecLength; i++) for (const block of blocks) out.push(block.ec[i]);
  return out;
}

const bch = (value: number, generator: number, shift: number) => {
  let remainder = value << shift;
  const top = 31 - Math.clz32(generator);
  for (let i = 31 - Math.clz32(remainder); i >= top; i--) if ((remainder >>> i) & 1) remainder ^= generator << (i - top);
  return (value << shift) | remainder;
};

const MASKS: ((row: number, col: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (_r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function build(version: number, codewords: number[], mask: number) {
  const size = 17 + 4 * version;
  const modules = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const reserved = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const set = (row: number, col: number, dark: boolean) => { modules[row][col] = dark; reserved[row][col] = true; };

  const finder = (top: number, left: number) => {
    for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {
      const row = top + r, col = left + c;
      if (row < 0 || col < 0 || row >= size || col >= size) continue;
      const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
      set(row, col, r >= 0 && r <= 6 && c >= 0 && c <= 6 && ring !== 2);
    }
  };
  finder(0, 0); finder(0, size - 7); finder(size - 7, 0);
  for (let i = 8; i < size - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  const centers = ALIGNMENT[version];
  for (const r of centers) for (const c of centers) {
    // The three corners belong to the finder patterns; the other crossings, timing line included, get one.
    if ((r < 9 && c < 9) || (r < 9 && c > size - 10) || (r > size - 10 && c < 9)) continue;
    for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
  }
  set(size - 8, 8, true); // the always-dark module

  // Format information (level M = 00) and, from version 7, version information.
  const format = bch((0b00 << 3) | mask, 0x537, 10) ^ 0x5412;
  const formatBit = (i: number) => ((format >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) set(i, 8, formatBit(i));
  set(7, 8, formatBit(6)); set(8, 8, formatBit(7)); set(8, 7, formatBit(8));
  for (let i = 9; i < 15; i++) set(8, 14 - i, formatBit(i));
  for (let i = 0; i < 8; i++) set(8, size - 1 - i, formatBit(i));
  for (let i = 8; i < 15; i++) set(size - 15 + i, 8, formatBit(i));
  if (version >= 7) {
    const info = bch(version, 0x1f25, 12);
    for (let i = 0; i < 18; i++) {
      const dark = ((info >>> i) & 1) === 1;
      const a = Math.floor(i / 3), b = (i % 3) + size - 11;
      set(a, b, dark); set(b, a, dark);
    }
  }

  // Data, zigzag from the bottom right, two columns at a time, skipping the timing column.
  const bits = codewords.flatMap((byte) => Array.from({ length: 8 }, (_, i) => (byte >>> (7 - i)) & 1));
  let index = 0;
  for (let right = size - 1, up = true; right >= 1; right -= 2, up = !up) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const row = up ? size - 1 - step : step;
      for (const col of [right, right - 1]) {
        if (reserved[row][col]) continue;
        const bit = index < bits.length ? bits[index++] === 1 : false;
        modules[row][col] = bit !== MASKS[mask](row, col);
      }
    }
  }
  return modules;
}

function penalty(m: boolean[][]): number {
  const size = m.length;
  let score = 0;
  const lines = [...m, ...m.map((_, c) => m.map((row) => row[c]))];
  for (const line of lines) {
    for (let i = 0, run = 1; i < size; i++) {
      if (i > 0 && line[i] === line[i - 1]) { run++; if (run === 5) score += 3; else if (run > 5) score++; } else run = 1;
    }
    const text = line.map((v) => (v ? '1' : '0')).join('');
    for (const pattern of ['10111010000', '00001011101']) for (let at = text.indexOf(pattern); at !== -1; at = text.indexOf(pattern, at + 1)) score += 40;
  }
  for (let r = 0; r < size - 1; r++) for (let c = 0; c < size - 1; c++) {
    if (m[r][c] === m[r][c + 1] && m[r][c] === m[r + 1][c] && m[r][c] === m[r + 1][c + 1]) score += 3;
  }
  const dark = m.flat().filter(Boolean).length;
  return score + Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5) * 10;
}

/** Smallest version that fits, best of the eight masks. Throws when the text is over QR_MAX_BYTES. */
export function encodeQr(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  for (let version = 1; version <= 10; version++) {
    if (bytes.length > dataCodewords(version) - (version < 10 ? 2 : 3)) continue;
    const codewords = interleave(encodeData(bytes, version), version);
    let best: boolean[][] | null = null;
    let bestScore = Infinity;
    for (let mask = 0; mask < 8; mask++) {
      const candidate = build(version, codewords, mask);
      const score = penalty(candidate);
      if (score < bestScore) { best = candidate; bestScore = score; }
    }
    return best!;
  }
  throw new Error('text too long for the QR encoder');
}

/** SVG path covering every dark module (one unit per module), with the 4-module quiet zone included in the viewBox. */
export function qrPath(matrix: boolean[][]): { path: string; size: number } {
  const quiet = 4;
  const parts: string[] = [];
  matrix.forEach((row, r) => {
    for (let c = 0; c < row.length; c++) {
      if (!row[c]) continue;
      let end = c;
      while (end + 1 < row.length && row[end + 1]) end++;
      parts.push(`M${c + quiet} ${r + quiet}h${end - c + 1}v1h-${end - c + 1}z`);
      c = end;
    }
  });
  return { path: parts.join(''), size: matrix.length + quiet * 2 };
}
