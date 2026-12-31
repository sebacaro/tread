// Demo rows for npm run db:seed:demo. Safe to run again.
//
// A fixed id alone never proves a row is demo data: before writing, every row that holds a demo
// id, slug, email or token must carry the mark the seed wrote on it, or nothing is written.
// A later run creates what is missing and keeps existing sessions and answers.
// It never republishes a study, reopens or rewrites a report, reactivates the guest or changes
// what an owner edited since.
import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import {
  DEMO_GUEST_ID as GUEST_ID, 
  DEMO_NORTHWIND_STUDY_ID as NORTHWIND_ID, DEMO_PROJECT_ID as PROJECT_ID,
  DEMO_PROJECT_SLUG as PROJECT_SLUG, DEMO_REPORT_TOKEN as REPORT_TOKEN, GUEST_EMAIL,
} from '../lib/demo';
import { CLICKS, demoAnswer, STUDIES, DEMO_SESSION_IDS, KORA_SESSION_IDS, NORTHWIND_SESSION_IDS, seededSessionDigest, seededTokenHash, seedMark, type SeedTable } from '../lib/demo-seed';

export type Client = { query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }> };

// The fixed ids and the marks that tell a seeded row from a real one live in lib/demo-seed.ts.
export { DEMO_SESSION_IDS, KORA_SESSION_IDS, NORTHWIND_SESSION_IDS };


// A demo tracker session the seed made: its digest mark, or (written by an older seed, before the
// mark existed) exactly the row and the clicks that seed wrote, field by field. Anything else with
// a fixed id is kept: a real or imported session, even one that resembles the old seed, makes the
// seed stop. A missing consent alone proves nothing (sessions from before it was recorded lack it).
// $1 the fixed ids, $2 the demo project, $3 the digest of each id. The old row and its clicks are
// rebuilt in seed_legacy_session and seed_legacy_events by legacyTemplate() with today's defaults,
// and compared as whole rows, so a column added later must match too.
// Null-safe: a comparison with a missing value counts as no match, never as unknown.
const LEGACY_CLICK = `(to_jsonb(e) - 'id') = jsonb_build_object('session_id', s.id, 'project_id', s.project_id, 'type', 'click',
  'hit_type', x.hit_type, 'hotspot_id', null, 'x', x.x, 'y', x.y, 'scroll_depth', null, 'screen', 'menu',
  'ts', s.started_at + interval '1 minute', 'meta', '{"frameW":390,"frameH":844}'::jsonb)`;
// Every table whose rows belong to a tracker session; an old seeded session had rows only in events.
export const SESSION_CHILDREN = ['analytics.events', 'analytics.mousemove_grid', 'analytics.replay_chunks', 'analytics.study_commands'];
const SEEDED_SESSION = `coalesce(s.project_id = $2 and s.consented_at is null and (
  s.session_credential_digest = seed.digest
  or (s.session_credential_digest is null
    and s.finished_at = s.started_at + interval '4 minutes'
    and exists (select 1 from seed_legacy_session t where t.id = s.id
      and to_jsonb(t) - 'started_at' - 'finished_at' = to_jsonb(s) - 'started_at' - 'finished_at')
    and (select count(*) from analytics.events e where e.session_id = s.id) = ${CLICKS.length}
    and not exists (select 1 from seed_legacy_events x where x.session_id = s.id
      and not exists (select 1 from analytics.events e where e.session_id = s.id and ${LEGACY_CLICK}))
    and not exists (select 1 from analytics.events e where e.session_id = s.id
      and not exists (select 1 from seed_legacy_events x where x.session_id = s.id and ${LEGACY_CLICK}))
    ${SESSION_CHILDREN.filter((table) => table !== 'analytics.events').map((table) => `and not exists (select 1 from ${table} c where c.session_id = s.id)`).join('\n    ')})), false)`;

