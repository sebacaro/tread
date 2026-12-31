// Every image Tread stores (project screenshots and research images, in Blob, the object store
// or Postgres) passes through here first. What an editor's camera or editor wrote next to the
// pixels (EXIF with GPS and device, XMP, IPTC, ICC profiles with their names, comments, text
// chunks) is dropped, so a participant who is served the image gets the pixels and nothing else.
// PNG pixel data is decompressed, checked to be exactly what the header describes, cleared of
// the unused bits at the end of each row and compressed again, so nothing but pixels survives in
// it. For JPEG, GIF and WebP only the container is rewritten: their compressed image data is
// copied byte for byte. No image library is needed. Anything that cannot be parsed is refused
// rather than stored as is. The PNG work is bounded and runs off the event loop where it can:
// zlib in its thread pool, the row loop in slices between other requests.
import { setImmediate as yieldToOthers } from 'node:timers/promises';
import { promisify } from 'node:util';
import { crc32, deflate, inflate } from 'node:zlib';

const inflateAsync = promisify(inflate);
const deflateAsync = promisify(deflate);

export type ImageKind = 'png' | 'jpg' | 'gif' | 'webp';

class Malformed extends Error {}
const fail = (): never => { throw new Malformed(); };

function need(bytes: Buffer, end: number) {
  if (end > bytes.length) fail();
}

// PNG: the chunks a decoder needs to draw the image, animation (APNG) and plain color
// information. Text (tEXt, zTXt, iTXt), eXIf, tIME, iCCP and anything private are dropped.
const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'cICP', 'sBIT', 'bKGD', 'pHYs', 'acTL', 'fcTL', 'fdAT']);
// A chunk with a fixed layout is kept only at that size, so it cannot carry anything else.
const PNG_SIZE: Record<string, (length: number) => boolean> = {
  IHDR: (n) => n === 13, IEND: (n) => n === 0, gAMA: (n) => n === 4, cHRM: (n) => n === 32, sRGB: (n) => n === 1,
  cICP: (n) => n === 4, pHYs: (n) => n === 9, acTL: (n) => n === 8, fcTL: (n) => n === 26, PLTE: (n) => n > 0 && n % 3 === 0,
};
// Per color type: channels, allowed bit depths, and the sizes of tRNS, bKGD and sBIT.
const PNG_COLOR: Record<number, { channels: number; depths: number[]; trns?: number; bkgd: number; sbit: number }> = {
  0: { channels: 1, depths: [1, 2, 4, 8, 16], trns: 2, bkgd: 2, sbit: 1 },
  2: { channels: 3, depths: [8, 16], trns: 6, bkgd: 6, sbit: 3 },
  3: { channels: 1, depths: [1, 2, 4, 8], bkgd: 1, sbit: 3 },
  4: { channels: 2, depths: [8, 16], bkgd: 2, sbit: 2 },
  6: { channels: 4, depths: [8, 16], bkgd: 6, sbit: 4 },
};
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
// Limits on the work one upload can ask for, across all frames: decompressed bytes (a 4096 by
// 4096 RGBA screenshot is 64 MiB), rows (each costs a step even when nothing in it changes) and
// animation frames. A 4.5 MB upload of real pixels stays below them.
const PNG_MAX_RAW = 64 * 1048576;
const PNG_MAX_ROWS = 1 << 20;
const PNG_MAX_FRAMES = 1024;
// The row loop lets other requests run after this many bytes or rows.
const SLICE_BYTES = 1 << 20;
const SLICE_ROWS = 1 << 16;

function pngChunk(type: string, data: Buffer) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0);
  return Buffer.concat([head, data, crc]);
}

function paeth(a: number, b: number, c: number) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

// What filter type `filter` predicts for byte i, from the unfiltered row and the one above.
function predict(filter: number, row: Buffer, above: Buffer | null, i: number, step: number) {
  const a = i >= step ? row[i - step] : 0;
  const b = above ? above[i] : 0;
  switch (filter) {
    case 1: return a;
    case 2: return b;
    case 3: return (a + b) >> 1;
    case 4: return paeth(a, b, above && i >= step ? above[i - step] : 0);
    default: return 0;
  }
}

type PngFormat = { bits: number; interlaced: boolean };
type Budget = { bytes: number; rows: number };

/**
 * The pixel data of one image or frame, decompressed and compressed again. Its size must be
 * exactly the one its dimensions give; the bits past the last pixel of each row are cleared.
 */
