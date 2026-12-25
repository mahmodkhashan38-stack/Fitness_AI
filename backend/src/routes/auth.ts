import { Router } from 'express'
import { clearSessionCookie, readSessionCookie, setSessionCookie } from '../auth/cookies.js'
import { describeDevice } from '../auth/device.js'
import { parseAccountDeletion, parseLogin, parsePasswordChange, parseRegistration, parseProfileUpdate } from '../auth/validation.js'
import type { DatabaseStatus } from '../database/connection.js'
import { authenticated, requireAuth, requireDatabase } from '../middleware/auth.js'
import { createAuthRateLimiters, type AuthRateLimits } from '../middleware/rate-limit.js'
import type { ImageStore } from '../images/storage.js'
import { deleteAccount } from '../services/account-deletion-service.js'
import type { Logger } from '../utils/logger.js'
import { changePassword, endAllSessions, endOtherSession, endSession, listSessions, login, register, updateProfile } from '../services/auth-service.js'

export interface AuthRouterOptions {
  secureCookies: boolean
  getDatabaseStatus: () => DatabaseStatus
  rateLimits: AuthRateLimits
  /** For deleting the profile images of a deleted account. */
  imageStore: ImageStore | undefined
  logger: Logger
}

/**
 * /api/auth/* and /api/users/me. Express 5 forwards rejected promises from async handlers
 * to the error handler, so HttpErrors thrown below become JSON error responses.
 */
export function createAuthRouter({ secureCookies, getDatabaseStatus, rateLimits, imageStore, logger }: AuthRouterOptions): Router {
  const router = Router()
  const limiters = createAuthRateLimiters(rateLimits)
  const auth = requireAuth(secureCookies)

  router.use(['/auth', '/users'], requireDatabase(getDatabaseStatus))

  router.post('/auth/register', limiters.register, async (req, res) => {
    const input = parseRegistration(req.body)
    const { user, token, expiresAt } = await register(input, readSessionCookie(req, secureCookies), describeDevice(req.get('user-agent')))
    setSessionCookie(res, token, secureCookies)
    res.status(201).json({ user, session: { expiresAt: expiresAt.toISOString() } })
  })

  router.post('/auth/login', limiters.loginPerIp, limiters.loginPerEmail, async (req, res) => {
    const input = parseLogin(req.body)
    const { user, token, expiresAt } = await login(input, readSessionCookie(req, secureCookies), describeDevice(req.get('user-agent')))
    setSessionCookie(res, token, secureCookies)
    res.json({ user, session: { expiresAt: expiresAt.toISOString() } })
  })

  // Idempotent: always clears the cookie, and deletes the server-side session if there is one.
  router.post('/auth/logout', async (req, res) => {
    await endSession(readSessionCookie(req, secureCookies))
    clearSessionCookie(res, secureCookies)
    res.status(204).end()
  })

  // `session.expiresAt` (FIT-51): when this session ends. Not a secret (the cookie's own expiry); it lets
  // the app hide a stored workout offline once the session can no longer be valid.
  router.get('/auth/me', auth, (_req, res) => {
    const session = authenticated(res)
    res.json({ user: session.user, session: { expiresAt: session.expiresAt.toISOString() } })
  })

  // ---- Account security (FIT-16) ----

  router.get('/auth/sessions', auth, async (_req, res) => {
    res.json({ sessions: await listSessions(authenticated(res)) })
  })

  router.delete('/auth/sessions/:id', auth, async (req, res) => {
    const { id } = req.params
    await endOtherSession(authenticated(res), typeof id === 'string' ? id : '')
    res.status(204).end()
  })

  // Ends every session, this one included, and clears the cookie.
  router.post('/auth/logout-all', auth, async (_req, res) => {
    await endAllSessions(authenticated(res).userId)
    clearSessionCookie(res, secureCookies)
    res.status(204).end()
  })

  // Only failed attempts count towards the per-user limit (see AuthRateLimits.passwordChange).
  router.post('/auth/password', auth, limiters.passwordChange, async (req, res) => {
    const session = authenticated(res)
    const input = parsePasswordChange(req.body, session.user.email)
    const { token, endedSessions } = await changePassword(session, input, describeDevice(req.get('user-agent')))
    setSessionCookie(res, token, secureCookies)
    res.json({ endedSessions })
  })

  router.patch('/users/me', auth, async (req, res) => {
    const input = parseProfileUpdate(req.body)
    res.json({ user: await updateProfile(authenticated(res), input) })
  })

  // Deletes the account and all its data (password required); signs out every device.
  router.delete('/users/me', auth, limiters.accountDeletion, async (req, res) => {
    const input = parseAccountDeletion(req.body)
    const requestId = typeof res.locals.requestId === 'string' ? res.locals.requestId : undefined
    await deleteAccount(authenticated(res), input, { store: imageStore, logger, requestId })
    clearSessionCookie(res, secureCookies)
    res.status(204).end()
  })

  return router
}
