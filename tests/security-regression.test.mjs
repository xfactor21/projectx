import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'

const read = (path) => fs.readFileSync(path, 'utf8')

test('release version is v3.12 after Companion reliability repairs', () => {
  assert.equal(JSON.parse(read('package.json')).version, '3.1.2')
})

test('desktop Supabase sessions use protected persistence, not localStorage', () => {
  const source = read('src/services/supabase.ts')
  assert.match(source, /desktop\.saveSecureSession/)
  assert.match(source, /desktop\.loadSecureSession/)
  assert.match(source, /desktopSessionStore\(\)/)
  assert.match(source, /localStorage\.removeItem\(SESSION_KEY\)/)
})

test('Windows cloud sessions use native DPAPI rather than a PowerShell subprocess', () => {
  const source = read('src-tauri/src/secure_session.rs')
  const cargo = read('src-tauri/Cargo.toml')
  assert.match(source, /CryptProtectData/)
  assert.match(source, /CryptUnprotectData/)
  assert.match(source, /secure-session\.bin/)
  assert.doesNotMatch(source, /powershell\.exe/i)
  assert.match(cargo, /winapi/)
  assert.match(cargo, /dpapi/)
})

test('desktop cloud session restores before React mounts', () => {
  const source = read('src/main.tsx')
  const restore = source.indexOf('await bootstrapSecureSession()')
  const mount = source.indexOf("createRoot(document.getElementById('root')!)")
  assert.ok(restore >= 0)
  assert.ok(mount > restore)
})

