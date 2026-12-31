import { NextResponse } from 'next/server';
import { apiAccess, projectOutOfScope } from '@/lib/access';
import { isSessionId } from '@/lib/sessions';
import { getReplayManifest, withdrawReplay } from '@/lib/replay';
import { storageErrorResponse } from '@/lib/storage';
import { isSeededTrackerSession } from '@/lib/project-detail';

type Context = { params: Promise<{ id: string; sid: string }> };

export async function GET(_request: Request, { params }: Context) {
  const access = await apiAccess('viewer');
  if (access instanceof Response) return access;
  const { id, sid } = await params;
  if (!isSessionId(id) || !isSessionId(sid)) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const hidden = projectOutOfScope(access, id);
  if (hidden) return hidden;
  // The guest opens only the sessions the demo seed made.
  if (access.guest && !await isSeededTrackerSession(id, sid)) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const manifest = await getReplayManifest(id, sid, access.guest);
  if (!manifest) return NextResponse.json({ error: 'not found' }, { status: 404 });
  return NextResponse.json(manifest, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function DELETE(_request: Request, { params }: Context) {
  const access = await apiAccess('editor');
  if (access instanceof Response) return access;
  const { id, sid } = await params;
  if (!isSessionId(id) || !isSessionId(sid)) return NextResponse.json({ error: 'not found' }, { status: 404 });
  let deleted: boolean;
  try {
    deleted = await withdrawReplay(id, sid);
  } catch (error) {
    const response = storageErrorResponse(error);
    if (response) return response;
    throw error;
  }
  if (!deleted) return NextResponse.json({ error: 'not found' }, { status: 404 });
  return new Response(null, { status: 204 });
}
