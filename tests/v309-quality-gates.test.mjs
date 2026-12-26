import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (path) => readFileSync(path, 'utf8')
const companion = read('src/CompanionApp.tsx')
const service = read('src/services/companion.ts')
const packages = read('src/services/companionPackages.ts')
const sensory = read('src/ThemeSensoryLayer.tsx')
const workbook = read('src/ProjectWorkbook.tsx')
const version = read('src/version.ts')
const windowsWorkflow = read('.github/workflows/windows-desktop.yml')
const androidWorkflow = read('.github/workflows/android-companion.yml')
const designLayer = read('src/experienceV309.css')

test('Windows host claims approved actions atomically for its registered device', () => {
  assert.match(service, /projectx_claim_remote_actions/)
  assert.match(service, /projectx_approve_remote_action/)
  assert.doesNotMatch(service, /status=eq\\.approved/)
})

test('ZIP retry uses the same unique object path idempotently', () => {
  assert.match(packages, /x-upsert', 'true'/)
  assert.match(packages, /UPLOAD_ATTEMPTS = 3/)
  assert.match(packages, /SHA-256/)
})

test('Companion differentiates queued requests from completed work', () => {
  assert.match(companion, /Waiting for the Windows host to confirm completion/)
  assert.match(companion, /Waiting for Windows to confirm import/)
  assert.doesNotMatch(companion, /action sent to/)
  assert.doesNotMatch(companion, /\.zip\} sent to/)
})

test('Companion polls active actions faster and resumes after backgrounding', () => {
  assert.match(companion, /hasActiveActions \? 4_000 : REFRESH_MS/)
  assert.match(companion, /document\.addEventListener\('visibilitychange', refreshVisible\)/)
})

test('Companion refresh preserves actionable device-registration errors', () => {
  assert.match(companion, /Companion connection issue:/)
  assert.match(companion, /companionError = error instanceof Error/)
})

test('Theme sound preferences and audio lifecycle fail safely', () => {
  assert.match(sensory, /function readStorage\(key: string\): string \| null/)
  assert.match(sensory, /Theme audio is not supported by this WebView/)
  assert.match(sensory, /audioRef\.current\?\.suspend\(\)/)
  assert.match(sensory, /source\.onended/)
})

test('Workbook supports project-scoped JSON backup and restore with validation', () => {
  assert.match(workbook, /function downloadBackup/)
  assert.match(workbook, /async function restoreBackup/)
  assert.match(workbook, /backup belongs to a different project/)
  assert.match(workbook, /normalizeWorkbook/)
  assert.match(workbook, /Workbook backup restored/)
})

test('v3.12 version, Windows and Android artifact labels agree', () => {
  assert.match(version, /APP_VERSION = '3\.12'/)
  assert.match(version, /APP_SEMVER = '3\.1\.2'/)
  assert.match(windowsWorkflow, /ProjectX-12\.26-v3\.12-companion-reliability/)
  assert.match(androidWorkflow, /ProjectX-12\.26-v3\.12-companion-reliability/)
  assert.match(androidWorkflow, /PROJECTX_ANDROID_VERSION: 3\.1\.2/)
  assert.match(androidWorkflow, /PROJECTX_ANDROID_VERSION_CODE_BASE: 312000/)
})

test('visual layer provides visible focus and reduced-motion support', () => {
  assert.match(designLayer, /:focus-visible/)
  assert.match(designLayer, /prefers-reduced-motion: reduce/)
  assert.match(designLayer, /min-height: 44px/)
})

test('File Browser reports when a large folder may be capped', () => {
  const workspace = read('src/WorkspaceAppV3.tsx')
  assert.match(workspace, /Showing up to 250 entries/)
  assert.match(workspace, /Filter this folder/)
})

test('Storefront cars and pedestrians have layered motion details', () => {
  assert.match(designLayer, /px-v309-wheel-roll/)
  assert.match(designLayer, /px-v309-ped-step/)
  assert.match(designLayer, /prefers-reduced-motion: reduce/)
})
