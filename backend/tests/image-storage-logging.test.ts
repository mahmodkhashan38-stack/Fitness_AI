import sharp from 'sharp'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCloudinaryImageStore } from '../src/images/storage.js'
import { createLogger } from '../src/utils/logger.js'
import { APP_ORIGIN, createClient, validRegistration, type TestClient } from './support/client.js'
import { startTestDatabase } from './support/mongo.js'
import { startTestApp, type RunningServer } from './helpers.js'

/**
 * The whole chain with the production logger: request → Express → sharp → Cloudinary store → a
 * scripted "Cloudinary" → generic 503 for the client and one structured log line for the server.
 * The log output is checked for anything sensitive.
 */
const CONFIG = {
  cloudName: 'fitness-ai',
  apiKey: '123456789012345',
  apiSecret: 'test-api-secret-value-0123456789',
  apiOrigin: 'https://api.cloudinary.com',
  deliveryOrigin: 'https://res.cloudinary.com',
}
const generous = { windowMs: 60_000, limit: 10_000 }

let respond: (request: Request) => Response | Promise<Response> = () => Response.json({})
const sent: Request[] = []
const cloudinaryFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const request = input instanceof Request ? input : new Request(input, init)
  sent.push(request.clone())
  return respond(request)
}) as typeof fetch

let db: Awaited<ReturnType<typeof startTestDatabase>>
let running: RunningServer
const output: string[] = []

beforeAll(async () => {
  db = await startTestDatabase()
  running = await startTestApp({
    authRateLimits: { register: generous, loginPerIp: generous, loginPerEmail: generous, imageUpload: generous },
    rateLimit: generous,
    logger: createLogger({ level: 'info' }),
    imageStore: createCloudinaryImageStore(CONFIG, cloudinaryFetch),
  })
})
// restoreMocks is on: capture the production logger's output again for every test.
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => void output.push(String(line)))
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => void output.push(String(line)))
})
afterAll(async () => {
  await running.close()
  await db.stop()
})
afterEach(async () => {
  output.length = 0
  sent.length = 0
  await db.clear()
})

async function signUp(): Promise<TestClient> {
  const client = createClient(running.url)
  expect((await client.post('/api/auth/register', validRegistration({ email: 'alex@example.com' }))).status).toBe(201)
  return client
}

const JPEG = async () => new Uint8Array(await sharp({ create: { width: 800, height: 700, channels: 3, background: '#3366aa' } }).jpeg().toBuffer())

async function uploadAvatar(client: TestClient, bytes: Uint8Array) {
  const cookie = [...client.jar].map(([name, value]) => `${name}=${value}`).join('; ')
  const response = await fetch(`${running.url}/api/users/me/images/avatar?x=0&y=0.155556&w=1&h=0.844444`, {
    method: 'PUT',
    headers: { Origin: APP_ORIGIN, 'Content-Type': 'image/jpeg', Cookie: cookie },
    body: bytes,
  })
  return { status: response.status, requestId: response.headers.get('x-request-id'), body: (await response.json()) as unknown, cookie }
}

/** The single storage-failure log line. */
function failureLine() {
  const lines = output.map((line) => JSON.parse(line) as Record<string, unknown>).filter((entry) => entry.message === 'Image storage request failed')
  expect(lines).toHaveLength(1)
  return lines[0]!
}

/** Nothing secret in anything written to the log. */
async function expectNothingSensitive(cookie: string, image: Uint8Array) {
  const all = output.join('\n')
  const form = sent[0] ? await sent[0].clone().formData().catch(() => null) : null
  const signature = form?.get('signature')
  expect(all).not.toContain(CONFIG.apiSecret)
  expect(all).not.toContain(CONFIG.apiKey)
  if (typeof signature === 'string') expect(all).not.toContain(signature)
  expect(all).not.toMatch(/authorization|basic [a-z0-9+/=]{10,}|s--[A-Za-z0-9_-]{8}--|String to sign|cloudinary\.com/i)
  for (const part of cookie.split('; ')) expect(all).not.toContain(part.split('=')[1]!)
  expect(all).not.toContain(Buffer.from(image.subarray(0, 48)).toString('base64'))
}

/** The client's body: generic message plus the request id (the same id as in the server log). */
const generic = (requestId: string | null) => ({
  error: { code: 'IMAGE_STORAGE_UNAVAILABLE', message: 'Photos can’t be saved or loaded right now. Please try again in a moment.', requestId },
})

