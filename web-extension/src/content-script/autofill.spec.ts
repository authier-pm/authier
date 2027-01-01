import { WebInputType } from '@shared/generated/graphqlBaseTypes'
import browser from 'webextension-polyfill'
import type { IInitStateRes } from './contentScript'
import type { PromptPasswordOptionProps } from './renderLoginCredOption'
import { findCredentialPickerInput } from './findCredentialPickerInput'
import { kostkohratkyRegisterConfirmHtml } from '../../ui-preview/fixtures/kostkohratkyRegisterConfirm'
import {
  fingerprintPasswordForm,
  type PasswordFormSnapshot
} from '@shared/passwordFormClassification'
import * as passwordFormClassification from './resolvePasswordFormClassification'
import { autofill, resetAutofillStateForThisPage } from './autofill'
import { invalidateContentVaultSession } from './contentVaultSession'
import { bodyInputChangeEmitter } from './domMutationObserver'
import { fillOtpInputs } from './fillOtpInputs'

const {
  renderSaveCredentialsForm,
  renderLoginCredOption,
  renderPasswordGenerator,
  classifyPasswordForm,
  notyfSuccess,
  isElementVisibleInViewport
} = vi.hoisted(() => ({
  renderSaveCredentialsForm: vi.fn().mockResolvedValue(undefined),
  renderLoginCredOption: vi.fn<(props: PromptPasswordOptionProps) => void>(),
  renderPasswordGenerator: vi.fn(),
  classifyPasswordForm: vi.fn().mockResolvedValue(null),
  notyfSuccess: vi.fn(),
  isElementVisibleInViewport: vi.fn(() => true)
}))

vi.mock('./renderSaveCredentialsForm', () => ({ renderSaveCredentialsForm }))
vi.mock('./renderLoginCredOption', () => ({ renderLoginCredOption }))
vi.mock('./renderPasswordGenerator', () => ({ renderPasswordGenerator }))
vi.mock('./notyf', () => ({
  notyf: { success: notyfSuccess, error: vi.fn() }
}))
vi.mock('./connectTRPC', () => ({
  trpc: {
    classifyPasswordForm: { mutate: classifyPasswordForm },
    saveCapturedInputEvents: { mutate: vi.fn().mockResolvedValue(undefined) },
    executeMainWorldAutofillFunction: {
      mutate: vi.fn().mockResolvedValue([])
    },
    getContentScriptInitialState: { query: vi.fn().mockResolvedValue(null) }
  }
}))
vi.mock('./contentScript', () => ({
  domRecorder: {
    addInputEvent: vi.fn(),
    toJSON: vi.fn().mockReturnValue([]),
    getUsername: vi.fn(),
    getPassword: vi.fn(),
    hasInput: vi.fn().mockReturnValue(false)
  }
}))
// jsdom does no layout, so every element would read as invisible
vi.mock('./isElementInViewport', () => ({
  isElementVisibleInViewport,
  isElementRendered: (element: HTMLElement) => element.isConnected,
  isElementInViewport: () => true,
  isHidden: () => false
}))
vi.mock('@shared/totp', () => ({
  generateTotpTokenSync: () => TOTP_CODE
}))

const STORED_USERNAME = 'jiri@example.com'
const STORED_PASSWORD = 'stored-password-42'
const TOTP_CODE = '481502'
const resolveClassification = vi.spyOn(
  passwordFormClassification,
  'resolvePasswordFormClassification'
)

const initState = (
  webInputs: IInitStateRes['webInputs'] = [],
  { withTotp = false } = {}
) =>
  ({
    extensionDeviceReady: true,
    autofillEnabled: true,
    webInputs,
    secretsForHost: {
      loginCredentials: [
        {
          lastUsedAt: '2025-01-01T00:00:00.000Z',
          loginCredentials: {
            username: STORED_USERNAME,
            password: STORED_PASSWORD
          }
        }
      ],
      totpSecrets: withTotp ? [{ totp: { secret: 'JBSWY3DPEHPK3PXP' } }] : []
    }
  }) as unknown as IInitStateRes

const setPage = (html: string, { url = '/', lang = 'en' } = {}) => {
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
  document.documentElement.setAttribute('lang', lang)
  document.body.innerHTML = html
}

const inputById = (id: string) =>
  document.getElementById(id) as HTMLInputElement

/** runs autofill past its 150ms "let the page load" delay */
const runAutofill = async (
  state = initState(),
  { userInitiated = false } = {}
) => {
  resetAutofillStateForThisPage()

  const teardown = autofill(state, { userInitiated })
  await vi.advanceTimersByTimeAsync(400)
  // WebCrypto runs outside fake timers; await the actual classification work.
  await Promise.all(
    resolveClassification.mock.results.map((result) => result.value)
  )
  await vi.advanceTimersByTimeAsync(0)
  return teardown
}

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get: () => 10
  })
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get: () => 10
  })

  // the global window object here fails `instanceof Window`, so jsdom rejects
  // `new MouseEvent('click', { view: window })` outright. Autofill's synthetic
  // submit click needs a MouseEvent that actually constructs.
  vi.stubGlobal(
    'MouseEvent',
    class extends Event {
      constructor(type: string, init?: EventInit) {
        super(type, init)
      }
    }
  )

  // jsdom implements neither, so the paste path would be skipped entirely.
  // The real DataTransfer normalises the "text" shorthand to "text/plain", and
  // sites rely on that - Bitfinex and Coinbase both call getData("Text").
  const normaliseFormat = (type: string) =>
    type.toLowerCase() === 'text' ? 'text/plain' : type.toLowerCase()

  vi.stubGlobal(
    'DataTransfer',
    class {
      private data = new Map<string, string>()
      setData(type: string, value: string) {
        this.data.set(normaliseFormat(type), value)
      }
      getData(type: string) {
        return this.data.get(normaliseFormat(type)) ?? ''
      }
    }
  )
  vi.stubGlobal(
    'ClipboardEvent',
    class extends Event {
      clipboardData: unknown
      constructor(
        type: string,
        init?: EventInit & { clipboardData?: unknown }
      ) {
        super(type, init)
        this.clipboardData = init?.clipboardData ?? null
      }
    }
  )
})

