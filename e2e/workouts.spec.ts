import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { ACCOUNTS, LONG_NAME, mockApi } from './support/mock-api'

/**
 * Workout routines milestone (FIT-35–38) in a real browser against the stateful mock API: the
 * Workouts page, the routine editor, the Add Exercise sheet and planned sets. Runs on phone and
 * desktop, in light and dark themes (accessibility in both; behaviour once per device).
 */
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

async function axe(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(WCAG).analyze()
  expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`)).toEqual([])
}
const card = (page: Page, name: string) => page.getByRole('article', { name, exact: true })
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Add exercises' })
const exercise = (page: Page, name: string) => page.getByRole('article', { name: new RegExp(`${name.replace(/[-]/g, '\\-')}$`) })

async function expectTouchTarget(locator: Locator) {
  const box = await locator.boundingBox()
  expect(box, 'element is visible').not.toBeNull()
  expect(Math.round(box!.height)).toBeGreaterThanOrEqual(44)
  expect(Math.round(box!.width)).toBeGreaterThanOrEqual(44)
}

test.describe('behaviour', () => {
  test.skip(({ colorScheme }) => colorScheme === 'dark', 'theme-independent behaviour')

  test('create a routine from the library: muscle group, multi-select, sets, then save and see it listed', async ({ page, isMobile }) => {
    const api = await mockApi(page, ACCOUNTS.standard)
    await page.goto('/workouts')
    await expect(page.getByRole('heading', { name: 'No routines yet' })).toBeVisible()
    await page.getByRole('button', { name: 'Create Workout' }).first().click()
    await expect(page.getByRole('heading', { level: 1, name: 'New routine' })).toBeVisible()
    await page.getByLabel('Routine name').fill('Push Day')

    await page.getByRole('button', { name: 'Add exercises' }).click()
    await expect(sheet(page)).toBeVisible()
    if (isMobile) {
      // A full-screen sheet on phones.
      const viewport = page.viewportSize()!
      const panel = sheet(page).locator('> div')
      // Measured once the opening slide-in has finished (polled, not a fixed wait).
      await expect.poll(async () => Math.round((await panel.boundingBox())!.y)).toBeLessThanOrEqual(1)
      // The dynamic viewport height can be a few pixels below the layout viewport in emulation.
      expect((await panel.boundingBox())!.height).toBeGreaterThanOrEqual(viewport.height * 0.97)
    }
    await sheet(page).getByRole('button', { name: /^Chest\s*10 exercises/ }).click()
    await expect(sheet(page).getByRole('img', { name: /^Barbell Bench Press\./ })).toBeVisible()
    await sheet(page).getByRole('checkbox', { name: /Barbell Bench Press/ }).check()
    await sheet(page).getByRole('checkbox', { name: /Push-up/ }).check()
    await sheet(page).getByRole('button', { name: 'Add (2)' }).click()
    await expect(sheet(page)).toBeHidden()

    const bench = exercise(page, 'Barbell Bench Press')
    // FIT-49: Set number, type, weight (kg), exact reps and remove; one set of 10 reps to start.
    const weights = bench.getByLabel('Weight (kg)')
    const reps = bench.getByLabel('Reps', { exact: true })
    await expect(weights).toHaveCount(1)
    await expect(weights.first()).toHaveAttribute('inputmode', 'decimal')
    await expect(reps.first()).toHaveAttribute('inputmode', 'numeric')
    await expect(reps.first()).toHaveValue('10')
    await weights.nth(0).fill('60')
    await reps.nth(0).fill('8')
    await bench.getByRole('button', { name: 'Add set' }).click()
    await expect(reps.nth(1)).toHaveValue('8')
    await weights.nth(1).fill('62.5')
    await bench.getByRole('button', { name: 'Add set' }).click()
    await expect(weights.nth(2)).toHaveValue('62.5')
    await exercise(page, 'Push-up').getByLabel('Notes').fill('Full range of motion')
    await expectTouchTarget(reps.first())
    await expectTouchTarget(bench.getByRole('button', { name: /Remove set 1/ }))
    // The compact set rows fit the screen without sideways scrolling.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)

    await page.getByRole('button', { name: 'Save routine' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Workouts' })).toBeVisible()
    await expect(page.getByText('Saved “Push Day”.')).toBeVisible()
    await expect(card(page, 'Push Day')).toContainText('2 exercises')
    const write = api.writes.at(-1)!
    expect(write.call).toBe('POST /api/users/me/workout-routines')
    const body = write.body as { name: string; exercises: { exerciseId: string; sets: { reps?: number; minReps?: number; weightKg?: number }[]; notes?: string }[] }
    expect(body.name).toBe('Push Day')
    expect(body.exercises.map((item) => item.exerciseId)).toEqual(['chest.barbell-bench-press', 'chest.push-up'])
    expect(body.exercises[0]!.sets.map((set) => set.weightKg)).toEqual([60, 62.5, 62.5])
    expect(body.exercises[0]!.sets.map((set) => set.reps)).toEqual([8, 8, 8])
    expect(body.exercises.flatMap((item) => item.sets).some((set) => 'minReps' in set)).toBe(false)
    expect(body.exercises[1]!.sets.every((set) => !('weightKg' in set))).toBe(true)
    expect(body.exercises[1]!.notes).toBe('Full range of motion')
    expect(api.unexpected).toEqual([])
  })

  test('a custom exercise created in the sheet is saved, selected and stays available for the next routine', async ({ page }) => {
    const api = await mockApi(page, ACCOUNTS.standard)
    await page.goto('/workouts/new')
    await page.getByLabel('Routine name').fill('Shoulders')
    await page.getByRole('button', { name: 'Add exercises' }).click()
    await sheet(page).getByRole('tab', { name: 'Create custom exercise' }).click()
    await sheet(page).getByLabel('Name').fill('Landmine Press')
    await sheet(page).getByLabel('Muscle group').selectOption('shoulders')
    await sheet(page).getByLabel('Loading', { exact: true }).selectOption('unilateral')
    await sheet(page).getByRole('button', { name: 'Create and select' }).click()
    await expect(sheet(page).getByRole('checkbox', { name: /Landmine Press/ })).toBeChecked()
    await sheet(page).getByRole('button', { name: 'Add (1)' }).click()
    await expect(exercise(page, 'Landmine Press').getByLabel('Weight (kg per side)').first()).toBeVisible()
    await page.getByRole('button', { name: 'Save routine' }).click()
    await expect(card(page, 'Shoulders')).toBeVisible()

    await page.getByRole('button', { name: 'Create Workout' }).click()
    await page.getByRole('button', { name: 'Add exercises' }).click()
    await sheet(page).getByLabel('Search exercises').fill('landmine')
    await expect(sheet(page).getByRole('checkbox', { name: /Landmine Press/ })).toBeVisible()
    expect(api.writes.map((write) => write.call)).toEqual(['POST /api/users/me/custom-exercises', 'POST /api/users/me/workout-routines'])
    expect(api.unexpected).toEqual([])
  })

  test('the card menu works with the keyboard: duplicate, edit and delete with confirmation', async ({ page }) => {
    const api = await mockApi(page, ACCOUNTS.routines)
    await page.goto('/workouts')
    const menu = card(page, 'Push Day').getByRole('button', { name: 'Actions for Push Day' })
    await expectTouchTarget(menu)
    await expectTouchTarget(card(page, 'Push Day').getByRole('button', { name: 'Start Workout: Push Day' }))
    await expect(card(page, 'Push Day').getByText('Last performed Nov 25, 2026')).toBeVisible()

    await menu.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('menuitem', { name: 'Edit' })).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(page.getByRole('menuitem', { name: 'Duplicate' })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(card(page, 'Push Day (copy)')).toBeVisible()
    await expect(menu).toBeFocused()

    await card(page, 'Push Day (copy)').getByRole('button', { name: 'Actions for Push Day (copy)' }).click()
    await page.getByRole('menuitem', { name: 'Delete' }).click()
    const confirm = page.getByRole('alertdialog', { name: 'Delete this routine?' })
    await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused()
    await confirm.getByRole('button', { name: 'Delete routine' }).click()
    await expect(card(page, 'Push Day (copy)')).toHaveCount(0)

    await menu.click()
    await page.getByRole('menuitem', { name: 'Edit' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Edit routine' })).toBeVisible()
    await expect(page.getByLabel('Routine name')).toHaveValue('Push Day')
    await page.getByLabel('Routine name').fill('Push Day A')
    await exercise(page, 'Flat Dumbbell Press').getByRole('button', { name: 'Move Flat Dumbbell Press up' }).click()
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(card(page, 'Push Day A')).toBeVisible()
    const put = api.writes.at(-1)!
    expect(put.call).toMatch(/^PUT \/api\/users\/me\/workout-routines\//)
    expect((put.body as { revision: number; exercises: { exerciseId: string }[] }).exercises.slice(0, 2).map((item) => item.exerciseId)).toEqual([
      'chest.flat-dumbbell-press',
      'chest.barbell-bench-press',
    ])
    expect(api.unexpected).toEqual([])
  })

  test('leaving with unsaved changes asks first; field errors appear before anything is sent', async ({ page }) => {
    const api = await mockApi(page, ACCOUNTS.routines)
    await page.goto('/workouts')
    await card(page, 'Legs').getByRole('button', { name: 'Actions for Legs' }).click()
    await page.getByRole('menuitem', { name: 'Edit' }).click()
    const set = exercise(page, 'Barbell Bench Press')
    await set.getByLabel('Reps', { exact: true }).first().fill('0')
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(set.getByText('Enter whole reps from 1 to 100.')).toBeVisible()
    await expect(set.getByLabel('Reps', { exact: true }).first()).toBeFocused()

    await page.getByRole('navigation', { name: 'Primary' }).first().getByRole('link', { name: 'Progress' }).click()
    const leave = page.getByRole('alertdialog', { name: 'Leave without saving?' })
    await expect(leave).toBeVisible()
    await leave.getByRole('button', { name: 'Keep editing' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Edit routine' })).toBeVisible()
    await page.getByRole('button', { name: 'Cancel' }).click()
    await page.getByRole('alertdialog', { name: 'Leave without saving?' }).getByRole('button', { name: 'Discard changes' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Workouts' })).toBeVisible()
    expect(api.writes).toEqual([])
  })
})

test.describe('accessibility (both themes)', () => {
  test('Workouts page with routines, and the open card menu', async ({ page }) => {
    await mockApi(page, ACCOUNTS.routines)
    await page.goto('/workouts')
    await expect(card(page, LONG_NAME)).toBeVisible()
    await axe(page)
    await card(page, 'Push Day').getByRole('button', { name: 'Actions for Push Day' }).click()
    await expect(page.getByRole('menu')).toBeVisible()
    await axe(page)
  })

  test('History tab and the empty state', async ({ page }) => {
    await mockApi(page, ACCOUNTS.standard)
    await page.goto('/workouts?tab=history')
    await expect(page.getByRole('heading', { name: 'No completed workouts yet' })).toBeVisible()
    await axe(page)
  })

  test('routine editor with exercises, and the Add Exercise sheet', async ({ page }) => {
    await mockApi(page, ACCOUNTS.routines)
    await page.goto('/workouts')
    await card(page, 'Push Day').getByRole('button', { name: 'Actions for Push Day' }).click()
    await page.getByRole('menuitem', { name: 'Edit' }).click()
    await expect(page.getByLabel('Routine name')).toHaveValue('Push Day')
    await axe(page)
    await page.getByRole('button', { name: 'Add exercises' }).click()
    await expect(sheet(page)).toBeVisible()
    await axe(page)
    await sheet(page).getByRole('button', { name: /^Back\s*10 exercises/ }).click()
    await expect(sheet(page).getByRole('checkbox').first()).toBeVisible()
    await axe(page)
  })
})
