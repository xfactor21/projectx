import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = (path) => fs.readFileSync(path, 'utf8')

test('email, Google and GitHub identity sign-in all exist', () => {
  const supabase = read('src/services/supabase.ts')
  assert.match(supabase, /signInWithPassword/)
  assert.match(supabase, /OAuthIdentityProvider = 'google' \| 'github'/)
  assert.match(supabase, /\/auth\/v1\/authorize/)
  assert.match(supabase, /completeOAuthRedirect/)
  const center = read('src/ConnectionCenter.tsx')
  assert.match(center, /Continue with Google/)
  assert.match(center, /Continue with GitHub/)
  const companion = read('src/CompanionApp.tsx')
  assert.match(companion, /Continue with Google/)
  assert.match(companion, /Continue with GitHub/)
  assert.match(read('src/main.tsx'), /completeOAuthRedirect\(\)/)
})

test('GitHub sign-in flows through to in-app GitHub API access', () => {
  const center = read('src/ConnectionCenter.tsx')
  assert.match(center, /Continue with GitHub signs you in and connects GitHub API access in one step/)
  const supabase = read('src/services/supabase.ts')
  assert.match(supabase, /scopes', 'read:user user:email repo'/)
  assert.match(supabase, /provider_token/)
  assert.match(supabase, /\/api\/provider-token/)
  const endpoint = read('api/provider-token.ts')
  assert.match(endpoint, /requireUser/)
  assert.match(endpoint, /api\.github\.com\/user/)
  assert.match(endpoint, /encryptToken\(providerToken\)/)
  assert.match(endpoint, /saveProviderConnection/)
})
