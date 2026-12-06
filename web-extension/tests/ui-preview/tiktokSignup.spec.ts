import { expect, test } from '@playwright/test'

test.use({
  channel: 'chromium',
  colorScheme: 'light',
  viewport: { width: 720, height: 480 }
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
  await page.screenshot({
    path: '../docs/screenshots/tiktok-signup-autofill.png'
  })

  // The submit control reads React state, so this also verifies the input event.
  await email.fill('signup@example.test')
  await expect(signUp).toBeEnabled()
  expect(errors).toEqual([])
})
