import { getDesktopHost } from './desktop'
import { apiFetch, HOSTED_API_ORIGIN, isNativeShell, API_NOT_CONFIGURED_MESSAGE } from './apiOrigin'
import { openHostedLink } from './externalLinks'
const BUILD_SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL || '').replace(/\/$/, '')
const BUILD_SUPABASE_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY || import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || ''
const CONFIG_KEY = 'projectx.supabase.config.v1'
const SELF_HOSTING_KEY = 'projectx.supabase.self-hosting.v1'
const SESSION_KEY = 'projectx.supabase.session.v1'

export type SupabaseConfig = { url: string; publishableKey: string; source: 'self-hosted' | 'managed' | 'none' }
export type SupabaseUser = { id: string; email?: string }
export type SupabaseSession = { access_token: string; refresh_token?: string; expires_in?: number; expires_at?: number; token_type?: string; user: SupabaseUser }
export type CloudProject = { id?: string; user_id: string; client_id: string; name: string; kicker?: string; description?: string; status?: 'Live' | 'Building' | 'Concept' | 'Paused'; stack?: unknown; accent?: 'pink' | 'cyan' | 'violet'; progress?: number; favorite?: boolean; archived?: boolean; repo_url?: string; live_url?: string; cover_url?: string; notes?: string; github?: unknown; sort_order?: number; deleted_at?: string | null; created_at?: string; updated_at?: string }
export type CloudActivity = { id?: string; user_id: string; project_client_id?: string | null; event_type: string; message: string; metadata?: Record<string, unknown>; created_at?: string }

let refreshPromise: Promise<SupabaseSession | null> | null = null

function headers(accessToken?: string, extra?: HeadersInit): HeadersInit {
  const key = getSupabasePublishableKey()
  return { apikey: key, Authorization: `Bearer ${accessToken || key}`, 'Content-Type': 'application/json', ...extra }
}

function friendlyError(status: number, body: string): string {
  try {
    const parsed = JSON.parse(body) as { error_code?: string; code?: string | number; msg?: string; message?: string; error?: string }
    const code = String(parsed.error_code || parsed.code || '').toLowerCase()
    const message = parsed.msg || parsed.message || parsed.error || body
    if (code.includes('invalid_credentials') || /invalid login credentials/i.test(message)) return 'Invalid email or password. Check the account details and try again.'
    if (/email not confirmed/i.test(message)) return 'That account exists but its email has not been confirmed yet.'
    if (/user already registered/i.test(message)) return 'That email already has a project.X account. Use Sign in instead of Create account.'
    return `Cloud request failed (${status}): ${message}`
  } catch {
    return body ? `Cloud request failed (${status}): ${body}` : `Cloud request failed (${status}).`
  }
}

async function request<T>(path: string, init: RequestInit = {}, accessToken?: string): Promise<T> {
  if (!isSupabaseConfigured()) throw new Error('project.X Cloud is unavailable in this build. Contact support or enable self-hosting in Advanced Settings.')
  const response = await fetch(`${getSupabaseUrl()}${path}`, { ...init, headers: headers(accessToken, init.headers) })
  if (!response.ok) {
    const body = await response.text()
    throw new Error(friendlyError(response.status, body))
  }
  if (response.status === 204) return undefined as T
  const text = await response.text()
  return text ? (JSON.parse(text) as T) : (undefined as T)
}

export function getSupabaseConfig(): SupabaseConfig {
  if (!isSelfHostingEnabled() && BUILD_SUPABASE_URL && BUILD_SUPABASE_KEY) return { url: BUILD_SUPABASE_URL, publishableKey: BUILD_SUPABASE_KEY, source: 'managed' }
  if (isSelfHostingEnabled()) {
    try {
      const saved = JSON.parse(localStorage.getItem(CONFIG_KEY) || 'null') as { url?: unknown; publishableKey?: unknown } | null
      if (saved && typeof saved.url === 'string' && typeof saved.publishableKey === 'string' && saved.url && saved.publishableKey) {
        return { url: saved.url.replace(/\/$/, ''), publishableKey: saved.publishableKey, source: 'self-hosted' }
      }
    } catch { /* Ignore malformed self-hosted configuration. */ }
  }
  return { url: '', publishableKey: '', source: 'none' }
}

