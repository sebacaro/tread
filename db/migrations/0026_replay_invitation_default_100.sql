-- Apply the whole file in one transaction; never apply automatically.
set local lock_timeout = '2s';
set local statement_timeout = '30s';

-- Default of 100 admissions per replay campaign (was 30 in 0025).
-- The check admitted_count between 0 and max_admissions stays valid because the limit only grows.
alter table app.replay_invitations alter column max_admissions set default 100;

update app.replay_invitations set max_admissions = 100
  where revoked_at is null and max_admissions < 100;