describe('Cloudinary upload failures are logged, safely, and stay generic for the client', () => {
  it('invalid credentials (401 Invalid Signature)', async () => {
    respond = async (request) => {
      const form = await request.formData()
      return Response.json(
        { error: { message: `Invalid Signature ${String(form.get('signature'))}. String to sign - 'overwrite=false&public_id=${String(form.get('public_id'))}&timestamp=${String(form.get('timestamp'))}&type=authenticated'.` } },
        { status: 401 },
      )
    }
    const client = await signUp()
    const image = await JPEG()
    const result = await uploadAvatar(client, image)
    expect(result.status).toBe(503)
    expect(result.body).toEqual(generic(result.requestId))

    const line = failureLine()
    expect(line).toMatchObject({
      level: 'error',
      requestId: result.requestId,
      kind: 'avatar',
      operation: 'upload',
      category: 'credentials',
      httpStatus: 401,
      providerCode: 'invalid_signature',
      providerMessage: 'Invalid Signature [hex]',
    })
    expect(line.durationMs).toEqual(expect.any(Number))
    await expectNothingSensitive(result.cookie, image)
  })

  it('Cloudinary API error (500)', async () => {
    respond = () => Response.json({ error: { message: 'General error' } }, { status: 500 })
    const client = await signUp()
    const result = await uploadAvatar(client, await JPEG())
    expect(result.body).toEqual(generic(result.requestId))
    expect(failureLine()).toMatchObject({ operation: 'upload', category: 'server_error', httpStatus: 500, providerCode: 'other', providerMessage: 'General error' })
  })

  it('network timeout', async () => {
    respond = () => Promise.reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
    const client = await signUp()
    const image = await JPEG()
    const result = await uploadAvatar(client, image)
    expect(result.body).toEqual(generic(result.requestId))
    const line = failureLine()
    expect(line).toMatchObject({ operation: 'upload', category: 'timeout' })
    expect(line).not.toHaveProperty('httpStatus')
    await expectNothingSensitive(result.cookie, image)
  })

  it('unexpected response (a public asset instead of an authenticated one)', async () => {
    respond = async (request) => {
      const form = await request.formData()
      return Response.json({ public_id: form.get('public_id'), type: 'upload', secure_url: 'https://res.cloudinary.com/fitness-ai/image/upload/x.webp' })
    }
    const client = await signUp()
    const image = await JPEG()
    const result = await uploadAvatar(client, image)
    expect(result.body).toEqual(generic(result.requestId))
    expect(failureLine()).toMatchObject({ operation: 'upload', category: 'unexpected_result', httpStatus: 200, providerMessage: 'type is upload, expected authenticated' })
    await expectNothingSensitive(result.cookie, image)
    // The user record wasn't pointed at the unconfirmed upload.
    expect((await client.get<{ user: { avatarUrl: string | null } }>('/api/auth/me')).body.user.avatarUrl).toBeNull()
  })
})

describe('a failed replacement never touches the current photo', () => {
  it('keeps the existing avatar, deletes only the new asset, and logs the clean-up', async () => {
    let uploads = 0
    const destroyed: string[] = []
    respond = async (request) => {
      const url = new URL(request.url)
      if (url.pathname.endsWith('/image/destroy')) {
        const params = new URLSearchParams(await request.text())
        destroyed.push(`${params.get('type')}:${params.get('public_id')}`)
        return Response.json({ result: params.get('type') === 'upload' ? 'ok' : 'not found' })
      }
      if (url.pathname.endsWith('/image/upload')) {
        uploads += 1
        const form = await request.formData()
        // First upload works; the replacement comes back as a public asset.
        return Response.json({ public_id: form.get('public_id'), type: uploads === 1 ? 'authenticated' : 'upload' })
      }
      return new Response(new Uint8Array([0x52, 0x49]), { headers: { 'Content-Type': 'image/webp' } })
    }
    const client = await signUp()
    const first = await uploadAvatar(client, await JPEG())
    expect(first.status).toBe(200)
    const current = (first.body as { user: { avatarUrl: string } }).user.avatarUrl
    const currentId = /v=([0-9a-f]+)/.exec(current)![1]!

    const failed = await uploadAvatar(client, await JPEG())
    expect(failed.status).toBe(503)
    expect(failed.body).toEqual(generic(failed.requestId))

    // Only the new asset was targeted (under both types); the current one never.
    expect(destroyed).toHaveLength(2)
    expect(destroyed.some((target) => target.includes(currentId))).toBe(false)
    expect(destroyed.map((target) => target.split(':')[0])).toEqual(['authenticated', 'upload'])
    expect(failureLine()).toMatchObject({ requestId: failed.requestId, operation: 'upload', category: 'unexpected_result', cleanup: 'deleted' })

    // The user still has the first photo.
    const me = await client.get<{ user: { avatarUrl: string } }>('/api/auth/me')
    expect(me.body.user.avatarUrl).toBe(current)
  })
})
