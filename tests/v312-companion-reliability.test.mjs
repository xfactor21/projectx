import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = (path) => fs.readFileSync(path, 'utf8')

test('v3.12 version identity matches across desktop, Windows and Android', () => {
  const version = read('src/version.ts')
  assert.match(version, /APP_VERSION = '3\.12'/)
  assert.match(version, /APP_SEMVER = '3\.1\.2'/)
  assert.match(version, /BUILD_DATE_TAG = '12\.26'/)
  assert.match(version, /companion-reliability/)
  assert.equal(JSON.parse(read('package.json')).version, '3.1.2')
  assert.equal(JSON.parse(read('src-tauri/tauri.conf.json')).version, '3.1.2')
  assert.match(read('src-tauri/Cargo.toml'), /version = "3\.1\.2"/)
  assert.match(read('.github/workflows/windows-desktop.yml'), /ProjectX-12\.26-v3\.12-companion-reliability/)
  assert.match(read('.github/workflows/android-companion.yml'), /PROJECTX_ANDROID_VERSION: 3\.1\.2/)
  assert.match(read('.github/workflows/android-companion.yml'), /PROJECTX_ANDROID_VERSION_CODE_BASE: 312000/)
})

test('Companion uses device-bound approval and atomic Windows claims', () => {
  const service = read('src/services/companion.ts')
  const worker = read('src/CompanionDesktopWorker.tsx')
  const migration = read('supabase/migrations/20261226200136_projectx_atomic_companion_actions.sql')
  assert.match(service, /projectx_approve_remote_action/)
  assert.match(service, /projectx_claim_remote_actions/)
  assert.doesNotMatch(service, /status=eq\.approved/)
  assert.match(worker, /action.status !== 'running'/)
  assert.match(migration, /security invoker/i)
  assert.match(migration, /for update of action skip locked/i)
  assert.match(migration, /15 minutes/i)
  assert.match(migration, /grant execute on function public\.projectx_claim_remote_actions/)
})

test('ZIP imports approve only esbuild and clean failed staging folders', () => {
  const importer = read('src-tauri/src/imports.rs')
  assert.match(importer, /--allow-build=esbuild/)
  assert.match(importer, /fn install_arguments/)
  assert.match(importer, /projectx-import-staging-/)
  assert.match(importer, /fs::remove_dir_all\(&staging\)/)
  assert.match(importer, /pnpm_import_allows_only_esbuild_install_scripts/)
})

test('Windows LAN preview enumerates private addresses without an external route', () => {
  const preview = read('src-tauri/src/dev_preview.rs')
  const functionStart = preview.indexOf('fn local_ipv4_candidates')
  const windowsStart = preview.lastIndexOf('#[cfg(windows)]', functionStart)
  const windowsEnd = preview.indexOf('#[cfg(not(windows))]', functionStart)
  const windows = preview.slice(windowsStart, windowsEnd)
  assert.match(windows, /Get-NetIPConfiguration/)
  assert.match(windows, /HardwareInterface/)
  assert.doesNotMatch(windows, /8\.8\.8\.8/)
  assert.match(preview, /lan_urls_for_candidates/)
  assert.match(preview, /is_private_ipv4/)
  assert.match(preview, /local_preview_urls_use_each_private_adapter_without_an_internet_route/)
})
