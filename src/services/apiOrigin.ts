import { getDesktopHost } from './desktop'

// Native project.X builds (Tauri desktop, Capacitor phone) have no HTTP
// server of their own, so a bare relative /api fetch cannot reach the
// hosted API. Every service that calls /api/... must go through apiUrl().
// Native builds use the stable production API surface: preview aliases do
// not necessarily carry the production OAuth and cloud-auth environment,
// so they must never be the desktop default.
export const HOSTED_API_ORIGIN = (import.meta.env.VITE_PROJECTX_API_ORIGIN || 'https://projectx-tau-six.vercel.app').replace(/\/$/, '')

export function isNativeShell(): boolean {
  if (getDesktopHost()) return true
  return Boolean((window as Window & { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.())
}

export function resolveApiUrl(path: string, nativeShell: boolean, origin: string = HOSTED_API_ORIGIN): string {
  return nativeShell ? `${origin}${path}` : path
}

export function apiUrl(path: string): string {
  return resolveApiUrl(path, isNativeShell())
}
