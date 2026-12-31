import { NextResponse } from 'next/server';
import { apiAccess } from '@/lib/access';
import { clearProjectSessions, getProjectById } from '@/lib/projects';
import { storageErrorResponse } from '@/lib/storage';

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const access = await apiAccess('editor');
  if (access instanceof Response) return access;

  const { id } = await params;
  const existing = await getProjectById(id);
  if (!existing) return NextResponse.json({ error: 'not found' }, { status: 404 });

  try {
    const project = await clearProjectSessions(id);
    return NextResponse.json({ project });
  } catch (error) {
    const response = storageErrorResponse(error);
    if (response) return response;
    throw error;
  }
}