/** The rows the seed wrote before the digest mark existed, for an exact comparison. Dropped at commit. */
async function legacyTemplate(client: Client) {
  await client.query('create temp table seed_legacy_session (like analytics.sessions including defaults) on commit drop');
  await client.query('create temp table seed_legacy_events (session_id uuid not null, hit_type text not null, x numeric not null, y numeric not null) on commit drop');
  for (const [i, sessionId] of DEMO_SESSION_IDS.entries()) {
    // The old seed's statement, unchanged (its times are not compared: only their 4-minute span).
    await client.query(
      `insert into seed_legacy_session (id, project_id, started_at, finished_at, total_time_ms, success, success_kind, viewport_w, viewport_h, user_agent, is_test)
       values ($1, $2, now() - ($3 || ' hours')::interval, now() - ($3 || ' hours')::interval + interval '4 minutes', 240000, true, 'direct', 390, 844, 'Demo Browser', false)`,
      [sessionId, PROJECT_ID, String(i + 1)],
    );
    for (const [x, y, hit] of CLICKS) {
      // The same numbers the old seed sent, so the stored numerics are the same.
      await client.query('insert into seed_legacy_events values ($1, $2, $3, $4)', [sessionId, hit, x + i * 0.01, y]);
    }
  }
}
const PROJECT_NAME = 'Kora Cafe';
const SEED_IDS = 'select * from unnest($1::uuid[], $3::text[]) as seed(id, digest)';
const seedParams = () => [DEMO_SESSION_IDS, PROJECT_ID, DEMO_SESSION_IDS.map(seededSessionDigest)];

function refuse(what: string): never {
  throw new Error(`db:seed:demo stopped: ${what} already exists and was not made by the demo seed. Nothing was written.`);
}

function unmarked(what: string): never {
  throw new Error(`db:seed:demo stopped: ${what} already exists without the demo seed's mark. Nothing was written. `
    + 'If an older version of this seed made it in this database, rerun with DEMO_SEED_ADOPT=1 to mark it.');
}

type Owned = { table: SeedTable; id: string; what: string; legacy: boolean; mark: unknown };

/**
 * Every row that holds a demo identifier must carry the mark the seed wrote on it (migration 0030).
 * Public fields prove nothing: an import can copy an id, slug, email, role and creator. A row
 * without a mark that looks exactly like what an older seed wrote is adopted only when the owner
 * says so (adopt), and is otherwise refused like any other.
 */
async function checkOwnership(client: Client, adopt: boolean) {
  const owned: Owned[] = [];
  const admins = await client.query(
    'select id, email, role, demo_seed_mark from app.admins where id = $1 or lower(btrim(email)) = $2', [GUEST_ID, GUEST_EMAIL]);
  for (const row of admins.rows) {
    owned.push({ table: 'admins', id: String(row.id), what: 'an account with the demo id or email', mark: row.demo_seed_mark,
      legacy: row.id === GUEST_ID && row.email === GUEST_EMAIL && row.role === 'viewer' });
  }

  // Adoption compares every field an older seed wrote and nobody needs to edit: id, slug, creator,
  // name and study type for the project; id, link, creator and title for a study.
  const projects = await client.query('select id, slug, created_by, name, study_type, demo_seed_mark from app.projects where id = $1 or slug = $2', [PROJECT_ID, PROJECT_SLUG]);
  for (const row of projects.rows) {
    owned.push({ table: 'projects', id: String(row.id), what: 'a project with the demo id or slug', mark: row.demo_seed_mark,
      legacy: row.id === PROJECT_ID && row.slug === PROJECT_SLUG && row.created_by === GUEST_ID && row.name === PROJECT_NAME && row.study_type === 'task' });
  }

  const studies = await client.query('select id, share_slug, created_by, title, demo_seed_mark from app.research_studies where id = any($1::uuid[]) or share_slug = any($2::text[])',
    [STUDIES.map((study) => study.id), STUDIES.map((study) => study.slug)]);
  for (const row of studies.rows) {
    const expected = STUDIES.find((study) => study.id === row.id);
    owned.push({ table: 'research_studies', id: String(row.id), what: 'a study with a demo id or link', mark: row.demo_seed_mark,
      legacy: !!expected && row.share_slug === expected.slug && row.created_by === GUEST_ID && row.title === expected.title });
  }

  // The report the seed would make for Northwind counts too, whatever its token: one with another
  // link was not made by an older seed, and a revoked one (no token) only if it was its own.
  const reports = await client.query('select study_id, token, demo_seed_mark from app.research_reports where token = $1 or study_id = $2', [REPORT_TOKEN, NORTHWIND_ID]);
  for (const row of reports.rows) {
    owned.push({ table: 'research_reports', id: String(row.study_id), what: 'a report with the demo link or for the demo study', mark: row.demo_seed_mark,
      legacy: row.study_id === NORTHWIND_ID && (row.token === REPORT_TOKEN || row.token === null) });
  }

  const expectedIds: Record<SeedTable, readonly string[]> = {
    admins: [GUEST_ID], projects: [PROJECT_ID], research_studies: STUDIES.map((study) => study.id), research_reports: [NORTHWIND_ID],
  };
  const adoptions: Owned[] = [];
  for (const row of owned) {
    const seedId = expectedIds[row.table].includes(row.id);
    if (seedId && row.mark === seedMark(row.table, row.id)) continue;
    // A mark that is present but wrong (copied from another row, or edited) is never the seed's.
    if (row.mark != null || !row.legacy) refuse(row.what);
    if (!adopt) unmarked(row.what);
    adoptions.push(row);
  }

  // A missing consent alone proves nothing: sessions from before consent was recorded lack it too.
  const sessions = await client.query(
    `select s.id from analytics.sessions s join (${SEED_IDS}) seed on seed.id = s.id where not (${SEEDED_SESSION})`, seedParams());
  if (sessions.rows.length) refuse('a session with a demo id');
  // A seeded participant holds the token hash the seed derives; a real one holds the hash of a random token.
  for (const study of STUDIES) {
    const answers = await client.query(
      'select id from analytics.research_sessions where id = any($1::uuid[]) and (study_id <> $2 or (id,token_hash) not in (select * from unnest($1::uuid[], $3::text[])))',
      [study.sessions, study.id, study.sessions.map((_, i) => seededTokenHash(study.id, i))],
    );
    if (answers.rows.length) refuse('a participant session with a demo id');
  }

  // Only after every check passed: the owner vouched for these rows, so they get the mark.
  for (const row of adoptions) {
    const key = row.table === 'research_reports' ? 'study_id' : 'id';
    await client.query(`update app.${row.table} set demo_seed_mark = $2 where ${key} = $1 and demo_seed_mark is null`, [row.id, seedMark(row.table, row.id)]);
  }
}

