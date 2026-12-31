-- Apply the whole file in one transaction; settings must precede the DDL commands.
set local lock_timeout = '2s';
set local statement_timeout = '30s';

-- Idempotent; lifetime admission counters start at zero for existing sessions.
alter table analytics.sessions
  add column if not exists ingest_events bigint not null default 0,
  add column if not exists ingest_bytes bigint not null default 0,
  add column if not exists ingest_diagnostics bigint not null default 0,
  add column if not exists ingest_diagnostic_bytes bigint not null default 0;

create index if not exists events_session_retention_idx on analytics.events (session_id, id);
create index if not exists sessions_finished_retention_idx on analytics.sessions (finished_at, id)
  where finished_at is not null;
