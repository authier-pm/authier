import { z } from 'zod'
import { base64ToBuffer, bufferToBase64, dec, enc } from './cryptoUtils'
import {
  clampCookieMaxAge,
  deleteDocumentCookie,
  documentCookieStore,
  MAX_COOKIE_AGE_SECONDS,
  readDocumentCookie,
  REMEMBERED_VAULT_COOKIE_NAME,
  writeDocumentCookie,
  type RememberedVaultCookieStore
} from './rememberedVaultCookie'

export {
  clampCookieMaxAge,
  deleteDocumentCookie,
  documentCookieStore,
  MAX_COOKIE_AGE_SECONDS,
  readDocumentCookie,
  REMEMBERED_VAULT_COOKIE_NAME,
  writeDocumentCookie,
  type RememberedVaultCookieStore
}

export const REMEMBERED_VAULT_OPFS_FILE = 'authier-remembered-vault-v2'
export const REMEMBERED_VAULT_EPOCH_FILE = 'authier-remembered-vault-epoch'

const KEY_HALF_BYTES = 32
const IV_BYTES = 12
const LOCK_NAME = 'authier-remembered-vault'
const HKDF_SALT = enc.encode('authier-remembered-vault-v2-salt')
const MODE_LABEL = {
  split: enc.encode('authier-remembered-vault-v2:split'),
  'file-only': enc.encode('authier-remembered-vault-v2:file-only')
} as const

const base64UrlPattern = /^[A-Za-z0-9_-]+$/

const envelopeSchema = z.object({
  version: z.literal(2),
  mode: z.enum(['split', 'file-only']),
  fileHalf: z.string().regex(base64UrlPattern),
  iv: z.string().regex(base64UrlPattern),
  ciphertext: z.string().min(1)
})

type RememberedVaultMode = z.infer<typeof envelopeSchema>['mode']

export type RememberVaultOptions = {
  maxAgeSeconds?: number
}

export type RememberedVaultConfig = {
  getCookieStore?: () => RememberedVaultCookieStore
  getDirectory?: () => Promise<FileSystemDirectoryHandle>
  getProtocol?: () => string
}

const bytesToBase64Url = (bytes: Uint8Array<ArrayBuffer>): string =>
  bufferToBase64(bytes)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

const base64UrlToBytes = (value: string): Uint8Array<ArrayBuffer> | null => {
  if (!value || !base64UrlPattern.test(value)) return null
  const padded = value
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(value.length / 4) * 4, '=')
  const decoded = base64ToBuffer(padded)
  if (bytesToBase64Url(decoded) !== value) return null
  return decoded
}

const decodeBase64Strict = (value: string): Uint8Array<ArrayBuffer> | null => {
  try {
    const decoded = base64ToBuffer(value)
    return bufferToBase64(decoded) === value ? decoded : null
  } catch {
    return null
  }
}

const isErrorName = (error: unknown, name: string) =>
  typeof error === 'object' &&
  error !== null &&
  'name' in error &&
  error.name === name

const isNotFoundError = (error: unknown) => isErrorName(error, 'NotFoundError')

const isOpfsUnavailableError = (error: unknown) =>
  isErrorName(error, 'SecurityError')

const readOpfsText = async (
  directory: FileSystemDirectoryHandle,
  fileName: string
): Promise<string | null> => {
  try {
    const handle = await directory.getFileHandle(fileName)
    const file = await handle.getFile()
    return await file.text()
  } catch (error) {
    if (isNotFoundError(error)) return null
    throw error
  }
}

const writeOpfsText = async (
  directory: FileSystemDirectoryHandle,
  fileName: string,
  content: string
) => {
  const handle = await directory.getFileHandle(fileName, { create: true })
  const writable = await handle.createWritable()
  try {
    await writable.write(content)
    await writable.close()
  } catch (error) {
    await writable.abort().catch(() => undefined)
    throw error
  }
}

const removeOpfsFile = async (
  directory: FileSystemDirectoryHandle,
  fileName: string
) => {
  try {
    await directory.removeEntry(fileName)
  } catch (error) {
    if (!isNotFoundError(error)) throw error
  }
}

const deriveWrappingKey = async (
  mode: RememberedVaultMode,
  fileHalf: Uint8Array<ArrayBuffer>,
  cookieHalf: Uint8Array<ArrayBuffer> | null
) => {
  const ikmLength =
    mode === 'split'
      ? fileHalf.byteLength + (cookieHalf?.byteLength ?? 0)
      : fileHalf.byteLength
  const ikm = new Uint8Array(ikmLength)
  ikm.set(fileHalf, 0)
  if (mode === 'split' && cookieHalf) {
    ikm.set(cookieHalf, fileHalf.byteLength)
  }
  try {
    const baseKey = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, [
      'deriveKey'
    ])
    return await crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: HKDF_SALT,
        info: MODE_LABEL[mode]
      },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    )
  } finally {
    ikm.fill(0)
  }
}

