import { NextResponse } from 'next/server';
import { apiAccess, projectOutOfScope } from '@/lib/access';
import { computeFlow } from '@/lib/task-steps';

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const access = await apiAccess('viewer');
  if (access instanceof Response) return access;

  const { id } = await params;
  const hidden = projectOutOfScope(access, id);
  if (hidden) return hidden;
  // The guest only reads: the lazy classification is computed but not stored.
  const flow = await computeFlow(id, { persist: !access.guest, seeded: !!access.guest });
  return NextResponse.json(flow);
}
