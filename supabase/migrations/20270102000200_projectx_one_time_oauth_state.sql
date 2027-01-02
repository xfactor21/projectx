-- One-time server-side OAuth state and PKCE verifier storage.
-- No client policies: only the API service role may create or consume state.
create table if not exists public.projectx_oauth_states (
  state_hash text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null check (provider in ('github', 'vercel')),
  redirect_uri text not null,
  encrypted_code_verifier text,
  expires_at timestamptz not null,
  created_at timestamptz not null default pg_catalog.now()
);

create index if not exists projectx_oauth_states_expiry_idx
  on public.projectx_oauth_states (expires_at);

alter table public.projectx_oauth_states enable row level security;
revoke all on table public.projectx_oauth_states from public, anon, authenticated;
grant all on table public.projectx_oauth_states to service_role;
