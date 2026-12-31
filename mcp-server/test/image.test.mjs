import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { imageMimeType } from '../dist/image.js';
import { loadImageFile } from '../dist/safety.js';
import { png, jpeg, progressiveJpeg, webp, losslessWebp, alphaWebp, widePng } from './image-fixtures.mjs';

test('complete PNG, JPEG and static WebP variants pass; every truncated prefix fails', () => {
  for (const [bytes, type] of [[png, 'image/png'], [jpeg, 'image/jpeg'], [progressiveJpeg, 'image/jpeg'], [webp, 'image/webp'], [losslessWebp, 'image/webp'], [alphaWebp, 'image/webp']]) {
    assert.equal(imageMimeType(bytes), type);
    for (let end = 0; end < bytes.length; end++) {
      assert.equal(imageMimeType(bytes.subarray(0, end)), null, `${type} truncated at ${end}`);
    }
  }
});

test('PNG permits one PLTE chunk but rejects a duplicate with a valid CRC', () => {
  const palette = Buffer.from('00000003504c544528507875418ed8', 'hex');
  const header = png.subarray(0, 33);
  const remaining = png.subarray(33);
  assert.equal(imageMimeType(Buffer.concat([header, palette, remaining])), 'image/png');
  assert.equal(imageMimeType(Buffer.concat([header, palette, palette, remaining])), null);
});

test('rejects invalid dimensions, chunk lengths, PNG CRC, JPEG frames and WebP headers', () => {
  assert.equal(imageMimeType(widePng), null, 'a real PNG wider than 16384 is refused');
  const badPng = Buffer.from(png);
  badPng[29] ^= 1;
  assert.equal(imageMimeType(badPng), null, 'IHDR CRC mismatch');
  const hugeChunk = Buffer.from(png);
  hugeChunk.writeUInt32BE(0xffffffff, 8);
  assert.equal(imageMimeType(hugeChunk), null);
  const noSof = Buffer.from(jpeg);
  const sof = noSof.indexOf(Buffer.from([0xff, 0xc0]));
  noSof[sof + 1] = 0xfe;
  assert.equal(imageMimeType(noSof), null, 'SOS without a frame');
  for (const width of [0, 16385]) {
    const badJpeg = Buffer.from(jpeg);
    badJpeg.writeUInt16BE(width, sof + 7);
    assert.equal(imageMimeType(badJpeg), null);
  }
  const tooManyPixels = Buffer.from(jpeg);
  tooManyPixels.writeUInt16BE(8001, sof + 5);
  tooManyPixels.writeUInt16BE(8001, sof + 7);
  assert.equal(imageMimeType(tooManyPixels), null, 'more than 64 million pixels');
  const noScan = jpeg.subarray(0, jpeg.indexOf(Buffer.from([0xff, 0xda])));
  assert.equal(imageMimeType(Buffer.concat([noScan, Buffer.from([0xff, 0xd9])])), null);
  for (const [offset, value] of [[0, 0xd2], [4, 0], [16, 0xff], [20, 1], [23, 0], [26, 0]]) {
    const badWebp = Buffer.from(webp);
    badWebp[offset] = value;
    if (offset === 26) badWebp[27] = 0;
    assert.equal(imageMimeType(badWebp), null, `WebP header at ${offset}`);
  }
  const animated = Buffer.from(alphaWebp);
  animated[20] |= 2;
  assert.equal(imageMimeType(animated), null, 'animation is not a screenshot');
});

test('loadImageFile rejects signature-only payloads before uploading and accepts complete fixtures', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mcp-image-'));
  const previous = process.env.MCP_WORKSPACE_ROOT;
  process.env.MCP_WORKSPACE_ROOT = root;
  try {
    for (const [extension, bytes] of [['png', png], ['jpg', jpeg], ['webp', webp]]) {
      const path = join(root, `image.${extension}`);
      await writeFile(path, bytes);
      const file = await loadImageFile(path);
      assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
      const signature = bytes.subarray(0, extension === 'png' ? 8 : extension === 'jpg' ? 3 : 12);
      await writeFile(path, Buffer.concat([signature, Buffer.from('private text')]));
      await assert.rejects(loadImageFile(path), /structure/i);
      await writeFile(path, bytes.subarray(0, -1));
      await assert.rejects(loadImageFile(path), /structure/i);
    }
  } finally {
    if (previous === undefined) delete process.env.MCP_WORKSPACE_ROOT;
    else process.env.MCP_WORKSPACE_ROOT = previous;
    await rm(root, { recursive: true, force: true });
  }
});
