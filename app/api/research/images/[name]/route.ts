import { requireRole, researchResponse } from '@/lib/research/http';
import { imageResponse } from '@/lib/research/image-response';
import { readImage } from '@/lib/research/images';

// Admin views (builder and results) of any uploaded image, published or not.
export async function GET(_request: Request, { params }: { params: Promise<{ name: string }> }) {
  try {
    const access = await requireRole('viewer');
    // The seed contains no uploaded images.
    return imageResponse(access.guest ? null : await readImage((await params).name, null), 3600);
  } catch (error) {
    return researchResponse(error);
  }
}
