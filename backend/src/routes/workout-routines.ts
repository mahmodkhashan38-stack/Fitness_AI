import { Router } from 'express'
import type { DatabaseStatus } from '../database/connection.js'
import { authenticated, requireAuth, requireDatabase } from '../middleware/auth.js'
import { createRoutine, deleteRoutine, duplicateRoutine, getRoutine, listRoutines, replaceRoutine } from '../services/routine-service.js'
import { parseRoutine, parseRoutineReplacement, readRoutineId } from '../workouts/routine-validation.js'

export interface WorkoutRoutinesRouterOptions {
  secureCookies: boolean
  getDatabaseStatus: () => DatabaseStatus
}

/**
 * /api/users/me/workout-routines (FIT-34, WM-5): the signed-in user's own routines. There is no
 * route with a user id; a routine id that belongs to someone else is reported exactly like one
 * that doesn't exist (404).
 */
export function createWorkoutRoutinesRouter({ secureCookies, getDatabaseStatus }: WorkoutRoutinesRouterOptions): Router {
  const router = Router()
  const path = '/users/me/workout-routines'
  router.use(path, requireDatabase(getDatabaseStatus), requireAuth(secureCookies))

  router.get(path, async (_req, res) => {
    res.json(await listRoutines(authenticated(res).userId))
  })

  router.post(path, async (req, res) => {
    res.status(201).json(await createRoutine(authenticated(res).userId, parseRoutine(req.body)))
  })

  router.get(`${path}/:id`, async (req, res) => {
    res.json(await getRoutine(authenticated(res).userId, readRoutineId(req.params.id)))
  })

  router.put(`${path}/:id`, async (req, res) => {
    const id = readRoutineId(req.params.id)
    res.json(await replaceRoutine(authenticated(res).userId, id, parseRoutineReplacement(req.body)))
  })

  router.delete(`${path}/:id`, async (req, res) => {
    await deleteRoutine(authenticated(res).userId, readRoutineId(req.params.id))
    res.status(204).end()
  })

  router.post(`${path}/:id/duplicate`, async (req, res) => {
    const id = readRoutineId(req.params.id)
    res.status(201).json(await duplicateRoutine(authenticated(res).userId, id))
  })

  return router
}