beforeEach(() => {
  invalidateContentVaultSession()
  passwordFormClassification.resetPasswordFormClassificationRequests()
  resolveClassification.mockClear()
  vi.useFakeTimers()
  renderLoginCredOption.mockClear()
  renderPasswordGenerator.mockClear()
  classifyPasswordForm.mockReset().mockResolvedValue(null)
  renderSaveCredentialsForm.mockClear()
  notyfSuccess.mockClear()
  isElementVisibleInViewport.mockReset()
  isElementVisibleInViewport.mockReturnValue(true)
  vi.mocked(browser.storage.local.get).mockResolvedValue({})
  vi.mocked(browser.storage.local.set).mockResolvedValue(undefined)
})

afterEach(() => {
  invalidateContentVaultSession()
  vi.useRealTimers()
})

describe('locking cancels asynchronous autofill', () => {
  it('does not fill after a pending form classification resolves', async () => {
    setPage(
      '<form><input id="user" autocomplete="username"><input id="pw" type="password" autocomplete="current-password"><button type="submit">Sign in</button></form>',
      { url: '/login' }
    )
    let release!: () => void
    const pending = new Promise<void>((resolve) => {
      release = resolve
    })
    resolveClassification.mockImplementationOnce(async (classification) => {
      await pending
      return classification
    })
    const stop = autofill(initState())
    await vi.advanceTimersByTimeAsync(150)
    expect(resolveClassification).toHaveBeenCalled()
    invalidateContentVaultSession()
    release()
    await vi.advanceTimersByTimeAsync(1000)
    expect(inputById('pw').value).toBe('')
    expect(inputById('user').value).toBe('')
    expect(renderLoginCredOption).not.toHaveBeenCalled()
    stop()
  })
  it('does not write remaining OTP digits after locking during an awaited paste fallback', async () => {
    setPage(
      '<form aria-label="verification code">' +
        Array.from(
          { length: 6 },
          (_, i) =>
            `<input id="digit-${i}" inputmode="numeric" maxlength="1" aria-label="Digit ${i + 1}">`
        ).join('') +
        '</form>'
    )
    const inputs = Array.from(document.querySelectorAll('input'))
    const filling = fillOtpInputs(inputs, TOTP_CODE, new Set())
    invalidateContentVaultSession()
    await vi.advanceTimersByTimeAsync(300)
    expect(await filling).toBeNull()
    expect(inputs.map((input) => input.value).join('')).toBe('')
  })
})

describe('autofill on a login page', () => {
  it('fills username and password', async () => {
    setPage(
      `<form>
        <input id="user" type="text" autocomplete="username" />
        <input id="pw" type="password" autocomplete="current-password" />
        <button type="submit">Sign in</button>
      </form>`,
      { url: '/login' }
    )

    await runAutofill()

    expect(inputById('user').value).toBe(STORED_USERNAME)
    expect(inputById('pw').value).toBe(STORED_PASSWORD)
  })

  it('fills the password on a password-only second step', async () => {
    setPage(
      `<form>
        <input id="pw" type="password" autocomplete="current-password" />
      </form>`,
      { url: '/signin/challenge/pwd' }
    )

    await runAutofill()

    expect(inputById('pw').value).toBe(STORED_PASSWORD)
  })

  it('fills a password field inserted after the initial scan', async () => {
    setPage(`<input type="text" name="search" />`, {
      url: '/signin/challenge/pwd'
    })

    await runAutofill()

    document.body.insertAdjacentHTML(
      'beforeend',
      `<form>
        <input id="pw" type="password" autocomplete="current-password" />
        <input id="show-pw" type="checkbox" />
      </form>`
    )
    bodyInputChangeEmitter.emit('inputAdded', inputById('pw'))
    // The observer debounces a batch to its last input, which need not be the
    // password field itself.
    bodyInputChangeEmitter.emit('inputAdded', inputById('show-pw'))
    await vi.advanceTimersByTimeAsync(600)

    expect(inputById('pw').value).toBe(STORED_PASSWORD)
  })

  it('refills a password field replaced during page hydration', async () => {
    setPage(
      `<form>
        <input id="pw" type="password" autocomplete="current-password" />
      </form>`,
      { url: '/signin/challenge/pwd' }
    )

    await runAutofill()
    expect(inputById('pw').value).toBe(STORED_PASSWORD)

    document.querySelector('form')?.replaceChildren()
    document
      .querySelector('form')
      ?.insertAdjacentHTML(
        'beforeend',
        `<input id="replacement-pw" type="password" autocomplete="current-password" />`
      )
    bodyInputChangeEmitter.emit('inputAdded', inputById('replacement-pw'))
    await vi.advanceTimersByTimeAsync(600)

    expect(inputById('replacement-pw').value).toBe(STORED_PASSWORD)
  })

  it('retries a password field that was not visible on the first attempt', async () => {
    setPage(
      `<form>
        <input id="pw" type="password" autocomplete="current-password" />
      </form>`,
      { url: '/signin/challenge/pwd' }
    )
    isElementVisibleInViewport.mockReturnValue(false)

    await runAutofill()
    expect(inputById('pw').value).toBe('')

    isElementVisibleInViewport.mockReturnValue(true)
    bodyInputChangeEmitter.emit('inputAdded', inputById('pw'))
    await vi.advanceTimersByTimeAsync(600)

    expect(inputById('pw').value).toBe(STORED_PASSWORD)
  })

  it('does not treat a site search box as the username', async () => {
    setPage(
      `<form>
        <input id="q" type="text" name="search" />
        <input id="user" type="text" autocomplete="username" />
        <input id="pw" type="password" autocomplete="current-password" />
      </form>`,
      { url: '/login' }
    )

    await runAutofill()

    expect(inputById('q').value).toBe('')
    expect(inputById('user').value).toBe(STORED_USERNAME)
  })

  it('fills only the classifier-selected password target', async () => {
    setPage(
      `<form>
        <input id="user" type="text" autocomplete="username" />
        <input id="decoy" type="password" autocomplete="off" />
        <input id="pw" type="password" autocomplete="current-password" />
        <button type="submit">Sign in</button>
      </form>`,
      { url: '/login' }
    )

    await runAutofill()

    expect(inputById('decoy').value).toBe('')
    expect(inputById('pw').value).toBe(STORED_PASSWORD)
  })

  it('falls back to the selected target when a learned path points at a decoy', async () => {
    setPage(
      `<form>
        <input id="user" type="text" autocomplete="username" />
        <input id="decoy" type="password" autocomplete="off" />
        <input id="pw" type="password" autocomplete="current-password" />
        <button type="submit">Sign in</button>
      </form>`,
      { url: '/login' }
    )

    await runAutofill(
      initState([
        {
          domPath: '#user',
          domOrdinal: 0,
          kind: 'USERNAME',
          url: 'https://example.com/login',
          host: 'example.com',
          createdAt: new Date().toString()
        },
        {
          domPath: '#decoy',
          domOrdinal: 0,
          kind: WebInputType.PASSWORD,
          url: 'https://example.com/login',
          host: 'example.com',
          createdAt: new Date().toString()
        }
      ] as unknown as IInitStateRes['webInputs'])
    )

    expect(inputById('decoy').value).toBe('')
    expect(inputById('pw').value).toBe(STORED_PASSWORD)
  })
})

