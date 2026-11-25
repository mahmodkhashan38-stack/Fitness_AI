import { createHash } from 'node:crypto'
import type { ImageStorageConfig } from '../config/env.js'

/** Where profile photos live. The production implementation is Cloudinary (type `authenticated`). */
export interface ImageStore {
  put(key: string, body: Uint8Array, contentType: string): Promise<void>
  /** null when the object doesn't exist. */
  get(key: string): Promise<StoredImage | null>
  /** Succeeds when the object is already gone. */
  delete(key: string): Promise<void>
  /** Deletes every object whose key starts with `prefix`; returns how many were deleted. */
  deletePrefix(prefix: string): Promise<number>
}

export interface StoredImage {
  body: Uint8Array
  contentType: string
}

export type StorageOperation = 'upload' | 'read' | 'delete' | 'delete-prefix'

/**
 * Why a storage call failed, in terms safe to log: no secret, signature, Authorization header,
 * signed URL or image data ever goes in here.
 * - credentials: HTTP 401 (wrong API key or secret, bad signature)
 * - forbidden: HTTP 403 (account or key not allowed to do this)
 * - not_found: HTTP 404 on an API call (e.g. unknown cloud name)
 * - bad_request: HTTP 400 (Cloudinary refused the parameters)
 * - rate_limited: HTTP 420 or 429
 * - server_error: HTTP 5xx
 * - http_error: any other non-2xx status
 * - timeout / network: no response
 * - invalid_response: a 2xx response that isn't the expected JSON or image
 * - unexpected_result: valid JSON that doesn't confirm the operation
 */
export type StorageFailureCategory =
  | 'credentials'
  | 'forbidden'
  | 'not_found'
  | 'bad_request'
  | 'rate_limited'
  | 'server_error'
  | 'http_error'
  | 'timeout'
  | 'network'
  | 'invalid_response'
  | 'unexpected_result'

export interface StorageFailure {
  operation: StorageOperation
  category: StorageFailureCategory
  /** Cloudinary's HTTP status, when it answered. */
  httpStatus?: number
  /** A fixed code derived from Cloudinary's message (see PROVIDER_CODES), or 'other'. */
  providerCode?: string
  /** Cloudinary's error message, sanitized (see sanitizeProviderMessage), at most 200 characters. */
  providerMessage?: string
  /** System error code of a failed connection, e.g. ECONNREFUSED or UND_ERR_CONNECT_TIMEOUT. */
  networkCode?: string
  /**
   * Uploads only: what happened to the asset the failed upload may have created (only that new,
   * randomly named asset is ever touched): deleted, not_found (nothing was created), failed (it may
   * be left behind; see cleanupCategory) or skipped (Cloudinary refused the upload, so it created
   * nothing).
   */
  cleanup?: 'deleted' | 'not_found' | 'failed' | 'skipped'
  cleanupCategory?: StorageFailureCategory
  /** Time from sending the request until the failure was known. */
  durationMs: number
}

/** The storage service failed or timed out. Callers turn it into a generic 503 and log `failure`. */
export class ImageStorageError extends Error {
  readonly failure: StorageFailure

  constructor(failure: StorageFailure, cause?: unknown) {
    super(`Image storage ${failure.operation} failed (${failure.category})`, cause === undefined ? undefined : { cause })
    this.name = 'ImageStorageError'
    this.failure = failure
  }
}

/** Known Cloudinary error messages → fixed codes, so logs can be searched without reading messages. */
const PROVIDER_CODES: [RegExp, string][] = [
  [/invalid signature/i, 'invalid_signature'],
  [/unknown api[ _]?key|invalid api[ _]?key|api[ _]?key.*(?:not found|invalid)/i, 'unknown_api_key'],
  [/stale request/i, 'stale_request'],
  [/cloud[ _]?name.*(?:invalid|disabled|not found|unknown)|(?:invalid|unknown) cloud[ _]?name/i, 'invalid_cloud_name'],
  [/(?:account|product environment).*(?:disabled|suspended|blocked)|(?:disabled|suspended) account/i, 'account_disabled'],
  [/missing required parameter/i, 'missing_parameter'],
  [/rate limit/i, 'rate_limited'],
  [/quota|usage limit|limit exceeded|credits/i, 'over_quota'],
  [/unauthenticated access|not allowed|forbidden|restricted/i, 'access_denied'],
  [/invalid image file|unsupported|not a valid/i, 'invalid_file'],
]
const MESSAGE_MAX_LENGTH = 200

