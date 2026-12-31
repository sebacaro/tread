// Stored images keep their pixels and lose what was written next to them: an editor's camera,
// location, name or comments must never reach a participant who is shown the image.
import assert from 'node:assert/strict';
import test from 'node:test';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { loadTs } from './load-ts.mjs';
import { chromePath, renderInChrome } from './browser.mjs';
import * as clean from '../mcp-server/test/image-fixtures.mjs';

const { stripImageMetadata } = loadTs('../lib/image-metadata.ts');
const SECRET = 'Private Person, 0.0000 N 0.0000 E, my-laptop';
const leaks = (bytes) => ['Private Person', '0.0000 N', 'my-laptop', 'http://ns.adobe.com/xap', 'ICC_PROFILE', 'Photoshop'].filter((text) => bytes.includes(Buffer.from(text, 'latin1')));

const pngChunks = (bytes) => {
  const chunks = [];
  for (let at = 8; at < bytes.length;) {
    const length = bytes.readUInt32BE(at);
    chunks.push({ type: bytes.toString('latin1', at + 4, at + 8), data: bytes.subarray(at + 8, at + 8 + length) });
    at += 12 + length;
  }
  return chunks;
};
const pngChunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
};
const jpegSegment = (marker, data) => {
  const head = Buffer.alloc(4); head.writeUInt16BE(0xff00 | marker); head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, data]);
};
// EXIF with an orientation, an Artist and a GPS pointer, as a phone writes it (little endian).
function exif(orientation) {
  const tiff = Buffer.alloc(8 + 2 + 3 * 12 + 4 + SECRET.length + 1);
  tiff.write('II', 0, 'latin1'); tiff.writeUInt16LE(42, 2); tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(3, 8);
  const entry = (i, tag, type, count, value) => { const at = 10 + i * 12; tiff.writeUInt16LE(tag, at); tiff.writeUInt16LE(type, at + 2); tiff.writeUInt32LE(count, at + 4); tiff.writeUInt32LE(value, at + 8); };
  entry(0, 0x0112, 3, 1, orientation);
  entry(1, 0x013b, 2, SECRET.length + 1, 50);
  entry(2, 0x8825, 4, 1, 0);
  tiff.write(SECRET, 50, 'latin1');
  return Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
}
const xmp = Buffer.from(`http://ns.adobe.com/xap/1.0/\0<x:xmpmeta><dc:creator>${SECRET}</dc:creator></x:xmpmeta>`, 'latin1');

test('PNG keeps its image chunks and loses text, XMP, EXIF, ICC, time and trailing data', async () => {
  const ihdr = clean.png.subarray(8, 33);
  const dirty = Buffer.concat([
    clean.png.subarray(0, 8), ihdr,
    pngChunk('iCCP', Buffer.from('my-laptop\0\0ICC_PROFILE', 'latin1')),
    pngChunk('tEXt', Buffer.from(`Author\0${SECRET}`, 'latin1')),
    pngChunk('iTXt', Buffer.from(`XML:com.adobe.xmp\0\0\0\0\0${xmp}`, 'latin1')),
    pngChunk('eXIf', exif(1).subarray(6)),
    pngChunk('tIME', Buffer.from([7, 234, 1, 1, 0, 0, 0])),
    clean.png.subarray(33),
    Buffer.from(SECRET, 'latin1'),
  ]);
  assert.ok(leaks(dirty).length >= 4);
  const stripped = (await stripImageMetadata(dirty, 'png'));
  assert.deepEqual(leaks(stripped), []);
  assert.deepEqual(pngChunks(stripped).map((chunk) => chunk.type), ['IHDR', 'pHYs', 'IDAT', 'IEND']);
  assert.ok(stripped.equals((await stripImageMetadata(clean.png, 'png'))), 'the same image as the clean one');
  for (const image of [clean.png, clean.widePng]) {
    const once = (await stripImageMetadata(image, 'png'));
    assert.ok(inflateSync(pngChunks(once).find((chunk) => chunk.type === 'IDAT').data).equals(inflateSync(pngChunks(image).find((chunk) => chunk.type === 'IDAT').data)), 'the same pixels');
    assert.ok((await stripImageMetadata(once, 'png')).equals(once), 'stripping again changes nothing');
  }
});

