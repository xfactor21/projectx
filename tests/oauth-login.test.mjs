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

test('identity sign-in stays distinct from provider API authorization', () => {
  const center = read('src/ConnectionCenter.tsx')
  assert.match(center, /only prove your project\.X identity/)
  assert.match(center, /authorized separately in step 2/)
  const supabase = read('src/services/supabase.ts')
  assert.match(supabase, /does not by itself/)
})
