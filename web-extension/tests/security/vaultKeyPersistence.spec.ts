import { chromium, expect, test, type BrowserContext } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { cp } from 'node:fs/promises'
import { resolve } from 'node:path'
import {
  expectNoProfileKeys,
  profileFilesContainingKeys
} from '../helpers/profileStorage'
import { createOfflineVaultSnapshot } from '../../ui-preview/scenarios/offlineVault'

const launchExtension = (profile: string) =>
  chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [`--load-extension=${resolve('dist')}`]
  })

const blockExternalNetwork = (context: BrowserContext) =>
  context.route('**/*', (route) => {
    if (route.request().url().startsWith('chrome-extension:'))
      return route.continue()
    return route.fulfill({
      status: 503,
      json: { errors: [{ message: 'Offline test' }] }
    })
  })

const waitForWorker = async (context: BrowserContext) => {
  const worker =
    context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
  await expect
    .poll(() => worker.evaluate(() => chrome.runtime.onConnect.hasListeners()))
    .toBe(true)
  return worker
}

test('purges legacy LevelDB keys, preserves split-key unlock across restarts, and scrubs keys on logout', async ({}, testInfo) => {
  const profile = testInfo.outputPath('profile')
  const copiedProfile = testInfo.outputPath('stolen-profile-no-cookie')
  const legacyWrappingKey = randomBytes(32)
  const snapshot = await createOfflineVaultSnapshot()

  let context = await launchExtension(profile)
  let fileHalfBytes: Buffer | undefined
  let cookieHalfBytes: Buffer | undefined
  let extensionId = ''

  try {
    await blockExternalNetwork(context)
    const worker = await waitForWorker(context)
    extensionId = new URL(worker.url()).hostname

    // Seed the legacy v1 IndexedDB store, including its record-only logout.
    await worker.evaluate(
      async ({ bytes, state }) => {
        await new Promise<void>((resolve, reject) => {
          const request = indexedDB.deleteDatabase('authier-device-vault')
          request.onsuccess = () => resolve()
          request.onerror = () => reject(request.error)
        })
        const key = await crypto.subtle.importKey(
          'raw',
          new Uint8Array(bytes),
          'AES-GCM',
          false,
          ['encrypt', 'decrypt']
        )
        const iv = crypto.getRandomValues(new Uint8Array(12))
        const ciphertext = await crypto.subtle.encrypt(
          { name: 'AES-GCM', iv },
          key,
          new TextEncoder().encode(JSON.stringify(state))
        )
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open('authier-device-vault', 1)
          request.onupgradeneeded = () =>
            request.result.createObjectStore('snapshots')
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        })
        for (const record of [
          { generation: 0, key, iv, ciphertext },
          { generation: 1 }
        ]) {
          await new Promise<void>((resolve, reject) => {
            const tx = db.transaction('snapshots', 'readwrite')
            tx.objectStore('snapshots').put(record, 'vault')
            tx.oncomplete = () => resolve()
            tx.onabort = () => reject(tx.error)
          })
        }
        db.close()
      },
      { bytes: [...legacyWrappingKey], state: snapshot }
    )
    await context.close()

    // Positively reproduce the old Chromium LevelDB remnant before migration.
    expect(
      (await profileFilesContainingKeys(profile, [legacyWrappingKey])).length
    ).toBeGreaterThan(0)

    // Restart: migration must purge the old LevelDB files and create the v2 tombstone.
    context = await launchExtension(profile)
    await blockExternalNetwork(context)
    const migratedWorker = await waitForWorker(context)
    await expect
      .poll(() =>
        migratedWorker.evaluate(
          async () =>
            (await indexedDB.databases()).find(
              (db) => db.name === 'authier-device-vault'
            )?.version
        )
      )
      .toBe(2)

    // Unlock/save via the real extension page so split-key persistence runs.
    await migratedWorker.evaluate(async (state) => {
      await chrome.storage.session.set({
        backgroundState: state,
        lockedState: null
      })
    }, snapshot)
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/js/vault.html#/`)
    await expect(page.getByText('Example Mail', { exact: true })).toBeVisible()

    // Read back the OPFS envelope + extension cookie once split-key save completes.
    const readSplitStorage = () =>
      page.evaluate(() =>
        navigator.locks.request('authier-remembered-vault', async () => {
          const dir = await navigator.storage.getDirectory()
          const raw = await dir
            .getFileHandle('authier-remembered-vault-v2')
            .then((handle) => handle.getFile())
            .then((file) => file.text())
            .catch(() => '')
          const cookie = document.cookie
            .split(';')
            .map((part) => part.trim())
            .find((part) => part.startsWith('authier_vk='))
            ?.slice('authier_vk='.length)
          return { raw, cookie: cookie ?? null }
        })
      )
    await expect
      .poll(async () => {
        const current = await readSplitStorage()
        return Boolean(current.raw && current.cookie)
      })
      .toBe(true)
    const { raw: storedRaw, cookie: storedCookie } = await readSplitStorage()
    const stored = {
      envelope: JSON.parse(storedRaw) as {
        version: number
        mode: string
        fileHalf: string
        ciphertext: string
      },
      cookie: storedCookie
    }
    expect(stored.envelope.version).toBe(2)
    expect(stored.envelope.mode).toBe('split')
    expect(stored.cookie).toMatch(/^[A-Za-z0-9_-]{43}$/)
    fileHalfBytes = Buffer.from(stored.envelope.fileHalf, 'base64url')
    cookieHalfBytes = Buffer.from(stored.cookie!, 'base64url')

    // Close browser completely: verify raw vault keys & cookieHalf never hit disk in plaintext.
    await context.close()
    await expectNoProfileKeys(profile, [
      legacyWrappingKey,
      Buffer.from(snapshot.masterEncryptionKey, 'base64'),
      Buffer.from(snapshot.masterEncryptionKey),
      Buffer.from(snapshot.authSecret),
      cookieHalfBytes
    ])
    // While logged in, the OPFS file half is present on disk (useless without cookie half).
    expect(
      (await profileFilesContainingKeys(profile, [fileHalfBytes])).length
    ).toBeGreaterThan(0)

    // Copy the logged-in profile and strip Extension Cookies to simulate opening on
    // another machine/OS keyring where Chromium cannot decrypt the cookie half.
    await cp(profile, copiedProfile, {
      recursive: true,
      filter: (source) => {
        const name = source.split('/').at(-1) ?? ''
        return (
          !name.startsWith('Singleton') && !name.startsWith('Extension Cookies')
        )
      }
    })
    const stolenContext = await launchExtension(copiedProfile)
    try {
      await blockExternalNetwork(stolenContext)
      const stolenWorker = await waitForWorker(stolenContext)
      const stolenId = new URL(stolenWorker.url()).hostname
      const stolenPage = await stolenContext.newPage()
      await stolenPage.goto(`chrome-extension://${stolenId}/js/vault.html#/`)
      await expect(
        stolenPage.getByRole('button', { name: 'Unlock vault', exact: true })
      ).toBeVisible()
      await expect(
        stolenPage.getByText('Example Mail', { exact: true })
      ).toHaveCount(0)
    } finally {
      await stolenContext.close()
    }

    // Reopen the owner's browser with NO extension page open: the background service
    // worker must restore the unlocked session on its own via the offscreen cookie bridge.
    context = await launchExtension(profile)
    await blockExternalNetwork(context)
    const restartedWorker = await waitForWorker(context)
    await expect
      .poll(() =>
        restartedWorker.evaluate(async () => {
          const { backgroundState } =
            await chrome.storage.session.get('backgroundState')
          return Boolean(backgroundState?.masterEncryptionKey)
        })
      )
      .toBe(true)

    const unlockedPage = await context.newPage()
    await unlockedPage.goto(`chrome-extension://${extensionId}/js/vault.html#/`)
    await expect(
      unlockedPage.getByText('Example Mail', { exact: true })
    ).toBeVisible()

    // Live extension reload (same mechanism as an extension update): Chrome clears
    // chrome.storage.session, and the split key must reopen the vault with no prompt.
    const extManagerPage = await context.newPage()
    await extManagerPage.goto('chrome://extensions')
    await extManagerPage.evaluate(async (id) => {
      await chrome.developerPrivate.updateProfileConfiguration({
        inDeveloperMode: true
      })
      await chrome.developerPrivate.reload(id, { failQuietly: true })
    }, extensionId)
    await extManagerPage.close()

    await expect
      .poll(async () => {
        const w = context.serviceWorkers()[0]
        if (!w) return false
        return w
          .evaluate(async () => {
            const { backgroundState } =
              await chrome.storage.session.get('backgroundState')
            return Boolean(backgroundState?.masterEncryptionKey)
          })
          .catch(() => false)
      })
      .toBe(true)

    const reloadedVaultPage = await context.newPage()
    await reloadedVaultPage.goto(
      `chrome-extension://${extensionId}/js/vault.html#/`
    )
    await expect(
      reloadedVaultPage.getByText('Example Mail', { exact: true })
    ).toBeVisible()

    // Lock the vault via the real UI button: both OPFS file and cookie must vanish immediately.
    const preLockFileHalf = await reloadedVaultPage.evaluate(() =>
      navigator.locks.request('authier-remembered-vault', async () => {
        const dir = await navigator.storage.getDirectory()
        const file = await (
          await dir.getFileHandle('authier-remembered-vault-v2')
        ).getFile()
        return (JSON.parse(await file.text()) as { fileHalf: string }).fileHalf
      })
    )
    fileHalfBytes = Buffer.from(preLockFileHalf, 'base64url')

    await reloadedVaultPage
      .getByRole('button', { name: /Lock/i })
      .filter({ hasText: 'Lock' })
      .first()
      .click()
    await expect(
      reloadedVaultPage.getByRole('button', {
        name: 'Unlock vault',
        exact: true
      })
    ).toBeVisible()

    const afterLock = await reloadedVaultPage.evaluate(() =>
      navigator.locks.request('authier-remembered-vault', async () => {
        const dir = await navigator.storage.getDirectory()
        const hasFile = await dir
          .getFileHandle('authier-remembered-vault-v2')
          .then(
            () => true,
            () => false
          )
        const hasCookie = document.cookie
          .split(';')
          .some((part) => part.trim().startsWith('authier_vk='))
        return { hasFile, hasCookie }
      })
    )
    expect(afterLock).toEqual({ hasFile: false, hasCookie: false })
    // OPFS file half is already gone from disk even while the browser is still running.
    await expectNoProfileKeys(profile, [fileHalfBytes])
  } finally {
    await context.close().catch(() => undefined)
  }

  // After closing, zero bytes of any sensitive key material remain anywhere in the profile.
  const sensitive = [
    legacyWrappingKey,
    Buffer.from(snapshot.masterEncryptionKey, 'base64'),
    Buffer.from(snapshot.masterEncryptionKey),
    Buffer.from(snapshot.authSecret),
    ...(fileHalfBytes ? [fileHalfBytes] : []),
    ...(cookieHalfBytes ? [cookieHalfBytes] : [])
  ]
  await expectNoProfileKeys(profile, sensitive)
})
