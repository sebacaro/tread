-- Apply the whole file in one transaction; settings must precede the DDL commands.
set local lock_timeout = '2s';
set local statement_timeout = '30s';

-- Existing rows retain false; new rows get true. Reapplication must not reclassify sessions.
alter table analytics.sessions
  add column if not exists replay_budget_enforced boolean not null default false;
alter table analytics.sessions alter column replay_budget_enforced set default true;

-- Existing project settings remain available to pre-rollout recordings.
alter table app.projects alter column replay_storage_cap_mb set default 50;

create or replace function analytics.enforce_replay_consent() returns trigger
language plpgsql as $$
declare
  session_bytes bigint;
  session_chunks integer;
  enforce_budget boolean;
begin
  select s.replay_bytes, s.replay_chunk_count, s.replay_budget_enforced into session_bytes, session_chunks, enforce_budget from analytics.sessions s
    where s.id = new.session_id
      and s.project_id = new.project_id
      and s.replay_consented_at is not null
      and s.replay_deleted_at is null
      and s.replay_expires_at > now()
    for update;
  if not found then
    raise exception 'replay chunk rejected: session % has no recording consent', new.session_id
      using errcode = 'check_violation';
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
  enforce_budget boolean;
begin
  select total_bytes, cap_bytes into global_total, global_cap
    from app.replay_usage where id = true for update;
  if global_total + new.stored_bytes > global_cap then
    raise exception 'replay chunk rejected: global storage quota exceeded (% + % > %)',
      global_total, new.stored_bytes, global_cap using errcode = 'check_violation';
  end if;

  select replay_budget_enforced into enforce_budget from analytics.sessions where id = new.session_id;
  select replay_bytes_used, (case when enforce_budget then least(replay_storage_cap_mb, 50) else replay_storage_cap_mb end)::bigint * 1048576,
      replay_enabled and status = 'active'
    into project_used, project_cap, project_enabled
    from app.projects where id = new.project_id for update;
  if not coalesce(project_enabled, false) then
    raise exception 'replay chunk rejected: project recording disabled'
      using errcode = 'check_violation';
  end if;
  if project_used + new.stored_bytes > project_cap then
    raise exception 'replay chunk rejected: project storage quota exceeded (% + % > %)',
      project_used, new.stored_bytes, project_cap using errcode = 'check_violation';
  end if;

  update app.replay_usage set total_bytes = total_bytes + new.stored_bytes where id = true;
  update app.projects set replay_bytes_used = replay_bytes_used + new.stored_bytes
    where id = new.project_id;
  update analytics.sessions
    set replay_chunk_count = replay_chunk_count + 1,
        replay_bytes = replay_bytes + new.stored_bytes
    where id = new.session_id;

  return new;
end;
$$;