describe('autofill on a change-password page', () => {
  const CHANGE_PASSWORD_FORM = `
    <header><a href="/logout">Log out</a></header>
    <h2>Change password</h2>
    <form>
      <input id="old" type="password" autocomplete="current-password" />
      <input id="new" type="password" autocomplete="new-password" />
      <input id="confirm" type="password" autocomplete="new-password" />
      <button type="submit">Update password</button>
    </form>`

  it('writes nothing at all', async () => {
    setPage(CHANGE_PASSWORD_FORM, { url: '/settings/security' })

    await runAutofill()

    expect(inputById('old').value).toBe('')
    expect(inputById('new').value).toBe('')
    expect(inputById('confirm').value).toBe('')
  })

  it('offers the credential picker instead', async () => {
    setPage(CHANGE_PASSWORD_FORM, { url: '/settings/security' })

    await runAutofill()

    expect(renderLoginCredOption).toHaveBeenCalledTimes(1)
  })

  it('offers the generator rather than typing a new password', async () => {
    setPage(CHANGE_PASSWORD_FORM, { url: '/settings/security' })

    await runAutofill()

    expect(renderPasswordGenerator).toHaveBeenCalledWith({
      input: inputById('new')
    })
    expect(renderSaveCredentialsForm).not.toHaveBeenCalled()
  })

  it('requires a generator click when the settings form only asks for a new password', async () => {
    setPage(
      `<h2>Change password</h2>
      <form><input id="new" type="text" autocomplete="new-password" /></form>`,
      { url: '/settings/security' }
    )

    const stop = await runAutofill()

    expect(inputById('new').value).toBe('')
    expect(renderPasswordGenerator).toHaveBeenCalledWith({
      input: inputById('new')
    })
    stop()
  })

  it.each([
    ['/settings/security', 'cs', '<h2>Zabezpečení</h2>', 'Uložit'],
    ['/dashboard', 'en', '<button type="button">Log out</button>', 'Continue'],
    ['/me', 'en', '<h2>Security</h2>', 'Save']
  ])(
    'requires manual generation at %s with account-page signals',
    async (url, lang, heading, submit) => {
      setPage(
        `${heading}<form>
      <input id="new" type="text" autocomplete="new-password" />
      <button type="submit">${submit}</button>
    </form>`,
        { url, lang }
      )

      const stop = await runAutofill()

      expect(inputById('new').value).toBe('')
      expect(renderPasswordGenerator).toHaveBeenCalledWith({
        input: inputById('new')
      })
      stop()
    }
  )

  it('ignores a stored DOM path pointing at a new-password field', async () => {
    setPage(CHANGE_PASSWORD_FORM, { url: '/settings/security' })

    await runAutofill(
      initState([
        {
          domPath: '#new',
          domOrdinal: 0,
          kind: WebInputType.PASSWORD,
          url: 'https://example.com/login',
          host: 'example.com',
          createdAt: new Date().toString()
        }
      ] as unknown as IInitStateRes['webInputs'])
    )

    expect(inputById('new').value).toBe('')
  })

  it('fills only the current password when the user explicitly selects a login from the picker', async () => {
    setPage(CHANGE_PASSWORD_FORM, { url: '/settings/security' })

    const stop = await runAutofill(initState(), { userInitiated: true })

    expect(inputById('old').value).toBe(STORED_PASSWORD)
    expect(inputById('new').value).toBe('')
    expect(inputById('confirm').value).toBe('')
    stop()
  })
})

