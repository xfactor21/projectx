/// <reference types="node" />
import { encryptToken, saveProviderConnection } from './_provider-store.js'
import { fetchWithTimeout, requireUser } from './_auth.js'
import { applyProviderCors } from './_cors.js'

// GitHub sign-in flow-through: when a user signs into project.X with GitHub
// via Supabase Auth, Supabase returns a GitHub provider_token to the client.
// The client hands it here (authenticated with its Supabase session); we
// validate it against GitHub, then store it encrypted exactly like the
// separate ConnectionCenter authorization, so in-app GitHub API features
// work without a second authorization step. The token is never logged or
// returned to the client.
export default async function handler(request: any, response: any) {
  if (applyProviderCors(request, response)) return
  if (request.method !== 'POST') return response.status(405).json({ ok: false, message: 'Method not allowed.' })
  const user = await requireUser(request, response)
  if (!user) return
  try {
    const provider = request.body?.provider
    const providerToken = String(request.body?.providerToken || '')
    if (provider !== 'github') return response.status(400).json({ ok: false, message: 'Only GitHub sign-in flow-through is supported.' })
    if (!providerToken) return response.status(400).json({ ok: false, message: 'No GitHub provider token was supplied.' })
    const accountResponse = await fetchWithTimeout('https://api.github.com/user', {
      headers: { Authorization: `Bearer ${providerToken}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    }, 10_000)
    const account = await accountResponse.json() as { id?: number; login?: string }
    if (!accountResponse.ok || !account.id) {
      return response.status(401).json({ ok: false, message: 'GitHub did not accept the sign-in token. Authorize GitHub in ConnectionCenter instead.' })
    }
    const scopes = String(accountResponse.headers.get('x-oauth-scopes') || '')
      .split(',').map((scope) => scope.trim()).filter(Boolean)
    await saveProviderConnection({
      user_id: user.id,
      provider: 'github',
      account_id: String(account.id),
      account_name: account.login,
      encrypted_access_token: encryptToken(providerToken),
      scopes,
      updated_at: new Date().toISOString(),
    })
    return response.status(200).json({ ok: true, connected: true, provider: 'github', accountName: account.login || null, message: 'GitHub sign-in also connected GitHub API access.' })
  } catch (error) {
    return response.status(503).json({ ok: false, message: error instanceof Error ? error.message : 'Unable to store the GitHub connection.' })
  }
}
