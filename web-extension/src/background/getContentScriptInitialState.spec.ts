import browser from 'webextension-polyfill'
import {
  EncryptedSecretType,
  WebInputType
} from '@shared/generated/graphqlBaseTypes'
import { matchesCredentialHost } from '@shared/urlUtils'
import type { ILoginSecret, ITOTPSecret } from '@src/util/useDeviceState'
import { getAutofillSender } from './autofillSender'
import { getContentScriptInitialState } from './getContentScriptInitialState'
import {
  capturedInputsByDocument,
  capturedInputsByNavigation,
  saveLoginModalsStates,
  clearAutofillPageState,
  clearCompletedCaptureState,
  PENDING_SAVE_MODAL_TTL_MS,
  setPendingSaveLoginModal,
  setNavigationCapturedInputs
} from './autofillPageState'
import { getNavigationStateKey } from './autofillSender'

const { session, device, preference, decrypt } = vi.hoisted(() => {
  const decrypt = vi.fn()
  const decryptedSecrets: (ILoginSecret | ITOTPSecret)[] = []
  const session = {
    masterEncryptionKey: 'synthetic-key',
    secrets: [{ kind: 'LOGIN_CREDENTIALS' }],
    decryptedSecrets,
    autofillForbiddenUrlPatterns: '',
    getSecretsDecryptedByTLD: decrypt
  }
  const device: {
    state: typeof session | null
    ensureUnlocked: ReturnType<typeof vi.fn>
  } = {
    state: session,
    ensureUnlocked: vi.fn()
  }
  return { session, device, decrypt, preference: vi.fn() }
})
vi.mock('./ExtensionDevice', () => ({ device }))
vi.mock('./getWebInputsForUrl', () => ({ getWebInputsForUrl: () => [] }))
vi.mock('./autofillPagePause', () => ({
  isAutofillPausedForPage: async () => false
}))
vi.mock('@src/util/autofillCredentialsPreference', () => ({
  getAutofillCredentialsEnabled: preference
}))

const login = {
  id: 'synthetic-login',
  kind: 'LOGIN_CREDENTIALS',
  createdAt: '2026-11-11T00:00:00Z',
  loginCredentials: {
    username: 'test@example.com',
    password: 'synthetic-password',
    url: 'https://example.com',
    label: 'Example'
  }
}

beforeEach(() => {
  device.state = session
  session.masterEncryptionKey = 'synthetic-key'
  session.decryptedSecrets = []
  device.ensureUnlocked.mockImplementation(async () => Boolean(device.state))
  decrypt.mockResolvedValue([login])
  preference.mockResolvedValue(true)
  clearAutofillPageState()
})

it('returns credentials only for an unlocked, enabled session', async () => {
  expect(
    (await getContentScriptInitialState('https://example.com', 9))
      .secretsForHost.loginCredentials
  ).toEqual([login])
  preference.mockResolvedValue(false)
  expect(
    (await getContentScriptInitialState('https://example.com', 9))
      .secretsForHost.loginCredentials
  ).toEqual([])
})

it('discards decryption that finishes after a lock', async () => {
  decrypt.mockImplementation(async () => {
    device.state = null
    return [login]
  })
  const state = await getContentScriptInitialState('https://example.com', 9)
  expect(state.extensionDeviceReady).toBe(false)
  expect(state.secretsForHost.loginCredentials).toEqual([])
})

it('discards credentials if the account changes during the storage read', async () => {
  preference.mockImplementation(async () => {
    device.state = { ...session }
    return true
  })
  expect(
    (await getContentScriptInitialState('https://example.com', 9))
      .secretsForHost.loginCredentials
  ).toEqual([])
})

it('scopes saved forms to their requesting document and clears all transient state', async () => {
  saveLoginModalsStates.set('9:document-one', {
    username: 'one',
    password: 'synthetic-one'
  })
  capturedInputsByDocument.set('9:document-one', [])
  expect(
    (
      await getContentScriptInitialState(
        'https://example.com',
        9,
        '9:document-two'
      )
    ).saveLoginModalsState
  ).toBeUndefined()
  clearAutofillPageState()
  expect(saveLoginModalsStates.size).toBe(0)
  expect(capturedInputsByDocument.size).toBe(0)
})

