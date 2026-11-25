import sharp from 'sharp'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createUploadGate, DEFAULT_UPLOAD_GATE, UploadGateBusy, type ReleaseSlot } from '../src/images/upload-gate.js'
import type { Logger } from '../src/utils/logger.js'
import { APP_ORIGIN, createClient, validRegistration, type TestClient } from './support/client.js'
import { createMemoryImageStore } from './support/image-store.js'
import { startTestDatabase } from './support/mongo.js'
import { startTestApp, type RunningServer } from './helpers.js'

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('upload gate', () => {
  it('defaults to one upload at a time per instance, with a small bounded queue', () => {
    expect(DEFAULT_UPLOAD_GATE).toEqual({ maxActive: 1, maxQueued: 4, queueTimeoutMs: 10_000 })
  })

  it('runs at most maxActive, queues up to maxQueued, refuses the rest at once', async () => {
    const gate = createUploadGate({ maxActive: 2, maxQueued: 1, queueTimeoutMs: 1000 })
    const first = await gate.acquire()
    const second = await gate.acquire()
    let thirdGranted: ReleaseSlot | undefined
    void gate.acquire().then((release) => (thirdGranted = release))
    await expect(gate.acquire()).rejects.toMatchObject({ reason: 'queue_full' })
    expect(gate.stats()).toEqual({ active: 2, queued: 1, peakActive: 2 })

    first()
    await settle()
    expect(thirdGranted).toBeTypeOf('function')
    expect(gate.stats()).toMatchObject({ active: 2, queued: 0 })
    second()
    thirdGranted!()
    expect(gate.stats()).toMatchObject({ active: 0, queued: 0, peakActive: 2 })
  })

  it('serves waiters in order, and releasing twice frees only one slot', async () => {
    const gate = createUploadGate({ maxActive: 1, maxQueued: 3, queueTimeoutMs: 1000 })
    const release = await gate.acquire()
    const order: number[] = []
    const waiters = [1, 2, 3].map((n) => gate.acquire().then((r) => (order.push(n), r)))
    release()
    release()
    await settle()
    expect(order).toEqual([1])
    expect(gate.stats()).toMatchObject({ active: 1, queued: 2 })
    ;(await waiters[0]!)()
    await settle()
    ;(await waiters[1]!)()
    await settle()
    ;(await waiters[2]!)()
    expect(order).toEqual([1, 2, 3])
    expect(gate.stats()).toMatchObject({ active: 0, queued: 0, peakActive: 1 })
  })

  it('gives up waiting after the queue timeout', async () => {
    vi.useFakeTimers()
    try {
      const gate = createUploadGate({ maxActive: 1, maxQueued: 1, queueTimeoutMs: 5000 })
      await gate.acquire()
      const waiting = gate.acquire()
      vi.advanceTimersByTime(5000)
      await expect(waiting).rejects.toMatchObject({ reason: 'queue_timeout' })
      expect(gate.stats()).toMatchObject({ active: 1, queued: 0 })
    } finally {
      vi.useRealTimers()
    }
  })

  it('removes a waiter whose client left, and never leaks a slot granted after leaving', async () => {
    const gate = createUploadGate({ maxActive: 1, maxQueued: 2, queueTimeoutMs: 1000 })
    const release = await gate.acquire()
    const left = new AbortController()
    const waiting = gate.acquire(left.signal)
    left.abort()
    await expect(waiting).rejects.toBeInstanceOf(UploadGateBusy)
    expect(gate.stats()).toMatchObject({ queued: 0 })
    await expect(gate.acquire(left.signal)).rejects.toMatchObject({ reason: 'aborted' })
    release()
    expect(gate.stats()).toMatchObject({ active: 0 })
  })

  it('never exceeds maxActive under a burst of 50 uploads with random durations', async () => {
    const gate = createUploadGate({ maxActive: 2, maxQueued: 50, queueTimeoutMs: 10_000 })
    let running = 0
    let peak = 0
    await Promise.all(
      Array.from({ length: 50 }, async () => {
        const release = await gate.acquire()
        running += 1
        peak = Math.max(peak, running)
        await new Promise((resolve) => setTimeout(resolve, Math.random() * 5))
        running -= 1
        release()
      }),
    )
    expect(peak).toBe(2)
    expect(gate.stats()).toEqual({ active: 0, queued: 0, peakActive: 2 })
  })
})

// ---- HTTP: the gate on PUT /api/users/me/images/:kind ----

const generous = { windowMs: 60_000, limit: 10_000 }
const logLines: { message: string; fields?: Record<string, unknown> }[] = []
const capturingLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: (message, fields) => void logLines.push({ message, fields }),
  error: (message, fields) => void logLines.push({ message, fields }),
}

let db: Awaited<ReturnType<typeof startTestDatabase>>
const memory = createMemoryImageStore()
let running: RunningServer
let image: Uint8Array

beforeAll(async () => {
  db = await startTestDatabase()
  image = new Uint8Array(await sharp({ create: { width: 600, height: 600, channels: 3, background: '#2255aa' } }).jpeg().toBuffer())
  running = await startTestApp({
    authRateLimits: { register: generous, loginPerIp: generous, loginPerEmail: generous, imageUpload: generous },
    rateLimit: generous,
    logger: capturingLogger,
    imageStore: memory.store,
    // The production concurrency (1) with a shorter queue and timeout; production: 1 running, 4 waiting, 10 s.
    uploadGate: { maxActive: DEFAULT_UPLOAD_GATE.maxActive, maxQueued: 1, queueTimeoutMs: 1500 },
  })
})
afterAll(async () => {
  await running.close()
  await db.stop()
})
afterEach(async () => {
  memory.releasePuts()
  memory.objects.clear()
  memory.puts.peak = 0
  logLines.length = 0
  await db.clear()
})

