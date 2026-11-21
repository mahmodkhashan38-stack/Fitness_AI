import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ProfileView from '@/features/account/ProfileView'
import type { AuthContextValue } from '@/hooks/useAuth'
import { ThemeContext, type ThemeContextValue } from '@/hooks/useTheme'
import { createAuthValue, TestAuthProvider } from '@/test/auth'
import { TEST_PROFILE } from '@/test/fitness-profile'
import type { SessionInfo } from '@/types/account-security'
import type { FitnessProfile } from '@/types/fitness-profile'
import type { WeightEntry } from '@/types/weight'
import { formatEntryDate, localDate } from '@/utils/weight'

/**
 * FIT-16 cards on the Profile page against a small stateful stand-in for the API (by URL and
 * method), so each test can assert exactly what was sent and what the page shows afterwards.
 */
const json = (body: unknown, status = 200) => Promise.resolve(Response.json(body, { status }))
const noContent = () => Promise.resolve(new Response(null, { status: 204 }))
const theme: ThemeContextValue = { preference: 'system', resolvedTheme: 'light', setPreference: vi.fn(), toggleTheme: vi.fn() }

const TODAY = localDate()
const daysAgo = (days: number) => localDate(new Date(Date.now() - days * 86_400_000))
const entry = (id: string, date: string, weightKg: number): WeightEntry => ({ id, date, weightKg, createdAt: `${date}T08:00:00.000Z`, updatedAt: `${date}T08:00:00.000Z` })

let profile: FitnessProfile
let entries: WeightEntry[]
let sessions: SessionInfo[]
let calls: { method: string; url: string; body: unknown }[]
/** Optional per-test override, consulted first. */
let override: ((method: string, url: string, body: unknown) => Promise<Response> | undefined) | undefined

const latestFirst = () => [...entries].sort((a, b) => (a.date < b.date ? 1 : -1))
const syncWeight = () => {
  const latest = latestFirst()[0]
  if (latest) profile = { ...profile, weightKg: latest.weightKg }
}

beforeEach(() => {
  vi.stubEnv('VITE_API_BASE_URL', '/api')
  profile = { ...TEST_PROFILE }
  entries = []
  sessions = [
    { id: 's1', device: 'Chrome on Windows', createdAt: '2026-11-01T08:00:00.000Z', lastActiveAt: '2026-11-21T08:00:00.000Z', current: true },
    { id: 's2', device: 'Safari on iPhone', createdAt: '2026-10-01T08:00:00.000Z', lastActiveAt: null, current: false },
    { id: 's3', device: null, createdAt: '2026-09-01T08:00:00.000Z', lastActiveAt: null, current: false },
  ]
  calls = []
  override = undefined
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      const url = String(input)
      const body = init?.body ? (JSON.parse(init.body as string) as unknown) : undefined
      calls.push({ method, url, body })
      const custom = override?.(method, url, body)
      if (custom) return custom
      const id = url.split('/').pop()!
      if (url === '/api/users/me/fitness-profile' && method === 'GET') return json({ profile })
      if (url === '/api/users/me/fitness-profile' && method === 'PATCH') {
        const { weighedOn, ...changes } = body as Record<string, unknown>
        profile = { ...profile, ...(changes as Partial<FitnessProfile>) }
        if (typeof weighedOn === 'string' && typeof changes.weightKg === 'number') {
          entries = [...entries.filter((e) => e.date !== weighedOn), entry(`p-${weighedOn}`, weighedOn, changes.weightKg)]
          syncWeight()
        }
        return json({ profile })
      }
      if (url === '/api/users/me/weight-entries' && method === 'GET') return json({ entries: latestFirst(), total: entries.length })
      if (url === '/api/users/me/weight-entries' && method === 'POST') {
        const input = body as { date: string; weightKg: number }
        if (entries.some((e) => e.date === input.date)) return json({ error: { code: 'WEIGHT_ENTRY_EXISTS', message: 'x', fields: { date: 'x' } } }, 409)
        const created = entry(`e${entries.length + 1}`, input.date, input.weightKg)
        entries = [...entries, created]
        syncWeight()
        return json({ entry: created, profile }, 201)
      }
      if (url.startsWith('/api/users/me/weight-entries/') && method === 'PATCH') {
        entries = entries.map((e) => (e.id === id ? { ...e, ...(body as object) } : e))
        syncWeight()
        return json({ entry: entries.find((e) => e.id === id), profile })
      }
      if (url.startsWith('/api/users/me/weight-entries/') && method === 'DELETE') {
        entries = entries.filter((e) => e.id !== id)
        syncWeight()
        return json({ profile })
      }
      if (url === '/api/auth/sessions' && method === 'GET') return json({ sessions })
      if (url.startsWith('/api/auth/sessions/') && method === 'DELETE') {
        sessions = sessions.filter((s) => s.id !== id)
        return noContent()
      }
      if (url === '/api/auth/password' && method === 'POST') {
        const { currentPassword } = body as { currentPassword: string }
        if (currentPassword !== 'correct current password') {
          return json({ error: { code: 'VALIDATION_FAILED', message: 'x', fields: { currentPassword: 'Your current password is incorrect.' } } }, 400)
        }
        sessions = sessions.filter((s) => s.current)
        return json({ endedSessions: 2 })
      }
      return json({ error: { code: 'NOT_MOCKED', message: `${method} ${url}` } }, 500)
    }),
  )
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function renderProfile(auth: AuthContextValue = createAuthValue()) {
  const router = createMemoryRouter(
    [
      { path: '/profile', element: <ProfileView /> },
      { path: '/login', element: <h1>Log in</h1> },
    ],
    { initialEntries: ['/profile'] },
  )
  render(
    <ThemeContext.Provider value={theme}>
      <TestAuthProvider value={auth}>
        <RouterProvider router={router} />
      </TestAuthProvider>
    </ThemeContext.Provider>,
  )
  await act(async () => {})
  return router
}

