// Fetch -> Node req/res adapter shared by the planet.X Business Software
// Cloudflare ports (Jan 1, 2027). Existing server handlers expect
// req.{method,url,headers(lowercase object),body(parsed JSON),query,socket}
// and res.{setHeader,getHeader,status().json()/.send(),statusCode,end}.
// Fetch-style handlers (auth proxy, Stripe/Resend webhooks) bypass this and
// receive the raw Request so signed bodies stay byte-identical.

export function syncProcessEnv(env = {}) {
  try {
    for (const [key, value] of Object.entries(env || {})) {
      if (typeof value === 'string' && process.env[key] !== value) process.env[key] = value
    }
  } catch { /* nodejs_compat populate-process-env covers it */ }
}

export function headersObject(request) {
  const headers = {}
  for (const [key, value] of request.headers) headers[key.toLowerCase()] = value
  const ip = headers['cf-connecting-ip']
  if (ip) {
    if (!headers['x-forwarded-for']) headers['x-forwarded-for'] = ip
    if (!headers['x-real-ip']) headers['x-real-ip'] = ip
  }
  if (!headers.host) { try { headers.host = new URL(request.url).host } catch {} }
  return headers
}

export async function runNodeHandler(handler, request, { query } = {}) {
  const url = new URL(request.url)
  const rawBody = ['GET', 'HEAD'].includes(request.method) ? '' : await request.text()
  let body = {}
  if (rawBody) { try { body = JSON.parse(rawBody) } catch { body = {} } }
  const headers = headersObject(request)
  const req = {
    method: request.method,
    url: url.pathname + url.search,
    headers,
    body,
    query: query || Object.fromEntries(url.searchParams),
    socket: { remoteAddress: headers['cf-connecting-ip'] || undefined },
    ip: headers['cf-connecting-ip'] || undefined,
  }
  const resHeaders = new Headers()
  const res = {
    statusCode: 200,
    headersSent: false,
    _payload: '',
    setHeader(name, value) {
      if (String(name).toLowerCase() === 'set-cookie') resHeaders.append(name, String(value))
      else resHeaders.set(name, String(value))
      return res
    },
    getHeader(name) { return resHeaders.get(name) },
    status(code) { res.statusCode = code; return res },
    json(data) {
      if (!resHeaders.has('Content-Type')) resHeaders.set('Content-Type', 'application/json')
      return res.end(JSON.stringify(data))
    },
    send(data) { return res.end(data) },
    end(payload = '') {
      res.headersSent = true
      res._payload = payload == null ? '' : payload
      return res
    },
    toResponse() {
      const nullBody = [204, 205, 304].includes(res.statusCode)
      return new Response(nullBody ? null : res._payload, { status: res.statusCode, headers: resHeaders })
    },
  }
  await handler(req, res)
  if (!res.headersSent) {
    console.error(`worker handler finished without a response: ${req.method} ${url.pathname}`)
    return { response: Response.json({ error: 'No response' }, { status: 500 }), statusCode: 500, req }
  }
  return { response: res.toResponse(), statusCode: res.statusCode, req }
}

// vercel.json headers, ported 1:1 (source patterns are regex-compatible).
export function applyHeaderRules(response, pathname, rules) {
  const headers = new Headers(response.headers)
  for (const [source, pairs] of rules) {
    let matched = false
    try { matched = new RegExp('^' + source + '$').test(pathname) } catch { matched = pathname === source }
    if (!matched) continue
    for (const [key, value] of pairs) headers.set(key, value)
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}