function parseSession(value: unknown): SupabaseSession | null {
  if (!value || typeof value !== 'object') return null
  const candidate = value as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; expires_at?: unknown; token_type?: unknown; user?: unknown }
  if (typeof candidate.access_token !== 'string' || !candidate.access_token) return null
  if (!candidate.user || typeof candidate.user !== 'object') return null
  const user = candidate.user as { id?: unknown; email?: unknown }
  if (typeof user.id !== 'string' || !user.id) return null
  if (user.email !== undefined && typeof user.email !== 'string') return null
  return value as SupabaseSession
}

function rejectPrivilegedKey(key: string): void {
  if (/^(sb_secret_|.*service[_-]?role)/i.test(key)) throw new Error('Secret and service-role keys cannot be used in project.X.')
  const parts = key.split('.')
  if (parts.length !== 3) return
  try {
    const encoded = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const payload = JSON.parse(atob(encoded.padEnd(Math.ceil(encoded.length / 4) * 4, '='))) as { role?: string }
    if (payload.role === 'service_role') throw new Error('Service-role keys cannot be used in project.X.')
  } catch (error) {
    if (error instanceof Error && /service-role/i.test(error.message)) throw error
  }
}

export function saveSupabaseConfig(url: string, publishableKey: string): SupabaseConfig {
  const normalizedUrl = url.trim().replace(/\/$/, '')
  const key = publishableKey.trim()
  let parsed: URL
  try { parsed = new URL(normalizedUrl) } catch { throw new Error('Enter a valid Supabase project URL.') }
  const local = ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)
  if (parsed.protocol !== 'https:' && !(local && parsed.protocol === 'http:')) throw new Error('Supabase must use HTTPS unless it is a local development instance.')
  if (key.length < 20) throw new Error('The Supabase publishable key appears incomplete.')
  rejectPrivilegedKey(key)
  localStorage.setItem(CONFIG_KEY, JSON.stringify({ url: normalizedUrl, publishableKey: key }))
  localStorage.setItem(SELF_HOSTING_KEY, 'on')
  saveSession(null)
  window.dispatchEvent(new CustomEvent('projectx:supabase-config-changed'))
  return { url: normalizedUrl, publishableKey: key, source: 'self-hosted' }
}
export function clearSupabaseConfig(): void {
  localStorage.removeItem(CONFIG_KEY)
  localStorage.removeItem(SELF_HOSTING_KEY)
  saveSession(null)
  window.dispatchEvent(new CustomEvent('projectx:supabase-config-changed'))
}
export function isManagedSupabaseConfigured(): boolean { return Boolean(BUILD_SUPABASE_URL && BUILD_SUPABASE_KEY) }
export function isSelfHostingEnabled(): boolean { return localStorage.getItem(SELF_HOSTING_KEY) === 'on' }
export function setSelfHostingEnabled(enabled: boolean): void {
  if (enabled) localStorage.setItem(SELF_HOSTING_KEY, 'on')
  else localStorage.removeItem(SELF_HOSTING_KEY)
  saveSession(null)
  window.dispatchEvent(new CustomEvent('projectx:supabase-config-changed'))
}
export async function testSupabaseConfig(url: string, publishableKey: string): Promise<void> {
  const normalizedUrl = url.trim().replace(/\/$/, '')
  const key = publishableKey.trim()
  rejectPrivilegedKey(key)
  const response = await fetch(`${normalizedUrl}/auth/v1/settings`, { headers: { apikey: key, Authorization: `Bearer ${key}` } })
  if (!response.ok) throw new Error(`Supabase connection failed (${response.status}). Check the URL and publishable key.`)
}
export function isSupabaseConfigured(): boolean { const config = getSupabaseConfig(); return Boolean(config.url && config.publishableKey) }
export function getSupabaseUrl(): string { return getSupabaseConfig().url }
export function getSupabasePublishableKey(): string { return getSupabaseConfig().publishableKey }

function desktopSessionStore(): Storage { return getDesktopHost() ? sessionStorage : localStorage }
export function loadSession(): SupabaseSession | null {
  try { const raw = desktopSessionStore().getItem(SESSION_KEY); return raw ? parseSession(JSON.parse(raw)) : null } catch { return null }
}

function writeSessionToWebStore(session: SupabaseSession | null): void {
  const desktop = getDesktopHost()
  const store = desktop ? sessionStorage : localStorage
  if (!session) store.removeItem(SESSION_KEY)
  else store.setItem(SESSION_KEY, JSON.stringify(session))
  if (desktop) localStorage.removeItem(SESSION_KEY)
}

