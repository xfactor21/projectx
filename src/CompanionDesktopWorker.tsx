import { useEffect } from 'react'
import { getDesktopHost } from './services/desktop'
import { approveRemoteAction, claimPendingActions, listCompanionDevices, listRemoteActions, registerCompanionDevice, transitionRemoteAction } from './services/companion'
import { createCompanionZipSignedUrl, deleteCompanionZip } from './services/companionPackages'
import { getFreshSession, loadSession, upsertCloudProjects } from './services/supabase'
import { projectInventorySignature, reconcileCloudProjectInventory, syncLocalProjects } from './services/projectCloudSync'
import type { RemoteAction } from './services/companion'
import type { DesktopProjectSummary } from './services/desktop'
import { persistRunTasks, readRunTasks, recordRunTask } from './services/runTasks'

const DEVICE_KEY = 'projectx.desktop.device.v1'
const LOCAL_KEY = 'projectx.local.sources.v1'
const PROJECTS_KEY = 'projectx.projects.v1'
const HOST_STATUS_KEY = 'projectx.companion.host-status.v1'
const COMPANION_FRESH_MS = 30_000
const CLOUD_RECONCILE_MS = 15_000

type LocalSource = {
  projectId: string
  kind: 'desktop' | 'browser' | 'managed' | 'zip' | 'generated'
  path?: string
  scripts?: string[]
  label?: string
}

type StoredProject = Record<string, unknown> & { id: string; name?: string }

function requireSuccessfulResult(result: unknown) {
  if (typeof result === 'object' && result && 'ok' in result && (result as { ok?: unknown }).ok === false) {
    throw new Error(String((result as { output?: unknown }).output || 'Desktop action failed.'))
  }
  return result
}

function errorMessage(error: unknown) {
  if (error instanceof Error) return error.message
  if (typeof error === 'string' && error.trim()) return error.trim()
  try { return JSON.stringify(error) || 'Desktop action failed.' } catch { return 'Desktop action failed.' }
}

function preferredRunScript(scripts: string[] = []) {
  return ['dev', 'web', 'start', 'serve'].find((script) => scripts.includes(script)) || ''
}

function approvalPrompt(action: RemoteAction) {
  const details = [
    `Action: ${action.action_type}`,
    `Project: ${action.project_client_id || 'Account-level action'}`,
    `Requested by device: ${action.requested_by_device_id || 'Unknown'}`,
    typeof action.payload?.script === 'string' ? `Script: ${action.payload.script}` : '',
    typeof action.payload?.message === 'string' ? `Commit message: ${action.payload.message}` : '',
    typeof action.payload?.destination === 'string' ? `Destination: ${action.payload.destination}` : '',
    typeof action.payload?.fileName === 'string' ? `Package: ${action.payload.fileName}` : '',
  ].filter(Boolean)
  return window.confirm(`Approve this Companion action on the Windows host?\\n\\n${details.join('\\n')}\\n\\nOnly approve actions you recognize.`)
}

function desktopDeviceId() {
  try {
    const existing = localStorage.getItem(DEVICE_KEY)
    if (existing) return existing
    const next = `windows-${crypto.randomUUID()}`
    localStorage.setItem(DEVICE_KEY, next)
    return next
  } catch { return `windows-${Date.now()}` }
}

function readArray<T>(key: string): T[] {
  try { const value = JSON.parse(localStorage.getItem(key) || '[]'); return Array.isArray(value) ? value : [] }
  catch { return [] }
}
function localSources(): LocalSource[] { return readArray<LocalSource>(LOCAL_KEY).filter((item) => item.kind !== 'browser' && Boolean(item.path)) }
function localSource(projectId?: string | null): LocalSource | null { return projectId ? localSources().find((item) => item.projectId === projectId) || null : null }
function newProjectId(name: string) { return `remote-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')}-${Date.now().toString().slice(-6)}` }

function publishHostStatus(
  status: 'connecting' | 'online' | 'error',
  detail: string,
  projectCount = 0,
  extra: { hostOnline?: boolean; cloudOnline?: boolean; companionConnected?: boolean; companionLastSeenAt?: string | null; cloudProjectCount?: number; localProjectCount?: number } = {},
) {
  const value = { status, detail, projectCount, updatedAt: new Date().toISOString(), ...extra }
  localStorage.setItem(HOST_STATUS_KEY, JSON.stringify(value))
  window.dispatchEvent(new CustomEvent('projectx:companion-status', { detail: value }))
}

