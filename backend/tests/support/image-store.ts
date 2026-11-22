import { ImageStorageError, type ImageStore, type StoredImage } from '../../src/images/storage.js'

/**
 * In-memory ImageStore for tests only (production uses Cloudinary). `failNext` makes the next call of an
 * operation fail like an unreachable storage service.
 */
export function createMemoryImageStore() {
  const objects = new Map<string, StoredImage>()
  const failures = new Set<'put' | 'get' | 'delete' | 'deletePrefix'>()
  const check = (operation: 'put' | 'get' | 'delete' | 'deletePrefix') => {
    if (failures.delete(operation)) throw new ImageStorageError(operation)
  }
  const store: ImageStore = {
    async put(key, body, contentType) {
      check('put')
      objects.set(key, { body: new Uint8Array(body), contentType })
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
  return { store, objects, failNext: (operation: 'put' | 'get' | 'delete' | 'deletePrefix') => failures.add(operation) }
}
