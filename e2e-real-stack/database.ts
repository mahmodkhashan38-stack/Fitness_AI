import { createRequire } from 'node:module'
import path from 'node:path'

// The driver is the backend's dependency (not the frontend's): loaded from backend/node_modules, typed minimally.
type ObjectId = { toHexString(): string }
interface Collection {
  findOne(filter: object, options?: object): Promise<Record<string, unknown> | null>
  find(filter: object, options?: object): { toArray(): Promise<Record<string, unknown>[]> }
  countDocuments(filter: object): Promise<number>
}
interface Client {
  connect(): Promise<Client>
  db(): { collection(name: string): Collection }
  close(): Promise<void>
}

/**
 * Read-only checks against the real-stack test database (never production: the URI comes from
 * global-setup, which created the database for this run).
 */
export interface Database {
  userId: (email: string) => Promise<ObjectId>
  count: (collection: string, userId: ObjectId, filter?: Record<string, unknown>) => Promise<number>
  /** Recorded sets of the user's active workout, as stored on the server. */
  doneSets: (userId: ObjectId) => Promise<number>
  /** The user's finished workouts as stored, oldest first. */
  completedSessions: (userId: ObjectId) => Promise<StoredSession[]>
  close: () => Promise<void>
}

export interface StoredSet { type: string; weightKg: number | null; reps: number | null; startedAt: Date | null; endedAt: Date | null; corrected?: boolean }
export interface StoredSession {
  startedAt: Date
  finishedAt: Date
  revision: number
  routineId: unknown
  exercises: { name: string; sets: StoredSet[]; summary: Record<string, number> }[]
  summary: Record<string, number>
}

export async function openDatabase(): Promise<Database> {
  const uri = process.env.REAL_STACK_MONGODB_URI
  if (!uri) throw new Error('REAL_STACK_MONGODB_URI is not set: run through playwright.real-stack.config.ts')
  const backendRequire = createRequire(path.resolve(import.meta.dirname, '..', 'backend', 'package.json'))
  const { MongoClient } = backendRequire('mongodb') as { MongoClient: new (uri: string) => Client }
  const client = await new MongoClient(uri).connect()
  const db = client.db()
  return {
    userId: async (email) => {
      const user = await db.collection('users').findOne({ email: email.toLowerCase() }, { projection: { _id: 1 } })
      if (!user) throw new Error(`No user ${email}`)
      return user._id as ObjectId
    },
    count: (collection, userId, filter = {}) => db.collection(collection).countDocuments(collection === 'users' ? { _id: userId } : { userId, ...filter }),
    doneSets: async (userId) => {
      const session = await db.collection('workoutsessions').findOne({ userId, status: 'active' })
      const exercises = ((session?.exercises as unknown[] | undefined) ?? []) as { sets: { endedAt?: Date }[] }[]
      return exercises.flatMap((exercise) => exercise.sets).filter((set) => set.endedAt).length
    },
    completedSessions: async (userId) =>
      (await db.collection('workoutsessions').find({ userId, status: 'completed' }, { sort: { startedAt: 1 } }).toArray()) as unknown as StoredSession[],
    close: () => client.close(),
  }
}