export function saveSession(session: SupabaseSession | null): void {
  const desktop = getDesktopHost()
  writeSessionToWebStore(session)
  if (desktop) {
    if (session) void desktop.saveSecureSession(JSON.stringify(session)).catch((error) => {
      console.error('Unable to persist protected project.X Cloud session.', error)
      window.dispatchEvent(new CustomEvent('projectx:supabase-persistence-error', { detail: error instanceof Error ? error.message : String(error) }))
    })
    else void desktop.clearSecureSession().catch(() => undefined)
  }
  window.dispatchEvent(new CustomEvent('projectx:supabase-session-changed'))
}

async function saveSessionVerified(session: SupabaseSession): Promise<void> {
  const desktop = getDesktopHost()
  writeSessionToWebStore(session)
  if (!desktop) {
    window.dispatchEvent(new CustomEvent('projectx:supabase-session-changed'))
    return
  }
  const serialized = JSON.stringify(session)
  try {
    await desktop.saveSecureSession(serialized)
    const reread = await desktop.loadSecureSession()
    if (!reread) throw new Error('Windows did not return the protected session after saving it.')
    const parsed = parseSession(JSON.parse(reread))
    if (!parsed || parsed.user.id !== session.user.id || parsed.refresh_token !== session.refresh_token) {
      throw new Error('Windows returned a different or invalid protected cloud session.')
    }
  } catch (error) {
    sessionStorage.removeItem(SESSION_KEY)
    await desktop.clearSecureSession().catch(() => undefined)
    window.dispatchEvent(new CustomEvent('projectx:supabase-session-changed'))
    throw new Error(`Signed in, but project.X could not persist the Windows session securely: ${error instanceof Error ? error.message : String(error)}`)
  }
  window.dispatchEvent(new CustomEvent('projectx:supabase-session-changed'))
}

export async function bootstrapSecureSession(): Promise<void> {
  const desktop = getDesktopHost()
  if (!desktop) return
  const current = sessionStorage.getItem(SESSION_KEY)
  if (current) {
    try { if (parseSession(JSON.parse(current))) return } catch { sessionStorage.removeItem(SESSION_KEY) }
  }
  const legacy = localStorage.getItem(SESSION_KEY)
  if (legacy) {
    try {
      const parsed = parseSession(JSON.parse(legacy))
      if (parsed) {
        await saveSessionVerified(parsed)
      }
    } finally { localStorage.removeItem(SESSION_KEY) }
    return
  }
  try {
    const protectedSession = await desktop.loadSecureSession()
    if (!protectedSession) return
    const parsed = parseSession(JSON.parse(protectedSession))
    if (!parsed) { await desktop.clearSecureSession(); return }
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(parsed))
    window.dispatchEvent(new CustomEvent('projectx:supabase-session-changed'))
  } catch (error) {
    sessionStorage.removeItem(SESSION_KEY)
    console.error('Unable to restore protected project.X Cloud session.', error)
  }
}

export async function signUpWithPassword(email: string, password: string): Promise<SupabaseSession | null> {
  const result = await request<unknown>('/auth/v1/signup', { method: 'POST', body: JSON.stringify({ email, password }) })
  const nested = result && typeof result === 'object' && 'session' in result ? (result as { session?: unknown }).session : result
  const session = parseSession(nested)
  if (session) await saveSessionVerified(session)
  return session
}
export async function signInWithPassword(email: string, password: string): Promise<SupabaseSession> {
  const result = await request<unknown>('/auth/v1/token?grant_type=password', { method: 'POST', body: JSON.stringify({ email, password }) })
  const session = parseSession(result)
  if (!session) throw new Error('Cloud sign-in returned an invalid session. Try again or contact support.')
  await saveSessionVerified(session)
  return session
}
export type OAuthIdentityProvider = 'google' | 'github'

