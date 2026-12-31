-- Apply the whole file in one transaction; settings must precede the DDL commands.
set local lock_timeout = '2s';
set local statement_timeout = '30s';

-- Rate limits, kept in Postgres instead of Redis. Same algorithm as before: a sliding window
-- estimated from two fixed windows, where the previous window counts in proportion to how much of
-- it still overlaps the sliding one. A refused request is not counted.
--
-- bucket is an HMAC-SHA256, computed by the app, of the limiter's prefix and the identifier (an
-- address, an email, an account or project id): no personal data is stored in clear.
-- A row is needed until the end of the window after its own, when it stops being "previous";
-- expires_at marks that moment. Every call that creates a row deletes up to 8 rows past it, so the
-- table follows the traffic of the last two windows and never waits on the daily cron, which only
-- clears what is left.
create table if not exists app.rate_limit_hits (
  bucket bytea not null check (octet_length(bucket) = 32),
  window_index bigint not null,
  hits integer not null default 0 check (hits >= 0),
  expires_at timestamptz not null,
  primary key (bucket, window_index)
);
create index if not exists rate_limit_hits_expires_idx on app.rate_limit_hits (expires_at);

-- One call per request. The current window's row is created if missing, then locked, so concurrent
-- calls for the same bucket run one after another: two requests cannot both take the last slot.
-- Database time is the only clock, so every app instance agrees on the windows.
create or replace function app.rate_limit_hit(p_bucket bytea, p_limit integer, p_window_ms bigint)
returns table (allowed boolean, remaining integer, reset_ms bigint)
language plpgsql as $$
declare
  now_ms bigint;
  idx bigint;
  previous_hits integer;
  current_hits integer;
  weighted integer;
  created integer;
begin
  if p_bucket is null or octet_length(p_bucket) <> 32 or p_limit is null or p_limit < 1
     or p_window_ms is null or p_window_ms < 1000 then
    raise exception 'invalid rate limit arguments';
  end if;
  now_ms := floor(extract(epoch from clock_timestamp()) * 1000)::bigint;
  idx := now_ms / p_window_ms;

  insert into app.rate_limit_hits (bucket, window_index, hits, expires_at)
    values (p_bucket, idx, 0, to_timestamp(((idx + 2) * p_window_ms) / 1000.0))
    on conflict (bucket, window_index) do nothing;
  get diagnostics created = row_count;
  if created = 1 then
    delete from app.rate_limit_hits h
    using (
      -- now() is stable, unlike clock_timestamp(), so this walks rate_limit_hits_expires_idx from the
      -- oldest row and stops at the first live one: the cost does not grow with the table.
      select e.bucket, e.window_index from app.rate_limit_hits e
      where e.expires_at < now()
      order by e.expires_at
      limit 8
      for update skip locked
    ) doomed
    where h.bucket = doomed.bucket and h.window_index = doomed.window_index;
  end if;
  select h.hits into current_hits from app.rate_limit_hits h
    where h.bucket = p_bucket and h.window_index = idx for update;
  select coalesce(max(h.hits), 0) into previous_hits from app.rate_limit_hits h
    where h.bucket = p_bucket and h.window_index = idx - 1;

  -- Rounded down like Upstash's sliding window: floor((1 - elapsed) * previous) + current.
  weighted := floor(previous_hits * (1 - (now_ms % p_window_ms)::double precision / p_window_ms))::integer + current_hits;
  if weighted >= p_limit then
    return query select false, 0, (idx + 1) * p_window_ms;
    return;
  end if;
  update app.rate_limit_hits h set hits = h.hits + 1
    where h.bucket = p_bucket and h.window_index = idx;
  return query select true, greatest(0, p_limit - weighted - 1), (idx + 1) * p_window_ms;
end;
$$;
