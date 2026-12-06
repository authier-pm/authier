import { expect, test } from '@playwright/test'

test.use({
  channel: 'chromium',
  colorScheme: 'light',
  viewport: { width: 720, height: 480 }
})

test.beforeEach(async ({ page }) => {
  // Open the extension overlay's closed shadow root in the preview only.
  await page.addInitScript(() => {
    const attachShadow = Element.prototype.attachShadow
    Element.prototype.attachShadow = function (options) {
      return attachShadow.call(this, { ...options, mode: 'open' })
    }
  })
})

test('fills the marked text input as soon as the signup form loads', async ({
  page
}) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/?scenario=tiktok-signup')

  const email = page.getByLabel('Email address')
  const password = page.getByLabel('Password', { exact: true })
  const signUp = page.getByRole('button', { name: 'Sign up' })
  await expect(password).toHaveAttribute('type', 'text')
  await expect(password).toHaveAttribute('autocomplete', 'new-password')
  await expect(password).toHaveValue(/^\S{12}$/)
  await expect(email).toHaveValue('')
  await expect(signUp).toBeDisabled()
  await expect(
    page.getByRole('dialog', { name: 'Save login to Authier' })
  ).toBeHidden()
  await page.screenshot({
    path: '../docs/screenshots/tiktok-signup-autofill.png'
  })

  // The submit control reads React state, so this also verifies the input event.
  await email.fill('signup@example.test')
  await expect(signUp).toBeEnabled()
  expect(errors).toEqual([])
})

test('offers to save the generated password before signup submits', async ({
  page
}) => {
  await page.setViewportSize({ width: 1280, height: 480 })
  await page.goto('/?scenario=tiktok-signup')

  const email = page.getByLabel('Email address')
  const password = page.getByLabel('Password', { exact: true })
  const dialog = page.getByRole('dialog', { name: 'Save login to Authier' })
  await expect(password).toHaveValue(/^\S{12}$/)
  const generated = await password.inputValue()

  await email.fill('signup@example.test')
  await email.press('Tab')
  await expect(dialog.getByText('signup@example.test')).toBeVisible()
  await page.getByRole('heading', { name: 'TikTok Ads signup preview' }).click()
  await page.screenshot({
    path: '../docs/screenshots/tiktok-signup-save-prompt.png',
    clip: { x: 376, y: 0, width: 904, height: 420 }
  })

  await email.fill('updated@example.test')
  await email.press('Tab')
  await expect(dialog.getByText('updated@example.test')).toBeVisible()
  await dialog.getByRole('button', { name: 'Show password' }).click()
  await expect(dialog.getByText(generated, { exact: true })).toBeVisible()

  await email.fill('')
  await email.press('Tab')
  await expect(dialog).toBeHidden()
})

for (const nativeSubmit of [true, false]) {
  test(`captures the untouched password on ${nativeSubmit ? 'native' : 'scripted'} signup submission`, async ({
    page
  }) => {
    const query = nativeSubmit ? '&native-submit=1' : ''
    await page.goto(`/?scenario=tiktok-signup${query}`)

    const password = page.getByLabel('Password', { exact: true })
    await expect(password).toHaveValue(/^\S{12}$/)
    await page.getByLabel('Email address').fill('signup@example.test')
    const dialog = page.getByRole('dialog', { name: 'Save login to Authier' })
    await expect(dialog).toBeHidden()

    // Keep focus on the email field to exercise submission without a blur.
    if (nativeSubmit) {
      await page.locator('form').evaluate((form) => form.requestSubmit())
    } else {
      await page
        .locator('form button')
        .evaluate((button: HTMLButtonElement) => button.click())
    }
    await expect(dialog.getByText('signup@example.test')).toBeVisible()
  })
}
