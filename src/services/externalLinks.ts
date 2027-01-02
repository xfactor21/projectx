import { getDesktopHost } from './desktop'

type CapacitorWindow = Window & {
  Capacitor?: {
    isNativePlatform?: () => boolean
    Plugins?: { Browser?: { open(options: { url: string }): Promise<void> } }
  }
}

export function isCapacitorNative(): boolean {
  return Boolean((window as CapacitorWindow).Capacitor?.isNativePlatform?.())
}

/**
 * Open a hosted link in the system browser. OAuth providers (Google in
 * particular) refuse embedded webviews, so native shells must never
 * navigate their own webview to a sign-in page.
 */
export async function openHostedLink(value: string): Promise<void> {
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) throw new Error('Only hosted HTTP and HTTPS links can be opened.')
  const desktop = getDesktopHost()
  if (desktop) {
    await desktop.openExternalUrl(url.toString())
    return
  }
  const capacitor = (window as CapacitorWindow).Capacitor
  if (capacitor?.isNativePlatform?.() && capacitor.Plugins?.Browser) {
    await capacitor.Plugins.Browser.open({ url: url.toString() })
    return
  }
  const anchor = document.createElement('a')
  anchor.href = url.toString()
  anchor.target = '_blank'
  anchor.rel = 'noopener noreferrer'
  anchor.click()
}
