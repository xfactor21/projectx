# ProjectX v3.12 — Forensic Audit Baseline

**Audit date:** 2027-01-02  
**Audited source ref:** `develop` at `c2894156c3554ada10e81289a700880ad65003e3`  
**Audit branch:** `feat/projectx-phase0-forensic-audit` (documentation capture only; no runtime changes yet)  
**Scope:** README/docs, package and TS config, Vite/Capacitor/Tauri config, CI workflows, all 13 API modules plus middleware, all 7 Supabase migrations, all 11 Rust source files, and all 20 `src/services/*` modules.

## Evidence boundary

This is a source inspection and CI-baseline report, not a claim that the application is defect-free. The attached roadmap's earlier asset/code inventory was manifest-level. The current audit has read the actual tracked source files listed above. Findings below are confirmed from the checked-in implementation unless explicitly labelled as a validation gap. No P0 issue was confirmed in this pass. P1/P2 items remain open and block the final zero-findings sign-off.

## Baseline commands and evidence

GitHub Actions push workflows on exact develop commit `c2894156c3554ada10e81289a700880ad65003e3`:

| Command / workflow step | Result | Evidence |
|---|---|---|
| `npm ci` | PASS | CI run 53303337377, verify-web |
| `npm run build` (`tsc -b && vite build`) | PASS | CI run 53303337377 |
| `npm run lint` (`oxlint`) | PASS WITH WARNING | 1 warning, 0 errors: `middleware.js:4:61` unnecessary escape |
| `npm test` | PASS | 99 tests, 99 pass, 0 fail, 0 skipped |
| `cargo test` (Windows) | PASS WITH WARNINGS | 13 passed, 0 failed; 3 dead-code warnings in `src-tauri/src/imports.rs:178-180` |
| Windows NSIS build | PASS | CI run 53303337386, installer uploaded |
| Android Companion build | PASS | CI run 53303337405, internal-test APK uploaded |
| `npx tsc --noEmit` | NOT RUN | CI currently runs `npm run build` / `tsc -b`, not this exact command |
| `npx oxlint` | NOT RUN | CI uses `npm run lint` |
| `cargo fmt --check` | NOT RUN | Not in current workflows |
| `cargo clippy --all-targets -- -D warnings` | NOT RUN | Not in current workflows |
| Playwright desktop/mobile E2E | NOT CONFIGURED | No Playwright config/dependency or E2E suite in tree |
| Asset budget / client env secret scanner | NOT IMPLEMENTED | No scripts or CI steps |

Additional CI warnings: Node `DEP0040` (punycode) and `DEP0169` (`url.parse()`) deprecations from tooling dependencies; GitHub Actions warns that pinned checkout/setup-node/upload-artifact actions target Node 20 and are being forced to Node 24. These are warnings, not test failures, and remain open.

### Baseline size metrics

- Tracked stylesheet count: **56**; total **391,659 bytes**.
- Tracked image files: **17**; total **13,271,848 bytes**.
- Runtime/public/resource image set: **14**; total **12,978,780 bytes** (includes duplicate `resources/logo.png` and `src/assets/brand/app-icon.png`, each 1,313,223 bytes).
- Vite output observed in CI: JS **457.40 kB** (gzip 130.83 kB); CSS **352.50 kB** (gzip 70.73 kB). Five emitted PNG assets range from 1,094.30 kB to 1,912.23 kB.
- JavaScript regression tests: **99**.
- Rust unit tests on Windows: **13**.
- Current CI has no bundle/asset-size budget, no env-prefix scanner, no Playwright viewport tests, no Rust fmt/clippy gate.

## Confirmed findings

### P1 — security / data-integrity

