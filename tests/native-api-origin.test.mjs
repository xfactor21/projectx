import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

// Phase 0 regression coverage for F-01/F-02: native shells (Tauri desktop,
// Capacitor phone) have no HTTP server, so a bare relative /api fetch can
// never reach the hosted API. The previous origin test only read
// src/services/vercel.ts, which already had the fix, while
// src/services/vercelDeploy.ts and src/services/github.ts shipped the bug.
// These tests (1) execute the real resolveApiUrl logic from
// src/services/apiOrigin.ts and (2) scan every source file under src/ so a
// bare /api fetch anywhere fails the suite.

const read = (p) => fs.readFileSync(p, 'utf8')

function loadResolveApiUrl() {
  const source = read('src/services/apiOrigin.ts')
  const match = source.match(/export function resolveApiUrl[\s\S]*?\n}/)
  assert.ok(match, 'resolveApiUrl must exist in src/services/apiOrigin.ts')
  const originMatch = source.match(/VITE_PROJECTX_API_ORIGIN \|\| '([^']+)'/)
  assert.ok(originMatch, 'HOSTED_API_ORIGIN default must exist in src/services/apiOrigin.ts')
  const js = match[0]
    .replace('export function resolveApiUrl', 'function resolveApiUrl')
    .replace(/: string/g, '')
    .replace(/: boolean/g, '')
  return new Function('HOSTED_API_ORIGIN', `${js}\nreturn resolveApiUrl`)(originMatch[1])
}

test('resolveApiUrl prefixes the hosted origin only in native shells', () => {
  const resolveApiUrl = loadResolveApiUrl()
  assert.equal(
    resolveApiUrl('/api/vercel-deploy', true),
    'https://projectx-tau-six.vercel.app/api/vercel-deploy',
  )
  assert.equal(
    resolveApiUrl('/api/provider-resources?provider=github', true),
    'https://projectx-tau-six.vercel.app/api/provider-resources?provider=github',
  )
  assert.equal(resolveApiUrl('/api/vercel-deploy', false), '/api/vercel-deploy')
  assert.equal(
    resolveApiUrl('/api/provider-resources?provider=github', false),
    '/api/provider-resources?provider=github',
  )
  assert.equal(
    resolveApiUrl('/api/vercel-deploy', true, 'https://example.test'),
    'https://example.test/api/vercel-deploy',
  )
})

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(full)
    return /\.(ts|tsx)$/.test(entry.name) ? [full] : []
  })
}

test('no source file fetches a bare relative /api path', () => {
  const offenders = []
  for (const file of sourceFiles('src')) {
    const text = read(file)
    if (/fetch\(\s*['"`]\/api\//.test(text)) offenders.push(file)
  }
  assert.deepEqual(offenders, [])
})

test('deploy and GitHub listing call the hosted API through apiUrl', () => {
  assert.match(read('src/services/vercelDeploy.ts'), /fetch\(apiUrl\('\/api\/vercel-deploy'\)/)
  assert.match(read('src/services/github.ts'), /fetch\(apiUrl\('\/api\/provider-resources\?provider=github'\)/)
  assert.match(read('src/services/vercel.ts'), /from '\.\/apiOrigin'/)
  assert.match(read('src/services/providerConnections.ts'), /from '\.\/apiOrigin'/)
})