/** adopt: the owner confirms that unmarked rows which look exactly like an older seed's are the seed's (DEMO_SEED_ADOPT=1). */
export async function seedDemo(client: Client, prototypeUrl: string, { adopt = false }: { adopt?: boolean } = {}) {
  await client.query('begin isolation level serializable');
  try {
    // One seed at a time; the checks and the writes see the same rows.
    await client.query("select pg_advisory_xact_lock(hashtext('tread:seed-demo'))");
    await legacyTemplate(client);
    await checkOwnership(client, adopt);

    // The guest has a random password nobody knows and signs in only through demo mode.
    // An existing guest (checked above to be the seed's viewer) is left exactly as it is: a
    // guest an owner deactivated stays deactivated.
    const passwordHash = await bcrypt.hash(randomBytes(24).toString('hex'), 12);
    await client.query(
      `insert into app.admins (id, email, password_hash, role, is_active, demo_seed_mark)
       values ($1, $2, $3, 'viewer', true, $4)
       on conflict (id) do nothing`,
      [GUEST_ID, GUEST_EMAIL, passwordHash, seedMark('admins', GUEST_ID)],
    );

    // Created active once. A later run moves the prototype to the current origin only while it is
    // still exactly the URL last written by this seed; a URL an owner changed to anything else stays.
    await client.query(
      `insert into app.projects (id, name, slug, status, study_type, prototype_url, seed_prototype_url, screen_catalog, created_by, demo_seed_mark)
       values ($1, $6, $4, 'active', 'task', $3, $3, '["home","menu","pago"]'::jsonb, $2, $5)
       on conflict (id) do update set prototype_url = excluded.prototype_url, seed_prototype_url = excluded.seed_prototype_url
       where app.projects.prototype_url = app.projects.seed_prototype_url`,
      [PROJECT_ID, GUEST_ID, prototypeUrl, PROJECT_SLUG, seedMark('projects', PROJECT_ID), PROJECT_NAME],
    );

    // Adopt an exact legacy row in place. Children are never removed.
    await client.query(`update analytics.sessions s set session_credential_digest = seed.digest
      from (${SEED_IDS}) seed where s.id = seed.id and s.session_credential_digest is null and ${SEEDED_SESSION}`, seedParams());
    for (const [i, sessionId] of DEMO_SESSION_IDS.entries()) {
      const created = await client.query(
        `insert into analytics.sessions (id, project_id, started_at, finished_at, total_time_ms, success, success_kind, viewport_w, viewport_h, user_agent, is_test, session_credential_digest)
         values ($1, $2, now() - ($3 || ' hours')::interval, now() - ($3 || ' hours')::interval + interval '4 minutes', 240000, true, 'direct', 390, 844, 'Demo Browser', false, $4) on conflict (id) do nothing returning id`,
        [sessionId, PROJECT_ID, String(i + 1), seededSessionDigest(sessionId)],
      );
      if (!created.rows.length) continue;
      for (const [x, y, hit] of CLICKS) {
        await client.query(
          `insert into analytics.events (session_id, project_id, type, hit_type, x, y, screen, ts, meta)
           values ($1, $2, 'click', $3, $4, $5, 'menu', (select started_at + interval '1 minute' from analytics.sessions where id = $1), '{"frameW":390,"frameH":844}'::jsonb)`,
          [sessionId, PROJECT_ID, hit, x + i * 0.01, y],
        );
      }
    }
    // participant_count needs no write here: the insert trigger (migration 0003) counts each session the seed created.

    for (const study of STUDIES) await createStudy(client, study);
    for (const study of STUDIES) await seedAnswers(client, study);

    // Created once with the fixed link. A revoked or edited report stays as its owner left it.
    await client.query(
      `insert into app.research_reports (study_id, config, token, demo_seed_mark)
       values ($1, '{"hidden":[],"notes":{},"filters":{}}'::jsonb, $2, $3)
       on conflict (study_id) do nothing`,
      [NORTHWIND_ID, REPORT_TOKEN, seedMark('research_reports', NORTHWIND_ID)],
    );
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  }
}

