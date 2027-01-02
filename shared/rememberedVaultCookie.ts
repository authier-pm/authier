export const REMEMBERED_VAULT_COOKIE_NAME = 'authier_vk'
export const MAX_COOKIE_AGE_SECONDS = 34_560_000 // 400 days (browser maximum)

export type RememberedVaultCookieStore = {
  get: (name: string) => Promise<string | null>
  set: (name: string, value: string, maxAgeSeconds: number) => Promise<boolean>
  delete: (name: string) => Promise<void>
}

export const readDocumentCookie = (name: string): string | null => {
  const prefix = `${name}=`
  for (const part of document.cookie.split(';')) {
    const trimmed = part.trim()
    if (trimmed.startsWith(prefix)) {
      const value = trimmed.slice(prefix.length)
      return value.length > 0 ? value : null
    }
  }
  return null
}

const cookieSecuritySuffix = () =>
  typeof location !== 'undefined' && location.protocol === 'https:'
    ? '; secure'
    : ''

export const clampCookieMaxAge = (maxAgeSeconds: number): number => {
  if (!Number.isFinite(maxAgeSeconds)) return MAX_COOKIE_AGE_SECONDS
  return Math.max(
    1,
    Math.min(Math.floor(maxAgeSeconds), MAX_COOKIE_AGE_SECONDS)
  )
}

export const writeDocumentCookie = (
  name: string,
  value: string,
  maxAgeSeconds: number
) => {
  document.cookie = `${name}=${value}; max-age=${clampCookieMaxAge(maxAgeSeconds)}; path=/; samesite=strict${cookieSecuritySuffix()}`
}

export const deleteDocumentCookie = (name: string) => {
  document.cookie = `${name}=; max-age=0; path=/; samesite=strict${cookieSecuritySuffix()}`
}

export const documentCookieStore: RememberedVaultCookieStore = {
  get: async (name) => readDocumentCookie(name),
  set: async (name, value, maxAgeSeconds) => {
    writeDocumentCookie(name, value, maxAgeSeconds)
    return readDocumentCookie(name) === value
  },
  delete: async (name) => {
    deleteDocumentCookie(name)
  }
}
