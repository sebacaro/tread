-- Folders of Investigación studies. Additive only.
create table if not exists app.research_folders (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 200),
  created_by uuid references app.admins(id),
  created_at timestamptz not null default now()
);
create unique index if not exists research_folders_name_key on app.research_folders (lower(btrim(name)));

-- Deleting a folder leaves its studies without one.
alter table app.research_studies
  add column if not exists folder_id uuid references app.research_folders(id) on delete set null;
