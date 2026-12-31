-- Phase 2: independent transaction, after phase 1 commits. Reapplication is safe.
set local lock_timeout = '2s';
set local statement_timeout = '30s';
alter table analytics.sessions validate constraint sessions_replay_invitation_fk;