async function rebuildPixels(data: Buffer, width: number, height: number, format: PngFormat, budget: Budget) {
  if (width < 1 || height < 1) fail();
  const passes = (format.interlaced ? ADAM7 : [[0, 0, 1, 1]])
    .map(([x, y, dx, dy]) => [Math.ceil((width - x) / dx), Math.ceil((height - y) / dy)])
    .filter(([w, h]) => w > 0 && h > 0)
    .map(([w, h]) => ({ rows: h, bytes: Math.ceil((w * format.bits) / 8), unused: (8 - ((w * format.bits) % 8)) % 8 }));
  const size = passes.reduce((sum, pass) => sum + pass.rows * (pass.bytes + 1), 0);
  const rows = passes.reduce((sum, pass) => sum + pass.rows, 0);
  // Checked before anything is decompressed.
  if (size > budget.bytes || rows > budget.rows) fail();
  budget.bytes -= size;
  budget.rows -= rows;
  let raw: Buffer;
  try {
    // Fails when the data holds more than that; bytes after the stream's end are left behind.
    raw = await inflateAsync(data, { maxOutputLength: Math.max(size, 1) });
  } catch {
    return fail();
  }
  if (raw.length !== size) fail();
  const step = Math.max(1, format.bits >> 3);
  const widest = Math.max(...passes.map((pass) => pass.bytes));
  // Four rows, allocated once: the row above and this one, as the file had them (to unfilter) and
  // as rebuilt (to filter again).
  let above = Buffer.alloc(widest), plain = Buffer.alloc(widest);
  let aboveCleared = Buffer.alloc(widest), cleared = Buffer.alloc(widest);
  let at = 0;
  let slice = 0;
  for (const pass of passes) {
    let first = true;
    for (let r = 0; r < pass.rows; r++, at += pass.bytes + 1) {
      const filter = raw[at];
      if (filter > 4) fail();
      slice += pass.unused ? pass.bytes * 2 : 1;
      if (slice >= SLICE_BYTES || (r & (SLICE_ROWS - 1)) === SLICE_ROWS - 1) {
        slice = 0;
        await yieldToOthers();
      }
      if (!pass.unused) continue;
      // Rows that end mid-byte: unfilter, clear the unused bits, filter again the same way.
      const row = raw.subarray(at + 1, at + 1 + pass.bytes);
      const up = first ? null : above.subarray(0, pass.bytes);
      const upCleared = first ? null : aboveCleared.subarray(0, pass.bytes);
      const line = plain.subarray(0, pass.bytes);
      const lineCleared = cleared.subarray(0, pass.bytes);
      for (let i = 0; i < line.length; i++) line[i] = (row[i] + predict(filter, line, up, i, step)) & 0xff;
      line.copy(lineCleared);
      lineCleared[lineCleared.length - 1] &= (0xff << pass.unused) & 0xff;
      for (let i = 0; i < lineCleared.length; i++) row[i] = (lineCleared[i] - predict(filter, lineCleared, upCleared, i, step)) & 0xff;
      [above, plain] = [plain, above];
      [aboveCleared, cleared] = [cleared, aboveCleared];
      first = false;
    }
  }
  return deflateAsync(raw);
}

