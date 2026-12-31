-- Roles owner, editor and viewer. Apply before deploying the code that reads them.
-- 'member' stays allowed: an earlier Tread version still writes it until this one is live.
-- The check is only widened, in one statement, so no row is ever left unchecked.
alter table app.admins
  drop constraint admins_role_check,
  add constraint admins_role_check check (role in ('owner', 'member', 'editor', 'viewer'));

alter table app.admins alter column role set default 'viewer';

-- Nobody gains or loses access: a member could do everything but manage accounts, which is an editor.
-- Existing owners stay owners.
update app.admins set role = 'editor' where is_active and role = 'member';

-- At least one active owner, whatever writes the table: the app, a script or a console.
create or replace function app.keep_one_owner() returns trigger language plpgsql as $$
begin
  if old.role = 'owner' and old.is_active then
    if tg_op = 'DELETE' or new.role <> 'owner' or not new.is_active then
      -- Two owners removing each other queue here, and the second one sees the first.
      perform pg_advisory_xact_lock(hashtextextended('app.admins:owners', 0));
      if not exists (select 1 from app.admins where role = 'owner' and is_active and id <> old.id) then
        raise exception 'last_owner';
      end if;
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

create or replace trigger admins_keep_one_owner
  before update or delete on app.admins
  for each row execute function app.keep_one_owner();
