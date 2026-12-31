import { NextResponse } from 'next/server';
import { apiAccess } from '@/lib/access';
import { isSessionId } from '@/lib/sessions';
import { getProjectById } from '@/lib/projects';
import { getAvailableScreens } from '@/lib/project-detail';

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const access = await apiAccess('editor');
  if (access instanceof Response) return access;
  const { id } = await params;
  const project = isSessionId(id) ? await getProjectById(id) : null;
  if (!project) return NextResponse.json({ error: 'not found' }, { status: 404 });
  return NextResponse.json({ screens: await getAvailableScreens(id, project.screenCatalog ?? []), hotspots: project.hotspotCatalog ?? [] });
}
