import { NextResponse } from 'next/server';
import { canEdit } from '@/lib/roles';
import { apiAccess, projectOutOfScope } from '@/lib/access';
import { getAttentionGrid } from '@/lib/mousemove';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const access = await apiAccess('viewer');
  if (access instanceof Response) return access;

  const { id } = await params;
  const hidden = projectOutOfScope(access, id);
  if (hidden) return hidden;
  const includeTests = canEdit(access.role) && new URL(request.url).searchParams.get('pruebas') === '1';
  const raw = new URL(request.url).searchParams.get('version');
  const cells = await getAttentionGrid(id, raw && /^[0-9]+$/.test(raw) ? Number(raw) : undefined, includeTests, { seeded: !!access.guest });
  return NextResponse.json({ cells });
}
