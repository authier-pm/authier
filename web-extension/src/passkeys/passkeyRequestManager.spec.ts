import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PasskeyRequestManager,
  type PasskeyRepository,
  type PasskeySender,
  type PasskeyWindows
} from './passkeyRequestManager'
import { authorizePasskeyOrigin } from './relyingParty'
import { createPasskey, type PasskeyCreationOptions } from './webauthn'
import { fromBase64url } from './encoding'
import type { PasskeyData } from '@shared/passkeySchema'

const options: PasskeyCreationOptions = {
  challenge: 'Y2hhbGxlbmdl',
  rp: { id: 'example.com', name: 'Example' },
  user: { id: 'dXNlcg', name: 'alex@example.com', displayName: 'Alex' },
  pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
  authenticatorSelection: { userVerification: 'required' }
}
const website: PasskeySender = {
  id: 'extension',
  frameId: 0,
  url: 'https://example.com/login',
  tab: { id: 7, title: 'Example account settings' }
}
let manager: PasskeyRequestManager
let repository: PasskeyRepository
let windows: PasskeyWindows
let session: object | null
let passkeys: PasskeyData[]
let token: string
let tabUrl: string | undefined
const approval = (): PasskeySender => ({
  id: 'extension',
  url: windows.approvalUrl(token)
})
const start = () =>
  manager.begin({ requestId: 'request', operation: 'create', options }, website)
const startSignIn = () =>
  manager.begin(
    {
      requestId: 'request',
      operation: 'get',
      options: {
        challenge: 'bmV3LWNoYWxsZW5nZQ',
        rpId: 'example.com',
        userVerification: 'required'
      }
    },
    website
  )

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ origins: [] }))
  )
  session = {}
  passkeys = []
  token = ''
  tabUrl = website.url
  repository = {
    initialize: async () => undefined,
    identity: () => 'user:salt',
    session: () => session,
    allowUnlockedCreation: vi.fn(async () => false),
    verifyPassword: vi.fn(async (password: string) => {
      if (password !== 'correct')
        throw new DOMException('Incorrect master password.', 'NotAllowedError')
      session ??= {}
      return session
    }),
    list: vi.fn(async () => passkeys),
    save: vi.fn(async (passkey) => {
      passkeys.push(passkey)
    })
  }
  windows = {
    extensionId: 'extension',
    approvalUrl: (id) =>
      `chrome-extension://extension/js/passkey.html?request=${id}`,
    open: vi.fn(async (id) => {
      token = id
      return 10
    }),
    close: vi.fn(async () => undefined),
    activeTabUrl: vi.fn(async () => tabUrl)
  }
  manager = new PasskeyRequestManager(repository, windows)
})
afterEach(() => {
  manager.cancelTab(7)
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})
const opened = async () => {
  await vi.waitFor(() => expect(token).not.toBe(''))
}
const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((complete) => {
    resolve = complete
  })
  return { promise, resolve }
}

