import { sql } from 'drizzle-orm';
import { db } from '@/lib/db';

export const MAX_ANALYTICS_RETENTION_ROWS = 5000;
// Opt in to a retention period, then explicitly turn off dry-run to permit deletion.
export function analyticsRetentionDays(value = process.env.ANALYTICS_RETENTION_DAYS) {
  if (!value?.trim()) return null;
  const days = Number(value);
  if (!Number.isInteger(days) || days < 30 || days > 3650) throw new Error('ANALYTICS_RETENTION_DAYS must be an integer between 30 and 3650');
  return days;
}

export async function purgeExpiredAnalytics() {
  const days = analyticsRetentionDays();
  const dryRun = process.env.ANALYTICS_RETENTION_DRY_RUN !== 'false';
  if (days === null) return { enabled: false, dryRun: true, events: 0, cells: 0 };
  const candidates = sql`
    with eligible as (
      select s.id from analytics.sessions s join app.projects p on p.id = s.project_id
      where p.status = 'stopped' and s.finished_at < now() - ${days} * interval '1 day'
        and not exists (
          select 1 from app.research_studies r
          join app.research_study_versions v on v.study_id = r.id
          where r.status = 'live' and position(p.id::text in lower(v.snapshot::text)) > 0
        )
        and (exists (select 1 from analytics.events e where e.session_id = s.id and e.type = 'click')
          or exists (select 1 from analytics.mousemove_grid g where g.session_id = s.id))
      order by s.finished_at, s.id limit 1000
    ), event_rows as (
      -- Only clicks: the start, finish, scroll, abandon and recording events of a session stay.
      select e.id from analytics.events e join eligible s on s.id = e.session_id where e.type = 'click'
      limit ${MAX_ANALYTICS_RETENTION_ROWS / 2}
    ), grid_rows as (
      select g.ctid from analytics.mousemove_grid g join eligible s on s.id = g.session_id
      limit ${MAX_ANALYTICS_RETENTION_ROWS / 2}
    )`;
  const query = dryRun ? sql`${candidates}
    select (select count(*) from event_rows) as events, (select count(*) from grid_rows) as cells
  ` : sql`${candidates}, deleted_events as (
      delete from analytics.events e using event_rows r where e.id = r.id and e.type = 'click' returning 1
    ), deleted_grid as (
      delete from analytics.mousemove_grid g using grid_rows r where g.ctid = r.ctid returning 1
    ) select (select count(*) from deleted_events) as events, (select count(*) from deleted_grid) as cells
  `;
  // Neon HTTP batch is one transaction: settings cover the query and reset on commit/rollback.
  const results = await db.batch([
    db.execute(sql`set local statement_timeout = '2s'`),
    db.execute(sql`set local lock_timeout = '250ms'`),
    db.execute(query),
  ]);
  const result = { enabled: true, dryRun, events: Number(results[2].rows[0].events), cells: Number(results[2].rows[0].cells) };
  if (dryRun) console.info('[analytics retention] dry-run batch', result);
  return result;
}
