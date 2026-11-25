import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/services/api/errors'
import { deleteAccount, removeProfileImage, toProfileImageError, uploadProfileImage } from '@/services/api/profile-images'

const USER = {
  id: 'u1',
  email: 'alex@example.com',
  name: 'Alex',
  createdAt: '2026-11-20T10:00:00.000Z',
  onboardingCompleted: true,
  avatarUrl: '/api/users/me/images/avatar?v=0123456789abcdef01234567',
  coverUrl: null,
}

/** A scriptable XMLHttpRequest: the test decides when and how it finishes. */
class FakeXhr {
  static last: FakeXhr
  method = ''
  url = ''
  headers: Record<string, string> = {}
  body: unknown
  timeout = 0
  status = 0
  responseText = ''
  responseHeaders: Record<string, string> = {}
  upload: { onprogress: ((event: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null }
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  ontimeout: (() => void) | null = null
  onabort: (() => void) | null = null
  aborted = false
  constructor() {
    FakeXhr.last = this
  }
  open(method: string, url: string) {
    this.method = method
    this.url = url
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value
  }
  getResponseHeader(name: string) {
    return this.responseHeaders[name] ?? null
  }
  send(body: unknown) {
    this.body = body
  }
  abort() {
    this.aborted = true
    this.onabort?.()
  }
  respond(status: number, body: unknown, headers: Record<string, string> = {}) {
    this.status = status
    this.responseText = body === undefined ? '' : JSON.stringify(body)
    this.responseHeaders = headers
    this.onload?.()
  }
}

const createRequest = () => new FakeXhr() as unknown as XMLHttpRequest
const file = new File([new Uint8Array([0xff, 0xd8, 0xff, 1, 2])], 'me.jpg', { type: 'image/jpeg' })
const crop = { x: 0.1234567891, y: 0, width: 0.5, height: 1 }

describe('uploadProfileImage', () => {
  it('PUTs the file itself with its type and the crop, reporting progress', async () => {
    const progress: number[] = []
    const result = uploadProfileImage('avatar', file, crop, { createRequest, baseUrl: '/api', onProgress: (value) => progress.push(value) })
    const xhr = FakeXhr.last
    expect(xhr.method).toBe('PUT')
    expect(xhr.url).toBe('/api/users/me/images/avatar?x=0.123457&y=0&w=0.5&h=1')
    expect(xhr.headers['Content-Type']).toBe('image/jpeg')
    expect(xhr.body).toBe(file)
    expect(xhr.timeout).toBeGreaterThanOrEqual(120_000)
    xhr.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 4 })
    xhr.upload.onprogress?.({ lengthComputable: false, loaded: 2, total: 0 })
    xhr.upload.onprogress?.({ lengthComputable: true, loaded: 4, total: 4 })
    xhr.respond(200, { user: USER })
    expect(await result).toEqual(USER)
    expect(progress).toEqual([0.25, 1])
  })

  it('turns API errors into ApiError with the server’s message for the form', async () => {
    const result = uploadProfileImage('cover', file, crop, { createRequest, baseUrl: '/api' })
    FakeXhr.last.respond(400, { error: { code: 'INVALID_IMAGE', message: 'x', fields: { image: 'Choose a JPG, PNG or WebP image.' } } })
    const error = await result.catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ kind: 'http', status: 400, path: '/users/me/images/cover' })
    expect(toProfileImageError(error)).toBe('Choose a JPG, PNG or WebP image.')
  })

  it('reports rate limiting, storage outages, network errors and timeouts in plain words', async () => {
    let result = uploadProfileImage('avatar', file, crop, { createRequest, baseUrl: '/api' })
    FakeXhr.last.respond(429, { error: { code: 'RATE_LIMITED', message: 'x' } }, { 'Retry-After': '120' })
    let error = await result.catch((caught: unknown) => caught)
    expect(error).toMatchObject({ retryAfterSeconds: 120 })
    expect(toProfileImageError(error)).toMatch(/many times in a short while/)

    result = uploadProfileImage('avatar', file, crop, { createRequest, baseUrl: '/api' })
    FakeXhr.last.respond(503, { error: { code: 'IMAGE_STORAGE_UNAVAILABLE', message: 'x' } })
    expect(toProfileImageError(await result.catch((caught: unknown) => caught))).toBe('Photos can’t be saved right now. Please try again in a moment.')

    result = uploadProfileImage('avatar', file, crop, { createRequest, baseUrl: '/api' })
    FakeXhr.last.respond(503, { error: { code: 'IMAGE_UPLOADS_BUSY', message: 'x' } }, { 'Retry-After': '10' })
    error = await result.catch((caught: unknown) => caught)
    expect(error).toMatchObject({ status: 503, retryAfterSeconds: 10 })
    expect(toProfileImageError(error)).toBe('Many photos are being uploaded right now. Please try again in a moment.')

    result = uploadProfileImage('avatar', file, crop, { createRequest, baseUrl: '/api' })
    FakeXhr.last.onerror?.()
    error = await result.catch((caught: unknown) => caught)
    expect(error).toMatchObject({ kind: 'network' })
    expect(toProfileImageError(error)).toMatch(/Can’t reach Fitness AI/)

    result = uploadProfileImage('avatar', file, crop, { createRequest, baseUrl: '/api' })
    FakeXhr.last.ontimeout?.()
    expect(await result.catch((caught: unknown) => caught)).toMatchObject({ kind: 'timeout' })
  })

  it('can be cancelled (no message to show)', async () => {
    const controller = new AbortController()
    const result = uploadProfileImage('avatar', file, crop, { createRequest, baseUrl: '/api', signal: controller.signal })
    controller.abort()
    const error = await result.catch((caught: unknown) => caught)
    expect(FakeXhr.last.aborted).toBe(true)
    expect(error).toMatchObject({ kind: 'aborted' })
    expect(toProfileImageError(error)).toBeNull()
  })

  it('rejects an unexpected success payload', async () => {
    const result = uploadProfileImage('avatar', file, crop, { createRequest, baseUrl: '/api' })
    FakeXhr.last.respond(200, { user: { ...USER, avatarUrl: 'https://evil.example/x.png' } })
    expect(await result.catch((caught: unknown) => caught)).toMatchObject({ kind: 'parse' })
  })
})

describe('removeProfileImage and deleteAccount', () => {
  const fetchMock = vi.fn<typeof fetch>()
  beforeEach(() => {
    vi.stubEnv('VITE_API_BASE_URL', '/api')
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockReset()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('removes an image and returns the updated user', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ user: { ...USER, avatarUrl: null } }))
    expect(await removeProfileImage('avatar')).toMatchObject({ avatarUrl: null })
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('/api/users/me/images/avatar')
    expect(init?.method).toBe('DELETE')
  })

  it('deletes the account with the password in the body', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await deleteAccount('my password')
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('/api/users/me')
    expect(init?.method).toBe('DELETE')
    expect(JSON.parse(init?.body as string)).toEqual({ password: 'my password' })
  })
})
