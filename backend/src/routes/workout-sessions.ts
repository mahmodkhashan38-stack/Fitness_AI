import { Router } from 'express'
import type { DatabaseStatus } from '../database/connection.js'
import { authenticated, requireAuth, requireDatabase } from '../middleware/auth.js'
import { createUserRateLimiter, DEFAULT_SESSION_WRITE_LIMIT, type RateLimitOptions } from '../middleware/rate-limit.js'
import { autosaveSession, completeSession, discardSession, exerciseContext, getActiveSession, getSession, startSession } from '../services/session-service.js'
import { parseAutosave, parseComplete, parseExerciseKeys, parseStart, readSessionId } from '../workouts/session-validation.js'

export interface WorkoutSessionsRouterOptions {
  secureCookies: boolean
  getDatabaseStatus: () => DatabaseStatus
  /** Writes (start, autosave, complete, discard) per signed-in user. */
  writeLimit?: RateLimitOptions
}

/**
 * /api/users/me/workout-sessions (FIT-39, WM-10): the signed-in user's workouts. There is no route
 * with a user id; a workout id that belongs to someone else is reported like one that doesn't
 * exist (404).
 */
export function createWorkoutSessionsRouter({ secureCookies, getDatabaseStatus, writeLimit = DEFAULT_SESSION_WRITE_LIMIT }: WorkoutSessionsRouterOptions): Router {
  const router = Router()
  const path = '/users/me/workout-sessions'
  const limitWrites = createUserRateLimiter(writeLimit)
  router.use(path, requireDatabase(getDatabaseStatus), requireAuth(secureCookies))
  // Only writes count: reading the active workout or exercise context never runs into the limit.
  router.use(path, (req, res, next) => (req.method === 'GET' || req.method === 'HEAD' ? next() : limitWrites(req, res, next)))

  router.post(path, async (req, res) => {
    const { created, response } = await startSession(authenticated(res).userId, parseStart(req.body))
    res.status(created ? 201 : 200).json(response)
  })

  router.get(`${path}/active`, async (_req, res) => {
    const active = await getActiveSession(authenticated(res).userId)
    if (!active) {
      res.status(204).end()
      return
    }
    res.json(active)
  })

  router.get(`${path}/exercise-context`, async (req, res) => {
    res.json({ context: await exerciseContext(authenticated(res).userId, parseExerciseKeys(req.query.keys)) })
  })

  router.get(`${path}/:id`, async (req, res) => {
    res.json(await getSession(authenticated(res).userId, readSessionId(req.params.id)))
  })

  router.put(`${path}/:id`, async (req, res) => {
    const id = readSessionId(req.params.id)
    res.json(await autosaveSession(authenticated(res).userId, id, parseAutosave(req.body)))
  })

  router.post(`${path}/:id/complete`, async (req, res) => {
    const id = readSessionId(req.params.id)
    res.json(await completeSession(authenticated(res).userId, id, parseComplete(req.body)))
  })

  router.delete(`${path}/:id`, async (req, res) => {
    await discardSession(authenticated(res).userId, readSessionId(req.params.id))
    res.status(204).end()
  })

  return router
}