const card = (title: string) => within(screen.getByRole('region', { name: title }))
const click = (element: HTMLElement) => act(async () => element.click())
const type = (element: HTMLElement, value: string) => fireEvent.change(element, { target: { value } })
const writes = (prefix: string) => calls.filter((call) => call.method !== 'GET' && call.url.startsWith(prefix))
const statWeight = () => within(screen.getByLabelText('Your statistics')).getAllByRole('definition')[0]!.textContent

describe('Weight History card (FIT-16)', () => {
  it('starts empty for an existing user and explains how entries are made', async () => {
    await renderProfile()
    expect(card('Weight History').getByText(/No entries yet/)).toBeTruthy()
    expect(card('Weight History').queryByRole('img')).toBeNull()
    expect(card('Weight History').queryByRole('list')).toBeNull()
  })

  it('adds an entry after client-side validation; the latest entry becomes the current weight everywhere', async () => {
    await renderProfile()
    const weight = card('Weight History')
    await click(weight.getByRole('button', { name: 'Add entry' }))
    const form = within(screen.getByRole('form', { name: 'Add an entry' }))
    expect((form.getByLabelText('Date', { exact: false }) as HTMLInputElement).value).toBe(TODAY)
    expect(document.activeElement).toBe(form.getByLabelText('Weight', { exact: false }))

    type(form.getByLabelText('Weight', { exact: false }), '12')
    await click(form.getByRole('button', { name: 'Add entry' }))
    expect(form.getByText('Weight must be between 30 and 300 kg.')).toBeTruthy()
    expect(writes('/api/users/me/weight-entries')).toHaveLength(0)

    type(form.getByLabelText('Weight', { exact: false }), '60,3')
    await click(form.getByRole('button', { name: 'Add entry' }))
    expect(writes('/api/users/me/weight-entries')).toEqual([{ method: 'POST', url: '/api/users/me/weight-entries', body: { date: TODAY, weightKg: 60.3 } }])

    expect(weight.getByText(`Entry for ${formatEntryDate(TODAY)} added.`).getAttribute('role')).toBe('status')
    expect(document.activeElement).toBe(weight.getByRole('button', { name: 'Add entry' }))
    expect(weight.getByRole('list', { name: 'Weight entries, newest first' }).textContent).toContain('60.3 kg')
    expect(card('Body Information').getByText('60.3 kg')).toBeTruthy()
    expect(statWeight()).toContain('60.3')
  })

  it('shows a same-day clash on the date field', async () => {
    entries = [entry('e1', TODAY, 61)]
    await renderProfile()
    await click(card('Weight History').getByRole('button', { name: 'Add entry' }))
    const form = within(screen.getByRole('form', { name: 'Add an entry' }))
    type(form.getByLabelText('Weight', { exact: false }), '62')
    await click(form.getByRole('button', { name: 'Add entry' }))
    expect(form.getByText('You already have an entry for this day. Edit that entry instead.')).toBeTruthy()
    expect(document.activeElement).toBe(form.getByLabelText('Date', { exact: false }))
  })

  it('draws a chart with a text description once there are two entries, and summarises the change', async () => {
    entries = [entry('e1', daysAgo(20), 74), entry('e2', daysAgo(1), 72.5)]
    await renderProfile()
    const weight = card('Weight History')
    expect(weight.getByRole('img').getAttribute('aria-labelledby')).toBeTruthy()
    expect(weight.getByRole('img').textContent).toMatch(/between 72\.5 kg and 74 kg, latest 72\.5 kg/)
    expect(weight.getByText(/1\.5 kg less than on/)).toBeTruthy()
    expect(weight.getByText(/Latest:/).textContent).toContain('72.5 kg')
  })

  it('edits an entry, sending only what changed; Cancel sends nothing and returns focus', async () => {
    entries = [entry('e1', daysAgo(3), 70)]
    await renderProfile()
    const label = `Edit the entry for ${formatEntryDate(daysAgo(3))}`
    await click(card('Weight History').getByRole('button', { name: label }))
    let form = within(screen.getByRole('form', { name: label }))
    await click(form.getByRole('button', { name: 'Cancel' }))
    expect(writes('/api/users/me/weight-entries')).toHaveLength(0)
    expect(document.activeElement).toBe(card('Weight History').getByRole('button', { name: label }))

    await click(card('Weight History').getByRole('button', { name: label }))
    form = within(screen.getByRole('form', { name: label }))
    type(form.getByLabelText('Weight', { exact: false }), '69.4')
    await click(form.getByRole('button', { name: 'Save' }))
    expect(writes('/api/users/me/weight-entries')).toEqual([{ method: 'PATCH', url: '/api/users/me/weight-entries/e1', body: { weightKg: 69.4 } }])
    expect(card('Weight History').getByText('Entry updated.').getAttribute('role')).toBe('status')
    expect(card('Body Information').getByText('69.4 kg')).toBeTruthy()
  })

  it('deletes only after confirmation; the previous entry becomes current', async () => {
    entries = [entry('e1', daysAgo(10), 71), entry('e2', daysAgo(1), 70)]
    await renderProfile()
    const date = formatEntryDate(daysAgo(1))
    await click(card('Weight History').getByRole('button', { name: `Delete the entry for ${date}` }))
    const confirm = within(screen.getByRole('group', { name: `Delete the entry for ${date}?` }))
    expect(document.activeElement).toBe(confirm.getByRole('button', { name: 'Cancel' }))
    expect(writes('/api/users/me/weight-entries')).toHaveLength(0)

    await click(confirm.getByRole('button', { name: 'Delete' }))
    expect(writes('/api/users/me/weight-entries')).toEqual([{ method: 'DELETE', url: '/api/users/me/weight-entries/e2', body: undefined }])
    expect(card('Weight History').getByText(`Entry for ${date} deleted.`).getAttribute('role')).toBe('status')
    expect(card('Weight History').queryByText(date)).toBeNull()
    expect(card('Body Information').getByText('71 kg')).toBeTruthy()
  })

  it('saving a weight under Body Information records it in the history', async () => {
    await renderProfile()
    await click(card('Body Information').getByRole('button', { name: 'Edit body information' }))
    type(screen.getByLabelText('Weight', { exact: false, selector: 'input' }), '64')
    await click(card('Body Information').getByRole('button', { name: 'Save' }))
    expect(writes('/api/users/me/fitness-profile')[0]!.body).toEqual({ weightKg: 64, weighedOn: TODAY })
    expect(card('Weight History').getByRole('list').textContent).toContain('64 kg')
  })

  it('shows ten entries, then all of them on request', async () => {
    entries = Array.from({ length: 12 }, (_, index) => entry(`e${index}`, daysAgo(index + 1), 70 + index / 10))
    await renderProfile()
    const list = () => card('Weight History').getByRole('list', { name: 'Weight entries, newest first' })
    expect(within(list()).getAllByRole('listitem')).toHaveLength(10)
    const toggle = card('Weight History').getByRole('button', { name: 'Show all 12 entries' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    await click(toggle)
    expect(within(list()).getAllByRole('listitem')).toHaveLength(12)
    expect(card('Weight History').getByRole('button', { name: 'Show fewer' }).getAttribute('aria-expanded')).toBe('true')
  })

  it('offers a retry when the history can’t be loaded', async () => {
    let fail = true
    override = (method, url) => (fail && method === 'GET' && url === '/api/users/me/weight-entries' ? json({ error: { code: 'INTERNAL_ERROR', message: 'x' } }, 500) : undefined)
    await renderProfile()
    expect(card('Weight History').getByText('Couldn’t load your weight history')).toBeTruthy()
    fail = false
    await click(card('Weight History').getByRole('button', { name: 'Try again' }))
    expect(card('Weight History').getByText(/No entries yet/)).toBeTruthy()
  })
})

describe('Security card (FIT-16)', () => {
  it('lists sessions with this device first and signs out another one', async () => {
    await renderProfile()
    const security = card('Security')
    const items = within(security.getByRole('list')).getAllByRole('listitem')
    expect(items.map((item) => item.querySelector('p')!.textContent)).toEqual(['Chrome on WindowsThis device', 'Safari on iPhone', 'Unknown device'])
    expect(within(items[0]!).queryByRole('button')).toBeNull()

    await click(within(items[1]!).getByRole('button', { name: /^Sign out Safari on iPhone/ }))
    expect(writes('/api/auth/sessions')).toEqual([{ method: 'DELETE', url: '/api/auth/sessions/s2', body: undefined }])
    expect(security.getByText('Safari on iPhone was signed out.').getAttribute('role')).toBe('status')
    expect(within(security.getByRole('list')).getAllByRole('listitem')).toHaveLength(2)
  })

  it('changes the password: validates locally, shows a wrong current password, then confirms and refreshes sessions', async () => {
    await renderProfile()
    await click(card('Security').getByRole('button', { name: 'Change password' }))
    const form = within(screen.getByRole('form', { name: 'Change password' }))
    const current = form.getByLabelText('Current password', { exact: false }) as HTMLInputElement
    const next = form.getByLabelText('New password', { exact: false }) as HTMLInputElement
    expect(document.activeElement).toBe(current)
    expect([current.type, current.autocomplete, next.autocomplete]).toEqual(['password', 'current-password', 'new-password'])

    type(current, 'wrong one')
    type(next, 'short')
    await click(form.getByRole('button', { name: 'Change password' }))
    expect(form.getByText('Use at least 12 characters.')).toBeTruthy()
    expect(writes('/api/auth/password')).toHaveLength(0)

    type(next, 'a brand new passphrase')
    await click(form.getByRole('button', { name: 'Change password' }))
    expect(form.getByText('Your current password is incorrect.')).toBeTruthy()
    expect(document.activeElement).toBe(current)

    await click(form.getByLabelText('Show passwords'))
    expect(current.type).toBe('text')

    type(current, 'correct current password')
    await click(form.getByRole('button', { name: 'Change password' }))
    expect(writes('/api/auth/password').at(-1)!.body).toEqual({ currentPassword: 'correct current password', newPassword: 'a brand new passphrase' })
    expect(card('Security').getByText('Password changed. 2 other sessions were signed out.')).toBeTruthy()
    expect(document.activeElement).toBe(card('Security').getByRole('button', { name: 'Change password' }))
    expect(within(card('Security').getByRole('list')).getAllByRole('listitem')).toHaveLength(1)
  })

  it('logs out everywhere only after confirmation, then goes to the login page', async () => {
    const auth = createAuthValue()
    const router = await renderProfile(auth)
    await click(card('Security').getByRole('button', { name: 'Log out everywhere' }))
    const confirm = within(screen.getByRole('group', { name: 'Log out everywhere?' }))
    expect(document.activeElement).toBe(confirm.getByRole('button', { name: 'Cancel' }))
    await click(confirm.getByRole('button', { name: 'Cancel' }))
    expect(auth.logoutEverywhere).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(card('Security').getByRole('button', { name: 'Log out everywhere' }))

    await click(card('Security').getByRole('button', { name: 'Log out everywhere' }))
    await click(within(screen.getByRole('group', { name: 'Log out everywhere?' })).getByRole('button', { name: 'Yes, log out everywhere' }))
    expect(auth.logoutEverywhere).toHaveBeenCalledTimes(1)
    expect(router.state.location.pathname).toBe('/login')
  })

  it('reports a failed log-out-everywhere and stays signed in', async () => {
    const auth = createAuthValue({ logoutEverywhere: vi.fn(async () => Promise.reject(new TypeError('offline'))) })
    const router = await renderProfile(auth)
    await click(card('Security').getByRole('button', { name: 'Log out everywhere' }))
    await click(within(screen.getByRole('group', { name: 'Log out everywhere?' })).getByRole('button', { name: 'Yes, log out everywhere' }))
    expect(card('Security').getByRole('alert')).toBeTruthy()
    expect(router.state.location.pathname).toBe('/profile')
  })
})
