import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest'
import {
  EncryptedSecretType,
  WebInputType
} from '@shared/generated/graphqlBaseTypes'
import type { ILoginSecret } from '@src/util/useDeviceState'
import { resetLanguageCache } from './classifyPasswordForm'
import { clearPasswordCaptureSession } from './passwordCapture'
import { domRecorder } from './contentScript'
import { trpc } from './connectTRPC'
import {
  contentScriptRender,
  recordInputs,
  showSavePromptIfAppropriate,
  stopRecordingInputs
} from './contentScriptRender'

const mocks = vi.hoisted(() => ({
  renderSaveCredentialsForm: vi.fn().mockResolvedValue(undefined),
  renderLoginCredOption: vi.fn()
}))

vi.mock('./renderSaveCredentialsForm', () => ({
  renderSaveCredentialsForm: mocks.renderSaveCredentialsForm,
  removeSaveCredentialsForm: vi.fn()
}))
vi.mock('./renderLoginCredOption', () => ({
  renderLoginCredOption: mocks.renderLoginCredOption,
  removeLoginCredOption: vi.fn()
}))
vi.mock('./connectTRPC', () => ({
  trpc: {
    saveCapturedInputEvents: { mutate: vi.fn().mockResolvedValue(undefined) },
    getContentScriptInitialState: { query: vi.fn().mockResolvedValue(null) }
  }
}))
vi.mock('./isElementInViewport', () => ({
  isElementVisibleInViewport: (el: HTMLElement) => el.isConnected,
  isElementRendered: (el: HTMLElement) => el.isConnected,
  isElementInViewport: () => true,
  isHidden: () => false
}))
vi.mock('./renderToast', () => ({ renderToast: vi.fn(), recordDiv: null }))
vi.mock('./renderItemPopup', () => ({
  renderItemPopup: vi.fn(),
  removeItemPopup: vi.fn()
}))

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

