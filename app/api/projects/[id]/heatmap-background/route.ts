import { NextResponse } from 'next/server';
import { canEdit } from '@/lib/roles';
import { apiAccess, projectOutOfScope } from '@/lib/access';
import { isSessionId } from '@/lib/sessions';
import { getHeatmapReplayCandidates } from '@/lib/heatmap-replay';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const access = await apiAccess('viewer');
  if (access instanceof Response) return access;
  const { id } = await params;
  const hidden = projectOutOfScope(access, id);
  if (hidden) return hidden;
  const includeTests = canEdit(access.role) && new URL(request.url).searchParams.get('pruebas') === '1';
  const query = new URL(request.url).searchParams;
  const screen = query.get('screen');
  const version = query.get('version') ?? '0';
  if (!isSessionId(id) || !screen || screen.length > 500 || !/^\d+$/.test(version) || !Number.isSafeInteger(Number(version))) {
    return NextResponse.json({ error: 'invalid parameters' }, { status: 400 });
  }
  return NextResponse.json({ candidates: await getHeatmapReplayCandidates(id, screen, Number(version), includeTests, { seeded: !!access.guest }) },
    { headers: { 'Cache-Control': 'private, no-store' } });
}
