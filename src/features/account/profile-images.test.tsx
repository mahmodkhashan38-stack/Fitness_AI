import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { useMemo, useState, type ReactNode } from 'react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProfileHeader } from '@/features/account/ProfileHeader'
import SecurityCard from '@/features/account/SecurityCard'
import { useAuth, type AuthContextValue } from '@/hooks/useAuth'
import { ApiError } from '@/services/api/errors'
import * as profileImagesApi from '@/services/api/profile-images'
import { createAuthValue, TEST_USER, TestAuthProvider } from '@/test/auth'
import { TEST_PROFILE } from '@/test/fitness-profile'
import type { AuthUser } from '@/types/auth'

vi.mock('@/services/api/profile-images', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api/profile-images')>()
  return { ...actual, uploadProfileImage: vi.fn(), removeProfileImage: vi.fn(), deleteAccount: vi.fn() }
})
const upload = vi.mocked(profileImagesApi.uploadProfileImage)
const remove = vi.mocked(profileImagesApi.removeProfileImage)

const AVATAR = '/api/users/me/images/avatar?v=aaaaaaaaaaaaaaaaaaaaaaaa'
const AVATAR_2 = '/api/users/me/images/avatar?v=bbbbbbbbbbbbbbbbbbbbbbbb'
const COVER = '/api/users/me/images/cover?v=cccccccccccccccccccccccc'

/** jsdom doesn't decode images: report the size registered for each object URL. */
const imageSizes = new Map<string, { width: number; height: number } | 'broken'>()
let nextSize: { width: number; height: number } | 'broken' = { width: 1600, height: 1200 }
class FakeImage {
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  naturalWidth = 0
  naturalHeight = 0
  set src(url: string) {
    const size = imageSizes.get(url)
    setTimeout(() => {
      if (!size || size === 'broken') this.onerror?.()
      else {
        this.naturalWidth = size.width
        this.naturalHeight = size.height
        this.onload?.()
      }
    })
  }
}

// jsdom has no <dialog>.showModal(); the native behaviour is covered by the Playwright tests.
const dialogProto = HTMLDialogElement.prototype as HTMLDialogElement & { showModal?: () => void; close?: () => void }
const originalDialog = { showModal: dialogProto.showModal, close: dialogProto.close }

