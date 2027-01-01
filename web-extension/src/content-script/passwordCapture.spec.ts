import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { WebInputType } from '@shared/generated/graphqlBaseTypes'
import {
  classifyPasswordForm,
  PasswordFormKind,
  resetLanguageCache
} from './classifyPasswordForm'
import { DOMEventsRecorder } from './DOMEventsRecorder'
import {
  clearPasswordCaptureSession,
  extractCapturedPasswords,
  resolvePasswordCaptureKind,
  setResolvedFormClassification
} from './passwordCapture'

const originalLocation = { ...window.location }

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get: () => 10
  })
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get: () => 10
  })
})

afterAll(() => {
  Object.assign(window.location, originalLocation)
})

const setPage = (html: string, url = '/settings/security') => {
  const parsed = new URL(url, 'https://example.com')
  Object.assign(window.location, {
    href: parsed.href,
    pathname: parsed.pathname,
    search: parsed.search,
    host: parsed.host,
    hostname: parsed.hostname,
    origin: parsed.origin,
    protocol: parsed.protocol
  })
  document.documentElement.setAttribute('lang', 'en')
  document.body.innerHTML = html
  resetLanguageCache()
  clearPasswordCaptureSession()
}

const byId = (id: string) => document.getElementById(id) as HTMLInputElement

beforeEach(() => {
  document.body.innerHTML = ''
  clearPasswordCaptureSession()
  resetLanguageCache()
})

describe('resolvePasswordCaptureKind', () => {
  it('distinguishes current, new, and confirmation inputs via autocomplete', () => {
    setPage(`
      <form>
        <input id="current" type="password" autocomplete="current-password" />
        <input id="next" type="password" autocomplete="new-password" />
        <input id="confirm" type="password" autocomplete="new-password" />
      </form>
    `)

    expect(resolvePasswordCaptureKind(byId('current'))).toBe(
      WebInputType.PASSWORD
    )
    expect(resolvePasswordCaptureKind(byId('next'))).toBe(
      WebInputType.NEW_PASSWORD
    )
    expect(resolvePasswordCaptureKind(byId('confirm'))).toBe(
      WebInputType.NEW_PASSWORD_CONFIRMATION
    )
  })

  it('distinguishes three bare password inputs without autocomplete', () => {
    setPage(`
      <form>
        <input id="a" type="password" />
        <input id="b" type="password" />
        <input id="c" type="password" />
      </form>
    `)

    expect(resolvePasswordCaptureKind(byId('a'))).toBe(WebInputType.PASSWORD)
    expect(resolvePasswordCaptureKind(byId('b'))).toBe(
      WebInputType.NEW_PASSWORD
    )
    expect(resolvePasswordCaptureKind(byId('c'))).toBe(
      WebInputType.NEW_PASSWORD_CONFIRMATION
    )
  })

  it('distinguishes two-field change-password forms on a settings page', () => {
    setPage(`
      <header><a href="/logout">Log out</a></header>
      <h2>Change password</h2>
      <form>
        <input id="old" type="password" />
        <input id="fresh" type="password" />
        <button type="submit">Save</button>
      </form>
    `)

    expect(resolvePasswordCaptureKind(byId('old'))).toBe(WebInputType.PASSWORD)
    expect(resolvePasswordCaptureKind(byId('fresh'))).toBe(
      WebInputType.NEW_PASSWORD
    )
  })

  it('distinguishes new + confirm password reset fields by field hints without autocomplete', () => {
    setPage(
      `<form>
        <input id="newPassword" name="new_password" type="password" />
        <input id="confirmPassword" name="confirm_password" type="password" />
        <button type="submit">Reset</button>
      </form>`,
      '/reset'
    )

    expect(resolvePasswordCaptureKind(byId('newPassword'))).toBe(
      WebInputType.NEW_PASSWORD
    )
    expect(resolvePasswordCaptureKind(byId('confirmPassword'))).toBe(
      WebInputType.NEW_PASSWORD_CONFIRMATION
    )
  })

  it('does not misclassify a single login password or renewPassword field as new password', () => {
    setPage(
      `<form>
        <input id="user" type="email" />
        <input id="pw" name="renewPassword" type="password" />
        <button type="submit">Sign in</button>
      </form>`,
      '/login'
    )

    expect(resolvePasswordCaptureKind(byId('pw'))).toBe(WebInputType.PASSWORD)
  })

  it('honors a cached resolved classification on the form scope', () => {
    setPage(
      `<form id="f">
        <input id="p1" type="password" />
        <input id="p2" type="password" />
      </form>`,
      '/custom'
    )
    const form = document.getElementById('f')!
    setResolvedFormClassification({
      kind: PasswordFormKind.SIGNUP,
      confidence: 'low',
      scope: form,
      currentPasswordInput: null,
      newPasswordInputs: [byId('p1'), byId('p2')],
      usernameInput: null,
      signals: ['openrouter:classification']
    })

    expect(resolvePasswordCaptureKind(byId('p1'))).toBe(
      WebInputType.NEW_PASSWORD
    )
    expect(resolvePasswordCaptureKind(byId('p2'))).toBe(
      WebInputType.NEW_PASSWORD_CONFIRMATION
    )
  })
})