async function stripPng(bytes: Buffer) {
  const chunks: { type: string; data: Buffer }[] = [];
  for (let offset = 8; ;) {
    need(bytes, offset + 12);
    const length = bytes.readUInt32BE(offset);
    const end = offset + 12 + length;
    need(bytes, end);
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    if (offset === 8 && type !== 'IHDR') fail();
    chunks.push({ type, data: bytes.subarray(offset + 8, end - 4) });
    // Whatever follows IEND is not part of the image.
    if (type === 'IEND') break;
    offset = end;
  }
  const header = chunks[0].data;
  if (header.length !== 13 || chunks[chunks.length - 1].data.length) fail();
  const width = header.readUInt32BE(0), height = header.readUInt32BE(4);
  const color = PNG_COLOR[header[9]];
  if (!color?.depths.includes(header[8]) || header[10] !== 0 || header[11] !== 0 || header[12] > 1) fail();
  const format = { bits: header[8] * color.channels, interlaced: header[12] === 1 };
  const type3 = header[9] === 3;
  // The image's data and each animation frame's are gathered, then rebuilt as one chunk each.
  type Pixels = { type: 'IDAT' | 'fdAT'; parts: Buffer[]; width: number; height: number };
  const kept: (Pixels | { type: string; data: Buffer })[] = [];
  let image: Pixels | null = null;
  let frame: Pixels | null = null;
  let palette = 0;
  let frames = 0;
  for (const { type, data } of chunks) {
    if (!PNG_KEEP.has(type) || !(PNG_SIZE[type]?.(data.length) ?? true)) continue;
    if (type === 'IDAT') {
      if (!image) kept.push(image = { type, parts: [], width, height });
      image.parts.push(data);
      continue;
    }
    if (type === 'fdAT') {
      if (!frame || data.length < 4) fail();
      frame!.parts.push(data.subarray(4));
      continue;
    }
    if (type === 'fcTL') {
      // A frame lies inside the image, and an animation has a bounded number of them.
      const [w, h, x, y] = [4, 8, 12, 16].map((at) => data.readUInt32BE(at));
      if (++frames > PNG_MAX_FRAMES || x + w > width || y + h > height) fail();
      kept.push({ type, data });
      // A frame control before the image data describes the image itself.
      frame = image ? { type: 'fdAT', parts: [], width: w, height: h } : null;
      if (frame) kept.push(frame);
      continue;
    }
    if (type === 'PLTE') {
      // Only an indexed image needs its palette to be drawn; for the others it is a suggestion.
      // It keeps the entries its bit depth can address, and no more.
      if (!type3 || palette) continue;
      palette = Math.min(data.length / 3, 1 << header[8]);
      kept.push({ type, data: data.subarray(0, palette * 3) });
      continue;
    }
    // Color chunks only at the size their color type gives; tRNS and bKGD never past the palette.
    if (type === 'tRNS' && !(type3 ? data.length >= 1 && data.length <= palette : data.length === color.trns)) continue;
    if (type === 'bKGD' && (data.length !== color.bkgd || (type3 && data[0] >= palette))) continue;
    if (type === 'sBIT' && data.length !== color.sbit) continue;
    kept.push({ type, data });
  }
  if (!image || (type3 && !palette)) fail();
  const budget = { bytes: PNG_MAX_RAW, rows: PNG_MAX_ROWS };
  const parts: Buffer[] = [bytes.subarray(0, 8)];
  let sequence = 0;
  for (const chunk of kept) {
    if ('parts' in chunk) {
      if (!chunk.parts.length) continue;
      const pixels = await rebuildPixels(Buffer.concat(chunk.parts), chunk.width, chunk.height, format, budget);
      if (chunk.type === 'IDAT') parts.push(pngChunk('IDAT', pixels));
      else {
        const number = Buffer.alloc(4);
        number.writeUInt32BE(sequence++);
        parts.push(pngChunk('fdAT', Buffer.concat([number, pixels])));
      }
    } else if (chunk.type === 'fcTL') {
      // Frame controls and frame data share one sequence; the rebuilt chunks are renumbered.
      const control = Buffer.from(chunk.data);
      control.writeUInt32BE(sequence++, 0);
      parts.push(pngChunk('fcTL', control));
    } else parts.push(pngChunk(chunk.type, chunk.data));
  }
  return Buffer.concat(parts);
}

// JPEG: APPn segments and comments carry the metadata. JFIF and Adobe (needed to decode CMYK
// colors) stay, rebuilt to their fixed fields: JFIF without its thumbnail, which can show an
// earlier version of the picture, and Adobe without anything after its color transform. Of EXIF
// only the orientation survives, rewritten on its own, so a photo taken upright still shows
// upright. Of the other segments only those a decoder reads are kept.
function exifOrientation(data: Buffer) {
  // data starts after "Exif\0\0": a TIFF header, then IFD0.
  if (data.length < 8) return null;
  const order = data.toString('latin1', 0, 2);
  if (order !== 'II' && order !== 'MM') return null;
  const u16 = (at: number) => order === 'II' ? data.readUInt16LE(at) : data.readUInt16BE(at);
  const u32 = (at: number) => order === 'II' ? data.readUInt32LE(at) : data.readUInt32BE(at);
  if (u16(2) !== 42) return null;
  const ifd = u32(4);
  if (ifd + 2 > data.length) return null;
  const count = u16(ifd);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > data.length) return null;
    if (u16(entry) === 0x0112 && u16(entry + 2) === 3 && u32(entry + 4) === 1) {
      const value = u16(entry + 8);
      return value >= 2 && value <= 8 ? value : null;
    }
  }
  return null;
}

