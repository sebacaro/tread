-- Fail rather than silently merge existing accounts with the same Google identity.
create unique index admins_email_normalized_key on app.admins (lower(btrim(email)));

alter table app.admins
  add column role text not null default 'member'
    constraint admins_role_check check (role in ('owner', 'member')),
  add column is_active boolean not null default true;