describe('trusted passkey ceremonies', () => {
  it('creates a Facebook-style passkey with related origin authorization and optional PRF', async () => {
    const origin = 'https://accountscenter.facebook.com'
    const facebook = { ...website, url: `${origin}/passkey/management` }
    tabUrl = facebook.url
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(Response.json({ origins: [origin] }))
    )
    const result = manager.begin(
      {
        requestId: 'facebook',
        operation: 'create',
        options: {
          ...options,
          rp: { id: 'accounts.meta.com', name: 'Meta' },
          pubKeyCredParams: [
            { type: 'public-key', alg: -7 },
            { type: 'public-key', alg: -257 },
            { type: 'public-key', alg: -8 }
          ],
          authenticatorSelection: {
            residentKey: 'preferred',
            userVerification: 'required'
          },
          extensions: {
            prf: { eval: { first: 'TWV0YVBhc3NrZXlTdGF0aWNQcmZJbnB1dFYx' } }
          },
          timeout: 600_000
        }
      },
      facebook
    )
    await opened()
    expect(await manager.view(token, approval())).toMatchObject({
      origin,
      rpId: 'accounts.meta.com'
    })
    await manager.verify(token, 'correct', approval())
    await manager.approve(token, undefined, approval())
    const reply = await result
    if (reply.status !== 'ok') throw new Error('Expected a created credential')
    expect(reply.credential.clientExtensionResults).toEqual({
      prf: { enabled: false }
    })
    expect(
      JSON.parse(
        new TextDecoder().decode(
          fromBase64url(reply.credential.response.clientDataJSON)
        )
      )
    ).toMatchObject({ origin, crossOrigin: false })
    expect(passkeys[0]).toMatchObject({
      rpId: 'accounts.meta.com',
      url: origin
    })
    expect(fetch).toHaveBeenCalledTimes(1)

    // A new ceremony checks authorization again, then offers and signs the same credential.
    token = ''
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(Response.json({ origins: [origin] }))
    )
    const assertion = manager.begin(
      {
        requestId: 'facebook-sign-in',
        operation: 'get',
        options: { challenge: options.challenge, rpId: 'accounts.meta.com' }
      },
      facebook
    )
    await opened()
    await manager.verify(token, 'correct', approval())
    expect((await manager.view(token, approval())).accounts).toHaveLength(1)
    await manager.approve(token, reply.credential.id, approval())
    expect(await assertion).toMatchObject({
      status: 'ok',
      credential: { id: reply.credential.id }
    })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('cancels while checking a related origin without opening approval', async () => {
    const lookup = deferred<Response>()
    const fetchDocument = vi.fn(() => lookup.promise)
    vi.stubGlobal('fetch', fetchDocument)
    const request = {
      requestId: 'related',
      operation: 'create' as const,
      options: { ...options, rp: { id: 'accounts.meta.com', name: 'Meta' } }
    }
    const result = manager.begin(request, website)
    await vi.waitFor(() => expect(fetchDocument).toHaveBeenCalled())
    await expect(
      manager.begin({ ...request, requestId: 'duplicate' }, website)
    ).rejects.toThrow('already open')
    manager.cancel('related', website)
    lookup.resolve(Response.json({ origins: ['https://example.com'] }))
    expect(await result).toMatchObject({ status: 'error' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(windows.open).not.toHaveBeenCalled()
    expect(repository.save).not.toHaveBeenCalled()
  })

  it('creates with UV set after explicit approval when this device allows an unlocked vault', async () => {
    repository.allowUnlockedCreation = async () => true
    const result = start()
    await opened()
    expect((await manager.view(token, approval())).verified).toBe(true)
    expect(repository.save).not.toHaveBeenCalled()
    await expect(manager.approve(token, undefined, website)).rejects.toThrow(
      'Only the Authier'
    )
    await manager.approve(token, undefined, approval())
    const reply = await result
    if (reply.status !== 'ok') throw new Error('Expected a created credential')
    expect(
      fromBase64url(reply.credential.response.authenticatorData)[32] & 0x04
    ).toBe(0x04)
    expect(repository.verifyPassword).not.toHaveBeenCalled()
    expect(repository.save).toHaveBeenCalledTimes(1)
  })

  it('still requires a password when creation is allowed but the vault is locked', async () => {
    repository.allowUnlockedCreation = async () => true
    session = null
    const result = start()
    await opened()
    expect((await manager.view(token, approval())).verified).toBe(false)
    await expect(manager.approve(token, undefined, approval())).rejects.toThrow(
      'Verify your master password'
    )
    await manager.verify(token, 'correct', approval())
    await manager.approve(token, undefined, approval())
    expect(await result).toMatchObject({ status: 'ok' })
  })

  it.each(['locked', 'new-session', 'setting', 'expired'])(
    'invalidates unlocked creation when %s changes before approval',
    async (change) => {
      repository.allowUnlockedCreation = async () => true
      const result = start()
      await opened()
      if (change === 'locked') session = null
      if (change === 'new-session') session = {}
      if (change === 'setting')
        repository.allowUnlockedCreation = async () => false
      if (change === 'expired') {
        vi.useFakeTimers()
        vi.setSystemTime(Date.now() + 60_001)
      }
      expect((await manager.view(token, approval())).verified).toBe(false)
      await expect(
        manager.approve(token, undefined, approval())
      ).rejects.toThrow('Verify your master password')
      expect(repository.save).not.toHaveBeenCalled()
      manager.dismiss(token, false, approval())
      await result
    }
  )

  it('withholds unlocked creation if the vault locks during persistence', async () => {
    repository.allowUnlockedCreation = async () => true
    repository.save = vi.fn(async () => {
      session = null
    })
    const result = start()
    await opened()
    await expect(manager.approve(token, undefined, approval())).rejects.toThrow(
      'vault was locked'
    )
    expect(await result).toMatchObject({ status: 'error' })
  })

  it('does not authorize a replacement session during the preference lookup', async () => {
    const preference = deferred<boolean>()
    repository.allowUnlockedCreation = vi.fn(() => preference.promise)
    const result = start()
    await vi.waitFor(() =>
      expect(repository.allowUnlockedCreation).toHaveBeenCalled()
    )
    session = {}
    preference.resolve(true)
    await opened()
    expect((await manager.view(token, approval())).verified).toBe(false)
    manager.dismiss(token, false, approval())
    await result
  })

  it('serializes approvals while rechecking the device preference', async () => {
    repository.allowUnlockedCreation = async () => true
    const result = start()
    await opened()
    const preference = deferred<boolean>()
    repository.allowUnlockedCreation = vi.fn(() => preference.promise)
    const approving = manager.approve(token, undefined, approval())
    await vi.waitFor(() =>
      expect(repository.allowUnlockedCreation).toHaveBeenCalled()
    )
    await expect(manager.approve(token, undefined, approval())).rejects.toThrow(
      'Please wait'
    )
    await expect(manager.verify(token, 'correct', approval())).rejects.toThrow(
      'Please wait'
    )
    preference.resolve(true)
    await approving
    expect(await result).toMatchObject({ status: 'ok' })
    expect(repository.save).toHaveBeenCalledTimes(1)
  })

  it('saves only after password verification and explicit extension approval', async () => {
    const result = start()
    await opened()
    await expect(manager.approve(token, undefined, approval())).rejects.toThrow(
      'Verify your master password'
    )
    await expect(
      manager.verify(token, 'incorrect', approval())
    ).rejects.toThrow('Incorrect master password')
    expect(repository.save).not.toHaveBeenCalled()
    const view = await manager.verify(token, 'correct', approval())
    expect(view).toMatchObject({
      verified: true,
      origin: 'https://example.com',
      rpId: 'example.com'
    })
    await manager.approve(token, undefined, approval())
    expect(await result).toMatchObject({
      status: 'ok',
      credential: { type: 'public-key' }
    })
    expect(passkeys).toHaveLength(1)
    expect(passkeys[0].label).toBe(
      'alex@example.com | Example account settings'
    )
    expect(JSON.stringify(view)).not.toContain('privateKey')
  })

  it('rejects forged approval and cross-origin/iframe requests', async () => {
    await expect(
      manager.begin(
        { requestId: 'x', operation: 'create', options },
        { ...website, frameId: 2 }
      )
    ).rejects.toThrow('top-level')
    tabUrl = 'https://evil.example.net/'
    await expect(
      manager.begin(
        { requestId: 'x', operation: 'create', options },
        { ...website, url: tabUrl }
      )
    ).resolves.toMatchObject({ status: 'error', name: 'SecurityError' })
    expect(windows.open).not.toHaveBeenCalled()
    tabUrl = website.url
    const result = start()
    await opened()
    await expect(manager.verify(token, 'correct', website)).rejects.toThrow(
      'Only the Authier'
    )
    await expect(
      manager.view(token, {
        id: 'another-extension',
        url: windows.approvalUrl(token)
      })
    ).rejects.toThrow('Only the Authier')
    await expect(
      manager.view(token, { ...approval(), frameId: 2 })
    ).rejects.toThrow('Only the Authier')
    manager.cancelTab(7)
    expect(await result).toMatchObject({ status: 'error' })
  })

  it('rejects approval if vault locks after verification', async () => {
    const result = start()
    await opened()
    await manager.verify(token, 'correct', approval())
    session = null
    await expect(manager.approve(token, undefined, approval())).rejects.toThrow(
      'Verify your master password'
    )
    expect(repository.save).not.toHaveBeenCalled()
    manager.cancelTab(7)
    await result
  })

  it('does not return registration success if persistence fails', async () => {
    repository.save = vi.fn(async () => {
      throw new Error('offline')
    })
    const result = start()
    await opened()
    await manager.verify(token, 'correct', approval())
    await expect(manager.approve(token, undefined, approval())).rejects.toThrow(
      'offline'
    )
    expect(await result).toMatchObject({
      status: 'error',
      name: 'NotAllowedError'
    })
  })

  it('rejects duplicate registrations without leaking existence before approval', async () => {
    const existing = await createPasskey(options, 'https://example.com', true)
    passkeys.push(existing.passkey)
    const result = manager.begin(
      {
        requestId: 'request',
        operation: 'create',
        options: {
          ...options,
          excludeCredentials: [
            { id: existing.passkey.credentialId, type: 'public-key' }
          ]
        }
      },
      website
    )
    await opened()
    await manager.verify(token, 'correct', approval())
    await expect(
      manager.approve(token, undefined, approval())
    ).rejects.toMatchObject({ name: 'InvalidStateError' })
    expect(repository.save).not.toHaveBeenCalled()
    expect(await result).toMatchObject({
      status: 'error',
      name: 'InvalidStateError'
    })
  })

  it.each([false, true])(
    'signs with the selected unlocked account when unlocked creation is %s',
    async (allowUnlockedCreation) => {
      repository.allowUnlockedCreation = vi.fn(
        async () => allowUnlockedCreation
      )
      passkeys.push(
        (await createPasskey(options, 'https://example.com', true)).passkey
      )
      const result = startSignIn()
      await opened()
      const view = await manager.view(token, approval())
      expect(view.verified).toBe(true)
      expect(view.accounts).toHaveLength(1)
      expect(JSON.stringify(view)).not.toContain('privateKey')
      expect(windows.close).not.toHaveBeenCalled()
      await expect(
        manager.approve(token, view.accounts[0].credentialId, website)
      ).rejects.toThrow('Only the Authier')
      await manager.approve(token, view.accounts[0].credentialId, approval())
      const reply = await result
      if (reply.status !== 'ok') throw new Error('Expected a signed credential')
      expect(reply.credential.id).toBe(passkeys[0].credentialId)
      expect(
        fromBase64url(reply.credential.response.authenticatorData)[32] & 0x04
      ).toBe(0x04)
      expect(JSON.stringify(reply)).not.toContain('privateKey')
      expect(repository.verifyPassword).not.toHaveBeenCalled()
      expect(repository.allowUnlockedCreation).not.toHaveBeenCalled()
      expect(repository.save).not.toHaveBeenCalled()
    }
  )

  it('requires the master password to sign in when the vault is locked', async () => {
    session = null
    passkeys.push(
      (await createPasskey(options, 'https://example.com', true)).passkey
    )
    const result = startSignIn()
    await opened()
    expect(await manager.view(token, approval())).toMatchObject({
      verified: false,
      accounts: []
    })
    await expect(
      manager.approve(token, passkeys[0].credentialId, approval())
    ).rejects.toThrow('Verify your master password')
    await expect(
      manager.verify(token, 'incorrect', approval())
    ).rejects.toThrow('Incorrect master password')
    const view = await manager.verify(token, 'correct', approval())
    expect(view.verified).toBe(true)
    expect(view.accounts).toHaveLength(1)
    await manager.approve(token, view.accounts[0].credentialId, approval())
    expect(await result).toMatchObject({
      status: 'ok',
      credential: { id: passkeys[0].credentialId }
    })
    expect(repository.save).not.toHaveBeenCalled()
  })

  it.each(['locked', 'new-session', 'expired'])(
    'invalidates unlocked sign-in when the session is %s before approval',
    async (change) => {
      passkeys.push(
        (await createPasskey(options, 'https://example.com', true)).passkey
      )
      const result = startSignIn()
      await opened()
      expect((await manager.view(token, approval())).verified).toBe(true)
      if (change === 'locked') session = null
      if (change === 'new-session') session = {}
      if (change === 'expired') {
        vi.useFakeTimers()
        vi.setSystemTime(Date.now() + 60_001)
      }
      expect(await manager.view(token, approval())).toMatchObject({
        verified: false,
        accounts: []
      })
      await expect(
        manager.approve(token, passkeys[0].credentialId, approval())
      ).rejects.toThrow('Verify your master password')
      manager.dismiss(token, false, approval())
      expect(await result).toMatchObject({ status: 'error' })
    }
  )

  it('does not authorize a replacement session during the initial sign-in lookup', async () => {
    passkeys.push(
      (await createPasskey(options, 'https://example.com', true)).passkey
    )
    const listing = deferred<PasskeyData[]>()
    repository.list = vi.fn(() => listing.promise)
    const result = startSignIn()
    await vi.waitFor(() => expect(repository.list).toHaveBeenCalled())
    session = {}
    listing.resolve(passkeys)
    await opened()
    expect(await manager.view(token, approval())).toMatchObject({
      verified: false,
      accounts: []
    })
    manager.dismiss(token, false, approval())
    await result
  })

  it('withholds an assertion if the vault locks during approval', async () => {
    passkeys.push(
      (await createPasskey(options, 'https://example.com', true)).passkey
    )
    const result = startSignIn()
    await opened()
    repository.list = vi.fn(async () => {
      session = null
      return passkeys
    })
    await expect(
      manager.approve(token, passkeys[0].credentialId, approval())
    ).rejects.toThrow('vault was locked')
    expect(await result).toMatchObject({ status: 'error' })
    expect(repository.verifyPassword).not.toHaveBeenCalled()
  })

  it('falls back without a matching passkey or an Authier account', async () => {
    expect(
      await manager.begin(
        {
          requestId: 'x',
          operation: 'get',
          options: { challenge: 'Y2hhbGxlbmdl' }
        },
        website
      )
    ).toEqual({ status: 'fallback' })
    repository.identity = () => null
    expect(await start()).toEqual({ status: 'fallback' })
    expect(windows.open).not.toHaveBeenCalled()
  })

  it('approves a Google RP passkey when a request also allows legacy AppID credentials', async () => {
    const googleOrigin = 'https://accounts.google.com'
    const { passkey } = await createPasskey(
      { ...options, rp: { id: 'google.com', name: 'Google' } },
      googleOrigin,
      true
    )
    passkeys.push(passkey)
    tabUrl = `${googleOrigin}/v3/signin/challenge/pk`
    const result = manager.begin(
      {
        requestId: 'google-sign-in',
        operation: 'get',
        options: {
          challenge: 'bmV3LWNoYWxsZW5nZQ',
          rpId: 'google.com',
          allowCredentials: [
            { type: 'public-key', id: 'bGVnYWN5LWtleQ', transports: ['usb'] },
            {
              type: 'public-key',
              id: passkey.credentialId,
              transports: ['internal']
            }
          ],
          userVerification: 'required',
          extensions: {
            appid: 'https://www.gstatic.com/securitykey/origins.json'
          }
        }
      },
      { ...website, url: tabUrl }
    )
    await opened()
    const view = await manager.view(token, approval())
    expect(view.verified).toBe(true)
    expect(view.accounts.map(({ credentialId }) => credentialId)).toEqual([
      passkey.credentialId
    ])
    await manager.approve(token, passkey.credentialId, approval())
    expect(await result).toMatchObject({
      status: 'ok',
      credential: {
        id: passkey.credentialId,
        clientExtensionResults: { appid: false }
      }
    })
    expect(repository.verifyPassword).not.toHaveBeenCalled()
  })

  it('leaves an AppID request for an unmatched legacy key with the native provider', async () => {
    const { passkey } = await createPasskey(
      options,
      'https://example.com',
      true
    )
    passkeys.push(passkey)
    expect(
      await manager.begin(
        {
          requestId: 'legacy-sign-in',
          operation: 'get',
          options: {
            challenge: options.challenge,
            rpId: 'example.com',
            allowCredentials: [{ type: 'public-key', id: 'bGVnYWN5LWtleQ' }],
            extensions: { appid: 'https://example.com/u2f' }
          }
        },
        website
      )
    ).toEqual({ status: 'fallback' })
    expect(windows.open).not.toHaveBeenCalled()
  })

  it('cancels only requests owned by the requesting tab', async () => {
    const result = start()
    await opened()
    manager.cancel('request', { ...website, tab: { id: 99 } })
    expect((await manager.view(token, approval())).verified).toBe(false)
    manager.cancel('request', website)
    expect(await result).toMatchObject({
      status: 'error',
      name: 'AbortError'
    })
  })

  it('blocks multiple approval windows in the same tab and cancels on close', async () => {
    const result = start()
    await opened()
    await expect(start()).rejects.toThrow('already open')
    manager.windowClosed(10)
    expect(await result).toMatchObject({
      status: 'error',
      name: 'NotAllowedError'
    })
    expect(windows.open).toHaveBeenCalledTimes(1)
  })

  it('invalidates the ceremony when the page navigates', async () => {
    const result = start()
    await opened()
    await manager.verify(token, 'correct', approval())
    tabUrl = 'https://example.net/login'
    await expect(manager.approve(token, undefined, approval())).rejects.toThrow(
      'website or vault changed'
    )
    expect(repository.save).not.toHaveBeenCalled()
    manager.cancelTab(7)
    await result
  })

  it('opens approval after a single-page app changed its route', async () => {
    // Meta Accounts Center: sender.url keeps the page that was loaded first.
    const origin = 'https://accountscenter.meta.com'
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ origins: [origin] }))
    )
    const { passkey } = await createPasskey(
      { ...options, rp: { id: 'accounts.meta.com', name: 'Meta' } },
      await authorizePasskeyOrigin('accounts.meta.com', origin),
      true
    )
    passkeys.push(passkey)
    tabUrl = `${origin}/password_and_security/two_factor`
    const result = manager.begin(
      {
        requestId: 'request',
        operation: 'get',
        options: {
          challenge: options.challenge,
          rpId: 'accounts.meta.com',
          allowCredentials: [{ type: 'public-key', id: passkey.credentialId }],
          userVerification: 'required',
          timeout: 60_000
        }
      },
      { ...website, url: `${origin}/password_and_security/` }
    )
    await opened()
    await manager.approve(token, passkey.credentialId, approval())
    expect(await result).toMatchObject({
      status: 'ok',
      credential: { id: passkey.credentialId }
    })
  })

  it('stays open when the page changes its route during approval', async () => {
    const result = start()
    await opened()
    tabUrl = 'https://example.com/login?step=passkey#approve'
    manager.tabNavigated(7, tabUrl)
    await manager.verify(token, 'correct', approval())
    await manager.approve(token, undefined, approval())
    expect(await result).toMatchObject({ status: 'ok' })
  })

  it.each([
    'https://example.net/login',
    'https://accounts.example.com/login',
    'https://example.com:8443/login',
    'http://example.com/login',
    'about:blank'
  ])('closes approval when the tab navigates to %s', async (url) => {
    const result = start()
    await opened()
    manager.tabNavigated(99, url)
    expect((await manager.view(token, approval())).operation).toBe('create')
    manager.tabNavigated(7, url)
    expect(await result).toMatchObject({
      status: 'error',
      name: 'NotAllowedError'
    })
    await vi.waitFor(() => expect(windows.close).toHaveBeenCalledWith(10))
  })

  it.each([undefined, 'https://example.net/', 'about:blank'])(
    'does not open approval when the active tab shows %s',
    async (url) => {
      tabUrl = url
      expect(await start()).toMatchObject({
        status: 'error',
        name: 'NotAllowedError'
      })
      expect(windows.open).not.toHaveBeenCalled()
    }
  )

  it('honors a cancellation from a document that is already unloading', async () => {
    const result = start()
    await opened()
    manager.cancel('request', { ...website, url: 'https://example.net/' })
    expect((await manager.view(token, approval())).operation).toBe('create')
    manager.cancel('request', { ...website, frameId: 4 })
    expect(await result).toMatchObject({ status: 'error', name: 'AbortError' })
    await vi.waitFor(() => expect(windows.close).toHaveBeenCalledWith(10))
  })

  it('reserves the tab and honors aborts while the vault is initializing', async () => {
    const initialization = deferred<void>()
    repository.initialize = () => initialization.promise
    const result = start()
    await expect(start()).rejects.toThrow('already open')
    manager.cancel('request', website)
    expect(await result).toMatchObject({
      status: 'error',
      name: 'AbortError'
    })
    initialization.resolve()
    await initialization.promise
    expect(windows.open).not.toHaveBeenCalled()
    expect(repository.save).not.toHaveBeenCalled()
  })

  it('does not reopen an aborted assertion after a slow credential lookup completes', async () => {
    passkeys.push(
      (await createPasskey(options, 'https://example.com', true)).passkey
    )
    const listing = deferred<PasskeyData[]>()
    repository.list = vi.fn(() => listing.promise)
    const result = manager.begin(
      {
        requestId: 'request',
        operation: 'get',
        options: { challenge: options.challenge }
      },
      website
    )
    await vi.waitFor(() => expect(repository.list).toHaveBeenCalled())
    manager.cancel('request', website)
    expect(await result).toMatchObject({
      status: 'error',
      name: 'AbortError'
    })
    listing.resolve(passkeys)
    await listing.promise
    expect(windows.open).not.toHaveBeenCalled()
  })

  it('rechecks vault identity when it changes during a tab lookup', async () => {
    const result = start()
    await opened()
    await manager.verify(token, 'correct', approval())
    const tab = deferred<string | undefined>()
    windows.activeTabUrl = () => tab.promise
    const approving = manager.approve(token, undefined, approval())
    repository.identity = () => 'another-user:another-salt'
    tab.resolve(tabUrl)
    await expect(approving).rejects.toThrow('website or vault changed')
    expect(await result).toMatchObject({ status: 'error' })
    expect(repository.save).not.toHaveBeenCalled()
  })

  it('does not treat another unlocked session as verified', async () => {
    const result = start()
    await opened()
    const originalSession = session!
    repository.verifyPassword = vi.fn(async () => {
      session = {}
      return originalSession
    })
    await expect(manager.verify(token, 'correct', approval())).rejects.toThrow(
      'Verify your master password again'
    )
    expect((await manager.view(token, approval())).verified).toBe(false)
    manager.dismiss(token, false, approval())
    await result
  })

  it('withholds account metadata if the vault locks during account lookup', async () => {
    passkeys.push(
      (await createPasskey(options, 'https://example.com', true)).passkey
    )
    const result = manager.begin(
      {
        requestId: 'request',
        operation: 'get',
        options: { challenge: options.challenge }
      },
      website
    )
    await opened()
    repository.list = vi.fn(async () => {
      session = null
      return passkeys
    })
    expect(await manager.view(token, approval())).toMatchObject({
      verified: false,
      accounts: []
    })
    manager.dismiss(token, false, approval())
    await result
  })

  it('does not return a registration credential after locking during persistence', async () => {
    repository.save = vi.fn(async () => {
      session = null
    })
    const result = start()
    await opened()
    await manager.verify(token, 'correct', approval())
    await expect(manager.approve(token, undefined, approval())).rejects.toThrow(
      'vault was locked'
    )
    expect(await result).toMatchObject({ status: 'error' })
  })

  it('does not return a credential after cancellation during persistence', async () => {
    const saving = deferred<void>()
    repository.save = vi.fn(() => saving.promise)
    const result = start()
    await opened()
    await manager.verify(token, 'correct', approval())
    const approving = manager.approve(token, undefined, approval())
    await vi.waitFor(() => expect(repository.save).toHaveBeenCalled())
    manager.cancel('request', website)
    expect(await result).toMatchObject({
      status: 'error',
      name: 'AbortError'
    })
    saving.resolve()
    await expect(approving).rejects.toThrow('website or vault changed')
  })

  it('expires verification while slow work is in flight', async () => {
    vi.useFakeTimers()
    const result = start()
    await opened()
    await manager.verify(token, 'correct', approval())
    const verifiedTime = Date.now()
    repository.list = vi.fn(async () => {
      vi.setSystemTime(verifiedTime + 60_001)
      return passkeys
    })
    await expect(manager.approve(token, undefined, approval())).rejects.toThrow(
      'verification expired'
    )
    expect(await result).toMatchObject({ status: 'error' })
    expect(repository.save).not.toHaveBeenCalled()
  })

  it('times out initialization after the default two-minute ceremony lifetime', async () => {
    vi.useFakeTimers()
    const initialization = deferred<void>()
    repository.initialize = () => initialization.promise
    const result = start()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(await result).toMatchObject({
      status: 'error',
      name: 'NotAllowedError',
      message: expect.stringContaining('timed out')
    })
    initialization.resolve()
    await initialization.promise
    expect(windows.open).not.toHaveBeenCalled()
  })

  it('closes a late approval window when cancellation occurs during window creation', async () => {
    const opening = deferred<number>()
    windows.open = vi.fn((id) => {
      token = id
      return opening.promise
    })
    const result = start()
    await opened()
    manager.cancel('request', website)
    expect(await result).toMatchObject({
      status: 'error',
      name: 'AbortError'
    })
    opening.resolve(10)
    await vi.waitFor(() => expect(windows.close).toHaveBeenCalledWith(10))
  })

  it('bounds otherwise unknown extension input data', async () => {
    await expect(
      manager.begin(
        {
          requestId: 'request',
          operation: 'create',
          options: {
            ...options,
            extensions: { futureExtension: 'x'.repeat(262_145) }
          }
        },
        website
      )
    ).rejects.toMatchObject({ name: 'DataError' })
    expect(windows.open).not.toHaveBeenCalled()
  })
})