const loginFor = (
  url: string,
  username = 'test@example.com'
): ILoginSecret => ({
  id: `login ${username} ${url}`,
  kind: EncryptedSecretType.LOGIN_CREDENTIALS,
  encrypted: 'synthetic-ciphertext',
  createdAt: '2026-11-11T00:00:00Z',
  loginCredentials: {
    label: url,
    username,
    password: `password for ${url}`,
    url,
    iconUrl: null
  }
})

const totpFor = (url: string | null): ITOTPSecret => ({
  id: `totp ${url}`,
  kind: EncryptedSecretType.TOTP,
  encrypted: 'synthetic-ciphertext',
  createdAt: '2026-11-11T00:00:00Z',
  totp: {
    label: 'Authenticator',
    secret: 'JBSWY3DPEHPK3PXP',
    digits: 6,
    period: 30,
    url,
    iconUrl: null
  }
})

/** Matches hosts the way the vault does, so only the scheme rule is under test. */
const useVault = (secrets: (ILoginSecret | ITOTPSecret)[]) => {
  session.decryptedSecrets = secrets
  decrypt.mockImplementation(async (host: string) =>
    secrets.filter((secret) =>
      matchesCredentialHost(
        host,
        secret.kind === EncryptedSecretType.TOTP
          ? (secret.totp.url ?? '')
          : secret.loginCredentials.url
      )
    )
  )
}

describe('a plain-http page, which anyone on the network can serve', () => {
  it('gets no secrets, whatever scheme they were saved with', async () => {
    const httpsLogin = loginFor('https://example.com')
    const schemeLess = loginFor('example.com', 'prompt@example.com')
    const httpLogin = loginFor('http://example.com', 'http@example.com')
    const totp = totpFor('http://example.com')
    useVault([httpsLogin, schemeLess, httpLogin, totp])

    const state = await getContentScriptInitialState(
      'http://example.com/login',
      9
    )
    expect(state.autofillEnabled).toBe(true)
    expect(state.secretsForHost).toEqual({
      loginCredentials: [],
      totpSecrets: []
    })
    expect(decrypt).not.toHaveBeenCalled()

    const httpsState = await getContentScriptInitialState(
      'https://example.com/login',
      9
    )
    expect(httpsState.secretsForHost).toEqual({
      loginCredentials: [httpsLogin, schemeLess, httpLogin],
      totpSecrets: [totp]
    })
  })
})

it.each(['http://localhost:3000/login', 'http://127.0.0.1:3000/login'])(
  'keeps autofilling local development on %s',
  async (localUrl) => {
    const { hostname } = new URL(localUrl)
    const savedFromPrompt = loginFor(hostname)
    const savedForHttp = loginFor(`http://${hostname}:3000`, 'dev@example.com')
    useVault([savedFromPrompt, savedForHttp])

    const state = await getContentScriptInitialState(localUrl, 9)
    expect(state.secretsForHost.loginCredentials).toEqual([
      savedFromPrompt,
      savedForHttp
    ])
  }
)

it('keeps a pending login on its origin when the browser has no document ids', async () => {
  // Firefox: every top-level document of the tab is frame 0 without a documentId.
  const topDocument = (url: string) =>
    getAutofillSender({
      id: browser.runtime.id,
      url,
      frameId: 0,
      tab: {
        id: 9,
        url,
        index: 0,
        active: true,
        highlighted: true,
        pinned: false,
        incognito: false
      }
    })!
  const pending = { username: 'one', password: 'synthetic-one' }
  saveLoginModalsStates.set(
    topDocument('https://example.com/login').key,
    pending
  )

  const stateAt = async (url: string) => {
    const { key } = topDocument(url)
    return (await getContentScriptInitialState(url, 9, key))
      .saveLoginModalsState
  }
  expect(await stateAt('https://example.com/welcome')).toEqual(pending)
  expect(await stateAt('http://example.com/login')).toBeUndefined()
  expect(await stateAt('https://unrelated.example.net/')).toBeUndefined()
})

