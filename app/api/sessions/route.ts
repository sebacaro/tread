import { invitationMode, invitationKeyConfigured } from '@/lib/invitation-token';
import { returnOrigin } from '@/lib/participant-return';
import { credentialDigest, validateInvitation } from '@/lib/replay-invitations';
import { createStudyProgress, publicStudyProgress } from '@/lib/study-protocol';
import { getSessionStudy, verifyModeratorToken, reconcileStudyInactivity } from '@/lib/study-service';
import { NextResponse } from 'next/server';
import { getPublicProject } from '@/lib/public-project';
import { isSessionId, upsertSession } from '@/lib/sessions';
import { admitReplay, isReplaySampled, getReplayUsage, resolveReplayDecision } from '@/lib/replay';
import { readJson } from '@/lib/read-json';
import { ResearchError } from '@/lib/research/errors';
import { sessionsRatelimit, replayAdmissionRatelimit, replayAdmissionProjectRatelimit } from '@/lib/ratelimit';
import { refuseGuest } from '@/lib/guest-request';

export async function POST(request: Request) {
  // The demo guest only reads, here too.
  const refused = await refuseGuest(request);
  if (refused) return refused;
  const access = await getPublicProject(request, 'create');
  if (access.response) return access.response;
  const { project, ip } = access;
  const { success, reset } = await sessionsRatelimit.limit(`${project.id}:create:${ip}`);
  if (!success) {
    return NextResponse.json(
      { error: 'rate limited' },
      { status: 429, headers: { 'Retry-After': String(Math.max(1, Math.ceil((reset - Date.now()) / 1000))) } },
    );
  }

  if (project.status !== 'active') {
    return NextResponse.json({ error: 'project is not active' }, { status: 403 });
  }

  let body;
  try { body = await readJson(request, 16_000) as Record<string, unknown> | null; }
  catch (error) { return NextResponse.json({ error: error instanceof ResearchError ? error.message : 'invalid_input' }, { status: error instanceof ResearchError ? error.status : 400 }); }
  if (!isSessionId(body?.sessionId) || body?.consent !== true || typeof body?.pageLoadAt !== 'number' || !Number.isFinite(body.pageLoadAt) || Math.abs(body.pageLoadAt) > 8640000000000000 || (body.replayConsent !== undefined && typeof body.replayConsent !== 'boolean')) {
    return NextResponse.json({ error: 'sessionId must be a UUID, consent=true and pageLoadAt are required' }, { status: 400 });
  }

  let moderator = false;
  if (body.moderatorToken !== undefined) {
    if (typeof body.moderatorToken !== 'string') return NextResponse.json({error:'invalid_moderator_token'},{status:403});
    try { await verifyModeratorToken(body.moderatorToken,project.id,body.sessionId); moderator = true; } catch { return NextResponse.json({error:'invalid_moderator_token'},{status:403}); }
  }
  const mode = invitationMode();
  let invitation: {id: string | null; reason: string | null} | undefined;
  if (mode !== 'off' && body.replayConsent === true) {
    try { invitation = !invitationKeyConfigured() ? { id: null, reason: 'key_missing' } : await validateInvitation(body.invitation, project.id); }
    catch { invitation = { id: null, reason: 'invitation_unavailable' }; }
  }
  const digest = credentialDigest(request.headers.get('x-session-credential'));
  if (mode === 'required' && invitation?.id && !invitation.reason && !digest) invitation = { id: null, reason: 'session_credential_missing' };
  await reconcileStudyInactivity(project.id);
  let session = await upsertSession({
    studyProgress: project.taskProtocol?.tasks.length ? createStudyProgress(project.taskProtocol,body.sessionId) : undefined,
    moderatorValidated: moderator,
    presentedCredentialDigest: digest,
    sessionCredentialDigest: mode === 'required' && invitation?.id && !invitation.reason ? digest : undefined,
    sessionId: body.sessionId,
    projectId: project.id,
    participant: typeof body.participant === 'string' ? body.participant : undefined,
    pageLoadAt: body.pageLoadAt,
    userAgent: request.headers.get('user-agent'),
    viewportW: body.viewportW,
    viewportH: body.viewportH,
    isTest: body.isTest === true,
    replayConsent: false,
    replayRetentionDays: project.replayRetentionDays,
  });

  if (mode === 'required' && invitation?.id && !session?.sessionCredentialDigest) invitation = { id: null, reason: 'session_credential_missing' };
  if (!session) return NextResponse.json({ error: 'session belongs to another project' }, { status: 409 });
  const hasReplayPossession = !session.sessionCredentialDigest || session.sessionCredentialDigest === digest;
  if (hasReplayPossession && body.replayConsent === true && project.replayEnabled && !session.replayConsentedAt && !session.replayDeletedAt &&
    !session.finishedAt && isReplaySampled(project, session.id)) {
    let rejection: string | null = null;
    if (!(mode === 'required' && invitation?.reason)) {
      try {
        const perIp = await replayAdmissionRatelimit.limit(`${project.id}:admission:${ip}`);
        const aggregate = perIp.success ? await replayAdmissionProjectRatelimit.limit(project.id) : null;
        if (!perIp.success || !aggregate?.success) rejection = 'admission_rate_limited';
      } catch { rejection = 'admission_unavailable'; }
    }
    try { session = await admitReplay(project.id, session.id, rejection, invitation ? { ...invitation, observe: mode === 'observe' } : undefined, { digest }); }
    catch {
      // Admission failure discards only replay; analytics consent already committed.
      session = { ...session, replayRejection: 'admission_unavailable' };
      console.warn('[Tread replay] admission_unavailable');
    }
  }
  const replay = resolveReplayDecision(project, session, await getReplayUsage());
  replay.enabled = hasReplayPossession && replay.enabled && body.replayConsent === true && session.studyProgress?.status !== 'completed';
  const study = session.studyProgress ? await getSessionStudy(project.id,session.id) : null;
  const publicSession = {
    id: session.id, projectId: session.projectId, participant: session.participant,
    startedAt: session.startedAt, finishedAt: session.finishedAt, totalTimeMs: session.totalTimeMs,
    success: session.success, successKind: session.successKind, taskStartedAt: session.taskStartedAt,
    consentedAt: session.consentedAt, isTest: session.isTest,
    lastActivityAt: session.lastActivityAt, userAgent: session.userAgent,
    viewportW: session.viewportW, viewportH: session.viewportH,
    replayConsentedAt: session.replayConsentedAt, replayExpiresAt: session.replayExpiresAt,
    replayDeletedAt: session.replayDeletedAt, replayRejection: session.replayRejection,
    replayAdmissionEnforced: session.replayAdmissionEnforced, replayBudgetEnforced: session.replayBudgetEnforced,
    replayReservationExpiresAt: session.replayReservationExpiresAt, replayCapacityBytes: session.replayCapacityBytes,
    replayBytes: session.replayBytes, replayChunkCount: session.replayChunkCount,
    ingestEvents: session.ingestEvents, ingestBytes: session.ingestBytes,
    ingestDiagnostics: session.ingestDiagnostics, ingestDiagnosticBytes: session.ingestDiagnosticBytes,
  };
  return NextResponse.json({ session: publicSession, replay, returnOrigin: returnOrigin(), ...(study ? {study:publicStudyProgress(study)} : {}) }, { status: 201 });
}
