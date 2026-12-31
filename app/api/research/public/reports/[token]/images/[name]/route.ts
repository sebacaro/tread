import { fromGuest } from '@/lib/guest-request';
import { researchImageRatelimit } from '@/lib/ratelimit';
import { limitPublic, researchResponse } from '@/lib/research/http';
import { imageResponse } from '@/lib/research/image-response';
import { publicReportImage } from '@/lib/research/reports';

export async function GET(request: Request, { params }: { params: Promise<{ token: string; name: string }> }) {
  try {
    await limitPublic(request, researchImageRatelimit);
    const { token, name } = await params;
    // Nothing is cached beyond the visit, so revoking the link takes effect.
    return imageResponse(await fromGuest(request.headers.get('cookie')) ? null : await publicReportImage(token, name), 0);
  } catch (error) {
    return researchResponse(error);
  }
}