// Identity sign-in (who you are to project.X Cloud) via Supabase Auth.
// GitHub sign-in flows through: Supabase returns a GitHub provider_token,
// which we hand to the project.X API to validate and store encrypted as the
// in-app GitHub connection, so one GitHub sign-in covers both identity and
// GitHub API access. Google is identity-only. Vercel authorization remains
// a separate ConnectionCenter step. Email/password remains available.
export function oauthRedirectUrl(): string {
  // Web: return to this origin. Native shells: Supabase must redirect to a
  // real HTTPS page — the API deployment's /api/oauth-return — which hands
  // the session back via the projectx:// deep link (Android) or a copyable
  // return link (Windows paste fallback). Redirecting to tauri://localhost
  // or https://localhost never worked: those origins are not allowlisted in
  // Supabase, so it fell back to the (paused) site URL, and Google refuses
  // embedded webviews outright.
  if (isNativeShell()) {
    if (!HOSTED_API_ORIGIN) throw new Error(API_NOT_CONFIGURED_MESSAGE)
    return `${HOSTED_API_ORIGIN}/api/oauth-return`
  }
  return `${window.location.origin}/?auth=oauth`
}

export function buildOAuthAuthorizeUrl(provider: OAuthIdentityProvider, redirectTo: string = oauthRedirectUrl()): string {
  if (!isSupabaseConfigured()) throw new Error('project.X Cloud is unavailable in this build, so Google/GitHub sign-in cannot start.')
  const params = new URLSearchParams({ provider, redirect_to: redirectTo })
  // GitHub: request API scopes at sign-in so the returned provider_token can
  // power in-app GitHub features (repo list incl. private) without a second
  // authorization. Google needs no extra scopes (identity only).
  if (provider === 'github') params.set('scopes', 'read:user user:email repo')
  return `${getSupabaseUrl()}/auth/v1/authorize?${params}`
}

export async function signInWithOAuth(provider: OAuthIdentityProvider): Promise<string> {
  const url = buildOAuthAuthorizeUrl(provider)
  const label = provider === 'google' ? 'Google' : 'GitHub'
  if (isNativeShell()) {
    // System browser, never the embedded webview (Google blocks those).
    await openHostedLink(url)
    return `${label} sign-in opened in your browser. Finish there — project.X will reopen signed in, or paste the return link shown in the browser into the box below.`
  }
  window.location.assign(url)
  return `Redirecting to ${label} sign-in…`
}

async function completeOAuthFromHash(hash: URLSearchParams): Promise<SupabaseSession | null> {
  const error = hash.get('error_description') || hash.get('error')
  if (error) throw new Error(`OAuth sign-in failed: ${error}. Email sign-in is still available.`)
  const accessToken = hash.get('access_token')
  if (!accessToken) return null
  const user = await request<SupabaseUser>('/auth/v1/user', { method: 'GET' }, accessToken)
  const expiresIn = Number(hash.get('expires_in') || 3600)
  const session = parseSession({
    access_token: accessToken,
    refresh_token: hash.get('refresh_token') || undefined,
    expires_in: expiresIn,
    expires_at: Math.floor(Date.now() / 1000) + expiresIn,
    token_type: hash.get('token_type') || 'bearer',
    user,
  })
  if (!session) throw new Error('OAuth sign-in returned an invalid session. Try again or use email sign-in.')
  await saveSessionVerified(session)
  // GitHub flow-through: capture the provider token Supabase returned and
  // hand it to the API for validation + encrypted storage. Never persist it
  // client-side. Failure is non-fatal: identity sign-in already succeeded
  // and GitHub can still be authorized separately in ConnectionCenter.
  const providerToken = hash.get('provider_token')
  if (providerToken) {
    try {
      const response = await apiFetch('/api/provider-token', {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'github', providerToken }),
      })
      const body = await response.json().catch(() => ({})) as { connected?: boolean; message?: string }
      window.dispatchEvent(new CustomEvent('projectx:github-flow-through', {
        detail: { connected: Boolean(response.ok && body.connected), message: body.message || '' },
      }))
    } catch (flowError) {
      window.dispatchEvent(new CustomEvent('projectx:github-flow-through', {
        detail: { connected: false, message: flowError instanceof Error ? flowError.message : 'GitHub API connection could not be stored; authorize GitHub in ConnectionCenter.' },
      }))
    }
  }
  return session
}