test('JPEG drops EXIF, XMP, IPTC, ICC, comments and trailing data but keeps the orientation', async () => {
  for (const original of [clean.jpeg, clean.progressiveJpeg]) {
    const dirty = Buffer.concat([
      original.subarray(0, 2),
      jpegSegment(0xe1, exif(6)), jpegSegment(0xe1, xmp),
      jpegSegment(0xe2, Buffer.from('ICC_PROFILE\0\x01\x01my-laptop', 'latin1')),
      jpegSegment(0xed, Buffer.from(`Photoshop 3.0\0${SECRET}`, 'latin1')),
      jpegSegment(0xfe, Buffer.from(SECRET, 'latin1')),
      original.subarray(2), Buffer.from(SECRET, 'latin1'),
    ]);
    const stripped = (await stripImageMetadata(dirty, 'jpg'));
    assert.deepEqual(leaks(stripped), []);
    const orientation = stripped.subarray(2, 38);
    assert.equal(orientation.toString('latin1', 4, 10), 'Exif\0\0');
    assert.equal(orientation.readUInt16BE(28), 6, 'the orientation alone is written back');
    assert.ok(stripped.subarray(38).equals(original.subarray(2)), 'the image segments are copied byte for byte');
    // Without an orientation, nothing EXIF is left at all.
    assert.ok((await stripImageMetadata(Buffer.concat([original.subarray(0, 2), jpegSegment(0xe1, exif(1)), original.subarray(2)]), 'jpg')).equals(original));
    assert.ok((await stripImageMetadata(original, 'jpg')).equals(original));
  }
  // JFIF (density) and Adobe (CMYK decoding) are image information and stay.
  const jfif = jpegSegment(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1'));
  const adobe = jpegSegment(0xee, Buffer.from('Adobe\0\x64\0\0\0\0\x01', 'latin1'));
  const kept = Buffer.concat([clean.jpeg.subarray(0, 2), jfif, adobe, clean.jpeg.subarray(2)]);
  assert.ok((await stripImageMetadata(kept, 'jpg')).equals(kept));
});

test('WebP loses EXIF, XMP and ICCP and its header stops announcing them', async () => {
  const chunk = (type, data) => {
    const size = Buffer.alloc(4); size.writeUInt32LE(data.length);
    return Buffer.concat([Buffer.from(type, 'latin1'), size, data, data.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]);
  };
  const vp8x = Buffer.alloc(10); vp8x[0] = 0x20 | 0x08 | 0x04; vp8x.writeUIntLE(1, 4, 3); vp8x.writeUIntLE(2, 7, 3);
  const body = Buffer.concat([chunk('VP8X', vp8x), chunk('ICCP', Buffer.from('ICC_PROFILE my-laptop', 'latin1')), clean.webp.subarray(12), chunk('EXIF', exif(1).subarray(6)), chunk('XMP ', xmp)]);
  const size = Buffer.alloc(4); size.writeUInt32LE(body.length + 4);
  const dirty = Buffer.concat([Buffer.from('RIFF', 'latin1'), size, Buffer.from('WEBP', 'latin1'), body]);
  const stripped = (await stripImageMetadata(dirty, 'webp'));
  assert.deepEqual(leaks(stripped), []);
  assert.equal(stripped.readUInt32LE(4), stripped.length - 8);
  assert.equal(stripped.toString('latin1', 12, 16), 'VP8X');
  assert.equal(stripped[20], 0, 'no ICC, EXIF or XMP flag left');
  assert.ok(stripped.subarray(30).equals(clean.webp.subarray(12)));
  for (const image of [clean.webp, clean.losslessWebp, clean.alphaWebp]) assert.ok((await stripImageMetadata(image, 'webp')).equals(image));
});

// A 1×1 GIF with a graphic control extension.
const GIF = Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64');
test('GIF loses comments and foreign application blocks, keeps frames, timing and looping', async () => {
  const sub = (text) => Buffer.concat([Buffer.from([text.length]), Buffer.from(text, 'latin1')]);
  const loop = Buffer.concat([Buffer.from([0x21, 0xff]), sub('NETSCAPE2.0'), Buffer.from([3, 1, 0, 0, 0])]);
  const comment = Buffer.concat([Buffer.from([0x21, 0xfe]), sub(SECRET), Buffer.from([0])]);
  const xmpBlock = Buffer.concat([Buffer.from([0x21, 0xff]), sub('XMP DataXMP'), sub(xmp.toString('latin1').slice(0, 200)), Buffer.from([0])]);
  const head = GIF.subarray(0, 19);
  const dirty = Buffer.concat([head, loop, comment, xmpBlock, GIF.subarray(19), Buffer.from(SECRET, 'latin1')]);
  const stripped = (await stripImageMetadata(dirty, 'gif'));
  assert.deepEqual(leaks(stripped), []);
  assert.ok(stripped.equals(Buffer.concat([head, loop, GIF.subarray(19)])));
  assert.ok((await stripImageMetadata(GIF, 'gif')).equals(GIF));
});

test('what is kept is rebuilt to its fixed fields: no JFIF thumbnail, no extra bytes, no unknown segments', async () => {
  // JFIF with a 2 x 1 RGB thumbnail that holds the secret, Adobe with bytes after its transform,
  // and a reserved JPGn segment (0xF5) a decoder skips.
  const thumbnail = Buffer.concat([Buffer.from('JFIF\0', 'latin1'), Buffer.from([1, 2, 1, 0, 72, 0, 72, 2, 1]), Buffer.from(SECRET.slice(0, 6), 'latin1')]);
  const adobe = Buffer.concat([Buffer.from('Adobe', 'latin1'), Buffer.from([0, 100, 0, 0, 0, 0, 1]), Buffer.from(SECRET, 'latin1')]);
  const dirty = Buffer.concat([clean.jpeg.subarray(0, 2), jpegSegment(0xe0, thumbnail), jpegSegment(0xee, adobe), jpegSegment(0xf5, Buffer.from(SECRET, 'latin1')), clean.jpeg.subarray(2)]);
  const stripped = (await stripImageMetadata(dirty, 'jpg'));
  assert.deepEqual(leaks(stripped), []);
  assert.ok(!stripped.includes(Buffer.from(SECRET.slice(0, 6), 'latin1')), 'the thumbnail pixels are gone');
  const jfif = jpegSegment(0xe0, Buffer.concat([Buffer.from('JFIF\0', 'latin1'), Buffer.from([1, 2, 1, 0, 72, 0, 72, 0, 0])]));
  const adobeMinimal = jpegSegment(0xee, Buffer.concat([Buffer.from('Adobe', 'latin1'), Buffer.from([0, 100, 0, 0, 0, 0, 1])]));
  assert.ok(stripped.equals(Buffer.concat([clean.jpeg.subarray(0, 2), jfif, adobeMinimal, clean.jpeg.subarray(2)])));

  // PNG: a fixed-size chunk that is too long is dropped, an IHDR of the wrong size refuses the file.
  const ihdr = clean.png.subarray(8, 33);
  const padded = Buffer.concat([clean.png.subarray(0, 33), pngChunk('gAMA', Buffer.concat([Buffer.alloc(4), Buffer.from(SECRET, 'latin1')])), clean.png.subarray(33)]);
  assert.ok((await stripImageMetadata(padded, 'png')).equals((await stripImageMetadata(clean.png, 'png'))));
  const badHeader = Buffer.concat([clean.png.subarray(0, 8), pngChunk('IHDR', Buffer.concat([ihdr.subarray(8, 21), Buffer.from('x')])), clean.png.subarray(33)]);
  assert.equal((await stripImageMetadata(badHeader, 'png')), null);

  // WebP: an animation frame carrying an unknown chunk, and a VP8X longer than its 10 bytes.
  const chunk = (type, data) => {
    const out = Buffer.alloc(8 + data.length + (data.length % 2));
    out.write(type, 0, 'latin1'); out.writeUInt32LE(data.length, 4); data.copy(out, 8);
    return out;
  };
  const riff = (body) => { const head = Buffer.alloc(12); head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(body.length + 4, 4); head.write('WEBP', 8, 'latin1'); return Buffer.concat([head, body]); };
  const vp8 = clean.webp.subarray(12);
  const vp8x = Buffer.from([0x02, 0, 0, 0, 1, 0, 0, 2, 0, 0]);
  const frameHeader = Buffer.from([0, 0, 0, 0, 0, 0, 1, 0, 0, 2, 0, 0, 100, 0, 0, 0]);
  const animated = riff(Buffer.concat([
    chunk('VP8X', Buffer.concat([vp8x, Buffer.from(SECRET, 'latin1')])), chunk('ANIM', Buffer.concat([Buffer.alloc(6), Buffer.from(SECRET, 'latin1')])),
    chunk('ANMF', Buffer.concat([frameHeader, chunk('XMP ', Buffer.from(SECRET, 'latin1')), vp8])),
  ]));
  const strippedWebp = (await stripImageMetadata(animated, 'webp'));
  assert.deepEqual(leaks(strippedWebp), []);
  assert.ok(strippedWebp.equals(riff(Buffer.concat([chunk('VP8X', vp8x), chunk('ANIM', Buffer.alloc(6)), chunk('ANMF', Buffer.concat([frameHeader, vp8]))]))));

  // GIF: a graphic control block and a loop block followed by sub-blocks of text.
  const gifHeader = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.from([1, 0, 1, 0, 0x80, 0, 0]), Buffer.from([0, 0, 0, 255, 255, 255])]);
  const extra = Buffer.concat([Buffer.from([SECRET.length]), Buffer.from(SECRET, 'latin1')]);
  const gce = Buffer.from([0x21, 0xf9, 4, 0, 10, 0, 0]);
  const loop = Buffer.concat([Buffer.from([0x21, 0xff, 11]), Buffer.from('NETSCAPE2.0', 'latin1'), Buffer.from([3, 1, 0, 0])]);
  const frame = Buffer.from([0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 0x01, 0]);
  const gif = Buffer.concat([gifHeader, loop, extra, Buffer.from([0]), gce, extra, Buffer.from([0]), frame, Buffer.from([0x3b])]);
  const strippedGif = (await stripImageMetadata(gif, 'gif'));
  assert.deepEqual(leaks(strippedGif), []);
  assert.ok(strippedGif.equals(Buffer.concat([gifHeader, loop, Buffer.from([0]), gce, Buffer.from([0]), frame, Buffer.from([0x3b])])));
});

