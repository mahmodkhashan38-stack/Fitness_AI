import { vi } from 'vitest'
import type { CustomExercise } from '@/types/custom-exercise'
import type { PlannedSet, PlannedSetInput, WorkoutRoutine } from '@/types/workout-routine'

/**
 * A small stateful stand-in for the routines and custom exercises API (by method and URL) for
 * component tests of the workout screens. It records every call so tests can assert what was sent.
 */
export interface WorkoutApi {
  routines: WorkoutRoutine[]
  custom: CustomExercise[]
  calls: { method: string; url: string; body: unknown }[]
  /** Consulted first; return a Response to override the default behaviour. */
  override: ((method: string, url: string, body: unknown) => Response | undefined) | null
}

export const routine = (overrides: Partial<WorkoutRoutine> = {}): WorkoutRoutine => ({
  id: '665f1c2b9d3e4a0012345678',
  name: 'Push Day',
  exercises: [
    {
      itemId: 'item-1',
      source: 'catalog',
      exerciseId: 'chest.barbell-bench-press',
      name: 'Barbell Bench Press',
      muscleGroup: 'chest',
      equipment: 'barbell',
      loadType: 'external',
      loading: 'bilateral',
      restSeconds: 120,
      sets: [{ setId: 'set-1', type: 'normal', reps: 8, minReps: 8, maxReps: 8, weightKg: 80 }],
    },
  ],
  revision: 0,
  createdAt: '2026-11-20T10:00:00.000Z',
  updatedAt: '2026-11-20T10:00:00.000Z',
  ...overrides,
})

const json = (body: unknown, status = 200) => Response.json(body, { status })

export function installWorkoutApi(initial: { routines?: WorkoutRoutine[]; custom?: CustomExercise[] } = {}): WorkoutApi {
  const api: WorkoutApi = { routines: initial.routines ?? [], custom: initial.custom ?? [], calls: [], override: null }
  let next = 1
  vi.stubEnv('VITE_API_BASE_URL', '/api')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET'
      const url = String(input)
      const body = typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined
      api.calls.push({ method, url, body })
      const overridden = api.override?.(method, url, body)
      if (overridden) return overridden
      const base = '/api/users/me/workout-routines'
      const match = url.match(/^\/api\/users\/me\/workout-routines\/([^/]+)(\/duplicate)?$/)
      if (url === base && method === 'GET') {
        return json({ routines: api.routines.map((entry) => ({ id: entry.id, name: entry.name, exerciseCount: entry.exercises.length, revision: entry.revision, updatedAt: entry.updatedAt, ...(entry.lastPerformedAt ? { lastPerformedAt: entry.lastPerformedAt } : {}) })) })
      }
      if (url === base && method === 'POST') {
        const input = body as { name: string; exercises: { itemId: string; exerciseId: string; source: 'catalog' | 'custom'; restSeconds: number; sets: PlannedSetInput[] }[] }
        // Exact reps are mirrored into the range, as the API does during the FIT-49 expand phase.
        const sets = (list: PlannedSetInput[]): PlannedSet[] => list.map((set) => ('reps' in set ? { ...set, minReps: set.reps, maxReps: set.reps } : set))
        const created = routine({ id: `66600000000000000000000${next++}`, name: input.name, exercises: input.exercises.map((item) => ({ ...routine().exercises[0]!, ...item, sets: sets(item.sets) })) })
        api.routines.unshift(created)
        return json(created, 201)
      }
      if (match) {
        const found = api.routines.find((entry) => entry.id === decodeURIComponent(match[1]!))
        if (!found) return json({ error: { code: 'ROUTINE_NOT_FOUND', message: 'x' } }, 404)
        if (match[2] && method === 'POST') {
          const copy = { ...found, id: `66700000000000000000000${next++}`, name: `${found.name} (copy)`, revision: 0 }
          api.routines.unshift(copy)
          return json(copy, 201)
        }
        if (method === 'GET') return json(found)
        if (method === 'DELETE') {
          api.routines = api.routines.filter((entry) => entry !== found)
          return new Response(null, { status: 204 })
        }
        if (method === 'PUT') {
          const input = body as { name: string; revision: number; exercises: unknown[] }
          if (input.revision !== found.revision) return json({ error: { code: 'ROUTINE_REVISION_CONFLICT', message: 'x', current: found } }, 409)
          const updated = { ...found, name: input.name, revision: found.revision + 1 }
          api.routines = api.routines.map((entry) => (entry === found ? updated : entry))
          return json(updated)
        }
      }
      if (url === '/api/users/me/custom-exercises' && method === 'GET') return json({ exercises: api.custom })
      if (url === '/api/users/me/custom-exercises' && method === 'POST') {
        const input = body as Omit<CustomExercise, 'id' | 'revision' | 'createdAt' | 'updatedAt'>
        const created: CustomExercise = { id: `66800000000000000000000${next++}`, ...input, revision: 0, createdAt: '2026-11-27T10:00:00.000Z', updatedAt: '2026-11-27T10:00:00.000Z' }
        api.custom.push(created)
        return json(created, 201)
      }
      return json({ error: { code: 'INTERNAL_ERROR', message: `Not mocked: ${method} ${url}` } }, 500)
    }),
  )
  return api
}

/** jsdom has no <dialog>.showModal(); stub it so dialogs open and close (native behaviour is covered in Playwright). */
export function stubDialogs() {
  const proto = HTMLDialogElement.prototype as HTMLDialogElement & { showModal: () => void; close: () => void }
  const original = { showModal: proto.showModal, close: proto.close }
  proto.showModal = function (this: HTMLDialogElement) {
    this.setAttribute('open', '')
  }
  proto.close = function (this: HTMLDialogElement) {
    this.removeAttribute('open')
  }
  return () => {
    proto.showModal = original.showModal
    proto.close = original.close
  }
}
