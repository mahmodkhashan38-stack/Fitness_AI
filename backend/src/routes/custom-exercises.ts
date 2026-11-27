import { Router } from 'express'
import type { DatabaseStatus } from '../database/connection.js'
import { authenticated, requireAuth, requireDatabase } from '../middleware/auth.js'
import { createCustomExercise, deleteCustomExercise, listCustomExercises, updateCustomExercise } from '../services/custom-exercise-service.js'
import { parseCustomExercise, parseCustomExerciseUpdate, readCustomExerciseId } from '../workouts/custom-exercise-validation.js'

export interface CustomExercisesRouterOptions {
  secureCookies: boolean
  getDatabaseStatus: () => DatabaseStatus
}

/**
 * /api/users/me/custom-exercises (FIT-33, WM-4): the signed-in user's own exercise library. There
 * is no route with a user id; an exercise id that belongs to someone else is reported exactly
 * like one that doesn't exist (404).
 */
export function createCustomExercisesRouter({ secureCookies, getDatabaseStatus }: CustomExercisesRouterOptions): Router {
  const router = Router()
  const path = '/users/me/custom-exercises'
  router.use(path, requireDatabase(getDatabaseStatus), requireAuth(secureCookies))

  router.get(path, async (_req, res) => {
    res.json(await listCustomExercises(authenticated(res).userId))
  })

  router.post(path, async (req, res) => {
    res.status(201).json(await createCustomExercise(authenticated(res).userId, parseCustomExercise(req.body)))
  })

  router.patch(`${path}/:id`, async (req, res) => {
    const id = readCustomExerciseId(req.params.id)
    res.json(await updateCustomExercise(authenticated(res).userId, id, parseCustomExerciseUpdate(req.body)))
  })

  router.delete(`${path}/:id`, async (req, res) => {
    const id = readCustomExerciseId(req.params.id)
    await deleteCustomExercise(authenticated(res).userId, id)
    res.status(204).end()
  })

  return router
}
