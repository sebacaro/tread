-- Images of first click and five second blocks. Additive only.
-- The bytes live in object storage when it is configured, otherwise in `data`.
create table if not exists app.research_images (
  name text primary key,
  study_id uuid references app.research_studies(id) on delete set null,
  content_type text not null check (content_type in ('image/png','image/jpeg','image/webp','image/gif')),
  byte_size integer not null check (byte_size > 0),
  storage text not null check (storage in ('object','postgres')),
  data bytea,
  created_at timestamptz not null default now(),
  check ((storage = 'postgres') = (data is not null))
);
