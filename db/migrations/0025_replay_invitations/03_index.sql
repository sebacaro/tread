-- Phase 3: autocommit only, NEVER inside BEGIN/COMMIT or a migration transaction.
set lock_timeout = '2s';
set statement_timeout = '30s';
create index concurrently if not exists sessions_replay_invitation_idx on analytics.sessions(replay_invitation_id);
reset lock_timeout;
reset statement_timeout;
