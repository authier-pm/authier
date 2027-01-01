import { describe, expect, it } from 'vitest'
import { EncryptedSecretType } from '@shared/generated/graphqlBaseTypes'
import type { ILoginSecret } from '@src/util/useDeviceState'
import { PasswordFormKind } from './classifyPasswordForm'
import { matchExistingLoginCredentials } from './matchExistingCredential'

const makeLogin = (
  id: string,
  username: string,
  password: string,
  label = `${username} | example.com`
): ILoginSecret => ({
  id,
  kind: EncryptedSecretType.LOGIN_CREDENTIALS,
  encrypted: `cipher-${id}`,
  createdAt: '2026-01-01T00:00:00.000Z',
  loginCredentials: {
    username,
    password,
    url: 'example.com',
    label,
    iconUrl: null
  }
})

describe('matchExistingLoginCredentials', () => {
  const personal = makeLogin(
    'secret-personal',
    'personal@example.com',
    'old-personal-pw'
  )
  const work = makeLogin('secret-work', 'work@example.com', 'old-work-pw')
  const admin = makeLogin('secret-admin', 'admin@example.com', 'old-admin-pw')

  it('creates a new login when there are no saved logins for the host', () => {
    const plan = matchExistingLoginCredentials([], {
      username: 'new@example.com',
      usernameFromInput: true,
      password: 'fresh-password'
    })
    expect(plan).toEqual({
      action: 'create',
      username: 'new@example.com',
      password: 'fresh-password',
      currentPassword: undefined
    })
  })

  it('updates an existing login matched by username when the password changed', () => {
    const plan = matchExistingLoginCredentials([personal, work], {
      username: 'WORK@example.com ',
      usernameFromInput: true,
      password: 'new-work-password',
      formKind: PasswordFormKind.LOGIN
    })
    expect(plan).toMatchObject({
      action: 'update',
      matchedSecret: work,
      matchReason: 'username',
      username: 'work@example.com',
      password: 'new-work-password'
    })
  })

  it('skips prompting when username and password match an existing credential', () => {
    const plan = matchExistingLoginCredentials([personal, work], {
      username: 'work@example.com',
      usernameFromInput: true,
      password: 'old-work-pw',
      formKind: PasswordFormKind.LOGIN
    })
    expect(plan).toEqual({ action: 'none' })
  })

  it('matches the exact account chosen via picker on a username-less change-password form', () => {
    const plan = matchExistingLoginCredentials([personal, work, admin], {
      username: null,
      password: 'rotated-admin-pw',
      currentPassword: 'old-admin-pw',
      formKind: PasswordFormKind.CHANGE_PASSWORD,
      autofilledSecretId: admin.id
    })
    expect(plan).toMatchObject({
      action: 'update',
      matchedSecret: admin,
      candidateSecrets: [admin, personal, work],
      matchReason: 'autofilled',
      username: 'admin@example.com',
      password: 'rotated-admin-pw'
    })
  })

  it('matches by captured currentPassword when no username field exists', () => {
    const plan = matchExistingLoginCredentials([personal, work, admin], {
      username: null,
      password: 'brand-new-work-pw',
      currentPassword: 'old-work-pw',
      formKind: PasswordFormKind.CHANGE_PASSWORD
    })
    expect(plan).toMatchObject({
      action: 'update',
      matchedSecret: work,
      matchReason: 'current-password',
      username: 'work@example.com',
      password: 'brand-new-work-pw'
    })
  })

  it('prefers autofilled secret ID and currentPassword over a scraped page email matching another saved account', () => {
    const byAutofilled = matchExistingLoginCredentials([personal, work], {
      username: 'personal@example.com',
      usernameFromInput: false,
      password: 'brand-new-work-pw',
      currentPassword: 'old-work-pw',
      formKind: PasswordFormKind.CHANGE_PASSWORD,
      autofilledSecretId: work.id
    })
    expect(byAutofilled).toMatchObject({
      action: 'update',
      matchedSecret: work,
      matchReason: 'autofilled',
      username: 'work@example.com'
    })

    const byCurrentPassword = matchExistingLoginCredentials([personal, work], {
      username: 'personal@example.com',
      usernameFromInput: false,
      password: 'brand-new-work-pw',
      currentPassword: 'old-work-pw',
      formKind: PasswordFormKind.CHANGE_PASSWORD
    })
    expect(byCurrentPassword).toMatchObject({
      action: 'update',
      matchedSecret: work,
      matchReason: 'current-password',
      username: 'work@example.com'
    })
  })

  it('still uses a scraped page email as a fallback hint when no stronger credential signal exists', () => {
    const plan = matchExistingLoginCredentials([personal, work], {
      username: 'work@example.com',
      usernameFromInput: false,
      password: 'reset-work-pw',
      formKind: PasswordFormKind.CHANGE_PASSWORD
    })
    expect(plan).toMatchObject({
      action: 'update',
      matchedSecret: work,
      matchReason: 'username',
      username: 'work@example.com'
    })
  })

  it('still matches by currentPassword when an unrelated page email was scraped from body text', () => {
    const plan = matchExistingLoginCredentials([personal, work], {
      username: 'support@otherdomain.org',
      usernameFromInput: false,
      password: 'brand-new-work-pw',
      currentPassword: 'old-work-pw',
      formKind: PasswordFormKind.CHANGE_PASSWORD
    })
    expect(plan).toMatchObject({
      action: 'update',
      matchedSecret: work,
      matchReason: 'current-password',
      username: 'work@example.com'
    })
  })

  it('offers candidate selection when multiple saved accounts share the same currentPassword', () => {
    const reused = makeLogin('secret-reused', 'alt@example.com', 'old-work-pw')
    const plan = matchExistingLoginCredentials([personal, work, reused], {
      username: null,
      password: 'new-unique-pw',
      currentPassword: 'old-work-pw',
      formKind: PasswordFormKind.CHANGE_PASSWORD
    })
    expect(plan).toMatchObject({
      action: 'update',
      matchedSecret: work,
      candidateSecrets: [work, reused, personal],
      matchReason: 'host-candidates'
    })
  })

  it('skips when currentPassword equals the new password', () => {
    const plan = matchExistingLoginCredentials([personal, work], {
      username: null,
      password: 'old-work-pw',
      currentPassword: 'old-work-pw',
      formKind: PasswordFormKind.CHANGE_PASSWORD
    })
    expect(plan).toEqual({ action: 'none' })
  })

  it('updates the lone host credential on a reset-password page with no username or current password', () => {
    const plan = matchExistingLoginCredentials([personal], {
      username: null,
      password: 'reset-password-2026',
      formKind: PasswordFormKind.CHANGE_PASSWORD
    })
    expect(plan).toMatchObject({
      action: 'update',
      matchedSecret: personal,
      matchReason: 'single-host-login',
      username: 'personal@example.com'
    })
  })

  it('offers all host logins as candidates on a reset-password page with multiple saved accounts', () => {
    const plan = matchExistingLoginCredentials([personal, work], {
      username: null,
      password: 'reset-password-2026',
      formKind: PasswordFormKind.CHANGE_PASSWORD
    })
    expect(plan).toMatchObject({
      action: 'update',
      matchedSecret: personal,
      candidateSecrets: [personal, work],
      matchReason: 'host-candidates'
    })
  })

  it('creates a new login on signup or login with a brand-new username even when another account exists', () => {
    const signupPlan = matchExistingLoginCredentials([personal], {
      username: 'second@example.com',
      usernameFromInput: true,
      password: 'second-password',
      formKind: PasswordFormKind.SIGNUP
    })
    expect(signupPlan).toMatchObject({
      action: 'create',
      username: 'second@example.com',
      password: 'second-password'
    })

    const loginPlan = matchExistingLoginCredentials([personal], {
      username: 'second@example.com',
      usernameFromInput: true,
      password: 'second-password',
      formKind: PasswordFormKind.LOGIN
    })
    expect(loginPlan).toMatchObject({
      action: 'create',
      username: 'second@example.com',
      password: 'second-password'
    })
  })
})
