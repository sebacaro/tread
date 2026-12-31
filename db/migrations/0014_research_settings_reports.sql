-- Study settings and reports of Investigación. Additive only.
-- Settings apply as soon as they are saved, apart from the published blocks.
alter table app.research_studies add column if not exists settings jsonb not null default '{}'::jsonb;

-- One report per study. `token` is the public link /r/{token}; null means not shared.
create table if not exists app.research_reports (
  study_id uuid primary key references app.research_studies(id) on delete cascade,
  config jsonb not null default '{}'::jsonb,
  token text unique,
  updated_at timestamptz not null default now()
);
