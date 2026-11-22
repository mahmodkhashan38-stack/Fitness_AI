import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCloudinaryImageStore, ImageStorageError, signDeliveryPath, signUploadParams } from '../src/images/storage.js'

const CONFIG = {
  cloudName: 'fitness-ai',
  apiKey: '123456789012345',
  apiSecret: 'test-api-secret-value',
  apiOrigin: 'https://api.cloudinary.com',
  deliveryOrigin: 'https://res.cloudinary.com',
}
const KEY = 'users/64b7f0c2a1b2c3d4e5f60718/avatar-0123456789abcdef01234567.webp'
const PUBLIC_ID = 'users/64b7f0c2a1b2c3d4e5f60718/avatar-0123456789abcdef01234567'

function fakeFetch(respond: (request: Request) => Response | Promise<Response>) {
  const requests: Request[] = []
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    requests.push(request.clone())
    return respond(request)
  }) as typeof fetch
  return { impl, requests }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-22T12:00:00Z'))
})
afterEach(() => {
  vi.useRealTimers()
})

describe('Cloudinary signatures (documented examples)', () => {
  it('signs Upload API parameters: sorted name=value pairs, secret appended, SHA-1 hex', () => {
    expect(signUploadParams({ timestamp: '1315060510' }, 'abcd')).toBe('a21ad0f63beb4de2e5575204b79ab90bffb02c10')
    expect(
      signUploadParams({ timestamp: '1315060510', public_id: 'sample_image', eager: 'w_400,h_300,c_pad|w_260,h_200,c_crop' }, 'abcd'),
    ).toBe('bfd09f95f331f558cbd1320e67aa8d488770583e')
  })

  it('signs delivery paths: SHA-1, URL-safe base64, first 8 characters', () => {
    expect(signDeliveryPath('c_fill,w_300,h_250/e_grayscale/sample-authenticated.png', 'abcd')).toBe('s--iDy_JeBq--')
  })
})

