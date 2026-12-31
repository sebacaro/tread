-- Stored images whose reference is gone but whose object the store has not yet confirmed deleted.
-- A row is written before the reference changes and removed only after the deletion succeeds,
-- so a failed deletion is retried (by the daily retention route) instead of being forgotten.
create table if not exists app.storage_deletions (
  url text primary key,
  created_at timestamptz not null default now(),
  attempts integer not null default 0,
  last_failed_at timestamptz
);
