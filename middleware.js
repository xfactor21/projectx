// When PROJECTX_API_ONLY=1 (the separate API deployment), only /api/* and
// /privacy are served; the web UI stays hidden/paused on its own deployment.
// /privacy must stay public for Google OAuth branding/publish.
export const config = { matcher: '/((?!api/|privacy$|privacy[.]html$).*)' }

export default function middleware() {
  if (process.env.PROJECTX_API_ONLY !== '1') return
  return new Response('project.X API. The web app is not served from this deployment.', {
    status: 404,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  })
}
