import { expect, test, type Page } from '@playwright/test'
import { ACCOUNTS, CURRENT_PASSWORD, mockApi } from './support/mock-api'

/** FIT-16 account security in a real browser (stateful API mock; server rules are covered by the backend tests). */
test.skip(({ colorScheme }) => colorScheme === 'dark', 'theme-independent behaviour')

const card = (page: Page) => page.getByRole('region', { name: 'Security' })
const sessionItems = (page: Page) => card(page).getByRole('list').getByRole('listitem')

test('lists sessions (this device first) and signs out another one', async ({ page }) => {
  const api = await mockApi(page, ACCOUNTS.history)
  await page.goto('/profile')
  await expect(sessionItems(page)).toHaveCount(3)
  await expect(sessionItems(page).first()).toContainText('This device')
  await expect(sessionItems(page).first().getByRole('button')).toHaveCount(0)
  await expect(sessionItems(page).nth(2)).toContainText('Unknown device')

  await card(page).getByRole('button', { name: /^Sign out Samsung Internet on Android/ }).click()
  await expect(card(page).getByText('Samsung Internet on Android was signed out.')).toBeVisible()
  await expect(sessionItems(page)).toHaveCount(2)
  expect(api.writes).toEqual([{ call: 'DELETE /api/auth/sessions/session-phone', body: undefined }])
})

test('changes the password; a wrong current password is reported on its field', async ({ page }) => {
  const api = await mockApi(page, ACCOUNTS.history)
  await page.goto('/profile')
  await card(page).getByRole('button', { name: 'Change password' }).click()
  const form = page.getByRole('form', { name: 'Change password' })
  await expect(form.getByLabel('Current password')).toBeFocused()
  await expect(form.getByLabel('Current password')).toHaveAttribute('autocomplete', 'current-password')
  await expect(form.getByLabel('New password')).toHaveAttribute('autocomplete', 'new-password')

  await page.keyboard.type('not my password')
  await form.getByLabel('New password').fill('a brand new passphrase')
  await page.keyboard.press('Enter')
  await expect(form.getByText('Your current password is incorrect.')).toBeVisible()
  await expect(form.getByLabel('Current password')).toBeFocused()

  await form.getByLabel('Current password').fill(CURRENT_PASSWORD)
  await form.getByRole('button', { name: 'Change password' }).click()
  await expect(card(page).getByText('Password changed. 2 other sessions were signed out.')).toBeVisible()
  await expect(card(page).getByRole('button', { name: 'Change password' })).toBeFocused()
  await expect(sessionItems(page)).toHaveCount(1)
  expect(api.writes.at(-1)).toEqual({ call: 'POST /api/auth/password', body: { currentPassword: CURRENT_PASSWORD, newPassword: 'a brand new passphrase' } })
})

test('log out everywhere asks first, then signs out and shows the login page', async ({ page }) => {
  const api = await mockApi(page, ACCOUNTS.history)
  await page.goto('/profile')
  await card(page).getByRole('button', { name: 'Log out everywhere' }).click()
  await page.getByRole('group', { name: 'Log out everywhere?' }).getByRole('button', { name: 'Cancel' }).click()
  await expect(card(page).getByRole('button', { name: 'Log out everywhere' })).toBeFocused()
  expect(api.writes).toEqual([])

  await card(page).getByRole('button', { name: 'Log out everywhere' }).click()
  await page.getByRole('button', { name: 'Yes, log out everywhere' }).click()
  await expect(page).toHaveURL(/\/login/)
  await expect(page.getByRole('heading', { level: 1, name: 'Log in' })).toBeVisible()
  expect(api.writes).toEqual([{ call: 'POST /api/auth/logout-all', body: undefined }])
  expect(api.account()).toBeNull()
})