| ID | File and lines | Finding / reproduction | Required remediation |
|---|---|---|---|
| PX-AUD-001 | `api/_provider-store.ts:11-27`; `api/provider-connect.ts:8-25`; `api/provider-callback.ts:11-44` | OAuth state is an HMAC-signed payload with a random nonce, but the nonce is not persisted or consumed. A valid state remains reusable until expiry. Provider authorization does not implement PKCE. Callback URI is reconstructed from request headers rather than bound to a fixed configured redirect. Replaying a valid callback/state is not rejected by server-side one-time state. | Persist one-time state/nonce with expiry and atomic consume; bind provider, user, redirect URI and PKCE verifier; use constant-time signature verification; enforce exact configured callback origin; add replay/CSRF tests for both providers. |
| PX-AUD-002 | `api/_cors.ts:3-26,29-37` | CORS accepts any matching `projectx-*-xfactor21s-projects.vercel.app` preview origin, and `requestOrigin()` trusts `x-forwarded-host` / `x-forwarded-proto` when no configured origin is set. This expands the browser trust boundary and lets request metadata influence OAuth redirect construction. | Replace wildcard preview matching with an explicit origin allowlist; require a canonical configured API origin for OAuth; validate scheme/host and never derive callback URLs from untrusted request headers. |
| PX-AUD-003 | `supabase/migrations/20260821_projectx_companion.sql:49-56`; `supabase/migrations/20261226200136_projectx_atomic_companion_actions.sql:15-68`; `src/services/companion.ts:91-120` | RLS grants authenticated users unrestricted UPDATE on their own remote-action rows. The database trigger validates state transitions and immutable identity fields, but direct REST PATCH can bypass the device-bound approval RPC and can write action status/result fields. The client uses direct PATCH for cancel and the Windows worker uses it for running/result transitions. | Restrict direct UPDATE privileges/policies; move each permitted transition to narrowly scoped RPCs with caller/device binding, action ownership, host registration and expected-state checks; add SQL tests proving direct status mutation is denied. Preserve SELECT/INSERT user scoping. |
| PX-AUD-004 | `src-tauri/src/main.rs:221-249`; `src-tauri/src/artwork.rs:94-123`; `src-tauri/src/imports.rs:260-272,430-490` | Recursive traversal follows directory symlinks. `copy_tree` can copy outside an authorized root; artwork discovery can read image bytes through an in-root symlink to an external directory; ZIP merge constructs target destinations without canonical containment checks, so a symlinked target parent can redirect writes outside the authorized project. | Do not recurse through symlinks/reparse points; canonicalize every source and destination immediately before read/write; add a shared safe-child resolver; reject archive symlinks and verify resolved target remains beneath root; regression tests with symlink escape fixtures on Windows. |
| PX-AUD-005 | `src-tauri/src/imports.rs:178-180,184-215,250-258` | ZIP validation's PowerShell `Replace('\\\\','/')` searches for four consecutive backslashes rather than normalizing a single backslash, so backslash traversal forms are not normalized before segment validation. Extraction uses `Expand-Archive`; the declared extracted-size, entry-size and entry-count constants are unused, so the validator's effective limits are embedded literals rather than the Rust constants. | Normalize both separator forms correctly; reject drive, UNC, absolute, dot-segment, alternate-stream and malformed paths; apply declared limits as actual values; verify post-extraction canonical paths and actual expanded bytes; add malicious ZIP fixtures. |
| PX-AUD-006 | `src-tauri/src/imports.rs:261-270` | `temporary_extract()` names temp directories with second-resolution timestamps and deletes an existing same-name directory before extraction. Concurrent ZIP preview/merge requests within the same second can delete each other's extraction data. | Use collision-resistant per-operation directories with create-new semantics; never delete an unowned path; RAII cleanup; concurrency tests. |

### P2 — correctness, hardening, maintainability