// A PNG built from raw rows (each with its filter byte), with chunks before and after the data.
const PNG_SIGNATURE = Buffer.from('\x89PNG\r\n\x1a\n', 'latin1');
function makePng({ width, height, depth = 8, color = 2, raw, data = deflateSync(raw), before = [], after = [] }) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = depth; header[9] = color;
  return Buffer.concat([PNG_SIGNATURE, pngChunk('IHDR', header), ...before, pngChunk('IDAT', data), ...after, pngChunk('IEND', Buffer.alloc(0))]);
}
const pixelsOf = (png) => inflateSync(Buffer.concat(pngChunks(png).filter((chunk) => chunk.type === 'IDAT').map((chunk) => chunk.data)));

test('PNG pixel data is rebuilt: nothing after the compressed stream or past the last pixel survives', async () => {
  // 2x1 RGB: two rows' worth would be extra data; the raw size must be exactly 1 + 2 * 3.
  const raw = Buffer.from([0, 255, 0, 0, 0, 0, 255]);
  const trailing = makePng({ width: 2, height: 1, raw, data: Buffer.concat([deflateSync(raw), Buffer.from(SECRET, 'latin1')]) });
  assert.ok(trailing.includes(Buffer.from(SECRET, 'latin1')));
  const rebuilt = (await stripImageMetadata(trailing, 'png'));
  assert.deepEqual(leaks(rebuilt), [], 'bytes after the zlib stream are gone');
  assert.ok(pixelsOf(rebuilt).equals(raw), 'the pixels are the same');
  assert.equal((await stripImageMetadata(makePng({ width: 2, height: 1, raw: Buffer.concat([raw, Buffer.from(SECRET, 'latin1')]) }), 'png')), null, 'more pixel data than the header gives');
  assert.equal((await stripImageMetadata(makePng({ width: 2, height: 1, raw: raw.subarray(0, 4) }), 'png')), null, 'less pixel data than the header gives');
  assert.equal((await stripImageMetadata(makePng({ width: 2, height: 1, raw: Buffer.from([9, 255, 0, 0, 0, 0, 255]) }), 'png')), null, 'an unknown row filter');

  // 3x2 one-bit grayscale: each row is one byte, of which 5 bits are unused and must be cleared,
  // under any filter (here Sub, then Up).
  const bits = makePng({ width: 3, height: 2, depth: 1, color: 0, raw: Buffer.from([1, 0b10111111, 2, 0b00100000]) });
  const cleared = pixelsOf((await stripImageMetadata(bits, 'png')));
  const plain0 = cleared[1];
  const plain1 = (cleared[3] + plain0) & 0xff;
  assert.equal(plain0, 0b10100000, 'the first row keeps its 3 pixels, unused bits cleared');
  assert.equal(plain1, 0b11000000, 'the second row too, unfiltered against the row as it was');
  // Interlaced images are checked pass by pass: a 1x1 image has a single pass.
  const interlaced = Buffer.from(makePng({ width: 1, height: 1, raw: Buffer.from([0, 1, 2, 3]) }));
  interlaced[8 + 8 + 12] = 1;
  interlaced.writeUInt32BE(crc32(interlaced.subarray(12, 29)), 29);
  assert.ok(pixelsOf((await stripImageMetadata(interlaced, 'png'))).equals(Buffer.from([0, 1, 2, 3])));
});

