import { fromGuest } from '@/lib/guest-request';
import { researchImageRatelimit } from '@/lib/ratelimit';
import { limitPublic, researchResponse } from '@/lib/research/http';
import { imageResponse } from '@/lib/research/image-response';
import { readPublicImage } from '@/lib/research/images';
import { ResearchError } from '@/lib/research/errors';

// No login: serves an image only while the live publication of this study shows it.
export async function GET(request: Request, { params }: { params: Promise<{ slug: string; name: string }> }) {
  try {
    await limitPublic(request, researchImageRatelimit);
    const { slug, name } = await params;
    if (await fromGuest(request.headers.get('cookie')) || !/^[a-f0-9]{24}$/.test(slug)) throw new ResearchError('image_not_found', 404);
    return imageResponse(await readPublicImage(slug, name), 300);
  } catch (error) {
    return researchResponse(error);
  }
}