describe('Cloudinary image store', () => {
  it('uploads as an authenticated asset with a signed request, never sending the secret', async () => {
    const { impl, requests } = fakeFetch(() => Response.json({ public_id: PUBLIC_ID, type: 'authenticated', format: 'webp' }))
    await createCloudinaryImageStore(CONFIG, impl).put(KEY, new Uint8Array([1, 2, 3]), 'image/webp')

    const request = requests[0]!
    expect(request.method).toBe('POST')
    expect(request.url).toBe('https://api.cloudinary.com/v1_1/fitness-ai/image/upload')
    const form = await request.formData()
    const timestamp = String(Math.floor(Date.parse('2026-11-22T12:00:00Z') / 1000))
    expect(Object.fromEntries([...form.entries()].filter(([name]) => name !== 'file'))).toEqual({
      public_id: PUBLIC_ID,
      type: 'authenticated',
      overwrite: 'false',
      timestamp,
      api_key: '123456789012345',
      signature: signUploadParams({ public_id: PUBLIC_ID, type: 'authenticated', overwrite: 'false', timestamp }, CONFIG.apiSecret),
    })
    const file = form.get('file') as File
    expect(file.type).toBe('image/webp')
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
    const wire = JSON.stringify([...request.headers]) + request.url + JSON.stringify([...form.entries()].filter(([name]) => name !== 'file'))
    expect(wire).not.toContain(CONFIG.apiSecret)
  })

  it('refuses an upload result that isn’t the private asset it asked for', async () => {
    const store = createCloudinaryImageStore(CONFIG, fakeFetch(() => Response.json({ public_id: PUBLIC_ID, type: 'upload' })).impl)
    await expect(store.put(KEY, new Uint8Array([1]), 'image/webp')).rejects.toBeInstanceOf(ImageStorageError)
  })

  it('reads through a signed authenticated delivery URL and reports missing images as null', async () => {
    const { impl, requests } = fakeFetch((request) =>
      request.url.includes('missing') ? new Response('', { status: 404 }) : new Response(new Uint8Array([9, 8]), { headers: { 'Content-Type': 'image/webp' } }),
    )
    const store = createCloudinaryImageStore(CONFIG, impl)
    expect(await store.get(KEY)).toEqual({ body: new Uint8Array([9, 8]), contentType: 'image/webp' })
    const signature = signDeliveryPath(`${PUBLIC_ID}.webp`, CONFIG.apiSecret)
    expect(requests[0]!.url).toBe(`https://res.cloudinary.com/fitness-ai/image/authenticated/${signature}/${PUBLIC_ID}.webp`)
    expect(await store.get('users/64b7f0c2a1b2c3d4e5f60718/avatar-missing.webp')).toBeNull()
  })

  it('deletes with a signed destroy call (invalidating cached copies); "not found" counts as done', async () => {
    const { impl, requests } = fakeFetch((request) => Response.json({ result: request.url ? 'not found' : 'ok' }))
    await createCloudinaryImageStore(CONFIG, impl).delete(KEY)
    const request = requests[0]!
    expect(request.url).toBe('https://api.cloudinary.com/v1_1/fitness-ai/image/destroy')
    const params = Object.fromEntries(new URLSearchParams(await request.text()))
    const { api_key: apiKey, signature, ...signedParams } = params
    expect(signedParams).toMatchObject({ public_id: PUBLIC_ID, type: 'authenticated', invalidate: 'true' })
    expect(apiKey).toBe(CONFIG.apiKey)
    expect(signature).toBe(signUploadParams(signedParams, CONFIG.apiSecret))
  })

  it('deletes everything under a prefix with the Admin API, following partial results', async () => {
    const pages = [
      { deleted: { [`${PUBLIC_ID}`]: 'deleted', 'users/64b7f0c2a1b2c3d4e5f60718/cover-1': 'deleted' }, partial: true, next_cursor: 'c&2' },
      { deleted: { 'users/64b7f0c2a1b2c3d4e5f60718/cover-2': 'deleted', 'users/64b7f0c2a1b2c3d4e5f60718/x': 'not_found' }, partial: false },
    ]
    const { impl, requests } = fakeFetch((request) => Response.json(new URL(request.url).searchParams.get('next_cursor') === 'c&2' ? pages[1] : pages[0]))
    expect(await createCloudinaryImageStore(CONFIG, impl).deletePrefix('users/64b7f0c2a1b2c3d4e5f60718/')).toBe(3)
    const first = new URL(requests[0]!.url)
    expect(requests[0]!.method).toBe('DELETE')
    expect(`${first.origin}${first.pathname}`).toBe('https://api.cloudinary.com/v1_1/fitness-ai/resources/image/authenticated')
    expect(first.searchParams.get('prefix')).toBe('users/64b7f0c2a1b2c3d4e5f60718/')
    expect(requests[0]!.headers.get('authorization')).toBe(`Basic ${Buffer.from(`${CONFIG.apiKey}:${CONFIG.apiSecret}`).toString('base64')}`)
    expect(requests).toHaveLength(2)
  })

  it('turns failures and unreachable storage into ImageStorageError (no details for clients)', async () => {
    const failing = createCloudinaryImageStore(CONFIG, fakeFetch(() => Response.json({ error: { message: 'Invalid Signature' } }, { status: 401 })).impl)
    await expect(failing.put(KEY, new Uint8Array([1]), 'image/webp')).rejects.toBeInstanceOf(ImageStorageError)
    await expect(failing.get(KEY)).rejects.toBeInstanceOf(ImageStorageError)
    await expect(failing.delete(KEY)).rejects.toBeInstanceOf(ImageStorageError)
    await expect(failing.deletePrefix('users/abc/')).rejects.toBeInstanceOf(ImageStorageError)
    const offline = createCloudinaryImageStore(CONFIG, fakeFetch(() => Promise.reject(new TypeError('fetch failed'))).impl)
    await expect(offline.get(KEY)).rejects.toBeInstanceOf(ImageStorageError)
    const odd = createCloudinaryImageStore(CONFIG, fakeFetch(() => Response.json({ result: 'error' })).impl)
    await expect(odd.delete(KEY)).rejects.toBeInstanceOf(ImageStorageError)
  })

  it('refuses keys and prefixes it didn’t generate', async () => {
    const store = createCloudinaryImageStore(CONFIG, fakeFetch(() => new Response(null)).impl)
    await expect(store.get('../other/secret.webp')).rejects.toThrow()
    await expect(store.get('users/ABC/x.webp')).rejects.toThrow()
    await expect(store.get('users/abc/x.png')).rejects.toThrow()
    await expect(store.deletePrefix('')).rejects.toThrow()
    await expect(store.deletePrefix('users/abc')).rejects.toThrow()
  })
})