test('Companion connection panel signs into cloud directly', () => {
  const source = read('src/ConnectionCenter.tsx')
  assert.match(source, /signInWithPassword/)
  assert.match(source, /connection-inline-auth/)
  assert.match(source, /projectx:supabase-session-changed/)
  assert.doesNotMatch(source, /Sign in to project\.X Cloud'\}<\/button>\s*\)\s*=>\s*\{\s*setTarget\(null\);\s*window\.dispatchEvent\(new CustomEvent\('projectx:open-utility'/)
})

test('native provider auth uses the stable production API', () => {
  const client = read('src/services/providerConnections.ts')
  const origin = read('src/services/apiOrigin.ts')
  const vercel = read('src/services/vercel.ts')
  const cors = read('api/_cors.ts')
  const connect = read('api/provider-connect.ts')
  assert.match(origin, /VITE_PROJECTX_API_ORIGIN/)
  assert.match(client, /from '\.\/apiOrigin'/)
  assert.doesNotMatch(origin, /projectx-tau-six\.vercel\.app/) // v3.11: never the paused web UI
  assert.doesNotMatch(origin, /projectx-git-develop-xfactor21s-projects\.vercel\.app/)
  assert.match(client, /apiFetch\('\/api\/provider-connect'/)
  assert.match(vercel, /apiFetch\('\/api\/vercel-projects'/)
  assert.match(cors, /Access-Control-Allow-Origin/)
  assert.match(cors, /tauri:\/\/localhost/)
  assert.match(connect, /requestOrigin\(request\)/)
})

test('ZIP extraction is guarded before Expand-Archive', () => {
  const source = read('src-tauri/src/imports.rs')
  assert.match(source, /validate_zip_archive\(zip_path\)\?;/)
  assert.match(source, /MAX_ZIP_EXTRACTED_BYTES/)
  assert.match(source, /Unsafe ZIP path segment/)
  assert.match(source, /compression ratio/)
})

test('Companion ZIP paths are passed explicitly to PowerShell', () => {
  const source = read('src-tauri/src/imports.rs')
  assert.match(source, /PROJECTX_ZIP_PATH/)
  assert.match(source, /PROJECTX_ZIP_DESTINATION/)
  assert.match(source, /\$env:PROJECTX_ZIP_PATH/)
  assert.doesNotMatch(source, /OpenRead\(\$args\[0\]\)/)
  assert.doesNotMatch(source, /Expand-Archive -LiteralPath \$args\[0\]/)
})

test('main is an artifact-producing release branch', () => {
  assert.match(read('.github/workflows/windows-desktop.yml'), /branches: \[main, develop\]/)
  assert.match(read('.github/workflows/android-companion.yml'), /- main\r?\n\s+- develop/)
})

test('orphan projectx gitlink is gone', () => {
  const indexed = execFileSync('git', ['ls-files', '-s', 'projectx'], { encoding: 'utf8' }).trim()
  assert.equal(indexed, '')
})


test('provider UX distinguishes disconnected, expired and unavailable states', () => {
  const client = read('src/services/providerConnections.ts')
  const center = read('src/ConnectionCenter.tsx')
  assert.match(client, /status: connected \? 'connected'/)
  assert.match(client, /'expired'/)
  assert.match(client, /'unavailable'/)
  assert.match(center, /authorization expired/)
  assert.match(center, /service unavailable/)
})

test('native Vercel deployment API uses production origin and native-safe CORS', () => {
  const origin = read('src/services/apiOrigin.ts')
  const deploy = read('src/services/vercelDeploy.ts')
  const github = read('src/services/github.ts')
  const api = read('api/vercel-projects.ts')
  assert.doesNotMatch(origin, /projectx-tau-six\.vercel\.app/) // v3.11: never the paused web UI
  assert.doesNotMatch(origin, /projectx-git-develop-xfactor21s-projects/)
  assert.match(deploy, /apiFetch\('\/api\/vercel-deploy'/)
  assert.match(github, /apiFetch\('\/api\/provider-resources\?provider=github'/)
  assert.match(api, /applyProviderCors/)
  assert.match(api, /\.\/_auth\.js/)
  assert.match(api, /\.\/_provider-store\.js/)
})


test('cloud reconciliation polls without forcing recurring inventory writes', () => {
  const sync = read('src/services/projectCloudSync.ts')
  const worker = read('src/CompanionDesktopWorker.tsx')
  assert.doesNotMatch(sync, /syncWindow/)
  assert.match(worker, /reconcileCloudProjectInventory/)
  assert.match(worker, /CLOUD_RECONCILE_MS = 15_000/)
  assert.match(worker, /if \(reconciled\.changed\) syncedInventory = ''/)
})

test('desktop connection status exposes cloud and local inventory separately', () => {
  const worker = read('src/CompanionDesktopWorker.tsx')
  const center = read('src/ConnectionCenter.tsx')
  assert.match(worker, /cloudProjectCount/)
  assert.match(worker, /localProjectCount/)
  assert.match(center, /Cloud projects/)
  assert.match(center, /Desktop records/)
})


test('project cards expose build runtime git and deployment as separate health facts', () => {
  const bar = read('src/ProjectStatusBar.tsx')
  assert.match(bar, />BUILD</)
  assert.match(bar, />RUNTIME</)
  assert.match(bar, />GIT</)
  assert.match(bar, />DEPLOY</)
  assert.match(bar, /Cloud\/remote record/)
})


test('v3.12 build identity matches app native and artifact metadata', () => {
  const version = read('src/version.ts')
  const tauri = read('src-tauri/tauri.conf.json')
  const cargo = read('src-tauri/Cargo.toml')
  const windows = read('.github/workflows/windows-desktop.yml')
  const android = read('.github/workflows/android-companion.yml')
  assert.match(version, /APP_VERSION = '3\.12'/)
  assert.match(version, /APP_SEMVER = '3\.1\.2'/)
  assert.match(tauri, /"version": "3\.1\.2"/)
  assert.match(cargo, /version = "3\.1\.2"/)
  assert.match(windows, /ProjectX-12\.26-v3\.12-companion-reliability/)
  assert.match(android, /PROJECTX_ANDROID_VERSION: 3\.1\.2/)
})


test('new project automation initializes Git when available without requiring Git for creation', () => {
  const source = read('src-tauri/src/imports.rs')
  assert.match(source, /Project files were created, but Git initialization failed/)
  assert.match(source, /init\.current_dir\(&destination\)\.args\(\["init"\]\)/)
  assert.match(source, /add\.current_dir\(&destination\)\.args\(\["add", "-A"\]\)/)
})

test('project intelligence identifies ambiguous duplicate and cloud-only records', () => {
  const source = read('src/ProjectIntelDock.tsx')
  assert.match(source, /Review possible duplicates/)
  assert.match(source, /Cloud-only record has no local source or repository provenance/)
})

test('embedded preview exposes viewport presets and copyable preview URL', () => {
  const source = read('src/EmbeddedPreview.tsx')
  assert.match(source, /Tablet preview/)
  assert.match(source, /Phone preview/)
  assert.match(source, /navigator\.clipboard\.writeText/)
})

test('Companion remote-action state changes require the device-bound transition RPC', () => {
  const migration = read('supabase/migrations/20270102000100_projectx_remote_action_transition_guards.sql')
  const service = read('src/services/companion.ts')
  const worker = read('src/CompanionDesktopWorker.tsx')
  const app = read('src/CompanionApp.tsx')
  assert.match(migration, /drop policy if exists "projectx_remote_actions_update_own"/)
  assert.match(migration, /revoke update on table public\.projectx_remote_actions from public, anon, authenticated/i)
  assert.match(migration, /security definer\s+set search_path = ''/i)
  assert.match(migration, /claimed_by_device_id = p_device_id/)
  assert.match(migration, /projectx_approve_remote_action[\s\S]*?security definer/i)
  assert.match(migration, /projectx_claim_remote_actions[\s\S]*?security definer/i)
  assert.match(migration, /revoke update on table public\.projectx_remote_actions from public, anon, authenticated/i)
  assert.match(service, /rpc\/projectx_transition_remote_action/)
  assert.doesNotMatch(service, /method: 'PATCH'/)
  assert.match(worker, /transitionRemoteAction\(action\.id, desktopDeviceId\(\)/)
  assert.match(app, /transitionRemoteAction\(action\.id, deviceId\(\)/)
  assert.doesNotMatch(app, /approveRemoteAction/)
  assert.match(worker, /approvalPrompt\(action\)/)
  assert.match(worker, /approveRemoteAction\(action\.id!, id\)/)
  assert.match(migration, /action\.target_device_id = p_approving_device_id/)
})

test('ZIP import and merge reject symlinks and reserve collision-free staging directories', () => {
  const importer = read('src-tauri/src/imports.rs')
  const artwork = read('src-tauri/src/artwork.rs')
  const main = read('src-tauri/src/main.rs')
  assert.match(importer, /file_type\.is_symlink\(\)/)
  assert.match(importer, /fn safe_merge_destination/)
  assert.match(importer, /canonical\.starts_with\(root\)/)
  assert.match(importer, /fn unique_operation_dir/)
  assert.match(importer, /TEMP_DIR_COUNTER/)
  assert.match(importer, /verify_extracted_tree/)
  assert.match(artwork, /if file_type\.is_symlink\(\)/)
  assert.match(main, /Refusing to copy symbolic link/)
})

test('OAuth state is one-time, server-stored and GitHub uses S256 PKCE', () => {
  const store = read('api/_provider-store.ts')
  const connect = read('api/provider-connect.ts')
  const callback = read('api/provider-callback.ts')
  const cors = read('api/_cors.ts')
  const migration = read('supabase/migrations/20270102000200_projectx_one_time_oauth_state.sql')
  assert.match(store, /createHash\('sha256'\)/)
  assert.match(store, /encrypted_code_verifier/)
  assert.match(store, /method: 'DELETE'/)
  assert.match(store, /rows\.length !== 1/)
  assert.match(connect, /code_challenge_method: 'S256'/)
  assert.match(connect, /codeChallenge/)
  assert.match(callback, /consumeProviderState/)
  assert.match(callback, /code_verifier: codeVerifier/)
  assert.match(callback, /request\.method !== 'GET'/)
  assert.match(migration, /enable row level security/)
  assert.match(migration, /revoke all on table public\.projectx_oauth_states from public, anon, authenticated/i)
  assert.match(migration, /grant all on table public\.projectx_oauth_states to service_role/i)
  assert.doesNotMatch(cors, /\^https:\/\/projectx-/)
  assert.doesNotMatch(cors, /x-forwarded-host/)
})
