import { NextResponse } from 'next/server';
import { canEdit } from '@/lib/roles';
import { apiAccess, projectOutOfScope } from '@/lib/access';
import { getProjectMetrics } from '@/lib/metrics';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const access = await apiAccess('viewer');
  if (access instanceof Response) return access;

  const { id } = await params;
  const hidden = projectOutOfScope(access, id);
  if (hidden) return hidden;
  const raw = new URL(request.url).searchParams.get('protocolVersion');
  if(raw !== null && (!/^[0-9]+$/.test(raw) || !Number.isSafeInteger(Number(raw)))) return NextResponse.json({error:'invalid_protocol_version'},{status:400});
  const includeTests = canEdit(access.role) && new URL(request.url).searchParams.get('pruebas') === '1';
  // The guest only reads: stale sessions are not closed on its behalf.
  const metrics = await getProjectMetrics(id, raw === null ? undefined : Number(raw), includeTests, { reconcile: !access.guest, seeded: !!access.guest });
  return NextResponse.json(metrics);
}
