// Server-only storage adapter. When OBJECT_STORAGE_URL and OBJECT_STORAGE_TOKEN are
// both set, new recordings and screenshots go to that optional object store, which speaks
// the small HTTP protocol in docs/object-storage.md. Otherwise recordings stay in Postgres
// (lib/replay.ts) and screenshots go to a private Vercel Blob store. Either way a screenshot
// is served only through /api/screenshots/, to a signed-in reader.
// Errors and logs never carry the token.
import { randomUUID } from 'node:crypto';
import { del, get, put } from '@vercel/blob';
import { stripImageMetadata, type ImageKind } from '@/lib/image-metadata';
import { holdUpload } from '@/lib/storage-deletions';

export const MAX_SCREENSHOT_BYTES = 4500000;
// Stored references say where an object lives, so both stores can coexist.
const OBJECT_REPLAY_PREFIX = 'object:';
const SCREENSHOT_ROUTE = '/api/screenshots/';
// Screenshot names that live in Blob instead of the object store.
const BLOB_SCREENSHOT = 'blob-';
const SCREENSHOT_NAME = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const SCREENSHOT_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
};
// The replay tracker gives up on a request after 15s, so replay calls answer sooner.
const REPLAY_TIMING = { attemptMs: 5000, totalMs: 10000 };
const SCREENSHOT_TIMING = { attemptMs: 20000, totalMs: 45000 };
const BACKOFF_MS = [300, 900];

type Timing = typeof REPLAY_TIMING;

export class StorageError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

const unavailable = () => new StorageError('storage_unavailable', 503);

export function objectStorageEnabled() {
  return Boolean(process.env.OBJECT_STORAGE_URL?.trim() && process.env.OBJECT_STORAGE_TOKEN?.trim());
}

export function screenshotStorageReady() {
  return objectStorageEnabled() || Boolean(process.env.BLOB_READ_WRITE_TOKEN);
}

export function storageErrorResponse(error: unknown) {
  if (!(error instanceof StorageError)) return null;
  const message = ({
    screenshot_too_large: 'The screenshot must be 4.5 MB or smaller.',
    unsupported_screenshot_type: 'The screenshot must be a PNG, JPEG, GIF or WebP image.',
    storage_full: 'Private storage is full. Free space in the object store and try again.',
    replay_deletion_pending: 'The recording is still being deleted. Try again in a moment.',
  } as Record<string, string>)[error.message] ?? 'Private storage is unavailable. Try again in a moment.';
  return Response.json({ error: message, code: error.message }, { status: error.status });
}

function endpoint() {
  // An object reference without configuration must fail, never look deleted.
  const url = process.env.OBJECT_STORAGE_URL?.trim();
  const token = process.env.OBJECT_STORAGE_TOKEN?.trim();
  let base: URL | null = null;
  try { base = new URL(url ?? ''); } catch { /* reported below */ }
  const loopback = base && ['127.0.0.1', 'localhost'].includes(base.hostname);
  // fetch quotes invalid header values in its errors, so check the token first.
  if (!base || !(base.protocol === 'https:' || (base.protocol === 'http:' && loopback)) ||
      base.username || base.password || base.search || base.hash || !/^[A-Za-z0-9_-]{32,256}$/.test(token ?? '')) {
    console.error('Object storage is not configured correctly');
    throw unavailable();
  }
  return { base: base.href.replace(/\/+$/, ''), token };
}

// signal: a caller's own deadline (the retention route's), on top of the timing.
const within = (ms: number, signal?: AbortSignal) => signal ? AbortSignal.any([AbortSignal.timeout(ms), signal]) : AbortSignal.timeout(ms);

async function send(method: 'GET' | 'PUT' | 'DELETE', key: string, timing: Timing, body?: Buffer, signal?: AbortSignal) {
  const { base, token } = endpoint();
  const deadline = Date.now() + timing.totalMs;
  let status = 0;
  for (let attempt = 0; ; attempt++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0 || signal?.aborted) break;
    try {
      const response = await fetch(`${base}/objects/${key}`, {
        method, body: body && new Uint8Array(body), cache: 'no-store', redirect: 'error',
        headers: { Authorization: `Bearer ${token}` },
        signal: within(Math.min(timing.attemptMs, remaining), signal),
      });
      // Read the whole body inside the timeout; objects are at most 5 MB.
      const bytes = Buffer.from(await response.arrayBuffer());
      status = response.status;
      // Any 5xx but 507 (store full) is transient and retried.
      if (status < 500 || status === 507) return { status, bytes };
    } catch {
      status = 0;
    }
    if (attempt >= BACKOFF_MS.length || signal?.aborted) break;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, BACKOFF_MS[attempt]);
      signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
    });
  }
  console.error(`Object storage ${method} failed (status ${status || 'none'})`);
  throw unavailable();
}