const makeLogin = (
  id: string,
  username: string,
  password: string
): ILoginSecret => ({
  id,
  kind: EncryptedSecretType.LOGIN_CREDENTIALS,
  encrypted: `enc-${id}`,
  createdAt: '2026-01-01T00:00:00.000Z',
  loginCredentials: {
    username,
    password,
    url: 'example.com',
    label: `${username} | example.com`,
    iconUrl: null
  }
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
  domRecorder.clearCapturedEvents()
  clearPasswordCaptureSession()
  vi.clearAllMocks()
}

beforeEach(() => {
  setPage('')
})

describe('showSavePromptIfAppropriate', () => {
  const personal = makeLogin(
    'secret-personal',
    'personal@example.com',
    'old-personal-pw'
  )
  const work = makeLogin('secret-work', 'work@example.com', 'old-work-pw')

  it('captures current vs new password live on submit and matches the exact existing credential', async () => {
    setPage(`
      <header><a href="/logout">Log out</a></header>
      <h2>Change password</h2>
      <form id="change-pw">
        <input id="current" type="password" autocomplete="current-password" />
        <input id="next" type="password" autocomplete="new-password" />
        <input id="confirm" type="password" autocomplete="new-password" />
        <button type="submit">Update password</button>
      </form>
    `)
    const form = document.getElementById('change-pw') as HTMLFormElement
    ;(document.getElementById('current') as HTMLInputElement).value =
      'old-work-pw'
    ;(document.getElementById('next') as HTMLInputElement).value =
      'brand-new-work-pw'
    ;(document.getElementById('confirm') as HTMLInputElement).value =
      'brand-new-work-pw'

    await showSavePromptIfAppropriate(
      { loginCredentials: [personal, work], totpSecrets: [] },
      { scope: form, isExplicitSubmit: true }
    )

    expect(mocks.renderSaveCredentialsForm).toHaveBeenCalledWith(
      'work@example.com',
      'brand-new-work-pw',
      expect.arrayContaining([
        expect.objectContaining({
          kind: WebInputType.PASSWORD,
          inputted: 'old-work-pw'
        }),
        expect.objectContaining({
          kind: WebInputType.NEW_PASSWORD,
          inputted: 'brand-new-work-pw'
        }),
        expect.objectContaining({
          kind: WebInputType.NEW_PASSWORD_CONFIRMATION,
          inputted: 'brand-new-work-pw'
        })
      ]),
      expect.objectContaining({
        mode: 'update',
        matchedSecretId: work.id,
        matchReason: 'current-password',
        currentPassword: 'old-work-pw',
        persist: true
      })
    )
  })

  it('uses previous step captured current password on a multi-step reset flow', async () => {
    setPage(
      `<form id="step2">
        <input id="next" type="password" autocomplete="new-password" />
        <input id="confirm" type="password" autocomplete="new-password" />
        <button type="submit">Save new password</button>
      </form>`,
      '/settings/password/step-2'
    )
    const form = document.getElementById('step2') as HTMLFormElement
    ;(document.getElementById('next') as HTMLInputElement).value =
      'multi-step-new-pw'
    ;(document.getElementById('confirm') as HTMLInputElement).value =
      'multi-step-new-pw'

    await showSavePromptIfAppropriate(
      { loginCredentials: [personal, work], totpSecrets: [] },
      {
        scope: form,
        previousCapturedInputEvents: [
          {
            cssSelector: '#verify-current',
            domOrdinal: 0,
            type: 'input',
            kind: WebInputType.PASSWORD,
            inputted: 'old-work-pw'
          }
        ],
        isExplicitSubmit: true
      }
    )

    expect(mocks.renderSaveCredentialsForm).toHaveBeenCalledWith(
      'work@example.com',
      'multi-step-new-pw',
      expect.any(Array),
      expect.objectContaining({
        mode: 'update',
        matchedSecretId: work.id,
        matchReason: 'current-password',
        currentPassword: 'old-work-pw'
      })
    )
  })

  it('does not prompt when confirmation password mismatches or is still empty', async () => {
    setPage(`
      <form id="change-pw">
        <input id="current" type="password" autocomplete="current-password" />
        <input id="next" type="password" autocomplete="new-password" />
        <input id="confirm" type="password" autocomplete="new-password" />
      </form>
    `)
    const form = document.getElementById('change-pw') as HTMLFormElement
    ;(document.getElementById('current') as HTMLInputElement).value =
      'old-work-pw'
    ;(document.getElementById('next') as HTMLInputElement).value = 'new-pw-1'

    await showSavePromptIfAppropriate(
      { loginCredentials: [work], totpSecrets: [] },
      { scope: form, isExplicitSubmit: true }
    )
    expect(mocks.renderSaveCredentialsForm).not.toHaveBeenCalled()

    ;(document.getElementById('confirm') as HTMLInputElement).value = 'new-pw-2'
    await showSavePromptIfAppropriate(
      { loginCredentials: [work], totpSecrets: [] },
      { scope: form, isExplicitSubmit: true }
    )
    expect(mocks.renderSaveCredentialsForm).not.toHaveBeenCalled()
  })

  it('ignores stale NEW_PASSWORD events from an earlier flow during a subsequent login', async () => {
    setPage(
      `<form id="login">
        <input id="email" type="email" autocomplete="username" />
        <input id="pw" type="password" autocomplete="current-password" />
        <button type="submit">Sign in</button>
      </form>`,
      '/login'
    )
    const form = document.getElementById('login') as HTMLFormElement
    ;(document.getElementById('email') as HTMLInputElement).value =
      'personal@example.com'
    ;(document.getElementById('pw') as HTMLInputElement).value =
      'old-personal-pw'

    await showSavePromptIfAppropriate(
      { loginCredentials: [personal, work], totpSecrets: [] },
      {
        scope: form,
        previousCapturedInputEvents: [
          {
            cssSelector: '#new-password',
            domOrdinal: 0,
            type: 'input',
            kind: WebInputType.NEW_PASSWORD,
            inputted: 'work-rotated-password'
          }
        ],
        isExplicitSubmit: true
      }
    )

    expect(mocks.renderSaveCredentialsForm).not.toHaveBeenCalled()
  })

  it('restores a navigation-persisted update modal without re-persisting', () => {
    contentScriptRender({
      extensionDeviceReady: true,
      autofillEnabled: true,
      passwordCount: 2,
      webInputs: [],
      secretsForHost: { loginCredentials: [personal, work], totpSecrets: [] },
      saveLoginModalsState: {
        mode: 'update',
        matchedSecretId: work.id,
        username: 'work@example.com',
        password: 'rotated-after-nav',
        currentPassword: 'old-work-pw',
        sourceUrl: 'https://accounts.example.com/settings/password',
        capturedInputEvents: []
      }
    })

    expect(mocks.renderSaveCredentialsForm).toHaveBeenCalledWith(
      'work@example.com',
      'rotated-after-nav',
      [],
      expect.objectContaining({
        mode: 'update',
        matchedSecretId: work.id,
        sourceUrl: 'https://accounts.example.com/settings/password',
        persist: false,
        candidateSecrets: [
          expect.objectContaining({ id: work.id }),
          expect.objectContaining({ id: personal.id })
        ]
      })
    )
  })
})

describe('recordInputs', () => {
  afterEach(() => {
    stopRecordingInputs()
    vi.restoreAllMocks()
  })

  it('saves after two text or password clicks, ignoring other targets', () => {
    const addInputEvent = vi.spyOn(domRecorder, 'addInputEvent')
    const text = document.createElement('input')
    const password = document.createElement('input')
    password.type = 'password'
    const email = document.createElement('input')
    email.type = 'email'
    const div = Object.assign(document.createElement('div'), { type: 'text' })
    document.body.append(text, div, email, password)

    recordInputs(
      new KeyboardEvent('keydown', { key: 'q', ctrlKey: true, shiftKey: true })
    )
    text.click()
    div.click()
    email.click()

    expect(addInputEvent).toHaveBeenCalledTimes(1)
    expect(addInputEvent.mock.calls[0][0].element).toBe(text)
    expect(trpc.saveCapturedInputEvents.mutate).not.toHaveBeenCalled()

    password.click()

    expect(addInputEvent).toHaveBeenCalledTimes(2)
    expect(addInputEvent.mock.calls[1][0].element).toBe(password)
    expect(trpc.saveCapturedInputEvents.mutate).toHaveBeenCalledTimes(1)
  })
})
