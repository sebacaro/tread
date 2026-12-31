-- One rule for every stored file (screenshots, research images, recording objects) and every row
-- that points at one. A database step and a storage step must never interleave with a deletion.
--
-- A file's queue entry (app.storage_deletions) only ever moves forward:
--   candidate  maybe no reference left; a new reference takes the file back (the entry goes)
--   doomed     claimed for deletion: from here on no reference and no upload is accepted, even
--              if a store call fails or its answer is lost, until the store confirms
--   deleted    the store confirmed; kept a week so a late reference is still refused
-- Nothing moves an entry back, so no failure, retry or late worker can let a reference reach a
-- file that may be gone.
--
-- 1. A file is written only under an upload hold (app.storage_holds): one per file, owned by the
--    upload that took it (token). A second upload of the same file is refused while the first holds it.
-- 2. Saving a reference takes the file's lock, fails for a doomed or deleted file, and otherwise
--    removes a candidate entry and the hold (the only upload holding the file is the one saving).
-- 3. Dropping a reference (update, delete or cascade) makes the file a candidate in the same
--    statement.
-- 4. A candidate is doomed only under the same lock, when it is due, no upload holds it and
--    nothing points at it. Only then is the store asked to delete it.
--
-- Rules 2 and 3 run in triggers on every table that holds a reference, so no code path skips them.

