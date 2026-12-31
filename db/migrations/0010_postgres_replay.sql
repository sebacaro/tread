-- New recordings commit their gzip payload and quota accounting together.
-- Existing Blob references and session expiration dates remain intact.
alter table analytics.replay_chunks
  alter column blob_pathname drop not null,
  add column payload bytea,
  add constraint replay_chunks_storage_check check (
    (payload is not null and blob_pathname is null and octet_length(payload) = stored_bytes)
    or (payload is null and blob_pathname is not null)
  );

alter table app.projects alter column replay_retention_days set default 14;
update app.projects set replay_retention_days = least(replay_retention_days, 14);
alter table app.replay_usage alter column cap_bytes set default 209715200;
update app.replay_usage set cap_bytes = least(cap_bytes, 209715200);

-- Match the event taxonomy already emitted by the recorder.
alter table analytics.events drop constraint events_type_check,
  add constraint events_type_check check (type in ('start','click','mousemove','scroll','finish','abandon','replay_error'));
