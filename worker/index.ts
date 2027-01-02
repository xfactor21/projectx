// Cloudflare Workers entry for projectx-api (Jan 1, 2027 migration off
// paused Vercel; branch cloudflare-migration off develop = production API
// branch c215509). Preview-first on workers.dev; no custom domain yet —
// OAuth redirect URIs + Google branding privacy URL still point at
// projectx-api-gray.vercel.app and must be updated by Chris before cutover.
// Serves /api/* via the existing Node req/res handlers in ../api, and
// /privacy from the built static assets. Everything else 404s when
// PROJECTX_API_ONLY is set (mirrors middleware.js on Vercel).
// Env var NAMES: docs/CLOUDFLARE.md — never commit values.
import health from '../api/health'
import analytics from '../api/analytics'
import oauthReturn from '../api/oauth-return'
import providerCallback from '../api/provider-callback'
import providerConnect from '../api/provider-connect'
import providerResources from '../api/provider-resources'
import providerStatus from '../api/provider-status'
import providerToken from '../api/provider-token'
import vercelDeploy from '../api/vercel-deploy'
import vercelProjects from '../api/vercel-projects'
// @ts-ignore - plain .mjs adapter shared with the Business Software ports
import { syncProcessEnv, runNodeHandler } from './adapter.mjs'

const ROUTES: Record<string, any> = {
  '/api/health': health,
  '/api/analytics': analytics,
  '/api/oauth-return': oauthReturn,
  '/api/provider-callback': providerCallback,
  '/api/provider-connect': providerConnect,
  '/api/provider-resources': providerResources,
  '/api/provider-status': providerStatus,
  '/api/provider-token': providerToken,
  '/api/vercel-deploy': vercelDeploy,
  '/api/vercel-projects': vercelProjects,
}

export default {
  async fetch(request: Request, env: any) {
    syncProcessEnv(env)
    const url = new URL(request.url)
    const handler = ROUTES[url.pathname]
    if (handler) {
      try {
        const { response } = await runNodeHandler(handler, request)
        return response
      } catch (error) {
        console.error(`projectx-api ${url.pathname} failed`, error)
        return Response.json({ error: 'Internal error' }, { status: 500 })
      }
    }
    if (url.pathname.startsWith('/api/')) {
      return Response.json({ error: 'Not found' }, { status: 404 })
    }
    if (url.pathname === '/privacy' || url.pathname === '/privacy.html') {
      const assetUrl = new URL('/privacy.html', url.origin)
      return env.ASSETS.fetch(new Request(assetUrl, request))
    }
    const apiOnly = String(env.PROJECTX_API_ONLY || process.env.PROJECTX_API_ONLY || '')
    if (apiOnly && apiOnly !== 'false' && apiOnly !== '0') {
      return Response.json({ error: 'Not found' }, { status: 404 })
    }
    return env.ASSETS.fetch(request)
  },
}
