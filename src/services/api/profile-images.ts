import { AUTH_REQUEST_TIMEOUT_MS, apiErrorCode, parseUserResponse, toAuthFormError } from '@/services/api/auth'
import { apiClient } from '@/services/api/client'
import { getApiBaseUrl } from '@/services/api/config'
import { ApiError, isApiError } from '@/services/api/errors'
import type { ApiClient } from '@/services/api/types'
import type { AuthUser } from '@/types/auth'
import type { CropArea, ProfileImageKind } from '@/types/profile-images'

/**
 * Profile photo and cover. Uploads use XMLHttpRequest because fetch can't report upload
 * progress; errors are the same ApiError the rest of the API layer throws.
 */

/** Long enough for a slow mobile upload of a 10 MB photo plus a Render cold start. */
export const IMAGE_UPLOAD_TIMEOUT_MS = 180_000

export interface UploadOptions {
  /** 0–1 while the file is being sent; the server then processes it (no further progress). */
  onProgress?: (fraction: number) => void
  signal?: AbortSignal
  /** For tests. */
  createRequest?: () => XMLHttpRequest
  baseUrl?: string
}

const round = (value: number) => String(Math.round(value * 1_000_000) / 1_000_000)

export function uploadProfileImage(kind: ProfileImageKind, file: Blob, crop: CropArea, options: UploadOptions = {}): Promise<AuthUser> {
  const method = 'PUT'
  const path = `/users/me/images/${kind}`
  const query = new URLSearchParams({ x: round(crop.x), y: round(crop.y), w: round(crop.width), h: round(crop.height) })
  const url = `${(options.baseUrl ?? getApiBaseUrl()).replace(/\/+$/, '')}${path}?${query.toString()}`

  return new Promise<AuthUser>((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new ApiError({ kind: 'aborted', method, path, message: `${method} ${path} was cancelled.` }))
      return
    }
    const xhr = options.createRequest?.() ?? new XMLHttpRequest()
    const onAbort = () => xhr.abort()
    const done = () => options.signal?.removeEventListener('abort', onAbort)

    xhr.open(method, url)
    xhr.timeout = IMAGE_UPLOAD_TIMEOUT_MS
    xhr.setRequestHeader('Content-Type', file.type)
    xhr.setRequestHeader('Accept', 'application/json')
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) options.onProgress?.(Math.min(1, event.loaded / event.total))
    }
    xhr.onload = () => {
      done()
      let body: unknown
      try {
        body = xhr.responseText ? (JSON.parse(xhr.responseText) as unknown) : undefined
      } catch {
        body = xhr.responseText
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        const retryAfter = Number(xhr.getResponseHeader('Retry-After'))
        reject(
          new ApiError({
            kind: 'http',
            method,
            path,
            status: xhr.status,
            body,
            retryAfterSeconds: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined,
            message: `${method} ${path} failed with HTTP ${xhr.status}.`,
          }),
        )
        return
      }
      try {
        resolve(parseUserResponse(body))
      } catch (error) {
        reject(new ApiError({ kind: 'parse', method, path, status: xhr.status, message: `${method} ${path} returned data in an unexpected shape.`, cause: error }))
      }
    }
    xhr.onerror = () => {
      done()
      reject(new ApiError({ kind: 'network', method, path, message: `${method} ${path} failed: the server could not be reached.` }))
    }
    xhr.ontimeout = () => {
      done()
      reject(new ApiError({ kind: 'timeout', method, path, message: `${method} ${path} timed out after ${IMAGE_UPLOAD_TIMEOUT_MS} ms.` }))
    }
    xhr.onabort = () => {
      done()
      reject(new ApiError({ kind: 'aborted', method, path, message: `${method} ${path} was cancelled.` }))
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    xhr.send(file)
  })
}

/** Removes the photo or cover; the default comes back. */
export function removeProfileImage(kind: ProfileImageKind, client: ApiClient = apiClient): Promise<AuthUser> {
  return client.delete(`/users/me/images/${kind}`, { parse: parseUserResponse, timeoutMs: AUTH_REQUEST_TIMEOUT_MS })
}

/** Deletes the account and all its data. The password confirms it. */
export async function deleteAccount(password: string, client: ApiClient = apiClient): Promise<void> {
  await client.delete('/users/me', { body: { password }, timeoutMs: AUTH_REQUEST_TIMEOUT_MS })
}

/** One message for an upload or removal failure, or null when it was cancelled. */
export function toProfileImageError(error: unknown): string | null {
  if (isApiError(error) && error.kind === 'http') {
    // The API explains what is wrong with the file (type, size, pixels, crop) in fields.image.
    const body = error.body as { error?: { fields?: { image?: unknown } } } | undefined
    if (typeof body?.error?.fields?.image === 'string') return body.error.fields.image
    const code = apiErrorCode(error)
    if (code === 'IMAGE_STORAGE_UNAVAILABLE') return 'Photos can’t be saved right now. Please try again in a moment.'
    if (code === 'IMAGE_UPLOADS_BUSY') return 'Many photos are being uploaded right now. Please try again in a moment.'
    if (code === 'RATE_LIMITED') return 'You’ve changed your photos many times in a short while. Please wait a few minutes and try again.'
  }
  const formError = toAuthFormError<'image'>(error, ['image'])
  if (!formError) return null
  return formError.fields.image ?? formError.message ?? 'Something went wrong. Please try again.'
}