function refused(method: string, status: number): never {
  console.error(`Object storage ${method} refused (status ${status})`);
  if (status === 507) throw new StorageError('storage_full', 507);
  throw unavailable();
}

async function objectGet(key: string, timing: Timing) {
  const { status, bytes } = await send('GET', key, timing);
  if (status === 404) return null;
  if (status !== 200) refused('GET', status);
  return bytes;
}

async function objectDelete(key: string, timing: Timing, signal?: AbortSignal) {
  const { status } = await send('DELETE', key, timing, undefined, signal);
  if (status !== 204) refused('DELETE', status);
}

/** Returns true when the key already held exactly these bytes. */
async function objectPut(key: string, bytes: Buffer, timing: Timing) {
  const { status } = await send('PUT', key, timing, bytes);
  if (status === 201) return false;
  if (status !== 409) refused('PUT', status);
  // A lost PUT response or an earlier attempt: accept only identical content.
  const existing = await objectGet(key, timing);
  if (existing?.equals(bytes)) return true;
  throw new StorageError('storage_conflict', 409);
}

/** The reference a recording object at pathname is stored under. */
export const replayObjectRef = (pathname: string) => OBJECT_REPLAY_PREFIX + pathname;

/**
 * Object store only: without it, lib/replay.ts keeps the payload in Postgres. The caller holds
 * the reference first (lib/storage-deletions.ts holdReplayUpload), like screenshots.
 */
export async function putReplayObject(pathname: string, bytes: Buffer): Promise<{ ref: string; adopted: boolean }> {
  const adopted = await objectPut(pathname, bytes, REPLAY_TIMING);
  return { ref: replayObjectRef(pathname), adopted };
}

// A reference without the object prefix is a recording made while Blob was the store. Without
// the recordings' own token, @vercel/blob would fall back to another store's credentials, where
// a delete of a missing pathname can succeed: such a call must fail, never look deleted.
function replayBlobToken() {
  const token = process.env.REPLAY_BLOB_READ_WRITE_TOKEN?.trim();
  if (!token) {
    console.error('REPLAY_BLOB_READ_WRITE_TOKEN is not set; recordings kept in Blob cannot be reached');
    throw unavailable();
  }
  return token;
}

export async function getReplayObject(ref: string) {
  if (!ref.startsWith(OBJECT_REPLAY_PREFIX)) {
    return get(ref, { access: 'private', useCache: false, token: replayBlobToken() });
  }
  const bytes = await objectGet(ref.slice(OBJECT_REPLAY_PREFIX.length), REPLAY_TIMING);
  return bytes && { statusCode: 200 as const, stream: new Uint8Array(bytes) };
}

export async function deleteReplayObject(ref: string, signal?: AbortSignal) {
  if (ref.startsWith(OBJECT_REPLAY_PREFIX)) await objectDelete(ref.slice(OBJECT_REPLAY_PREFIX.length), REPLAY_TIMING, signal);
  else await del(ref, { token: replayBlobToken(), abortSignal: within(10000, signal) });
}

export function isObjectReplayRef(ref: string) {
  return ref.startsWith(OBJECT_REPLAY_PREFIX);
}

export function sniffImage(bytes: Buffer) {
  const at = (start: number, end: number) => bytes.toString('latin1', start, end);
  if (at(0, 8) === '\x89PNG\r\n\x1a\n') return 'png';
  if (at(0, 3) === '\xff\xd8\xff') return 'jpg';
  if (at(0, 6) === 'GIF87a' || at(0, 6) === 'GIF89a') return 'gif';
  if (at(0, 4) === 'RIFF' && at(8, 12) === 'WEBP') return 'webp';
  if (at(4, 8) === 'ftyp' && ['avif', 'avis'].includes(at(8, 12))) return 'avif';
  return null;
}

const blobToken = () => process.env.BLOB_READ_WRITE_TOKEN;
const blobFailure = () => {
  console.error('Blob screenshot request failed');
  return unavailable();
};

