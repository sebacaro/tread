// Every request body is read through here, so a size limit holds before the body is in memory:
// a declared Content-Length over the limit is refused unread, and the stream is cut as soon as it
// passes the limit, whether or not a length was declared. Multipart forms are parsed only from
// those bytes.

export class BodyTooLarge extends Error {
  constructor() { super('payload_too_large'); }
}

/** At most limit bytes of the body, or BodyTooLarge. An absent body is empty. */
export async function readBoundedBytes(request: Request, limit: number): Promise<Buffer> {
  const declared = request.headers.get('content-length');
  if (declared !== null && /^\d+$/.test(declared.trim()) && Number(declared) > limit) {
    await request.body?.cancel().catch(() => {});
    throw new BodyTooLarge();
  }
  const reader = request.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => {});
        throw new BodyTooLarge();
      }
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(parts);
}

/** A multipart or urlencoded form of at most limit bytes; null when it cannot be parsed. */
export async function readBoundedForm(request: Request, limit: number): Promise<FormData | null> {
  const bytes = await readBoundedBytes(request, limit);
  const type = request.headers.get('content-type');
  if (!type) return null;
  return new Response(new Uint8Array(bytes), { headers: { 'content-type': type } }).formData().catch(() => null);
}

/** Room for the multipart boundaries and the other small fields next to an uploaded file. */
export const FORM_OVERHEAD_BYTES = 64 * 1024;
