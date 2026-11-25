import { isApiError } from '@/services/api/errors'

/**
 * Wakes the API's host when it is asleep (Render free tier).
 *
 * Why this exists (confirmed in production, Nov 2026): after 15 idle minutes Render spins the API
 * down. Requests the Cloudflare Worker forwards to it then get an HTML error page within ~150 ms
 * (the Worker answers 503 UPSTREAM_UNAVAILABLE) and do not start the instance: it stayed down
 * for 2 and 4 minutes of retries. A request sent by the browser itself to the Render host did
 * start it within ~20 seconds. So when the Worker reports UPSTREAM_UNAVAILABLE, the app sends one
 * such request to the API's public health check.
 *
 * The request is deliberately inert: GET of the public health endpoint (the only route the API
 * serves without the Worker's secret), `no-cors` (the response is never read), no credentials
 * (no cookies or auth), no referrer. It carries nothing about the user. At most one is sent per
 * WAKE_PING_MIN_INTERVAL_MS, and only while the Worker reports the API as unavailable.
 */

/** At most one wake request per this interval (the Worker's checks run every 10–30 s meanwhile). */
export const WAKE_PING_MIN_INTERVAL_MS = 30_000

/**
 * The configured wake URL, or null when unset or unsafe. Only an https URL whose path is exactly
 * /api/health, without credentials, query or fragment, is used.
 */
export function parseWakeUrl(raw: string | undefined): string | null {
  const value = raw?.trim()
  if (!value) return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/api/health') return null
  return url.href
}

let lastPingAt = Number.NEGATIVE_INFINITY

/** For tests: forget when the last wake request was sent. */
export function resetWakeThrottle(): void {
  lastPingAt = Number.NEGATIVE_INFINITY
}

/**
 * Sends the wake request (fire and forget) unless one was sent recently or no URL is configured.
 * Returns whether a request was sent.
 */
export function wakeApiHost(
  options: { url?: string | null; fetch?: typeof globalThis.fetch; now?: number } = {},
): boolean {
  const url = options.url !== undefined ? options.url : parseWakeUrl(import.meta.env.VITE_API_WAKE_URL)
  if (!url) return false
  const now = options.now ?? Date.now()
  if (now - lastPingAt < WAKE_PING_MIN_INTERVAL_MS) return false
  lastPingAt = now
  const send = options.fetch ?? globalThis.fetch
  try {
    void send(url, { mode: 'no-cors', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' }).catch(() => {})
  } catch {
    // Nothing to do: the app's own checks continue regardless.
  }
  return true
}

/** True for the Worker's "the API isn't answering" error (HTTP 502/503 UPSTREAM_UNAVAILABLE). */
export function isUpstreamUnavailable(error: unknown): boolean {
  if (!isApiError(error) || error.kind !== 'http' || (error.status !== 502 && error.status !== 503)) return false
  const body = error.body
  return (
    typeof body === 'object' &&
    body !== null &&
    typeof (body as { error?: unknown }).error === 'object' &&
    (body as { error: { code?: unknown } | null }).error?.code === 'UPSTREAM_UNAVAILABLE'
  )
}
