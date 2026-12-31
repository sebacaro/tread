-- When a queued file becomes due for deletion. This migration first used it as an upload's hold
-- (a row with not_before an hour ahead); 0031 moved holds to app.storage_holds, and not_before now
-- only delays a candidate, such as a recording chunk waiting for the tracker's retry.
alter table app.storage_deletions add column if not exists not_before timestamptz not null default now();
create index if not exists storage_deletions_due_idx on app.storage_deletions (not_before);

-- The bytes of research images kept in Postgres, in one row. An upload locks the row to check the
-- cap, so two uploads cannot both see the same free space; a trigger keeps the count exact on
-- every insert, update and delete, including deletions that cascade from elsewhere.
lock table app.research_images in share row exclusive mode;
create table if not exists app.research_image_space (
  id boolean primary key default true check (id),
  used_bytes bigint not null default 0 check (used_bytes >= 0)
);
insert into app.research_image_space (id, used_bytes)
  select true, coalesce(sum(byte_size), 0) from app.research_images where storage = 'postgres'
  on conflict (id) do update set used_bytes = excluded.used_bytes;

create or replace function app.track_research_image_space() returns trigger
language plpgsql as $$
begin
  if tg_op in ('UPDATE', 'DELETE') and old.storage = 'postgres' then
    update app.research_image_space set used_bytes = used_bytes - old.byte_size where id;
  end if;
  if tg_op in ('INSERT', 'UPDATE') and new.storage = 'postgres' then
    update app.research_image_space set used_bytes = used_bytes + new.byte_size where id;
  end if;
  return null;
end;
$$;

drop trigger if exists research_image_space_track on app.research_images;
create trigger research_image_space_track
  after insert or update of byte_size, storage or delete on app.research_images
  for each row execute function app.track_research_image_space();