describe('autofill on a signup page', () => {
  it.each([false, true])(
    'offers generation on the first registration password field (saved login: %s)',
    async (hasSavedLogin) => {
      setPage(kostkohratkyRegisterConfirmHtml, {
        url: '/1669325656/e-register-confirm',
        lang: 'cs'
      })
      classifyPasswordForm.mockImplementation(
        async (snapshot: PasswordFormSnapshot) => ({
          version: 1,
          fingerprint: await fingerprintPasswordForm(snapshot),
          result: {
            kind: 'SIGNUP',
            currentPasswordIndex: null,
            newPasswordIndexes: [0, 1],
            usernameIndex: null
          }
        })
      )
      const state = initState([
        {
          domPath: 'input[type="password"]',
          domOrdinal: 0,
          kind: WebInputType.PASSWORD,
          url: 'https://example.com/login',
          host: 'example.com',
          createdAt: new Date().toString()
        }
      ])
      if (!hasSavedLogin) state.secretsForHost.loginCredentials = []
      const inputs = Array.from(
        document.querySelectorAll<HTMLInputElement>('input[type="password"]')
      )
      const submit = vi.fn((event: Event) => event.preventDefault())
      document.querySelector('form')!.addEventListener('submit', submit)

      const teardown = await runAutofill(state)

      expect(renderPasswordGenerator).toHaveBeenCalledExactlyOnceWith({
        input: inputs[0]
      })
      expect(inputs.map((input) => input.value)).toEqual(['', ''])
      expect(renderLoginCredOption).not.toHaveBeenCalled()
      expect(renderSaveCredentialsForm).not.toHaveBeenCalled()
      expect(submit).not.toHaveBeenCalled()
      teardown()
    }
  )

  it('generates one password for both explicitly marked signup fields', async () => {
    setPage(
      `<form>
        <input id="user" type="email" autocomplete="username" />
        <input id="pw" type="password" autocomplete="new-password" />
        <input id="pw2" type="password" autocomplete="new-password" />
      </form>`,
      { url: '/account/signup' }
    )

    const stop = await runAutofill()
    const password = inputById('pw').value

    expect(password).toHaveLength(12)
    expect(inputById('pw2').value).toBe(password)
    expect(inputById('user').value).toBe('')
    expect(renderPasswordGenerator).not.toHaveBeenCalled()
    expect(browser.runtime.sendMessage).toHaveBeenCalledWith({
      kind: 'appendGeneratedPasswordHistory',
      entry: expect.objectContaining({ password })
    })
    stop()
  })

  it.each(['value="existing-draft"', 'readonly', 'disabled'])(
    'leaves a signup password field with %s alone',
    async (attribute) => {
      setPage(
        `<form>
          <input id="user" autocomplete="email" />
          <input id="pw" type="text" autocomplete="new-password" ${attribute} />
        </form>`,
        { url: '/signup' }
      )
      const initialValue = inputById('pw').value
      const stop = await runAutofill()

      expect(inputById('pw').value).toBe(initialValue)
      expect(inputById('user').value).toBe('')
      expect(renderPasswordGenerator).not.toHaveBeenCalled()
      stop()
    }
  )

  it('does not refill an automatically filled field that the user clears', async () => {
    setPage(
      '<form><input id="pw" type="text" autocomplete="new-password" /></form>',
      {
        url: '/signup'
      }
    )
    const stop = await runAutofill()
    const input = inputById('pw')
    expect(input.value).toHaveLength(12)

    input.value = ''
    bodyInputChangeEmitter.emit('inputAdded', input)
    await vi.advanceTimersByTimeAsync(600)

    expect(input.value).toBe('')
    stop()
  })
})

describe('autofill on an unclassifiable page', () => {
  it('requires an explicit account selection for a model-classified login and never submits it', async () => {
    setPage(
      `<form><input id="user" type="email"><input id="pw" type="password"><button type="submit">Pokračovat</button></form>`,
      { lang: 'cs', url: '/model-login' }
    )
    classifyPasswordForm.mockImplementation(
      async (snapshot: PasswordFormSnapshot) => ({
        version: 1,
        fingerprint: await fingerprintPasswordForm(snapshot),
        result: {
          kind: 'LOGIN',
          currentPasswordIndex: 1,
          newPasswordIndexes: [],
          usernameIndex: 0
        }
      })
    )
    const submit = vi.fn((event: Event) => event.preventDefault())
    document.querySelector('form')!.addEventListener('submit', submit)
    const teardown = await runAutofill()
    expect(inputById('pw').value).toBe('')
    expect(renderLoginCredOption).toHaveBeenCalledTimes(1)
    teardown()
    const stopManual = await runAutofill(initState(), { userInitiated: true })
    expect(inputById('pw').value).toBe(STORED_PASSWORD)
    expect(submit).not.toHaveBeenCalled()
    stopManual()
  })

  it('offers the picker instead of guessing', async () => {
    setPage(
      `<form>
        <input id="something" type="text" name="whatever" />
        <input id="pw" type="password" />
      </form>`,
      { url: '/some/page' }
    )

    await runAutofill()

    expect(inputById('pw').value).toBe('')
    expect(inputById('something').value).toBe('')
    expect(renderLoginCredOption).toHaveBeenCalledTimes(1)
  })

  it('keeps watching for inputs added later', async () => {
    setPage(
      `<form>
        <input id="something" type="text" name="whatever" />
        <input id="pw" type="password" />
      </form>`,
      { url: '/some/page' }
    )

    await runAutofill()

    // a signup form shows up after we already gave up on the page
    document.body.innerHTML = `<form>
      <input type="email" autocomplete="username" />
      <input id="newpw" type="text" autocomplete="section-signup new-password" />
      <input id="newpw2" type="password" autocomplete="new-password" />
    </form>`
    bodyInputChangeEmitter.emit('inputAdded', inputById('newpw'))
    await vi.advanceTimersByTimeAsync(600)

    expect(renderPasswordGenerator).not.toHaveBeenCalled()
    expect(inputById('newpw').value).toHaveLength(12)
    expect(inputById('newpw2').value).toBe(inputById('newpw').value)
  })

  it('gives up on a non-english page with no autocomplete attributes', async () => {
    setPage(
      `<form>
        <input id="user" type="text" name="benutzer" />
        <input id="pw" type="password" />
        <button type="submit">Anmelden</button>
      </form>`,
      { url: '/anmelden', lang: 'de' }
    )

    await runAutofill()

    expect(inputById('pw').value).toBe('')
    expect(renderLoginCredOption).toHaveBeenCalledTimes(1)
  })
})

