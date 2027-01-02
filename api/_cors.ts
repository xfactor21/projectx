/// <reference types="node" />

const ALLOWED_ORIGINS = new Set([
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
  'http://localhost',
  'https://localhost',
  'capacitor://localhost',
  'https://projectx-xfactor21s-projects.vercel.app',
])

export function applyProviderCors(request: any, response: any): boolean {
  const origin = String(request.headers?.origin || '')
  const configuredOrigins = String(process.env.PROJECTX_WEB_ORIGINS || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
  const allowed = new Set([...ALLOWED_ORIGINS, ...configuredOrigins])
  if (origin && allowed.has(origin)) {
    response.setHeader('Access-Control-Allow-Origin', origin)
    response.setHeader('Vary', 'Origin')
  }
  response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
  response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  response.setHeader('Access-Control-Max-Age', '600')
  if (request.method === 'OPTIONS') {
    response.status(204).end()
    return true
  }
  return false
}

export function requestOrigin(_request: any): string {
  const configured = String(process.env.PROJECTX_API_ORIGIN || '').trim()
  if (!configured) throw new Error('PROJECTX_API_ORIGIN must be configured for provider OAuth callbacks.')
  let parsed: URL
  try { parsed = new URL(configured) } catch { throw new Error('PROJECTX_API_ORIGIN is not a valid URL.') }
  const local = ['localhost', '127.0.0.1'].includes(parsed.hostname)
  if ((parsed.protocol !== 'https:' && !(local && parsed.protocol === 'http:')) ||
      parsed.username || parsed.password || parsed.search || parsed.hash ||
      (parsed.pathname !== '/' && parsed.pathname !== '')) {
    throw new Error('PROJECTX_API_ORIGIN must be a canonical HTTPS origin (or localhost for development).')
  }
  return parsed.origin
}
