create extension if not exists pgcrypto;

create schema if not exists app;
create schema if not exists analytics;

create table app.admins (
  id uuid primary key default gen_random_uuid(),
  email text unique not null,
  password_hash text not null,
  created_at timestamptz not null default now()
);

create table app.projects (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text unique not null,
  ingest_token text unique not null default encode(gen_random_bytes(24), 'hex'),
  allowed_origin text,
  created_by uuid references app.admins(id),
  created_at timestamptz not null default now()
);

create table app.task_steps (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references app.projects(id) on delete cascade,
  hotspot_id text not null,
  step_order int not null,
  label text
);

create table analytics.sessions (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references app.projects(id) on delete cascade,
  participant text,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  total_time_ms int,
  success boolean,
  user_agent text,
  viewport_w int,
  viewport_h int
);
create index on analytics.sessions (project_id, started_at);

create table analytics.events (
  id bigint generated always as identity primary key,
  session_id uuid not null references analytics.sessions(id) on delete cascade,
  project_id uuid not null references app.projects(id) on delete cascade,
  type text not null check (type in ('click','mousemove','scroll','finish')),
  hit_type text check (hit_type in ('hit','stray','miss')),
  hotspot_id text,
  x numeric,
  y numeric,
  scroll_depth numeric,
  screen text,
  ts timestamptz not null default now(),
  meta jsonb
);
create index on analytics.events (project_id, session_id, ts);
create index on analytics.events (project_id, type) where type = 'click';