describe('extractCapturedPasswords and DOMEventsRecorder separation', () => {
  it('keeps the new password even if the user edits current-password afterward', () => {
    setPage(`
      <form>
        <input id="current" type="password" autocomplete="current-password" />
        <input id="next" type="password" autocomplete="new-password" />
        <input id="confirm" type="password" autocomplete="new-password" />
      </form>
    `)
    const recorder = new DOMEventsRecorder()
    const current = byId('current')
    const next = byId('next')
    const confirm = byId('confirm')
    const classification = classifyPasswordForm(current)

    recorder.addInputEvent({
      element: current,
      eventType: 'input',
      kind: resolvePasswordCaptureKind(current, classification),
      inputted: 'old-typo'
    })
    recorder.addInputEvent({
      element: next,
      eventType: 'input',
      kind: resolvePasswordCaptureKind(next, classification),
      inputted: 'brand-new-secret'
    })
    recorder.addInputEvent({
      element: confirm,
      eventType: 'input',
      kind: resolvePasswordCaptureKind(confirm, classification),
      inputted: 'brand-new-secret'
    })
    // User fixes a typo in current-password last before submitting.
    recorder.addInputEvent({
      element: current,
      eventType: 'input',
      kind: resolvePasswordCaptureKind(current, classification),
      inputted: 'old-actual-password'
    })

    const captured = recorder.getCapturedPasswords({
      formKind: classification.kind
    })
    expect(captured.currentPassword).toBe('old-actual-password')
    expect(captured.newPassword).toBe('brand-new-secret')
    expect(captured.confirmationPassword).toBe('brand-new-secret')
    expect(captured.passwordToSave).toBe('brand-new-secret')
    expect(captured.passwordKind).toBe(WebInputType.NEW_PASSWORD)
    expect(recorder.getUsername()).toBeUndefined()
  })

  it('refuses to save when confirmation does not match or is empty while visible', () => {
    const mismatch = extractCapturedPasswords(
      [
        {
          eventType: 'input',
          kind: WebInputType.NEW_PASSWORD,
          inputted: 'new-pass-1'
        },
        {
          eventType: 'input',
          kind: WebInputType.NEW_PASSWORD_CONFIRMATION,
          inputted: 'new-pass-2'
        }
      ],
      { formKind: PasswordFormKind.CHANGE_PASSWORD }
    )
    expect(mismatch.hasConfirmationMismatch).toBe(true)
    expect(mismatch.passwordToSave).toBeUndefined()

    const emptyConfirm = extractCapturedPasswords(
      [
        {
          eventType: 'input',
          kind: WebInputType.NEW_PASSWORD,
          inputted: 'new-pass-1'
        }
      ],
      {
        formKind: PasswordFormKind.CHANGE_PASSWORD,
        hasEmptyVisibleConfirmation: true
      }
    )
    expect(emptyConfirm.passwordToSave).toBeUndefined()
  })

  it('never offers current-password alone on a CHANGE_PASSWORD form', () => {
    const result = extractCapturedPasswords(
      [
        {
          eventType: 'input',
          kind: WebInputType.PASSWORD,
          inputted: 'existing-password'
        }
      ],
      { formKind: PasswordFormKind.CHANGE_PASSWORD }
    )
    expect(result.currentPassword).toBe('existing-password')
    expect(result.newPassword).toBeUndefined()
    expect(result.passwordToSave).toBeUndefined()
  })
})
