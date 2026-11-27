/**
 * Keeps the FIT-31 snapshot and loading rules from being bypassed (FIT-31). Those rules run in
 * document middleware (`pre('validate')`), which query updates, replacements, bulk writes and lean
 * inserts skip. On the workout models, query updates may therefore not touch the guarded fields,
 * and replacements, bulk writes other than deletes, and insertMany are refused: changes load the
 * document, change it and `save()` it (inside the transaction; docs/workout-architecture.md, §8).
 * Query updates of other fields (e.g. `name` with a `revision` condition) stay allowed.
 */
import type { Schema } from 'mongoose'

export class GuardedWriteError extends Error {
  constructor(what: string) {
    super(`${what} can only be changed by saving the document`)
    this.name = 'GuardedWriteError'
  }
}

/**
 * The paths an update writes, or null when it can't be read path by path (an aggregation pipeline).
 * Operator updates (`$set`, `$unset`, `$push`, `$rename`, …) and plain-field updates are both read.
 */
export function updatePaths(update: unknown): string[] | null {
  if (Array.isArray(update)) return null
  if (update === null || typeof update !== 'object') return []
  const paths: string[] = []
  for (const [key, value] of Object.entries(update)) {
    if (!key.startsWith('$')) {
      paths.push(key)
      continue
    }
    if (value === null || typeof value !== 'object') continue
    for (const [path, target] of Object.entries(value)) {
      paths.push(path)
      if (key === '$rename' && typeof target === 'string') paths.push(target)
    }
  }
  return paths
}

export function touchesGuardedPath(paths: readonly string[] | null, guarded: readonly string[]): boolean {
  if (paths === null) return true
  return paths.some((path) => guarded.some((field) => path === field || path.startsWith(`${field}.`) || field.startsWith(`${path}.`)))
}

const UPDATES = ['updateOne', 'updateMany', 'findOneAndUpdate'] as const
const REPLACEMENTS = ['replaceOne', 'findOneAndReplace'] as const
const ALLOWED_BULK_OPERATIONS = new Set(['deleteOne', 'deleteMany'])

export function guardWrites<T>(schema: Schema<T>, guarded: readonly string[], what: string): void {
  schema.pre([...UPDATES], { document: false, query: true }, function () {
    if (touchesGuardedPath(updatePaths(this.getUpdate()), guarded)) throw new GuardedWriteError(what)
  })
  schema.pre([...REPLACEMENTS], { document: false, query: true }, function () {
    throw new GuardedWriteError(what)
  })
  schema.pre('bulkWrite', function (operations) {
    if (operations.some((operation) => !Object.keys(operation).every((kind) => ALLOWED_BULK_OPERATIONS.has(kind)))) throw new GuardedWriteError(what)
  })
  // insertMany can skip validation (`lean`), and its middleware can't see that option: refused
  // entirely. Workout documents are created one at a time with `create()` or `save()`.
  schema.pre('insertMany', function () {
    throw new GuardedWriteError(what)
  })
}
