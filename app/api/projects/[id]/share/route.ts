import { NextResponse } from 'next/server';
import { apiAccess } from '@/lib/access';
import { getProjectById } from '@/lib/projects';
import { buildSnippet } from '@/lib/snippet';

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const access = await apiAccess('editor');
  if (access instanceof Response) return access;

  const { id } = await params;
  const project = await getProjectById(id);
  if (!project) return NextResponse.json({ error: 'not found' }, { status: 404 });

  return NextResponse.json(buildSnippet(project));
}