test('PNG color chunks are kept only at the size their color type gives', async () => {
  const raw = Buffer.from([0, 255, 0, 0]);
  const types = async (png) => pngChunks(await stripImageMetadata(png, 'png')).map((chunk) => chunk.type);
  // RGB: tRNS is 6 bytes, bKGD 6 and sBIT 3. Anything longer could carry hidden bytes.
  const rgb = (chunks) => makePng({ width: 1, height: 1, raw, before: chunks });
  assert.deepEqual(await types(rgb([pngChunk('tRNS', Buffer.alloc(6)), pngChunk('bKGD', Buffer.alloc(6)), pngChunk('sBIT', Buffer.from([8, 8, 8]))])), ['IHDR', 'tRNS', 'bKGD', 'sBIT', 'IDAT', 'IEND']);
  assert.deepEqual(await types(rgb([pngChunk('tRNS', Buffer.concat([Buffer.alloc(6), Buffer.from(SECRET, 'latin1')])), pngChunk('bKGD', Buffer.alloc(2)), pngChunk('sBIT', Buffer.alloc(4))])), ['IHDR', 'IDAT', 'IEND']);
  // Palette: tRNS never longer than the palette; grayscale has no palette.
  const palette = (trns) => makePng({ width: 1, height: 1, color: 3, raw: Buffer.from([0, 0]), before: [pngChunk('PLTE', Buffer.alloc(6)), pngChunk('tRNS', trns)] });
  assert.deepEqual(await types(palette(Buffer.alloc(2))), ['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND']);
  assert.deepEqual(await types(palette(Buffer.alloc(768))), ['IHDR', 'PLTE', 'IDAT', 'IEND']);
  assert.deepEqual(await types(makePng({ width: 1, height: 1, color: 0, raw: Buffer.from([0, 0]), before: [pngChunk('PLTE', Buffer.alloc(6))] })), ['IHDR', 'IDAT', 'IEND']);
  assert.equal((await stripImageMetadata(makePng({ width: 1, height: 1, color: 3, raw: Buffer.from([0, 0]) }), 'png')), null, 'a palette image needs its palette');
});

