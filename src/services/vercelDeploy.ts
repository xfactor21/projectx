export type VercelDeployResult = {
  ok: boolean
  id?: string
  url?: string | null
  status?: string
  message?: string
  githubDeploymentRegistered?: boolean
  githubMessage?: string
}

export async function deployGitHubProject(input: {
  projectName: string
  repoUrl: string
  ref?: string
  target?: 'preview' | 'production'
}): Promise<VercelDeployResult> {
  const session = loadSession()
  if (!session) return { ok: false, message: 'Sign in before deploying through Vercel.' }
  try {
    const response = await apiFetch('/api/vercel-deploy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ ...input, confirm: true }),
    })
    const body = await response.json().catch(() => ({})) as VercelDeployResult
    if (!response.ok) return { ok: false, message: body.message || `Deployment failed (${response.status}).` }
    return body
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Deployment requires the project.X API backend.' }
  }
}
import { loadSession } from './supabase'
import { apiFetch } from './apiOrigin'
