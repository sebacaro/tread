import { z } from 'zod';
import { MAX_CARDS, MAX_GROUP_NAME, MAX_GROUPS, MAX_OPTIONS, MAX_PATH, MAX_SHORT_TEXT } from '@/lib/research/blocks';
import { limitPublic, readJson, researchResponse } from '@/lib/research/http';
import { ResearchError, saveAnswer } from '@/lib/research/service';
import { clicksSchema } from '@/lib/research/tasks';
import { refuseGuest } from '@/lib/guest-request';

const credentials = async (request: Request, params: Promise<{ id: string }>) => {
  const id = z.uuid().safeParse((await params).id);
  const token = request.headers.get('x-session-token');
  if (!id.success || !token || token.length > 200) throw new ResearchError('invalid_session_token', 401);
  return [id.data, token] as const;
};

const answerSchema = z.object({
  blockId: z.uuid(),
  status: z.enum(['completed', 'skipped']),
  value: z.object({
    text: z.string().max(20000).optional(),
    value: z.number().int().optional(),
    confirmed: z.boolean().optional(),
    choices: z.array(z.uuid()).max(MAX_OPTIONS).optional(),
    other: z.string().max(MAX_SHORT_TEXT).optional(),
    answer: z.boolean().optional(),
    accepted: z.boolean().optional(),
    order: z.array(z.uuid()).max(MAX_OPTIONS).optional(),
    rows: z.record(z.uuid(), z.uuid()).optional(),
    x: z.number().min(0).max(1).optional(),
    y: z.number().min(0).max(1).optional(),
    ms: z.number().int().min(0).max(86_400_000).optional(),
    seen: z.boolean().optional(),
    node: z.uuid().optional(),
    path: z.array(z.uuid()).max(MAX_PATH).optional(),
    groups: z.array(z.object({
      id: z.uuid().optional(),
      name: z.string().max(MAX_GROUP_NAME).optional(),
      cards: z.array(z.uuid()).max(MAX_CARDS),
    }).strict()).max(MAX_GROUPS).optional(),
    clicks: clicksSchema.optional(),
    gaveUp: z.boolean().optional(),
  }).strict().optional(),
  durationMs: z.number().int().min(0).max(2147483647).optional(),
}).strict();

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  // The demo guest only reads, here too.
  const refused = await refuseGuest(request);
  if (refused) return refused;
  try {
    await limitPublic(request);
    const auth = await credentials(request, params);
    const input = answerSchema.safeParse(await readJson(request));
    if (!input.success) throw new ResearchError('invalid_input', 400);
    return Response.json({ ok: true, ...await saveAnswer(...auth, input.data) });
  } catch (error) {
    return researchResponse(error);
  }
}