test('an indexed PNG keeps only the palette entries its bit depth can address', async () => {
  const chunksOf = async (png) => pngChunks(await stripImageMetadata(png, 'png'));
  // 1 bit per pixel: two colors at most. A 256-entry palette could hide 762 bytes.
  const hidden = Buffer.concat([Buffer.from([0, 0, 0, 255, 255, 255]), Buffer.from(SECRET.padEnd(762, '.'), 'latin1')]);
  const indexed = (before) => makePng({ width: 1, height: 1, depth: 1, color: 3, raw: Buffer.from([0, 0x80]), before: [pngChunk('PLTE', hidden), ...before] });
  const kept = await chunksOf(indexed([pngChunk('tRNS', Buffer.from([0, 255])), pngChunk('bKGD', Buffer.from([1]))]));
  assert.deepEqual(kept.map((chunk) => chunk.type), ['IHDR', 'PLTE', 'tRNS', 'bKGD', 'IDAT', 'IEND']);
  assert.ok(kept.find((chunk) => chunk.type === 'PLTE').data.equals(hidden.subarray(0, 6)), 'two entries, the rest gone');
  // tRNS and bKGD never reach past what is kept.
  const past = await chunksOf(indexed([pngChunk('tRNS', Buffer.from([0, 255, 7])), pngChunk('bKGD', Buffer.from([2]))]));
  assert.deepEqual(past.map((chunk) => chunk.type), ['IHDR', 'PLTE', 'IDAT', 'IEND']);
  // 2 and 4 bits: four and sixteen entries.
  for (const [depth, entries] of [[2, 4], [4, 16], [8, 256]]) {
    const png = makePng({ width: 1, height: 1, depth, color: 3, raw: Buffer.from([0, 0]), before: [pngChunk('PLTE', Buffer.alloc(768, 1))] });
    assert.equal((await chunksOf(png)).find((chunk) => chunk.type === 'PLTE').data.length, entries * 3, `depth ${depth}`);
  }
  // A truecolor image draws without a palette: its suggested one is dropped.
  const rgb = makePng({ width: 1, height: 1, raw: Buffer.from([0, 1, 2, 3]), before: [pngChunk('PLTE', hidden)] });
  assert.deepEqual((await chunksOf(rgb)).map((chunk) => chunk.type), ['IHDR', 'IDAT', 'IEND']);
});