async function signUp(email = 'alex@example.com'): Promise<string> {
  const client: TestClient = createClient(running.url)
  expect((await client.post('/api/auth/register', validRegistration({ email }))).status).toBe(201)
  return [...client.jar].map(([name, value]) => `${name}=${value}`).join('; ')
}

function upload(cookie: string, body: Uint8Array | ReadableStream<Uint8Array> = image, init: RequestInit & { contentLength?: number } = {}) {
  const headers: Record<string, string> = { Origin: APP_ORIGIN, 'Content-Type': 'image/jpeg', Cookie: cookie }
  if (init.contentLength !== undefined) headers['Content-Length'] = String(init.contentLength)
  return fetch(`${running.url}/api/users/me/images/avatar`, { method: 'PUT', headers, body, signal: init.signal, duplex: 'half' } as RequestInit)
}

/** A body that sends one chunk and then nothing until cancelled: the server can't finish reading it. */
function stalledBody() {
  let cancelled = false
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array([0xff, 0xd8, 0xff]))
    },
    cancel() {
      cancelled = true
    },
  })
  return { stream, cancelled: () => cancelled }
}

const waitFor = async (condition: () => boolean, timeoutMs = 5000) => {
  const end = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > end) throw new Error('condition not met')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('PUT /api/users/me/images/:kind under load', () => {
  it('processes one upload at a time, queues 1 and refuses the rest with 503 + Retry-After', async () => {
    const cookie = await signUp()
    memory.holdPuts()
    const requests = [upload(cookie)]
    await waitFor(() => memory.puts.active === 1)
    requests.push(upload(cookie)) // queued
    await new Promise((resolve) => setTimeout(resolve, 100))
    const refused = await upload(cookie)
    expect(refused.status).toBe(503)
    expect(refused.headers.get('retry-after')).toBe('10')
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe('IMAGE_UPLOADS_BUSY')
    expect(logLines).toContainEqual({ message: 'Image upload refused: uploads busy', fields: expect.objectContaining({ reason: 'queue_full', active: 1, queued: 1 }) })

    memory.releasePuts()
    const statuses = await Promise.all(requests.map(async (request) => (await request).status))
    expect(statuses).toEqual([200, 200])
    expect(memory.puts.peak).toBe(1)
  })

  it('refuses an excess upload without reading its body', async () => {
    const cookie = await signUp()
    memory.holdPuts()
    const requests = [upload(cookie)]
    await waitFor(() => memory.puts.active === 1)
    const queued = upload(cookie)
    await new Promise((resolve) => setTimeout(resolve, 100))
    // Declares 5 MB but sends 3 bytes and stalls: the answer comes anyway.
    const body = stalledBody()
    const refused = await upload(cookie, body.stream, { contentLength: 5_000_000 })
    expect(refused.status).toBe(503)
    memory.releasePuts()
    await Promise.all([...requests, queued])
  })

  it('times out in the queue with 503', async () => {
    const cookie = await signUp()
    memory.holdPuts()
    const requests = [upload(cookie)]
    await waitFor(() => memory.puts.active === 1)
    const started = Date.now()
    const waited = await upload(cookie)
    expect(waited.status).toBe(503)
    expect(Date.now() - started).toBeGreaterThanOrEqual(1400)
    expect(logLines).toContainEqual({ message: 'Image upload refused: uploads busy', fields: expect.objectContaining({ reason: 'queue_timeout' }) })
    memory.releasePuts()
    await Promise.all(requests)
  })

  it('releases slots after failures, so later uploads still run', async () => {
    const cookie = await signUp()
    for (let attempt = 0; attempt < 3; attempt += 1) {
      memory.failNext('put')
      expect((await upload(cookie)).status).toBe(503)
    }
    expect((await upload(cookie, new Uint8Array(Buffer.from('not an image')))).status).toBe(400)
    expect((await upload(cookie)).status).toBe(200)
  })

  it('releases the slot of a client that disconnects while its body is being read, or while waiting', async () => {
    const cookie = await signUp()
    // An upload that never finishes sending its body holds the slot…
    const stalled = [stalledBody()]
    const aborts = [new AbortController()]
    const holding = stalled.map((body, index) => upload(cookie, body.stream, { contentLength: 1_000_000, signal: aborts[index]!.signal }).catch(() => null))
    await new Promise((resolve) => setTimeout(resolve, 200))
    // …a second waits in the queue and gives up.
    const leaving = new AbortController()
    const waiting = upload(cookie, image, { signal: leaving.signal }).catch(() => null)
    await new Promise((resolve) => setTimeout(resolve, 100))
    leaving.abort()
    await waiting
    // A third now waits in the freed queue place; the stalled client disconnects.
    const next = upload(cookie)
    await new Promise((resolve) => setTimeout(resolve, 100))
    for (const controller of aborts) controller.abort()
    await Promise.all(holding)
    expect((await next).status).toBe(200)
    expect((await upload(cookie)).status).toBe(200)
  })

  it('doesn’t spend slots on uploads refused by the header checks', async () => {
    const cookie = await signUp()
    memory.holdPuts()
    const requests = [upload(cookie)]
    await waitFor(() => memory.puts.active === 1)
    const gif = await fetch(`${running.url}/api/users/me/images/avatar`, {
      method: 'PUT',
      headers: { Origin: APP_ORIGIN, 'Content-Type': 'image/gif', Cookie: cookie },
      body: 'GIF89a',
    })
    expect(gif.status).toBe(415)
    memory.releasePuts()
    await Promise.all(requests)
  })
})
