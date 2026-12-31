import { sessionMutation, type SessionAuthorization } from '@/lib/replay-invitations';
import { sql } from 'drizzle-orm';
import { db } from '@/lib/db';

// Final flushes can arrive after finish; ownership, consent and budgets still apply.
// Lifetime admission budgets, including mousemove cells. Failed writes consume the reservation too.
export const MAX_SESSION_EVENTS = 50000;
export const MAX_SESSION_INGEST_BYTES = 32 * 1048576;
export const MAX_SESSION_DIAGNOSTICS = 200;
export const MAX_SESSION_DIAGNOSTIC_BYTES = 256 * 1024;

export async function reserveIngestBudget(projectId: string, sessionId: string, count: number, bytes: number, diagnostics: { count: number; bytes: number }, auth?: SessionAuthorization) {
  const result = await sessionMutation(projectId, sessionId, auth, db.execute(sql`
    update analytics.sessions set
      ingest_events = ingest_events + ${count - diagnostics.count},
      ingest_bytes = ingest_bytes + ${diagnostics.count === count ? 0 : bytes},
      ingest_diagnostics = ingest_diagnostics + ${diagnostics.count},
      ingest_diagnostic_bytes = ingest_diagnostic_bytes + ${diagnostics.bytes}
    where id = ${sessionId} and project_id = ${projectId} and consented_at is not null
      and ingest_events + ${count - diagnostics.count} <= ${MAX_SESSION_EVENTS}
      and ingest_bytes + ${diagnostics.count === count ? 0 : bytes} <= ${MAX_SESSION_INGEST_BYTES}
      and ingest_diagnostics + ${diagnostics.count} <= ${MAX_SESSION_DIAGNOSTICS}
      and ingest_diagnostic_bytes + ${diagnostics.bytes} <= ${MAX_SESSION_DIAGNOSTIC_BYTES}
    returning id
  `));
  return result.rows.length > 0;
}
