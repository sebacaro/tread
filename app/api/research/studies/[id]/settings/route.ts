import { z } from 'zod';
import { readJson, requireRole, researchResponse } from '@/lib/research/http';
import { ResearchError, saveSettings } from '@/lib/research/service';
import { settingsSchema } from '@/lib/research/settings';

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireRole('editor');
    const id = z.uuid().safeParse((await params).id);
    if (!id.success) throw new ResearchError('study_not_found', 404);
    const input = settingsSchema.safeParse(await readJson(request));
    if (!input.success) {
      const unsafe = input.error.issues.some((issue) => issue.path[0] === 'redirectUrl');
      throw new ResearchError(unsafe ? 'unsafe_redirect' : 'invalid_input', 400);
    }
    await saveSettings(id.data, input.data);
    return Response.json({ ok: true });
  } catch (error) {
    return researchResponse(error);
  }
}
