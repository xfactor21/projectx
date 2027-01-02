import { useEffect, useMemo, useRef, useState } from 'react'
import { completeOAuthFromUrl, fetchCloudProjects, getFreshSession, isSupabaseConfigured, loadSession, signInWithOAuth, signInWithPassword, signOut, type OAuthIdentityProvider } from './services/supabase'
import { connectProvider, fetchProviderConnection, type ProviderConnectionState } from './services/providerConnections'
import { fetchVercelDeployments, type VercelDeployment } from './services/vercel'
import { deployGitHubProject } from './services/vercelDeploy'
import { approveRemoteAction, listCompanionDevices, listRemoteActions, queueRemoteAction, registerCompanionDevice, transitionRemoteAction } from './services/companion'
import { uploadCompanionZip, type CompanionUploadProgress } from './services/companionPackages'
import { APP_VERSION } from './version'
import type { CloudProject, SupabaseSession } from './services/supabase'
import type { CompanionDevice, RemoteAction } from './services/companion'
import appIcon from './assets/brand/app-icon.png'
import CompanionOnboarding from './CompanionOnboarding'

const DEVICE_KEY = 'projectx.companion.device.v1'
const HOST_FRESH_MS = 30_000
const REFRESH_MS = 15_000
const PENDING_MOBILE_LAUNCH_KEY = 'projectx.companion.pending-mobile-launch.v1'
const ONBOARDING_KEY = 'projectx.companion.onboarding.v302'
const MAX_PACKAGE_BYTES = 100 * 1024 * 1024

type PackageMode = 'create' | 'update'
type CompanionTab = 'projects' | 'actions' | 'activity' | 'settings'
type ProjectFilter = 'all' | 'pc' | 'cloud'
type ActionFilter = 'all' | 'active' | 'failed'
type PackageStep = 'setup' | 'review'

function deviceId() {
  try {
    const existing = localStorage.getItem(DEVICE_KEY)
    if (existing) return existing
    const next = `mobile-${crypto.randomUUID()}`
    localStorage.setItem(DEVICE_KEY, next)
    return next
  } catch { return `mobile-${Date.now()}` }
}

function isFresh(device: CompanionDevice | null) {
  if (!device?.last_seen_at) return false
  return Date.now() - new Date(device.last_seen_at).getTime() < HOST_FRESH_MS
}

function projectIsOnDevice(project: CloudProject, device: CompanionDevice | null) {
  if (!device || !isFresh(device)) return false
  return Array.isArray(device.capabilities) && device.capabilities.includes(`project:${project.client_id}`)
}

function companionPlatform() {
  const capacitor = (window as Window & { Capacitor?: { isNativePlatform?: () => boolean; getPlatform?: () => string } }).Capacitor
  if (capacitor?.isNativePlatform?.()) return capacitor.getPlatform?.() || 'android'
  return navigator.userAgent.includes('Mobile') ? 'mobile-web' : 'web'
}

async function safeOpen(url?: string | null) {
  if (!url || !/^https?:\/\//i.test(url)) return
  const capacitor = (window as Window & { Capacitor?: { isNativePlatform?: () => boolean; Plugins?: { Browser?: { open(options: { url: string }): Promise<void> } } } }).Capacitor
  if (capacitor?.isNativePlatform?.() && capacitor.Plugins?.Browser) {
    await capacitor.Plugins.Browser.open({ url })
    return
  }
  window.open(url, '_blank', 'noopener,noreferrer')
}

function actionLabel(action: RemoteAction) {
  const labels: Record<string, string> = {
    'project.open_explorer': 'Open project on PC',
    'project.open_terminal': 'Open terminal on PC',
    'git.status': 'Git status',
    'git.push': 'Git push',
    'git.commit': 'Git commit',
    'script.run': `Run ${String(action.payload?.script || 'script')}`,
    'package.create_project': 'Create project from ZIP',
    'package.update_project': 'Update project from ZIP',
    'project.launch': `Launch on ${String(action.payload?.destination || 'PC')}`,
  }
  return labels[action.action_type] || action.action_type.replace(/[._]/g, ' ')
}

function relativeTime(value?: string) {
  if (!value) return 'unknown time'
  const elapsed = Date.now() - new Date(value).getTime()
  if (!Number.isFinite(elapsed)) return 'unknown time'
  const seconds = Math.max(0, Math.floor(elapsed / 1000))
  if (seconds < 60) return `${seconds}s ago`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

function usableMobileUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    const parsed = new URL(value)
    if (!['http:', 'https:'].includes(parsed.protocol) || ['localhost', '127.0.0.1', '0.0.0.0', '::1'].includes(parsed.hostname)) return null
    return parsed.toString()
  } catch { return null }
}