describe('segmented 2FA widgets', () => {
  /** verbatim from accounts.bitfinex.com */
  const BITFINEX_2FA = `
    <div class="auth-layout login"><div class="auth-layout__content"><div class="login__otp">
      <h1>Two-Factor Authentication</h1>
      <div class="auth-layout__form-group">
        <p>Please input Bitfinex's 2FA token from your prefered app</p>
        <div class="login__otp-code">${[0, 1, 2, 3, 4, 5]
          .map(
            (i) =>
              `<div class="otp-code-digit-wraper"><input id="otp-${i}" inputmode="numeric"
                maxlength="1" autocomplete="off" class="login__otp-code-digit"
                data-1p-ignore="true" data-lpignore="true" data-form-type="other"
                data-bwignore="true" data-protonpass-ignore="true" type="text" value=""></div>`
          )
          .join('')}</div>
      </div>
    </div></div></div>`

  it('fills the bitfinex six box widget', async () => {
    setPage(BITFINEX_2FA, { url: '/2fa' })

    await runAutofill(initState([], { withTotp: true }))

    expect(
      [0, 1, 2, 3, 4, 5].map((i) => inputById(`otp-${i}`).value).join('')
    ).toBe(TOTP_CODE)
  })

  it('does not put the username in a digit box', async () => {
    setPage(BITFINEX_2FA, { url: '/2fa' })

    await runAutofill(initState([], { withTotp: true }))

    expect(inputById('otp-0').value).toBe(TOTP_CODE[0])
    expect(inputById('otp-0').value).not.toBe(STORED_USERNAME)
  })

  it('leaves the widget alone when there is no TOTP secret for the host', async () => {
    setPage(BITFINEX_2FA, { url: '/2fa' })

    await runAutofill(initState())

    expect(
      [0, 1, 2, 3, 4, 5].map((i) => inputById(`otp-${i}`).value).join('')
    ).toBe('')
  })

  it('ignores a learned username selector that now matches an OTP box', async () => {
    setPage(BITFINEX_2FA, { url: '/login/' })
    await runAutofill(
      initState([
        {
          domPath: 'input[type="text"]',
          domOrdinal: 0,
          kind: WebInputType.USERNAME_OR_EMAIL,
          host: 'example.com',
          url: '/login/',
          createdAt: '2026-01-01'
        }
      ])
    )
    expect(inputById('otp-0').value).toBe('')
  })

  it('waits for an asynchronous paste render without sending duplicate keystrokes', async () => {
    setPage(BITFINEX_2FA, { url: '/login/' })
    const boxes = [0, 1, 2, 3, 4, 5].map((i) => inputById(`otp-${i}`))
    const keydown = vi.fn()
    const paste = (event: ClipboardEvent) => {
      event.preventDefault()
      const code = event.clipboardData!.getData('text')
      setTimeout(
        () =>
          boxes.forEach((box, i) => {
            box.value = code[i]
          }),
        10
      )
    }
    document.addEventListener('paste', paste)
    window.addEventListener('keydown', keydown)
    await runAutofill(initState([], { withTotp: true }))
    document.removeEventListener('paste', paste)
    window.removeEventListener('keydown', keydown)

    expect(boxes.map((box) => box.value).join('')).toBe(TOTP_CODE)
    expect(keydown).not.toHaveBeenCalled()
    expect(notyfSuccess).toHaveBeenCalledWith('Autofilled 2FA code')
  })

  it('does not report success or fall back when a consumed paste renders a different code', async () => {
    setPage(BITFINEX_2FA, { url: '/login/' })
    const boxes = [0, 1, 2, 3, 4, 5].map((i) => inputById(`otp-${i}`))
    const input = vi.fn()
    const paste = (event: ClipboardEvent) => {
      event.preventDefault()
      setTimeout(
        () =>
          boxes.forEach((box) => {
            box.value = '9'
          }),
        10
      )
    }
    document.addEventListener('paste', paste)
    boxes.forEach((box) => box.addEventListener('input', input))
    await runAutofill(initState([], { withTotp: true }))
    document.removeEventListener('paste', paste)

    expect(input).not.toHaveBeenCalled()
    expect(notyfSuccess).not.toHaveBeenCalledWith('Autofilled 2FA code')
  })

  it('fills a widget whose boxes are pure display, driven by a paste listener', async () => {
    // this is Bitfinex's real behaviour: the boxes have no onChange at all, the
    // code is accumulated by a paste listener on document and a keydown
    // listener on window, and React rewrites the box values from its own state
    setPage(BITFINEX_2FA, { url: '/2fa' })

    const boxes = [0, 1, 2, 3, 4, 5].map((i) => inputById(`otp-${i}`))
    let state = ''
    const render = () =>
      boxes.forEach((box, i) => {
        box.value = state[i] ?? ''
      })

    document.addEventListener('paste', (event) => {
      const pasted = (event as ClipboardEvent).clipboardData?.getData('text')
      state = (pasted ?? '').replace(/\D/g, '').slice(0, 6)
      render()
    })
    // the boxes themselves ignore direct writes, as on the real site
    boxes.forEach((box) => box.addEventListener('input', render))

    await runAutofill(initState([], { withTotp: true }))

    expect(boxes.map((box) => box.value).join('')).toBe(TOTP_CODE)
  })

  it('writes the whole code once into a designated entry box', async () => {
    // Radix / Vuetify / Clerk give one box maxlength=6 so the widget itself
    // spreads the code across the rest
    setPage(
      `<div class="otp-group">${[0, 1, 2, 3, 4, 5]
        .map(
          (i) =>
            `<input id="s${i}" class="slot" type="text" inputmode="numeric"
               maxlength="${i === 0 ? 6 : 1}"
               autocomplete="${i === 0 ? 'one-time-code' : 'off'}">`
        )
        .join('')}</div>`,
      { url: '/2fa' }
    )

    // stand in for the widget distributing the code on input
    const boxes = [0, 1, 2, 3, 4, 5].map((i) => inputById(`s${i}`))
    boxes[0].addEventListener('input', () => {
      if (boxes[0].value.length === 6) {
        boxes.forEach((box, i) => {
          box.value = TOTP_CODE[i]
        })
      }
    })

    await runAutofill(initState([], { withTotp: true }))

    expect(boxes.map((box) => box.value).join('')).toBe(TOTP_CODE)
  })

  it('falls back to one box at a time when the entry box does not distribute', async () => {
    setPage(
      `<div class="otp-group">${[0, 1, 2, 3, 4, 5]
        .map(
          (i) =>
            `<input id="s${i}" class="slot" type="text" inputmode="numeric"
               maxlength="${i === 0 ? 6 : 1}"
               autocomplete="${i === 0 ? 'one-time-code' : 'off'}">`
        )
        .join('')}</div>`,
      { url: '/2fa' }
    )

    await runAutofill(initState([], { withTotp: true }))

    expect(
      [0, 1, 2, 3, 4, 5].map((i) => inputById(`s${i}`).value).join('')
    ).toBe(TOTP_CODE)
  })

  it('fills a widget that appears only after the initial scan', async () => {
    setPage(`<div id="root"></div>`, { url: '/2fa' })

    await runAutofill(initState([], { withTotp: true }))

    document.body.innerHTML = BITFINEX_2FA
    bodyInputChangeEmitter.emit('inputAdded', inputById('otp-0'))
    await vi.advanceTimersByTimeAsync(600)

    expect(
      [0, 1, 2, 3, 4, 5].map((i) => inputById(`otp-${i}`).value).join('')
    ).toBe(TOTP_CODE)
  })
})