test('the work one PNG can ask for is bounded before anything is decompressed', async () => {
  // A million one-pixel rows is accepted; one more row is refused unread.
  const rows = 1 << 20;
  const tall = Buffer.alloc(rows * 2);
  for (let r = 0; r < rows; r++) tall[r * 2 + 1] = 0xff;
  const accepted = await stripImageMetadata(makePng({ width: 1, height: rows, depth: 1, color: 0, raw: tall }), 'png');
  assert.ok(accepted, 'the largest allowed number of rows');
  assert.ok(pixelsOf(accepted).every((byte, i) => byte === (i % 2 ? 0x80 : 0)), 'the unused bits of every row were cleared');
  const bomb = makePng({ width: 1, height: rows + 1, depth: 1, color: 0, raw: Buffer.alloc(0), data: Buffer.from('not inspected') });
  assert.equal(await stripImageMetadata(bomb, 'png'), null, 'too many rows, refused before its data is read');
  // More decompressed bytes than the limit: 4097 x 4096 RGBA.
  assert.equal(await stripImageMetadata(makePng({ width: 4097, height: 4096, color: 6, raw: Buffer.alloc(0), data: Buffer.from('x') }), 'png'), null);
  // Animation frames: at most 1024, each inside the image.
  const control = (sequence, w = 1, h = 1, x = 0) => {
    const data = Buffer.alloc(26);
    data.writeUInt32BE(sequence, 0); data.writeUInt32BE(w, 4); data.writeUInt32BE(h, 8); data.writeUInt32BE(x, 12);
    return pngChunk('fcTL', data);
  };
  const animation = Buffer.alloc(8); animation.writeUInt32BE(1025, 0);
  const raw = Buffer.from([0, 1, 2, 3]);
  const frames = (count) => makePng({ width: 1, height: 1, raw, before: [pngChunk('acTL', animation)], after: Array.from({ length: count }, (_, i) => control(i)) });
  assert.ok(await stripImageMetadata(frames(1024), 'png'));
  assert.equal(await stripImageMetadata(frames(1025), 'png'), null, 'too many frames');
  assert.equal(await stripImageMetadata(makePng({ width: 1, height: 1, raw, after: [control(0, 2, 1)] }), 'png'), null, 'a frame wider than the image');
  assert.equal(await stripImageMetadata(makePng({ width: 1, height: 1, raw, after: [control(0, 1, 1, 1)] }), 'png'), null, 'a frame past its edge');
});

