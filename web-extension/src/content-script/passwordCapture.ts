import { WebInputType } from '../../../shared/generated/graphqlBaseTypes'
import type { ILoginSecret } from '@src/util/useDeviceState'
import {
  classifyPasswordForm,
  isCurrentPasswordInput,
  isNewPasswordInput,
  isPasswordInput,
  PasswordFormKind,
  type PasswordFormClassification
} from './classifyPasswordForm'
import { getAllInputsIncludingShadowDom } from './getAllInputsIncludingShadowDom'

export type PasswordWebInputType =
  | WebInputType.PASSWORD
  | WebInputType.NEW_PASSWORD
  | WebInputType.NEW_PASSWORD_CONFIRMATION

export interface CapturedPasswordFields {
  currentPassword?: string
  newPassword?: string
  confirmationPassword?: string
  hasConfirmationMismatch: boolean
  isNewPasswordCapture: boolean
  passwordToSave?: string
  passwordKind?: PasswordWebInputType
}

type CapturedPasswordEvent = {
  eventType?: 'input' | 'submit' | 'keydown'
  type?: 'input' | 'submit' | 'keydown'
  kind: WebInputType | null | undefined
  inputted?: string
}

const CURRENT_PASSWORD_HINT_RE =
  /\b(current|old|existing)\s*(pass(word)?|pwd)\b/
const CONFIRM_PASSWORD_HINT_RE =
  /\b(confirm(ation)?|repeat|retype|re\s*enter|verify)\s*(new\s*)?(pass(word)?|pwd)\b|\b(pass(word)?|pwd)\s*(confirm(ation)?|repeat|verify|again|2)\b/
const NEW_PASSWORD_HINT_RE = /\bnew\s*(pass(word)?|pwd)\b/

let resolvedClassificationsByScope = new WeakMap<
  HTMLElement,
  PasswordFormClassification
>()
let autofilledLoginId: string | null = null
let dismissedPromptPassword: string | null = null
let activeHostLoginCredentials: ILoginSecret[] = []
let onPromptCompleted: (() => void) | null = null

export const isPasswordWebInputType = (
  kind: WebInputType | null | undefined
): kind is PasswordWebInputType =>
  kind === WebInputType.PASSWORD ||
  kind === WebInputType.NEW_PASSWORD ||
  kind === WebInputType.NEW_PASSWORD_CONFIRMATION

export const isNewPasswordWebInputType = (
  kind: WebInputType | null | undefined
): boolean =>
  kind === WebInputType.NEW_PASSWORD ||
  kind === WebInputType.NEW_PASSWORD_CONFIRMATION

export const setResolvedFormClassification = (
  classification: PasswordFormClassification
) => {
  resolvedClassificationsByScope.set(classification.scope, classification)
}

export const getResolvedFormClassification = (
  input: HTMLInputElement
): PasswordFormClassification | undefined =>
  findResolvedClassificationForElement(input)

export const recordAutofilledLoginId = (secretId: string | null) => {
  autofilledLoginId = secretId
}

export const getAutofilledLoginId = (): string | null => autofilledLoginId

export const markSavePromptDismissed = (password: string) => {
  dismissedPromptPassword = password
}

export const isSavePromptDismissed = (password: string): boolean =>
  dismissedPromptPassword === password

export const setActiveHostLoginCredentials = (logins: ILoginSecret[]) => {
  activeHostLoginCredentials = logins
}

export const getActiveHostLoginCredentials = (): ILoginSecret[] =>
  activeHostLoginCredentials

export const registerPromptCompletedHandler = (
  handler: (() => void) | null
) => {
  onPromptCompleted = handler
}

export const notifyPromptCompleted = () => {
  autofilledLoginId = null
  onPromptCompleted?.()
}

export const clearPasswordCaptureSession = () => {
  resolvedClassificationsByScope = new WeakMap()
  autofilledLoginId = null
  dismissedPromptPassword = null
  activeHostLoginCredentials = []
  onPromptCompleted = null
}

const findResolvedClassificationForElement = (
  input: HTMLInputElement
): PasswordFormClassification | undefined => {
  const localScope = input.form ?? input.parentElement
  let cursor: HTMLElement | null = localScope
  while (cursor) {
    const cached = resolvedClassificationsByScope.get(cursor)
    if (
      cached &&
      (cached.currentPasswordInput === input ||
        cached.newPasswordInputs.includes(input))
    ) {
      return cached
    }
    cursor = cursor.parentElement
  }
  const bodyCached = resolvedClassificationsByScope.get(document.body)
  if (
    bodyCached &&
    (bodyCached.currentPasswordInput === input ||
      bodyCached.newPasswordInputs.includes(input))
  ) {
    return bodyCached
  }
  return undefined
}

