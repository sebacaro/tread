import { sessionMutation, type SessionAuthorization } from '@/lib/replay-invitations';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { events, sessions } from '@/db/schema';

const REPLAY_FAILURES = ['timeout', 'load_error', 'session_error', 'unsupported', 'finished_before_ready', 'pagehide'] as const;
const REPLAY_STATUSES = ['ready', 'disabled', 'withdrawn', 'declined', ...REPLAY_FAILURES] as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

type IngestEvent = {
  type: 'start' | 'click' | 'mousemove' | 'scroll' | 'finish' | 'abandon' | 'replay_error';
  screen?: string;
  hitType?: 'hit' | 'stray' | 'miss';
  hotspotId?: string;
  x?: number;
  y?: number;
  t?: number;
  label?: string;
  ref?: string;
  replayStatus?: (typeof REPLAY_STATUSES)[number];
  replayError?: string;
  replayHttpStatus?: number;
  replaySeq?: number;
  frameW?: number;
  frameH?: number;
  scrollTop?: number;
  anchor?: 'bottom';
};

// Sizes come from the participant's browser: keep only plausible whole pixels.
function pixels(value: unknown, max = 20000) {
  return typeof value === 'number' && value >= 1 && value <= max ? Math.round(value) : undefined;
}

export async function upsertSession(input: {
  moderatorValidated?: boolean;
  presentedCredentialDigest?: string | null;
  sessionCredentialDigest?: string | null;
  sessionId: string;
  projectId: string;
  participant?: string;
  pageLoadAt: number;
  userAgent?: string | null;
  viewportW?: unknown;
  viewportH?: unknown;
  isTest?: boolean;
  replayConsent?: boolean;
  replayRetentionDays?: number;
  studyProgress?: import('@/lib/study-protocol').StudyProgress;
}) {
  const retentionDays = Math.min(input.replayRetentionDays ?? 14, 14);
  const [session] = await db
    .insert(sessions)
    .values({
      id: input.sessionId,
      sessionCredentialDigest: input.sessionCredentialDigest,
      studyProgress: input.studyProgress,
      lastActivityAt: input.studyProgress ? new Date() : undefined,
      projectId: input.projectId,
      participant: input.participant ?? null,
      startedAt: new Date(input.pageLoadAt),
      taskStartedAt: new Date(),
      consentedAt: new Date(),
      userAgent: input.userAgent ?? null,
      viewportW: pixels(input.viewportW) ?? null,
      viewportH: pixels(input.viewportH) ?? null,
      isTest: input.isTest ?? false,
      replayConsentedAt: input.replayConsent ? new Date() : null,
      replayExpiresAt: input.replayConsent
        ? new Date(Date.now() + retentionDays * 86400000) : null,
    })
    .onConflictDoUpdate({
      target: sessions.id,
      set: {
        taskStartedAt: sql`coalesce(${sessions.taskStartedAt}, now())`,
        consentedAt: sql`coalesce(${sessions.consentedAt}, now())`,
        ...(input.replayConsent ? {
          replayConsentedAt: sql`coalesce(${sessions.replayConsentedAt}, now())`,
          replayExpiresAt: sql`coalesce(${sessions.replayExpiresAt}, least(${sessions.startedAt}, now()) + ${retentionDays} * interval '1 day')`,
        } : {}),
      },
      setWhere: and(eq(sessions.projectId, input.projectId), sql`(${input.moderatorValidated === true} or ${sessions.sessionCredentialDigest} is null or ${sessions.sessionCredentialDigest} = ${input.presentedCredentialDigest ?? null})`),
    })
    .returning();
  return session ?? null;
}

function eventDuration(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 2147483647
    ? Math.round(value) : null;
}

