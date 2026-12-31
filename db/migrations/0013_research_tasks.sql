-- Prototype tasks: the A/B variant given to a participant and the clicks of an attempt. Additive only.
-- A row without a response is an attempt the person left.
create table if not exists analytics.research_tasks (
  session_id uuid not null references analytics.research_sessions(id) on delete cascade,
  block_id uuid not null,
  variant text check (variant in ('A','B')),
  clicks jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (session_id, block_id)
);
create index if not exists research_tasks_block_idx on analytics.research_tasks(block_id, variant);
