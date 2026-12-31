-- Cuota de lotes indexados; Blob se compensa si falla el insert.

alter table app.projects
  add column replay_enabled boolean not null default false,
  add column replay_sample_rate numeric(4,3) not null default 1
    check (replay_sample_rate between 0 and 1),
  add column replay_retention_days integer not null default 30
    check (replay_retention_days > 0),
  add column replay_masking jsonb not null default
    '{"maskAllInputs":true,"maskTextSelector":null,"blockSelector":null}',
  add column replay_storage_cap_mb integer not null default 200
    check (replay_storage_cap_mb > 0),
  add column replay_bytes_used bigint not null default 0;

alter table analytics.sessions
  add column replay_consented_at timestamptz,
  add column replay_chunk_count integer not null default 0,
  add column replay_bytes bigint not null default 0,
  add column replay_expires_at timestamptz,
  add column replay_deleted_at timestamptz;

-- Fila única: presupuesto global de Blob para grabaciones. cap_bytes vive acá
-- (no en una env var) porque el trigger de abajo lo necesita leer dentro de la
-- misma transacción que el insert/delete del lote. 500 MiB deja >50% del ~1GB
-- gratuito de Vercel Blob siempre libre para screenshots y margen de medición.
create table app.replay_usage (
  id boolean primary key default true check (id),
  total_bytes bigint not null default 0,
  cap_bytes bigint not null default 524288000
);
insert into app.replay_usage (id) values (true) on conflict (id) do nothing;

create table analytics.replay_chunks (
  id bigint generated always as identity primary key,
  session_id uuid not null references analytics.sessions(id) on delete cascade,
  project_id uuid not null references app.projects(id) on delete cascade,
  seq integer not null check (seq >= 0),
  first_ts timestamptz not null,
  last_ts timestamptz not null,
  event_count integer not null check (event_count > 0),
  raw_bytes integer not null check (raw_bytes > 0),
  stored_bytes integer not null check (stored_bytes > 0),
  has_full_snapshot boolean not null default false,
  blob_pathname text not null,
  sha256 bytea not null,
  created_at timestamptz not null default now(),
  unique (session_id, seq)
);
create index on analytics.replay_chunks (project_id, created_at);
create index on analytics.sessions (replay_expires_at)
  where replay_expires_at is not null and replay_deleted_at is null;

create function analytics.enforce_replay_consent() returns trigger
language plpgsql as $$
begin
  perform 1 from analytics.sessions s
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
  return new;
end;
$$;

create trigger trg_replay_chunks_01_consent
  before insert on analytics.replay_chunks
  for each row execute function analytics.enforce_replay_consent();

create function analytics.account_and_enforce_replay_quota() returns trigger
language plpgsql as $$
declare
  global_total bigint;
  global_cap bigint;
  project_used bigint;
  project_cap bigint;
  project_enabled boolean;
begin
  select total_bytes, cap_bytes into global_total, global_cap
    from app.replay_usage where id = true for update;
  if global_total + new.stored_bytes > global_cap then
    raise exception 'replay chunk rejected: global storage quota exceeded (% + % > %)',
      global_total, new.stored_bytes, global_cap using errcode = 'check_violation';
  end if;

  select replay_bytes_used, replay_storage_cap_mb::bigint * 1048576,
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

create trigger trg_replay_chunks_02_quota
  before insert on analytics.replay_chunks
  for each row execute function analytics.account_and_enforce_replay_quota();

create function analytics.release_replay_quota() returns trigger
language plpgsql as $$
begin
  update app.replay_usage set total_bytes = greatest(0, total_bytes - old.stored_bytes)
    where id = true;
  update app.projects set replay_bytes_used = greatest(0, replay_bytes_used - old.stored_bytes)
    where id = old.project_id;
  update analytics.sessions
    set replay_chunk_count = greatest(0, replay_chunk_count - 1),
        replay_bytes = greatest(0, replay_bytes - old.stored_bytes)
    where id = old.session_id;
  return old;
end;
$$;

create trigger trg_replay_chunks_03_release
  after delete on analytics.replay_chunks
  for each row execute function analytics.release_replay_quota();
