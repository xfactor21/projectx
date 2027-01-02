/// <reference types="node" />
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto'
import { fetchWithTimeout } from './_auth.js'

type Provider = 'github' | 'vercel'
type StatePayload = { userId: string; provider: Provider; expiresAt: number; nonce: string; redirectUri: string }

function secret(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not configured.`)
  return value
}

function base64url(value: string | Buffer): string { return Buffer.from(value).toString('base64url') }

export async function createProviderState(userId: string, provider: Provider, redirectUri: string): Promise<{ state: string; codeChallenge?: string }> {
  const expiresAt = Date.now() + 10 * 60_000
  const payload: StatePayload = { userId, provider, expiresAt, nonce: randomBytes(32).toString('base64url'), redirectUri }
  const encoded = base64url(JSON.stringify(payload))
  const signature = createHmac('sha256', secret('PROJECTX_OAUTH_STATE_SECRET')).update(encoded).digest('base64url')
  const state = `${encoded}.${signature}`
  const codeVerifier = provider === 'github' ? randomBytes(32).toString('base64url') : null
  const { url, key } = supabaseConfig()
  const stored = await fetchWithTimeout(`${url}/rest/v1/projectx_oauth_states`, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    body: JSON.stringify({
      state_hash: createHash('sha256').update(state).digest('hex'),
      user_id: userId,
      provider,
      redirect_uri: redirectUri,
      encrypted_code_verifier: codeVerifier ? encryptToken(codeVerifier) : null,
      expires_at: new Date(expiresAt).toISOString(),
    }),
  }, 10_000)
  if (!stored.ok) throw new Error('Unable to persist one-time provider authorization state.')
  return {
    state,
    ...(codeVerifier ? { codeChallenge: createHash('sha256').update(codeVerifier).digest('base64url') } : {}),
  }
}

export function verifyProviderState(state: string): StatePayload {
  if (state.length > 2048) throw new Error('Provider authorization state is too large.')
  const parts = state.split('.')
  if (parts.length !== 2) throw new Error('Provider authorization state is malformed.')
  const [encoded, supplied] = parts
  if (!encoded || !supplied) throw new Error('Provider authorization state is malformed.')
  const expected = createHmac('sha256', secret('PROJECTX_OAUTH_STATE_SECRET')).update(encoded).digest('base64url')
  if (supplied.length !== expected.length || !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) throw new Error('Provider authorization state is invalid.')
  let payload: StatePayload
  try { payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as StatePayload }
  catch { throw new Error('Provider authorization state is malformed.') }
  if (!payload.userId || !['github', 'vercel'].includes(payload.provider) || !payload.nonce || !payload.redirectUri || !Number.isFinite(payload.expiresAt) || payload.expiresAt < Date.now()) {
    throw new Error('Provider authorization state expired or is invalid.')
  }
  return payload
}

export async function consumeProviderState(state: string): Promise<{ payload: StatePayload; codeVerifier?: string }> {
  const payload = verifyProviderState(state)
  const { url, key } = supabaseConfig()
  const query = new URLSearchParams({
    state_hash: `eq.${createHash('sha256').update(state).digest('hex')}`,
    expires_at: `gt.${new Date().toISOString()}`,
    select: 'user_id,provider,redirect_uri,encrypted_code_verifier',
  })
  const response = await fetchWithTimeout(`${url}/rest/v1/projectx_oauth_states?${query.toString()}`, {
    method: 'DELETE',
    headers: { apikey: key, Authorization: `Bearer ${key}`, Prefer: 'return=representation' },
  }, 10_000)
  if (!response.ok) throw new Error('Unable to consume provider authorization state.')
  const rows = await response.json() as Array<{ user_id?: string; provider?: Provider; redirect_uri?: string; encrypted_code_verifier?: string | null }>
  const row = rows[0]
  if (rows.length !== 1 || !row || row.user_id !== payload.userId || row.provider !== payload.provider || row.redirect_uri !== payload.redirectUri) {
    throw new Error('Provider authorization state was already used, expired, or did not match this callback.')
  }
  const codeVerifier = row.encrypted_code_verifier ? decryptToken(row.encrypted_code_verifier) : undefined
  if (payload.provider === 'github' && !codeVerifier) throw new Error('GitHub authorization is missing its PKCE verifier.')
  return { payload, codeVerifier }
}
function timingSafeEqual(left: Buffer, right: Buffer): boolean {
  if (left.length !== right.length) return false
  let result = 0
  for (let index = 0; index < left.length; index += 1) result |= left[index] ^ right[index]
  return result === 0
}

export function encryptToken(token: string): string {
  const key = Buffer.from(secret('PROJECTX_PROVIDER_ENCRYPTION_KEY'), 'base64')
  if (key.length !== 32) throw new Error('PROJECTX_PROVIDER_ENCRYPTION_KEY must be a base64-encoded 32-byte key.')
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()])
  return [iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), encrypted.toString('base64url')].join('.')
}

export function decryptToken(value: string): string {
  const key = Buffer.from(secret('PROJECTX_PROVIDER_ENCRYPTION_KEY'), 'base64')
  const [iv, tag, encrypted] = value.split('.').map((part) => Buffer.from(part, 'base64url'))
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8')
}

function supabaseConfig() {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').replace(/\/$/, '')
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || ''
  if (!url || !key) throw new Error('Supabase service storage is not configured for provider connections.')
  return { url, key }
}

export async function saveProviderConnection(row: Record<string, unknown>): Promise<void> {
  const { url, key } = supabaseConfig()
  const response = await fetchWithTimeout(`${url}/rest/v1/projectx_provider_connections?on_conflict=user_id,provider,account_id`, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates' },
    body: JSON.stringify(row),
  }, 10_000)
  if (!response.ok) throw new Error(`Unable to save provider connection (${response.status}).`)
}

export async function loadProviderConnection(userId: string, provider: Provider): Promise<{ token: string; teamId?: string } | null> {
  const { url, key } = supabaseConfig()
  const response = await fetchWithTimeout(`${url}/rest/v1/projectx_provider_connections?user_id=eq.${encodeURIComponent(userId)}&provider=eq.${provider}&select=encrypted_access_token,team_id&limit=1`, { headers: { apikey: key, Authorization: `Bearer ${key}` } }, 10_000)
  if (!response.ok) throw new Error(`Unable to load provider connection (${response.status}).`)
  const rows = await response.json() as Array<{ encrypted_access_token?: string; team_id?: string }>
  return rows[0]?.encrypted_access_token ? { token: decryptToken(rows[0].encrypted_access_token), teamId: rows[0].team_id || undefined } : null
}
