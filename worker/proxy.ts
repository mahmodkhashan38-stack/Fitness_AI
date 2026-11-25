/**
 * API proxy logic of the Cloudflare Worker in front of the Fitness AI app (FIT-11).
 * The entry module (worker/index.ts) may only export handlers: workerd treats every named
 * export of the entry module as an entrypoint, so constants and helpers live here.
 *
 * Static files are served by Workers static assets without invoking this script
 * (wrangler.jsonc: run_worker_first only for /api/*). This script forwards /api/* to the
 * Render API, so the browser sees one origin: the session cookie is first-party
 * (__Host-, SameSite=Strict) and works in Safari, which blocks third-party cookies.
 *
 * The Worker proves itself to the API with a shared secret and passes the visitor's IP
 * for rate limiting. Clients can't forge either: both headers are always overwritten.
 */

export interface Env {
  /** Origin of the Render API, e.g. https://fitness-ai-api.onrender.com (wrangler.jsonc vars). */
  API_ORIGIN?: string
  /** Shared secret, also set as PROXY_SECRET on Render (`wrangler secret put PROXY_SECRET`). */
  PROXY_SECRET?: string
}

export const PROXY_AUTH_HEADER = 'X-Fitness-Proxy-Auth'
export const CLIENT_IP_HEADER = 'X-Fitness-Client-Ip'
/** The API itself rejects bodies over 100 KB; refuse anything far larger before reading it. */
export const MAX_BODY_BYTES = 1_000_000
/** Profile image uploads (PUT /api/users/me/images/<kind>): the API accepts up to 10 MB. */
export const MAX_IMAGE_BODY_BYTES = 10 * 1024 * 1024
const IMAGE_UPLOAD_PATH = /^\/api\/users\/me\/images\/[^/]+$/
const IMAGE_TOO_LARGE = 'Choose an image smaller than 10 MB.'

/** Headers a client must not be able to set on the forwarded request. */
const STRIPPED_REQUEST_HEADERS = [
  'host',
  PROXY_AUTH_HEADER,
  CLIENT_IP_HEADER,
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
  'forwarded',
  'true-client-ip',
]

function errorResponse(status: number, code: string, message: string, retryAfterSeconds?: number, fields?: Record<string, string>): Response {
  const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  if (retryAfterSeconds !== undefined) headers.set('Retry-After', String(retryAfterSeconds))
  return new Response(JSON.stringify({ error: { code, message, ...(fields ? { fields } : {}) } }), { status, headers })
}

/**
 * Bounds for the Retry-After sent with UPSTREAM_UNAVAILABLE (seconds). `waking` is the default for
 * a non-JSON 502/503 (Render's "application loading" page while the free instance starts): it is
 * answered by Render's edge without reaching the API, so a check every 10 seconds costs the API
 * nothing and lets the app continue as soon as the server is up. `default` applies to edge
 * blocks and challenges (403/429), which don't clear that quickly.
 */
export const UPSTREAM_RETRY_AFTER = { default: 30, waking: 10, min: 1, max: 300 } as const

/** A Cloudflare challenge or block on the API's hostname, rather than the API not running yet. */
function isEdgeChallenge(response: Response): boolean {
  return response.headers.get('cf-mitigated')?.toLowerCase() === 'challenge' || response.status === 403 || response.status === 429
}

function isJsonResponse(response: Response): boolean {
  const type = response.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase()
  return type === 'application/json' || (type?.endsWith('+json') ?? false)
}

/** The upstream Retry-After in whole seconds (delta-seconds only), bounded; a default otherwise. */
function upstreamRetryAfter(response: Response, challenge: boolean): number {
  const value = response.headers.get('Retry-After')?.trim()
  if (value && /^\d{1,6}$/.test(value)) {
    return Math.min(UPSTREAM_RETRY_AFTER.max, Math.max(UPSTREAM_RETRY_AFTER.min, Number(value)))
  }
  return challenge ? UPSTREAM_RETRY_AFTER.default : UPSTREAM_RETRY_AFTER.waking
}

function isApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/')
}

/**
 * The API origin must use HTTPS: the shared secret and session cookies travel on this hop.
 * Plain http is only accepted for local development (wrangler dev against a local API).
 */
