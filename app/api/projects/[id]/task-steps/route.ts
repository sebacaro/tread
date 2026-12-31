import { readJsonBody } from '@/lib/read-json';
import { NextResponse } from 'next/server';
import { apiAccess } from '@/lib/access';
import { setTaskSteps } from '@/lib/task-steps';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const access = await apiAccess('editor');
  if (access instanceof Response) return access;

  const { id } = await params;
  const body = await readJsonBody(request);
  if (body instanceof Response) return body;
  const steps = body?.steps;
  if (!Array.isArray(steps) || steps.some((s) => typeof s?.hotspotId !== 'string' || !s.hotspotId.trim())) {
    return NextResponse.json({ error: 'steps must be a non-empty array of { hotspotId, label? }' }, { status: 400 });
  }

  const saved = await setTaskSteps(
    id,
    steps.map((s) => ({ hotspotId: s.hotspotId.trim(), label: typeof s.label === 'string' ? s.label : undefined })),
  );
  return NextResponse.json({ steps: saved });
}
