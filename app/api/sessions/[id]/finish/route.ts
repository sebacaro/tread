import { sessionPossession, credentialDigest } from '@/lib/replay-invitations';
import { NextResponse } from 'next/server';
import { getPublicProject } from '@/lib/public-project';
import { finishSession, isSessionId } from '@/lib/sessions';
import { sessionsRatelimit } from '@/lib/ratelimit';
import { refuseGuest } from '@/lib/guest-request';

async function post(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const access = await getPublicProject(request, 'finish');
  if (access.response) return access.response;
  const { project, ip } = access;
  const { success, reset } = await sessionsRatelimit.limit(`${project.id}:finish:${ip}`);
  if (!success) {
    return NextResponse.json(
      { error: 'rate limited' },
      { status: 429, headers: { 'Retry-After': String(Math.max(1, Math.ceil((reset - Date.now()) / 1000))) } },
    );
  }


  const { id } = await params;
  if (!isSessionId(id)) return NextResponse.json({ error: 'not found' }, { status: 404 });

  if (!await sessionPossession(request, project.id, id)) return NextResponse.json({ error: 'session_credential_invalid' }, { status: 409 });
  const session = await finishSession(id, project.id, undefined, { digest: credentialDigest(request.headers.get('x-session-credential')) });
  if (!session) return NextResponse.json({ error: 'not found' }, { status: 404 });

  return NextResponse.json({ session: { id: session.id, finishedAt: session.finishedAt } });
}


export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  // The demo guest only reads, here too.
  const refused = await refuseGuest(request);
  if (refused) return refused;
  try { return await post(request, context); }
  catch (error) {
    if (error instanceof Error && error.message === 'session_credential_invalid') return NextResponse.json({ error: error.message }, { status: 409 });
    throw error;
  }
}
