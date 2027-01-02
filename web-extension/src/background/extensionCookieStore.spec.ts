import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  deleteDocumentCookie,
  readDocumentCookie,
  REMEMBERED_VAULT_COOKIE_NAME
} from '@shared/rememberedVault'
import { createExtensionOffscreenCookieStore } from './extensionCookieStore'
import { handleOffscreenCookieMessage } from './offscreenCookieBridge'
import {
  isOffscreenCookieMessage,
  OFFSCREEN_COOKIE_TARGET,
  OFFSCREEN_DOCUMENT_PATH
} from './offscreenCookieProtocol'

describe('extension offscreen cookie bridge', () => {
  const extensionId = 'mock-extension-id'

  beforeEach(() => {
    deleteDocumentCookie(REMEMBERED_VAULT_COOKIE_NAME)
  })

  afterEach(() => {
    deleteDocumentCookie(REMEMBERED_VAULT_COOKIE_NAME)
    vi.unstubAllGlobals()
  })

  it('validates offscreen cookie messages strictly', () => {
    expect(
      isOffscreenCookieMessage({
        target: OFFSCREEN_COOKIE_TARGET,
        action: 'get',
        name: REMEMBERED_VAULT_COOKIE_NAME
      })
    ).toBe(true)
    expect(
      isOffscreenCookieMessage({
        target: OFFSCREEN_COOKIE_TARGET,
        action: 'set',
        name: REMEMBERED_VAULT_COOKIE_NAME,
        value: 'abc',
        maxAgeSeconds: 60
      })
    ).toBe(true)
    expect(
      isOffscreenCookieMessage({
        target: OFFSCREEN_COOKIE_TARGET,
        action: 'get',
        name: 'other_cookie'
      })
    ).toBe(false)
    expect(isOffscreenCookieMessage({ type: 'unrelated' })).toBe(false)
  })

  it('reads, writes, and deletes the vault cookie only for the same extension', () => {
    expect(
      handleOffscreenCookieMessage(
        {
          target: OFFSCREEN_COOKIE_TARGET,
          action: 'get',
          name: REMEMBERED_VAULT_COOKIE_NAME
        },
        { id: 'different-extension' },
        extensionId
      )
    ).toBeUndefined()

    expect(
      handleOffscreenCookieMessage(
        {
          target: OFFSCREEN_COOKIE_TARGET,
          action: 'set',
          name: REMEMBERED_VAULT_COOKIE_NAME,
          value: 'split-half-value',
          maxAgeSeconds: 300
        },
        { id: extensionId },
        extensionId
      )
    ).toEqual({ ok: true, persisted: true })

    expect(readDocumentCookie(REMEMBERED_VAULT_COOKIE_NAME)).toBe(
      'split-half-value'
    )
    expect(
      handleOffscreenCookieMessage(
        {
          target: OFFSCREEN_COOKIE_TARGET,
          action: 'get',
          name: REMEMBERED_VAULT_COOKIE_NAME
        },
        { id: extensionId },
        extensionId
      )
    ).toEqual({ ok: true, value: 'split-half-value' })

    expect(
      handleOffscreenCookieMessage(
        {
          target: OFFSCREEN_COOKIE_TARGET,
          action: 'delete',
          name: REMEMBERED_VAULT_COOKIE_NAME
        },
        { id: extensionId },
        extensionId
      )
    ).toEqual({ ok: true })
    expect(readDocumentCookie(REMEMBERED_VAULT_COOKIE_NAME)).toBeNull()
  })

  it('opens the offscreen document, relays requests, and closes it even on error', async () => {
    let open = false
    const createDocument = vi.fn(async () => {
      open = true
    })
    const closeDocument = vi.fn(async () => {
      open = false
    })
    const sendMessage = vi.fn(async (request: unknown) =>
      handleOffscreenCookieMessage(request, { id: extensionId }, extensionId)
    )
    vi.stubGlobal('chrome', {
      runtime: {
        id: extensionId,
        getURL: (path: string) => `chrome-extension://${extensionId}/${path}`,
        getContexts: vi.fn(async () =>
          open
            ? [
                {
                  documentUrl: `chrome-extension://${extensionId}/${OFFSCREEN_DOCUMENT_PATH}`
                }
              ]
            : []
        ),
        sendMessage
      },
      offscreen: {
        Reason: { LOCAL_STORAGE: 'LOCAL_STORAGE' },
        createDocument,
        closeDocument
      }
    })

    const store = createExtensionOffscreenCookieStore()
    expect(
      await store.set(REMEMBERED_VAULT_COOKIE_NAME, 'half-value', 120)
    ).toBe(true)
    expect(createDocument).toHaveBeenCalledWith({
      url: OFFSCREEN_DOCUMENT_PATH,
      reasons: ['LOCAL_STORAGE'],
      justification: expect.any(String)
    })
    expect(closeDocument).toHaveBeenCalledTimes(1)
    expect(open).toBe(false)

    expect(await store.get(REMEMBERED_VAULT_COOKIE_NAME)).toBe('half-value')
    expect(closeDocument).toHaveBeenCalledTimes(2)

    sendMessage.mockRejectedValueOnce(new Error('bridge failed'))
    await expect(store.delete(REMEMBERED_VAULT_COOKIE_NAME)).rejects.toThrow(
      'bridge failed'
    )
    expect(closeDocument).toHaveBeenCalledTimes(3)
    expect(open).toBe(false)
  })
})
