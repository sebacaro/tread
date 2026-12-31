const dimensionsAllowed = (width: number, height: number) =>
  width > 0 && height > 0 && width <= 16_384 && height <= 16_384 && width * height <= 64_000_000;

function crc32(bytes: Buffer) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function validPng(bytes: Buffer) {
  let imageData = false;
  let palette = false;
  let color = -1;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > bytes.length) return false;
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    const data = bytes.subarray(offset + 8, end - 4);
    if (crc32(bytes.subarray(offset + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) return false;
    if (offset === 8) {
      if (type !== 'IHDR' || length !== 13 || !dimensionsAllowed(data.readUInt32BE(0), data.readUInt32BE(4))) return false;
      color = data[9];
      const depths: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
      if (!depths[color]?.includes(data[8]) || data[10] !== 0 || data[11] !== 0 || data[12] > 1) return false;
    } else if (type === 'IHDR') return false;
    if (type === 'PLTE') {
      if (palette || imageData || !length || length % 3 || length > 768) return false;
      palette = true;
    }
    if (type === 'IDAT') {
      if (color === 3 && !palette) return false;
      imageData ||= length > 0;
    }
    if (type === 'IEND') return length === 0 && imageData && end === bytes.length;
    offset = end;
  }
  return false;
}

function validJpeg(bytes: Buffer) {
  let frameComponents = 0;
  let imageData = false;
  let offset = 2;
  while (offset < bytes.length) {
    if (bytes[offset++] !== 0xff) return false;
    while (bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) return false;
    const marker = bytes[offset++];
    if (marker === 0xd9) return frameComponents > 0 && imageData && offset === bytes.length;
    if (marker === 0 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || offset + 2 > bytes.length) return false;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) return false;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (length < 8 || frameComponents || !dimensionsAllowed(bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3))) return false;
      frameComponents = bytes[offset + 7];
      if (!frameComponents || frameComponents > 4 || length !== 8 + 3 * frameComponents || ![8, 12].includes(bytes[offset + 2])) return false;
    }
    if (marker === 0xda) {
      if (!frameComponents || length < 6 || !bytes[offset + 2] || bytes[offset + 2] > frameComponents || length !== 6 + 2 * bytes[offset + 2]) return false;
      offset += length;
      const scanStart = offset;
      while (offset < bytes.length) {
        if (bytes[offset] !== 0xff) { offset++; continue; }
        if (offset + 1 >= bytes.length) return false;
        const next = bytes[offset + 1];
        if (next === 0 || (next >= 0xd0 && next <= 0xd7)) { offset += 2; continue; }
        break;
      }
      imageData ||= offset > scanStart;
    } else offset += length;
  }
  return false;
}

function validWebp(bytes: Buffer) {
  if (bytes.length < 20 || bytes.readUInt32LE(4) !== bytes.length - 8) return false;
  let frame = false;
  let canvas: [number, number] | undefined;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const type = bytes.toString('latin1', offset, offset + 4);
    const length = bytes.readUInt32LE(offset + 4);
    const end = offset + 8 + length;
    if (end + (length % 2) > bytes.length) return false;
    const data = bytes.subarray(offset + 8, end);
    let width = 0, height = 0;
    if (type === 'VP8X') {
      if (offset !== 12 || length !== 10 || (data[0] & 0xc3) || data[1] || data[2] || data[3]) return false;
      canvas = [data.readUIntLE(4, 3) + 1, data.readUIntLE(7, 3) + 1];
      if (!dimensionsAllowed(...canvas)) return false;
    } else if (type === 'VP8 ') {
      if (length <= 10 || (data[0] & 1) || ((data[0] >> 1) & 7) > 3 || !(data[0] & 16) || data.toString('hex', 3, 6) !== '9d012a') return false;
      const partition = data.readUIntLE(0, 3) >>> 5;
      if (partition < 7 || partition > length - 3) return false;
      width = data.readUInt16LE(6) & 0x3fff;
      height = data.readUInt16LE(8) & 0x3fff;
    } else if (type === 'VP8L') {
      if (length <= 5 || data[0] !== 0x2f || (data[4] & 0xe0)) return false;
      const header = data.readUInt32LE(1);
      width = (header & 0x3fff) + 1;
      height = ((header >>> 14) & 0x3fff) + 1;
    } else if (type === 'ANIM' || type === 'ANMF') return false;
    if (type === 'VP8 ' || type === 'VP8L') {
      if (frame || !dimensionsAllowed(width, height) || (canvas && (canvas[0] !== width || canvas[1] !== height))) return false;
      frame = true;
    }
    offset = end + (length % 2);
  }
  return frame && offset === bytes.length;
}

// shortcut: validates structure, not compressed pixels; use a sandboxed decoder if full decoding is required.
export function imageMimeType(bytes: Buffer): string | null {
  if (bytes.toString('hex', 0, 8) === '89504e470d0a1a0a' && validPng(bytes)) return 'image/png';
  if (bytes.toString('hex', 0, 2) === 'ffd8' && validJpeg(bytes)) return 'image/jpeg';
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP' && validWebp(bytes)) return 'image/webp';
  return null;
}
