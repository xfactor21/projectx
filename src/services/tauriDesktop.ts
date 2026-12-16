import type {
  ArtworkCandidate,
  DesktopHostBridge,
  DesktopProjectSummary,
  DesktopRelocationResult,
  ProjectInitializationResult,
  ProjectRelocation,
  ProjectRunResult,
  ProjectFileEntry,
  GitHistoryEntry,
  ToolStatus,
  ZipMergePreview,
  ZipMergeResult,
  WorkspaceBackupFile,
} from './desktop'
import { APP_VERSION } from '../version'

type TauriInternals = { invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> }
declare global { interface Window { __TAURI_INTERNALS__?: TauriInternals } }
function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const internals = window.__TAURI_INTERNALS__
  if (!internals) return Promise.reject(new Error('project.X desktop host is not available.'))
  return internals.invoke<T>(command, args)
}

export function installTauriDesktopBridge(): boolean {
  if (!window.__TAURI_INTERNALS__) return false
  const bridge: DesktopHostBridge = {
    version: APP_VERSION,
    selectProjectFolder: () => invoke<DesktopProjectSummary | null>('select_project_folder'),
    inspectProject: (path) => invoke<DesktopProjectSummary>('inspect_project', { path }),
    moveProjectIntoWorkspace: (path) => invoke<DesktopRelocationResult>('move_project_into_workspace', { path }),
    restoreProjectLocation: (managedPath) => invoke<DesktopRelocationResult>('restore_project_location', { managedPath }),
    listProjectRelocations: () => invoke<ProjectRelocation[]>('list_project_relocations'),
    selectZipFile: () => invoke<string | null>('select_zip_file'),
    initializeZipProject: (zipPath, install) => invoke<ProjectInitializationResult>('initialize_zip_project', { zipPath, install }),
    cloneGitHubProject: (repoUrl, name) => invoke<ProjectInitializationResult>('clone_github_project', { repoUrl, name }),
    previewZipMerge: (zipPath, targetPath) => invoke<ZipMergePreview>('preview_zip_merge', { zipPath, targetPath }),
    applyZipMerge: (zipPath, targetPath) => invoke<ZipMergeResult>('apply_zip_merge', { zipPath, targetPath }),
    createViteProject: (name, template) => invoke<ProjectInitializationResult>('create_vite_project', { name, template }),
    runDevProject: (path, script, networkAccess = false) => invoke<ProjectRunResult>('run_preview_project', { path, script, networkAccess }),
    stopDevProject: (pid) => invoke<{ ok: boolean; output: string }>('stop_preview_project', { pid }),
    discoverProjectArtwork: (path) => invoke<ArtworkCandidate[]>('discover_project_artwork', { path }),
    listProjectFiles: (root, relativePath) => invoke<ProjectFileEntry[]>('list_project_files', {root, relativePath}),
    readProjectText: (root, relativePath) => invoke<string>('read_project_text', {root, relativePath}),
    openProjectFile: (root, relativePath) => invoke<void>('open_project_file', {root, relativePath}),
    toolchainPreflight: () => invoke<ToolStatus[]>('toolchain_preflight'),
    downloadRemotePackage: (url, fileName, expectedSha256) => invoke<string>('download_remote_package', { url, fileName, expectedSha256 }),
    removeRemotePackage: (path) => invoke<void>('remove_remote_package', { path }),
    saveSecureSession: (content) => invoke<void>('save_secure_session', { content }),
    loadSecureSession: () => invoke<string | null>('load_secure_session'),
    clearSecureSession: () => invoke<void>('clear_secure_session'),
    openPreviewWindow: async (projectId, projectName, url, pid) => {
      window.dispatchEvent(new CustomEvent('projectx:open-preview', { detail: { projectId, projectName, url, pid } }))
    },
    openExternalPreview: (url) => invoke<void>('open_preview_window', { projectId: 'external', projectName: 'Preview', url }),
    openExternalUrl: (url) => invoke<void>('open_external_url', { url }),
    renameProjectFolder: (path, newName) => invoke<DesktopProjectSummary>('rename_project_folder', { path, newName }),
    deleteProjectFolder: (path) => invoke<void>('delete_project_folder', { path }),
    openInExplorer: (path) => invoke<void>('open_in_explorer', { path }),
    openInTerminal: (path) => invoke<void>('open_in_terminal', { path }),
    gitStatus: (path) => invoke<DesktopProjectSummary['git']>('git_status', { path }),
    gitCommit: (path, message) => invoke<{ ok: boolean; output: string }>('git_commit', { path, message }),
    gitPush: (path) => invoke<{ ok: boolean; output: string }>('git_push', { path }),
    gitFetch: (path) => invoke<{ ok: boolean; output: string }>('git_fetch', { path }),
    gitPull: (path) => invoke<{ ok: boolean; output: string }>('git_pull', { path }),
    gitHistory: (path) => invoke<GitHistoryEntry[]>('git_history', { path }),
    runScript: (path, script) => invoke<{ ok: boolean; output: string }>('run_script', { path, script }),
    saveWorkspaceBackup: (content, suggestedName) => invoke<string | null>('save_workspace_backup', { content, suggestedName }),
    selectWorkspaceBackup: () => invoke<WorkspaceBackupFile | null>('select_workspace_backup'),
  }
  window.projectXDesktop = bridge
  return true
}