let urlCount = 0
beforeEach(() => {
  dialogProto.showModal = function (this: HTMLDialogElement) {
    this.setAttribute('open', '')
  }
  dialogProto.close = function (this: HTMLDialogElement) {
    this.removeAttribute('open')
  }
  urlCount = 0
  nextSize = { width: 1600, height: 1200 }
  imageSizes.clear()
  vi.stubGlobal('Image', FakeImage)
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
    const url = `blob:test/${(urlCount += 1)}`
    imageSizes.set(url, nextSize)
    return url
  })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  upload.mockReset()
  remove.mockReset()
  vi.mocked(profileImagesApi.deleteAccount).mockReset()
})
afterEach(() => {
  dialogProto.showModal = originalDialog.showModal
  dialogProto.close = originalDialog.close
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

/** An auth context whose user really changes, so the header shows what the API returned. */
function StatefulAuth({ initial, children, spy }: { initial: AuthUser; children: ReactNode; spy: (user: AuthUser) => void }) {
  const [user, setUser] = useState(initial)
  const value = useMemo<AuthContextValue>(
    () =>
      createAuthValue({
        user,
        showUpdatedUser: (next) => {
          spy(next)
          setUser(next)
        },
      }),
    [user, spy],
  )
  return <TestAuthProvider value={value}>{children}</TestAuthProvider>
}

async function renderHeader(user: Partial<AuthUser> = {}) {
  const showUpdatedUser = vi.fn()
  render(
    <StatefulAuth initial={{ ...TEST_USER, ...user }} spy={showUpdatedUser}>
      <HeaderFromAuth />
    </StatefulAuth>,
  )
  await act(async () => {})
  return { showUpdatedUser }
}

/** The header with the signed-in user from useAuth(), as on the Profile page. */
function HeaderFromAuth() {
  const { user } = useAuth()
  return <ProfileHeader user={user!} profile={TEST_PROFILE} loading={false} />
}

const click = (element: HTMLElement) => act(async () => element.click())
const dialog = () => within(screen.getByRole('dialog'))
const pngFile = (name = 'me.png', bytes = 2048, type = 'image/png') => new File([new Uint8Array(bytes)], name, { type })

async function choose(kind: 'avatar' | 'cover', file: File) {
  const input = screen.getByTestId(`${kind}-file-input`)
  await act(async () => {
    fireEvent.change(input, { target: { files: [file] } })
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

describe('profile photo and cover in the header', () => {
  it('shows the defaults with labelled Add controls', async () => {
    await renderHeader()
    expect(screen.getByRole('img', { name: `Profile picture of ${TEST_USER.name}` })).toBeTruthy()
    expect(screen.getByTestId('profile-hero').querySelector('img')).toBeNull()
    expect(screen.getByRole('button', { name: 'Add profile photo' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add cover' })).toBeTruthy()
  })

  it('shows the uploaded images, each with a Change control', async () => {
    await renderHeader({ avatarUrl: AVATAR, coverUrl: COVER })
    expect(screen.getByRole('img', { name: `Profile photo of ${TEST_USER.name}` }).getAttribute('src')).toBe(AVATAR)
    expect(screen.getByTestId('profile-hero').querySelector('img')!.getAttribute('src')).toBe(COVER)
    expect(screen.getByRole('button', { name: 'Change profile photo' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Change cover' })).toBeTruthy()
  })

  it('falls back to the default cover when the image can’t load', async () => {
    await renderHeader({ coverUrl: COVER })
    fireEvent.error(screen.getByTestId('profile-hero').querySelector('img')!)
    expect(screen.getByTestId('profile-hero').querySelector('img')).toBeNull()
  })
})

describe('changing the profile photo', () => {
  it('crops, uploads with progress, then shows the new photo and a confirmation', async () => {
    const { showUpdatedUser } = await renderHeader()
    let report: ((fraction: number) => void) | undefined
    let finish: ((user: AuthUser) => void) | undefined
    upload.mockImplementation((_kind, _file, _crop, options) => {
      report = options?.onProgress
      return new Promise((resolve) => (finish = resolve))
    })

    await click(screen.getByRole('button', { name: 'Add profile photo' }))
    expect(dialog().getByRole('heading', { name: 'Profile photo' })).toBeTruthy()
    expect(dialog().queryByRole('button', { name: 'Remove photo' })).toBeNull()
    nextSize = { width: 2000, height: 1000 }
    await choose('avatar', pngFile())

    const frame = dialog().getByRole('group', { name: 'Position the profile photo' })
    const image = frame.querySelector('img')!
    // Landscape in a square frame, centred: the middle half of the width is visible.
    expect(image.style.left).toBe('-50%')
    fireEvent.keyDown(frame, { key: 'ArrowLeft' })
    expect(Number.parseFloat(image.style.left)).toBeGreaterThan(-50)
    fireEvent.change(dialog().getByRole('slider', { name: 'Zoom' }), { target: { value: '2' } })
    expect(image.style.width).toBe('400%')

    await click(dialog().getByRole('button', { name: 'Save photo' }))
    const [kind, file, crop] = upload.mock.calls[0]!
    expect(kind).toBe('avatar')
    expect((file as File).name).toBe('me.png')
    expect(crop.width).toBeCloseTo(0.25)
    expect(crop.height).toBeCloseTo(0.5)

    await act(async () => report?.(0.4))
    expect(dialog().getByRole('progressbar', { name: 'Uploading…' }).getAttribute('aria-valuetext')).toBe('40%')
    await act(async () => report?.(1))
    expect(dialog().getByRole('progressbar', { name: 'Processing…' })).toBeTruthy()

    await act(async () => finish?.({ ...TEST_USER, avatarUrl: AVATAR }))
    expect(showUpdatedUser).toHaveBeenCalledWith({ ...TEST_USER, avatarUrl: AVATAR })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('Profile photo updated.')
    expect(screen.getByRole('img', { name: `Profile photo of ${TEST_USER.name}` }).getAttribute('src')).toBe(AVATAR)
  })

  it('checks type, size and dimensions before uploading', async () => {
    await renderHeader()
    await click(screen.getByRole('button', { name: 'Add profile photo' }))
    await choose('avatar', pngFile('anim.gif', 100, 'image/gif'))
    expect(dialog().getByRole('alert').textContent).toContain('Choose a JPG, PNG or WebP image.')
    await choose('avatar', pngFile('huge.jpg', 10 * 1024 * 1024 + 1, 'image/jpeg'))
    expect(dialog().getByRole('alert').textContent).toContain('Choose an image smaller than 10 MB.')
    nextSize = { width: 100, height: 90 }
    await choose('avatar', pngFile())
    expect(dialog().getByRole('alert').textContent).toContain('This image is too small. Choose one at least 128 × 128 pixels.')
    nextSize = 'broken'
    await choose('avatar', pngFile())
    expect(dialog().getByRole('alert').textContent).toMatch(/couldn’t be opened/)
    expect(upload).not.toHaveBeenCalled()
  })

  it('keeps the crop and explains a failed upload; cancelling changes nothing', async () => {
    const { showUpdatedUser } = await renderHeader({ avatarUrl: AVATAR })
    upload.mockRejectedValueOnce(
      new ApiError({ kind: 'http', status: 413, message: 'x', body: { error: { code: 'PAYLOAD_TOO_LARGE', message: 'x', fields: { image: 'Choose an image smaller than 10 MB.' } } } }),
    )
    await click(screen.getByRole('button', { name: 'Change profile photo' }))
    await choose('avatar', pngFile())
    await click(dialog().getByRole('button', { name: 'Save photo' }))
    expect(dialog().getByRole('alert').textContent).toContain('Choose an image smaller than 10 MB.')
    expect(dialog().getByRole('button', { name: 'Save photo' })).toBeTruthy()

    upload.mockRejectedValueOnce(new ApiError({ kind: 'network', message: 'x' }))
    await click(dialog().getByRole('button', { name: 'Save photo' }))
    expect(dialog().getByRole('alert').textContent).toMatch(/Can’t reach Fitness AI/)

    // An upload in progress can be cancelled: the request is aborted and nothing changes.
    let signal: AbortSignal | undefined
    upload.mockImplementationOnce((_k, _f, _c, options) => {
      signal = options?.signal
      return new Promise((_resolve, reject) =>
        options?.signal?.addEventListener('abort', () => reject(new ApiError({ kind: 'aborted', message: 'x' }))),
      )
    })
    await click(dialog().getByRole('button', { name: 'Save photo' }))
    await click(dialog().getByRole('button', { name: 'Cancel upload' }))
    expect(signal?.aborted).toBe(true)
    expect(dialog().queryByRole('alert')).toBeNull()

    await click(dialog().getByRole('button', { name: 'Close dialog' }))
    expect(showUpdatedUser).not.toHaveBeenCalled()
    expect(screen.getByRole('img', { name: `Profile photo of ${TEST_USER.name}` }).getAttribute('src')).toBe(AVATAR)
  })

  it('replaces an existing photo', async () => {
    await renderHeader({ avatarUrl: AVATAR })
    upload.mockResolvedValueOnce({ ...TEST_USER, avatarUrl: AVATAR_2 })
    await click(screen.getByRole('button', { name: 'Change profile photo' }))
    expect(dialog().getByRole('img', { name: `Current profile photo of ${TEST_USER.name}` }).getAttribute('src')).toBe(AVATAR)
    await choose('avatar', pngFile())
    await click(dialog().getByRole('button', { name: 'Save photo' }))
    expect(screen.getByRole('img', { name: `Profile photo of ${TEST_USER.name}` }).getAttribute('src')).toBe(AVATAR_2)
  })

  it('removes the photo only after confirmation, restoring the default', async () => {
    const { showUpdatedUser } = await renderHeader({ avatarUrl: AVATAR })
    remove.mockResolvedValueOnce({ ...TEST_USER, avatarUrl: null })
    await click(screen.getByRole('button', { name: 'Change profile photo' }))
    await click(dialog().getByRole('button', { name: 'Remove photo' }))
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    expect(within(screen.getByRole('alertdialog')).getByRole('heading', { name: 'Remove your profile photo?' })).toBeTruthy()
    await click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Keep it' }))
    expect(remove).not.toHaveBeenCalled()

    await click(dialog().getByRole('button', { name: 'Remove photo' }))
    await click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove photo' }))
    expect(remove).toHaveBeenCalledWith('avatar')
    expect(showUpdatedUser).toHaveBeenCalledWith({ ...TEST_USER, avatarUrl: null })
    expect(screen.getByRole('img', { name: `Profile picture of ${TEST_USER.name}` })).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe('Profile photo removed.')
  })

  it('reports a failed removal and keeps the photo', async () => {
    await renderHeader({ avatarUrl: AVATAR })
    remove.mockRejectedValueOnce(new ApiError({ kind: 'http', status: 503, message: 'x', body: { error: { code: 'IMAGE_STORAGE_UNAVAILABLE', message: 'x' } } }))
    await click(screen.getByRole('button', { name: 'Change profile photo' }))
    await click(dialog().getByRole('button', { name: 'Remove photo' }))
    await click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove photo' }))
    expect(within(screen.getByRole('alertdialog')).getByRole('alert').textContent).toContain('Photos can’t be saved right now. Please try again in a moment.')
  })
})

describe('changing the cover', () => {
  it('uses a 3:1 frame, uploads the cover and can remove it', async () => {
    const { showUpdatedUser } = await renderHeader()
    upload.mockResolvedValueOnce({ ...TEST_USER, coverUrl: COVER })
    remove.mockResolvedValueOnce({ ...TEST_USER, coverUrl: null })
    await click(screen.getByRole('button', { name: 'Add cover' }))
    expect(dialog().getByText(/No cover image yet/)).toBeTruthy()
    nextSize = { width: 3000, height: 2000 }
    await choose('cover', pngFile('beach.webp', 4096, 'image/webp'))
    const image = dialog().getByRole('group', { name: 'Position the cover image' }).querySelector('img')!
    // Full width visible; a third of the height (1000 px of 2000 at 3:1).
    expect(image.style.width).toBe('100%')
    expect(Number.parseFloat(image.style.height)).toBeCloseTo(200)
    await click(dialog().getByRole('button', { name: 'Save cover' }))
    expect(upload.mock.calls[0]![0]).toBe('cover')
    expect(screen.getByTestId('profile-hero').querySelector('img')!.getAttribute('src')).toBe(COVER)
    expect(screen.getByRole('status').textContent).toBe('Cover image updated.')

    await click(screen.getByRole('button', { name: 'Change cover' }))
    await click(dialog().getByRole('button', { name: 'Remove cover' }))
    await click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove cover' }))
    expect(showUpdatedUser).toHaveBeenLastCalledWith({ ...TEST_USER, coverUrl: null })
    expect(screen.getByTestId('profile-hero').querySelector('img')).toBeNull()
  })

  it('rejects images too small for a cover', async () => {
    await renderHeader()
    await click(screen.getByRole('button', { name: 'Add cover' }))
    nextSize = { width: 500, height: 500 }
    await choose('cover', pngFile())
    expect(dialog().getByRole('alert').textContent).toContain('This image is too small. Choose one at least 600 × 200 pixels.')
  })
})

describe('deleting the account', () => {
  async function renderSecurity(auth: AuthContextValue) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ sessions: [] })),
    )
    vi.stubEnv('VITE_API_BASE_URL', '/api')
    const router = createMemoryRouter(
      [
        { path: '/profile', element: <SecurityCard email={TEST_USER.email} /> },
        { path: '/login', element: <h1>Log in</h1> },
      ],
      { initialEntries: ['/profile'] },
    )
    render(
      <TestAuthProvider value={auth}>
        <RouterProvider router={router} />
      </TestAuthProvider>,
    )
    await act(async () => {})
    return router
  }

  it('needs the password in a confirmation dialog, then opens the login page with a confirmation', async () => {
    const deleteAccount = vi.fn(async (password: string) => {
      if (password !== 'my password') {
        throw new ApiError({ kind: 'http', status: 400, message: 'x', body: { error: { code: 'VALIDATION_FAILED', message: 'x', fields: { password: 'Your password is incorrect.' } } } })
      }
    })
    const router = await renderSecurity(createAuthValue({ deleteAccount }))
    await click(screen.getByRole('button', { name: 'Delete account' }))
    const confirm = within(screen.getByRole('alertdialog', { name: 'Delete your account?' }))
    await click(confirm.getByRole('button', { name: 'Delete my account' }))
    expect(confirm.getByText('Enter your password.')).toBeTruthy()
    expect(deleteAccount).not.toHaveBeenCalled()

    fireEvent.change(confirm.getByLabelText(/Password/), { target: { value: 'wrong one' } })
    await click(confirm.getByRole('button', { name: 'Delete my account' }))
    expect(confirm.getByText('Your password is incorrect.')).toBeTruthy()
    expect(router.state.location.pathname).toBe('/profile')

    fireEvent.change(confirm.getByLabelText(/Password/), { target: { value: 'my password' } })
    await click(confirm.getByRole('button', { name: 'Delete my account' }))
    expect(deleteAccount).toHaveBeenLastCalledWith('my password')
    expect(router.state.location.pathname).toBe('/login')
    // The provider then reports accountDeleted, which the login page confirms (src/app/login-notice.test.tsx).
  })

  it('changes nothing when cancelled', async () => {
    const deleteAccount = vi.fn(async () => {})
    await renderSecurity(createAuthValue({ deleteAccount }))
    await click(screen.getByRole('button', { name: 'Delete account' }))
    fireEvent.change(within(screen.getByRole('alertdialog')).getByLabelText(/Password/), { target: { value: 'my password' } })
    await click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(deleteAccount).not.toHaveBeenCalled()
    // Reopening starts empty.
    await click(screen.getByRole('button', { name: 'Delete account' }))
    expect((within(screen.getByRole('alertdialog')).getByLabelText(/Password/) as HTMLInputElement).value).toBe('')
  })
})
