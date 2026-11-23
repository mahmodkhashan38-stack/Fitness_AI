import sharp from 'sharp'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { IMAGE_MAX_BYTES, MESSAGES, parseCrop, processProfileImage, sniffImageType } from '../src/images/processing.js'
import { UserModel } from '../src/models/user.js'
import type { Logger } from '../src/utils/logger.js'
import { APP_ORIGIN, createClient, validRegistration, type TestClient } from './support/client.js'
import { createMemoryImageStore } from './support/image-store.js'
import { startTestDatabase } from './support/mongo.js'
import { startTestApp, type RunningServer } from './helpers.js'

const generous = { windowMs: 60_000, limit: 10_000 }
const RED = { r: 220, g: 20, b: 20 }
const BLUE = { r: 20, g: 20, b: 220 }

const logLines: string[] = []
const capturingLogger: Logger = {
  debug: (message, fields) => logLines.push(JSON.stringify({ message, fields })),
  info: (message, fields) => logLines.push(JSON.stringify({ message, fields })),
  warn: (message, fields) => logLines.push(JSON.stringify({ message, fields })),
  error: (message, fields) => logLines.push(JSON.stringify({ message, fields })),
}

/** A test image: left half red, right half blue (so crops and rotation can be checked by colour). */
async function image(width: number, height: number, format: 'jpeg' | 'png' | 'webp' = 'jpeg', options: { orientation?: number; exif?: boolean } = {}) {
  const left = await sharp({ create: { width: Math.ceil(width / 2), height, channels: 3, background: RED } }).png().toBuffer()
  let pipeline = sharp({ create: { width, height, channels: 3, background: BLUE } }).composite([{ input: left, left: 0, top: 0 }])
  pipeline = pipeline[format]()
  if (options.orientation) pipeline = pipeline.withMetadata({ orientation: options.orientation })
  if (options.exif) pipeline = pipeline.withExif({ IFD0: { Artist: 'Private Person', Copyright: 'Secret Location' } })
  return new Uint8Array(await pipeline.toBuffer())
}

/** Average colour of the output's centre: 'red', 'blue' or 'mixed'. */
async function colourOf(bytes: Uint8Array): Promise<'red' | 'blue' | 'mixed'> {
  const { channels } = await sharp(bytes).stats()
  const [r, , b] = channels.map((channel) => channel.mean)
  if (r! > 150 && b! < 80) return 'red'
  if (b! > 150 && r! < 80) return 'blue'
  return 'mixed'
}