export async function finishSession(sessionId: string, projectId: string, elapsedMs?: number, auth?: SessionAuthorization) {
  const duration = eventDuration(elapsedMs);
  const [session] = await sessionMutation(projectId, sessionId, auth, db
    .update(sessions)
    .set({
      finishedAt: sql`now()`,
      success: sql`case when ${sessions.studyProgress} is null then true else null end`,
      successKind: sql`case when ${sessions.studyProgress} is null then 'declared' else null end`,
      totalTimeMs: duration ?? sql`extract(epoch from (now() - coalesce(${sessions.taskStartedAt}, ${sessions.startedAt}))) * 1000`,
      taskStartedAt: duration !== null ? sql`now() - ${duration} * interval '1 millisecond'` : sessions.taskStartedAt,
    })
    .where(and(eq(sessions.id, sessionId), eq(sessions.projectId, projectId), sql`${sessions.studyProgress} is null`))
    .returning());
  return session ?? null;
}

async function markAbandoned(sessionId: string, projectId: string, elapsedMs?: number, auth?: SessionAuthorization) {
  const duration = eventDuration(elapsedMs);
  await sessionMutation(projectId, sessionId, auth, db
    .update(sessions)
    .set({
      finishedAt: sql`coalesce(${sessions.finishedAt}, now())`,
      success: sql`coalesce(${sessions.success}, false)`,
      successKind: sql`coalesce(${sessions.successKind}, 'abandoned')`,
      totalTimeMs: sql`coalesce(${sessions.totalTimeMs}, ${duration ?? sql`extract(epoch from (now() - coalesce(${sessions.taskStartedAt}, ${sessions.startedAt}))) * 1000`})`,
      taskStartedAt: duration !== null
        ? sql`case when ${sessions.finishedAt} is null then now() - ${duration} * interval '1 millisecond' else ${sessions.taskStartedAt} end`
        : sessions.taskStartedAt,
    })
    .where(and(eq(sessions.id, sessionId), eq(sessions.projectId, projectId), sql`${sessions.studyProgress} is null`)));
}

export async function insertEvents(projectId: string, sessionId: string, incoming: IngestEvent[], auth?: SessionAuthorization) {
  const clickOrLifecycle = incoming.filter((e) => e.type !== 'mousemove');
  if (clickOrLifecycle.length > 0) {
    await sessionMutation(projectId, sessionId, auth, db.insert(events).values(
      clickOrLifecycle.map((e) => ({
        sessionId,
        projectId,
        type: e.type,
        hitType: e.hitType ?? null,
        hotspotId: e.hotspotId ?? null,
        x: e.x != null ? String(e.x) : null,
        y: e.y != null ? String(e.y) : null,
        screen: e.screen ?? null,
        meta: {
          frameW: e.type === 'click' ? pixels(e.frameW) : undefined,
          frameH: e.type === 'click' ? pixels(e.frameH) : undefined,
          scrollTop: e.type === 'click' ? pixels(e.scrollTop, 200000) : undefined,
          anchor: e.type === 'click' && e.anchor === 'bottom' ? e.anchor : undefined,
          t: e.t, label: e.label, ref: e.type === 'start' ? e.ref : undefined,
          replayError: e.type === 'replay_error' && typeof e.replayError === 'string' ? e.replayError.slice(0, 60) : undefined,
          replayHttpStatus: e.type === 'replay_error' && Number.isFinite(e.replayHttpStatus) ? e.replayHttpStatus : undefined,
          replaySeq: e.type === 'replay_error' && Number.isFinite(e.replaySeq) ? e.replaySeq : undefined,
          replayStatus: e.type === 'start' && REPLAY_STATUSES.some((status) => status === e.replayStatus) ? e.replayStatus : undefined,
        },
      })),
    ));
  }

  for (const event of incoming) {
    if (event.type === 'start' && REPLAY_FAILURES.some((status) => status === event.replayStatus)) {
      console.warn('[Tread replay] recording_not_started');
    }
  }
  const finish = incoming.find((event) => event.type === 'finish');
  if (finish) await finishSession(sessionId, projectId, finish.t, auth);
  const abandon = incoming.find((event) => event.type === 'abandon');
  if (abandon) await markAbandoned(sessionId, projectId, abandon.t, auth);
}