describe('single field 2FA', () => {
  it('still fills a manually learned TOTP field with no recognizable attributes', async () => {
    setPage('<input id="field" type="text">', { url: '/2fa' })
    await runAutofill(
      initState(
        [
          {
            domPath: '#field',
            domOrdinal: 0,
            kind: WebInputType.TOTP,
            host: 'example.com',
            url: '/2fa',
            createdAt: '2026-01-01'
          }
        ],
        { withTotp: true }
      )
    )
    expect(inputById('field').value).toBe(TOTP_CODE)
  })

  it('fills a plain one-time-code input', async () => {
    setPage(
      `<form><input id="otp" type="text" inputmode="numeric" maxlength="6"
         autocomplete="one-time-code" /></form>`,
      { url: '/2fa' }
    )

    await runAutofill(initState([], { withTotp: true }))

    expect(inputById('otp').value).toBe(TOTP_CODE)
  })

  it('fills the real input hidden behind fake digit boxes', async () => {
    // input-otp powers shadcn, Clerk and Supabase; Stripe and Shopify do the same
    setPage(
      `<div data-input-otp-container>
        ${[0, 1, 2, 3, 4, 5]
          .map(() => `<div data-slot="input-otp-slot"></div>`)
          .join('')}
        <div style="position:absolute;inset:0;pointer-events:none">
          <input id="otp" data-input-otp autocomplete="one-time-code"
                 inputmode="numeric" maxlength="6" spellcheck="false">
        </div>
      </div>`,
      { url: '/2fa' }
    )

    await runAutofill(initState([], { withTotp: true }))

    expect(inputById('otp').value).toBe(TOTP_CODE)
  })

  it('fills an okta style field even though autocomplete is off', async () => {
    setPage(
      `<form><input id="otp" type="text" inputmode="numeric" autocomplete="off"
         name="credentials.passcode" /></form>`,
      { url: '/2fa' }
    )

    await runAutofill(initState([], { withTotp: true }))

    expect(inputById('otp').value).toBe(TOTP_CODE)
  })

  it('does not touch the password field of a login form', async () => {
    setPage(
      `<form>
        <input id="user" type="text" autocomplete="username" />
        <input id="pw" type="password" autocomplete="current-password" />
      </form>`,
      { url: '/login' }
    )

    await runAutofill(initState([], { withTotp: true }))

    expect(inputById('pw').value).toBe(STORED_PASSWORD)
    expect(inputById('pw').value).not.toBe(TOTP_CODE)
  })
})