/**
 * The content decides the type, and the bytes kept are the image without its metadata (see
 * lib/image-metadata.ts). AVIF stored before this rule is still read, but no longer taken:
 * its metadata cannot be removed without an image library. Null: not an image Tread stores.
 */
export async function cleanImage(bytes: Buffer): Promise<{ bytes: Buffer; extension: ImageKind } | null> {
  const extension = sniffImage(bytes);
  if (!extension || extension === 'avif') return null;
  const clean = await stripImageMetadata(bytes, extension);
  return clean && { bytes: clean, extension };
}

/**
 * Returns the private app route to store in the database. Both stores check the size and
 * let the content decide the type; the uploaded name and MIME type are ignored.
 */
export async function saveScreenshot(file: File): Promise<string> {
  if (file.size > MAX_SCREENSHOT_BYTES) throw new StorageError('screenshot_too_large', 413);
  const image = await cleanImage(Buffer.from(await file.arrayBuffer()));
  if (!image) throw new StorageError('unsupported_screenshot_type', 415);
  return storeScreenshot(image);
}

/**
 * Stores an image cleanImage already returned. The file is held (lib/storage-deletions.ts) before
 * it is written; saving its reference releases the hold (a database trigger), and a file whose
 * reference is never saved is deleted by the retention route once the hold runs out.
 */
export async function storeScreenshot({ bytes, extension }: { bytes: Buffer; extension: ImageKind }): Promise<string> {
  const unique = `${Date.now()}-${randomUUID()}.${extension}`;
  const objects = objectStorageEnabled();
  if (!await holdUpload(SCREENSHOT_ROUTE + (objects ? unique : BLOB_SCREENSHOT + unique))) throw new StorageError('storage_conflict', 409);
  if (!objects) {
    const name = BLOB_SCREENSHOT + unique;
    try {
      await put(`screenshots/${name}`, bytes, {
        access: 'private', contentType: SCREENSHOT_TYPES[extension], addRandomSuffix: false, token: blobToken(),
      });
    } catch {
      throw blobFailure();
    }
    return SCREENSHOT_ROUTE + name;
  }
  await objectPut(`screenshots/${unique}`, bytes, SCREENSHOT_TIMING);
  return SCREENSHOT_ROUTE + unique;
}

export async function readScreenshot(name: string) {
  if (!SCREENSHOT_NAME.test(name)) return null;
  const contentType = SCREENSHOT_TYPES[name.slice(name.lastIndexOf('.') + 1).toLowerCase()];
  if (!contentType) return null;
  if (name.startsWith(BLOB_SCREENSHOT)) {
    let found: Awaited<ReturnType<typeof get>>;
    try {
      found = await get(`screenshots/${name}`, { access: 'private', useCache: false, token: blobToken() });
    } catch {
      throw blobFailure();
    }
    if (!found || found.statusCode !== 200) return null;
    return { bytes: new Uint8Array(await new Response(found.stream).arrayBuffer()), contentType };
  }
  const bytes = await objectGet(`screenshots/${name}`, SCREENSHOT_TIMING);
  return bytes && { bytes: new Uint8Array(bytes), contentType };
}

/** Public Blob URLs saved before screenshots became private. */
function legacyBlobUrl(url: string) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname.endsWith('.blob.vercel-storage.com');
  } catch {
    return false;
  }
}

/** Deletes a stored screenshot, whichever store holds it. Unknown URLs are left alone. */
export async function deleteScreenshot(url: string | null, signal?: AbortSignal) {
  if (!url) return;
  if (legacyBlobUrl(url)) {
    try {
      await del(url, { token: blobToken(), abortSignal: within(10000, signal) });
    } catch {
      throw blobFailure();
    }
    return;
  }
  if (!url.startsWith(SCREENSHOT_ROUTE)) return;
  const name = url.slice(SCREENSHOT_ROUTE.length);
  if (!SCREENSHOT_NAME.test(name)) return;
  if (name.startsWith(BLOB_SCREENSHOT)) {
    try {
      await del(`screenshots/${name}`, { token: blobToken(), abortSignal: within(10000, signal) });
    } catch {
      throw blobFailure();
    }
    return;
  }
  await objectDelete(`screenshots/${name}`, SCREENSHOT_TIMING, signal);
}
