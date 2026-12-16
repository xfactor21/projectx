import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = (path) => fs.readFileSync(path, 'utf8')

test('v3.11 version identity matches across desktop, companion and workflows', () => {
  assert.match(read('src/version.ts'), /APP_VERSION = '3\.11'/)
  assert.match(read('src/version.ts'), /APP_SEMVER = '3\.1\.1'/)
  assert.equal(JSON.parse(read('package.json')).version, '3.1.1')
  assert.equal(JSON.parse(read('src-tauri/tauri.conf.json')).version, '3.1.1')
  assert.match(read('src-tauri/Cargo.toml'), /version = "3\.1\.1"/)
  assert.match(read('.github/workflows/windows-desktop.yml'), /v3\.11/)
  assert.match(read('.github/workflows/android-companion.yml'), /v3\.11/)
  assert.match(read('.github/workflows/android-companion.yml'), /PROJECTX_ANDROID_VERSION: 3\.1\.1/)
})

test('API origin is build-configured, never the paused web UI, with clear errors', () => {
  const origin = read('src/services/apiOrigin.ts')
  assert.doesNotMatch(origin, /projectx-tau-six/)
  assert.match(origin, /VITE_PROJECTX_API_ORIGIN/)
  assert.match(origin, /API_NOT_CONFIGURED_MESSAGE/)
  assert.match(origin, /paused deployment/)
  assert.match(read('.github/workflows/windows-desktop.yml'), /vars\.PROJECTX_API_ORIGIN/)
  assert.match(read('.github/workflows/android-companion.yml'), /vars\.PROJECTX_API_ORIGIN/)
  assert.match(read('docs/api-deployment-v311.md'), /PROJECTX_API_ONLY=1/)
  assert.match(read('middleware.js'), /PROJECTX_API_ONLY/)
  assert.match(read('api/health.ts'), /projectx-api/)
})

test('Google/GitHub sign-in is visible signed-in and returns via browser + deep link/paste', () => {
  const center = read('src/ConnectionCenter.tsx')
  assert.match(center, /Continue with Google/)
  assert.match(center, /Switch account|switch account/)
  assert.match(center, /completeOAuthFromUrl/)
  const supabase = read('src/services/supabase.ts')
  assert.match(supabase, /\/api\/oauth-return/)
  assert.match(supabase, /openHostedLink\(url\)/)
  assert.doesNotMatch(supabase, /tauri:\/\/localhost on Windows/)
  assert.match(read('api/oauth-return.ts'), /projectx:\/\/auth/)
  assert.match(read('src/main.tsx'), /appUrlOpen/)
  assert.match(read('.github/workflows/android-companion.yml'), /android:scheme="projectx"/)
  const companion = read('src/CompanionApp.tsx')
  assert.match(companion, /SWITCH ACCOUNT/)
  assert.match(companion, /Continue with Google/)
})

test('companion has Vercel authorize/manage/deploy and ZIP handoff', () => {
  const companion = read('src/CompanionApp.tsx')
  assert.match(companion, /Authorize Vercel/)
  assert.match(companion, /fetchVercelDeployments/)
  assert.match(companion, /deployGitHubProject/)
  assert.match(companion, /Send project ZIP/)
})

test('phone run success auto-opens and shows a clickable URL', () => {
  const companion = read('src/CompanionApp.tsx')
  assert.match(companion, /void safeOpen\(url\)/)
  assert.match(companion, /companion-result-url/)
  assert.match(companion, /companion-preview-url/)
})

test('activity history is collapsed cards that expand, newest open', () => {
  assert.match(read('src/WorkspaceAppV3.tsx'), /activity-card/)
  assert.match(read('src/WorkspaceAppV3.tsx'), /expandedActivity===null&&index===0/)
  assert.match(read('src/CompanionApp.tsx'), /companion-activity-head/)
  assert.match(read('src/CompanionApp.tsx'), /expandedActivity === null && index === 0/)
})

test('project details: favorite, rename pen, thumbnail, delete-vs-archive popup', () => {
  const ws = read('src/WorkspaceAppV3.tsx')
  assert.match(ws, /Add to Favorites/)
  assert.match(ws, /toggleFavorite/)
  assert.match(ws, /Rename project/)
  assert.match(ws, /Project \+ folder/)
  assert.match(ws, /Set thumbnail/)
  assert.match(ws, /Archive or delete/)
  assert.match(ws, /thumbnail and name are kept in Archive/)
  assert.match(ws, /Also delete the folder/)
  assert.match(ws, /Restore from Archive/)
  const rust = read('src-tauri/src/main.rs')
  assert.match(rust, /fn rename_project_folder/)
  assert.match(rust, /fn delete_project_folder/)
  assert.match(rust, /Refusing to delete/)
})
