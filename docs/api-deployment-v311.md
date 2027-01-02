# project.X v3.11 — separate API deployment (required for GitHub/Vercel/Google)

## Root cause fixed in v3.11
Native builds defaulted their API origin to the hosted **web UI** deployment.
That deployment is paused while the web app is hidden, so every provider call
(GitHub/Vercel status, authorize, GitHub sign-in flow-through) hit a paused
503 → "service unavailable / Failed to fetch". Google buttons were also
hidden whenever a session already existed, and OAuth redirected to
`tauri://localhost` / `https://localhost` inside an embedded webview, which
Supabase does not allowlist and Google refuses.

v3.11 removes the default origin. Native builds only call an API origin
injected at build time (`VITE_PROJECTX_API_ORIGIN`); without it they say so
plainly instead of failing with a network error. **The web UI stays paused.**
The API runs as its own deployment from this same repo.

## Parent deploy steps (exact)
1. In Vercel, create a **new project** (suggested name `projectx-api`) from
   this repository/branch. Do not unpause the existing web project.
2. Set these environment variables on the new project (Production):
   - `PROJECTX_API_ONLY=1` (middleware 404s everything except `/api/*`)
   - `PROJECTX_API_ORIGIN=https://<new-project-domain>` (its own origin)
   - `SUPABASE_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`,
     `SUPABASE_SERVICE_ROLE_KEY`
   - `PROJECTX_OAUTH_STATE_SECRET`, `PROJECTX_PROVIDER_ENCRYPTION_KEY`
     (base64 32-byte key; reuse the existing values if provider connections
     were already stored, or users must re-authorize)
   - `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`
   - `VERCEL_CLIENT_ID`, `VERCEL_CLIENT_SECRET`, `VERCEL_INTEGRATION_SLUG`
   - Optional legacy: `VERCEL_API_TOKEN`, `VERCEL_TEAM_ID`,
     `PROJECTX_ALLOWED_USER_IDS`
3. Deploy. Verify `GET https://<new-project-domain>/api/health` returns
   `{"ok":true,"version":"3.11",...}` with the `configured` flags you expect,
   and that `/` returns 404.
4. Update provider callback registrations to the new origin:
   - GitHub App/OAuth callback: `https://<new-project-domain>/api/provider-callback`
   - Vercel Integration redirect: `https://<new-project-domain>/api/provider-callback`
5. In Supabase Auth → URL Configuration, add redirect URLs:
   - `https://<new-project-domain>/api/oauth-return` (native Google/GitHub)
   - Keep the web origin entry if/when the web UI returns.
   - Confirm Google and GitHub providers are enabled with valid client
     credentials (Google sign-in cannot work until this is true).
6. In GitHub repo Settings → Secrets and variables → Actions → **Variables**,
   set `PROJECTX_API_ORIGIN=https://<new-project-domain>`.
   Both release workflows now refuse non-PR packaging without it and inject
   it as `VITE_PROJECTX_API_ORIGIN` into the exe/APK builds.
7. Push the v3.11 branch / merge PR, let Windows + Android workflows build,
   download artifacts, upload to Drive, send Chris the links.

## How sign-in flows now
- Email/password: unchanged, works without the API.
- Google/GitHub on desktop + phone: opens the **system browser** →
  Supabase → `https://<api>/api/oauth-return` → `projectx://auth#…` deep
  link reopens the Android Companion signed in; on Windows the page shows a
  copyable return link to paste into the sign-in panel (no protocol handler
  is registered by the NSIS installer yet — paste is the honest fallback).
- GitHub sign-in still flows its provider token to `/api/provider-token`
  for in-app GitHub API access. Vercel authorization is the separate
  ConnectionCenter / Companion Settings step via `/api/provider-connect`.

## Known limits
- Until steps 1–6 are done, GitHub/Vercel authorization and browser
  Google/GitHub sign-in cannot succeed; v3.11 says exactly that in-app.
- Companion Vercel deploy works from a linked GitHub repo. ZIP upload goes
  to the Windows host for import (existing handoff); there is no direct
  ZIP-to-Vercel upload.