/**
 * Makes a Cloudinary error message safe to log: drops everything from "String to sign" on (it lists
 * the signed parameters), and replaces URLs, long hex or base64 runs (signatures, ids), signed-URL
 * components and long numbers (API keys) before truncating.
 */
export function sanitizeProviderMessage(message: string): string {
  return message
    .split(/string to sign/i)[0]!
    // eslint-disable-next-line no-control-regex -- removing control characters is the point
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[url]')
    .replace(/s--[A-Za-z0-9_-]{8}--/g, '[signature]')
    .replace(/\b[0-9a-f]{16,}\b/gi, '[hex]')
    .replace(/[A-Za-z0-9+/_=-]{32,}/g, '[redacted]')
    .replace(/\b\d{8,}\b/g, '[number]')
    .replace(/(signature|api[_ ]?key|api[_ ]?secret|authorization|timestamp)\s*[=:]\s*\S+/gi, '$1=[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\s,.;:'"(-]+$/, '')
    .slice(0, MESSAGE_MAX_LENGTH)
}

function categoryOf(status: number): StorageFailureCategory {
  if (status === 401) return 'credentials'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'not_found'
  if (status === 400) return 'bad_request'
  if (status === 420 || status === 429) return 'rate_limited'
  if (status >= 500) return 'server_error'
  return 'http_error'
}

function providerCodeOf(message: string | undefined): string | undefined {
  if (!message) return undefined
  return PROVIDER_CODES.find(([pattern]) => pattern.test(message))?.[1] ?? 'other'
}

/** A fetch failure: our timeout, or a connection-level error with its system code. */
function networkFailure(operation: StorageOperation, error: unknown, durationMs: number): StorageFailure {
  const name = error instanceof Error ? error.name : ''
  if (name === 'TimeoutError' || name === 'AbortError') return { operation, category: 'timeout', durationMs }
  const cause = error instanceof Error ? (error.cause as { code?: unknown } | undefined) : undefined
  const code = typeof cause?.code === 'string' && /^[A-Z0-9_]{2,40}$/.test(cause.code) ? cause.code : undefined
  return { operation, category: 'network', durationMs, ...(code ? { networkCode: code } : {}) }
}

/** Cloudinary's error text: `{"error":{"message":"…"}}` from the APIs, the x-cld-error header from delivery. */
async function readProviderMessage(response: Response): Promise<string | undefined> {
  const header = response.headers.get('x-cld-error')
  let text: string
  try {
    text = (await response.text()).slice(0, 4096)
  } catch {
    text = ''
  }
  let message: unknown
  try {
    const body = JSON.parse(text) as { error?: { message?: unknown } }
    message = body.error?.message
  } catch {
    message = undefined
  }
  const raw = typeof message === 'string' && message.trim() ? message : header
  return raw ? sanitizeProviderMessage(raw) || undefined : undefined
}

const REQUEST_TIMEOUT_MS = 15_000
/** Admin API deletions come in chunks; a user has at most a handful of images. */
const MAX_PREFIX_ROUNDS = 10
/** Keys are generated by the app: users/<id>/<kind>-<hex>.webp. Anything else is a programming error. */
const SAFE_KEY = /^[a-z0-9/_-]+\.webp$/
const SAFE_PREFIX = /^[a-z0-9/_-]+\/$/
/** Cloudinary delivery types a destroy may name. */
const DELIVERY_TYPES = new Set(['upload', 'private', 'authenticated'])

function publicIdOf(key: string): string {
  if (!SAFE_KEY.test(key) || key.includes('..') || key.startsWith('/')) throw new Error('Unexpected image key')
  return key.slice(0, -'.webp'.length)
}

const sha1 = (value: string) => createHash('sha1').update(value).digest()

/**
 * Upload API signature: the signed parameters sorted by name as name=value joined with &, the API
 * secret appended, SHA-1 in hex. (`file`, `cloud_name`, `resource_type` and `api_key` are not signed.)
 */
export function signUploadParams(params: Record<string, string>, apiSecret: string): string {
  const toSign = Object.keys(params)
    .sort()
    .map((name) => `${name}=${params[name]}`)
    .join('&')
  return sha1(toSign + apiSecret).toString('hex')
}

/**
 * Delivery URL signature: SHA-1 of the path after the signature (here public id + extension) with
 * the API secret appended, URL-safe base64, first 8 characters, as s--XXXXXXXX--.
 */
export function signDeliveryPath(path: string, apiSecret: string): string {
  return `s--${sha1(path + apiSecret).toString('base64url').slice(0, 8)}--`
}

/**
 * Cloudinary with every image uploaded as type `authenticated`: Cloudinary serves it only to a URL
 * signed with the API secret, and that URL is built and used only here, so browsers never see it.
 * They get images through GET /api/users/me/images/<kind>, which checks the session.
 */
export function createCloudinaryImageStore(config: ImageStorageConfig, fetchImpl: typeof fetch = fetch): ImageStore {
  const apiBase = `${config.apiOrigin}/v1_1/${encodeURIComponent(config.cloudName)}`
  const deliveryBase = `${config.deliveryOrigin}/${encodeURIComponent(config.cloudName)}/image/authenticated`

  const elapsed = (started: number) => Math.round(performance.now() - started)

  /** Sends one request; `started` is when this operation began (for the logged duration). */
  async function send(operation: StorageOperation, url: string, init: RequestInit, started: number): Promise<Response> {
    try {
      return await fetchImpl(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
    } catch (error) {
      throw new ImageStorageError(networkFailure(operation, error, elapsed(started)), error)
    }
  }

  /** A non-2xx answer: keep the status and Cloudinary's sanitized message. */
  async function fail(operation: StorageOperation, response: Response, started: number): Promise<never> {
    const providerMessage = await readProviderMessage(response)
    const providerCode = providerCodeOf(providerMessage)
    throw new ImageStorageError({
      operation,
      category: categoryOf(response.status),
      httpStatus: response.status,
      ...(providerCode ? { providerCode } : {}),
      ...(providerMessage ? { providerMessage } : {}),
      durationMs: elapsed(started),
    })
  }

  async function readJson(operation: StorageOperation, response: Response, started: number): Promise<Record<string, unknown>> {
    try {
      const body: unknown = await response.json()
      if (typeof body === 'object' && body !== null) return body as Record<string, unknown>
    } catch (error) {
      throw new ImageStorageError({ operation, category: 'invalid_response', httpStatus: response.status, durationMs: elapsed(started) }, error)
    }
    throw new ImageStorageError({ operation, category: 'invalid_response', httpStatus: response.status, durationMs: elapsed(started) })
  }

  const unexpected = (operation: StorageOperation, response: Response, started: number, detail: string) =>
    new ImageStorageError({ operation, category: 'unexpected_result', httpStatus: response.status, providerMessage: detail, durationMs: elapsed(started) })

  /** Signed Upload API parameters; the timestamp makes each signature valid for one hour. */
  const signed = (params: Record<string, string>) => {
    const withTimestamp = { ...params, timestamp: String(Math.floor(Date.now() / 1000)) }
    return { ...withTimestamp, api_key: config.apiKey, signature: signUploadParams(withTimestamp, config.apiSecret) }
  }

  /**
   * After a failed upload, deletes the asset that upload may have created: only the requested public
   * id, which is new and random, so it can never be an existing image. A 4xx answer means Cloudinary
   * refused the upload and created nothing, so nothing is deleted then. Never throws: the original
   * failure is returned, with the clean-up outcome added.
   */
  async function withCleanup(error: ImageStorageError, publicId: string, types: string[]): Promise<ImageStorageError> {
    const { failure } = error
    const created = !(failure.httpStatus !== undefined && failure.httpStatus >= 400 && failure.httpStatus < 500)
    if (!created) return new ImageStorageError({ ...failure, cleanup: 'skipped' }, error.cause)
    let outcome: 'deleted' | 'not_found' = 'not_found'
    try {
      for (const type of types) {
        if ((await destroy(publicId, type)) === 'deleted') outcome = 'deleted'
      }
    } catch (cleanupError) {
      const cleanupCategory = cleanupError instanceof ImageStorageError ? cleanupError.failure.category : 'network'
      return new ImageStorageError({ ...failure, cleanup: 'failed', cleanupCategory }, error.cause)
    }
    return new ImageStorageError({ ...failure, cleanup: outcome }, error.cause)
  }

  /** Signed destroy of one asset of one delivery type: 'deleted', or 'not_found' when it isn't there. */
  async function destroy(publicId: string, type: string): Promise<'deleted' | 'not_found'> {
    const started = performance.now()
    const params = new URLSearchParams(signed({ public_id: publicId, type, invalidate: 'true' }))
    const response = await send('delete', `${apiBase}/image/destroy`, { method: 'POST', body: params }, started)
    if (!response.ok) return fail('delete', response, started)
    const { result } = await readJson('delete', response, started)
    if (result === 'ok') return 'deleted'
    if (result === 'not found') return 'not_found'
    const value = typeof result === 'string' && /^[a-z _]{1,30}$/.test(result) ? result : typeof result
    throw unexpected('delete', response, started, `result is ${value}`)
  }

  const store: ImageStore = {
    async put(key, body, contentType) {
      const started = performance.now()
      const publicId = publicIdOf(key)
      const form = new FormData()
      for (const [name, value] of Object.entries(signed({ public_id: publicId, type: 'authenticated', overwrite: 'false' }))) form.set(name, value)
      form.set('file', new Blob([body], { type: contentType }), 'image.webp')
      // Types under which a failed upload may have created our asset (Cloudinary reports the type it used).
      const createdAs = new Set<string>(['authenticated'])
      try {
        const response = await send('upload', `${apiBase}/image/upload`, { method: 'POST', body: form }, started)
        if (!response.ok) return await fail('upload', response, started)
        const result = await readJson('upload', response, started)
        if (typeof result.type === 'string' && DELIVERY_TYPES.has(result.type)) createdAs.add(result.type)
        // Only fixed descriptions of what differed: the returned values themselves are not logged.
        if (result.public_id !== publicId) throw unexpected('upload', response, started, `public_id differs from the one requested (${typeof result.public_id})`)
        if (result.type !== 'authenticated') {
          const type = typeof result.type === 'string' && /^[a-z_]{1,20}$/.test(result.type) ? result.type : typeof result.type
          throw unexpected('upload', response, started, `type is ${type}, expected authenticated`)
        }
      } catch (error) {
        if (!(error instanceof ImageStorageError)) throw error
        throw await withCleanup(error, publicId, [...createdAs])
      }
    },

    async get(key) {
      const started = performance.now()
      const path = `${publicIdOf(key)}.webp`
      const response = await send('read', `${deliveryBase}/${signDeliveryPath(path, config.apiSecret)}/${path}`, { method: 'GET' }, started)
      if (response.status === 404) {
        await response.body?.cancel()
        return null
      }
      if (!response.ok) return fail('read', response, started)
      try {
        return { body: new Uint8Array(await response.arrayBuffer()), contentType: response.headers.get('content-type') ?? 'image/webp' }
      } catch (error) {
        throw new ImageStorageError(networkFailure('read', error, elapsed(started)), error)
      }
    },

    async delete(key) {
      // "not found": already gone, which is what we want.
      await destroy(publicIdOf(key), 'authenticated')
    },

    async deletePrefix(prefix) {
      if (!SAFE_PREFIX.test(prefix) || prefix.includes('..')) throw new Error('Unexpected image prefix')
      // Admin API (rate-limited: 500 calls per hour on the free plan); one call per account deletion.
      const authorization = `Basic ${Buffer.from(`${config.apiKey}:${config.apiSecret}`).toString('base64')}`
      let deleted = 0
      let cursor: string | undefined
      const started = performance.now()
      for (let round = 0; round < MAX_PREFIX_ROUNDS; round += 1) {
        const query = new URLSearchParams({ prefix })
        if (cursor) query.set('next_cursor', cursor)
        const response = await send(
          'delete-prefix',
          `${apiBase}/resources/image/authenticated?${query.toString()}`,
          { method: 'DELETE', headers: { Authorization: authorization } },
          started,
        )
        if (!response.ok) return fail('delete-prefix', response, started)
        const result = await readJson('delete-prefix', response, started)
        const outcomes = typeof result.deleted === 'object' && result.deleted !== null ? Object.values(result.deleted) : []
        deleted += outcomes.filter((outcome) => outcome === 'deleted').length
        if (result.partial !== true) return deleted
        cursor = typeof result.next_cursor === 'string' ? result.next_cursor : undefined
      }
      throw new ImageStorageError({ operation: 'delete-prefix', category: 'unexpected_result', providerMessage: 'still partial after the maximum number of rounds', durationMs: elapsed(started) })
    },
  }
  return store
}