/** Created live once. A stopped, edited or republished demo study is left exactly as it is. */
async function createStudy(client: Client, study: (typeof STUDIES)[number]) {
  const created = await client.query(
    `insert into app.research_studies (id, title, status, share_slug, blocks, settings, revision, version, created_by, published_at, demo_seed_mark)
     values ($1, $2, 'live', $3, $4::jsonb, '{}'::jsonb, 1, 1, $5, now(), $6)
     on conflict (id) do nothing returning id`,
    [study.id, study.title, study.slug, JSON.stringify(study.blocks), GUEST_ID, seedMark('research_studies', study.id)],
  );
  if (!created.rows.length) return;
  await client.query(
    `insert into app.research_study_versions (study_id, version, snapshot, published_by)
     values ($1, 1, $2::jsonb, $3)`,
    [study.id, JSON.stringify({ title: study.title, blocks: study.blocks }), GUEST_ID],
  );
}

/** Synthetic participants of publication 1, created once. */
async function seedAnswers(client: Client, study: (typeof STUDIES)[number]) {
  const published = await client.query('select 1 from app.research_study_versions where study_id = $1 and version = 1', [study.id]);
  if (!published.rows.length) return;
  for (const [i, sessionId] of study.sessions.entries()) {
    const tokenHash = seededTokenHash(study.id, i);
    const created = await client.query(
      `insert into analytics.research_sessions (id, study_id, version, token_hash, status, is_test, user_agent, viewport_w, viewport_h, started_at, finished_at)
       values ($1, $2, 1, $3, 'completed', false, $4, 390, 844, now() - ($5 || ' hours')::interval, now() - ($5 || ' hours')::interval + interval '3 minutes') on conflict (id) do nothing returning id`,
      [sessionId, study.id, tokenHash, i % 2 ? 'Demo Phone' : 'Demo Desktop', String(i + 1)],
    );
    if (!created.rows.length) continue;
    for (const block of study.blocks) {
      const value = demoAnswer(block.type, i);
      await client.query(
        `insert into analytics.research_responses (session_id, block_id, status, value, duration_ms)
         values ($1, $2, 'completed', $3::jsonb, $4)`,
        [sessionId, block.id, JSON.stringify(value), 1200 + i * 100],
      );
    }
  }
}