export const createRememberedVault = (config: RememberedVaultConfig = {}) => {
  let localWriteSeq = 0
  let fallbackLockChain: Promise<unknown> = Promise.resolve()

  const getProtocol = () => {
    if (config.getProtocol) return config.getProtocol()
    return typeof location !== 'undefined' ? location.protocol : ''
  }

  // Firefox forbids cookies on moz-extension:// origins; OPFS-only mode still
  // unlinks the key file immediately on lock/logout. Every other origin must
  // split the wrapping key between OPFS and an OS-keyring-encrypted cookie.
  const isFileOnlyOrigin = () => getProtocol() === 'moz-extension:'

  // OPFS throws SecurityError in Firefox Private Browsing / "Never remember
  // history". Fail closed (no disk persistence) instead of breaking unlock/lock.
  const tryGetDirectory =
    async (): Promise<FileSystemDirectoryHandle | null> => {
      let loader: (() => Promise<FileSystemDirectoryHandle>) | null = null
      if (config.getDirectory) {
        loader = config.getDirectory
      } else if (
        typeof navigator !== 'undefined' &&
        navigator.storage?.getDirectory
      ) {
        loader = () => navigator.storage.getDirectory()
      }
      if (!loader) return null
      try {
        return await loader()
      } catch (error) {
        if (isOpfsUnavailableError(error)) return null
        throw error
      }
    }

  const getCookieStore = () =>
    config.getCookieStore ? config.getCookieStore() : documentCookieStore

  const withStorageLock = async <T>(work: () => Promise<T>): Promise<T> => {
    if (typeof navigator !== 'undefined' && navigator.locks?.request) {
      return navigator.locks.request(LOCK_NAME, work)
    }
    const previous = fallbackLockChain
    let release!: () => void
    fallbackLockChain = new Promise<void>((resolve) => {
      release = resolve
    })
    await previous
    try {
      return await work()
    } finally {
      release()
    }
  }

  const readEpoch = async (directory: FileSystemDirectoryHandle) =>
    (await readOpfsText(directory, REMEMBERED_VAULT_EPOCH_FILE)) ?? ''

  const rememberVault = async (
    snapshot: unknown,
    options?: RememberVaultOptions
  ) => {
    if (
      options?.maxAgeSeconds !== undefined &&
      Number.isFinite(options.maxAgeSeconds) &&
      options.maxAgeSeconds <= 0
    ) {
      await forgetRememberedVault()
      return
    }

    const mode: RememberedVaultMode = isFileOnlyOrigin() ? 'file-only' : 'split'
    const startState = await withStorageLock(async () => {
      const directory = await tryGetDirectory()
      if (!directory) return null
      return {
        epoch: await readEpoch(directory),
        writeSeq: ++localWriteSeq
      }
    })
    if (!startState) return

    const fileHalf = crypto.getRandomValues(new Uint8Array(KEY_HALF_BYTES))
    const cookieHalf =
      mode === 'split'
        ? crypto.getRandomValues(new Uint8Array(KEY_HALF_BYTES))
        : null
    const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
    const plaintext = enc.encode(JSON.stringify(snapshot))

    let serializedEnvelope: string
    let cookieValue: string | null = null
    try {
      const wrappingKey = await deriveWrappingKey(mode, fileHalf, cookieHalf)
      const ciphertext = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: MODE_LABEL[mode] },
        wrappingKey,
        plaintext
      )
      serializedEnvelope = JSON.stringify({
        version: 2,
        mode,
        fileHalf: bytesToBase64Url(fileHalf),
        iv: bytesToBase64Url(iv),
        ciphertext: bufferToBase64(ciphertext)
      })
      cookieValue = cookieHalf ? bytesToBase64Url(cookieHalf) : null
    } finally {
      fileHalf.fill(0)
      cookieHalf?.fill(0)
      plaintext.fill(0)
    }

    // Re-check epoch and sequence inside the storage lock so a lock/logout or
    // newer save during encryption cannot be overwritten by a stale write.
    await withStorageLock(async () => {
      const directory = await tryGetDirectory()
      if (!directory) return
      const currentEpoch = await readEpoch(directory)
      if (
        currentEpoch !== startState.epoch ||
        startState.writeSeq !== localWriteSeq
      ) {
        return
      }

      const cookieStore = mode === 'split' ? getCookieStore() : null
      if (cookieStore && cookieValue) {
        const maxAge = clampCookieMaxAge(
          options?.maxAgeSeconds ?? MAX_COOKIE_AGE_SECONDS
        )
        const persisted = await cookieStore.set(
          REMEMBERED_VAULT_COOKIE_NAME,
          cookieValue,
          maxAge
        )
        if (!persisted) {
          await cookieStore
            .delete(REMEMBERED_VAULT_COOKIE_NAME)
            .catch(() => undefined)
          await removeOpfsFile(directory, REMEMBERED_VAULT_OPFS_FILE)
          console.warn(
            'Remembered vault requires cookie storage; skipping persistence'
          )
          return
        }
      }

      try {
        await writeOpfsText(
          directory,
          REMEMBERED_VAULT_OPFS_FILE,
          serializedEnvelope
        )
      } catch (error) {
        if (cookieStore) {
          await cookieStore
            .delete(REMEMBERED_VAULT_COOKIE_NAME)
            .catch(() => undefined)
        }
        throw error
      }
    })
  }

  const readRememberedVault = async (): Promise<unknown> => {
    const loaded = await withStorageLock(async () => {
      const directory = await tryGetDirectory()
      if (!directory) return null
      const epoch = await readEpoch(directory)
      const raw = await readOpfsText(directory, REMEMBERED_VAULT_OPFS_FILE)
      if (!raw) return null

      let parsedJson: unknown
      try {
        parsedJson = JSON.parse(raw)
      } catch {
        return null
      }
      const parsed = envelopeSchema.safeParse(parsedJson)
      if (!parsed.success) return null

      const envelope = parsed.data
      if (envelope.mode === 'file-only' && !isFileOnlyOrigin()) return null

      let cookieValue: string | null = null
      if (envelope.mode === 'split') {
        cookieValue = await getCookieStore().get(REMEMBERED_VAULT_COOKIE_NAME)
        if (!cookieValue) return null
      }

      return { epoch, envelope, cookieValue }
    })

    if (!loaded) return null

    const fileHalf = base64UrlToBytes(loaded.envelope.fileHalf)
    const cookieHalf =
      loaded.envelope.mode === 'split' && loaded.cookieValue
        ? base64UrlToBytes(loaded.cookieValue)
        : null
    const iv = base64UrlToBytes(loaded.envelope.iv)
    const ciphertext = decodeBase64Strict(loaded.envelope.ciphertext)

    if (
      !fileHalf ||
      fileHalf.byteLength !== KEY_HALF_BYTES ||
      !iv ||
      iv.byteLength !== IV_BYTES ||
      !ciphertext ||
      (loaded.envelope.mode === 'split' &&
        (!cookieHalf || cookieHalf.byteLength !== KEY_HALF_BYTES))
    ) {
      fileHalf?.fill(0)
      cookieHalf?.fill(0)
      return null
    }

    let snapshot: unknown
    try {
      const wrappingKey = await deriveWrappingKey(
        loaded.envelope.mode,
        fileHalf,
        cookieHalf
      )
      const plaintextBuffer = await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv,
          additionalData: MODE_LABEL[loaded.envelope.mode]
        },
        wrappingKey,
        ciphertext
      )
      const plaintextBytes = new Uint8Array(plaintextBuffer)
      try {
        snapshot = JSON.parse(dec.decode(plaintextBytes)) as unknown
      } finally {
        plaintextBytes.fill(0)
      }
    } catch {
      return null
    } finally {
      fileHalf.fill(0)
      cookieHalf?.fill(0)
    }

    const stillCurrent = await withStorageLock(async () => {
      const directory = await tryGetDirectory()
      if (!directory) return false
      return (await readEpoch(directory)) === loaded.epoch
    })
    return stillCurrent ? snapshot : null
  }

  const forgetRememberedVault = async () => {
    await withStorageLock(async () => {
      localWriteSeq += 1
      const directory = await tryGetDirectory()
      const tasks: Array<Promise<unknown>> = []
      if (directory) {
        tasks.push(
          writeOpfsText(
            directory,
            REMEMBERED_VAULT_EPOCH_FILE,
            crypto.randomUUID()
          ),
          removeOpfsFile(directory, REMEMBERED_VAULT_OPFS_FILE)
        )
      }
      if (!isFileOnlyOrigin()) {
        tasks.push(getCookieStore().delete(REMEMBERED_VAULT_COOKIE_NAME))
      }
      const results = await Promise.allSettled(tasks)
      const failed = results.find(
        (result): result is PromiseRejectedResult =>
          result.status === 'rejected'
      )
      if (failed) throw failed.reason
    })
  }

  return {
    rememberVault,
    readRememberedVault,
    forgetRememberedVault
  }
}

let activeCookieStore: RememberedVaultCookieStore | null = null

export const configureRememberedVaultCookieStore = (
  store: RememberedVaultCookieStore | null
) => {
  activeCookieStore = store
}

const defaultStore = createRememberedVault({
  getCookieStore: () => activeCookieStore ?? documentCookieStore
})

export const rememberVault = defaultStore.rememberVault
export const readRememberedVault = defaultStore.readRememberedVault
export const forgetRememberedVault = defaultStore.forgetRememberedVault