export function parseApiOrigin(value: string | undefined): URL | null {
  if (!value) return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null
  return new URL(url.origin)
}

export async function handleApiRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url)
  if (!isApiPath(url.pathname)) return errorResponse(404, 'NOT_FOUND', 'The requested resource was not found.')

  const apiOrigin = parseApiOrigin(env.API_ORIGIN)
  if (!apiOrigin || !env.PROXY_SECRET) {
    // Misconfiguration: never forward without the secret, or over plain http.
    return errorResponse(500, 'PROXY_NOT_CONFIGURED', 'The service is not configured correctly.')
  }

  // Path and query only: the origin always comes from configuration, never from the request.
  const target = new URL(url.pathname + url.search, apiOrigin)
  if (target.origin !== apiOrigin.origin) return errorResponse(400, 'BAD_REQUEST', 'The request is invalid.')
  const headers = new Headers(request.headers)
  for (const name of STRIPPED_REQUEST_HEADERS) headers.delete(name)
  headers.set(PROXY_AUTH_HEADER, env.PROXY_SECRET)
  const clientIp = request.headers.get('CF-Connecting-IP')
  if (clientIp) headers.set(CLIENT_IP_HEADER, clientIp)

  let body: ArrayBuffer | undefined
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const imageUpload = request.method === 'PUT' && IMAGE_UPLOAD_PATH.test(url.pathname)
    const limit = imageUpload ? MAX_IMAGE_BODY_BYTES : MAX_BODY_BYTES
    const tooLarge = () =>
      imageUpload
        ? errorResponse(413, 'PAYLOAD_TOO_LARGE', IMAGE_TOO_LARGE, undefined, { image: IMAGE_TOO_LARGE })
        : errorResponse(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.')
    if (Number(request.headers.get('content-length') ?? 0) > limit) return tooLarge()
    body = await request.arrayBuffer()
    if (body.byteLength > limit) return tooLarge()
  }

  let upstream: Response
  try {
    upstream = await fetch(target, { method: request.method, headers, body, redirect: 'manual' })
  } catch {
    // Render unreachable (e.g. still waking from a cold start). The app retries on 502/503.
    return errorResponse(502, 'UPSTREAM_UNAVAILABLE', 'Fitness AI is starting up. Please try again in a moment.', 5)
  }

  // The API always answers with JSON. A non-JSON error comes from something in front of it, e.g. a
  // Cloudflare bot challenge or block page on the Render hostname (HTTP 403/429), or Render's own
  // "waking up" / bad gateway pages. A server-side proxy can't pass a challenge, and the app can't
  // use the HTML, so answer with the app's structured "temporarily unavailable" error instead.
  // Its cookies (e.g. __cf_bm for onrender.com) are dropped rather than set on the app's origin.
  //
  // Observed in production (Nov 2026): while the Render free instance is spun down, requests sent by
  // this Worker get such a non-JSON answer within ~150 ms and do not wake the instance (it stayed
  // down for minutes), so this path can last until something else starts the API. `kind` and
  // `cfMitigated` in the log tell an edge challenge from Render's loading page.
  if (!upstream.ok && !isJsonResponse(upstream)) {
    await upstream.body?.cancel()
    const challenge = isEdgeChallenge(upstream)
    console.warn(
      JSON.stringify({
        event: 'upstream_non_api_error',
        kind: challenge ? 'edge_challenge' : 'not_serving',
        status: upstream.status,
        cfMitigated: upstream.headers.get('cf-mitigated'),
        cfRay: upstream.headers.get('cf-ray'),
        path: url.pathname,
      }),
    )
    return errorResponse(
      503,
      'UPSTREAM_UNAVAILABLE',
      'Fitness AI is temporarily unavailable. Please try again in a moment.',
      upstreamRetryAfter(upstream, challenge),
    )
  }

  // API responses (including its JSON 429 with RateLimit and Retry-After headers): status,
  // headers (including Set-Cookie) and body pass through unchanged.
  const response = new Response(upstream.body, upstream)
  if (!response.headers.has('Cache-Control')) response.headers.set('Cache-Control', 'no-store')
  return response
}