async function registerInitializedProject(summary: DesktopProjectSummary) {
  const id = newProjectId(summary.name)
  const projects = readArray<StoredProject>(PROJECTS_KEY)
  const sources = readArray<LocalSource>(LOCAL_KEY)
  const project = {
    id,
    name: summary.name,
    kicker: 'Created from companion',
    description: 'ZIP sent through project.X Companion and initialized on this Windows host.',
    status: 'Building',
    stack: summary.frameworkHints || [],
    accent: 'violet',
    updated: 'Just now',
    progress: 10,
    favorite: false,
    archived: false,
    repoUrl: summary.git?.remote?.replace(/\.git$/i, '') || '',
    liveUrl: '',
    notes: 'Companion package handoff',
    coverUrl: '',
  }
  localStorage.setItem(PROJECTS_KEY, JSON.stringify([project, ...projects]))
  localStorage.setItem(LOCAL_KEY, JSON.stringify([...sources, { projectId: id, kind: 'zip', path: summary.path, label: summary.path, scripts: summary.scripts || [] }]))
  window.dispatchEvent(new CustomEvent('projectx:projects-changed'))
  const session = loadSession()
  if (session) {
    try {
      await upsertCloudProjects([{ user_id: session.user.id, client_id: id, name: summary.name, kicker: 'Created from companion', description: 'ZIP initialized remotely on project.X Windows.', status: 'Building', stack: summary.frameworkHints || [], accent: 'violet', progress: 10, favorite: false, archived: false, repo_url: summary.git?.remote?.replace(/\.git$/i, '') || '', live_url: '', notes: 'Companion package handoff' }], session)
    } catch { /* Local creation succeeded even if cloud record refresh fails. */ }
  }
  return id
}

function refreshUpdatedProject(projectId: string, summary: DesktopProjectSummary) {
  const projects = readArray<StoredProject>(PROJECTS_KEY).map((project) => project.id === projectId ? { ...project, name: summary.name || project.name, stack: summary.frameworkHints || [], updated: 'Just now' } : project)
  const sources = readArray<LocalSource>(LOCAL_KEY).map((source) => source.projectId === projectId ? { ...source, path: summary.path, label: summary.path, scripts: summary.scripts || [] } : source)
  localStorage.setItem(PROJECTS_KEY, JSON.stringify(projects))
  localStorage.setItem(LOCAL_KEY, JSON.stringify(sources))
  window.dispatchEvent(new CustomEvent('projectx:projects-changed'))
}

