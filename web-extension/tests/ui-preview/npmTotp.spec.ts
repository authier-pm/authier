import { expect, test } from '@playwright/test'

test.use({ channel: 'chromium', viewport: { width: 1000, height: 600 } })

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-01T12:00:30Z'))
})

test('fills the npm code field and remembers the selected input', async ({
  page
}) => {
  await page.goto('/?scenario=npm-totp')
  const input = page.getByLabel('One-time password')
  const background = await input.evaluate(
    (element) => getComputedStyle(element).backgroundColor
  )
  await page.getByRole('button', { name: /Fill TOTP into input/ }).click()
  await expect(input).toHaveValue('')
  await input.click()
  await expect(input).toHaveValue('058114')
  await expect(input).toHaveAttribute('value', '058114')
  await expect(input).toHaveCSS('background-color', background)
  await expect(page.getByRole('status')).toBeEmpty()
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('preview-totp-input')))
    .toBe(
      JSON.stringify({
        domPath: '[autocomplete="one-time-code"]',
        domOrdinal: 0,
        kind: 'TOTP',
        url: page.url()
      })
    )
  await page.screenshot({
    path: '../docs/screenshots/npm-totp-filled.png',
    animations: 'disabled'
  })
})

test('fills the npm code field when saving the selector fails', async ({
  page
}) => {
  const errors: Error[] = []
  page.on('pageerror', (error) => errors.push(error))
  await page.goto('/?scenario=npm-totp&save-error=1')
  const input = page.getByLabel('One-time password')
  await page.getByRole('button', { name: /Fill TOTP into input/ }).click()
  await input.dispatchEvent('click')
  await expect(input).toHaveValue('')
  await input.click()
  await expect(input).toHaveValue('058114')
  await expect(page.getByText('Autofilled 2FA code')).toBeVisible()
  expect(errors).toEqual([])
})
