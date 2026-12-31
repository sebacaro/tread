import { sessionPossession, credentialDigest } from '@/lib/replay-invitations';
import { BodyTooLarge, readBoundedBytes } from '@/lib/bounded-body';
import { NextResponse } from 'next/server';
import { getPublicProject } from '@/lib/public-project';
import { isSessionId } from '@/lib/sessions';
import { replayRatelimit, replayProjectRatelimit } from '@/lib/ratelimit';
import { acceptReplayChunk, recordReplayQuotaRejection, MAX_REPLAY_BODY_BYTES, ReplayError } from '@/lib/replay';
import { refuseGuest } from '@/lib/guest-request';

export async function POST(request: Request) {
  // The demo guest only reads, here too.
  const refused = await refuseGuest(request);
  if (refused) return refused;
  const access = await getPublicProject(request, 'upload');
  if (access.response) return access.response;
  const { project, ip } = access;
  const { success, reset } = await replayRatelimit.limit(`${project.id}:upload:${ip}`);
  if (!success) return NextResponse.json({ error: 'rate limited' }, {
    status: 429, headers: { 'Retry-After': String(Math.max(1, Math.ceil((reset - Date.now()) / 1000))) },
  });
  if (project.status !== 'active' || !project.replayEnabled) return NextResponse.json({ error: 'replay_disabled' }, { status: 403 });
  const projectLimit = await replayProjectRatelimit.limit(project.id);
  if (!projectLimit.success) return NextResponse.json({ error: 'rate limited' }, { status: 429, headers: { 'Retry-After': '60' } });
  const query = new URL(request.url).searchParams;
  const sessionId = query.get('sessionId');
  const seq = query.get('seq');
  if (!isSessionId(sessionId) || seq === null || !/^(0|[1-9]\d*)$/.test(seq) || Number(seq) > 2147483647) {
    return NextResponse.json({ error: 'invalid_events' }, { status: 400 });
  }
  if (!await sessionPossession(request, project.id, sessionId)) return NextResponse.json({ error: 'session_credential_invalid' }, { status: 409 });
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/octet-stream') {
    return NextResponse.json({ error: 'invalid_events' }, { status: 400 });
  }
  try {
    // At most the limit is read, with or without Content-Length.
    const body = await readBoundedBytes(request, MAX_REPLAY_BODY_BYTES).catch((error) => {
      throw error instanceof BodyTooLarge ? new ReplayError('payload_too_large', 413) : new ReplayError('invalid_events', 400);
    });
    if (!body.length) throw new ReplayError('invalid_events', 400);
    const result = await acceptReplayChunk(project, sessionId, Number(seq), body, { digest: credentialDigest(request.headers.get('x-session-credential')) });
    return NextResponse.json(result, { status: 'duplicate' in result ? 200 : 202 });
  } catch (error) {
    if (error instanceof ReplayError && error.scope) await recordReplayQuotaRejection(project.id, sessionId, error.scope, { digest: credentialDigest(request.headers.get('x-session-credential')) });
    if (error instanceof ReplayError) return NextResponse.json({ error: error.message, ...(error.scope ? { scope: error.scope } : {}) }, {
      status: error.status, ...([429, 503].includes(error.status) ? { headers: { 'Retry-After': '1' } } : {}),
    });
    console.error('Replay upload failed');
    return NextResponse.json({ error: 'replay_upload_failed' }, { status: 500 });
  }
}