async function execute(action: RemoteAction) {
  const desktop = getDesktopHost()
  if (!desktop || !action.id) return
  const source = localSource(action.project_client_id)
  try {
    let result: unknown
    if (action.action_type === 'package.create_project' || action.action_type === 'package.update_project') {
      const storagePath = String(action.payload?.storagePath || '')
      const fileName = String(action.payload?.fileName || 'companion-project.zip')
      if (!storagePath) throw new Error('Companion package storage path is missing.')
      if (action.action_type === 'package.update_project' && !source?.path) throw new Error('The target project is not linked to an authorized folder on this Windows device.')
      await transitionRemoteAction(action.id, desktopDeviceId(), 'running', 'running', { stage: 'Preparing secure package download.' })
      const signedUrl = await createCompanionZipSignedUrl(storagePath, 600)
      const expectedSha256 = String(action.payload?.sha256 || '')
      const localZip = await desktop.downloadRemotePackage(signedUrl, fileName, expectedSha256)
      try {
        if (action.action_type === 'package.create_project') {
          await transitionRemoteAction(action.id, desktopDeviceId(), 'running', 'running', { stage: action.payload?.installDeps === false ? 'Validating and importing project files.' : 'Importing project and installing detected dependencies.' })
          const initialized = await desktop.initializeZipProject(localZip, action.payload?.installDeps !== false)
          const createdProjectId = await registerInitializedProject(initialized.summary)
          result = { createdProjectId, summary: initialized.summary, install: initialized.install || null }
        } else {
          await transitionRemoteAction(action.id, desktopDeviceId(), 'running', 'running', { stage: 'Validating and merging project files.' })
          const merged = await desktop.applyZipMerge(localZip, source!.path!)
          refreshUpdatedProject(action.project_client_id!, merged.summary)
          result = { summary: merged.summary, addedCount: merged.addedCount, replacedCount: merged.replacedCount, backupPath: merged.backupPath }
        }
      } finally {
        await desktop.removeRemotePackage(localZip).catch(() => undefined)
      }
      await deleteCompanionZip(storagePath).catch(() => undefined)
    } else {
      if (!source?.path) throw new Error('This project is not linked to an authorized folder on this Windows device.')
      switch (action.action_type) {
        case 'project.open_explorer': result = await desktop.openInExplorer(source.path); break
        case 'project.open_terminal': result = await desktop.openInTerminal(source.path); break
        case 'git.status': result = await desktop.gitStatus(source.path); break
        case 'git.push': result = await desktop.gitPush(source.path); break
        case 'git.commit': {
          const message = String(action.payload?.message || '').trim()
          if (!message) throw new Error('Commit message is required.')
          result = await desktop.gitCommit(source.path, message)
          break
        }
        case 'script.run': {
          const script = String(action.payload?.script || '').trim()
          if (!script || !source.scripts?.includes(script)) throw new Error('Requested script is not available for this local project.')
          result = await desktop.runScript(source.path, script)
          break
        }
        case 'project.launch': {
          const destination = String(action.payload?.destination || 'pc')
          const script = preferredRunScript(source.scripts)
          if (!script) throw new Error('This project has no supported dev, web, start or serve script.')
          await transitionRemoteAction(action.id, desktopDeviceId(), 'running', 'running', { stage: destination === 'mobile' ? 'Starting a LAN-accessible dev server.' : 'Starting the project.X dev server.' })
          const run = await desktop.runDevProject(source.path, script, destination === 'mobile')
          requireSuccessfulResult(run)
          if (!run.pid || !run.url) throw new Error('The dev server started without a usable preview URL.')
          const project = readArray<StoredProject>(PROJECTS_KEY).find((item) => item.id === action.project_client_id)
          recordRunTask({ projectId: action.project_client_id!, projectName: String(project?.name || 'Project'), path: source.path, result: run })
          if (destination === 'pc') await desktop.openPreviewWindow(action.project_client_id!, String(project?.name || 'Project'), run.url, run.pid)
          if (destination === 'mobile' && !run.lanUrl) throw new Error('The Windows host could not determine a LAN preview address. Check that the PC has an active private network connection.')
          result = { pid: run.pid, url: run.url, mobileUrl: run.lanUrl || null, destination, script }
          break
        }
        case 'project.stop': {
          const task = readRunTasks().find((item) => item.projectId === action.project_client_id)
          if (!task) throw new Error('No project.X-owned process is running for this project on the Windows host.')
          const stopped = await desktop.stopDevProject(task.pid)
          requireSuccessfulResult(stopped)
          persistRunTasks(readRunTasks().filter((item) => item.projectId !== action.project_client_id))
          result = { output: stopped.output || 'Project stopped.', stoppedPid: task.pid }
          break
        }
        case 'project.restart': {
          const current = readRunTasks().find((item) => item.projectId === action.project_client_id)
          if (current) {
            const stopped = await desktop.stopDevProject(current.pid)
            requireSuccessfulResult(stopped)
            persistRunTasks(readRunTasks().filter((item) => item.projectId !== action.project_client_id))
          }
          const script = preferredRunScript(source.scripts)
          if (!script) throw new Error('This project has no supported dev, web, start or serve script.')
          const destination = String(action.payload?.destination || 'pc')
          const run = await desktop.runDevProject(source.path, script, destination === 'mobile')
          requireSuccessfulResult(run)
          if (!run.pid || !run.url) throw new Error('The project restarted without a usable preview URL.')
          const project = readArray<StoredProject>(PROJECTS_KEY).find((item) => item.id === action.project_client_id)
          recordRunTask({ projectId: action.project_client_id!, projectName: String(project?.name || 'Project'), path: source.path, result: run })
          result = { pid: run.pid, url: run.url, mobileUrl: run.lanUrl || null, destination, script, restarted: true }
          break
        }
        default: throw new Error(`Unsupported remote action: ${action.action_type}`)
      }
    }
    await transitionRemoteAction(action.id, desktopDeviceId(), 'running', 'succeeded', { result: requireSuccessfulResult(result) ?? null })
  } catch (error) {
    await transitionRemoteAction(action.id, desktopDeviceId(), 'running', 'failed', { error: errorMessage(error) })
  }
}

