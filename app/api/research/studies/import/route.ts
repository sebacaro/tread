import { BodyTooLarge, FORM_OVERHEAD_BYTES, readBoundedForm } from '@/lib/bounded-body';
import { MAX_STUDY_BODY_BYTES, requireRole, researchResponse } from '@/lib/research/http';
import { importSurvey } from '@/lib/research/import-survey';
import { importStudy, ResearchError } from '@/lib/research/service';

export async function POST(request: Request) {
  try {
    const admin = await requireRole('editor');
    const form = await readBoundedForm(request, MAX_STUDY_BODY_BYTES + FORM_OVERHEAD_BYTES).catch((error) => {
      if (error instanceof BodyTooLarge) throw new ResearchError('payload_too_large', 413);
      return null;
    });
    const file = form?.get('file');
    if (!(file instanceof File) || !file.size) throw new ResearchError('invalid_input', 400);
    if (file.size > MAX_STUDY_BODY_BYTES) throw new ResearchError('payload_too_large', 413);
    const title = typeof form?.get('title') === 'string' ? String(form.get('title')) : '';
    const parsed = importSurvey({ title, text: await file.text(), filename: file.name });
    if (!parsed.ok) {
      throw new ResearchError('invalid_import', 422, parsed.errors.map((error) => ({ blockId: null, message: error.message })));
    }
    const study = await importStudy({ title: parsed.title, blocks: parsed.blocks, createdBy: admin.id });
    return Response.json({ id: study.id, status: 'draft' }, { status: 201 });
  } catch (error) {
    return researchResponse(error);
  }
}
