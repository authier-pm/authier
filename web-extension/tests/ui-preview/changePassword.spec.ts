import { expect, test } from '@playwright/test'

test.use({
  channel: 'chromium',
  colorScheme: 'light',
  viewport: { width: 1280, height: 640 }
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

test('matches existing account by current password, ignores later current-password edits, survives full navigation, and updates in place', async ({
  page
}) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))

  await page.goto('/?scenario=change-password')

  const currentInput = page.getByLabel('Current password')
  const newInput = page.getByLabel('New password', { exact: true })
  const confirmInput = page.getByLabel('Confirm new password')

  await expect(currentInput).toHaveValue('')
  await expect(newInput).toHaveValue('')

  // Type new password first, then fill current password last to prove capture
  // keeps current vs new strictly separated.
  await newInput.fill('RotatedWork#2026!')
  await confirmInput.fill('RotatedWork#2026!')
  await currentInput.fill('old-work-password')

  // Native GET form submission triggers a real full-page navigation to step=done.
  await page.getByRole('button', { name: 'Update password' }).click()
  await page.waitForURL(/scenario=change-password&step=done/)

  await expect(
    page.getByRole('heading', { name: 'Your password has been changed' })
  ).toBeVisible()

  const dialog = page.getByRole('dialog', { name: 'Update login in Authier' })
  await expect(dialog).toBeVisible()
  await expect(
    dialog.getByRole('heading', { name: 'Update password?' })
  ).toBeVisible()

  const accountSelect = dialog.getByLabel('Account to update')
  await expect(accountSelect).toHaveValue('preview-work-login')

  await dialog.getByRole('button', { name: 'Show password' }).click()
  await expect(
    dialog.getByText('RotatedWork#2026!', { exact: true })
  ).toBeVisible()

  await page.screenshot({
    path: '../docs/screenshots/change-password-update-prompt.png'
  })

  await dialog.getByRole('button', { name: 'Update', exact: true }).click()
  await expect(dialog).toBeHidden()

  const updated = await page.evaluate(() =>
    JSON.parse(
      sessionStorage.getItem('preview-updated-login-credentials') ?? '[]'
    )
  )
  const created = await page.evaluate(() =>
    JSON.parse(
      sessionStorage.getItem('preview-saved-login-credentials') ?? '[]'
    )
  )
  expect(updated).toEqual([
    expect.objectContaining({
      secretId: 'preview-work-login',
      username: 'work@example.test',
      password: 'RotatedWork#2026!',
      openInVault: false
    })
  ])
  expect(created).toEqual([])

  // Reloading after completing the update does not re-open the prompt.
  await page.reload()
  await expect(dialog).toBeHidden()
  expect(errors).toEqual([])
})

test('lets users pick which saved account to update on reset-password forms or save as new', async ({
  page
}) => {
  await page.goto('/?scenario=change-password&reset=1')

  await page.getByLabel('New password', { exact: true }).fill('ResetPass#2026!')
  await page.getByLabel('Confirm new password').fill('ResetPass#2026!')
  await page.getByRole('button', { name: 'Update password' }).click()
  await page.waitForURL(/step=done/)

  const dialog = page.getByRole('dialog', { name: 'Update login in Authier' })
  await expect(dialog).toBeVisible()
  await expect(
    dialog.getByText(
      'Choose which saved login to update in your Authier vault.'
    )
  ).toBeVisible()

  const accountSelect = dialog.getByLabel('Account to update')
  await expect(accountSelect).toHaveValue('preview-personal-login')
  await accountSelect.selectOption('preview-work-login')

  await dialog.getByRole('button', { name: 'Save as new' }).click()
  await expect(dialog).toBeHidden()

  const created = await page.evaluate(() =>
    JSON.parse(
      sessionStorage.getItem('preview-saved-login-credentials') ?? '[]'
    )
  )
  expect(created).toEqual([
    expect.objectContaining({
      username: 'work@example.test',
      password: 'ResetPass#2026!'
    })
  ])
})

test('keeps the update prompt open with an error message when saving fails', async ({
  page
}) => {
  await page.goto('/?scenario=change-password&update-error=1')

  await page.getByLabel('Current password').fill('old-personal-password')
  await page
    .getByLabel('New password', { exact: true })
    .fill('OfflineNew#2026!')
  await page.getByLabel('Confirm new password').fill('OfflineNew#2026!')
  await page.getByRole('button', { name: 'Update password' }).click()
  await page.waitForURL(/step=done/)

  const dialog = page.getByRole('dialog', { name: 'Update login in Authier' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Update', exact: true }).click()

  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('alert')).toContainText('Vault sync is offline')
})
