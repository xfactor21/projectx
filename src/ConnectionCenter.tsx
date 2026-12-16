import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { connectProvider, fetchProviderConnection, type ProviderConnectionState, type ProviderId } from './services/providerConnections'
import { completeOAuthFromUrl, isSupabaseConfigured, loadSession, signInWithOAuth, signInWithPassword, type OAuthIdentityProvider, type SupabaseSession } from './services/supabase'
import { isApiConfigured } from './services/apiOrigin'

type ConnectionTarget = 'companion' | ProviderId
type HostStatus = {
  status: 'connecting' | 'online' | 'error'
  detail: string
  projectCount: number
  updatedAt: string
  hostOnline?: boolean
  cloudOnline?: boolean
  companionConnected?: boolean
  companionLastSeenAt?: string | null
  cloudProjectCount?: number
  localProjectCount?: number
}
const HOST_STATUS_KEY = 'projectx.companion.host-status.v1'
const HOST_FRESH_MS = 30_000

function readHostStatus(): HostStatus | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(HOST_STATUS_KEY) || 'null')
    return parsed && typeof parsed.detail === 'string' && typeof parsed.updatedAt === 'string' ? parsed : null
  } catch { return null }
}

function delay(ms: number) { return new Promise((resolve) => window.setTimeout(resolve, ms)) }
function providerLabel(provider: ProviderId) { return provider === 'github' ? 'GitHub' : 'Vercel' }