export async function completeOAuthRedirect(): Promise<SupabaseSession | null> {
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''))
  if (!hash.get('access_token') && !hash.get('error') && !hash.get('error_description')) return null
  try {
    return await completeOAuthFromHash(hash)
  } finally {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search.replace(/[?&]auth=oauth/, '')}`)
  }
}

/**
 * Complete sign-in from a projectx://auth#… deep link (Android) or the same
 * link pasted by the user (Windows fallback from /api/oauth-return).
 */
export async function completeOAuthFromUrl(value: string): Promise<SupabaseSession> {
  const trimmed = value.trim()
  const hashIndex = trimmed.indexOf('#')
  if (hashIndex < 0) throw new Error('That return link has no sign-in result in it. Copy the full link from the browser page.')
  const session = await completeOAuthFromHash(new URLSearchParams(trimmed.slice(hashIndex + 1)))
  if (!session) throw new Error('That return link did not contain a session. Try Google/GitHub sign-in again, or use email.')
  return session
}

export async function refreshSession(session = loadSession()): Promise<SupabaseSession | null> {
  if (!session?.refresh_token) return session
  const result = await request<unknown>('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: JSON.stringify({ refresh_token: session.refresh_token }) })
  const refreshed = parseSession(result)
  if (!refreshed) throw new Error('Cloud session refresh returned an invalid response. Sign in again.')
  await saveSessionVerified(refreshed)
  return refreshed
}
export async function getFreshSession(session = loadSession()): Promise<SupabaseSession | null> {
  if (!session) return null
  const expiresSoon = session.expires_at ? session.expires_at * 1000 - Date.now() < 5 * 60 * 1000 : false
  if (!expiresSoon) return session
  if (!session.refresh_token) throw new Error('Your cloud session expired. Sign in again on this device.')
  if (!refreshPromise) refreshPromise = refreshSession(session).finally(() => { refreshPromise = null })
  return refreshPromise
}
export async function signOut(session = loadSession()): Promise<void> {
  if (session?.access_token) {
    try { await request<void>('/auth/v1/logout', { method: 'POST' }, session.access_token) } catch { /* clear local session regardless */ }
  }
  const desktop = getDesktopHost()
  writeSessionToWebStore(null)
  if (desktop) await desktop.clearSecureSession().catch(() => undefined)
  window.dispatchEvent(new CustomEvent('projectx:supabase-session-changed'))
}

export async function fetchCloudProjects(session = loadSession()): Promise<CloudProject[]> { if (!session) throw new Error('Sign in before syncing projects.'); return request<CloudProject[]>('/rest/v1/projectx_projects?select=*&deleted_at=is.null&order=sort_order.asc,updated_at.desc', { method: 'GET' }, session.access_token) }
export async function fetchCloudProjectsIncludingDeleted(session = loadSession()): Promise<CloudProject[]> { if (!session) throw new Error('Sign in before syncing projects.'); return request<CloudProject[]>('/rest/v1/projectx_projects?select=*&order=sort_order.asc,updated_at.desc', { method: 'GET' }, session.access_token) }
export async function upsertCloudProjects(projects: CloudProject[], session = loadSession()): Promise<CloudProject[]> {
  if (!session) throw new Error('Sign in before syncing projects.')
  if (!projects.length) return []
  const payload = projects.map((project, index) => ({ ...project, user_id: session.user.id, deleted_at: null, sort_order: project.sort_order ?? index }))
  return request<CloudProject[]>('/rest/v1/projectx_projects?on_conflict=user_id,client_id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=representation' }, body: JSON.stringify(payload) }, session.access_token)
}
export async function deleteCloudProject(clientId: string, session = loadSession()): Promise<void> {
  if (!session) throw new Error('Sign in before syncing projects.')
  await request<void>('/rest/v1/rpc/projectx_soft_delete_project', { method: 'POST', body: JSON.stringify({ target_client_id: clientId }) }, session.access_token)
}
export async function fetchCloudActivity(session = loadSession(), limit = 100): Promise<CloudActivity[]> { if (!session) throw new Error('Sign in before syncing activity.'); return request<CloudActivity[]>(`/rest/v1/projectx_activity?select=*&order=created_at.desc&limit=${Math.max(1, Math.min(limit, 500))}`, { method: 'GET' }, session.access_token) }
export async function appendCloudActivity(activity: Omit<CloudActivity, 'user_id'>, session = loadSession()): Promise<CloudActivity[]> { if (!session) throw new Error('Sign in before syncing activity.'); return request<CloudActivity[]>('/rest/v1/projectx_activity', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ ...activity, user_id: session.user.id }) }, session.access_token) }
