import { REMEMBERED_VAULT_COOKIE_NAME } from '@shared/rememberedVaultCookie'

export const OFFSCREEN_COOKIE_TARGET = 'authier-offscreen-cookie' as const
export const OFFSCREEN_DOCUMENT_PATH = 'js/offscreen.html'

export type OffscreenCookieRequest =
  | {
      target: typeof OFFSCREEN_COOKIE_TARGET
      action: 'get'
      name: typeof REMEMBERED_VAULT_COOKIE_NAME
    }
  | {
      target: typeof OFFSCREEN_COOKIE_TARGET
      action: 'set'
      name: typeof REMEMBERED_VAULT_COOKIE_NAME
      value: string
      maxAgeSeconds: number
    }
  | {
      target: typeof OFFSCREEN_COOKIE_TARGET
      action: 'delete'
      name: typeof REMEMBERED_VAULT_COOKIE_NAME
    }

export type OffscreenCookieResponse =
  | { ok: true; value: string | null }
  | { ok: true; persisted: boolean }
  | { ok: true }
  | { ok: false; error: string }

export type ChromeOffscreenApi = {
  runtime?: {
    id: string
    getURL: (path: string) => string
    getContexts?: (filter: {
      contextTypes?: string[]
      documentUrls?: string[]
    }) => Promise<Array<{ documentUrl?: string }>>
    sendMessage: (message: unknown) => Promise<unknown>
    onMessage?: {
      addListener: (
        listener: (
          message: unknown,
          sender: { id?: string },
          sendResponse: (response?: unknown) => void
        ) => boolean | undefined
      ) => void
    }
  }
  offscreen?: {
    Reason?: { LOCAL_STORAGE?: string }
    hasDocument?: () => Promise<boolean>
    createDocument: (options: {
      url: string
      reasons: string[]
      justification: string
    }) => Promise<void>
    closeDocument: () => Promise<void>
  }
}

export const getChromeApi = (): ChromeOffscreenApi | undefined =>
  (globalThis as { chrome?: ChromeOffscreenApi }).chrome

export const isOffscreenCookieMessage = (
  value: unknown
): value is OffscreenCookieRequest => {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  if (
    record.target !== OFFSCREEN_COOKIE_TARGET ||
    record.name !== REMEMBERED_VAULT_COOKIE_NAME
  ) {
    return false
  }
  if (record.action === 'get' || record.action === 'delete') return true
  return (
    record.action === 'set' &&
    typeof record.value === 'string' &&
    typeof record.maxAgeSeconds === 'number'
  )
}
