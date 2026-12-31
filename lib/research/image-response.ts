import type { ResearchImage } from '@/lib/research/images';
import { ResearchError } from '@/lib/research/errors';

/** Same hardening as the admin screenshot route: the bytes can only ever be an image. */
export function imageResponse(image: ResearchImage | null, maxAge: number) {
  if (!image) throw new ResearchError('image_not_found', 404);
  return new Response(image.bytes, { headers: {
    'Content-Type': image.contentType,
    // Private: no shared cache may keep serving it after the study stops.
    'Cache-Control': `private, max-age=${maxAge}`,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
  } });
}