export default function CompanionApp() {
  const [session, setSession] = useState<SupabaseSession | null>(loadSession)
  const [email, setEmail] = useState(session?.user.email || '')
  const [password, setPassword] = useState('')
  const [projects, setProjects] = useState<CloudProject[]>([])
  const [actions, setActions] = useState<RemoteAction[]>([])
  const [query, setQuery] = useState('')
  const [projectFilter, setProjectFilter] = useState<ProjectFilter>('all')
  const [actionFilter, setActionFilter] = useState<ActionFilter>('all')
  const [message, setMessage] = useState(isSupabaseConfigured() ? 'Companion ready.' : 'project.X Cloud is unavailable in this build.')
  const [busy, setBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [windowsDevice, setWindowsDevice] = useState<CompanionDevice | null>(null)
  const [clock, setClock] = useState(() => Date.now())
  const [tab, setTab] = useState<CompanionTab>('projects')
  const [packageOpen, setPackageOpen] = useState(false)
  const [packageStep, setPackageStep] = useState<PackageStep>('setup')
  const [lastPackageActionId, setLastPackageActionId] = useState<string | null>(null)
  const [packageMode, setPackageMode] = useState<PackageMode>('create')
  const [packageTarget, setPackageTarget] = useState('')
  const [packageFile, setPackageFile] = useState<File | null>(null)
  const [uploadProgress, setUploadProgress] = useState<CompanionUploadProgress | null>(null)
  const [installDeps, setInstallDeps] = useState(true)
  const [configured, setConfigured] = useState(isSupabaseConfigured)
  const [launchProject, setLaunchProject] = useState<CloudProject | null>(null)
  const [mobilePreview, setMobilePreview] = useState<{ name: string; url: string; revision: number } | null>(null)
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null)
  const [onboardingOpen, setOnboardingOpen] = useState(() => localStorage.getItem(ONBOARDING_KEY) !== 'done')
  const [returnLink, setReturnLink] = useState('')
  const [oauthPending, setOauthPending] = useState(false)
  const [vercelState, setVercelState] = useState<ProviderConnectionState | null>(null)
  const [githubState, setGithubState] = useState<ProviderConnectionState | null>(null)
  const [deployments, setDeployments] = useState<VercelDeployment[]>([])
  const [providerBusy, setProviderBusy] = useState(false)
  const [expandedActivity, setExpandedActivity] = useState<string | null>(null)
  const refreshLock = useRef(false)
  const providersChecked = useRef(false)

  async function refresh(current = session, quiet = false) {
    if (!current || refreshLock.current) return
    refreshLock.current = true
    if (!quiet) setRefreshing(true)
    try {
      let connectionMessage = ''
      let companionError = ''
      const activeSession = await getFreshSession(current)
      if (!activeSession) throw new Error('Sign in again to reconnect Companion.')
      if (activeSession.access_token !== current.access_token) setSession(activeSession)
      const cloud = await fetchCloudProjects(activeSession)
      setProjects(cloud)
      setLastSyncedAt(Date.now())
      try {
        await registerCompanionDevice({
          device_id: deviceId(),
          name: companionPlatform() === 'android' ? 'project.X Android' : navigator.userAgent.includes('Mobile') ? 'Mobile companion' : 'Companion browser',
          platform: companionPlatform(),
          app_version: APP_VERSION,
          capabilities: ['projects.read', 'actions.request', 'packages.upload', 'actions.history'],
        })
        const [nextActions, devices] = await Promise.all([listRemoteActions(100), listCompanionDevices()])
        setActions(nextActions)
        const pendingMobileId = localStorage.getItem(PENDING_MOBILE_LAUNCH_KEY)
        const pendingMobile = pendingMobileId ? nextActions.find((action) => action.id === pendingMobileId) : null
        if (pendingMobile?.status === 'succeeded') {
          const url = usableMobileUrl(pendingMobile.result?.mobileUrl)
          localStorage.removeItem(PENDING_MOBILE_LAUNCH_KEY)
          if (url) {
            const name = cloud.find((project) => project.client_id === pendingMobile.project_client_id)?.name || 'Project preview'
            setMobilePreview({ name, url, revision: Date.now() })
            setMessage(`${name} is running from your Windows host. Opening ${url} …`)
            void safeOpen(url).catch(() => undefined)
          } else setMessage('The Windows host completed the launch but did not return a mobile-safe URL.')
        } else if (pendingMobile?.status === 'failed') {
          localStorage.removeItem(PENDING_MOBILE_LAUNCH_KEY)
          setMessage(String(pendingMobile.result?.error || 'Mobile launch failed on the Windows host.'))
        }
        const windowsHosts = devices.filter((device) => device.platform === 'windows')
        windowsHosts.sort((a, b) => new Date(b.last_seen_at || 0).getTime() - new Date(a.last_seen_at || 0).getTime())
        const selectedHost = windowsHosts.find(isFresh) || windowsHosts[0] || null
        setWindowsDevice(selectedHost)
        connectionMessage = selectedHost && isFresh(selectedHost)
          ? `${selectedHost.name} is online with ${selectedHost.capabilities?.filter((item) => item.startsWith('project:')).length || 0} local projects.`
          : selectedHost ? `${selectedHost.name} has not checked in recently.` : 'No Windows host has checked in yet.'
      } catch (error) {
        companionError = error instanceof Error ? error.message : 'Companion services are unavailable.'
      }
      if (companionError) setMessage(`${cloud.length} projects synced. Companion connection issue: ${companionError}`)
      else if (!quiet) setMessage(`${cloud.length} projects synced. ${connectionMessage}`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to load companion data.')
    } finally {
      refreshLock.current = false
      if (!quiet) setRefreshing(false)
    }
  }

  const hasActiveActions = actions.some((action) => ['pending', 'approved', 'running'].includes(action.status || ''))

  useEffect(() => {
    const sessionChanged = () => { const next = loadSession(); if (next) { setSession(next); setOauthPending(false) } }
    window.addEventListener('projectx:supabase-session-changed', sessionChanged)
    return () => window.removeEventListener('projectx:supabase-session-changed', sessionChanged)
  }, [])

  useEffect(() => {
    const changed = () => setConfigured(isSupabaseConfigured())
    window.addEventListener('projectx:supabase-config-changed', changed)
    return () => window.removeEventListener('projectx:supabase-config-changed', changed)
  }, [])

  useEffect(() => {
    if (!session) return
    const initial = window.setTimeout(() => void refresh(session), 0)
    const refreshVisible = () => {
      if (document.visibilityState === 'visible') void refresh(session, true)
    }
    const timer = window.setInterval(refreshVisible, hasActiveActions ? 4_000 : REFRESH_MS)
    document.addEventListener('visibilitychange', refreshVisible)
    return () => {
      window.clearTimeout(initial)
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refreshVisible)
    }
  }, [session, hasActiveActions])

  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 5000)
    return () => window.clearInterval(timer)
  }, [])

  async function login() {
    if (!email.trim() || !password) return
    setBusy(true)
    try {
      const next = await signInWithPassword(email.trim(), password)
      setSession(next)
      setPassword('')
      setMessage('Signed in. Connecting to project.X…')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Sign in failed.')
    } finally {
      setBusy(false)
    }
  }

  async function oauthLogin(provider: OAuthIdentityProvider) {
    setBusy(true)
    try { setMessage(await signInWithOAuth(provider)); setOauthPending(true) }
    catch (error) { setMessage(error instanceof Error ? error.message : 'OAuth sign-in could not start.') }
    finally { setBusy(false) }
  }

  async function finishOAuthFromLink() {
    if (!returnLink.trim()) return setMessage('Paste the full return link from the browser page first.')
    setBusy(true)
    try {
      const next = await completeOAuthFromUrl(returnLink)
      setSession(next); setReturnLink(''); setOauthPending(false)
      setMessage(`Signed in as ${next.user.email || 'project.X user'}.`)
    } catch (error) { setMessage(error instanceof Error ? error.message : 'That return link could not finish sign-in.') }
    finally { setBusy(false) }
  }

  async function refreshProviders() {
    setProviderBusy(true)
    try {
      const [vercel, github, deps] = await Promise.all([
        fetchProviderConnection('vercel', true),
        fetchProviderConnection('github', true),
        fetchVercelDeployments(),
      ])
      setVercelState(vercel); setGithubState(github); setDeployments(deps.deployments)
      if (!vercel.connected && vercel.message) setMessage(vercel.message)
    } finally { setProviderBusy(false) }
  }

  async function authorizeProvider(provider: 'github' | 'vercel') {
    setProviderBusy(true)
    try {
      setMessage(await connectProvider(provider))
      for (let attempt = 0; attempt < 30; attempt += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 2000))
        const state = await fetchProviderConnection(provider, true)
        if (provider === 'vercel') setVercelState(state); else setGithubState(state)
        if (state.connected) { setMessage(`${provider === 'vercel' ? 'Vercel' : 'GitHub'} connected. ${state.resourceCount} accessible ${provider === 'vercel' ? 'projects' : 'repositories'}.`); break }
      }
      await refreshProviders()
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Authorization could not start.') }
    finally { setProviderBusy(false) }
  }

  async function deployToVercel(project: CloudProject) {
    if (!project.repo_url) return setMessage(`${project.name} has no GitHub repository linked, so Vercel cannot deploy it from here. Send a ZIP to your PC first, or link a repo.`)
    if (!window.confirm(`Deploy ${project.name} to Vercel preview from ${project.repo_url}?`)) return
    setProviderBusy(true)
    try {
      const result = await deployGitHubProject({ projectName: project.name, repoUrl: project.repo_url, target: 'preview' })
      setMessage(result.ok ? `Vercel deployment queued${result.url ? `: ${result.url}` : ''}` : result.message || 'Vercel deployment failed.')
      if (result.ok && result.url) void safeOpen(result.url).catch(() => undefined)
      await refreshProviders()
    } finally { setProviderBusy(false) }
  }

  async function logout() {
    await signOut(session)
    setSession(null)
    setProjects([])
    setActions([])
    setWindowsDevice(null)
    setTab('projects')
  }

  async function requestAction(project: CloudProject, actionType: string, payload: Record<string, unknown> = {}, confirmText?: string) {
    if (!windowsDevice?.device_id || !isFresh(windowsDevice)) return setMessage('Your project.X Windows host is offline.')
    if (!projectIsOnDevice(project, windowsDevice)) return setMessage(`${project.name} is a cloud record but is not available on this Windows host.`)
    if (confirmText && !window.confirm(confirmText)) return
    setBusy(true)
    try {
      const rows = await queueRemoteAction({
        project_client_id: project.client_id,
        target_device_id: windowsDevice.device_id,
        action_type: actionType,
        payload,
        requested_by_device_id: deviceId(),
      })
      const action = rows[0]
      if (!action?.id) throw new Error('The remote action was not created.')
      await approveRemoteAction(action.id, deviceId())
      setMessage(`${project.name}: action queued for ${windowsDevice.name}. Waiting for the Windows host to confirm completion.`)
      setTab('actions')
      await refresh(session, true)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to send remote action.')
    } finally {
      setBusy(false)
    }
  }

  function openPackage() {
    setPackageStep('setup')
    setPackageOpen(true)
  }

  async function cancelAction(action: RemoteAction) {
    if (!action.id || !['pending', 'approved'].includes(action.status || '')) return
    if (!window.confirm(`Cancel ${actionLabel(action)}?`)) return
    setBusy(true)
    try {
      await transitionRemoteAction(action.id, deviceId(), action.status as 'pending' | 'approved', 'canceled', { canceledByDevice: deviceId() })
      setMessage(`${actionLabel(action)} canceled.`)
      await refresh(session, true)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to cancel the remote action.')
    } finally { setBusy(false) }
  }

  async function retryAction(action: RemoteAction) {
    if (action.status !== 'failed' || !action.target_device_id) return
    if (!window.confirm(`Retry ${actionLabel(action)}?`)) return
    setBusy(true)
    try {
      const rows = await queueRemoteAction({
        project_client_id: action.project_client_id || null,
        target_device_id: action.target_device_id,
        action_type: action.action_type,
        payload: action.payload || {},
        requested_by_device_id: deviceId(),
      })
      const next = rows[0]
      if (!next?.id) throw new Error('The retry action could not be created.')
      await approveRemoteAction(next.id, deviceId())
      setMessage(`${actionLabel(action)} queued again. Waiting for the Windows host to confirm completion.`)
      setActionFilter('active')
      await refresh(session, true)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to retry the remote action.')
    } finally { setBusy(false) }
  }

  async function sendPackage() {
    if (!windowsDevice?.device_id) return setMessage('Open project.X on Windows at least once so Companion knows which PC to target.')
    if (!packageFile) return setMessage('Choose a project ZIP first.')
    const target = packageMode === 'update' ? projects.find((project) => project.client_id === packageTarget) : null
    if (packageMode === 'update' && !target) return setMessage('Choose the existing project to update.')
    setBusy(true)
    setUploadProgress(null)
    setMessage(`Uploading ${packageFile.name} securely…`)
    try {
      const uploaded = await uploadCompanionZip(packageFile, setUploadProgress)
      const rows = await queueRemoteAction({
        project_client_id: target?.client_id || null,
        target_device_id: windowsDevice.device_id,
        action_type: packageMode === 'create' ? 'package.create_project' : 'package.update_project',
        payload: { storagePath: uploaded.storagePath, fileName: uploaded.fileName, bytes: uploaded.bytes, sha256: uploaded.sha256, installDeps },
        requested_by_device_id: deviceId(),
      })
      const action = rows[0]
      if (!action?.id) throw new Error('The package action could not be created.')
      setLastPackageActionId(action.id)
      await approveRemoteAction(action.id, deviceId())
      const offline = !isFresh(windowsDevice)
      setMessage(offline ? `${packageFile.name} uploaded and queued. ${windowsDevice.name} will process it when online.` : `${packageFile.name} uploaded and queued for ${windowsDevice.name}. Waiting for Windows to confirm import.`)
      setPackageFile(null)
      setUploadProgress(null)
      setPackageTarget('')
      setPackageOpen(false)
      setTab('actions')
      await refresh(session, true)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to send project package.')
    } finally {
      setBusy(false)
    }
  }

  async function launch(destination: 'pc' | 'mobile') {
    const project = launchProject
    if (!project || !windowsDevice?.device_id || !isFresh(windowsDevice)) return setMessage('Your project.X Windows host is offline.')
    if (!projectIsOnDevice(project, windowsDevice)) return setMessage(`${project.name} is not linked to a local folder on this PC.`)
    setBusy(true)
    try {
      const rows = await queueRemoteAction({
        project_client_id: project.client_id,
        target_device_id: windowsDevice.device_id,
        action_type: 'project.launch',
        payload: { destination },
        requested_by_device_id: deviceId(),
      })
      const action = rows[0]
      if (!action?.id) throw new Error('The launch request could not be created.')
      await approveRemoteAction(action.id, deviceId())
      if (destination === 'mobile') localStorage.setItem(PENDING_MOBILE_LAUNCH_KEY, action.id)
      setLaunchProject(null)
      setMessage(destination === 'mobile' ? `Launch request queued for ${project.name}. The preview will open here after Windows confirms the server and LAN address.` : `Launch request queued for ${project.name}. Waiting for Windows to start the project.X Preview.`)
      setTab('actions')
      await refresh(session, true)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error || 'Unable to launch project.'))
    } finally { setBusy(false) }
  }

  const visible = useMemo(() => projects.filter((project) => {
    const haystack = `${project.name} ${project.kicker || ''} ${project.description || ''}`.toLowerCase()
    if (!haystack.includes(query.trim().toLowerCase()) || project.archived) return false
    const onPc = projectIsOnDevice(project, windowsDevice)
    if (projectFilter === 'pc') return onPc
    if (projectFilter === 'cloud') return !onPc
    return true
  }), [projects, query, projectFilter, windowsDevice])

  const hostOnline = useMemo(() => { void clock; return isFresh(windowsDevice) }, [windowsDevice, clock])
  useEffect(() => { if (tab === 'settings' && session && !providersChecked.current) { providersChecked.current = true; void refreshProviders() } }, [tab, session])
  const availableCount = visible.filter((project) => projectIsOnDevice(project, windowsDevice)).length
  const pendingActions = actions.filter((action) => ['pending', 'approved', 'running'].includes(action.status || ''))
  const activity = actions.filter((action) => ['succeeded', 'failed', 'canceled'].includes(action.status || '')).slice(0, 40)
  const failedCount = actions.filter((action) => action.status === 'failed').length
  const packageAction = lastPackageActionId ? actions.find((action) => action.id === lastPackageActionId) || null : null
  const packageFileError = !packageFile ? '' : !packageFile.name.toLowerCase().endsWith('.zip') ? 'Choose a .zip project archive.' : packageFile.size <= 0 ? 'The selected ZIP is empty.' : packageFile.size > MAX_PACKAGE_BYTES ? 'ZIP files are limited to 100 MB.' : ''
  const packageReady = Boolean(packageFile && !packageFileError && windowsDevice && (packageMode === 'create' || packageTarget))
  const visibleActions = actions.filter((action) => actionFilter === 'all' ? true : actionFilter === 'active' ? ['pending', 'approved', 'running'].includes(action.status || '') : action.status === 'failed')
  const hostStale = Boolean(windowsDevice && !hostOnline)

  function closeOnboarding() {
    localStorage.setItem(ONBOARDING_KEY, 'done')
    setOnboardingOpen(false)
  }

  if (!session) return <main className="companion-shell companion-auth">
    <div className="companion-auth-card">
      <div className="companion-brand"><img src={appIcon} alt=""/><div><strong>project.X</strong><small>COMPANION · v{APP_VERSION}</small></div></div>
      <section className="companion-login">
        <div><small>REMOTE DEV CONTROL</small><h1>Your projects.<br/><em>With you.</em></h1><p>Sign in with the same project.X account used on your Windows host.</p></div>
        <label>Email<input type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} /></label>
        <label>Password<input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && void login()} /></label>
        <button type="button" disabled={busy || !configured} onClick={() => void login()}>{busy ? 'Connecting…' : configured ? 'Connect companion' : 'Cloud service unavailable'}</button>
        <div className="companion-oauth-actions">
          <button type="button" disabled={busy || !configured} onClick={() => void oauthLogin('google')}>Continue with Google</button>
          <button type="button" disabled={busy || !configured} onClick={() => void oauthLogin('github')}>Continue with GitHub</button>
        </div>
        {oauthPending && <div className="companion-return-link">
          <label>Return link from the browser<input type="text" autoComplete="off" placeholder="projectx://auth#access_token=…" value={returnLink} onChange={(event) => setReturnLink(event.target.value)} /></label>
          <button type="button" disabled={busy} onClick={() => void finishOAuthFromLink()}>Finish sign-in</button>
        </div>}
        <small className="companion-auth-message" aria-live="polite">{message}</small>
      </section>
    </div>
  </main>

  return <main className="companion-shell companion-v17 companion-v302">
    <header className="companion-header">
      <button className="companion-brand companion-brand-button" type="button" onClick={() => setTab('projects')} aria-label="Open projects">
        <img src={appIcon} alt=""/><div><strong>project.X</strong><small>COMPANION · v{APP_VERSION}</small></div>
      </button>
      <button className={hostOnline ? 'companion-host-chip online' : 'companion-host-chip offline'} type="button" onClick={() => setTab('settings')}>
        <i /> <span>{hostOnline ? 'PC ONLINE' : 'PC OFFLINE'}</span>
      </button>
    </header>

    <section className="companion-page">
      <section className={`companion-connection-banner ${hostOnline ? 'online' : hostStale ? 'stale' : 'offline'}`}>
        <i aria-hidden="true"/>
        <div><strong>{hostOnline ? `${windowsDevice?.name || 'Windows host'} online` : hostStale ? `${windowsDevice?.name || 'Windows host'} last seen ${relativeTime(windowsDevice?.last_seen_at)}` : 'Windows host not connected'}</strong><small>Cloud {session ? 'connected' : 'offline'} · {lastSyncedAt ? `synced ${relativeTime(new Date(lastSyncedAt).toISOString())}` : 'not synced yet'}</small></div>
        <button type="button" disabled={refreshing} onClick={() => void refresh()}>{refreshing ? '…' : 'Refresh'}</button>
      </section>
      {tab === 'projects' && <>
        <section className="companion-hero">
          <small>REMOTE PROJECT COMMAND</small>
          <h1>Everything you’re building.<br/><em>In your pocket.</em></h1>
          <p aria-live="polite">{message}</p>
          <div className="companion-sync-note">Cloud account and Windows host are independent connections.</div>
          <div className="companion-stats">
            <div><b>{visible.length}</b><span>CLOUD</span></div>
            <div><b>{availableCount}</b><span>ON PC</span></div>
            <div><b>{pendingActions.length}</b><span>ACTIVE</span></div>
          </div>
          <div className="companion-hero-actions">
            <button className="companion-send-package" type="button" onClick={openPackage}>＋ Send Project ZIP</button>
            <button className="companion-refresh" type="button" disabled={refreshing} onClick={() => void refresh()}>{refreshing ? 'Refreshing…' : 'Refresh'}</button>
          </div>
        </section>

        <section className="companion-toolbar">
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search projects" aria-label="Search projects"/>
          <span>{visible.length}</span>
        </section>
        <nav className="companion-project-filters" aria-label="Filter projects">
          <button type="button" className={projectFilter === 'all' ? 'active' : ''} onClick={() => setProjectFilter('all')}>All</button>
          <button type="button" className={projectFilter === 'pc' ? 'active' : ''} onClick={() => setProjectFilter('pc')}>On PC</button>
          <button type="button" className={projectFilter === 'cloud' ? 'active' : ''} onClick={() => setProjectFilter('cloud')}>Cloud only</button>
        </nav>

        <section className="companion-projects">{visible.length ? visible.map((project) => {
          const onPc = projectIsOnDevice(project, windowsDevice)
          const remoteReason = onPc ? '' : hostOnline ? 'This project is in Cloud but is not linked to a local folder on this PC.' : 'Remote controls are unavailable while the Windows host is offline.'
          return <article key={project.client_id}>
            <div className="companion-card-top">
              <span className={`companion-status ${(project.status || 'Building').toLowerCase()}`}>{project.status || 'Building'}</span>
              <small>{onPc ? '● ON PC' : hostOnline ? '○ CLOUD ONLY' : '○ PC OFFLINE'}</small>
            </div>
            <h2>{project.name}</h2>
            <p>{project.description || project.kicker || 'No description yet.'}</p>
            <div className="companion-stack">{Array.isArray(project.stack) && project.stack.slice(0, 4).map((item) => <span key={String(item)}>{String(item)}</span>)}</div>
            <div className="companion-actions companion-project-links">
              <button type="button" disabled={!project.repo_url} title={project.repo_url ? 'Open repository' : 'No repository is linked to this project.'} onClick={() => safeOpen(project.repo_url)}>Repo</button>
              <button className="primary" type="button" disabled={!onPc} title={onPc ? 'Choose where to launch this project' : remoteReason} onClick={() => setLaunchProject(project)}>Launch</button>
              <button type="button" disabled={!project.live_url} title={project.live_url ? 'Open published project' : 'No published URL is saved for this project.'} onClick={() => safeOpen(project.live_url)}>Published</button>
            </div>
            <div className="companion-action-grid">
              <button disabled={busy || !onPc} title={remoteReason || 'Open this project in Explorer on Windows.'} type="button" onClick={() => void requestAction(project, 'project.open_explorer')}>Open on PC</button>
              <button disabled={busy || !onPc} title={remoteReason || 'Open a terminal in the project folder.'} type="button" onClick={() => void requestAction(project, 'project.open_terminal')}>Terminal</button>
              <button disabled={busy || !onPc} title={remoteReason || 'Read the current local Git status.'} type="button" onClick={() => void requestAction(project, 'git.status')}>Git status</button>
              <button className="primary" disabled={busy || !onPc} title={remoteReason || 'Run the project build script on Windows.'} type="button" onClick={() => void requestAction(project, 'script.run', { script: 'build' }, `Run the build script for ${project.name} on your Windows computer?`)}>Build</button>
              <button className="wide" disabled={busy || !onPc} title={remoteReason || 'Push the current local Git branch after confirmation.'} type="button" onClick={() => void requestAction(project, 'git.push', {}, `Push the current local Git branch for ${project.name}?`)}>Push current branch</button>
              {!onPc && <small className="companion-control-note">{remoteReason}</small>}
            </div>
          </article>
        }) : <div className="companion-empty"><span>NO MATCHES</span><h2>Nothing matches this view.</h2><p>{projectFilter === 'pc' ? 'No matching projects are currently available on the Windows host.' : projectFilter === 'cloud' ? 'No matching cloud-only projects.' : 'Clear the search or refresh your workspace.'}</p><button type="button" onClick={() => { setQuery(''); setProjectFilter('all'); void refresh() }}>Show all + refresh</button></div>}</section>
      </>}

      {tab === 'actions' && <section className="companion-list-page">
        <div className="companion-page-heading"><div><small>REMOTE QUEUE</small><h1>Actions</h1></div><button type="button" disabled={refreshing} onClick={() => void refresh()}>{refreshing ? '…' : '↻'}</button></div>
        <p className="companion-page-copy">Commands sent from this companion to your Windows project.X host.</p>
        <div className="companion-action-summary"><button type="button" className={actionFilter === 'active' ? 'active' : ''} onClick={() => setActionFilter('active')}><b>{pendingActions.length}</b><span>ACTIVE</span></button><button type="button" className={actionFilter === 'failed' ? 'active' : ''} onClick={() => setActionFilter('failed')}><b>{failedCount}</b><span>FAILED</span></button><button type="button" className={actionFilter === 'all' ? 'active' : ''} onClick={() => setActionFilter('all')}><b>{actions.length}</b><span>ALL</span></button></div>
        {packageAction && <section className={`companion-transfer-status ${packageAction.status || 'pending'}`}>
          <div><small>LAST ZIP HANDOFF</small><strong>{actionLabel(packageAction)}</strong><span>{packageAction.status === 'succeeded' ? 'Windows import complete.' : packageAction.status === 'failed' ? String(packageAction.result?.error || 'Windows import failed.') : packageAction.status === 'running' ? String(packageAction.result?.stage || 'Windows is processing the package.') : 'Upload complete. Waiting for the Windows host.'}</span></div>
          <b>{(packageAction.status || 'pending').toUpperCase()}</b>
        </section>}
        <div className="companion-action-list">{visibleActions.length ? visibleActions.slice(0, 50).map((action) => { const actionProject=projects.find((project)=>project.client_id===action.project_client_id); return <article key={action.id || `${action.action_type}-${action.created_at}`}>
          <div><span className={`companion-action-state ${action.status || 'pending'}`}>{action.status || 'pending'}</span><small>{relativeTime(action.updated_at || action.created_at)}</small></div>
          <strong>{actionLabel(action)}</strong>
          <p>{action.project_client_id ? projects.find((project) => project.client_id === action.project_client_id)?.name || action.project_client_id : 'Workspace action'}</p>
          {['pending','approved','running'].includes(action.status || '') && <code>{String(action.result?.stage || (action.status === 'running' ? 'Windows host is processing this action.' : 'Waiting for Windows host.'))}</code>}
          {action.status === 'failed' && <code>{String((action.result as { error?: unknown } | null)?.error || 'Action failed on the Windows host.')}</code>}
          {action.status === 'succeeded' && Boolean(action.result?.output) && <code className="success">{String(action.result?.output).slice(0, 500)}</code>}
          <div className="companion-action-controls">
            {['pending','approved'].includes(action.status || '') && <button type="button" disabled={busy} onClick={() => void cancelAction(action)}>Cancel</button>}
            {action.status === 'failed' && <button type="button" disabled={busy || !hostOnline} onClick={() => void retryAction(action)}>Retry</button>}
            {action.status === 'succeeded' && usableMobileUrl(action.result?.mobileUrl) && <><a className="companion-result-url" href={usableMobileUrl(action.result?.mobileUrl)!} onClick={(event) => { event.preventDefault(); void safeOpen(usableMobileUrl(action.result?.mobileUrl)!) }}>{usableMobileUrl(action.result?.mobileUrl)}</a><button className="companion-open-result" type="button" onClick={() => void safeOpen(usableMobileUrl(action.result?.mobileUrl)!)}>Open in browser</button></>}
            {action.status === 'succeeded' && actionProject && ['project.launch','project.restart'].includes(action.action_type) && <button type="button" disabled={busy || !hostOnline} onClick={() => void requestAction(actionProject, 'project.restart', { destination: action.result?.destination || 'pc' }, `Restart ${actionProject.name} on the Windows host?`)}>Restart</button>}
            {action.status === 'succeeded' && actionProject && ['project.launch','project.restart'].includes(action.action_type) && <button className="danger" type="button" disabled={busy || !hostOnline} onClick={() => void requestAction(actionProject, 'project.stop', {}, `Stop the project.X-owned process for ${actionProject.name}?`)}>Stop</button>}
          </div>
        </article>}) : <div className="companion-empty compact"><span>QUEUE CLEAR</span><h2>{actionFilter === 'failed' ? 'No failed actions.' : actionFilter === 'active' ? 'No active actions.' : 'No remote actions yet.'}</h2></div>}</div>
      </section>}

      {tab === 'activity' && <section className="companion-list-page">
        <div className="companion-page-heading"><div><small>RECENT RESULTS</small><h1>Activity</h1></div><button type="button" disabled={refreshing} onClick={() => void refresh()}>{refreshing ? '…' : '↻'}</button></div>
        <p className="companion-page-copy">Completed operations from your connected project.X devices.</p>
        <div className="companion-timeline companion-activity-cards">{activity.length ? activity.map((action, index) => {
          const key = action.id || `${action.action_type}-${action.created_at}`
          const expanded = expandedActivity === key || (expandedActivity === null && index === 0)
          const projectName = projects.find((project) => project.client_id === action.project_client_id)?.name
          const url = usableMobileUrl(action.result?.mobileUrl)
          return <article key={key} className={expanded ? 'expanded' : 'collapsed'}>
          <button type="button" className="companion-activity-head" aria-expanded={expanded} onClick={() => setExpandedActivity(expanded ? '' : key)}>
            <i className={action.status || 'succeeded'} />
            <span><strong>{actionLabel(action)}</strong><small>{action.status} · {relativeTime(action.updated_at || action.created_at)}{projectName ? ` · ${projectName}` : ''}</small></span>
            <b aria-hidden="true">{expanded ? '▾' : '▸'}</b>
          </button>
          {expanded && <div className="companion-activity-detail">
            <span>{action.created_at ? new Date(action.created_at).toLocaleString() : ''}</span>
            {Boolean(action.result?.output) && <code>{String(action.result?.output).slice(0, 600)}</code>}
            {action.status === 'failed' && <code>{String((action.result as { error?: unknown } | null)?.error || 'Action failed on the Windows host.')}</code>}
            {url && <a href={url} onClick={(event) => { event.preventDefault(); void safeOpen(url) }}>{url}</a>}
          </div>}
        </article>}) : <div className="companion-empty compact"><span>QUIET</span><h2>No completed activity yet.</h2></div>}</div>
      </section>}

      {tab === 'settings' && <section className="companion-list-page companion-settings-page">
        <div className="companion-page-heading"><div><small>COMPANION CONTROL</small><h1>Settings</h1></div></div>
        <section className="companion-setting-card accent">
          <small>APPLICATION</small><div><span>project.X Companion</span><b>v{APP_VERSION}</b></div><p>Android and Windows share the project.X release version.</p>
        </section>
        <section className="companion-setting-card">
          <small>WINDOWS HOST</small><div><span>{windowsDevice?.name || 'No host registered'}</span><b className={hostOnline ? 'online' : 'offline'}>{hostOnline ? 'ONLINE' : 'OFFLINE'}</b></div>
          <p>{windowsDevice?.last_seen_at ? `Last seen ${relativeTime(windowsDevice.last_seen_at)} · v${windowsDevice.app_version || '?'}` : 'Open project.X on Windows while signed into the same account.'}</p>
        </section>
        <section className="companion-setting-card companion-model-card">
          <small>HOW CONNECTIONS WORK</small>
          <div className="companion-model-row"><span>Cloud account</span><b className="online">SIGNED IN</b></div>
          <div className="companion-model-row"><span>Windows host</span><b className={hostOnline ? 'online' : 'offline'}>{hostOnline ? 'ONLINE' : 'OFFLINE'}</b></div>
          <div className="companion-model-row"><span>This Companion</span><b className="online">{companionPlatform().toUpperCase()}</b></div>
          <p>Cloud keeps project records in sync. Windows performs local filesystem, Git, build and ZIP-import work. This Companion requests and monitors those actions.</p>
        </section>
        <section className="companion-setting-card companion-provider-card">
          <small>VERCEL + GITHUB</small>
          <div className="companion-model-row"><span>Vercel</span><b className={vercelState?.connected ? 'online' : 'offline'}>{vercelState ? (vercelState.connected ? `CONNECTED · ${vercelState.resourceCount} PROJECTS` : vercelState.status.toUpperCase()) : 'NOT CHECKED'}</b></div>
          <div className="companion-model-row"><span>GitHub</span><b className={githubState?.connected ? 'online' : 'offline'}>{githubState ? (githubState.connected ? `CONNECTED · ${githubState.resourceCount} REPOS` : githubState.status.toUpperCase()) : 'NOT CHECKED'}</b></div>
          {(vercelState?.message || githubState?.message) && <p>{vercelState?.connected ? githubState?.message : vercelState?.message}</p>}
          <div className="companion-settings-actions">
            <button type="button" disabled={providerBusy} onClick={() => void refreshProviders()}>{providerBusy ? 'Checking…' : 'Check connections'}</button>
            <button type="button" disabled={providerBusy} onClick={() => void authorizeProvider('vercel')}>{vercelState?.connected ? 'Re-authorize Vercel' : 'Authorize Vercel'}</button>
            <button type="button" disabled={providerBusy} onClick={() => void authorizeProvider('github')}>{githubState?.connected ? 'Re-authorize GitHub' : 'Authorize GitHub'}</button>
            <button type="button" onClick={openPackage}>Send project ZIP</button>
          </div>
          <p>ZIPs go to your Windows host for import; Vercel deploys from a linked GitHub repo. Authorizing opens your browser — project.X watches for completion.</p>
          {deployments.length > 0 && <div className="companion-deployment-list">{deployments.slice(0, 8).map((deployment) => <button key={deployment.id} type="button" onClick={() => void safeOpen(deployment.url)}><span><strong>{deployment.name}</strong><small>{deployment.state} · {deployment.url}</small></span><b>↗</b></button>)}</div>}
          {vercelState?.connected && projects.filter((project) => !project.archived).slice(0, 12).map((project) => <div className="companion-model-row" key={project.client_id}><span>{project.name}</span><button type="button" disabled={providerBusy || !project.repo_url} title={project.repo_url ? 'Deploy preview to Vercel' : 'Link a GitHub repo to deploy'} onClick={() => void deployToVercel(project)}>Deploy preview</button></div>)}
        </section>
        <section className="companion-setting-card">
          <small>SWITCH ACCOUNT</small>
          <div className="companion-oauth-actions">
            <button type="button" disabled={busy} onClick={() => void oauthLogin('google')}>Continue with Google</button>
            <button type="button" disabled={busy} onClick={() => void oauthLogin('github')}>Continue with GitHub</button>
          </div>
          {oauthPending && <div className="companion-return-link">
            <label>Return link from the browser<input type="text" autoComplete="off" placeholder="projectx://auth#access_token=…" value={returnLink} onChange={(event) => setReturnLink(event.target.value)} /></label>
            <button type="button" disabled={busy} onClick={() => void finishOAuthFromLink()}>Finish sign-in</button>
          </div>}
          <p aria-live="polite">{message}</p>
        </section>
        <section className="companion-setting-card">
          <small>PACKAGE HANDOFF</small><label className="companion-settings-toggle"><span><b>Install dependencies on PC</b><small>Default for project ZIP handoff</small></span><input type="checkbox" checked={installDeps} onChange={(event) => setInstallDeps(event.target.checked)}/></label>
        </section>
        <section className="companion-setting-card">
          <small>ACCOUNT</small><div><span>{session.user.email || 'Signed in'}</span><b>CONNECTED</b></div>
          <div className="companion-settings-actions"><button type="button" disabled={refreshing} onClick={() => void refresh()}>{refreshing ? 'Refreshing…' : 'Refresh cloud + devices'}</button><button type="button" onClick={() => setOnboardingOpen(true)}>Companion guide</button><button className="danger" type="button" onClick={() => void logout()}>Sign out</button></div>
        </section>
        <p className="companion-settings-foot">Device ID: {deviceId()}</p>
      </section>}
    </section>

    <nav className="companion-bottom-nav" aria-label="Companion navigation">
      <button type="button" className={tab === 'projects' ? 'active' : ''} onClick={() => setTab('projects')}><span>▦</span><small>Projects</small></button>
      <button type="button" className={tab === 'actions' ? 'active' : ''} onClick={() => setTab('actions')}><span>↯</span><small>Actions</small>{pendingActions.length > 0 && <i>{pendingActions.length}</i>}</button>
      <button type="button" className="send" onClick={openPackage}><span>＋</span><small>Send ZIP</small></button>
      <button type="button" className={tab === 'activity' ? 'active' : ''} onClick={() => setTab('activity')}><span>◴</span><small>Activity</small></button>
      <button type="button" className={tab === 'settings' ? 'active' : ''} onClick={() => setTab('settings')}><span>⚙</span><small>Settings</small></button>
    </nav>

    {packageOpen && <div className="companion-package-backdrop" onMouseDown={() => !busy && setPackageOpen(false)}>
      <section className="companion-package-sheet" role="dialog" aria-modal="true" aria-label="Send project ZIP" onMouseDown={(event) => event.stopPropagation()}>
        <header><div><small>CLOUD HANDOFF</small><strong>Send project ZIP</strong></div><button type="button" disabled={busy} onClick={() => setPackageOpen(false)} aria-label="Close">×</button></header>
        {packageStep === 'setup' ? <>
          <div className="companion-package-step"><span>1</span><div><strong>Choose handoff</strong><small>ZIP upload limit: 100 MB</small></div></div>
          <div className="companion-mode-switch"><button className={packageMode === 'create' ? 'active' : ''} type="button" onClick={() => setPackageMode('create')}>Create new</button><button className={packageMode === 'update' ? 'active' : ''} type="button" onClick={() => setPackageMode('update')}>Update existing</button></div>
          {packageMode === 'update' && <label>Target project<select value={packageTarget} onChange={(event) => setPackageTarget(event.target.value)}><option value="">Choose project…</option>{projects.filter((project) => !project.archived).map((project) => <option key={project.client_id} value={project.client_id}>{project.name}</option>)}</select></label>}
          <label className="companion-file-picker"><span>{packageFile ? `${packageFile.name} · ${(packageFile.size / 1024 / 1024).toFixed(1)} MB` : 'Choose ZIP from phone'}</span><input type="file" accept=".zip,application/zip,application/x-zip-compressed,application/octet-stream" onClick={(event) => { event.currentTarget.value = '' }} onChange={(event) => setPackageFile(event.target.files?.[0] || null)}/></label>
          {packageFileError && <p className="companion-package-error">{packageFileError}</p>}
          <label className="companion-install-toggle"><input type="checkbox" checked={installDeps} onChange={(event) => setInstallDeps(event.target.checked)}/><span>Install detected dependencies on PC</span></label>
          <p>{windowsDevice ? `${hostOnline ? 'Online target' : 'Offline queue'} → ${windowsDevice.name}` : 'Open project.X Windows once to register a target PC.'}</p>
          <button className="companion-package-send" type="button" disabled={!packageReady} onClick={() => setPackageStep('review')}>Review handoff</button>
        </> : <>
          <div className="companion-package-step"><span>2</span><div><strong>Review before upload</strong><small>Upload and Windows import are separate stages.</small></div></div>
          <dl className="companion-package-review">
            <div><dt>Mode</dt><dd>{packageMode === 'create' ? 'Create new project' : 'Update existing project'}</dd></div>
            <div><dt>ZIP</dt><dd>{packageFile?.name} · {packageFile ? (packageFile.size / 1024 / 1024).toFixed(1) : '0'} MB</dd></div>
            {packageMode === 'update' && <div><dt>Project</dt><dd>{projects.find((project) => project.client_id === packageTarget)?.name || 'Not selected'}</dd></div>}
            <div><dt>Windows host</dt><dd>{windowsDevice?.name || 'Not registered'} · {hostOnline ? 'online' : 'will queue offline'}</dd></div>
            <div><dt>Dependencies</dt><dd>{installDeps ? 'Install after import' : 'Do not install'}</dd></div>
          </dl>
          {busy && uploadProgress && <div className="companion-upload-progress" role="status" aria-live="polite"><div><span>{uploadProgress.stage === 'hashing' ? 'Creating integrity checksum' : uploadProgress.stage === 'verifying' ? 'Upload complete' : `Uploading · attempt ${uploadProgress.attempt}`}</span><b>{uploadProgress.percent}%</b></div><progress max="100" value={uploadProgress.percent}/><small>{uploadProgress.stage === 'uploading' ? `${(uploadProgress.loaded/1024/1024).toFixed(1)} of ${(uploadProgress.total/1024/1024).toFixed(1)} MB` : 'The Windows host will verify this SHA-256 checksum before import.'}</small></div>}
          <div className="companion-package-review-actions"><button type="button" disabled={busy} onClick={() => setPackageStep('setup')}>Back</button><button className="companion-package-send" type="button" disabled={busy || !packageReady} onClick={() => void sendPackage()}>{busy ? 'Uploading securely…' : 'Upload + send to Windows'}</button></div>
        </>}
      </section>
    </div>}
    {launchProject && <div className="companion-package-backdrop" onMouseDown={() => !busy && setLaunchProject(null)}>
      <section className="companion-package-sheet companion-launch-sheet" role="dialog" aria-modal="true" aria-label={`Launch ${launchProject.name}`} onMouseDown={(event) => event.stopPropagation()}>
        <header><div><small>RUN DESTINATION</small><strong>Launch {launchProject.name}</strong></div><button type="button" disabled={busy} onClick={() => setLaunchProject(null)} aria-label="Close">×</button></header>
        <button className="companion-launch-choice" type="button" disabled={busy} onClick={() => void launch('pc')}><b>PC</b><span>Start the local dev server and open it inside project.X Preview on Windows.</span></button>
        <button className="companion-launch-choice" type="button" disabled={busy} onClick={() => void launch('mobile')}><b>Mobile device</b><span>Start a LAN-accessible dev server and load it in this companion. Phone and PC must be on the same private network.</span></button>
        <p>For off-network access, use the project’s Published link or configure an authenticated HTTPS tunnel outside project.X.</p>
      </section>
    </div>}
    {onboardingOpen && <CompanionOnboarding onClose={closeOnboarding}/>} 
    {mobilePreview && <div className="companion-mobile-preview">
      <header><div><small>VERIFIED LAN PREVIEW</small><strong>{mobilePreview.name}</strong><span>{mobilePreview.url}</span></div><nav><button type="button" aria-label="Close preview" onClick={() => setMobilePreview(null)}>×</button></nav></header>
      <section className="companion-preview-launch"><div className="preview-orbit" aria-hidden="true"><i/><b>↗</b></div><small>RUNNING FROM YOUR PC</small><h2>Open the live project on this phone.</h2><p>project.X verified that the development server is listening on your PC's local network. The device browser is used so Android does not block the HTTP development stream inside an embedded secure frame.</p><button type="button" onClick={() => void safeOpen(mobilePreview.url)}>Open live preview</button><a className="companion-preview-url" href={mobilePreview.url} onClick={(event) => { event.preventDefault(); void safeOpen(mobilePreview.url) }}>{mobilePreview.url}</a><span>Keep both devices on the same Wi-Fi. If Windows asks, allow Node on Private networks.</span></section>
    </div>}
  </main>
}
