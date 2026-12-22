import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { comparisonAnswers } from './support/comparison-fixtures'
import { ACCOUNTS, completedWorkout, mockApi, sampleRoutine, startedSession, type MockAccount } from './support/mock-api'

/**
 * Keyboard focus is never hidden behind the sticky header, the bottom navigation or a sticky action
 * bar (WCAG 2.4.11 Focus Not Obscured), in both directions (Tab from the top, Shift+Tab from the
 * bottom), on long pages that scroll under them; every stop shows a focus ring. Accessibility is also
 * checked at several scroll positions on the longest page.
 */
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
const NOW = new Date('2026-11-26T12:00:00.000Z')
const STARTED = '2026-11-25T10:00:00.000Z'
const routine = sampleRoutine('Push Day', 6)
const account = (): MockAccount => ({
  ...ACCOUNTS.standard,
  routines: [routine],
  completedSessions: [completedWorkout(routine, STARTED)],
  activeSession: startedSession(routine, '2026-11-26T11:30:00.000Z'),
  exerciseComparison: comparisonAnswers,
})

interface Stop {
  name: string
  tag: string
  covered: number
  ring: boolean
}

/** Moves focus with `key` until it comes back to an element seen before; returns every stop. */
async function walk(page: Page, key: 'Tab' | 'Shift+Tab'): Promise<Stop[]> {
  await page.evaluate((fromTop) => {
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    for (const element of document.querySelectorAll<HTMLElement>('[data-focus-walk]')) delete element.dataset.focusWalk
    window.scrollTo(0, fromTop ? 0 : document.documentElement.scrollHeight)
  }, key === 'Tab')
  const stops: Stop[] = []
  for (let index = 0; index < 400; index++) {
    await page.keyboard.press(key)
    const stop = await page.evaluate(() => {
      const focused = document.activeElement as HTMLElement | null
      if (!focused || focused === document.body) return null
      if (focused.dataset.focusWalk) return 'seen'
      focused.dataset.focusWalk = '1'
      // A visually hidden input (theme switch) shows its focus on its label.
      const tiny = focused.getBoundingClientRect().width <= 1
      const shown = (tiny ? focused.closest('label') : null) ?? focused
      const rect = shown.getBoundingClientRect()
      const dx = rect.width / 4
      const dy = rect.height / 4
      const points = [
        [rect.left + rect.width / 2, rect.top + rect.height / 2],
        [rect.left + dx, rect.top + dy],
        [rect.right - dx, rect.top + dy],
        [rect.left + dx, rect.bottom - dy],
        [rect.right - dx, rect.bottom - dy],
      ]
      const covered = points.filter(([x, y]) => {
        if (y! < 0 || y! > window.innerHeight) return true
        const top = document.elementFromPoint(x!, y!)
        return !top || !(shown.contains(top) || top.contains(shown))
      }).length
      const ringed = (node: Element) => {
        const style = getComputedStyle(node)
        return (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0) || style.boxShadow !== 'none'
      }
      const name = (focused.getAttribute('aria-label') ?? focused.textContent ?? focused.tagName).trim().replace(/\s+/g, ' ').slice(0, 40) || focused.tagName
      // A focusable container taller than most of the screen (a tab panel) can't fit: some of it in view is enough.
      const tall = rect.height > window.innerHeight * 0.6
      return { name, tag: tall ? 'TALL' : focused.tagName, covered, ring: ringed(shown) || [...shown.querySelectorAll('*')].some(ringed) }
    })
    if (stop === 'seen') break
    if (stop) stops.push(stop)
  }
  return stops
}

async function expectFocusAlwaysVisible(page: Page) {
  for (const key of ['Tab', 'Shift+Tab'] as const) {
    const stops = await walk(page, key)
    expect(stops.length, `${key}: focus stops`).toBeGreaterThan(5)
    // Partly under a bar is allowed by 2.4.11; entirely hidden is not. Ours: not even half hidden, except a
    // text area, which the browser scrolls only as far as its caret line (it must not be entirely hidden).
    expect(stops.filter((stop) => stop.covered >= (stop.tag === 'TEXTAREA' || stop.tag === 'TALL' ? 5 : 3)).map((stop) => `${stop.name} (${stop.covered}/5)`), `${key}: focus hidden`).toEqual([])
    expect(stops.filter((stop) => !stop.ring).map((stop) => stop.name), `${key}: no focus ring`).toEqual([])
  }
}

test.describe('keyboard focus', () => {
  test.skip(({ colorScheme }) => colorScheme === 'dark', 'layout-only: the same in both themes')

  test.beforeEach(async ({ page }) => {
    await page.clock.install({ time: NOW })
    await mockApi(page, account())
  })

  test('editing a finished workout: focus stays clear of the header, the action bar and the navigation', async ({ page }) => {
    await page.goto('/workouts?tab=history')
    await page.getByRole('list', { name: 'Completed workouts' }).getByRole('article').first().getByRole('link').click()
    await page.getByRole('button', { name: 'Edit workout' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Edit workout' })).toBeVisible()
    await expect(page.getByRole('list', { name: 'Sets of Barbell Back Squat' }).getByRole('listitem')).toHaveCount(3)
    // Long enough to scroll under the sticky parts.
    expect(await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight * 1.5)).toBe(true)
    await expectFocusAlwaysVisible(page)
  })

  test('workout details, the active workout and the routine editor', async ({ page }) => {
    await page.goto('/workouts?tab=history')
    await page.getByRole('list', { name: 'Completed workouts' }).getByRole('article').first().getByRole('link').click()
    await expect(page.getByRole('heading', { level: 1, name: 'Push Day' })).toBeVisible()
    await expectFocusAlwaysVisible(page)

    await page.goto('/workouts/session')
    await expect(page.getByRole('heading', { level: 1, name: 'Push Day' })).toBeVisible()
    await expectFocusAlwaysVisible(page)

    await page.goto(`/workouts/${routine.id}/edit`)
    await expect(page.getByLabel('Routine name')).toHaveValue('Push Day')
    await expectFocusAlwaysVisible(page)
  })

  test('exercise progress (FIT-56): six workout columns, the sticky metric column never covers a focused date', async ({ page }) => {
    await page.goto('/progress?workouts=6')
    await expect(page.getByRole('heading', { name: 'Workout by workout' })).toBeVisible()
    await expectFocusAlwaysVisible(page)
  })
})

test('the finished-workout editor is accessible at every scroll position', async ({ page }) => {
  await page.clock.install({ time: NOW })
  await mockApi(page, account())
  await page.goto('/workouts?tab=history')
  await page.getByRole('list', { name: 'Completed workouts' }).getByRole('article').first().getByRole('link').click()
  await page.getByRole('button', { name: 'Edit workout' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Edit workout' })).toBeVisible()
  const height = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)
  for (const share of [0, 0.25, 0.5, 0.75, 1]) {
    await page.evaluate((y) => window.scrollTo(0, y), Math.round(height * share))
    const results = await new AxeBuilder({ page }).withTags(WCAG).analyze()
    // Only "partially obscured" target-size findings are expected off the top: a control scrolled under the
    // sticky header or action bar comes clear by scrolling, and by focus (tested above). Anything else fails.
    const findings = results.violations.flatMap((violation) =>
      violation.nodes
        .filter((node) => !(share > 0 && violation.id === 'target-size' && node.any.some((check) => /partially obscured/.test(check.message))))
        .map((node) => `${Math.round(share * 100)}% ${violation.id}: ${node.target.join(' ')}`),
    )
    expect(findings).toEqual([])
  }
})
