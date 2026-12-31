import { readJsonBody } from '@/lib/read-json';
import { sessionPossession, credentialDigest } from '@/lib/replay-invitations';
import { NextResponse } from 'next/server';
import { getPublicProject } from '@/lib/public-project';
import { isSessionId } from '@/lib/sessions';
import { replayRatelimit } from '@/lib/ratelimit';
import { withdrawReplay } from '@/lib/replay';
import { storageErrorResponse } from '@/lib/storage';
import { refuseGuest } from '@/lib/guest-request';

export async function POST(request: Request) {
  // The demo guest only reads, here too. A sign-in that cannot be read is not refused: withdrawing
  // only deletes, and a participant must always be able to stop a recording.
  const refused = await refuseGuest(request, { allowUnreadable: true });
  if (refused) return refused;
  const access = await getPublicProject(request, 'withdraw');
  if (access.response) return access.response;
  const { project, ip } = access;
  const { success, reset } = await replayRatelimit.limit(`${project.id}:withdraw:${ip}`);
  if (!success) return NextResponse.json({ error: 'rate limited' }, {
    status: 429, headers: { 'Retry-After': String(Math.max(1, Math.ceil((reset - Date.now()) / 1000))) },
  });
  const body = await readJsonBody(request);
  if (body instanceof Response) return body;
  if (!isSessionId(body?.sessionId)) return NextResponse.json({ error: 'invalid sessionId' }, { status: 400 });
  if (!await sessionPossession(request, project.id, body.sessionId)) return NextResponse.json({ error: 'session_credential_invalid' }, { status: 409 });
  try {
    await withdrawReplay(project.id, body.sessionId, {}, { digest: credentialDigest(request.headers.get('x-session-credential')) });
  } catch (error) {
    if (error instanceof Error && error.message === 'session_credential_invalid') return NextResponse.json({ error: error.message }, { status: 409 });
    const response = storageErrorResponse(error);
    if (response) return response;
    throw error;
  }
  return new Response(null, { status: 204 });
}