export default function ConnectionCenter() {
  const [target, setTarget] = useState<ConnectionTarget | null>(null)
  const [host, setHost] = useState<HostStatus | null>(readHostStatus)
  const [provider, setProvider] = useState<ProviderConnectionState | null>(null)
  const [session, setSession] = useState<SupabaseSession | null>(loadSession)
  const [email, setEmail] = useState(loadSession()?.user.email || '')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [clock, setClock] = useState(Date.now())
  const [returnLink, setReturnLink] = useState('')
  const [oauthPending, setOauthPending] = useState(false)

  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<{ target?: ConnectionTarget; provider?: ConnectionTarget }>).detail
      const next = detail?.target || detail?.provider
      if (!next || !['companion', 'github', 'vercel'].includes(next)) return
      setSession(loadSession())
      setTarget(next)
      setProvider(null)
      setMessage('')
      if (next === 'companion') setHost(readHostStatus())
      else void refresh(next)
    }
    const refreshHost = () => setHost(readHostStatus())
    const refreshSession = () => setSession(loadSession())
    window.addEventListener('projectx:open-connection', open)
    window.addEventListener('projectx:companion-status', refreshHost)
    window.addEventListener('projectx:supabase-session-changed', refreshSession)
    return () => {
      window.removeEventListener('projectx:open-connection', open)
      window.removeEventListener('projectx:companion-status', refreshHost)
      window.removeEventListener('projectx:supabase-session-changed', refreshSession)
    }
  }, [])

  useEffect(() => {
    if (!target) return
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') setTarget(null) }
    document.addEventListener('keydown', close)
    return () => document.removeEventListener('keydown', close)
  }, [target])
  useEffect(() => { if (!target) return; const timer = window.setInterval(() => setClock(Date.now()), 5_000); return () => window.clearInterval(timer) }, [target])

  async function refresh(next: ProviderId) {
    setBusy(true)
    try { setProvider(await fetchProviderConnection(next, true)) }
    finally { setBusy(false) }
  }

  async function login() {
    if (!email.trim() || !password) return setMessage('Enter your project.X email and password.')
    setBusy(true)
    try {
      const next = await signInWithPassword(email.trim(), password)
      setSession(next)
      setPassword('')
      if (target === 'github' || target === 'vercel') {
        setMessage(`project.X identity verified. Now authorize ${providerLabel(target)} separately below.`)
        await refresh(target)
      } else {
        setMessage('Signed in and securely saved on this Windows account. Windows host and Companion presence are checked separately.')
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Sign in failed.')
    } finally { setBusy(false) }
  }

  async function oauthLogin(provider: OAuthIdentityProvider) {
    setBusy(true)
    try {
      setMessage(await signInWithOAuth(provider))
      setOauthPending(true)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'OAuth sign-in could not start.')
    } finally { setBusy(false) }
  }

  async function finishOAuthFromLink() {
    if (!returnLink.trim()) return setMessage('Paste the full return link from the browser page first.')
    setBusy(true)
    try {
      const next = await completeOAuthFromUrl(returnLink)
      setSession(next)
      setReturnLink('')
      setOauthPending(false)
      setMessage(`Signed in as ${next.user.email || 'project.X user'}.`)
      if (target === 'github' || target === 'vercel') await refresh(target)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'That return link could not finish sign-in.')
    } finally { setBusy(false) }
  }

  async function connect(next: ProviderId) {
    setBusy(true)
    try {
      await connectProvider(next)
      setMessage(`${providerLabel(next)} opened in your browser. Complete its authorization there; project.X is watching for the callback.`)
      for (let attempt = 0; attempt < 45; attempt += 1) {
        await delay(2_000)
        const state = await fetchProviderConnection(next, true)
        setProvider(state)
        if (state.connected) {
          setMessage(`${providerLabel(next)} authorization completed. ${state.resourceCount} accessible ${next === 'github' ? 'repositories' : 'projects'} detected.`)
          window.dispatchEvent(new CustomEvent('projectx:provider-changed'))
          return
        }
      }
      setMessage(`${providerLabel(next)} authorization is still pending. Finish the provider's browser flow, then use Check authorization.`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : `Unable to connect ${providerLabel(next)}.`)
    } finally { setBusy(false) }
  }

  if (!target) return null
  const title = target === 'companion' ? 'Companion' : target === 'github' ? 'GitHub' : 'Vercel'
  const heartbeatFresh = Boolean(host?.updatedAt) && clock - new Date(host?.updatedAt || 0).getTime() < HOST_FRESH_MS
  const hostOnline = Boolean(host?.hostOnline) && heartbeatFresh
  const cloudOnline = Boolean(host?.cloudOnline) && heartbeatFresh
  const companionOnline = Boolean(host?.companionConnected) && Boolean(host?.companionLastSeenAt) && clock - new Date(host?.companionLastSeenAt || 0).getTime() < HOST_FRESH_MS
  const providerConnected = target !== 'companion' && provider?.provider === target && provider.connected
  const providerExpired = target !== 'companion' && provider?.provider === target && provider.status === 'expired'
  const providerUnavailable = target !== 'companion' && provider?.provider === target && provider.status === 'unavailable'
  const oauthActions = <div className="connection-oauth-block">
    <div className="connection-oauth-actions">
      <button type="button" disabled={busy || !isSupabaseConfigured()} onClick={() => void oauthLogin('google')}>Continue with Google</button>
      <button type="button" disabled={busy || !isSupabaseConfigured()} onClick={() => void oauthLogin('github')}>Continue with GitHub</button>
    </div>
    <small>Continue with GitHub signs you in and connects GitHub API access in one step. Google is identity-only; Vercel is authorized separately in step 2. Sign-in opens your system browser{isApiConfigured() ? '' : ' — but the project.X API backend is not configured in this build, so browser sign-in cannot return here yet; email sign-in still works'}.</small>
    {oauthPending && <div className="connection-return-link">
      <label><span>Return link from the browser</span><input type="text" autoComplete="off" placeholder="projectx://auth#access_token=…" value={returnLink} onChange={(event) => setReturnLink(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && void finishOAuthFromLink()} /></label>
      <button type="button" disabled={busy} onClick={() => void finishOAuthFromLink()}>Finish sign-in</button>
    </div>}
  </div>
  const authForm = !session ? <div className="connection-inline-auth">
    <label><span>project.X email</span><input type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} /></label>
    <label><span>project.X password</span><input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && void login()} /></label>
    <button className="connection-primary" type="button" disabled={busy || !isSupabaseConfigured()} onClick={() => void login()}>{busy ? 'Signing in…' : 'Sign in to project.X Cloud'}</button>
    {oauthActions}
  </div> : <div className="connection-inline-auth connection-switch-account">
    <small>Signed in as {session.user.email || 'project.X user'}. Switch account or add a Google/GitHub identity:</small>
    {oauthActions}
  </div>

  return createPortal(<div className="connection-backdrop" onPointerDown={(event) => { if (event.target === event.currentTarget) setTarget(null) }}>
    <section className={`connection-center connection-${target}`} role="dialog" aria-modal="true" aria-label={`${title} connection`}>
      <header><div><small>PROJECT.X CONNECTION</small><h2>{title}</h2></div><button type="button" onClick={() => setTarget(null)} aria-label="Close connection panel">×</button></header>
      {target === 'companion' ? <>
        <div className={`connection-state ${companionOnline ? 'online' : host?.status === 'error' ? 'error' : 'idle'}`}><i/><div><strong>{companionOnline ? 'Android Companion connected' : hostOnline ? 'Windows host online — Companion offline' : host?.status === 'error' ? 'Connection needs attention' : 'Waiting for Windows host and Companion'}</strong><p>{host?.detail || 'Cloud access, Windows host availability, and Android Companion presence are tracked separately.'}</p><small>{host?.companionLastSeenAt ? `Companion last seen ${new Date(host.companionLastSeenAt).toLocaleString()}` : host?.updatedAt ? `Windows host checked ${new Date(host.updatedAt).toLocaleString()}` : 'No device check recorded yet'}</small></div></div>
        <div className="connection-facts"><span>Cloud account<b>{session ? 'SIGNED IN' : isSupabaseConfigured() ? 'SIGNED OUT' : 'UNAVAILABLE'}</b></span><span>Cloud access<b>{cloudOnline ? 'ONLINE' : session ? 'CHECKING' : 'OFFLINE'}</b></span><span>Windows host<b>{hostOnline ? 'ONLINE' : 'OFFLINE'}</b></span><span>Companion<b>{companionOnline ? 'CONNECTED' : 'NOT CONNECTED'}</b></span><span>Cloud projects<b>{host?.cloudProjectCount ?? '—'}</b></span><span>Desktop records<b>{host?.localProjectCount ?? host?.projectCount ?? 0}</b></span></div>
        {message && <p className="connection-message">{message}</p>}
        {authForm}
        {session && <button className="connection-primary" type="button" onClick={() => { setTarget(null); window.dispatchEvent(new CustomEvent('projectx:open-utility', { detail: { category: 'cloud', openCloud: true } })) }}>Manage project.X Cloud account</button>}
      </> : <>
        <div className="provider-auth-flow" aria-label={`${title} authorization steps`}>
          <div className={`provider-auth-step ${session ? 'complete' : 'active'}`}><b>1</b><div><strong>project.X identity</strong><p>{session ? `Signed in as ${session.user.email || 'project.X user'}. This does not sign you into ${title}.` : `First identify your project.X account. This only tells project.X which user owns the ${title} connection.`}</p></div><span>{session ? 'READY' : 'REQUIRED'}</span></div>
          <div className={`provider-auth-step ${providerConnected ? 'complete' : session ? 'active' : 'locked'}`}><b>2</b><div><strong>{title} authorization</strong><p>{providerConnected ? `${title} granted project.X access to your user-scoped resources.` : session ? `Authorize directly with ${title} in your browser. Your project.X password is never used as your ${title} login.` : `Available after project.X identity is verified.`}</p></div><span>{providerConnected ? 'CONNECTED' : session ? 'AUTHORIZE' : 'LOCKED'}</span></div>
        </div>
        {authForm}
        {session && <>
          <div className={`connection-state ${providerConnected ? 'online' : providerUnavailable ? 'error' : providerExpired ? 'warning' : 'idle'}`}><i/><div><strong>{providerConnected ? `${title} connected` : providerExpired ? `${title} authorization expired` : providerUnavailable ? `${title} service unavailable` : `${title} not connected`}</strong><p>{provider?.message || `Checking ${title} authorization…`}</p><small>{provider?.checkedAt ? `Last checked ${new Date(provider.checkedAt).toLocaleString()}` : 'Not checked yet'}</small></div></div>
          <div className="connection-facts"><span>Accessible {target === 'github' ? 'repositories' : 'projects'}<b>{provider?.resourceCount ?? 0}</b></span><span>Provider permission<b>USER SCOPED</b></span></div>
          <div className="connection-actions"><button className="connection-primary" type="button" disabled={busy} onClick={() => void connect(target)}>{busy ? 'Waiting…' : providerConnected || providerExpired ? `Re-authorize ${title}` : `Authorize ${title} in browser`}</button><button type="button" disabled={busy} onClick={() => void refresh(target)}>Check authorization</button></div>
        </>}
        {message && <p className="connection-message">{message}</p>}
      </>}
    </section>
  </div>, document.body)
}
