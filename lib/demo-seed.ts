// Which demo rows the seed made. The demo guest, and anyone opening a public demo link, read only
// these: a real visitor can answer a demo study or use the demo prototype, and what they leave
// stays visible to owners, editors and viewers but never to the guest.
//
// A fixed id alone does not prove a row came from the seed, so each check also asks for a mark
// that only the seed leaves:
// - a participant's token hash: the seed derives it from the study id and the participant number,
//   while the app hashes a random token it never stores;
// - a tracker session's credential digest: the seed derives it from the session id, while the app
//   stores only the SHA-256 of a random 64-hex credential, so it can never produce this value (and
//   nobody can present a credential for it). The session is also never consented.
import { createHash } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { Block } from './research/blocks';
import { DEMO_NORTHWIND_SLUG as NORTHWIND_SLUG, DEMO_KORA_SLUG as KORA_SLUG, DEMO_KORA_STUDY_ID, DEMO_NORTHWIND_STUDY_ID, DEMO_PROJECT_ID } from '@/lib/demo';

export const DEMO_SESSION_IDS = Array.from({ length: 6 }, (_, i) => `55555555-5555-4555-8555-55555555555${i}`);
export const NORTHWIND_SESSION_IDS = Array.from({ length: 8 }, (_, i) => `66666666-6666-4666-8666-66666666666${i}`);
export const KORA_SESSION_IDS = Array.from({ length: 6 }, (_, i) => `77777777-7777-4777-8777-77777777777${i}`);

/** The credential digest the seed gives tracker session `id`: not the hash of any valid credential. */
export const seededSessionDigest = (id: string) => createHash('sha256').update(`tread-demo-seed:${id}`).digest('hex');

/** The provenance mark the seed writes on a guest, project, study or report row it made (migration 0030). */
export type SeedTable = 'admins' | 'projects' | 'research_studies' | 'research_reports';
export const seedMark = (table: SeedTable, id: string) => createHash('sha256').update(`tread-demo-seed:${table}:${id}`).digest('hex');

/** The token hash the seed gives participant `index` of a demo study. */
export const seededTokenHash = (studyId: string, index: number) => createHash('sha256').update(`${studyId}:${index}`).digest('hex');

export const SEEDED_PARTICIPANTS = ([[DEMO_NORTHWIND_STUDY_ID, NORTHWIND_SESSION_IDS], [DEMO_KORA_STUDY_ID, KORA_SESSION_IDS]] as const)
  .flatMap(([studyId, ids]) => ids.map((id, index) => ({ id, studyId, tokenHash: seededTokenHash(studyId, index) })));