describe('navigation-surviving password change prompts', () => {
  it('survives a full-page reload with a new Chromium documentId and same-site HTTPS subdomain redirect', async () => {
    const navKey = getNavigationStateKey(
      9,
      'https://accounts.example.com/settings/password'
    )!
    const pending = {
      username: 'test@example.com',
      password: 'new-rotated-password',
      currentPassword: 'synthetic-password',
      mode: 'update' as const,
      matchedSecretId: login.id,
      sourceUrl: 'https://accounts.example.com/settings/password'
    }
    setPendingSaveLoginModal(9, navKey, pending)
    setNavigationCapturedInputs(9, navKey, [
      {
        cssSelector: '#current',
        domOrdinal: 0,
        type: 'input',
        kind: WebInputType.PASSWORD,
        inputted: 'synthetic-password'
      },
      {
        cssSelector: '#next',
        domOrdinal: 0,
        type: 'input',
        kind: WebInputType.NEW_PASSWORD,
        inputted: 'new-rotated-password'
      },
      {
        cssSelector: '#confirm',
        domOrdinal: 0,
        type: 'input',
        kind: WebInputType.NEW_PASSWORD_CONFIRMATION,
        inputted: 'new-rotated-password'
      }
    ])

    const afterReload = await getContentScriptInitialState(
      'https://accounts.example.com/settings/done',
      9,
      '9:fresh-chromium-doc-2:https://accounts.example.com',
      true
    )
    expect(afterReload.saveLoginModalsState).toMatchObject(pending)
    expect(afterReload.previousCapturedInputEvents).toEqual([
      expect.objectContaining({
        kind: WebInputType.PASSWORD,
        inputted: 'synthetic-password'
      })
    ])

    const afterSubdomainRedirect = await getContentScriptInitialState(
      'https://app.example.com/dashboard',
      9,
      '9:fresh-chromium-doc-3:https://app.example.com',
      true
    )
    expect(afterSubdomainRedirect.saveLoginModalsState).toMatchObject(pending)

    clearCompletedCaptureState(
      navKey,
      '9:fresh-chromium-doc-3:https://app.example.com'
    )
    const afterCompleted = await getContentScriptInitialState(
      'https://app.example.com/login',
      9,
      '9:fresh-chromium-doc-4:https://app.example.com',
      true
    )
    expect(afterCompleted.saveLoginModalsState).toBeUndefined()
    expect(afterCompleted.previousCapturedInputEvents).toBeUndefined()
  })

  it('never leaks across tabs, subframes, private suffixes, scheme downgrades, or other sites', async () => {
    const navKey = getNavigationStateKey(
      9,
      'https://alice.github.io/settings/password'
    )!
    const pending = {
      username: 'alice@example.com',
      password: 'rotated-password',
      mode: 'update' as const,
      matchedSecretId: login.id
    }
    setPendingSaveLoginModal(9, navKey, pending)

    // Different tab on the exact same URL gets nothing.
    expect(
      (
        await getContentScriptInitialState(
          'https://alice.github.io/settings/done',
          10,
          '10:doc-1:https://alice.github.io',
          true
        )
      ).saveLoginModalsState
    ).toBeUndefined()

    // Subframe on the same tab & origin gets nothing.
    expect(
      (
        await getContentScriptInitialState(
          'https://alice.github.io/settings/done',
          9,
          '9:iframe-doc:https://alice.github.io',
          false
        )
      ).saveLoginModalsState
    ).toBeUndefined()

    // Sibling private-suffix tenant gets nothing AND clears the old tab state.
    expect(
      (
        await getContentScriptInitialState(
          'https://bob.github.io/settings/done',
          9,
          '9:doc-2:https://bob.github.io',
          true
        )
      ).saveLoginModalsState
    ).toBeUndefined()
    expect(saveLoginModalsStates.size).toBe(0)
    expect(capturedInputsByNavigation.size).toBe(0)
  })

  it('drops expired prompts and prompts whose secret already holds the new password', async () => {
    const navKey = getNavigationStateKey(9, 'https://example.com/settings')!
    setPendingSaveLoginModal(
      9,
      navKey,
      {
        username: 'test@example.com',
        password: 'expired-password',
        mode: 'update',
        matchedSecretId: login.id,
        createdAt: Date.now() - PENDING_SAVE_MODAL_TTL_MS - 1_000
      },
      Date.now()
    )
    expect(
      (
        await getContentScriptInitialState(
          'https://example.com/done',
          9,
          '9:doc-2:https://example.com',
          true
        )
      ).saveLoginModalsState
    ).toBeUndefined()

    // Already synced with the same password -> cleared automatically.
    setPendingSaveLoginModal(9, navKey, {
      username: 'test@example.com',
      password: 'synthetic-password',
      mode: 'update',
      matchedSecretId: login.id
    })
    expect(
      (
        await getContentScriptInitialState(
          'https://example.com/done',
          9,
          '9:doc-3:https://example.com',
          true
        )
      ).saveLoginModalsState
    ).toBeUndefined()
  })
})
