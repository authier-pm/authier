import { expect, it, vi } from 'vitest'
import {
  createRememberedVault,
  deleteDocumentCookie,
  forgetRememberedVault,
  readDocumentCookie,
  readRememberedVault,
  REMEMBERED_VAULT_COOKIE_NAME,
  REMEMBERED_VAULT_OPFS_FILE,
  rememberVault
} from '@shared/rememberedVault'
import { createMemoryOpfsDirectory } from '@/test/opfsMock'
import { testOpfs } from '@/test/setup'

const inspectOpfsEnvelope = () => {
  const raw = testOpfs.files.get(REMEMBERED_VAULT_OPFS_FILE)
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : null
}

it('splits the wrapping key between OPFS and a cookie without storing raw vault keys or touching IndexedDB', async () => {
  const snapshot = {
    masterKey: 'test-raw-master-key',
    secret: 'test-vault-password'
  }
  await rememberVault(snapshot)

  const envelope = inspectOpfsEnvelope()
  const cookieHalf = readDocumentCookie(REMEMBERED_VAULT_COOKIE_NAME)
  expect(envelope).toMatchObject({ version: 2, mode: 'split' })
  expect(typeof envelope?.fileHalf).toBe('string')
  expect(typeof envelope?.iv).toBe('string')
  expect(typeof envelope?.ciphertext).toBe('string')
  expect(cookieHalf).toMatch(/^[A-Za-z0-9_-]{43}$/)

  const serializedFile = testOpfs.files.get(REMEMBERED_VAULT_OPFS_FILE) ?? ''
  expect(serializedFile).not.toContain(snapshot.masterKey)
  expect(serializedFile).not.toContain(snapshot.secret)
  expect(serializedFile).not.toContain(cookieHalf!)
  expect(cookieHalf).not.toContain(String(envelope?.fileHalf))
  expect(
    (await indexedDB.databases()).some(
      (db) => db.name === 'authier-device-vault'
    )
  ).toBe(false)

  expect(await readRememberedVault()).toEqual(snapshot)
})

it('uses fresh random key halves and IV for each persisted snapshot', async () => {
  await rememberVault({ secret: 'same-secret' })
  const firstFile = inspectOpfsEnvelope()
  const firstCookie = readDocumentCookie(REMEMBERED_VAULT_COOKIE_NAME)

  await rememberVault({ secret: 'same-secret' })
  const secondFile = inspectOpfsEnvelope()
  const secondCookie = readDocumentCookie(REMEMBERED_VAULT_COOKIE_NAME)

  expect(secondFile?.fileHalf).not.toEqual(firstFile?.fileHalf)
  expect(secondFile?.iv).not.toEqual(firstFile?.iv)
  expect(secondFile?.ciphertext).not.toEqual(firstFile?.ciphertext)
  expect(secondCookie).not.toEqual(firstCookie)
})

it('stays locked when the cookie half is missing (e.g. profile copied without the OS keyring)', async () => {
  await rememberVault({ masterKey: 'test-key' })
  deleteDocumentCookie(REMEMBERED_VAULT_COOKIE_NAME)
  expect(readDocumentCookie(REMEMBERED_VAULT_COOKIE_NAME)).toBeNull()
  expect(await readRememberedVault()).toBeNull()
})

it('stays locked when the OPFS file half is missing or tampered with', async () => {
  await rememberVault({ masterKey: 'test-key' })
  const original = inspectOpfsEnvelope()!

  // Tamper ciphertext
  testOpfs.files.set(
    REMEMBERED_VAULT_OPFS_FILE,
    JSON.stringify({ ...original, ciphertext: 'AAAA' })
  )
  expect(await readRememberedVault()).toBeNull()

  // Attempt mode downgrade to file-only on a non-Firefox origin
  testOpfs.files.set(
    REMEMBERED_VAULT_OPFS_FILE,
    JSON.stringify({ ...original, mode: 'file-only' })
  )
  expect(await readRememberedVault()).toBeNull()

  // Missing OPFS file
  testOpfs.files.delete(REMEMBERED_VAULT_OPFS_FILE)
  expect(await readRememberedVault()).toBeNull()
})

it('immediately unlinks the OPFS file and clears the cookie on lock or logout', async () => {
  await rememberVault({ masterKey: 'test-key' })
  expect(testOpfs.files.has(REMEMBERED_VAULT_OPFS_FILE)).toBe(true)
  expect(readDocumentCookie(REMEMBERED_VAULT_COOKIE_NAME)).not.toBeNull()

  await forgetRememberedVault()

  expect(testOpfs.files.has(REMEMBERED_VAULT_OPFS_FILE)).toBe(false)
  expect(readDocumentCookie(REMEMBERED_VAULT_COOKIE_NAME)).toBeNull()
  expect(await readRememberedVault()).toBeNull()
})

