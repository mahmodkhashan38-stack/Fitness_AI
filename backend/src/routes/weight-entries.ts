import { Router } from 'express'
import type { DatabaseStatus } from '../database/connection.js'
import { authenticated, requireAuth, requireDatabase } from '../middleware/auth.js'
import { addWeightEntry, deleteWeightEntry, listWeightEntries, updateWeightEntry } from '../services/weight-entry-service.js'
import { parseWeightEntry, parseWeightEntryUpdate, readEntryId } from '../weight/validation.js'

export interface WeightEntriesRouterOptions {
  secureCookies: boolean
  getDatabaseStatus: () => DatabaseStatus
}

/**
 * /api/users/me/weight-entries (FIT-16): the signed-in user's own weight history. As for the
 * fitness profile, there is no route with a user id; an entry id that belongs to someone else is
 * reported exactly like one that doesn't exist (404).
 */
export function createWeightEntriesRouter({ secureCookies, getDatabaseStatus }: WeightEntriesRouterOptions): Router {
  const router = Router()
  const path = '/users/me/weight-entries'
  router.use(path, requireDatabase(getDatabaseStatus), requireAuth(secureCookies))

  router.get(path, async (_req, res) => {
    res.json(await listWeightEntries(authenticated(res).userId))
  })

  router.post(path, async (req, res) => {
    res.status(201).json(await addWeightEntry(authenticated(res).userId, parseWeightEntry(req.body)))
  })

  router.patch(`${path}/:id`, async (req, res) => {
    const id = readEntryId(req.params.id)
    res.json(await updateWeightEntry(authenticated(res).userId, id, parseWeightEntryUpdate(req.body)))
  })

  router.delete(`${path}/:id`, async (req, res) => {
    const id = readEntryId(req.params.id)
    res.json({ profile: await deleteWeightEntry(authenticated(res).userId, id) })
  })

  return router
}