const normalizeInputHints = (input: HTMLInputElement) =>
  [
    input.getAttribute('name'),
    input.getAttribute('id'),
    input.getAttribute('placeholder'),
    input.getAttribute('aria-label')
  ]
    .filter(Boolean)
    .join(' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .toLowerCase()

const getPasswordRoleHint = (
  input: HTMLInputElement
): PasswordWebInputType | null => {
  const hints = normalizeInputHints(input)
  if (!hints) return null
  if (CURRENT_PASSWORD_HINT_RE.test(hints)) return WebInputType.PASSWORD
  if (CONFIRM_PASSWORD_HINT_RE.test(hints)) {
    return WebInputType.NEW_PASSWORD_CONFIRMATION
  }
  if (NEW_PASSWORD_HINT_RE.test(hints)) return WebInputType.NEW_PASSWORD
  return null
}

const getScopedPasswordInputs = (scope: HTMLElement): HTMLInputElement[] => {
  const inputs =
    scope instanceof HTMLFormElement
      ? Array.from(scope.elements).filter(
          (el): el is HTMLInputElement => el instanceof HTMLInputElement
        )
      : getAllInputsIncludingShadowDom(scope)
  return inputs.filter((el) => el.type !== 'hidden' && isPasswordInput(el))
}

/**
 * Classifies a password input explicitly as current (`PASSWORD`), `NEW_PASSWORD`,
 * or `NEW_PASSWORD_CONFIRMATION` so change-password forms never confuse old and
 * new passwords during capture.
 */
export const resolvePasswordCaptureKind = (
  input: HTMLInputElement,
  classification?: PasswordFormClassification
): PasswordWebInputType => {
  if (isCurrentPasswordInput(input)) {
    return WebInputType.PASSWORD
  }

  const resolved =
    classification ??
    findResolvedClassificationForElement(input) ??
    classifyPasswordForm(input)

  const roleHint = getPasswordRoleHint(input)
  const newPasswordIndex = resolved.newPasswordInputs.indexOf(input)
  if (newPasswordIndex === 0) {
    if (
      roleHint === WebInputType.NEW_PASSWORD_CONFIRMATION &&
      resolved.currentPasswordInput &&
      getPasswordRoleHint(resolved.currentPasswordInput) ===
        WebInputType.NEW_PASSWORD
    ) {
      return WebInputType.NEW_PASSWORD_CONFIRMATION
    }
    return WebInputType.NEW_PASSWORD
  }
  if (newPasswordIndex > 0) return WebInputType.NEW_PASSWORD_CONFIRMATION

  if (isNewPasswordInput(input)) {
    return WebInputType.NEW_PASSWORD
  }

  if (roleHint) {
    return roleHint
  }

  if (resolved.currentPasswordInput === input) {
    return WebInputType.PASSWORD
  }

  const passwordInputs = getScopedPasswordInputs(resolved.scope)
  if (passwordInputs.length >= 2) {
    const currentIdx = resolved.currentPasswordInput
      ? passwordInputs.indexOf(resolved.currentPasswordInput)
      : 0
    const laterPasswords = passwordInputs.filter(
      (el, idx) => el !== resolved.currentPasswordInput && idx > currentIdx
    )
    const laterIndex = laterPasswords.indexOf(input)
    if (laterIndex === 0) return WebInputType.NEW_PASSWORD
    if (laterIndex > 0) return WebInputType.NEW_PASSWORD_CONFIRMATION
  }

  return WebInputType.PASSWORD
}

const isInputEvent = (event: CapturedPasswordEvent) =>
  (event.eventType ?? event.type) === 'input'

const findLatestPasswordValue = (
  events: readonly CapturedPasswordEvent[],
  kind: PasswordWebInputType
): string | undefined => {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    if (isInputEvent(event) && event.kind === kind && event.inputted) {
      return event.inputted
    }
  }
  return undefined
}

/**
 * Resolves the captured current and new passwords separately so we know whether
 * the user entered a new password, whether confirmation matched, and which
 * value should be saved or updated.
 */
export const extractCapturedPasswords = (
  events: readonly CapturedPasswordEvent[],
  options: {
    formKind?: PasswordFormKind
    hasEmptyVisibleConfirmation?: boolean
  } = {}
): CapturedPasswordFields => {
  const currentPassword = findLatestPasswordValue(events, WebInputType.PASSWORD)
  const newPassword = findLatestPasswordValue(events, WebInputType.NEW_PASSWORD)
  const confirmationPassword = findLatestPasswordValue(
    events,
    WebInputType.NEW_PASSWORD_CONFIRMATION
  )
  const hasConfirmationMismatch = Boolean(
    newPassword && confirmationPassword && newPassword !== confirmationPassword
  )
  const isNewPasswordCapture = Boolean(newPassword || confirmationPassword)

  if (hasConfirmationMismatch || options.hasEmptyVisibleConfirmation) {
    return {
      currentPassword,
      newPassword,
      confirmationPassword,
      hasConfirmationMismatch,
      isNewPasswordCapture
    }
  }

  if (newPassword) {
    return {
      currentPassword,
      newPassword,
      confirmationPassword,
      hasConfirmationMismatch: false,
      isNewPasswordCapture: true,
      passwordToSave: newPassword,
      passwordKind: WebInputType.NEW_PASSWORD
    }
  }

  if (confirmationPassword) {
    return {
      currentPassword,
      newPassword,
      confirmationPassword,
      hasConfirmationMismatch: false,
      isNewPasswordCapture: true,
      passwordToSave: confirmationPassword,
      passwordKind: WebInputType.NEW_PASSWORD_CONFIRMATION
    }
  }

  if (
    options.formKind === PasswordFormKind.CHANGE_PASSWORD ||
    options.formKind === PasswordFormKind.SIGNUP
  ) {
    return {
      currentPassword,
      newPassword,
      confirmationPassword,
      hasConfirmationMismatch: false,
      isNewPasswordCapture: false
    }
  }

  if (currentPassword) {
    return {
      currentPassword,
      newPassword,
      confirmationPassword,
      hasConfirmationMismatch: false,
      isNewPasswordCapture: false,
      passwordToSave: currentPassword,
      passwordKind: WebInputType.PASSWORD
    }
  }

  return {
    currentPassword,
    newPassword,
    confirmationPassword,
    hasConfirmationMismatch: false,
    isNewPasswordCapture: false
  }
}