describe('sniffImageType', () => {
  it('recognises JPG, PNG and WebP by their bytes only', async () => {
    expect(sniffImageType(await image(10, 10, 'jpeg'))).toBe('image/jpeg')
    expect(sniffImageType(await image(10, 10, 'png'))).toBe('image/png')
    expect(sniffImageType(await image(10, 10, 'webp'))).toBe('image/webp')
    expect(sniffImageType(new Uint8Array(Buffer.from('GIF89a\x01\x00')))).toBeNull()
    expect(sniffImageType(new Uint8Array(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')))).toBeNull()
    expect(sniffImageType(new Uint8Array(Buffer.from('RIFF0000WAVE')))).toBeNull()
    expect(sniffImageType(new Uint8Array())).toBeNull()
  })
})

describe('parseCrop', () => {
  it('is optional, but all four values or none', () => {
    expect(parseCrop({})).toBeUndefined()
    expect(parseCrop({ x: '0.25', y: '0', w: '0.5', h: '1' })).toEqual({ x: 0.25, y: 0, width: 0.5, height: 1 })
    expect(() => parseCrop({ x: '0.25' })).toThrow(MESSAGES.crop)
  })

  it.each([
    { x: '-0.1', y: '0', w: '0.5', h: '0.5' },
    { x: '1', y: '0', w: '0.5', h: '0.5' },
    { x: '0.6', y: '0', w: '0.5', h: '0.5' },
    { x: '0', y: '0', w: '0', h: '0.5' },
    { x: 'NaN', y: '0', w: '0.5', h: '0.5' },
    { x: '1e-1', y: '0', w: '0.5', h: '0.5' },
    { x: ['0', '0'], y: '0', w: '0.5', h: '0.5' },
  ])('rejects %j', (query) => {
    expect(() => parseCrop(query)).toThrow(MESSAGES.crop)
  })
})

describe('processProfileImage', () => {
  it.each(['jpeg', 'png', 'webp'] as const)('turns a %s into a square 512 px WebP avatar', async (format) => {
    const output = await processProfileImage('avatar', await image(900, 600, format), undefined)
    expect(sniffImageType(output)).toBe('image/webp')
    expect(await sharp(output).metadata()).toMatchObject({ format: 'webp', width: 512, height: 512 })
  })

  it('makes a 1800 × 600 cover, centre-cropped without a crop', async () => {
    const output = await processProfileImage('cover', await image(2400, 1600), undefined)
    expect(await sharp(output).metadata()).toMatchObject({ width: 1800, height: 600 })
    expect(await colourOf(output)).toBe('mixed')
  })

  it('uses the chosen area', async () => {
    const input = await image(1000, 500)
    expect(await colourOf(await processProfileImage('avatar', input, { x: 0, y: 0, width: 0.5, height: 1 }))).toBe('red')
    expect(await colourOf(await processProfileImage('avatar', input, { x: 0.5, y: 0, width: 0.5, height: 1 }))).toBe('blue')
  })

  it('applies the camera orientation before cropping (crops match what the browser showed)', async () => {
    // 800 × 400, left half red, stored with orientation 6 (rotate 90° clockwise): displayed 400 × 800 with red on top.
    const input = await image(800, 400, 'jpeg', { orientation: 6 })
    expect(await colourOf(await processProfileImage('avatar', input, { x: 0, y: 0, width: 1, height: 0.5 }))).toBe('red')
    expect(await colourOf(await processProfileImage('avatar', input, { x: 0, y: 0.5, width: 1, height: 0.5 }))).toBe('blue')
  })

  it('drops all metadata (camera details, location)', async () => {
    const input = await image(600, 600, 'jpeg', { exif: true, orientation: 1 })
    expect((await sharp(input).metadata()).exif).toBeDefined()
    const output = await processProfileImage('avatar', input, undefined)
    const metadata = await sharp(output).metadata()
    expect(metadata.exif).toBeUndefined()
    expect(metadata.xmp).toBeUndefined()
    expect(Buffer.from(output).includes('Secret Location')).toBe(false)
  })

  it('accepts an image whose extension or declared type is wrong, as long as the bytes are JPG, PNG or WebP', async () => {
    await expect(processProfileImage('avatar', await image(300, 300, 'png'), undefined)).resolves.toBeInstanceOf(Uint8Array)
  })

  it.each([
    ['text', new Uint8Array(Buffer.from('hello, this is not an image')), MESSAGES.type],
    ['GIF', new Uint8Array(Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;')), MESSAGES.type],
    ['a truncated JPEG', new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]), MESSAGES.unreadable],
  ])('rejects %s', async (_name, input, message) => {
    await expect(processProfileImage('avatar', input, undefined)).rejects.toMatchObject({ status: 400, code: 'INVALID_IMAGE', fields: { image: message } })
  })

  it('rejects decompression bombs by their pixel count', async () => {
    const bomb = new Uint8Array(await sharp({ create: { width: 8000, height: 8000, channels: 3, background: RED } }).png().toBuffer())
    expect(bomb.byteLength).toBeLessThan(IMAGE_MAX_BYTES)
    await expect(processProfileImage('cover', bomb, undefined)).rejects.toMatchObject({ fields: { image: MESSAGES.pixels } })
  })

  it('rejects images or areas too small for the shape', async () => {
    await expect(processProfileImage('avatar', await image(100, 100), undefined)).rejects.toMatchObject({
      fields: { image: 'This image is too small. Choose one at least 128 × 128 pixels.' },
    })
    await expect(processProfileImage('cover', await image(500, 500), undefined)).rejects.toMatchObject({
      fields: { image: 'This image is too small. Choose one at least 600 × 200 pixels.' },
    })
    await expect(processProfileImage('avatar', await image(1000, 1000), { x: 0, y: 0, width: 0.1, height: 0.1 })).rejects.toMatchObject({
      fields: { image: 'This image is too small. Choose one at least 128 × 128 pixels, or select a larger area.' },
    })
  })
})

// ---- HTTP ----

let db: Awaited<ReturnType<typeof startTestDatabase>>
const memory = createMemoryImageStore()
let running: RunningServer
let limited: RunningServer
let unconfigured: RunningServer

beforeAll(async () => {
  db = await startTestDatabase()
  const authRateLimits = { register: generous, loginPerIp: generous, loginPerEmail: generous, imageUpload: generous }
  running = await startTestApp({ authRateLimits, rateLimit: generous, logger: capturingLogger, imageStore: memory.store })
  limited = await startTestApp({
    authRateLimits: { register: generous, loginPerIp: generous, loginPerEmail: generous, imageUpload: { windowMs: 60_000, limit: 2 } },
    rateLimit: generous,
    imageStore: memory.store,
  })
  unconfigured = await startTestApp({ authRateLimits, rateLimit: generous })
})
afterAll(async () => {
  await running.close()
  await limited.close()
  await unconfigured.close()
  await db.stop()
})
afterEach(async () => {
  logLines.length = 0
  memory.objects.clear()
  await db.clear()
})

interface PublicUser {
  id: string
  avatarUrl: string | null
  coverUrl: string | null
}
type ErrorBody = { error: { code: string; message: string; fields?: Record<string, string> } }

async function signUp(server = running, email = 'alex@example.com'): Promise<TestClient> {
  const client = createClient(server.url)
  expect((await client.post('/api/auth/register', validRegistration({ email }))).status).toBe(201)
  return client
}

/** Sends raw bytes like the app does (same-origin, session cookie). */
async function upload(client: TestClient, kind: string, body: Uint8Array | null, type = 'image/jpeg', query = '', headers: Record<string, string> = {}) {
  const cookie = [...client.jar].map(([name, value]) => `${name}=${value}`).join('; ')
  const response = await fetch(`${baseOf(client)}/api/users/me/images/${kind}${query}`, {
    method: 'PUT',
    headers: { Origin: APP_ORIGIN, 'Content-Type': type, ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: body ?? undefined,
  })
  const text = await response.text()
  return {
    status: response.status,
    requestId: response.headers.get('x-request-id'),
    retryAfter: response.headers.get('retry-after'),
    body: (text ? JSON.parse(text) : undefined) as { user: PublicUser } & ErrorBody,
  }
}

const bases = new WeakMap<TestClient, string>()
function baseOf(client: TestClient) {
  return bases.get(client) ?? running.url
}

async function fetchImage(client: TestClient, url: string) {
  const cookie = [...client.jar].map(([name, value]) => `${name}=${value}`).join('; ')
  const response = await fetch(`${baseOf(client)}${url}`, { headers: cookie ? { Cookie: cookie } : {} })
  return { status: response.status, headers: response.headers, bytes: new Uint8Array(await response.arrayBuffer()) }
}

const me = async (client: TestClient) => (await client.get<{ user: PublicUser }>('/api/auth/me')).body.user

describe('profile image upload, display, replacement and removal', () => {
  it('stores a processed avatar, shows it at a versioned same-origin URL, and keeps it across sessions', async () => {
    const client = await signUp()
    const response = await upload(client, 'avatar', await image(900, 700, 'png'), 'image/png')
    expect(response.status).toBe(200)
    expect(response.body.user.avatarUrl).toMatch(/^\/api\/users\/me\/images\/avatar\?v=[0-9a-f]{24}$/)
    expect(response.body.user.coverUrl).toBeNull()

    const shown = await fetchImage(client, response.body.user.avatarUrl!)
    expect(shown.status).toBe(200)
    expect(shown.headers.get('content-type')).toBe('image/webp')
    expect(shown.headers.get('cache-control')).toBe('private, max-age=31536000, immutable')
    expect(shown.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await sharp(shown.bytes).metadata()).toMatchObject({ format: 'webp', width: 512, height: 512 })

    const user = await UserModel.findOne({ email: 'alex@example.com' }).lean()
    expect([...memory.objects.keys()]).toEqual([user!.avatar!.key])
    expect(user!.avatar!.key).toMatch(new RegExp(`^users/${user!._id.toString()}/avatar-[0-9a-f]{24}\\.webp$`))
    // No image bytes in the database.
    expect(JSON.stringify(user)).not.toMatch(/base64|data:image/)

    // Refresh and a new login on another device.
    expect((await me(client)).avatarUrl).toBe(response.body.user.avatarUrl)
    const other = createClient(running.url)
    await other.post('/api/auth/login', { email: 'alex@example.com', password: 'correct horse battery staple' })
    expect((await me(other)).avatarUrl).toBe(response.body.user.avatarUrl)
    expect((await fetchImage(other, response.body.user.avatarUrl!)).status).toBe(200)
  })

  it('replaces an image: new URL, old URL gone, old file deleted', async () => {
    const client = await signUp()
    const first = (await upload(client, 'avatar', await image(600, 600))).body.user.avatarUrl!
    const second = (await upload(client, 'avatar', await image(800, 800, 'webp'), 'image/webp')).body.user.avatarUrl!
    expect(second).not.toBe(first)
    expect((await fetchImage(client, first)).status).toBe(404)
    expect((await fetchImage(client, second)).status).toBe(200)
    expect(memory.objects.size).toBe(1)
  })

  it('keeps the avatar and the cover independent', async () => {
    const client = await signUp()
    const avatar = (await upload(client, 'avatar', await image(600, 600))).body.user.avatarUrl
    const cover = await upload(client, 'cover', await image(2000, 900), 'image/jpeg', '?x=0&y=0.1&w=1&h=0.6')
    expect(cover.status).toBe(200)
    expect(cover.body.user.avatarUrl).toBe(avatar)
    expect(cover.body.user.coverUrl).toMatch(/^\/api\/users\/me\/images\/cover\?v=[0-9a-f]{24}$/)
    expect(await sharp((await fetchImage(client, cover.body.user.coverUrl!)).bytes).metadata()).toMatchObject({ width: 1800, height: 600 })

    const removed = await client.delete<{ user: PublicUser }>('/api/users/me/images/cover')
    expect(removed.body.user).toMatchObject({ avatarUrl: avatar, coverUrl: null })
    expect(memory.objects.size).toBe(1)
  })

  it('removes an image (default restored, file deleted) and removing again succeeds', async () => {
    const client = await signUp()
    const url = (await upload(client, 'avatar', await image(600, 600))).body.user.avatarUrl!
    const removed = await client.delete<{ user: PublicUser }>('/api/users/me/images/avatar')
    expect(removed.status).toBe(200)
    expect(removed.body.user.avatarUrl).toBeNull()
    expect(memory.objects.size).toBe(0)
    expect((await fetchImage(client, url)).status).toBe(404)
    expect((await me(client)).avatarUrl).toBeNull()
    expect((await UserModel.findOne({ email: 'alex@example.com' }).lean())!.avatar).toBeUndefined()
    expect((await client.delete<{ user: PublicUser }>('/api/users/me/images/avatar')).status).toBe(200)
  })
})

describe('upload validation', () => {
  it('refuses other types with a field message, before reading the body', async () => {
    const client = await signUp()
    const gif = await upload(client, 'avatar', new Uint8Array(Buffer.from('GIF89a')), 'image/gif')
    expect(gif.status).toBe(415)
    expect(gif.body.error.fields).toEqual({ image: MESSAGES.type })
    const json = await upload(client, 'avatar', new Uint8Array(Buffer.from('{}')), 'application/json')
    expect(json.status).toBe(415)
  })

  it('refuses a file that only claims to be an image', async () => {
    const client = await signUp()
    const fake = await upload(client, 'avatar', new Uint8Array(Buffer.from('<html><script>alert(1)</script></html>')), 'image/png')
    expect(fake.status).toBe(400)
    expect(fake.body.error).toMatchObject({ code: 'INVALID_IMAGE', fields: { image: MESSAGES.type } })
    expect(memory.objects.size).toBe(0)
  })

  it('refuses files over 10 MB, declared or not', async () => {
    const client = await signUp()
    const big = new Uint8Array(IMAGE_MAX_BYTES + 1)
    big.set([0xff, 0xd8, 0xff])
    const declared = await upload(client, 'avatar', big)
    expect(declared.status).toBe(413)
    expect(declared.body.error.fields).toEqual({ image: MESSAGES.size })
    // Chunked (no Content-Length): the limit applies while reading.
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(big)
        controller.close()
      },
    })
    const cookie = [...client.jar].map(([name, value]) => `${name}=${value}`).join('; ')
    const chunked = await fetch(`${running.url}/api/users/me/images/avatar`, {
      method: 'PUT',
      headers: { Origin: APP_ORIGIN, 'Content-Type': 'image/jpeg', Cookie: cookie },
      body: stream,
      duplex: 'half',
    } as RequestInit)
    expect(chunked.status).toBe(413)
    expect(((await chunked.json()) as ErrorBody).error.fields).toEqual({ image: MESSAGES.size })
    expect(memory.objects.size).toBe(0)
    expect((await me(client)).avatarUrl).toBeNull()
  })

  it('refuses an empty body, an invalid crop and an unknown image kind', async () => {
    const client = await signUp()
    expect((await upload(client, 'avatar', new Uint8Array())).status).toBe(400)
    const crop = await upload(client, 'avatar', await image(600, 600), 'image/jpeg', '?x=0.8&y=0&w=0.5&h=0.5')
    expect(crop.status).toBe(400)
    expect(crop.body.error.fields).toEqual({ image: MESSAGES.crop })
    expect((await upload(client, 'banner', await image(600, 600))).status).toBe(404)
    expect((await client.delete('/api/users/me/images/banner')).status).toBe(404)
  })
})

describe('storage failures', () => {
  it('reports an unavailable store and changes nothing', async () => {
    const client = await signUp()
    memory.failNext('put')
    const failed = await upload(client, 'avatar', await image(600, 600))
    expect(failed.status).toBe(503)
    expect(failed.body.error.code).toBe('IMAGE_STORAGE_UNAVAILABLE')
    expect((await me(client)).avatarUrl).toBeNull()

    const url = (await upload(client, 'avatar', await image(600, 600))).body.user.avatarUrl!
    memory.failNext('get')
    expect((await fetchImage(client, url)).status).toBe(503)
  })

  it('still succeeds when the replaced file can’t be deleted, and logs the leftover key', async () => {
    const client = await signUp()
    await upload(client, 'avatar', await image(600, 600))
    memory.failNext('delete')
    const replaced = await upload(client, 'avatar', await image(700, 700))
    expect(replaced.status).toBe(200)
    expect(memory.objects.size).toBe(2)
    expect(logLines.join('\n')).toMatch(/Could not delete a replaced profile image/)
  })

  it('logs why an upload failed (request id, operation, status, category, duration) but tells the client only the generic message', async () => {
    const client = await signUp()
    memory.failNext('put', { category: 'credentials', httpStatus: 401, providerCode: 'invalid_signature', providerMessage: 'Invalid Signature [hex]', durationMs: 42 })
    const failed = await upload(client, 'avatar', await image(600, 600))
    expect(failed.status).toBe(503)
    expect(failed.retryAfter).toBe('30')
    expect(failed.body).toEqual({
      error: { code: 'IMAGE_STORAGE_UNAVAILABLE', message: 'Photos can’t be saved or loaded right now. Please try again in a moment.', requestId: failed.requestId },
    })

    const entries = logLines.map((line) => JSON.parse(line) as { message: string; fields?: Record<string, unknown> })
    expect(entries).toEqual([
      {
        message: 'Image storage request failed',
        fields: {
          requestId: failed.requestId,
          kind: 'avatar',
          operation: 'upload',
          category: 'credentials',
          httpStatus: 401,
          providerCode: 'invalid_signature',
          providerMessage: 'Invalid Signature [hex]',
          durationMs: 42,
        },
      },
    ])
    expect(failed.requestId).toMatch(/^[\w-]{8,}$/)
  })

  it('logs read failures and failed clean-ups the same way', async () => {
    const client = await signUp()
    const url = (await upload(client, 'avatar', await image(600, 600))).body.user.avatarUrl!
    memory.failNext('get', { category: 'timeout', durationMs: 15000 })
    expect((await fetchImage(client, url)).status).toBe(503)
    memory.failNext('delete', { category: 'server_error', httpStatus: 500, durationMs: 7 })
    expect((await client.delete('/api/users/me/images/avatar')).status).toBe(200)
    const entries = logLines.map((line) => JSON.parse(line) as { message: string; fields: Record<string, unknown> })
    expect(entries[0]).toMatchObject({ message: 'Image storage request failed', fields: { kind: 'avatar', operation: 'read', category: 'timeout', durationMs: 15000 } })
    expect(entries[1]).toMatchObject({
      message: 'Could not delete a replaced profile image; it is orphaned in storage',
      fields: { operation: 'delete', category: 'server_error', httpStatus: 500, key: expect.stringMatching(/^users\/[0-9a-f]{24}\/avatar-/) },
    })
    expect(entries[0]!.fields.requestId).toEqual(expect.any(String))
  })

  it('answers 503 when storage isn’t configured (development without Cloudinary)', async () => {
    const client = await signUp(unconfigured)
    bases.set(client, unconfigured.url)
    const response = await upload(client, 'avatar', await image(600, 600))
    expect(response.status).toBe(503)
  })
})

describe('authorization and request forgery', () => {
  it('requires a session for every image route', async () => {
    const anonymous = createClient(running.url)
    expect((await upload(anonymous, 'avatar', await image(600, 600))).status).toBe(401)
    expect((await anonymous.get('/api/users/me/images/avatar?v=abc')).status).toBe(401)
    expect((await anonymous.delete('/api/users/me/images/avatar')).status).toBe(401)
    expect(memory.objects.size).toBe(0)
  })

  it('never shows or changes another user’s images', async () => {
    const alex = await signUp(running, 'alex@example.com')
    const sam = await signUp(running, 'sam@example.com')
    const alexUrl = (await upload(alex, 'avatar', await image(600, 600))).body.user.avatarUrl!
    // Sam asking for Alex's URL gets Sam's own (missing) image, not Alex's.
    expect((await fetchImage(sam, alexUrl)).status).toBe(404)
    await sam.delete('/api/users/me/images/avatar')
    await upload(sam, 'avatar', await image(600, 600))
    expect((await fetchImage(alex, alexUrl)).status).toBe(200)
    expect((await me(alex)).avatarUrl).toBe(alexUrl)
    expect(memory.objects.size).toBe(2)
  })

  it('blocks uploads from other origins', async () => {
    const client = await signUp()
    const forged = await upload(client, 'avatar', await image(600, 600), 'image/jpeg', '', { Origin: 'https://evil.example' })
    expect(forged.status).toBe(403)
    expect(memory.objects.size).toBe(0)
  })

  it('limits uploads per user', async () => {
    const client = await signUp(limited)
    bases.set(client, limited.url)
    expect((await upload(client, 'avatar', await image(600, 600))).status).toBe(200)
    expect((await upload(client, 'avatar', await image(600, 600))).status).toBe(200)
    expect((await upload(client, 'avatar', await image(600, 600))).status).toBe(429)
  })
})
