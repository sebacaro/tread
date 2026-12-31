-- Apply the whole file in one transaction; never apply automatically.
set local lock_timeout = '2s';
set local statement_timeout = '30s';

-- TOTP second factor, one optional row per admin. Additive and idempotent: the previous deployment
-- never reads this table, so it keeps working with the migration applied, and rolling back needs
-- no database change. An admin without a row (or with enabled_at null) signs in as before.
-- Secrets are AES-256-GCM ciphertext made by the app (key in MFA_ENCRYPTION_KEY, never in the
-- database); recovery codes are stored only as salted SHA-256 digests.
create table if not exists app.admin_mfa (
  admin_id uuid primary key references app.admins(id) on delete cascade,
  -- Active secret. Null until the first code of an enrollment is verified.
  secret_ciphertext text,
  enabled_at timestamptz,
  -- Last accepted 30-second time step: a code is accepted once, and never an older one.
  last_used_step bigint,
  -- "salt:digest" entries; one entry is removed when its code is used.
  recovery_hashes text[] not null default '{}',
  -- Secret of an enrollment (or re-enrollment) waiting for its first code; the active one stays valid meanwhile.
  pending_secret_ciphertext text,
  pending_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint admin_mfa_enabled_check check ((enabled_at is null) = (secret_ciphertext is null))
);

-- Second-step challenges that already opened a session. A challenge is signed by the app and carries
-- a random jti; the first correct code claims it with INSERT ... ON CONFLICT DO NOTHING, so it can
-- never be used again. Rows only need to outlive the challenge (5 minutes); each claim also deletes
-- the expired ones in the same statement, so the table stays a handful of rows.
create table if not exists app.admin_mfa_challenges (
  jti text primary key,
  admin_id uuid not null references app.admins(id) on delete cascade,
  expires_at timestamptz not null
);
create index if not exists admin_mfa_challenges_expires_idx on app.admin_mfa_challenges (expires_at);
