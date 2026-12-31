import { BodyTooLarge, readBoundedBytes } from '@/lib/bounded-body';
import { ResearchError } from '@/lib/research/errors';

export const MAX_BODY_BYTES = 100_000;

/** Reads a size-capped JSON body; anything unreadable is null and fails schema validation. */
export async function readJson(request: Request, limit = MAX_BODY_BYTES): Promise<unknown> {
  let bytes: Buffer;
  try {
    bytes = await readBoundedBytes(request, limit);
  } catch (error) {
    if (error instanceof BodyTooLarge) throw new ResearchError('payload_too_large', 413);
    return null;
  }
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    return null;
  }
}

/**
 * For routes that answer with their own JSON: the parsed body, null if unreadable, or a 413
 * Response. Typed like Request.json(), which it replaces; each route validates what it reads.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function readJsonBody(request: Request, limit = MAX_BODY_BYTES): Promise<any> {
  try {
    return await readJson(request, limit);
  } catch (error) {
    if (error instanceof ResearchError && error.status === 413) return Response.json({ error: 'payload_too_large' }, { status: 413 });
    throw error;
  }
}
