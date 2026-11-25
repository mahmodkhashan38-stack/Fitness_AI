import { ImageStorageError, type ImageStore, type StorageFailure, type StorageOperation, type StoredImage } from '../../src/images/storage.js'

/**
 * In-memory ImageStore for tests only (production uses Cloudinary). `failNext` makes the next call of an
 * operation fail like an unreachable storage service.
 */
export function createMemoryImageStore() {
  const objects = new Map<string, StoredImage>()
  type Method = 'put' | 'get' | 'delete' | 'deletePrefix'
  const operations: Record<Method, StorageOperation> = { put: 'upload', get: 'read', delete: 'delete', deletePrefix: 'delete-prefix' }
  const failures = new Map<Method, Omit<StorageFailure, 'operation'>>()
  const check = (method: Method) => {
    const failure = failures.get(method)
    if (!failure) return
    failures.delete(method)
    throw new ImageStorageError({ operation: operations[method], ...failure })
  }
  // Optional gate for put(): while held, uploads wait (to observe concurrency).
  let hold: Promise<void> | null = null
  let releaseHold: (() => void) | null = null
  const puts = { active: 0, peak: 0, started: 0 }
  const store: ImageStore = {
    async put(key, body, contentType) {
      puts.active += 1
      puts.started += 1
      puts.peak = Math.max(puts.peak, puts.active)
      try {
        if (hold) await hold
        check('put')
        objects.set(key, { body: new Uint8Array(body), contentType })
      } finally {
        puts.active -= 1
      }
    },
    async get(key) {
      check('get')
      return objects.get(key) ?? null
    },
    async delete(key) {
      check('delete')
      objects.delete(key)
    },
    async deletePrefix(prefix) {
      check('deletePrefix')
      let deleted = 0
      for (const key of [...objects.keys()]) {
        if (key.startsWith(prefix)) {
          objects.delete(key)
          deleted += 1
        }
      }
      return deleted
    },
  }
  return {
    store,
    objects,
    puts,
    /** Make put() wait until `release` is called. */
    holdPuts: () => {
      hold = new Promise<void>((resolve) => (releaseHold = resolve))
    },
    releasePuts: () => {
      releaseHold?.()
      hold = null
    },
    /** The next call of `method` fails as described (default: no connection). */
    failNext: (method: Method, failure: Omit<StorageFailure, 'operation'> = { category: 'network', networkCode: 'ECONNREFUSED', durationMs: 3 }) =>
      failures.set(method, failure),
  }
}
