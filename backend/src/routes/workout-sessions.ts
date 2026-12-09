import { Router } from 'express'
import type { DatabaseStatus } from '../database/connection.js'
import { authenticated, requireAuth, requireDatabase } from '../middleware/auth.js'
import { createUserRateLimiter, DEFAULT_SESSION_WRITE_LIMIT, type RateLimitOptions } from '../middleware/rate-limit.js'
import { autosaveSession, completeSession, discardSession, editCompletedSession, exerciseContext, getActiveSession, getSession, startSession } from '../services/session-service.js'
import { deleteCompletedSession, listHistory, parseHistoryQuery } from '../services/workout-history-service.js'
import { validationError } from '../utils/validation.js'
import { parseAutosave, parseComplete, parseCompletedEdit, parseExerciseKeys, parseStart, readSessionId } from '../workouts/session-validation.js'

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

  // History (FIT-42): completed workouts, newest first, a page at a time.
  router.get(path, async (req, res) => {
    res.json(await listHistory(authenticated(res).userId, parseHistoryQuery(req.query as Record<string, unknown>)))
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

  /*
   * Without a query: autosaves the active workout (FIT-39; a finished one is 409 SESSION_COMPLETED,
   * so an older app or a stale device can never change a finished workout).
   * `?status=completed`: corrects a finished workout (FIT-52; an active one is 409 SESSION_NOT_COMPLETED).
   */
  router.put(`${path}/:id`, async (req, res) => {
    const id = readSessionId(req.params.id)
    const { status } = req.query
    if (status === 'completed') res.json(await editCompletedSession(authenticated(res).userId, id, parseCompletedEdit(req.body)))
    else if (status === undefined) res.json(await autosaveSession(authenticated(res).userId, id, parseAutosave(req.body)))
    else throw validationError({ status: 'Use status=completed to change a finished workout.' })
  })

  router.post(`${path}/:id/complete`, async (req, res) => {
    const id = readSessionId(req.params.id)
    res.json(await completeSession(authenticated(res).userId, id, parseComplete(req.body)))
  })

  /*
   * Without a query: discards the active workout (FIT-39; a finished one is 409 SESSION_COMPLETED,
   * so a discard pressed on one device never deletes a workout finished on another).
   * `?status=completed`: deletes a workout from the history (FIT-42; an active one is 409).
   */
  router.delete(`${path}/:id`, async (req, res) => {
    const id = readSessionId(req.params.id)
    const { status } = req.query
    if (status === 'completed') await deleteCompletedSession(authenticated(res).userId, id)
    else if (status === undefined) await discardSession(authenticated(res).userId, id)
    else throw validationError({ status: 'Use status=completed to delete a finished workout.' })
    res.status(204).end()
  })

  return router
}
