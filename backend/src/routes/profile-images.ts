import express, { Router, type RequestHandler, type Response } from 'express'
import type { DatabaseStatus } from '../database/connection.js'
import { ACCEPTED_IMAGE_TYPES, IMAGE_MAX_BYTES, MESSAGES, parseCrop, PROFILE_IMAGE_KINDS, type ProfileImageKind } from '../images/processing.js'
import type { ImageStore } from '../images/storage.js'
import { createUploadGate, DEFAULT_UPLOAD_GATE, UploadGateBusy, type UploadGateOptions } from '../images/upload-gate.js'
import { authenticated, requireAuth, requireDatabase } from '../middleware/auth.js'
import type { BinaryBodyRoute } from '../middleware/csrf.js'
import { createRateLimiter, type RateLimitOptions } from '../middleware/rate-limit.js'
import { readProfileImage, removeProfileImage, setProfileImage, STORAGE_UNAVAILABLE } from '../services/profile-image-service.js'
import { HttpError } from '../utils/http-error.js'
import type { Logger } from '../utils/logger.js'

/** Raw image bodies are allowed only here (see csrfProtection). */
export const PROFILE_IMAGE_UPLOAD_ROUTE: BinaryBodyRoute = { method: 'PUT', path: /^\/api\/users\/me\/images\/[^/]+$/ }

export interface ProfileImagesRouterOptions {
  secureCookies: boolean
  getDatabaseStatus: () => DatabaseStatus
  /** Undefined when storage isn't configured (development only): the routes then answer 503. */
  store: ImageStore | undefined
  logger: Logger
  uploadLimit: RateLimitOptions
  /** Concurrent uploads per API instance (default DEFAULT_UPLOAD_GATE: 1 running, 4 waiting up to 10 s). */
  uploadGate?: UploadGateOptions
}

/** Seconds a refused upload is asked to wait before retrying. */
export const UPLOADS_BUSY_RETRY_SECONDS = 10
const UPLOADS_BUSY = () =>
  new HttpError(503, 'IMAGE_UPLOADS_BUSY', 'Many photos are being uploaded right now. Please try again in a moment.', {
    retryAfterSeconds: UPLOADS_BUSY_RETRY_SECONDS,
  })

const requestIdOf = (res: Response): string | undefined => (typeof res.locals.requestId === 'string' ? res.locals.requestId : undefined)

const invalidImage = (message: string, status = 400, code = 'INVALID_IMAGE') => new HttpError(status, code, message, { fields: { image: message } })

function readKind(value: unknown): ProfileImageKind {
  if (typeof value === 'string' && (PROFILE_IMAGE_KINDS as readonly string[]).includes(value)) return value as ProfileImageKind
  throw new HttpError(404, 'NOT_FOUND', 'The requested resource was not found.')
}

/** Rejects a wrong type or an oversized declared length before the body is read. */
const checkUpload: RequestHandler = (req, _res, next) => {
  if (!req.is([...ACCEPTED_IMAGE_TYPES])) return next(invalidImage(MESSAGES.type, 415, 'UNSUPPORTED_MEDIA_TYPE'))
  const length = Number(req.get('content-length') ?? NaN)
  if (Number.isFinite(length) && length > IMAGE_MAX_BYTES) return next(invalidImage(MESSAGES.size, 413, 'PAYLOAD_TOO_LARGE'))
  next()
}

const rawBody = express.raw({ type: [...ACCEPTED_IMAGE_TYPES], limit: IMAGE_MAX_BYTES })
/** Also catches bodies sent without a Content-Length (chunked) that turn out too large. */
const readBody: RequestHandler = (req, res, next) =>
  rawBody(req, res, (error?: unknown) => {
    const tooLarge = typeof error === 'object' && error !== null && (error as { type?: unknown }).type === 'entity.too.large'
    next(tooLarge ? invalidImage(MESSAGES.size, 413, 'PAYLOAD_TOO_LARGE') : error)
  })

/**
 * /api/users/me/images/:kind (avatar | cover): the signed-in user's own profile images. There is
 * no route with a user id, so nobody can read or change another user's images.
 *
 * - PUT: raw JPG/PNG/WebP body (at most 10 MB), optional crop ?x=&y=&w=&h= (fractions) → { user }
 * - GET ?v=<version>: the stored WebP; an outdated version answers 404
 * - DELETE: removes it (idempotent) → { user }
 */
export function createProfileImagesRouter({
  secureCookies,
  getDatabaseStatus,
  store,
  logger,
  uploadLimit,
  uploadGate = DEFAULT_UPLOAD_GATE,
}: ProfileImagesRouterOptions): Router {
  const router = Router()
  const gate = createUploadGate(uploadGate)

  /**
   * Takes an upload slot before the body is read. The slot is released when the response closes,
   * which covers success, every error, timeouts and a client that disconnects (while waiting too).
   */
  const takeSlot: RequestHandler = (_req, res, next) => {
    const gone = new AbortController()
    const onClose = () => gone.abort()
    res.once('close', onClose)
    gate.acquire(gone.signal).then(
      (release) => {
        res.off('close', onClose)
        res.once('close', release)
        next()
      },
      (error: unknown) => {
        res.off('close', onClose)
        if (error instanceof UploadGateBusy && error.reason === 'aborted') return // the client left
        const { active, queued } = gate.stats()
        logger.warn('Image upload refused: uploads busy', {
          requestId: requestIdOf(res),
          reason: error instanceof UploadGateBusy ? error.reason : 'unknown',
          active,
          queued,
        })
        next(UPLOADS_BUSY())
      },
    )
  }

  const path = '/users/me/images/:kind'
  const requireStore: RequestHandler = (_req, _res, next) => next(store ? undefined : STORAGE_UNAVAILABLE())
  // requireStore has run, so the store exists here.
  const dependencies = (res: Response) => ({ store: store!, logger, requestId: requestIdOf(res) })
  router.use('/users/me/images', requireDatabase(getDatabaseStatus), requireAuth(secureCookies), requireStore)
  // Unknown kinds answer 404 before any body is read.
  router.param('kind', (_req, _res, next, value: unknown) => {
    readKind(value)
    next()
  })

  // Order: rate limit, header checks, then a slot (before any body is read), then the body.
  router.put(
    path,
    createRateLimiter(uploadLimit, { keyGenerator: (_req, res) => `user:${authenticated(res).userId.toString()}` }),
    checkUpload,
    takeSlot,
    readBody,
    async (req, res) => {
      const kind = readKind(req.params.kind)
      const crop = parseCrop(req.query)
      const body: unknown = req.body
      if (!(body instanceof Buffer) || body.length === 0) throw invalidImage(MESSAGES.type)
      const auth = authenticated(res)
      res.json({ user: await setProfileImage(auth.userId, auth.user.onboardingCompleted, kind, body, crop, dependencies(res)) })
    },
  )

  router.get(path, async (req, res) => {
    const kind = readKind(req.params.kind)
    const version = typeof req.query.v === 'string' ? req.query.v : ''
    const image = await readProfileImage(authenticated(res).userId, kind, version, dependencies(res))
    // The URL changes with every upload, so the browser may keep this one; `private`: never in shared caches.
    res.set('Cache-Control', 'private, max-age=31536000, immutable')
    res.set('Content-Disposition', 'inline')
    res.type('image/webp').send(Buffer.from(image.body))
  })

  router.delete(path, async (req, res) => {
    const kind = readKind(req.params.kind)
    const auth = authenticated(res)
    res.json({ user: await removeProfileImage(auth.userId, auth.user.onboardingCompleted, kind, dependencies(res)) })
  })

  return router
}
