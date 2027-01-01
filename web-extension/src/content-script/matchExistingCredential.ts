import type { ILoginSecret } from '@src/util/useDeviceState'
import { PasswordFormKind } from './classifyPasswordForm'

export type CredentialPromptMode = 'create' | 'update'

export type CredentialMatchReason =
  | 'autofilled'
  | 'username'
  | 'current-password'
  | 'single-host-login'
  | 'host-candidates'

export interface CredentialCaptureForMatching {
  username: string | null
  usernameFromInput?: boolean
  password: string
  currentPassword?: string
  formKind?: PasswordFormKind
  autofilledSecretId?: string | null
}

export type MatchedCredentialPlan =
  | { action: 'none' }
  | {
      action: 'create'
      username: string | null
      password: string
      currentPassword?: string
    }
  | {
      action: 'update'
      matchedSecret: ILoginSecret
      candidateSecrets: ILoginSecret[]
      matchReason: CredentialMatchReason
      username: string
      password: string
      currentPassword?: string
    }

const normalizeUsername = (value: string) => value.trim().toLowerCase()

const orderCandidates = (
  primary: ILoginSecret,
  preferred: readonly ILoginSecret[],
  all: readonly ILoginSecret[]
): ILoginSecret[] => {
  const seen = new Set<string>([primary.id])
  const ordered: ILoginSecret[] = [primary]
  for (const list of [preferred, all]) {
    for (const secret of list) {
      if (seen.has(secret.id)) continue
      seen.add(secret.id)
      ordered.push(secret)
    }
  }
  return ordered
}

const buildUpdatePlan = ({
  matchedSecret,
  preferred,
  existingLogins,
  matchReason,
  password,
  currentPassword
}: {
  matchedSecret: ILoginSecret
  preferred: readonly ILoginSecret[]
  existingLogins: readonly ILoginSecret[]
  matchReason: CredentialMatchReason
  password: string
  currentPassword?: string
}): MatchedCredentialPlan => ({
  action: 'update',
  matchedSecret,
  candidateSecrets: orderCandidates(matchedSecret, preferred, existingLogins),
  matchReason,
  username: matchedSecret.loginCredentials.username,
  password,
  currentPassword
})

/**
 * Matches a captured password submission against the host's saved logins to
 * decide whether to skip (unchanged), update an existing credential in-place,
 * or save a new login.
 */
export const matchExistingLoginCredentials = (
  existingLogins: readonly ILoginSecret[],
  capture: CredentialCaptureForMatching
): MatchedCredentialPlan => {
  if (!capture.password) {
    return { action: 'none' }
  }

  const trimmedUsername = capture.username?.trim() || null
  const normalizedUsername = trimmedUsername
    ? normalizeUsername(trimmedUsername)
    : null

  if (existingLogins.length === 0) {
    return {
      action: 'create',
      username: trimmedUsername,
      password: capture.password,
      currentPassword: capture.currentPassword
    }
  }

  const matchByUsername = (
    targetNormalizedUsername: string
  ): MatchedCredentialPlan | null => {
    const usernameMatches = existingLogins.filter(
      (secret) =>
        normalizeUsername(secret.loginCredentials.username) ===
        targetNormalizedUsername
    )
    if (usernameMatches.length === 0) {
      return null
    }
    const alreadySaved = usernameMatches.some(
      (secret) => secret.loginCredentials.password === capture.password
    )
    if (alreadySaved) {
      return { action: 'none' }
    }
    const best =
      usernameMatches.find(
        (secret) => secret.id === capture.autofilledSecretId
      ) ??
      (capture.currentPassword
        ? usernameMatches.find(
            (secret) =>
              secret.loginCredentials.password === capture.currentPassword
          )
        : undefined) ??
      usernameMatches[0]

    return buildUpdatePlan({
      matchedSecret: best,
      preferred: usernameMatches,
      existingLogins,
      matchReason: 'username',
      password: capture.password,
      currentPassword: capture.currentPassword
    })
  }

  // 1. Explicit username captured from a form input takes highest precedence.
  if (normalizedUsername && capture.usernameFromInput === true) {
    const explicitUsernameMatch = matchByUsername(normalizedUsername)
    if (explicitUsernameMatch) {
      return explicitUsernameMatch
    }
  }

  const isDistinctAccountAttempt =
    capture.formKind === PasswordFormKind.SIGNUP ||
    (capture.formKind === PasswordFormKind.LOGIN &&
      Boolean(capture.usernameFromInput))

  // 2. Credential explicitly autofilled on this page (e.g. via picker on current password).
  if (capture.autofilledSecretId && !isDistinctAccountAttempt) {
    const autofilled = existingLogins.find(
      (secret) => secret.id === capture.autofilledSecretId
    )
    if (autofilled) {
      if (autofilled.loginCredentials.password === capture.password) {
        return { action: 'none' }
      }
      return buildUpdatePlan({
        matchedSecret: autofilled,
        preferred: [autofilled],
        existingLogins,
        matchReason: 'autofilled',
        password: capture.password,
        currentPassword: capture.currentPassword
      })
    }
  }

  // 3. Captured current password uniquely (or narrowly) identifies the vault entry.
  if (capture.currentPassword && !isDistinctAccountAttempt) {
    const currentPasswordMatches = existingLogins.filter(
      (secret) => secret.loginCredentials.password === capture.currentPassword
    )
    if (currentPasswordMatches.length > 0) {
      if (capture.currentPassword === capture.password) {
        return { action: 'none' }
      }
      const best = currentPasswordMatches[0]
      const matchReason: CredentialMatchReason =
        currentPasswordMatches.length === 1
          ? 'current-password'
          : 'host-candidates'
      return buildUpdatePlan({
        matchedSecret: best,
        preferred: currentPasswordMatches,
        existingLogins,
        matchReason,
        password: capture.password,
        currentPassword: capture.currentPassword
      })
    }
  }

  // 4. Fallback username hint (e.g. scraped visible page email or restored modal)
  // when stronger explicit evidence did not identify another credential.
  if (normalizedUsername && capture.usernameFromInput !== true) {
    const fallbackUsernameMatch = matchByUsername(normalizedUsername)
    if (fallbackUsernameMatch) {
      return fallbackUsernameMatch
    }
  }

  // 4. Signup or explicitly typed unknown username -> new account.
  if (
    capture.formKind === PasswordFormKind.SIGNUP ||
    Boolean(capture.usernameFromInput)
  ) {
    if (
      !capture.usernameFromInput &&
      existingLogins.some(
        (secret) => secret.loginCredentials.password === capture.password
      )
    ) {
      return { action: 'none' }
    }
    return {
      action: 'create',
      username: trimmedUsername,
      password: capture.password,
      currentPassword: capture.currentPassword
    }
  }

  // 5. No username or current-password disambiguator (e.g. password reset page,
  // or change-password page whose saved password was already stale).
  if (
    existingLogins.some(
      (secret) => secret.loginCredentials.password === capture.password
    )
  ) {
    return { action: 'none' }
  }

  const best = existingLogins[0]
  const matchReason: CredentialMatchReason =
    existingLogins.length === 1 ? 'single-host-login' : 'host-candidates'
  return buildUpdatePlan({
    matchedSecret: best,
    preferred: existingLogins,
    existingLogins,
    matchReason,
    password: capture.password,
    currentPassword: capture.currentPassword
  })
}
