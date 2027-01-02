/// <reference types="node" />
import { applyProviderCors } from './_cors.js'

// Liveness/config probe for the separate API deployment. Reports only
// whether each integration is configured — never secret values.
export default function handler(request: any, response: any) {
  if (applyProviderCors(request, response)) return
  response.status(200).json({
    ok: true,
    service: 'projectx-api',
    version: '3.11',
    apiOnly: process.env.PROJECTX_API_ONLY === '1',
    configured: {
      supabase: Boolean((process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL) && process.env.SUPABASE_SERVICE_ROLE_KEY),
      providerEncryption: Boolean(process.env.PROJECTX_PROVIDER_ENCRYPTION_KEY && process.env.PROJECTX_OAUTH_STATE_SECRET),
      github: Boolean(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET),
      vercel: Boolean(process.env.VERCEL_CLIENT_ID && process.env.VERCEL_CLIENT_SECRET && process.env.VERCEL_INTEGRATION_SLUG),
    },
  })
}
