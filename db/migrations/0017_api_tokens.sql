-- Revocable read tokens for the MCP server. Additive only. Only the SHA-256 of a token is kept.
create table if not exists app.api_tokens (
  id uuid primary key default gen_random_uuid(),
  admin_id uuid not null references app.admins(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 100),
  role text not null check (role in ('owner', 'editor', 'viewer')),
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