describe('auto-submit', () => {
  const submitSpy = vi.fn()

  const loginPage = (extra = '') =>
    setPage(
      `<form>
        <input id="user" type="text" autocomplete="username" />
        <input id="pw" type="password" autocomplete="current-password" />
        <button id="submit" type="submit">Sign in</button>
      </form>${extra}`,
      { url: '/login' }
    )

  beforeEach(() => {
    submitSpy.mockClear()
  })

  it('submits a high confidence login form', async () => {
    loginPage()
    document.getElementById('submit')!.addEventListener('click', submitSpy)

    await runAutofill()

    expect(submitSpy).toHaveBeenCalledTimes(1)
  })

  it('never submits a form it could only classify structurally', async () => {
    setPage(
      `<form id="login-form">
        <input id="user" type="email" name="email" />
        <input id="pw" type="password" />
        <button id="submit" type="submit">Přihlásit</button>
      </form>`,
      { url: '/login', lang: 'cs' }
    )
    document.getElementById('submit')!.addEventListener('click', submitSpy)

    await runAutofill()

    // low confidence still fills, it just must not press the button
    expect(inputById('pw').value).toBe(STORED_PASSWORD)
    expect(submitSpy).not.toHaveBeenCalled()
  })
})

describe('selected account on multi-step login', () => {
  const googlePasswordInput = `<input id="password" type="password" class="whsOnd zHQkBf" jsname="YPqjbf" autocomplete="current-password webauthn" spellcheck="false" tabindex="0" aria-label="Enter your password" aria-describedby="c0" name="Passwd" aria-disabled="false" autocapitalize="off" data-initial-value="">`

  const googleCredentials = () => {
    const state = initState()
    const base = state.secretsForHost.loginCredentials[0]
    state.secretsForHost.loginCredentials = [
      {
        ...base,
        lastUsedAt: '2026-09-26T00:00:00.000Z',
        loginCredentials: {
          ...base.loginCredentials,
          username: 'other@gmail.com',
          password: 'wrong-account-password'
        }
      },
      {
        ...base,
        loginCredentials: {
          ...base.loginCredentials,
          username: 'capajj@gmail.com',
          password: 'selected-account-password'
        }
      }
    ]
    return state
  }

  const tenGoogleCredentials = () => {
    const state = googleCredentials()
    const base = state.secretsForHost.loginCredentials[0]
    for (let index = 0; index < 8; index++) {
      state.secretsForHost.loginCredentials.push({
        ...base,
        id: `google-account-${index}`,
        loginCredentials: {
          ...base.loginCredentials,
          username: `account-${index}@gmail.com`,
          password: `account-password-${index}`
        }
      })
    }
    return state
  }

  const expectLiveGooglePasswordPicker = (state: IInitStateRes) => {
    const picker = renderLoginCredOption.mock.calls.at(-1)?.[0]
    expect(picker?.loginCredentials).toEqual(
      state.secretsForHost.loginCredentials
    )
    expect(findCredentialPickerInput(picker?.webInputs ?? [])).toBe(
      inputById('password')
    )
  }

  it.each([
    { identity: 'profile', mapping: 'missing' },
    { identity: 'profile', mapping: 'stale' },
    { identity: 'profile', mapping: 'matching' },
    { identity: 'hidden username', mapping: 'missing' },
    { identity: 'hidden username', mapping: 'stale' },
    { identity: 'hidden username', mapping: 'matching' }
  ])(
    'keeps the picker beside the Google password with $identity and $mapping mappings',
    async ({ identity, mapping }) => {
      const selectedAccount =
        identity === 'profile'
          ? '<div id="profileIdentifier">capajj@gmail.com</div>'
          : '<input type="email" autocomplete="username" value="capajj@gmail.com" style="display:none">'
      const page =
        identity === 'profile'
          ? `${selectedAccount}<form>${googlePasswordInput}</form>`
          : `<form>${selectedAccount}${googlePasswordInput}<input type="checkbox"></form>`
      setPage(page, {
        url: 'https://accounts.google.com/v3/signin/challenge/pwd'
      })
      const state = tenGoogleCredentials()
      if (mapping !== 'missing') {
        state.webInputs = [
          {
            domPath:
              mapping === 'matching'
                ? '[autocomplete="current-password webauthn"]'
                : '[autocomplete="current-password"]',
            domOrdinal: 0,
            kind: WebInputType.PASSWORD,
            host: 'accounts.google.com',
            url: 'https://accounts.google.com/v3/signin/challenge/pwd',
            createdAt: '2026-01-01'
          }
        ]
      }

      const stop = await runAutofill(state)

      expect(inputById('password').value).toBe('selected-account-password')
      expectLiveGooglePasswordPicker(state)
      stop()
    }
  )

  it('keeps both fields fillable when an account is chosen on a full login form', async () => {
    setPage(
      '<form><input id="user" autocomplete="username"><input id="password" type="password" autocomplete="current-password"></form>'
    )
    const state = tenGoogleCredentials()
    const stop = await runAutofill(state)
    const picker = renderLoginCredOption.mock.calls.at(-1)?.[0]
    expect(picker).toBeDefined()
    expect(inputById('user').value).toBe('')
    expect(inputById('password').value).toBe('')
    stop()

    // The picker starts a user-initiated autofill with the chosen account and
    // the live mappings it received from the initial scan.
    const chosenState = {
      ...state,
      secretsForHost: {
        ...state.secretsForHost,
        loginCredentials: [state.secretsForHost.loginCredentials[1]]
      },
      webInputs: picker?.webInputs ?? []
    }
    const stopSelected = await runAutofill(chosenState, {
      userInitiated: true
    })

    expect(inputById('user').value).toBe('capajj@gmail.com')
    expect(inputById('password').value).toBe('selected-account-password')
    stopSelected()
  })

  it('adds the picker when the Google password step appears after the initial scan', async () => {
    setPage(
      '<div id="profileIdentifier">capajj@gmail.com</div><input type="text" name="search">',
      { url: 'https://accounts.google.com/v3/signin/challenge/pwd' }
    )
    const state = tenGoogleCredentials()
    const stop = await runAutofill(state)
    document.body.insertAdjacentHTML(
      'beforeend',
      `<form>${googlePasswordInput}<input id="show-password" type="checkbox"></form>`
    )
    bodyInputChangeEmitter.emit('inputAdded', inputById('password'))
    bodyInputChangeEmitter.emit('inputAdded', inputById('show-password'))
    await vi.advanceTimersByTimeAsync(600)

    expect(inputById('password').value).toBe('selected-account-password')
    expectLiveGooglePasswordPicker(state)
    stop()
  })

  it('fills the account explicitly chosen in the picker even when Google shows a different account', async () => {
    setPage(
      `<div id="profileIdentifier">capajj@gmail.com</div><form>${googlePasswordInput}</form>`,
      { url: 'https://accounts.google.com/v3/signin/challenge/pwd' }
    )
    const state = googleCredentials()
    state.secretsForHost.loginCredentials = [
      state.secretsForHost.loginCredentials[0]
    ]

    const stop = await runAutofill(state, { userInitiated: true })

    expect(inputById('password').value).toBe('wrong-account-password')
    stop()
  })

  it('does not automatically fill a sole saved account that differs from Google’s selection', async () => {
    setPage(
      `<div id="profileIdentifier">capajj@gmail.com</div><form>${googlePasswordInput}</form>`,
      { url: 'https://accounts.google.com/v3/signin/challenge/pwd' }
    )
    const state = googleCredentials()
    state.secretsForHost.loginCredentials = [
      state.secretsForHost.loginCredentials[0]
    ]

    const stop = await runAutofill(state)

    expect(inputById('password').value).toBe('')
    expectLiveGooglePasswordPicker(state)
    stop()
  })

  it.each([
    '<input id="password" type="password" autocomplete="new-password">',
    '<input id="code" type="text" autocomplete="one-time-code" inputmode="numeric" maxlength="6">'
  ])(
    'does not add an account picker to %s with ten saved accounts',
    async (input) => {
      setPage(`<form>${input}</form>`, {
        url: 'https://accounts.google.com/v3/signin/challenge/pwd'
      })

      const stop = await runAutofill(tenGoogleCredentials())

      expect(renderLoginCredOption).not.toHaveBeenCalled()
      stop()
    }
  )

  it.each([false, true])(
    'matches the selected Google email with learned selectors=%s',
    async (learned) => {
      setPage(
        `<div id="profileIdentifier">capajj@gmail.com</div>
      <form><input id="password" type="password" autocomplete="current-password"></form>`,
        { url: 'https://accounts.google.com/v3/signin/challenge/pwd' }
      )
      const state = googleCredentials()
      if (learned)
        state.webInputs = [
          {
            domPath: '#password',
            domOrdinal: 0,
            kind: WebInputType.PASSWORD
          }
        ] as IInitStateRes['webInputs']
      const stop = await runAutofill(state)
      expect(inputById('password').value).toBe('selected-account-password')
      stop?.()
    }
  )

  it('uses the hidden Google username even with extra helper fields', async () => {
    setPage(
      `<form><input type="email" autocomplete="username" value="CAPAJJ@gmail.com" style="display:none">
      <input id="password" type="password" autocomplete="current-password"><input type="checkbox"></form>`,
      { url: 'https://accounts.google.com/v3/signin/challenge/pwd' }
    )
    const stop = await runAutofill(googleCredentials())
    expect(inputById('password').value).toBe('selected-account-password')
    stop?.()
  })

  it.each(['unknown@gmail.com', 'notcapajj@gmail.com'])(
    'offers a choice when %s has no exact saved account',
    async (email) => {
      setPage(
        `<div id="profileIdentifier">${email}</div>
      <form><input id="password" type="password" autocomplete="current-password"></form>`,
        { url: 'https://accounts.google.com/v3/signin/challenge/pwd' }
      )
      const state = googleCredentials()
      state.webInputs = [
        { domPath: '#password', domOrdinal: 0, kind: WebInputType.PASSWORD }
      ] as IInitStateRes['webInputs']
      const stop = await runAutofill(state)
      expect(inputById('password').value).toBe('')
      expect(renderLoginCredOption).toHaveBeenCalled()
      stop?.()
    }
  )

  it('preserves a chosen username on a normal login form with learned selectors', async () => {
    setPage(`<form><input id="user" autocomplete="username" value="capajj@gmail.com">
      <input id="password" type="password" autocomplete="current-password"></form>`)
    const state = googleCredentials()
    state.webInputs = [
      { domPath: '#user', domOrdinal: 0, kind: WebInputType.USERNAME },
      { domPath: '#password', domOrdinal: 0, kind: WebInputType.PASSWORD }
    ] as IInitStateRes['webInputs']
    const stop = await runAutofill(state)
    expect(inputById('user').value).toBe('capajj@gmail.com')
    expect(inputById('password').value).toBe('selected-account-password')
    stop?.()
  })
})