test('stripping a PNG lets other work run meanwhile', async () => {
  const rows = 200000;
  const raw = Buffer.alloc(rows * 2);
  let ticks = 0;
  const timer = setInterval(() => { ticks++; }, 0);
  const result = await stripImageMetadata(makePng({ width: 1, height: rows, depth: 1, color: 0, raw }), 'png');
  clearInterval(timer);
  assert.ok(result);
  assert.ok(ticks > 0, 'timers fired while the image was rebuilt');
});

test('APNG frames are rebuilt one chunk each and renumbered', async () => {
  const raw = Buffer.from([0, 1, 2, 3]);
  const control = (sequence) => { const data = Buffer.alloc(26); data.writeUInt32BE(sequence, 0); data.writeUInt32BE(1, 4); data.writeUInt32BE(1, 8); return pngChunk('fcTL', data); };
  const frame = (sequence, data) => { const number = Buffer.alloc(4); number.writeUInt32BE(sequence); return pngChunk('fdAT', Buffer.concat([number, data])); };
  const animation = Buffer.alloc(8); animation.writeUInt32BE(2, 0);
  const compressed = Buffer.concat([deflateSync(raw), Buffer.from(SECRET, 'latin1')]);
  const apng = makePng({ width: 1, height: 1, raw, before: [pngChunk('acTL', animation), control(0)], after: [
    pngChunk('tEXt', Buffer.from(`Author\0${SECRET}`, 'latin1')), control(7),
    frame(8, compressed.subarray(0, 5)), frame(9, compressed.subarray(5)),
  ] });
  const stripped = (await stripImageMetadata(apng, 'png'));
  assert.deepEqual(leaks(stripped), []);
  const chunks = pngChunks(stripped);
  assert.deepEqual(chunks.map((chunk) => chunk.type), ['IHDR', 'acTL', 'fcTL', 'IDAT', 'fcTL', 'fdAT', 'IEND']);
  assert.deepEqual(chunks.filter((chunk) => chunk.type === 'fcTL' || chunk.type === 'fdAT').map((chunk) => chunk.data.readUInt32BE(0)), [0, 1, 2]);
  assert.ok(inflateSync(chunks.find((chunk) => chunk.type === 'fdAT').data.subarray(4)).equals(raw));
});

test('an image that cannot be parsed is refused instead of being stored as it came', async () => {
  for (const [kind, image] of [['png', clean.png], ['jpg', clean.jpeg], ['webp', clean.webp], ['gif', GIF]]) {
    assert.equal((await stripImageMetadata(image.subarray(0, image.length - 3), kind)), null, kind);
  }
  assert.equal((await stripImageMetadata(Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(16)]), 'png')), null);
  const storage = loadTs('../lib/storage.ts', { '@vercel/blob': {} });
  const avif = Buffer.concat([Buffer.from([0, 0, 0, 0x1c]), Buffer.from('ftypavif', 'latin1'), Buffer.alloc(16)]);
  assert.equal(storage.sniffImage(avif), 'avif', 'still recognised, so an earlier one is still served');
  assert.equal(await storage.cleanImage(avif), null, 'but no longer taken: its metadata cannot be removed');
});

