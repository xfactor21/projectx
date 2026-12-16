import { getDesktopHost } from './desktop'

// Native project.X builds (Tauri desktop, Capacitor phone) have no HTTP
// server of their own, so a bare relative /api fetch cannot reach the
// hosted API. Every service that calls /api/... must go through apiUrl().
//
// v3.11: there is deliberately NO default origin. The previous default was
// the hosted *web UI* deployment, which is paused (503) while the web app is
// hidden — native builds blindly calling it produced "service unavailable /
// Failed to fetch" for GitHub and Vercel. The API must be its own non-paused
// deployment (see docs/api-deployment-v311.md) injected at build time via
// VITE_PROJECTX_API_ORIGIN. Without it, native API features fail with a
// clear, honest message instead of a raw network error.
export const HOSTED_API_ORIGIN = (import.meta.env.VITE_PROJECTX_API_ORIGIN || '').replace(/\/$/, '')

export const API_NOT_CONFIGURED_MESSAGE =
  'The project.X API backend is not configured in this build (VITE_PROJECTX_API_ORIGIN is missing), ' +
  'so GitHub/Vercel authorization cannot run. The hosted web UI is paused on purpose and is not the API. ' +
  'Deploy the separate API project (docs/api-deployment-v311.md) and rebuild with its origin. Email sign-in still works.'

export function isNativeShell(): boolean {
  if (getDesktopHost()) return true
  return Boolean((window as Window & { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.())
}

export function isApiConfigured(nativeShell: boolean = isNativeShell()): boolean {
  return !nativeShell || Boolean(HOSTED_API_ORIGIN)
}

export function resolveApiUrl(path: string, nativeShell: boolean, origin: string = HOSTED_API_ORIGIN): string {
  if (!nativeShell) return path
  if (!origin) throw new Error(API_NOT_CONFIGURED_MESSAGE)
  return `${origin}${path}`
}

export function apiUrl(path: string): string {
  return resolveApiUrl(path, isNativeShell())
}

/**
 * fetch() against the project.X API with failures translated into a clear
 * backend message. A paused deployment answers 503 with an HTML page and a
 * dead origin rejects with "Failed to fetch" — neither should reach the UI.
 */
export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  let response: Response
  try {
    response = await fetch(apiUrl(path), init)
  } catch (error) {
    if (error instanceof Error && error.message === API_NOT_CONFIGURED_MESSAGE) throw error
    throw new Error(
      `The project.X API backend is unreachable${HOSTED_API_ORIGIN ? ` at ${HOSTED_API_ORIGIN}` : ''}. ` +
      'It may be paused or not deployed yet — GitHub/Vercel authorization needs the separate non-paused API deployment ' +
      '(docs/api-deployment-v311.md). Email sign-in and local projects still work.',
    )
  }
  if (response.status === 503) {
    const contentType = response.headers.get('content-type') || ''
    if (!contentType.includes('application/json')) {
      throw new Error(
        'The project.X API backend returned 503 (paused deployment). GitHub/Vercel authorization needs the separate ' +
        'non-paused API deployment — see docs/api-deployment-v311.md. Email sign-in and local projects still work.',
      )
    }
  }
  return response
}
