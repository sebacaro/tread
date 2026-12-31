-- Research studies (Investigación): studies, publications, participant sessions and answers. Additive only.
create table if not exists app.research_studies (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  status text not null default 'draft' check (status in ('draft','live','stopped')),
  share_slug text not null unique default encode(gen_random_bytes(12), 'hex'),
  blocks jsonb not null default '[]'::jsonb,
  revision integer not null default 0,
  version integer not null default 0,
  created_by uuid references app.admins(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  published_at timestamptz,
  stopped_at timestamptz
);

-- Frozen copy of what participants of each publication saw.
create table if not exists app.research_study_versions (
  study_id uuid not null references app.research_studies(id) on delete cascade,
  version integer not null,
  snapshot jsonb not null,
  published_by uuid references app.admins(id),
  published_at timestamptz not null default now(),
  primary key (study_id, version)
);

create table if not exists analytics.research_sessions (
  id uuid primary key default gen_random_uuid(),
  study_id uuid not null references app.research_studies(id) on delete cascade,
  version integer not null,
  token_hash text not null,
  status text not null default 'in_progress' check (status in ('in_progress','completed')),
  is_test boolean not null default false,
  user_agent text,
  viewport_w integer,
  viewport_h integer,
  consented_at timestamptz not null default now(),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  foreign key (study_id, version) references app.research_study_versions(study_id, version) on delete cascade
);
create index if not exists research_sessions_study_idx on analytics.research_sessions(study_id, started_at, id);

create table if not exists analytics.research_responses (
  session_id uuid not null references analytics.research_sessions(id) on delete cascade,
  block_id uuid not null,
  status text not null check (status in ('completed','skipped')),
  value jsonb,
  duration_ms integer check (duration_ms >= 0),
  created_at timestamptz not null default now(),
  primary key (session_id, block_id)
);
