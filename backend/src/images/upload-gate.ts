/**
 * Limits how many image uploads one API instance processes at the same time. Each upload can hold
 * a 10 MB body and about 50 MB while sharp decodes it, so without a limit a burst of uploads (even
 * from one account) could exhaust the container's memory.
 *
 * At most `maxActive` uploads run; up to `maxQueued` more wait (each at most `queueTimeoutMs`);
 * anything beyond that is refused at once. A request takes its slot before its body is read, so a
 * refused or waiting upload costs no body buffering.
 */
export interface UploadGateOptions {
  maxActive: number
  maxQueued: number
  queueTimeoutMs: number
}

/** One upload at a time per instance: about 50 MB per 48-megapixel image leaves headroom on a 512 MB instance. */
export const DEFAULT_UPLOAD_GATE: UploadGateOptions = { maxActive: 1, maxQueued: 4, queueTimeoutMs: 10_000 }

/** Why a slot wasn't granted: the queue was full, the wait timed out, or the caller gave up. */
export class UploadGateBusy extends Error {
  constructor(readonly reason: 'queue_full' | 'queue_timeout' | 'aborted') {
    super(`Upload gate: ${reason}`)
    this.name = 'UploadGateBusy'
  }
}

/** Call once (or more: later calls do nothing) when the upload has finished, however it ended. */
export type ReleaseSlot = () => void

interface Waiter {
  grant: (release: ReleaseSlot) => void
  refuse: (error: UploadGateBusy) => void
}

export interface UploadGate {
  acquire(signal?: AbortSignal): Promise<ReleaseSlot>
  stats(): { active: number; queued: number; peakActive: number }
}

export function createUploadGate({ maxActive, maxQueued, queueTimeoutMs }: UploadGateOptions = DEFAULT_UPLOAD_GATE): UploadGate {
  if (!Number.isInteger(maxActive) || maxActive < 1) throw new Error('maxActive must be a positive integer')
  let active = 0
  let peakActive = 0
  const queue: Waiter[] = []

  const slot = (): ReleaseSlot => {
    active += 1
    peakActive = Math.max(peakActive, active)
    let released = false
    return () => {
      if (released) return
      released = true
      active -= 1
      // Hand the slot to the longest waiter.
      const next = queue.shift()
      if (next) next.grant(slot())
    }
  }

  return {
    acquire(signal) {
      if (signal?.aborted) return Promise.reject(new UploadGateBusy('aborted'))
      if (active < maxActive) return Promise.resolve(slot())
      if (queue.length >= maxQueued) return Promise.reject(new UploadGateBusy('queue_full'))

      return new Promise<ReleaseSlot>((resolve, reject) => {
        const leave = () => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', onAbort)
          const index = queue.indexOf(waiter)
          if (index >= 0) queue.splice(index, 1)
        }
        const waiter: Waiter = {
          grant: (release) => {
            leave()
            // Granted after the caller left: give the slot straight back.
            if (signal?.aborted) {
              release()
              reject(new UploadGateBusy('aborted'))
              return
            }
            resolve(release)
          },
          refuse: (error) => {
            leave()
            reject(error)
          },
        }
        const onAbort = () => waiter.refuse(new UploadGateBusy('aborted'))
        const timer = setTimeout(() => waiter.refuse(new UploadGateBusy('queue_timeout')), queueTimeoutMs)
        signal?.addEventListener('abort', onAbort, { once: true })
        queue.push(waiter)
      })
    },
    stats: () => ({ active, queued: queue.length, peakActive }),
  }
}