function orientationSegment(value: number) {
  const segment = Buffer.alloc(36);
  segment.writeUInt16BE(0xffe1, 0);
  segment.writeUInt16BE(34, 2);
  segment.write('Exif\0\0MM', 4, 'latin1');
  segment.writeUInt16BE(42, 12);
  segment.writeUInt32BE(8, 14);
  segment.writeUInt16BE(1, 18);
  segment.writeUInt16BE(0x0112, 20);
  segment.writeUInt16BE(3, 22);
  segment.writeUInt32BE(1, 24);
  segment.writeUInt16BE(value, 28);
  // Bytes 30-31 pad the value; 32-35 say there is no next IFD.
  return segment;
}

// Frame headers (SOF0-15 except the reserved C8), Huffman and arithmetic tables, quantization
// tables, restart interval, scan header, line count, hierarchical progression and expansion.
const JPEG_KEEP = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcc, 0xcd, 0xce, 0xcf, 0xda, 0xdb, 0xdc, 0xdd, 0xde, 0xdf]);

function jpegSegment(marker: number, data: Buffer) {
  const segment = Buffer.alloc(4 + data.length);
  segment.writeUInt16BE(0xff00 | marker, 0);
  segment.writeUInt16BE(2 + data.length, 2);
  data.copy(segment, 4);
  return segment;
}

function stripJpeg(bytes: Buffer) {
  const parts: Buffer[] = [bytes.subarray(0, 2)];
  let orientation: number | null = null;
  let jfifAt = -1;
  let offset = 2;
  while (true) {
    need(bytes, offset + 2);
    if (bytes[offset] !== 0xff) fail();
    while (bytes[offset + 1] === 0xff) offset++;
    need(bytes, offset + 2);
    const marker = bytes[offset + 1];
    if (marker === 0xd9) {
      // Data after the end of the image (a second picture, a trailer) is dropped.
      parts.push(bytes.subarray(offset, offset + 2));
      break;
    }
    if (marker === 0x00 || marker === 0xd8) fail();
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      parts.push(bytes.subarray(offset, offset + 2));
      offset += 2;
      continue;
    }
    need(bytes, offset + 4);
    const end = offset + 2 + bytes.readUInt16BE(offset + 2);
    if (end < offset + 4) fail();
    need(bytes, end);
    const data = bytes.subarray(offset + 4, end);
    const tag = (text: string) => data.toString('latin1', 0, text.length) === text;
    if ((marker >= 0xe0 && marker <= 0xef) || marker === 0xfe) {
      if (marker === 0xe0 && tag('JFIF\0') && jfifAt < 0 && data.length >= 14) {
        // Identifier, version, units and densities; the thumbnail size becomes 0 x 0.
        const jfif = Buffer.alloc(14);
        data.copy(jfif, 0, 0, 12);
        jfifAt = parts.length;
        parts.push(jpegSegment(0xe0, jfif));
      } else if (marker === 0xee && tag('Adobe') && data.length >= 12) parts.push(jpegSegment(0xee, Buffer.from(data.subarray(0, 12))));
      else if (marker === 0xe1 && tag('Exif\0\0') && orientation === null) orientation = exifOrientation(data.subarray(6));
      offset = end;
      continue;
    }
    if (!JPEG_KEEP.has(marker)) {
      offset = end;
      continue;
    }
    parts.push(bytes.subarray(offset, end));
    offset = end;
    if (marker === 0xda) {
      // Entropy-coded data runs to the next marker that is neither a stuffed 0xFF nor a restart.
      const start = offset;
      while (true) {
        need(bytes, offset + 2);
        if (bytes[offset] === 0xff && bytes[offset + 1] !== 0x00 && !(bytes[offset + 1] >= 0xd0 && bytes[offset + 1] <= 0xd7)) break;
        offset++;
      }
      parts.push(bytes.subarray(start, offset));
    }
  }
  if (orientation !== null) parts.splice(jfifAt >= 0 ? jfifAt + 1 : 1, 0, orientationSegment(orientation));
  return Buffer.concat(parts);
}

// WebP: the RIFF chunks of the image, its alpha and its animation. EXIF, XMP and ICCP go, and
// the extended header no longer announces them.
const WEBP_KEEP = new Set(['VP8 ', 'VP8L', 'VP8X', 'ANIM', 'ANMF', 'ALPH']);
// Inside an animation frame: its alpha and its image. Unknown chunks a frame may hold go too.
const WEBP_FRAME_KEEP = new Set(['VP8 ', 'VP8L', 'ALPH']);

