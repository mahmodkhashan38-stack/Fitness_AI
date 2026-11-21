import { expect, test, type Page } from '@playwright/test'
import { ACCOUNTS, mockApi } from './support/mock-api'

/**
 * FIT-15 experience level in a real browser: keyboard operation of the choice, what the app sends,
 * and what it shows afterwards. The API is the stateful mock (e2e/support/mock-api.ts); the API's
 * own rules are covered by the backend tests.
 */

// Behaviour doesn't depend on the theme: run in the light phone and desktop projects only.
test.skip(({ colorScheme }) => colorScheme === 'dark', 'theme-independent behaviour')

const trainingCard = (page: Page) => page.getByRole('region', { name: 'Training Preferences' })
const levelGroup = (page: Page) => page.getByRole('group', { name: 'Experience level (optional)' })
const headerLevel = (page: Page) => page.getByText('Experience level:', { exact: true }).locator('xpath=following-sibling::*[1]')

test('a user without a level sees "Not set" and nothing in the header', async ({ page }) => {
  const api = await mockApi(page, ACCOUNTS.standard)
  await page.goto('/profile')
  await expect(trainingCard(page).getByRole('definition')).toHaveText(['4 days per week', 'Not set'])
  await expect(page.getByText('Experience level:', { exact: true })).toHaveCount(0)
  expect(api.unexpected).toEqual([])
})

test('sets the level with the keyboard, sends only it, and shows it in the header', async ({ page }) => {
  const api = await mockApi(page, ACCOUNTS.standard)
  await page.goto('/profile')
  const edit = trainingCard(page).getByRole('button', { name: 'Edit training preferences' })
  await edit.click()

  // Radios: Tab into the group lands on the checked option ("Not set"); arrows move the choice.
  const notSet = levelGroup(page).getByRole('radio', { name: 'Not set' })
  await expect(notSet).toBeChecked()
  await notSet.focus()
  await page.keyboard.press('ArrowUp')
  await expect(levelGroup(page).getByRole('radio', { name: 'Advanced' })).toBeChecked()
  await page.keyboard.press('ArrowUp')
  await expect(levelGroup(page).getByRole('radio', { name: 'Intermediate' })).toBeChecked()

  await trainingCard(page).getByRole('button', { name: 'Save' }).click()
  await expect(trainingCard(page).getByRole('status')).toHaveText('Saved.')
  expect(api.writes).toEqual([{ call: 'PATCH /api/users/me/fitness-profile', body: { experienceLevel: 'intermediate' } }])

  await expect(headerLevel(page)).toHaveText('Intermediate')
  await expect(trainingCard(page).getByRole('definition')).toHaveText(['4 days per week', 'Intermediate'])
  await expect(trainingCard(page).getByText('6 months to 2 years of regular training.')).toBeVisible()
  await expect(edit).toBeFocused()

  // It persists: a reload reads it back.
  await page.reload()
  await expect(headerLevel(page)).toHaveText('Intermediate')
  expect(api.unexpected).toEqual([])
})

test('clears the level again by choosing "Not set" (sends null)', async ({ page }) => {
  const api = await mockApi(page, ACCOUNTS.longDetails)
  await page.goto('/profile')
  await expect(headerLevel(page)).toHaveText('Intermediate')
  await trainingCard(page).getByRole('button', { name: 'Edit training preferences' }).click()
  await levelGroup(page).getByText('Not set', { exact: true }).click()
  await trainingCard(page).getByRole('button', { name: 'Save' }).click()
  await expect(trainingCard(page).getByRole('status')).toHaveText('Saved.')
  expect(api.writes.map((write) => write.body)).toEqual([{ experienceLevel: null }])
  await expect(page.getByText('Experience level:', { exact: true })).toHaveCount(0)
  await expect(trainingCard(page).getByRole('definition')).toHaveText(['4 days per week', 'Not set'])
})

test('Cancel discards a changed level without a request', async ({ page }) => {
  const api = await mockApi(page, ACCOUNTS.standard)
  await page.goto('/profile')
  await trainingCard(page).getByRole('button', { name: 'Edit training preferences' }).click()
  await levelGroup(page).getByText('Beginner', { exact: true }).click()
  await trainingCard(page).getByRole('button', { name: 'Cancel' }).click()
  await expect(trainingCard(page).getByRole('definition')).toHaveText(['4 days per week', 'Not set'])
  expect(api.writes).toEqual([])
})

async function registerUntilGoals(page: Page) {
  await page.goto('/register')
  await page.getByLabel('Name').fill('Nora Lift')
  await page.getByLabel('Email').fill('nora@example.com')
  await page.getByLabel('Password').fill('a long and private passphrase')
  await page.getByRole('button', { name: 'Next' }).click()
  await page.getByText('Female', { exact: true }).click()
  await page.getByLabel('Birth year').fill('1995')
  await page.getByLabel('Height').fill('170')
  await page.getByLabel('Weight').fill('64')
  await page.getByRole('button', { name: 'Next' }).click()
  await page.getByText('Muscle Gain', { exact: true }).click()
  await page.getByRole('group', { name: 'Training days per week' }).getByText('3', { exact: true }).click()
}

const registeredProfile = (api: Awaited<ReturnType<typeof mockApi>>) =>
  (api.writes.find((write) => write.call === 'POST /api/auth/register')?.body as { profile: Record<string, unknown> }).profile

test('registration: the level is optional and not sent when skipped', async ({ page }) => {
  const api = await mockApi(page, null)
  await registerUntilGoals(page)
  await expect(levelGroup(page).getByRole('radio', { name: 'Not set' })).toBeChecked()
  await page.getByRole('button', { name: 'Next' }).click()
  await expect(page.getByText('Not set', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect.poll(() => api.writes.length).toBe(1)
  expect(registeredProfile(api)).not.toHaveProperty('experienceLevel')
})

test('registration: a chosen level is reviewed, sent and shown on the profile', async ({ page }) => {
  const api = await mockApi(page, null)
  await registerUntilGoals(page)
  await levelGroup(page).getByText('Beginner', { exact: true }).click()
  await page.getByRole('button', { name: 'Next' }).click()
  await expect(page.getByText('Beginner', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect.poll(() => api.writes.length).toBe(1)
  expect(registeredProfile(api)).toMatchObject({ experienceLevel: 'beginner', goal: 'muscle_gain', trainingDaysPerWeek: 3 })

  await page.goto('/profile')
  await expect(headerLevel(page)).toHaveText('Beginner')
  expect(api.unexpected).toEqual([])
})

test('onboarding (accounts created before FIT-12) offers the same optional level', async ({ page }) => {
  const api = await mockApi(page, ACCOUNTS.onboarding)
  await page.goto('/onboarding')
  await page.getByText('Male', { exact: true }).click()
  await page.getByLabel('Birth year').fill('1988')
  await page.getByLabel('Height').fill('180')
  await page.getByLabel('Weight').fill('82')
  await page.getByText('General Fitness / Endurance', { exact: true }).click()
  await page.getByRole('group', { name: 'Training days per week' }).getByText('2', { exact: true }).click()
  await levelGroup(page).getByText('Advanced', { exact: true }).click()
  await page.getByRole('button', { name: 'Save and continue' }).click()
  await expect(page).not.toHaveURL(/\/onboarding/)
  expect(api.writes[0]).toMatchObject({ call: 'POST /api/users/me/fitness-profile', body: { experienceLevel: 'advanced' } })
  expect(api.unexpected).toEqual([])
})
