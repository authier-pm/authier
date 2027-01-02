import {
  REMEMBERED_VAULT_COOKIE_NAME,
  type RememberedVaultCookieStore
} from '@shared/rememberedVaultCookie'
import {
  getChromeApi,
  OFFSCREEN_COOKIE_TARGET,
  OFFSCREEN_DOCUMENT_PATH,
  type ChromeOffscreenApi,
  type OffscreenCookieRequest,
  type OffscreenCookieResponse
} from './offscreenCookieProtocol'

const OFFSCREEN_JUSTIFICATION = 'Read or update the remembered vault key cookie'

const hasOffscreenDocument = async (chromeApi: ChromeOffscreenApi) => {
  const runtime = chromeApi.runtime
  const offscreen = chromeApi.offscreen
  if (!runtime || !offscreen) return false
  const documentUrl = runtime.getURL(OFFSCREEN_DOCUMENT_PATH)
  if (typeof runtime.getContexts === 'function') {
    const contexts = await runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [documentUrl]
    })
    return contexts.length > 0
  }
  if (typeof offscreen.hasDocument === 'function') {
    return offscreen.hasDocument()
  }
  return false
}

const sendOffscreenRequest = async (
  request: OffscreenCookieRequest
): Promise<OffscreenCookieResponse> => {
  const chromeApi = getChromeApi()
  if (!chromeApi?.offscreen || !chromeApi.runtime) {
    throw new Error('Offscreen document API is unavailable')
  }
  const alreadyOpen = await hasOffscreenDocument(chromeApi)
  if (!alreadyOpen) {
    const localStorageReason =
      chromeApi.offscreen.Reason?.LOCAL_STORAGE ?? 'LOCAL_STORAGE'
    await chromeApi.offscreen.createDocument({
      url: OFFSCREEN_DOCUMENT_PATH,
      reasons: [localStorageReason],
      justification: OFFSCREEN_JUSTIFICATION
    })
  }
  try {
    const response = (await chromeApi.runtime.sendMessage(request)) as
      | OffscreenCookieResponse
      | undefined
    if (!response) {
      throw new Error('No response from offscreen cookie bridge')
    }
    if (!response.ok) {
      throw new Error(response.error)
    }
    return response
  } finally {
    if (await hasOffscreenDocument(chromeApi)) {
      await chromeApi.offscreen.closeDocument().catch(() => undefined)
    }
  }
}

export const createExtensionOffscreenCookieStore =
  (): RememberedVaultCookieStore => {
    let queue: Promise<unknown> = Promise.resolve()

    const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
      const next = queue.then(task, task)
      queue = next.catch(() => undefined)
      return next
    }

    const assertCookieName = (name: string) => {
      if (name !== REMEMBERED_VAULT_COOKIE_NAME) {
        throw new Error(`Unsupported cookie name: ${name}`)
      }
      return name as typeof REMEMBERED_VAULT_COOKIE_NAME
    }

    return {
      get: (name) =>
        enqueue(async () => {
          const response = await sendOffscreenRequest({
            target: OFFSCREEN_COOKIE_TARGET,
            action: 'get',
            name: assertCookieName(name)
          })
          return 'value' in response ? response.value : null
        }),
      set: (name, value, maxAgeSeconds) =>
        enqueue(async () => {
          const response = await sendOffscreenRequest({
            target: OFFSCREEN_COOKIE_TARGET,
            action: 'set',
            name: assertCookieName(name),
            value,
            maxAgeSeconds
          })
          return 'persisted' in response ? response.persisted : false
        }),
      delete: (name) =>
        enqueue(async () => {
          await sendOffscreenRequest({
            target: OFFSCREEN_COOKIE_TARGET,
            action: 'delete',
            name: assertCookieName(name)
          })
        })
    }
  }
