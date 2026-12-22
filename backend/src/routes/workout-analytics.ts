import { Router } from 'express'
import type { DatabaseStatus } from '../database/connection.js'
import { authenticated, requireAuth, requireDatabase } from '../middleware/auth.js'
import { comparisonOptions, exerciseComparison, parseComparisonQuery } from '../services/exercise-comparison-service.js'
import { exerciseProgress, exerciseWeekly, listPersonalRecords, parseProgressQuery, parseWeeklyQuery, weeklyAnalytics } from '../services/workout-history-service.js'
import { HttpError } from '../utils/http-error.js'
import { isValidTimeZone } from '../workouts/rules.js'
import { parseExerciseKeys } from '../workouts/session-validation.js'

export interface WorkoutAnalyticsRouterOptions {
  secureCookies: boolean
  getDatabaseStatus: () => DatabaseStatus
}

/** An exercise key in the path (`catalog:<id>` or `custom:<id>`, URL-encoded); anything else is 404. */
function readExerciseKey(value: string | undefined): string {
  try {
    const [key] = parseExerciseKeys(value)
    if (key && key === value) return key
  } catch {
    // fall through
  }
  throw new HttpError(404, 'EXERCISE_NOT_FOUND', 'That exercise isn’t in your history.')
}

/**
 * Read-only analytics of the signed-in user's completed workouts (FIT-43, FIT-44):
 * - GET /users/me/exercise-progress/:exerciseKey?limit= — records, previous performance, the newest points (default 20, max 200)
 * - GET /users/me/exercise-progress/:exerciseKey/weekly?range=&timeZone= — weekly trends per convention
 * - GET /users/me/personal-records — records of every exercise in the history
 * - GET /users/me/workout-analytics/weekly?range=&timeZone= — weekly summary
 * - GET /users/me/exercise-comparison/options — routines (current and deleted) and their exercises (FIT-55)
 * - GET /users/me/exercise-comparison?routineId=&exerciseKey=&workouts=2|3|6 — one exercise across a routine's latest workouts (FIT-55)
 * An exercise without history answers with empty series (not 404), so a new exercise has a page.
 */
export function createWorkoutAnalyticsRouter({ secureCookies, getDatabaseStatus }: WorkoutAnalyticsRouterOptions): Router {
  const router = Router()
  const guards = [requireDatabase(getDatabaseStatus), requireAuth(secureCookies)]
  router.use(['/users/me/exercise-progress', '/users/me/personal-records', '/users/me/workout-analytics', '/users/me/exercise-comparison'], ...guards)

  router.get('/users/me/exercise-progress/:exerciseKey', async (req, res) => {
    res.json(await exerciseProgress(authenticated(res).userId, readExerciseKey(req.params.exerciseKey), parseProgressQuery(req.query as Record<string, unknown>)))
  })

  router.get('/users/me/exercise-progress/:exerciseKey/weekly', async (req, res) => {
    const key = readExerciseKey(req.params.exerciseKey)
    res.json(await exerciseWeekly(authenticated(res).userId, key, parseWeeklyQuery(req.query as Record<string, unknown>, isValidTimeZone)))
  })

  router.get('/users/me/personal-records', async (_req, res) => {
    res.json({ records: await listPersonalRecords(authenticated(res).userId) })
  })

  router.get('/users/me/workout-analytics/weekly', async (req, res) => {
    res.json(await weeklyAnalytics(authenticated(res).userId, parseWeeklyQuery(req.query as Record<string, unknown>, isValidTimeZone)))
  })

  router.get('/users/me/exercise-comparison/options', async (_req, res) => {
    res.json(await comparisonOptions(authenticated(res).userId))
  })

  router.get('/users/me/exercise-comparison', async (req, res) => {
    res.json(await exerciseComparison(authenticated(res).userId, parseComparisonQuery(req.query as Record<string, unknown>)))
  })

  return router
}