const northwindBlocks: Block[] = [
  { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', type: 'yes_no', title: '¿Volverías a pedir en Northwind Beans?', description: '', required: true, config: {} },
  { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2', type: 'opinion_scale', title: '¿Qué tan fácil fue armar el pedido?', description: '', required: true, config: { min: 1, max: 5 } },
  { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3', type: 'open_question', title: '¿Qué cambiarías del menú?', description: '', required: false, config: {} },
];

const koraBlocks: Block[] = [
  { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1', type: 'yes_no', title: '¿Encontraste el pago en Kora?', description: '', required: true, config: {} },
  { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2', type: 'opinion_scale', title: '¿Qué tan claro fue el total?', description: '', required: true, config: { min: 1, max: 5 } },
];

export const STUDIES = [
  { id: DEMO_NORTHWIND_STUDY_ID, slug: NORTHWIND_SLUG, title: 'Northwind Beans: pedido para llevar', blocks: northwindBlocks, sessions: NORTHWIND_SESSION_IDS },
  { id: DEMO_KORA_STUDY_ID, slug: KORA_SLUG, title: 'Kora: pagar un pedido', blocks: koraBlocks, sessions: KORA_SESSION_IDS },
];

type Column = SQL | AnyPgColumn;

export const CLICKS = [[0.32, 0.28, 'hit'], [0.48, 0.41, 'hit'], [0.61, 0.55, 'miss'], [0.27, 0.62, 'stray']] as const;
export function demoAnswer(type: string, index: number) {
  if (type === 'yes_no') return { answer: index % 3 !== 0 };
  if (type === 'opinion_scale') return { value: index % 5 + 1 };
  return { text: index % 2 ? 'Más opciones vegetales.' : 'El pedido se entendió bien.' };
}

const trackerFixtures = JSON.stringify(DEMO_SESSION_IDS.map((id, index) => ({
  id, digest: seededSessionDigest(id), clicks: CLICKS.map(([x, y, hit]) => ({
    x: x + index * 0.01, y, hit_type: hit, type: 'click', screen: 'menu', meta: { frameW: 390, frameH: 844 },
  })).sort((a, b) => a.x - b.x),
})));

export const SEEDED_TRACKER_SQL = sql`select s.id from analytics.sessions s
  join jsonb_to_recordset(${trackerFixtures}::jsonb) f(id uuid, digest text, clicks jsonb)
    on s.id = f.id and s.session_credential_digest = f.digest
  where s.project_id = ${DEMO_PROJECT_ID}::uuid and s.consented_at is null
    and s.participant is null and s.study_progress is null and s.user_agent = 'Demo Browser'
    and s.success and s.success_kind = 'direct' and not s.is_test and s.total_time_ms = 240000
    and s.finished_at = s.started_at + interval '4 minutes' and s.replay_consented_at is null
    and s.replay_chunk_count = 0 and s.replay_bytes = 0 and s.replay_rejection is null
    and not exists (select from analytics.replay_chunks c where c.session_id = s.id)
    and not exists (select from analytics.mousemove_grid c where c.session_id = s.id)
    and not exists (select from analytics.study_commands c where c.session_id = s.id)
    and (select jsonb_agg(jsonb_strip_nulls(to_jsonb(e) - 'id' - 'project_id' - 'session_id' - 'ts') order by e.x)
      from analytics.events e where e.session_id = s.id
      having bool_and(e.project_id = s.project_id and e.ts = s.started_at + interval '1 minute')) = f.clicks`;

const researchFixtures = JSON.stringify(STUDIES.flatMap((study) => study.sessions.map((id, i) => ({
  id, study: study.id, digest: seededTokenHash(study.id, i), agent: i % 2 ? 'Demo Phone' : 'Demo Desktop',
  responses: Object.fromEntries(study.blocks.map((block) => [block.id, {
    status: 'completed', value: demoAnswer(block.type, i), duration_ms: 1200 + i * 100,
  }])),
}))));

export const SEEDED_PARTICIPANT_SQL = sql`select s.id from analytics.research_sessions s
  join jsonb_to_recordset(${researchFixtures}::jsonb) f(id uuid, study uuid, digest text, agent text, responses jsonb)
    on s.id = f.id and s.study_id = f.study and s.token_hash = f.digest
  where s.version = 1 and s.status = 'completed' and not s.is_test and s.user_agent = f.agent
    and s.viewport_w = 390 and s.viewport_h = 844 and s.finished_at = s.started_at + interval '3 minutes'
    and not exists (select from analytics.research_tasks t where t.session_id = s.id)
    and (select jsonb_object_agg(r.block_id, to_jsonb(r) - 'block_id' - 'session_id' - 'created_at')
      from analytics.research_responses r where r.session_id = s.id having bool_and(r.created_at = s.consented_at)) = f.responses`;

/** With `on`, keeps only rows whose tracker session the seed made; otherwise keeps everything. */
export const seededTrackerSession = (on: boolean, sessionId: Column) => on ? sql`${sessionId} in (${SEEDED_TRACKER_SQL})` : sql`true`;

/** With `on`, keeps only rows whose participant session the seed made; otherwise keeps everything. */
export const seededParticipant = (on: boolean, sessionId: Column) => on ? sql`${sessionId} in (${SEEDED_PARTICIPANT_SQL})` : sql`true`;
