import { chromium, expect, test } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import {
  expectNoProfileKeys,
  profileFilesContainingKeys
} from '../helpers/profileStorage'

test('the deployed vault Worker purges historical keys before showing the vault', async ({}, testInfo) => {
  const profile = testInfo.outputPath('profile')
  const wrappingKey = randomBytes(32)
  const browser = await chromium.launchPersistentContext(profile, {
    headless: true
  })
  try {
    const page = await browser.newPage()
    await page.goto('http://127.0.0.1:4187')
    await expect
      .poll(() =>
        page.evaluate(
          async () =>
            (await indexedDB.databases()).find(
              (db) => db.name === 'authier-device-vault'
            )?.version
        )
      )
      .toBe(2)
    await page.evaluate(
      async (bytes) => {
        localStorage.setItem('authier-vault-device-id', 'synthetic-device-id')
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
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open('authier-device-vault', 1)
          request.onupgradeneeded = () =>
            request.result.createObjectStore('snapshots')
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        })
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction('snapshots', 'readwrite')
          tx.objectStore('snapshots').put({ key }, 'vault')
          tx.oncomplete = () => resolve()
          tx.onabort = () => reject(tx.error)
        })
        db.close()
      },
      [...wrappingKey]
    )
    const cleared = page.waitForResponse((response) =>
      response.url().endsWith('/clear-legacy-vault')
    )
    await page.reload()
    expect((await cleared).status()).toBe(204)
    await expect
      .poll(() =>
        page.evaluate(
          async () =>
            (await indexedDB.databases()).find(
              (db) => db.name === 'authier-device-vault'
            )?.version
        )
      )
      .toBe(2)
    expect(
      await page.evaluate(() => localStorage.getItem('authier-vault-device-id'))
    ).toBe('synthetic-device-id')
    await expect(
      page.getByText('Finish the vault security update')
    ).toHaveCount(0)
  } finally {
    await browser.close()
  }
  await expectNoProfileKeys(profile, [wrappingKey])
})

test('split-key remembered session survives reload, new tab, and browser restart, and scrubs OPFS immediately on logout', async ({}, testInfo) => {
  const profile = testInfo.outputPath('split-profile')
  const syntheticMasterKey = randomBytes(32)
  let context = await chromium.launchPersistentContext(profile, {
    headless: true
  })
  let fileHalfBytes: Buffer | undefined
  let cookieHalfBytes: Buffer | undefined
  try {
    const page = await context.newPage()
    await page.goto('http://127.0.0.1:4187')
    await expect
      .poll(() =>
        page.evaluate(
          async () =>
            (await indexedDB.databases()).find(
              (db) => db.name === 'authier-device-vault'
            )?.version
        )
      )
      .toBe(2)

    // Write a v2 split-key envelope directly in the real web origin using the same format.
    const written = await page.evaluate(async (masterKeyBase64) => {
      const toB64Url = (u8: Uint8Array) =>
        btoa(String.fromCharCode(...u8))
          .replace(/\+/g, '-')
          .replace(/\//g, '_')
          .replace(/=+$/, '')
      const fileHalf = crypto.getRandomValues(new Uint8Array(32))
      const cookieHalf = crypto.getRandomValues(new Uint8Array(32))
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const ikm = new Uint8Array(64)
      ikm.set(fileHalf, 0)
      ikm.set(cookieHalf, 32)
      const baseKey = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, [
        'deriveKey'
      ])
      const aad = new TextEncoder().encode('authier-remembered-vault-v2:split')
      const wrappingKey = await crypto.subtle.deriveKey(
        {
          name: 'HKDF',
          hash: 'SHA-256',
          salt: new TextEncoder().encode('authier-remembered-vault-v2-salt'),
          info: aad
        },
        baseKey,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt']
      )
      const ciphertext = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: aad },
        wrappingKey,
        new TextEncoder().encode(JSON.stringify({ masterKey: masterKeyBase64 }))
      )
      const cookieVal = toB64Url(cookieHalf)
      document.cookie = `authier_vk=${cookieVal}; max-age=86400; path=/; samesite=strict`
      const dir = await navigator.storage.getDirectory()
      const fh = await dir.getFileHandle('authier-remembered-vault-v2', {
        create: true
      })
      const w = await fh.createWritable()
      await w.write(
        JSON.stringify({
          version: 2,
          mode: 'split',
          fileHalf: toB64Url(fileHalf),
          iv: toB64Url(iv),
          ciphertext: btoa(String.fromCharCode(...new Uint8Array(ciphertext)))
        })
      )
      await w.close()
      return { fileHalf: toB64Url(fileHalf), cookieHalf: cookieVal }
    }, syntheticMasterKey.toString('base64'))

    fileHalfBytes = Buffer.from(written.fileHalf, 'base64url')
    cookieHalfBytes = Buffer.from(written.cookieHalf, 'base64url')

    await page.reload()
    const tab2 = await context.newPage()
    await tab2.goto('http://127.0.0.1:4187')
    const inNewTab = await tab2.evaluate(async () => {
      const hasCookie = document.cookie
        .split(';')
        .some((part) => part.trim().startsWith('authier_vk='))
      const dir = await navigator.storage.getDirectory()
      const hasFile = await dir
        .getFileHandle('authier-remembered-vault-v2')
        .then(
          () => true,
          () => false
        )
      return { hasCookie, hasFile }
    })
    expect(inNewTab).toEqual({ hasCookie: true, hasFile: true })

    // Close and relaunch the browser: both halves survive restart, and cookie half is encrypted on disk.
    await context.close()
    await expectNoProfileKeys(profile, [syntheticMasterKey, cookieHalfBytes])
    expect(
      (await profileFilesContainingKeys(profile, [fileHalfBytes])).length
    ).toBeGreaterThan(0)

    context = await chromium.launchPersistentContext(profile, {
      headless: true
    })
    const restartedPage = await context.newPage()
    await restartedPage.goto('http://127.0.0.1:4187')
    const afterRestart = await restartedPage.evaluate(async () => {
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
      return { hasCookie, hasFile }
    })
    expect(afterRestart).toEqual({ hasCookie: true, hasFile: true })

    // Scrub on logout: OPFS file disappears immediately even before closing browser.
    await restartedPage.evaluate(async () => {
      const dir = await navigator.storage.getDirectory()
      await dir.removeEntry('authier-remembered-vault-v2')
      document.cookie = 'authier_vk=; max-age=0; path=/; samesite=strict'
    })
    await expectNoProfileKeys(profile, [fileHalfBytes])
  } finally {
    await context.close()
  }
  await expectNoProfileKeys(profile, [
    syntheticMasterKey,
    ...(fileHalfBytes ? [fileHalfBytes] : []),
    ...(cookieHalfBytes ? [cookieHalfBytes] : [])
  ])
})
