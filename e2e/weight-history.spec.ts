import { expect, test, type Page } from '@playwright/test'
import { ACCOUNTS, mockApi, weightEntry } from './support/mock-api'

/**
 * FIT-16 weight history in a real browser: keyboard use, exactly what is sent, and the rule that
 * the latest entry is the current weight. The API is the stateful mock (e2e/support/mock-api.ts);
 * its rules are covered by the backend tests.
 */
test.skip(({ colorScheme }) => colorScheme === 'dark', 'theme-independent behaviour')

const card = (page: Page) => page.getByRole('region', { name: 'Weight History' })
const bodyWeight = (page: Page) => page.getByRole('region', { name: 'Body Information' }).getByRole('definition').last()
const today = () => weightEntry(0, 0).date

test('an existing user starts with an empty history and adds the first entry with the keyboard', async ({ page }) => {
  const api = await mockApi(page, ACCOUNTS.standard)
  await page.goto('/profile')
  await expect(card(page).getByText(/No entries yet/)).toBeVisible()

  await card(page).getByRole('button', { name: 'Add entry' }).focus()
  await page.keyboard.press('Enter')
  const form = page.getByRole('form', { name: 'Add an entry' })
  await expect(form.getByLabel('Date')).toHaveValue(today())
  await expect(form.getByLabel('Weight')).toBeFocused()
  await page.keyboard.type('60.8')
  await page.keyboard.press('Enter')

  await expect(card(page).getByText(/Latest:/)).toContainText('60.8 kg')
  expect(api.writes).toEqual([{ call: 'POST /api/users/me/weight-entries', body: { date: today(), weightKg: 60.8 } }])
  await expect(bodyWeight(page)).toHaveText('60.8 kg')
  await expect(card(page).getByRole('button', { name: 'Add entry' })).toBeFocused()
  await expect(card(page).getByText('Add another entry to see your trend.')).toBeVisible()
  expect(api.unexpected).toEqual([])
})

test('the chart describes the real entries, and the list can be expanded', async ({ page }) => {
  await mockApi(page, ACCOUNTS.history)
  await page.goto('/profile')
  const chart = card(page).getByRole('img')
  await expect(chart).toBeVisible()
  await expect(chart).toHaveAccessibleName(/^Weight from .* between 68\.2 kg and 74\.1 kg, latest 68\.2 kg\.$/)
  await expect(card(page).getByText(/5\.9 kg less than on/)).toBeVisible()
  const list = card(page).getByRole('list', { name: 'Weight entries, newest first' })
  await expect(list.getByRole('listitem')).toHaveCount(10)
  await card(page).getByRole('button', { name: 'Show all 14 entries' }).click()
  await expect(list.getByRole('listitem')).toHaveCount(14)
})

test('editing and deleting the latest entry change the current weight; a same-day clash is shown on the date', async ({ page }) => {
  const api = await mockApi(page, ACCOUNTS.history)
  await page.goto('/profile')
  const latest = ACCOUNTS.history.weightEntries[0]!

  await card(page).getByRole('button', { name: /^Edit the entry for/ }).first().click()
  const edit = page.getByRole('form', { name: /^Edit the entry for/ })
  await edit.getByLabel('Weight').fill('67.9')
  await edit.getByRole('button', { name: 'Save' }).click()
  await expect(bodyWeight(page)).toHaveText('67.9 kg')
  expect(api.writes.at(-1)).toEqual({ call: `PATCH /api/users/me/weight-entries/${latest.id}`, body: { weightKg: 67.9 } })

  await card(page).getByRole('button', { name: 'Add entry' }).click()
  const add = page.getByRole('form', { name: 'Add an entry' })
  await add.getByLabel('Weight').fill('70')
  await add.getByRole('button', { name: 'Add entry' }).click()
  await expect(add.getByText('You already have an entry for this day. Edit that entry instead.')).toBeVisible()
  await expect(add.getByLabel('Date')).toBeFocused()
  await add.getByRole('button', { name: 'Cancel' }).click()

  await card(page).getByRole('button', { name: /^Delete the entry for/ }).first().click()
  const confirm = page.getByRole('group', { name: /^Delete the entry for/ })
  await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await confirm.getByRole('button', { name: 'Delete' }).click()
  // The previous entry (26 days earlier) is now the latest, so it is the current weight.
  await expect(bodyWeight(page)).toHaveText(`${ACCOUNTS.history.weightEntries[1]!.weightKg} kg`)
  expect(api.writes.at(-1)).toEqual({ call: `DELETE /api/users/me/weight-entries/${latest.id}`, body: undefined })
  expect(api.unexpected).toEqual([])
})

test('saving a new weight under Body Information records today’s entry', async ({ page }) => {
  const api = await mockApi(page, ACCOUNTS.history)
  await page.goto('/profile')
  const body = page.getByRole('region', { name: 'Body Information' })
  await body.getByRole('button', { name: 'Edit body information' }).click()
  await page.getByLabel('Weight', { exact: false }).and(page.locator('input[name="weightKg"]')).fill('67.5')
  await body.getByRole('button', { name: 'Save' }).click()
  expect(api.writes.at(-1)).toEqual({ call: 'PATCH /api/users/me/fitness-profile', body: { weightKg: 67.5, weighedOn: today() } })
  await expect(card(page).getByRole('list').getByRole('listitem').first()).toContainText('67.5 kg')
})
