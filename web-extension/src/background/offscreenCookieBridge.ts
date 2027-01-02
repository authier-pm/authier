import {
  deleteDocumentCookie,
  readDocumentCookie,
  writeDocumentCookie
} from '@shared/rememberedVaultCookie'
import {
  getChromeApi,
  isOffscreenCookieMessage,
  type OffscreenCookieResponse
} from './offscreenCookieProtocol'

export const handleOffscreenCookieMessage = (
  message: unknown,
  sender: { id?: string },
  extensionId: string
): OffscreenCookieResponse | undefined => {
  if (sender.id !== extensionId || !isOffscreenCookieMessage(message)) {
    return undefined
  }
  if (message.action === 'get') {
    return { ok: true, value: readDocumentCookie(message.name) }
  }
  if (message.action === 'set') {
    writeDocumentCookie(message.name, message.value, message.maxAgeSeconds)
    return {
      ok: true,
      persisted: readDocumentCookie(message.name) === message.value
    }
  }
  deleteDocumentCookie(message.name)
  return { ok: true }
}

const chromeApi = getChromeApi()
const onMessage = chromeApi?.runtime?.onMessage
if (chromeApi?.runtime && onMessage) {
  const extensionId = chromeApi.runtime.id
  onMessage.addListener((message, sender, sendResponse) => {
    const response = handleOffscreenCookieMessage(message, sender, extensionId)
    if (!response) return false
    sendResponse(response)
    return false
  })
}
