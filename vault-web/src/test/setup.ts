import 'fake-indexeddb/auto'
import {
  deleteDocumentCookie,
  forgetRememberedVault,
  REMEMBERED_VAULT_COOKIE_NAME
} from '@shared/rememberedVault'
import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'
import { setAccessToken } from '@/lib/accessToken'
import { createMemoryOpfsDirectory } from './opfsMock'

export const testOpfs = createMemoryOpfsDirectory()

Object.defineProperty(navigator, 'storage', {
  configurable: true,
  value: {
    getDirectory: async () => testOpfs.directory
  }
})

Object.defineProperty(navigator, 'locks', {
  configurable: true,
  value: {
    request: (_name: string, callback: () => Promise<unknown>) => callback()
  }
})

afterEach(async () => {
  cleanup()
  await forgetRememberedVault()
  testOpfs.files.clear()
  deleteDocumentCookie(REMEMBERED_VAULT_COOKIE_NAME)
  setAccessToken(null)
  window.localStorage.clear()
})