| ID | File and lines | Finding / evidence | Required remediation |
|---|---|---|---|
| PX-AUD-007 | `api/analytics.ts:1-19` | Public POST endpoint forwards caller-controlled JSON to the analytics ingest function using a server-held key/OIDC identity; no inbound authentication, rate limit, request-size cap or upstream timeout is visible. This permits event spam/data poisoning and unbounded upstream work. | Add strict schema/size limits, abuse controls and timeout; use signed/anonymous ingestion policy with explicit abuse budget; sanitize upstream errors. |
| PX-AUD-008 | `api/health.ts:1-20` | API health response hardcodes version `3.11` while repository app is `3.12`. | Single source of version metadata and build-time injection. |
| PX-AUD-009 | `src-tauri/src/remote_packages.rs:55-108` | Package download accepts arbitrary HTTPS URLs and follows redirects via `curl --location`; destination protocol/host is not revalidated after redirects. | Use a bounded HTTP client with redirect policy; disallow HTTPS downgrade and private/link-local destinations unless explicitly required for the local host flow; validate final URL and content length. |
| PX-AUD-010 | `src-tauri/src/workspace_backup.rs:1-75`; `src/services/workspaceBackup.ts:1-174` | Workspace backup is plain JSON without an integrity checksum or authenticated encryption. The roadmap expects checksum verification and optional AES-256-GCM. | Add versioned .pxbackup envelope, checksum, optional authenticated encryption and round-trip/corruption tests; preserve schema-v1 JSON import compatibility. |
| PX-AUD-011 | `src-tauri/src/secure_session.rs:1-146` | Session protection is Windows DPAPI only; no macOS/Linux keychain backend exists. The app's declared target is Windows desktop, so this is a platform-scope gap rather than a Windows confidentiality defect. | Either formally scope desktop support to Windows or implement OS keychain backends before claiming cross-platform desktop support. |
| PX-AUD-012 | `capacitor.config.json:1-9` | Android WebView globally enables mixed content. This is broader than the minimum required for a local HTTP LAN preview. | Remove global mixed-content allowance or scope the local preview flow so remote HTTPS content cannot load insecure subresources. |
| PX-AUD-013 | `src-tauri/src/main.rs:145-151,922-936` | Several fallible/persistence and startup paths silently default or use `expect`; this makes corruption/process failures harder to diagnose and does not meet the requested typed-error / panic-reduction standard. | Replace production-path panic/default swallowing with typed, serializable errors and explicit recovery; retain test-only assertions. |
| PX-AUD-014 | `README.md:1-12, docs/api-deployment-v311.md:1-67` | README still describes v3.12 as unmerged on the old feature branch even though PR #15 is merged at `c2894156`; deployment guide still identifies API health as v3.11. | Reconcile release docs against develop/main, production API deployment and actual OAuth configuration. |
| PX-AUD-015 | `middleware.js:4`; `src-tauri/src/imports.rs:178-180`; CI logs | Baseline lint reports 1 warning; Rust test compile reports 3 dead-code warnings; Node/toolchain and Actions produce deprecation warnings. | Remove unnecessary regex escape; wire real ZIP limits; update deprecated tooling/actions after compatibility verification; make CI warning policy explicit. |
| PX-AUD-016 | `src/CompanionApp.tsx`, `src/CompanionDesktopWorker.tsx`, `src/services/companion.ts` | Companion action execution has no durable offline action queue/idempotency key or client retry state; the phone polls, but queue/reconnect durability and exactly-once effects are not demonstrated by existing tests. | Add durable UUID idempotency key, action transition RPC, retry/backoff and replay tests in Phase 4. |
| PX-AUD-017 | Repository inventory / CI | No Playwright configuration, E2E tests, asset budget script, client env secret-prefix scanner, or `docs/PHASE-LOG.md` exists. | Add enforceable CI gates in the appropriate phases; do not claim visual/contrast/device QA before actual runs. |

## Migration audit

All seven tracked SQL migrations were read. The six baseline migrations use RLS on the user-owned tables and generally scope policies to `auth.uid() = user_id`; the RLS optimization migration wraps auth.uid() in a scalar subquery. Provider-token storage is RLS-enabled with no client policies, intentionally server/service-role only. Trigger functions use `SECURITY INVOKER` and pin `search_path = ''`. The atomic-action functions are also `SECURITY INVOKER`, pin search_path and use `FOR UPDATE SKIP LOCKED` for claims. No confirmed cross-tenant row read was found in the migration text. PX-AUD-003 remains because the table-level UPDATE policy allows direct status mutations despite the RPC transition checks. No existing migration was modified during this audit.

## Rust source audit

All 11 files under `src-tauri/src/` were inspected: `main.rs`, `artwork.rs`, `dev_preview.rs`, `file_browser.rs`, `imports.rs`, `local_dev_url.rs`, `preview.rs`, `remote_packages.rs`, `secure_session.rs`, `system_tools.rs`, and `workspace_backup.rs`.

Windows-only native tests passed (13/13) on baseline. Source-level path/symlink, archive validation, temporary extraction, process and session findings are itemized above. The current CI does not run fmt or clippy, so those remain unverified.

## API source audit

All 13 files under `api/` and `middleware.js` were inspected: `_auth.ts`, `_cors.ts`, `_provider-store.ts`, `analytics.ts`, `health.ts`, `oauth-return.ts`, `provider-callback.ts`, `provider-connect.ts`, `provider-resources.ts`, `provider-status.ts`, `provider-token.ts`, `vercel-deploy.ts`, `vercel-projects.ts`, and middleware. Findings PX-AUD-001, 002, 007, 008 are the confirmed issues from this layer. API unit/integration tests are not present in the baseline.

## Client service audit

All 20 `src/services/*` modules were inspected, including API origin, Supabase auth/session, provider connections, companion action/package transfer, desktop bridge, GitHub/Vercel adapters, cloud sync, project storage, backups, settings, run tasks and analytics. The client env prefix scanner is absent. The direct REST PATCH path for remote-action transitions is covered by PX-AUD-003. No privileged Supabase service-role key was found in the client service source; browser config accepts only publishable/anon key and rejects recognizable service-role keys.

## Phase 0 disposition

- **P0 confirmed:** 0.
- **P1 open:** PX-AUD-001 through PX-AUD-006.
- **P2 open:** PX-AUD-007 through PX-AUD-017.
- **Phase 0 status:** IN PROGRESS — not accepted. The source-level audit and baseline capture are recorded; fixes, regression tests, fmt/clippy, and a warning-free clean verification pass remain required.