function webpChunk(type: string, data: Buffer) {
  const chunk = Buffer.alloc(8 + data.length + (data.length % 2));
  chunk.write(type, 0, 'latin1');
  chunk.writeUInt32LE(data.length, 4);
  data.copy(chunk, 8);
  return chunk;
}

/** The chunks of [start, end) whose type is kept, each rebuilt from its own bytes. */
function webpChunks(bytes: Buffer, start: number, end: number, keep: Set<string>, frame: boolean) {
  const parts: Buffer[] = [];
  for (let offset = start; offset < end;) {
    need(bytes, offset + 8);
    const type = bytes.toString('latin1', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const next = offset + 8 + size + (size % 2);
    if (offset + 8 + size > end) fail();
    let data = bytes.subarray(offset + 8, offset + 8 + size);
    if (keep.has(type)) {
      if (type === 'VP8X') {
        if (size < 10) fail();
        data = Buffer.from(data.subarray(0, 10));
        data[0] &= ~(0x20 | 0x08 | 0x04);
      } else if (type === 'ANIM') {
        if (size < 6) fail();
        data = data.subarray(0, 6);
      } else if (type === 'ANMF' && !frame) {
        if (size < 16) fail();
        data = Buffer.concat([data.subarray(0, 16), ...webpChunks(bytes, offset + 8 + 16, offset + 8 + size, WEBP_FRAME_KEEP, true)]);
      }
      parts.push(webpChunk(type, data));
    }
    offset = next;
  }
  return parts;
}

function stripWebp(bytes: Buffer) {
  need(bytes, 12);
  const end = 8 + bytes.readUInt32LE(4);
  need(bytes, end);
  const parts = webpChunks(bytes, 12, end, WEBP_KEEP, false);
  if (!parts.length) fail();
  const body = Buffer.concat(parts);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(body.length + 4, 4);
  header.write('WEBP', 8, 'latin1');
  return Buffer.concat([header, body]);
}

// GIF: frames, their timing and the loop count. Comments, plain text and any other
// application block (XMP among them) are dropped.
function subBlocksEnd(bytes: Buffer, offset: number) {
  while (true) {
    need(bytes, offset + 1);
    const size = bytes[offset];
    offset += 1 + size;
    if (size === 0) return offset;
  }
}

function stripGif(bytes: Buffer) {
  need(bytes, 13);
  const table = (packed: number) => packed & 0x80 ? 3 * 2 ** ((packed & 7) + 1) : 0;
  let offset = 13 + table(bytes[10]);
  need(bytes, offset);
  const parts: Buffer[] = [bytes.subarray(0, offset)];
  while (true) {
    need(bytes, offset + 1);
    const introducer = bytes[offset];
    if (introducer === 0x3b) {
      parts.push(bytes.subarray(offset, offset + 1));
      return Buffer.concat(parts);
    }
    if (introducer === 0x2c) {
      need(bytes, offset + 10);
      const data = offset + 10 + table(bytes[offset + 9]);
      const end = subBlocksEnd(bytes, data + 1);
      parts.push(bytes.subarray(offset, end));
      offset = end;
    } else if (introducer === 0x21) {
      need(bytes, offset + 2);
      const label = bytes[offset + 1];
      const end = subBlocksEnd(bytes, offset + 2);
      const application = label === 0xff && bytes[offset + 2] === 11 ? bytes.toString('latin1', offset + 3, offset + 14) : '';
      // Rebuilt to their fixed fields, so extra sub-blocks after them cannot ride along.
      if (label === 0xf9 && bytes[offset + 2] === 4) {
        need(bytes, offset + 7);
        parts.push(Buffer.concat([bytes.subarray(offset, offset + 7), Buffer.from([0])]));
      } else if ((application === 'NETSCAPE2.0' || application === 'ANIMEXTS1.0') && bytes[offset + 14] === 3 && bytes[offset + 15] === 1) {
        need(bytes, offset + 18);
        parts.push(Buffer.concat([bytes.subarray(offset, offset + 18), Buffer.from([0])]));
      }
      offset = end;
    } else fail();
  }
}

/** The image without its metadata, or null when it cannot be parsed and must not be stored. */
export async function stripImageMetadata(bytes: Buffer, kind: ImageKind): Promise<Buffer | null> {
  try {
    return await ({ png: stripPng, jpg: stripJpeg, gif: stripGif, webp: stripWebp })[kind](bytes);
  } catch (error) {
    if (error instanceof Malformed || error instanceof RangeError) return null;
    throw error;
  }
}
