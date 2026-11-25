import { expect, test, type Page } from '@playwright/test'
import { ACCOUNTS, CURRENT_PASSWORD, mockApi } from './support/mock-api'

/**
 * Profile photo, cover and account deletion in a real browser: native <dialog>, file picker, image
 * decoding, pointer and keyboard cropping, XHR upload progress. The API is mocked (stateful);
 * processing, storage and authorization are covered by the backend tests and the real-stack run.
 */
test.skip(({ colorScheme }) => colorScheme === 'dark', 'theme-independent behaviour')

const fixture = (name: string) => `e2e/fixtures/${name}`
const dialog = (page: Page) => page.getByRole('dialog')

async function imageLoaded(page: Page, selector: string) {
  await expect
    .poll(() => page.locator(selector).evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0), { timeout: 5000 })
    .toBe(true)
}

test('adds, replaces and removes the profile photo, also shown in the account menu', async ({ page }) => {
  const api = await mockApi(page, ACCOUNTS.standard)
  await page.goto('/profile')
  await expect(page.getByRole('img', { name: 'Profile picture of Alex Rivera', exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Add profile photo' }).click()
  await expect(dialog(page).getByRole('heading', { name: 'Profile photo' })).toBeVisible()
  await expect(dialog(page).getByRole('button', { name: 'Choose a photo' })).toBeFocused()
  await page.getByTestId('avatar-file-input').setInputFiles(fixture('portrait.jpg'))

  const frame = dialog(page).getByRole('group', { name: 'Position the profile photo' })
  await expect(frame).toBeVisible()
  const image = frame.locator('img')
  const startLeft = await image.evaluate((img) => img.style.left)
  // Keyboard: focus the frame, move right, zoom in.
  await frame.focus()
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('+')
  await expect.poll(() => image.evaluate((img) => img.style.left)).not.toBe(startLeft)
  // Pointer: drag the image.
  const box = (await frame.boundingBox())!
  const beforeDrag = await image.evaluate((img) => img.style.left)
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 - 40, box.y + box.height / 2, { steps: 4 })
  await page.mouse.up()
  await expect.poll(() => image.evaluate((img) => img.style.left)).not.toBe(beforeDrag)
  await expect(dialog(page).getByRole('slider', { name: 'Zoom' })).toHaveValue('1.1')

  await dialog(page).getByRole('button', { name: 'Save photo' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('status').filter({ hasText: 'Profile photo updated.' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Change profile photo' })).toBeFocused()
  const photo = page.getByRole('img', { name: 'Profile photo of Alex Rivera', exact: true })
  await expect(photo).toHaveAttribute('src', /^\/api\/users\/me\/images\/avatar\?v=/)
  await imageLoaded(page, 'img[alt="Profile photo of Alex Rivera"]')

  const upload = api.writes[0]!
  expect(upload.call).toBe('PUT /api/users/me/images/avatar')
  const sent = upload.body as { contentType: string; crop: Record<string, string> }
  expect(sent.contentType).toBe('image/jpeg')
  // 1200 × 900 in a square at zoom 1.1: 0.682 of the width and 0.909 of the height.
  expect(Number(sent.crop.w)).toBeCloseTo(0.6818, 3)
  expect(Number(sent.crop.h)).toBeCloseTo(0.9091, 3)

  // Shown in the account menu too, and after a reload.
  await page.reload()
  await imageLoaded(page, 'img[alt="Profile photo of Alex Rivera"]')
  await page.getByRole('button', { name: /Account menu for/ }).click()
  await expect(page.locator('[popover] img[alt="Alex Rivera"], [data-fallback-open] img[alt="Alex Rivera"]').first()).toBeVisible()
  await page.keyboard.press('Escape')

  // Replace.
  const firstUrl = await photo.getAttribute('src')
  await page.getByRole('button', { name: 'Change profile photo' }).click()
  await page.getByTestId('avatar-file-input').setInputFiles(fixture('square.png'))
  await dialog(page).getByRole('button', { name: 'Save photo' }).click()
  await expect(photo).not.toHaveAttribute('src', firstUrl!)
  expect((api.writes[1]!.body as { contentType: string }).contentType).toBe('image/png')

  // Remove: asks first; "Keep it" changes nothing.
  await page.getByRole('button', { name: 'Change profile photo' }).click()
  await dialog(page).getByRole('button', { name: 'Remove photo' }).click()
  const confirm = page.getByRole('alertdialog', { name: 'Remove your profile photo?' })
  await confirm.getByRole('button', { name: 'Keep it' }).click()
  expect(api.writes).toHaveLength(2)
  await dialog(page).getByRole('button', { name: 'Remove photo' }).click()
  await confirm.getByRole('button', { name: 'Remove photo' }).click()
  await expect(page.getByRole('img', { name: 'Profile picture of Alex Rivera', exact: true })).toBeVisible()
  await expect(page.getByRole('status').filter({ hasText: 'Profile photo removed.' })).toBeVisible()
  expect(api.writes.at(-1)).toEqual({ call: 'DELETE /api/users/me/images/avatar', body: undefined })
  expect(api.unexpected).toEqual([])
})

test('adds and removes a cover in a 3:1 frame, independent of the photo', async ({ page }) => {
  const api = await mockApi(page, ACCOUNTS.standard)
  await page.goto('/profile')
  await expect(page.getByTestId('profile-hero').locator('img')).toHaveCount(0)
  await page.getByRole('button', { name: 'Add cover' }).click()
  await page.getByTestId('cover-file-input').setInputFiles(fixture('landscape.webp'))
  const frame = dialog(page).getByRole('group', { name: 'Position the cover image' })
  const ratio = await frame.evaluate((element) => element.clientWidth / element.clientHeight)
  expect(ratio).toBeCloseTo(3, 1)
  await dialog(page).getByRole('button', { name: 'Save cover' }).click()
  await imageLoaded(page, '[data-testid="profile-hero"] img')
  await expect(page.getByRole('button', { name: 'Change cover' })).toBeVisible()
  await expect(page.getByRole('img', { name: 'Profile picture of Alex Rivera', exact: true })).toBeVisible()
  expect((api.writes[0]!.body as { contentType: string }).contentType).toBe('image/webp')

  await page.getByRole('button', { name: 'Change cover' }).click()
  await dialog(page).getByRole('button', { name: 'Remove cover' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove cover' }).click()
  await expect(page.getByTestId('profile-hero').locator('img')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Add cover' })).toBeVisible()
})

test('the cover banner is exactly 3:1 at every width, matching the crop frame', async ({ page }) => {
  await mockApi(page, ACCOUNTS.withImages)
  for (const width of [320, 390, 768, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/profile')
    const hero = page.getByTestId('profile-hero')
    await imageLoaded(page, '[data-testid="profile-hero"] img')
    const box = (await hero.boundingBox())!
    expect(box.width / box.height, `${width}px`).toBeCloseTo(3, 1)
    // The image fills the banner without letterboxing.
    const img = (await hero.locator('img').boundingBox())!
    expect(Math.round(img.width)).toBe(Math.round(box.width))
    expect(Math.round(img.height)).toBe(Math.round(box.height))
    // The edit control fits inside the banner, even at 320 px.
    const button = (await page.getByRole('button', { name: 'Change cover' }).boundingBox())!
    expect(button.y + button.height).toBeLessThanOrEqual(box.y + box.height)
    expect(button.x).toBeGreaterThanOrEqual(box.x)
  }
  // The crop frame has the same shape.
  await page.getByRole('button', { name: 'Change cover' }).click()
  await page.getByTestId('cover-file-input').setInputFiles(fixture('landscape.webp'))
  const frame = page.getByRole('dialog').getByRole('group', { name: 'Position the cover image' })
  expect(await frame.evaluate((element) => element.clientWidth / element.clientHeight)).toBeCloseTo(3, 1)
})

test('explains unusable files before uploading anything', async ({ page }) => {
  const api = await mockApi(page, ACCOUNTS.standard)
  await page.goto('/profile')
  await page.getByRole('button', { name: 'Add profile photo' }).click()
  const input = page.getByTestId('avatar-file-input')

  await input.setInputFiles({ name: 'animation.gif', mimeType: 'image/gif', buffer: Buffer.from('GIF89a') })
  await expect(dialog(page).getByRole('alert')).toContainText('Choose a JPG, PNG or WebP image.')
  await input.setInputFiles({ name: 'huge.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(10 * 1024 * 1024 + 1) })
  await expect(dialog(page).getByRole('alert')).toContainText('Choose an image smaller than 10 MB.')
  await input.setInputFiles(fixture('not-an-image.png'))
  await expect(dialog(page).getByRole('alert')).toContainText('couldn’t be opened')
  await input.setInputFiles(fixture('too-small.png'))
  await expect(dialog(page).getByRole('alert')).toContainText('at least 128 × 128 pixels')
  expect(api.writes).toEqual([])
})

test('shows upload progress, and keeps the crop when the upload fails', async ({ page }) => {
  await mockApi(page, ACCOUNTS.standard)
  let attempt = 0
  // Registered after the mock, so it answers first: a storage outage, then a slow success.
  await page.route('**/api/users/me/images/avatar?*', async (route) => {
    attempt += 1
    if (attempt === 1) {
      return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'IMAGE_STORAGE_UNAVAILABLE', message: 'x' } }) })
    }
    await new Promise((resolve) => setTimeout(resolve, 700))
    return route.fallback()
  })
  await page.goto('/profile')
  await page.getByRole('button', { name: 'Add profile photo' }).click()
  await page.getByTestId('avatar-file-input').setInputFiles(fixture('portrait.jpg'))
  await dialog(page).getByRole('button', { name: 'Save photo' }).click()
  await expect(dialog(page).getByRole('alert')).toContainText('Photos can’t be saved right now.')
  await expect(dialog(page).getByRole('group', { name: 'Position the profile photo' })).toBeVisible()

  await dialog(page).getByRole('button', { name: 'Save photo' }).click()
  await expect(dialog(page).getByRole('progressbar')).toBeVisible()
  await expect(dialog(page).getByRole('button', { name: 'Cancel upload' })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('img', { name: 'Profile photo of Alex Rivera', exact: true })).toBeVisible()
})

test('deletes the account only with the password, then shows the login page', async ({ page }) => {
  const api = await mockApi(page, ACCOUNTS.history)
  await page.goto('/profile')
  const security = page.getByRole('region', { name: 'Security' })
  await security.getByRole('button', { name: 'Delete account' }).click()
  const confirm = page.getByRole('alertdialog', { name: 'Delete your account?' })
  await expect(confirm.getByLabel('Password')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(confirm).toBeHidden()
  await expect(security.getByRole('button', { name: 'Delete account' })).toBeFocused()
  expect(api.writes).toEqual([])

  await security.getByRole('button', { name: 'Delete account' }).click()
  await confirm.getByLabel('Password').fill('not my password')
  await page.keyboard.press('Enter')
  await expect(confirm.getByText('Your password is incorrect.')).toBeVisible()
  await expect(confirm.getByLabel('Password')).toBeFocused()

  await confirm.getByLabel('Password').fill(CURRENT_PASSWORD)
  await confirm.getByRole('button', { name: 'Delete my account' }).click()
  await expect(page).toHaveURL(/\/login/)
  await expect(page.getByText('Your account and all its data were deleted.')).toBeVisible()
  expect(api.writes.at(-1)).toEqual({ call: 'DELETE /api/users/me', body: { password: CURRENT_PASSWORD } })
  expect(api.account()).toBeNull()
})