it('does not resurrect remembered state when a pending save finishes after locking', async () => {
  let started!: () => void
  let finish!: (value: ArrayBuffer) => void
  const encryptionStarted = new Promise<void>((resolve) => {
    started = resolve
  })
  const encryptionFinished = new Promise<ArrayBuffer>((resolve) => {
    finish = resolve
  })
  const spy = vi.spyOn(crypto.subtle, 'encrypt').mockImplementationOnce(() => {
    started()
    return encryptionFinished
  })

  const pendingSave = rememberVault({ masterKey: 'test-key' })
  await encryptionStarted
  await forgetRememberedVault()
  finish(new ArrayBuffer(16))
  await pendingSave
  spy.mockRestore()

  expect(testOpfs.files.has(REMEMBERED_VAULT_OPFS_FILE)).toBe(false)
  expect(readDocumentCookie(REMEMBERED_VAULT_COOKIE_NAME)).toBeNull()
  expect(await readRememberedVault()).toBeNull()
})

it('discards an in-flight read when logout happens during decryption', async () => {
  await rememberVault({ masterKey: 'test-key' })
  let started!: () => void
  let finish!: (value: ArrayBuffer) => void
  const decryptionStarted = new Promise<void>((resolve) => {
    started = resolve
  })
  const decryptionFinished = new Promise<ArrayBuffer>((resolve) => {
    finish = resolve
  })
  const spy = vi.spyOn(crypto.subtle, 'decrypt').mockImplementationOnce(() => {
    started()
    return decryptionFinished
  })

  const pendingRead = readRememberedVault()
  await decryptionStarted
  await forgetRememberedVault()
  finish(
    new TextEncoder().encode(JSON.stringify({ masterKey: 'test-key' })).buffer
  )
  const result = await pendingRead
  spy.mockRestore()

  expect(result).toBeNull()
})

it('fails closed without writing an unsplit file when cookies are blocked', async () => {
  const opfs = createMemoryOpfsDirectory()
  const blockedCookies = {
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue(false),
    delete: vi.fn().mockResolvedValue(undefined)
  }
  const store = createRememberedVault({
    getCookieStore: () => blockedCookies,
    getDirectory: async () => opfs.directory,
    getProtocol: () => 'https:'
  })
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

  await store.rememberVault({ masterKey: 'test-key' })

  expect(opfs.files.has(REMEMBERED_VAULT_OPFS_FILE)).toBe(false)
  expect(blockedCookies.delete).toHaveBeenCalledWith(
    REMEMBERED_VAULT_COOKIE_NAME
  )
  expect(await store.readRememberedVault()).toBeNull()
  warnSpy.mockRestore()
})

it('forgets any remembered vault instead of saving an already expired timeout', async () => {
  await rememberVault({ masterKey: 'test-key' })
  await rememberVault({ masterKey: 'test-key' }, { maxAgeSeconds: 0 })

  expect(testOpfs.files.has(REMEMBERED_VAULT_OPFS_FILE)).toBe(false)
  expect(readDocumentCookie(REMEMBERED_VAULT_COOKIE_NAME)).toBeNull()
  expect(await readRememberedVault()).toBeNull()
})

it('uses OPFS-only mode on Firefox moz-extension origins and scrubs immediately on logout', async () => {
  const opfs = createMemoryOpfsDirectory()
  const cookieStore = {
    get: vi.fn(),
    set: vi.fn(),
    delete: vi.fn()
  }
  const firefoxStore = createRememberedVault({
    getCookieStore: () => cookieStore,
    getDirectory: async () => opfs.directory,
    getProtocol: () => 'moz-extension:'
  })

  await firefoxStore.rememberVault({ masterKey: 'ff-key' })
  expect(cookieStore.set).not.toHaveBeenCalled()
  const envelope = JSON.parse(
    opfs.files.get(REMEMBERED_VAULT_OPFS_FILE) ?? '{}'
  ) as Record<string, unknown>
  expect(envelope.mode).toBe('file-only')
  expect(await firefoxStore.readRememberedVault()).toEqual({
    masterKey: 'ff-key'
  })

  await firefoxStore.forgetRememberedVault()
  expect(opfs.files.has(REMEMBERED_VAULT_OPFS_FILE)).toBe(false)
  expect(await firefoxStore.readRememberedVault()).toBeNull()
})

it('fails closed without throwing when OPFS is blocked (e.g. Firefox Private Browsing)', async () => {
  const cookieStore = {
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue(true),
    delete: vi.fn().mockResolvedValue(undefined)
  }
  const privateStore = createRememberedVault({
    getCookieStore: () => cookieStore,
    getDirectory: async () => {
      throw new DOMException(
        'Security error when calling GetDirectory',
        'SecurityError'
      )
    },
    getProtocol: () => 'https:'
  })

  await expect(
    privateStore.rememberVault({ masterKey: 'private-key' })
  ).resolves.toBeUndefined()
  expect(cookieStore.set).not.toHaveBeenCalled()
  expect(await privateStore.readRememberedVault()).toBeNull()

  await expect(privateStore.forgetRememberedVault()).resolves.toBeUndefined()
  expect(cookieStore.delete).toHaveBeenCalledWith(REMEMBERED_VAULT_COOKIE_NAME)
})
