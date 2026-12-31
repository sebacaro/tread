import { z } from 'zod';
import { BodyTooLarge, FORM_OVERHEAD_BYTES, readBoundedForm } from '@/lib/bounded-body';
import { requireRole, researchResponse } from '@/lib/research/http';
import { MAX_IMAGE_BYTES, saveImage } from '@/lib/research/images';
import { getStudy, ResearchError } from '@/lib/research/service';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireRole('editor');
    const id = z.uuid().safeParse((await params).id);
    if (!id.success || !await getStudy(id.data)) throw new ResearchError('study_not_found', 404);
    // At most the image limit plus the form's own bytes is ever read, with or without Content-Length.
    const form = await readBoundedForm(request, MAX_IMAGE_BYTES + FORM_OVERHEAD_BYTES).catch((error) => {
      if (error instanceof BodyTooLarge) throw new ResearchError('image_too_large', 413);
      return null;
    });
    const file = form?.get('image');
    if (!(file instanceof File) || !file.size) throw new ResearchError('invalid_input', 400);
    return Response.json({ image: await saveImage(id.data, file) });
  } catch (error) {
    return researchResponse(error);
  }
}