-- What a file is: a recording object (deleted with the recordings' credentials) or any other file.
alter table app.storage_deletions add column if not exists kind text;
-- Entries queued before this column: recording objects are object keys or old Blob pathnames and
-- URLs under replay/<project>/<session>/; anything else is a screenshot or research image.
update app.storage_deletions set kind = case
  when url like 'object:%' or url ~* '(^|/)replay/[0-9a-f-]{36}/[0-9a-f-]{36}/' then 'replay' else 'file' end
  where kind is null;
alter table app.storage_deletions alter column kind set default 'file';
alter table app.storage_deletions alter column kind set not null;
alter table app.storage_deletions add column if not exists doomed_at timestamptz;
alter table app.storage_deletions add column if not exists deleted_at timestamptz;

create table if not exists app.storage_holds (
  url text primary key,
  token uuid not null,
  kind text not null default 'file',
  expires_at timestamptz not null
);
create index if not exists storage_holds_expiry_idx on app.storage_holds (expires_at);

-- queue_files gains its kind and delay below; an older one-argument form would be ambiguous.
drop function if exists app.queue_files(text[]);

create or replace function app.file_lock(target text) returns void
language sql as $$ select pg_advisory_xact_lock(hashtextextended('tread:file:' || target, 0)) $$;

-- Rule 2.
create or replace function app.use_files(targets text[]) returns void
language plpgsql as $$
declare target text;
begin
  for target in select distinct t from unnest(targets) as t where t is not null order by 1 loop
    perform app.file_lock(target);
    if exists (select 1 from app.storage_deletions d
               where d.url = target and (d.doomed_at is not null or d.deleted_at is not null)) then
      raise exception 'storage_file_deleted' using errcode = 'TR001';
    end if;
    delete from app.storage_deletions where url = target;
    delete from app.storage_holds where url = target;
  end loop;
end;
$$;

-- Rule 3. A doomed or deleted entry stays as it is; the earlier due time is kept.
create or replace function app.queue_files(targets text[], file_kind text default 'file', delay interval default '0') returns void
language sql as $$
  insert into app.storage_deletions (url, kind, not_before)
  select distinct t, file_kind, now() + delay from unnest(targets) as t where t is not null
  on conflict (url) do update set not_before = least(app.storage_deletions.not_before, excluded.not_before)
  where app.storage_deletions.doomed_at is null and app.storage_deletions.deleted_at is null
$$;

-- Rule 1. Returns the new hold's token, or null: the file is doomed or deleted, or another upload
-- holds it. A hold past its expiry belonged to an upload that stopped; it is taken over.
create or replace function app.hold_file(target text, file_kind text, ttl interval) returns uuid
language plpgsql as $$
declare held uuid;
begin
  perform app.file_lock(target);
  if exists (select 1 from app.storage_deletions d
             where d.url = target and (d.doomed_at is not null or d.deleted_at is not null)) then
    return null;
  end if;
  insert into app.storage_holds (url, token, kind, expires_at) values (target, gen_random_uuid(), file_kind, now() + ttl)
  on conflict (url) do update set token = excluded.token, kind = excluded.kind, expires_at = excluded.expires_at
    where app.storage_holds.expires_at <= now()
  returning token into held;
  return held;
end;
$$;

-- The same for a recording object, only while the session's recording is not withdrawn. The
-- session row is locked first, so a withdrawal either sees this hold or refuses it.
create or replace function app.hold_replay_file(target text, project uuid, session uuid, ttl interval) returns uuid
language plpgsql as $$
begin
  perform 1 from analytics.sessions where id = session and project_id = project and replay_deleted_at is null for share;
  if not found then return null; end if;
  return app.hold_file(target, 'replay', ttl);
end;
$$;

-- An upload that ends without saving its reference drops its own hold (never another upload's)
-- and leaves the file a candidate, due after delay. A hold already gone was swept (and its file
-- queued) or taken over by a later upload, which now answers for the file.
create or replace function app.drop_hold(target text, held uuid, file_kind text, delay interval) returns void
language plpgsql as $$
begin
  perform app.file_lock(target);
  delete from app.storage_holds where url = target and token = held;
  if found then perform app.queue_files(array[target], file_kind, delay); end if;
end;
$$;

-- Holds past their expiry: their uploads stopped. Their files become candidates (a claim keeps
-- one that is in use). Rows another statement has locked wait for the next run.
create or replace function app.sweep_holds(max_rows integer) returns integer
language plpgsql as $$
declare swept integer := 0; gone record;
begin
  for gone in delete from app.storage_holds where url in (
      select url from app.storage_holds where expires_at <= now() for update skip locked limit max_rows)
    returning url, kind loop
    perform app.queue_files(array[gone.url], gone.kind);
    swept := swept + 1;
  end loop;
  return swept;
end;
$$;

-- Research images are named in study blocks (at any depth under a block's config), as a study's
-- logo, and in published snapshots.
create or replace function app.study_files(blocks jsonb, logo text) returns text[]
language sql immutable as $$
  select coalesce(array_agg(distinct '/api/screenshots/' || name), '{}') from (
    select image #>> '{}' as name from jsonb_path_query(coalesce(blocks, '[]'::jsonb), '$[*].config.**.image') as image
    union select logo
  ) found where name is not null and name <> ''
$$;

create or replace function app.file_in_use(target text) returns boolean
language sql stable as $$
  select exists (select 1 from app.projects where screenshot_url = target)
    or exists (select 1 from app.screen_screenshots where url = target)
    or exists (select 1 from analytics.replay_chunks where blob_pathname = target)
    or exists (select 1 from app.research_studies s where target = any(app.study_files(s.blocks, s.settings->>'logo')))
    or exists (select 1 from app.research_study_versions v where target = any(app.study_files(v.snapshot->'blocks', null)))
$$;

-- Rule 4. Never waits: a lock another statement holds answers busy. Returns
--   doomed   delete it from the store now (also after an earlier claim whose delete failed)
--   in_use   something points at it: the entry is removed and the file kept
--   held     an upload holds it;   pending  not due yet;   busy  locked elsewhere
--   gone     nothing queued, or already deleted
create or replace function app.claim_file(target text) returns text
language plpgsql as $$
declare entry app.storage_deletions;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('tread:file:' || target, 0)) then return 'busy'; end if;
  select * into entry from app.storage_deletions where url = target for update skip locked;
  if not found then
    return case when exists (select 1 from app.storage_deletions where url = target) then 'busy' else 'gone' end;
  end if;
  if entry.deleted_at is not null then return 'gone'; end if;
  if entry.doomed_at is not null then return 'doomed'; end if;
  if entry.not_before > now() then return 'pending'; end if;
  if exists (select 1 from app.storage_holds where url = target and expires_at > now()) then return 'held'; end if;
  if app.file_in_use(target) then
    delete from app.storage_deletions where url = target;
    return 'in_use';
  end if;
  update app.storage_deletions set doomed_at = now() where url = target;
  return 'doomed';
end;
$$;

-- Every recording object of one session still to delete. pattern matches the object's key
-- (replay/<project>/<session>/), old Blob pathnames included. Held ones become due now too.
create or replace function app.session_replay_files(pattern text) returns setof text
language plpgsql as $$
begin
  perform app.queue_files(array(select url from app.storage_holds where kind = 'replay' and url ilike pattern), 'replay');
  update app.storage_deletions set not_before = now()
    where kind = 'replay' and url ilike pattern and doomed_at is null and deleted_at is null and not_before > now();
  return query select url from app.storage_deletions where kind = 'replay' and url ilike pattern and deleted_at is null order by url;
end;
$$;

-- Rules 2 and 3 for a column that names one file. Arguments: the column, a prefix that turns its
-- value into the queue's name for the file, and the file's kind.
create or replace function app.track_file_reference() returns trigger
language plpgsql as $$
declare added text; dropped text;
begin
  if tg_op <> 'DELETE' then added := tg_argv[1] || (to_jsonb(new) ->> tg_argv[0]); end if;
  if tg_op <> 'INSERT' then dropped := tg_argv[1] || (to_jsonb(old) ->> tg_argv[0]); end if;
  if added is distinct from dropped then
    perform app.use_files(array[added]);
    perform app.queue_files(array[dropped], tg_argv[2]);
  end if;
  return null;
end;
$$;

drop trigger if exists files_track on app.projects;
create trigger files_track after insert or update of screenshot_url or delete on app.projects
  for each row execute function app.track_file_reference('screenshot_url', '', 'file');
drop trigger if exists files_track on app.screen_screenshots;
create trigger files_track after insert or update of url or delete on app.screen_screenshots
  for each row execute function app.track_file_reference('url', '', 'file');
drop trigger if exists files_track on analytics.replay_chunks;
create trigger files_track after insert or update of blob_pathname or delete on analytics.replay_chunks
  for each row execute function app.track_file_reference('blob_pathname', '', 'replay');

-- A research image's row registers the file (releasing its hold). When its study goes, the
-- foreign key clears study_id and the image is queued, whoever still shows it.
create or replace function app.track_research_image() returns trigger
language plpgsql as $$
begin
  if tg_op = 'INSERT' then perform app.use_files(array['/api/screenshots/' || new.name]);
  elsif new.study_id is null and old.study_id is not null then perform app.queue_files(array['/api/screenshots/' || new.name]);
  end if;
  return null;
end;
$$;
drop trigger if exists files_track on app.research_images;
create trigger files_track after insert or update of study_id on app.research_images
  for each row execute function app.track_research_image();

create or replace function app.track_study_files() returns trigger
language plpgsql as $$
declare before_files text[] := '{}'; after_files text[] := '{}';
begin
  if tg_table_name = 'research_studies' then
    if tg_op <> 'DELETE' then after_files := app.study_files(new.blocks, new.settings->>'logo'); end if;
    if tg_op <> 'INSERT' then before_files := app.study_files(old.blocks, old.settings->>'logo'); end if;
  else
    if tg_op <> 'DELETE' then after_files := app.study_files(new.snapshot->'blocks', null); end if;
    if tg_op <> 'INSERT' then before_files := app.study_files(old.snapshot->'blocks', null); end if;
  end if;
  perform app.use_files(array(select unnest(after_files) except select unnest(before_files)));
  perform app.queue_files(array(select unnest(before_files) except select unnest(after_files)));
  return null;
end;
$$;
drop trigger if exists files_track on app.research_studies;
create trigger files_track after insert or update of blocks, settings or delete on app.research_studies
  for each row execute function app.track_study_files();
drop trigger if exists files_track on app.research_study_versions;
create trigger files_track after insert or update of snapshot or delete on app.research_study_versions
  for each row execute function app.track_study_files();
