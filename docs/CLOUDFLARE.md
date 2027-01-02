# projectx-api on Cloudflare (Jan 1, 2027)

Vercel paused (402 on projectx-api-gray.vercel.app/privacy + /api/health).
This branch (`cloudflare-migration`, off `develop` c215509 = production API)
adds a Workers entry (`worker/index.ts`) adapting the existing `api/*.ts`
Node req/res handlers, plus `wrangler.jsonc` (static assets = vite `dist`,
`run_worker_first`). Preview: https://projectx-api.xfactorxai.workers.dev
(`/privacy`, `/api/health`). No custom domain yet.

## Env names (values never in git/chat)
Set on the Worker from Vercel (decryptable): SUPABASE_URL, VITE_SUPABASE_URL,
PROJECTX_API_ONLY, PROJECTX_API_ORIGIN (overridden to the workers.dev origin
for preview; must change again at custom-domain cutover).

BLOCKED — sensitive/write-only in Vercel, do NOT rotate casually:
PROJECTX_PROVIDER_ENCRYPTION_KEY, PROJECTX_OAUTH_STATE_SECRET.
Chris: paste the original values into the Worker secrets, or explicitly
approve rotation (provider-token decryption + in-flight OAuth states break).

Still missing (the 7 Chris pastes, unchanged by this migration):
SUPABASE_SERVICE_ROLE_KEY, VITE_SUPABASE_PUBLISHABLE_KEY (or
SUPABASE_ANON_KEY/VITE_SUPABASE_ANON_KEY), GITHUB_CLIENT_ID,
GITHUB_CLIENT_SECRET, VERCEL_CLIENT_ID, VERCEL_CLIENT_SECRET,
VERCEL_INTEGRATION_SLUG. Code also reads PLANETX_ANALYTICS_INGEST_KEY,
PROJECTX_ALLOWED_USER_IDS, VERCEL_API_TOKEN, VERCEL_TEAM_ID (legacy paths).

## Cutover checklist (Chris taps)
1. Paste the 2 sensitive PROJECTX secrets + 7 provider values into Worker.
2. Pick custom domain (proposed projectx-api.planet-x.co); update
   PROJECTX_API_ORIGIN, GitHub/Vercel OAuth redirect URIs, Supabase auth
   redirect allowlist, and Google branding privacy URL (was
   projectx-api-gray.vercel.app/privacy).
3. Verify /privacy, /api/health, provider connect/callback end-to-end.
Desktop v3.11 / companion branch untouched by this migration.
