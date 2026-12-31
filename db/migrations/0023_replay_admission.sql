-- Apply the whole file in one transaction; never apply automatically.
set local lock_timeout = '2s';
set local statement_timeout = '30s';

-- Default stays compatible with the previous deployment during rollout and rollback.
alter table analytics.sessions
  add column if not exists replay_admission_enforced boolean not null default false,
  add column if not exists replay_capacity_bytes bigint,
  add column if not exists replay_reservation_expires_at timestamptz,
  add column if not exists replay_rejection text;
alter table analytics.sessions alter column replay_admission_enforced set default false;
create index if not exists sessions_replay_reservations_idx on analytics.sessions (project_id)
  where replay_capacity_bytes is not null and replay_deleted_at is null;

-- Lock order matches uploads: session, then project (no global counter is changed here).
create or replace function analytics.admit_replay(project uuid, session uuid, rejection text)
returns void language plpgsql as $$
declare
  recording analytics.sessions%rowtype;
  config app.projects%rowtype;
  reserved bigint;
  free_bytes bigint;
  capacity bigint;
begin
  select * into recording from analytics.sessions where id = session and project_id = project for update;
  if not found or recording.replay_consented_at is not null or recording.replay_deleted_at is not null or recording.finished_at is not null
    or recording.study_progress->>'status' in ('completed', 'abandoned') then return; end if;
  select * into config from app.projects where id = project for update;
  if not config.replay_enabled or config.status <> 'active' then rejection := 'replay_disabled'; end if;
  if rejection is null then
    select coalesce(sum(greatest(0, replay_capacity_bytes - replay_bytes)), 0) into reserved
      from analytics.sessions where project_id = project and id <> session
        and replay_deleted_at is null and replay_expires_at > now()
        and replay_reservation_expires_at > now() and finished_at is null
        and coalesce(study_progress->>'status', '') not in ('completed', 'abandoned');
    free_bytes := least(config.replay_storage_cap_mb, 50)::bigint * 1048576 - config.replay_bytes_used - reserved;
    -- Keep 25% of the project cap for recordings already in progress before rollout.
    capacity := least(20971520, free_bytes / 4,
      free_bytes - least(config.replay_storage_cap_mb, 50)::bigint * 1048576 / 4);
    -- A recording must fit at least one normal recorder chunk (900000 bytes).
    if capacity < 900000 then rejection := 'project_capacity_reserved'; end if;
  end if;
  update analytics.sessions set replay_rejection = rejection,
    replay_admission_enforced = true,
    replay_reservation_expires_at = case when rejection is null then now() + interval '10 minutes' else null end,
    replay_capacity_bytes = case when rejection is null then capacity else null end,
    replay_consented_at = case when rejection is null then now() else null end,
    replay_expires_at = case when rejection is null then now() + least(config.replay_retention_days, 14) * interval '1 day' else null end
    where id = session;
end;
$$;

create or replace function analytics.enforce_replay_consent() returns trigger
language plpgsql as $$
declare
  session_bytes bigint;
  session_chunks integer;
  enforce_budget boolean;
  capacity bigint;
  admission_enforced boolean;
begin
  select s.replay_bytes, s.replay_chunk_count, s.replay_budget_enforced, s.replay_capacity_bytes, s.replay_admission_enforced into session_bytes, session_chunks, enforce_budget, capacity, admission_enforced from analytics.sessions s
    where s.id = new.session_id
      and s.project_id = new.project_id
      and s.replay_consented_at is not null
      and s.replay_deleted_at is null
      and s.replay_expires_at > now()
      and (not s.replay_admission_enforced or s.replay_reservation_expires_at > now()
        or s.finished_at is not null or s.study_progress->>'status' in ('completed', 'abandoned'))
    for update;
  if not found then
    raise exception 'replay chunk rejected: session % has no recording consent', new.session_id
      using errcode = 'check_violation';
  end if;
  if (admission_enforced and capacity is null) or (capacity is not null and session_bytes + new.stored_bytes > capacity) then
    raise exception 'replay chunk rejected: session storage quota exceeded' using errcode = 'check_violation';
  end if;
  if enforce_budget and (new.seq >= 500 or session_chunks >= 500 or session_bytes + new.stored_bytes > 20971520) then
    raise exception 'replay chunk rejected: session storage quota exceeded' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create or replace function analytics.account_and_enforce_replay_quota() returns trigger
language plpgsql as $$
declare
  global_total bigint;
  global_cap bigint;
  project_used bigint;
  project_cap bigint;
  project_enabled boolean;
  reserved bigint;
  enforce_budget boolean;
begin
  select total_bytes, cap_bytes into global_total, global_cap
    from app.replay_usage where id = true for update;
  if global_total + new.stored_bytes > global_cap then
    raise exception 'replay chunk rejected: global storage quota exceeded (% + % > %)',
      global_total, new.stored_bytes, global_cap using errcode = 'check_violation';
  end if;

  select replay_budget_enforced into enforce_budget from analytics.sessions where id = new.session_id;
  select replay_bytes_used, replay_storage_cap_mb::bigint * 1048576,
      replay_enabled and status = 'active'
    into project_used, project_cap, project_enabled
    from app.projects where id = new.project_id for update;
  if not coalesce(project_enabled, false) then
    raise exception 'replay chunk rejected: project recording disabled'
      using errcode = 'check_violation';
  end if;
  select coalesce(sum(greatest(0, replay_capacity_bytes - replay_bytes)), 0) into reserved
    from analytics.sessions where project_id = new.project_id and id <> new.session_id
      and replay_deleted_at is null and replay_expires_at > now()
        and replay_reservation_expires_at > now() and finished_at is null
        and coalesce(study_progress->>'status', '') not in ('completed', 'abandoned');
  -- Legacy uploads must protect the same 50 MiB budget used to admit live reservations.
  if enforce_budget or reserved > 0 then project_cap := least(project_cap, 52428800); end if;
  if project_used + reserved + new.stored_bytes > project_cap then
    raise exception 'replay chunk rejected: project storage quota exceeded (% + % > %)',
      project_used, new.stored_bytes, project_cap using errcode = 'check_violation';
  end if;

  update app.replay_usage set total_bytes = total_bytes + new.stored_bytes where id = true;
  update app.projects set replay_bytes_used = replay_bytes_used + new.stored_bytes
    where id = new.project_id;
  update analytics.sessions
    set replay_chunk_count = replay_chunk_count + 1,
        replay_bytes = replay_bytes + new.stored_bytes,
        replay_reservation_expires_at = case when replay_capacity_bytes is not null and finished_at is null
          and coalesce(study_progress->>'status', '') not in ('completed', 'abandoned')
          then now() + interval '10 minutes' else replay_reservation_expires_at end
    where id = new.session_id;

  return new;
end;
$$;

-- Covers finishSession, markAbandoned and study-service transitions, including writes from the previous deployment.
create or replace function analytics.release_finished_replay_reservation() returns trigger
language plpgsql as $$
begin
  if new.finished_at is not null or new.study_progress->>'status' in ('completed', 'abandoned') then
    new.replay_reservation_expires_at := null;
  end if;
  return new;
end;
$$;
drop trigger if exists trg_sessions_release_replay_reservation on analytics.sessions;
create trigger trg_sessions_release_replay_reservation
  before update of finished_at, study_progress on analytics.sessions
  for each row execute function analytics.release_finished_replay_reservation();
