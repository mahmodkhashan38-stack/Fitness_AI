import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCloudinaryImageStore, ImageStorageError, sanitizeProviderMessage, signDeliveryPath, signUploadParams, type StorageFailure } from '../src/images/storage.js'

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

/** The failure an operation threw (fails the test if it didn't throw an ImageStorageError). */
async function failureOf(promise: Promise<unknown>): Promise<StorageFailure> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  )
  expect(error).toBeInstanceOf(ImageStorageError)
  return (error as ImageStorageError).failure
}

/** Everything about a failure that could be logged, as one string. */
const loggable = (failure: StorageFailure) => JSON.stringify(failure)

describe('storage failures keep a safe description of what went wrong', () => {
  const uploadWith = (respond: (request: Request) => Response | Promise<Response>) =>
    failureOf(createCloudinaryImageStore(CONFIG, fakeFetch(respond).impl).put(KEY, new Uint8Array([1, 2, 3]), 'image/webp'))

  it('invalid credentials: 401 with Cloudinary’s reason, without the string to sign or the signature', async () => {
    const signature = 'a'.repeat(40)
    const failure = await uploadWith(() =>
      Response.json(
        { error: { message: `Invalid Signature ${signature}. String to sign - 'overwrite=false&public_id=${PUBLIC_ID}&timestamp=1795000000&type=authenticated'.` } },
        { status: 401 },
      ),
    )
    expect(failure).toEqual({
      operation: 'upload',
      category: 'credentials',
      httpStatus: 401,
      providerCode: 'invalid_signature',
      providerMessage: 'Invalid Signature [hex]',
      durationMs: expect.any(Number),
      // Cloudinary refused the upload, so it created nothing to clean up.
      cleanup: 'skipped',
    })
    expect(loggable(failure)).not.toMatch(new RegExp(`${signature}|String to sign|${PUBLIC_ID}|1795000000|${CONFIG.apiSecret}`))
  })

  it('unknown API key and unknown cloud name get their own codes, without the key itself', async () => {
    const key = await uploadWith(() => Response.json({ error: { message: `Unknown API key ${CONFIG.apiKey}` } }, { status: 401 }))
    expect(key).toMatchObject({ category: 'credentials', providerCode: 'unknown_api_key', providerMessage: 'Unknown API key [number]' })
    expect(loggable(key)).not.toContain(CONFIG.apiKey)
    const cloud = await uploadWith(() => Response.json({ error: { message: 'Invalid cloud_name fitness-ai' } }, { status: 404 }))
    expect(cloud).toMatchObject({ category: 'not_found', httpStatus: 404, providerCode: 'invalid_cloud_name' })
  })

  it.each([
    [400, { error: { message: 'Missing required parameter - file' } }, 'bad_request', 'missing_parameter'],
    [403, { error: { message: 'Product environment is disabled' } }, 'forbidden', 'account_disabled'],
    [420, { error: { message: 'Rate Limit Exceeded' } }, 'rate_limited', 'rate_limited'],
    [429, { error: { message: 'Too many requests' } }, 'rate_limited', 'other'],
    [400, { error: { message: 'Monthly usage limit exceeded' } }, 'bad_request', 'over_quota'],
    [409, { error: { message: 'Something new' } }, 'http_error', 'other'],
  ] as const)('Cloudinary API error %i', async (status, body, category, providerCode) => {
    expect(await uploadWith(() => Response.json(body, { status }))).toMatchObject({ operation: 'upload', category, httpStatus: status, providerCode })
  })

  it('a server error page without JSON keeps the status only', async () => {
    const failure = await uploadWith(() => new Response('<html>Bad gateway</html>', { status: 502, headers: { 'Content-Type': 'text/html' } }))
    // The clean-up attempt meets the same 502 and is reported as failed.
    expect(failure).toEqual({
      operation: 'upload',
      category: 'server_error',
      httpStatus: 502,
      durationMs: expect.any(Number),
      cleanup: 'failed',
      cleanupCategory: 'server_error',
    })
  })

  it('delivery errors use the x-cld-error header', async () => {
    const failure = await failureOf(
      createCloudinaryImageStore(CONFIG, fakeFetch(() => new Response(null, { status: 401, headers: { 'x-cld-error': 'Unauthenticated access' } })).impl).get(KEY),
    )
    expect(failure).toMatchObject({ operation: 'read', category: 'credentials', httpStatus: 401, providerCode: 'access_denied', providerMessage: 'Unauthenticated access' })
  })

  it('timeouts and network errors: no status, the system code when there is one', async () => {
    const timeout = await uploadWith(() => Promise.reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError')))
    // The scripted network failure also hits the clean-up attempt.
    expect(timeout).toEqual({ operation: 'upload', category: 'timeout', durationMs: expect.any(Number), cleanup: 'failed', cleanupCategory: 'timeout' })
    const refused = await uploadWith(() => Promise.reject(new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } })))
    expect(refused).toEqual({
      operation: 'upload',
      category: 'network',
      networkCode: 'ECONNREFUSED',
      durationMs: expect.any(Number),
      cleanup: 'failed',
      cleanupCategory: 'network',
    })
    const odd = await uploadWith(() => Promise.reject(new TypeError('fetch failed', { cause: { code: 'see https://api.cloudinary.com/x?signature=abc' } })))
    expect(odd).toEqual({ operation: 'upload', category: 'network', durationMs: expect.any(Number), cleanup: 'failed', cleanupCategory: 'network' })
  })

  it('unexpected responses: not JSON, or not the private asset that was asked for (returned values not kept)', async () => {
    expect(await uploadWith(() => new Response('ok', { status: 200 }))).toMatchObject({ category: 'invalid_response', httpStatus: 200 })
    const publicType = await uploadWith(() => Response.json({ public_id: PUBLIC_ID, type: 'upload' }))
    expect(publicType).toMatchObject({ category: 'unexpected_result', providerMessage: 'type is upload, expected authenticated' })
    const otherId = await uploadWith(() => Response.json({ public_id: 'someone/else', type: 'authenticated' }))
    expect(otherId).toMatchObject({ category: 'unexpected_result', providerMessage: 'public_id differs from the one requested (string)' })
    expect(loggable(otherId)).not.toContain('someone/else')
    const destroy = await failureOf(createCloudinaryImageStore(CONFIG, fakeFetch(() => Response.json({ result: 'error' })).impl).delete(KEY))
    expect(destroy).toMatchObject({ operation: 'delete', category: 'unexpected_result', providerMessage: 'result is error' })
  })

  it('records how long the operation took until it failed', async () => {
    vi.useRealTimers()
    const failure = await uploadWith(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30))
      return Response.json({ error: { message: 'Server error' } }, { status: 500 })
    })
    expect(failure.durationMs).toBeGreaterThanOrEqual(25)
    expect(failure.durationMs).toBeLessThan(5000)
  })
})

