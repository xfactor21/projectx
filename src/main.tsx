import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './App.css'
import './errorBoundary.css'
import WorkspaceApp from './WorkspaceAppV3.tsx'
import ErrorBoundary from './ErrorBoundary.tsx'
import GitHubDiscoveryModal from './GitHubDiscoveryModal.tsx'
import CompanionApp from './CompanionApp.tsx'
import CompanionDesktopWorker from './CompanionDesktopWorker.tsx'
import ThemeEnvironmentLayer from './ThemeEnvironmentLayer.tsx'
import ArtworkAutoDiscovery from './ArtworkAutoDiscovery.tsx'
import SurfaceCoordinator from './SurfaceCoordinator.tsx'
import UtilityHub from './UtilityHub.tsx'
import SettingsPanel from './SettingsPanelV307.tsx'
import AppSplash from './AppSplash.tsx'
import EmbeddedPreview from './EmbeddedPreview.tsx'
import ConnectionCenter from './ConnectionCenter.tsx'
import { installTauriDesktopBridge } from './services/tauriDesktop'
import { applySettings } from './services/settings'
import { bootstrapSecureSession, completeOAuthFromUrl, completeOAuthRedirect } from './services/supabase'
import { startPlanetXAnalytics } from './services/planetxAnalytics'
import './viewModes.css'
import './immersiveThemes.css'
import './workspaceV2.css'
import './themeEnvironment.css'
import './themeRenderers.css'
import './brandSignature.css'
import './phase3.css'
import './cloudSync.css'
import './githubDiscovery.css'
import './localProjects.css'
import './projectIntel.css'
import './deploymentAnalytics.css'
import './deployDock.css'
import './betaDiagnostics.css'
import './companion.css'
import './companionV2.css'
import './companionBrand.css'
import './companionV17.css'
import './companionLaunch.css'
import './companionV302.css'
import './desktopActions.css'
import './addProjectLauncher.css'
import './themeSensory.css'
import './artworkDock.css'
import './taskConsole.css'
import './runtimeDock.css'
import './interactionSafety.css'
import './stabilization.css'
import './dataBackup.css'
import './workflowFixes.css'
import './v16.css'
import './v18.css'
import './v19.css'
import './uiViewportFixes.css'
import './embeddedPreview.css'
import './v27.css'
import './v28.css'
import './v29.css'
import './phase2Themes.css'
import './themeImmersionRound.css'
import './desktopShellV31.css'
import './providerAuthV31.css'
import './environmentIsolationV31.css'
import './uxStabilizationV32.css'
import './themeSwitcherV301.css'
import './projectHealthV301.css'
import './desktopDensityV303.css'
import './experienceV305.css'
import './experienceV306.css'
import './experienceV307.css'
import './experienceV308.css'
import './experienceV309.css'
import './v311.css'

async function start() {
  installTauriDesktopBridge()
  applySettings()
  startPlanetXAnalytics()

  // Restore the protected desktop cloud session before React reads auth state.
  await bootstrapSecureSession()
  // Complete a Google/GitHub identity sign-in returning from Supabase Auth.
  await completeOAuthRedirect().catch((error) => console.error('OAuth sign-in did not complete.', error))

  // Android Companion: Google/GitHub sign-in returns from the system browser
  // through the projectx://auth deep link (see api/oauth-return.ts).
  const capacitorApp = (window as Window & { Capacitor?: { Plugins?: { App?: {
    addListener(event: string, callback: (data: { url: string }) => void): Promise<unknown>
    getLaunchUrl(): Promise<{ url: string } | undefined>
  } } } }).Capacitor?.Plugins?.App
  if (capacitorApp) {
    const handleDeepLink = (url?: string) => {
      if (!url || !url.startsWith('projectx://auth')) return
      void completeOAuthFromUrl(url)
        .then(() => window.dispatchEvent(new CustomEvent('projectx:supabase-session-changed')))
        .catch((error) => console.error('Deep-link sign-in did not complete.', error))
    }
    void capacitorApp.addListener('appUrlOpen', (data) => handleDeepLink(data.url))
    void capacitorApp.getLaunchUrl().then((launch) => handleDeepLink(launch?.url)).catch(() => undefined)
  }

  window.addEventListener('projectx:open-add-project', () => {
    window.dispatchEvent(new CustomEvent('projectx:open-utility', { detail: { category: 'projects' } }))
    window.setTimeout(() => document.querySelector<HTMLButtonElement>('.project-launcher-fab')?.click(), 100)
  })

  const capacitorNative = Boolean((window as Window & { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.())
  const companionMode = capacitorNative || new URLSearchParams(window.location.search).get('mode') === 'companion'

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ErrorBoundary>
        {companionMode ? <><AppSplash /><CompanionApp /></> : <>
          <AppSplash />
          <ThemeEnvironmentLayer />
          <WorkspaceApp />
          <SurfaceCoordinator />
          <ArtworkAutoDiscovery />
          <CompanionDesktopWorker />
          <EmbeddedPreview />
          <ConnectionCenter />
          <UtilityHub />
          <SettingsPanel />
          <GitHubDiscoveryModal />
        </>}
      </ErrorBoundary>
    </StrictMode>,
  )
}

void start()
