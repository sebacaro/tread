-- Phase 1: short DDL transaction after a backup; never apply automatically.
set local lock_timeout = '2s';
set local statement_timeout = '30s';

create table if not exists app.replay_invitations (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references app.projects(id) on delete cascade,
  created_by uuid references app.admins(id),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  key_version text not null,
  max_admissions integer not null default 30 check (max_admissions > 0),
  admitted_count integer not null default 0 check (admitted_count between 0 and max_admissions),
  bytes_budget bigint not null default 20971520 check (bytes_budget > 0),
  bytes_used bigint not null default 0 check (bytes_used >= 0),
  unique (id, project_id),
  check (expires_at > created_at)
);
create unique index if not exists replay_invitations_current_idx on app.replay_invitations(project_id) where revoked_at is null;
alter table analytics.sessions
  add column if not exists replay_invitation_id uuid,
  add column if not exists replay_invitation_reason text,
  add column if not exists session_credential_digest text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'sessions_replay_invitation_fk' and conrelid = 'analytics.sessions'::regclass) then
    alter table analytics.sessions add constraint sessions_replay_invitation_fk
      foreign key (replay_invitation_id, project_id) references app.replay_invitations(id, project_id) not valid;
  end if;
end $$;
-- Volume-dependent validation and index building live in the numbered phase files.

create or replace function analytics.require_session_possession(project uuid, session uuid, digest text, moderator boolean)
returns void language plpgsql as $$
declare stored_digest text;
begin
  select session_credential_digest into stored_digest from analytics.sessions
    where id=session and project_id=project for update;
  if not found or (not coalesce(moderator,false) and stored_digest is not null and stored_digest is distinct from digest) then
    raise exception 'session_credential_invalid' using errcode='insufficient_privilege';
  end if;
end;
$$;


-- Session -> project -> campaign; off still calls the unchanged 0023 function.
create or replace function analytics.admit_invited_replay(project uuid, session uuid, invitation uuid, rejection text, invitation_reason text, observe boolean)
returns void language plpgsql as $$
declare
  recording analytics.sessions%rowtype;
  campaign app.replay_invitations%rowtype;
  reason text := invitation_reason;
  reserved bigint;
  available bigint;
begin
  select * into recording from analytics.sessions where id=session and project_id=project for update;
  if not found or recording.replay_consented_at is not null or recording.replay_deleted_at is not null or recording.finished_at is not null then return; end if;
  perform 1 from app.projects where id=project for update;
  if invitation is not null then
    select * into campaign from app.replay_invitations where id=invitation and project_id=project for update;
    if not found then reason := 'invitation_invalid';
    elsif campaign.revoked_at is not null then reason := 'invitation_revoked';
    elsif campaign.expires_at <= now() then reason := 'invitation_expired';
    elsif campaign.admitted_count >= campaign.max_admissions then reason := 'invitation_uses_exhausted';
    else
      select coalesce(sum(greatest(0,replay_capacity_bytes-replay_bytes)),0) into reserved from analytics.sessions
        where replay_invitation_id=invitation and replay_deleted_at is null and replay_expires_at>now()
        and replay_reservation_expires_at>now() and finished_at is null
        and coalesce(study_progress->>'status','') not in ('completed','abandoned');
      available := campaign.bytes_budget-campaign.bytes_used-reserved;
      if available < 900000 then reason := 'invitation_bytes_exhausted'; end if;
    end if;
  elsif reason is null then reason := 'invitation_missing'; end if;
  update analytics.sessions set replay_invitation_reason=reason where id=session;
  perform analytics.admit_replay(project,session,case when observe then rejection else coalesce(rejection,reason) end);
  if not observe and reason is null then
    select * into recording from analytics.sessions where id=session;
    if recording.replay_consented_at is not null then
      update analytics.sessions set replay_invitation_id=invitation,
        replay_capacity_bytes=least(replay_capacity_bytes,available) where id=session;
      update app.replay_invitations set admitted_count=admitted_count+1 where id=invitation;
    end if;
  end if;
end;
$$;

-- Runs after 0023 has locked session/global/project and charged the upload.
create or replace function analytics.account_invited_replay() returns trigger language plpgsql as $$
declare
  invitation uuid;
  campaign app.replay_invitations%rowtype;
  reserved bigint;
begin
  select replay_invitation_id into invitation from analytics.sessions where id=new.session_id;
  if invitation is null then return new; end if;
  select * into campaign from app.replay_invitations where id=invitation for update;
  select coalesce(sum(greatest(0,replay_capacity_bytes-replay_bytes)),0) into reserved from analytics.sessions
    where replay_invitation_id=invitation and replay_deleted_at is null and replay_expires_at>now()
    and replay_reservation_expires_at>now() and finished_at is null
    and coalesce(study_progress->>'status','') not in ('completed','abandoned');
  if campaign.bytes_used+new.stored_bytes+reserved > campaign.bytes_budget then
    raise exception 'replay chunk rejected: campaign storage quota exceeded' using errcode='check_violation';
  end if;
  update app.replay_invitations set bytes_used=bytes_used+new.stored_bytes where id=invitation;
  return new;
end;
$$;
drop trigger if exists trg_replay_chunks_04_invitation on analytics.replay_chunks;
create trigger trg_replay_chunks_04_invitation before insert on analytics.replay_chunks
  for each row execute function analytics.account_invited_replay();
create or replace function analytics.release_invited_replay() returns trigger language plpgsql as $$
begin
  update app.replay_invitations set bytes_used=greatest(0,bytes_used-old.stored_bytes)
    where id=(select replay_invitation_id from analytics.sessions where id=old.session_id);
  return old;
end;
$$;
drop trigger if exists trg_replay_chunks_04_invitation_release on analytics.replay_chunks;
create trigger trg_replay_chunks_04_invitation_release after delete on analytics.replay_chunks
  for each row execute function analytics.release_invited_replay();

-- Cascaded chunk deletion cannot see the deleted session's campaign attribution.
create or replace function analytics.release_deleted_invited_session() returns trigger language plpgsql as $$
begin
  if old.replay_invitation_id is not null then
    perform 1 from app.replay_usage where id=true for update;
    perform 1 from app.projects where id=old.project_id for update;
    update app.replay_invitations set bytes_used=greatest(0,bytes_used-old.replay_bytes) where id=old.replay_invitation_id;
  end if;
  return old;
end;
$$;
drop trigger if exists trg_sessions_release_invitation on analytics.sessions;
create trigger trg_sessions_release_invitation before delete on analytics.sessions
  for each row execute function analytics.release_deleted_invited_session();

-- Panel operations serialize on project without locking sessions.
create or replace function app.manage_replay_invitation(project uuid, actor uuid, version text, action text)
returns setof app.replay_invitations language plpgsql as $$
begin
  if action not in ('copy','renew','revoke') then raise exception 'invalid invitation action'; end if;
  perform 1 from app.projects where id=project for update;
  if not found then return; end if;
  update app.replay_invitations set revoked_at=now() where project_id=project and revoked_at is null
    and (action in ('renew','revoke') or expires_at<=now());
  if action='revoke' then return; end if;
  if not exists (select 1 from app.replay_invitations where project_id=project and revoked_at is null) then
    insert into app.replay_invitations(project_id,created_by,key_version,expires_at)
      values(project,actor,version,now()+interval '30 days');
  end if;
  return query select * from app.replay_invitations where project_id=project and revoked_at is null;
end;
$$;