export default function CompanionDesktopWorker() {
  const desktop = getDesktopHost()

  useEffect(() => {
    if (!desktop) return
    const hostVersion = desktop.version
    const id = desktopDeviceId()
    let stopped = false
    let running = false
    let syncedInventory = ''
    let lastReconciledAt = 0
    let lastCloudProjectCount = 0

    async function tick() {
      if (stopped || running || !loadSession()) return
      running = true
      try {
        publishHostStatus('connecting', 'Refreshing project.X Cloud and Companion presence.', 0, { hostOnline: true, cloudOnline: false, companionConnected: false })
        const session = await getFreshSession(loadSession())
        if (!session) return
        const sources = localSources()
        let cloudProjectCount = lastCloudProjectCount
        if (Date.now() - lastReconciledAt >= CLOUD_RECONCILE_MS) {
          const reconciled = await reconcileCloudProjectInventory(session)
          cloudProjectCount = reconciled.cloudCount
          lastCloudProjectCount = reconciled.cloudCount
          lastReconciledAt = Date.now()
          if (reconciled.changed) syncedInventory = ''
        }
        const inventory = projectInventorySignature()
        if (inventory !== syncedInventory) {
          const synced = await syncLocalProjects(session)
          syncedInventory = projectInventorySignature()
          cloudProjectCount = Math.max(cloudProjectCount, synced.count)
          lastCloudProjectCount = cloudProjectCount
          publishHostStatus('connecting', `Cloud online. Synced ${synced.count} project records. Checking Companion presence…`, synced.count, { hostOnline: true, cloudOnline: true, companionConnected: false, cloudProjectCount, localProjectCount: synced.count })
        }
        await registerCompanionDevice({
          device_id: id,
          name: 'project.X Windows',
          platform: 'windows',
          app_version: hostVersion,
          capabilities: [
            'project.open', 'project.launch', 'project.stop', 'project.restart', 'git.status', 'git.commit', 'git.push', 'script.run', 'package.create', 'package.update',
            ...sources.slice(0, 200).map((source) => `project:${source.projectId}`),
          ],
        })

        const devices = await listCompanionDevices()
        const companions = devices
          .filter((device) => device.platform !== 'windows')
          .sort((a, b) => new Date(b.last_seen_at || 0).getTime() - new Date(a.last_seen_at || 0).getTime())
        const companion = companions[0] || null
        const companionLastSeenAt = companion?.last_seen_at || null
        const companionConnected = Boolean(companionLastSeenAt && Date.now() - new Date(companionLastSeenAt).getTime() < COMPANION_FRESH_MS)

        const authorizedDevices = new Map(devices.map((device) => [device.device_id, device]))
        const pending = (await listRemoteActions(100)).filter((action) =>
          action.status === 'pending' && action.target_device_id === id && Boolean(action.id),
        )
        for (const action of pending) {
          const requester = action.requested_by_device_id ? authorizedDevices.get(action.requested_by_device_id) : null
          if (!requester || requester.platform === 'windows') {
            if (action.id) {
              await transitionRemoteAction(action.id, id, 'pending', 'canceled', {
                reason: 'The requesting Companion device is not registered or is not a mobile client.',
              })
            }
            continue
          }
          if (approvalPrompt(action)) {
            await approveRemoteAction(action.id!, id)
          } else {
            await transitionRemoteAction(action.id!, id, 'pending', 'canceled', {
              reason: 'Rejected locally on the Windows host.',
            })
          }
        }

        const actions = await claimPendingActions(id)
        for (const action of actions) {
          if (action.status !== 'running') continue
          if (!action.requested_by_device_id || !authorizedDevices.has(action.requested_by_device_id)) {
            if (action.id) await transitionRemoteAction(action.id, id, 'running', 'failed', { error: 'The requesting device is not registered to this project.X account.' })
            continue
          }
          await execute(action)
        }

        publishHostStatus(
          companionConnected ? 'online' : 'connecting',
          companionConnected
            ? `Android Companion connected. Windows host online with ${sources.length} local project${sources.length === 1 ? '' : 's'}.`
            : `Windows host online and project.X Cloud is reachable. Companion is not currently connected.`,
          sources.length,
          { hostOnline: true, cloudOnline: true, companionConnected, companionLastSeenAt, cloudProjectCount, localProjectCount: readArray<StoredProject>(PROJECTS_KEY).filter((project)=>!(project as { archived?: boolean }).archived).length },
        )
      } catch (error) {
        const detail = errorMessage(error)
        publishHostStatus('error', detail, 0, { hostOnline: true, cloudOnline: false, companionConnected: false })
      } finally { running = false }
    }

    void tick()
    const timer = window.setInterval(() => void tick(), 8000)
    return () => { stopped = true; window.clearInterval(timer) }
  }, [desktop])

  return null
}