describe('sanitizeProviderMessage', () => {
  it('removes URLs, signatures, long tokens, keys and control characters, and limits the length', () => {
    expect(sanitizeProviderMessage('Resource not found - https://res.cloudinary.com/fitness-ai/image/authenticated/s--AbCd_123--/users/x.webp')).toBe(
      'Resource not found - [url]',
    )
    expect(sanitizeProviderMessage('bad s--AbCd_123-- token')).toBe('bad [signature] token')
    expect(sanitizeProviderMessage('api_key=123456789012345 and secret QWERTYUIOPASDFGHJKLZXCVBNM123456789')).toBe('api_key=[redacted] and secret [redacted]')
    expect(sanitizeProviderMessage('line one\nline\u0007two')).toBe('line one line two')
    expect(sanitizeProviderMessage('x'.repeat(500))).toBe('[redacted]')
    expect(sanitizeProviderMessage('word '.repeat(100)).length).toBeLessThanOrEqual(200)
  })
})

describe('a failed upload cleans up only the asset it may have created', () => {
  /** Scripted Cloudinary: answers the upload with `upload`, each destroy with `destroy`; records destroys. */
  function scripted(upload: (request: Request) => Response | Promise<Response>, destroy: (params: Record<string, string>) => Response = () => Response.json({ result: 'ok' })) {
    const destroyed: Record<string, string>[] = []
    const { impl } = fakeFetch(async (request) => {
      if (request.url.endsWith('/image/destroy')) {
        const params = Object.fromEntries(new URLSearchParams(await request.text()))
        destroyed.push(params)
        return destroy(params)
      }
      return upload(request)
    })
    return { store: createCloudinaryImageStore(CONFIG, impl), destroyed }
  }
  const put = (store: ReturnType<typeof scripted>['store']) => failureOf(store.put(KEY, new Uint8Array([1, 2, 3]), 'image/webp'))
  const targets = (destroyed: Record<string, string>[]) => destroyed.map(({ public_id: publicId, type }) => `${type}:${publicId}`)

  it('accepted as a public asset: deletes it (under the type Cloudinary used) and reports it', async () => {
    const { store, destroyed } = scripted(
      () => Response.json({ public_id: PUBLIC_ID, type: 'upload' }),
      (params) => Response.json({ result: params.type === 'upload' ? 'ok' : 'not found' }),
    )
    expect(await put(store)).toMatchObject({ category: 'unexpected_result', cleanup: 'deleted' })
    expect(targets(destroyed)).toEqual([`authenticated:${PUBLIC_ID}`, `upload:${PUBLIC_ID}`])
    // Every destroy is signed like any other call.
    for (const params of destroyed) {
      const signedParams = Object.fromEntries(Object.entries(params).filter(([name]) => name !== 'api_key' && name !== 'signature'))
      expect(params.signature).toBe(signUploadParams(signedParams, CONFIG.apiSecret))
    }
  })

  it('a different public id in the answer: only the requested (new, random) id is deleted, never the returned one', async () => {
    const { store, destroyed } = scripted(() => Response.json({ public_id: 'users/64b7f0c2a1b2c3d4e5f60718/avatar-existing', type: 'authenticated' }), () => Response.json({ result: 'not found' }))
    expect(await put(store)).toMatchObject({ category: 'unexpected_result', cleanup: 'not_found' })
    expect(targets(destroyed)).toEqual([`authenticated:${PUBLIC_ID}`])
  })

  it('an unreadable 2xx answer or a timeout: the upload may have worked, so the new id is deleted', async () => {
    const garbled = scripted(() => new Response('<html>ok</html>', { status: 200 }))
    expect(await put(garbled.store)).toMatchObject({ category: 'invalid_response', cleanup: 'deleted' })
    expect(targets(garbled.destroyed)).toEqual([`authenticated:${PUBLIC_ID}`])
    const slow = scripted(() => Promise.reject(new DOMException('timeout', 'TimeoutError')))
    expect(await put(slow.store)).toMatchObject({ category: 'timeout', cleanup: 'deleted' })
  })

  it('a refused upload (4xx) created nothing: no delete is attempted', async () => {
    for (const status of [400, 401, 403, 404, 420]) {
      const { store, destroyed } = scripted(() => Response.json({ error: { message: 'No' } }, { status }))
      expect(await put(store)).toMatchObject({ httpStatus: status, cleanup: 'skipped' })
      expect(destroyed).toEqual([])
    }
  })

  it('a failed clean-up is reported, and the original failure is kept', async () => {
    const { store } = scripted(
      () => Response.json({ public_id: PUBLIC_ID, type: 'upload' }),
      () => Response.json({ error: { message: 'General error' } }, { status: 500 }),
    )
    expect(await put(store)).toMatchObject({
      operation: 'upload',
      category: 'unexpected_result',
      providerMessage: 'type is upload, expected authenticated',
      cleanup: 'failed',
      cleanupCategory: 'server_error',
    })
  })

  it('a successful upload deletes nothing', async () => {
    const { store, destroyed } = scripted(() => Response.json({ public_id: PUBLIC_ID, type: 'authenticated' }))
    await store.put(KEY, new Uint8Array([1]), 'image/webp')
    expect(destroyed).toEqual([])
  })
})