test('every upload path stores the stripped bytes: Blob, object store and Postgres', async () => {
  const dirty = Buffer.concat([clean.png.subarray(0, 33), pngChunk('tEXt', Buffer.from(`Author\0${SECRET}`, 'latin1')), clean.png.subarray(33)]);
  const file = () => new File([dirty], 'shot.png', { type: 'image/png' });
  const stored = [];
  const blob = { put: async (_path, bytes) => { stored.push(Buffer.from(bytes)); return {}; } };
  const fetch = async (_url, init = {}) => { if (init.method === 'PUT') stored.push(Buffer.from(init.body)); return new Response(null, { status: 201 }); };
  const envs = [{ BLOB_READ_WRITE_TOKEN: 'blob-token' }, { OBJECT_STORAGE_URL: 'https://objects.example.com', OBJECT_STORAGE_TOKEN: 'a'.repeat(40) }];
  for (const env of envs) {
    const globals = { process: { env }, fetch, AbortSignal, File, setTimeout, console: { error() {} } };
    const storage = loadTs('../lib/storage.ts', { '@vercel/blob': blob }, globals);
    await storage.saveScreenshot(file());
    // Research images: the same cleaning, then the same stores, or Postgres without object storage.
    const statements = [];
    const db = {
      execute: async (query) => { statements.push(query); return { rows: [{ name: 'x' }] }; },
      // The object-store path saves the row and releases its upload hold together.
      batch: async (queries) => { statements.push(...queries); return queries.map(() => ({ rows: [{ name: 'x' }] })); },
    };
    const images = loadTs('../lib/research/images.ts', { '@vercel/blob': blob, '@/lib/storage': storage, '@/lib/db': { db }, '@/lib/research/blocks': { IMAGE_NAME: /^$/ } }, globals);
    await images.saveImage('00000000-0000-4000-8000-000000000000', file());
    if (!storage.objectStorageEnabled()) {
      const chunks = statements.flatMap((query) => query.queryChunks ?? []).filter((chunk) => typeof chunk === 'string' && /^[A-Za-z0-9+/]+=*$/.test(chunk) && chunk.length > 40);
      assert.ok(chunks.length, 'the Postgres insert carries the bytes');
      for (const chunk of chunks) stored.push(Buffer.from(chunk, 'base64'));
    }
  }
  assert.equal(stored.length, 4, 'Blob shot, Blob-mode image in Postgres, object shot, object image');
  for (const bytes of stored) assert.ok(bytes.equals((await stripImageMetadata(clean.png, 'png'))), 'stored without the text chunk');
});

test('stripped images still decode in a browser, and a rotated JPEG still shows rotated', { skip: !chromePath }, async (t) => {
  const tag = (bytes, kind) => `data:image/${kind};base64,${bytes.toString('base64')}`;
  const rotated = (await stripImageMetadata(Buffer.concat([clean.jpeg.subarray(0, 2), jpegSegment(0xe1, exif(6)), jpegSegment(0xfe, Buffer.from(SECRET)), clean.jpeg.subarray(2)]), 'jpg'));
  const images = [
    [(await stripImageMetadata(clean.png, 'png')), 'png', [2, 3]], [(await stripImageMetadata(clean.webp, 'webp')), 'webp', [2, 3]],
    [(await stripImageMetadata(clean.alphaWebp, 'webp')), 'webp', [2, 3]], [(await stripImageMetadata(GIF, 'gif')), 'gif', [1, 1]],
    [(await stripImageMetadata(clean.progressiveJpeg, 'jpg')), 'jpeg', [2, 3]], [rotated, 'jpeg', [3, 2]],
  ];
  const html = `<!doctype html><body>${images.map(([bytes, kind]) => `<img src="${tag(bytes, kind)}">`).join('')}</body>`;
  const page = await renderInChrome({ routes: { '/': { type: 'text/html', body: html } } });
  t.after(page.close);
  await page.waitFor(`document.images.length === ${images.length} && [...document.images].every((image) => image.complete)`);
  const sizes = await page.evaluate(`[...document.images].map((image) => [image.naturalWidth, image.naturalHeight])`);
  assert.deepEqual(sizes, images.map(([, , size]) => size));
});
