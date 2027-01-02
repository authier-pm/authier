vi.mock('@shared/rememberedVault', async () => {
  const actual = await vi.importActual<
    typeof import('@shared/rememberedVault')
  >('@shared/rememberedVault')
  return {
    ...actual,
    configureRememberedVaultCookieStore: vi.fn(),
    rememberVault: vi.fn().mockResolvedValue(undefined),
    readRememberedVault: vi.fn().mockResolvedValue(null),
    forgetRememberedVault: vi.fn().mockResolvedValue(undefined)
  }
})
vi.mock('@src/background/legacyVaultCleanup', () => ({
  cleanupLegacyVault: vi.fn().mockResolvedValue(undefined)
}))
import { mockDate, unmockDate } from 'proxy-date'
import { beforeAll, afterAll, vi } from 'vitest'

// Mock chromeLink TODO figure out why vitest has issues with importing chromeLink
vi.mock('@capaj/trpc-browser/link', () => ({
  chromeLink: vi.fn(() => {
    return () => ({
      subscribe: vi.fn(),
      unsubscribe: vi.fn()
    })
  })
}))

// Mock BroadcastChannel
// @ts-expect-error
window.BroadcastChannel = function BroadcastChannel() {}

// Mock location object for browser extension environment
// This is needed because location.href is read-only in jsdom
Object.defineProperty(window, 'location', {
  value: {
    href: 'chrome-extension://mock-extension-id/popup.html',
    pathname: '/popup.html',
    search: '',
    hash: '',
    host: 'mock-extension-id',
    hostname: 'mock-extension-id',
    protocol: 'chrome-extension:',
    origin: 'chrome-extension://mock-extension-id',
    port: '',
    startsWith: function (str: string) {
      return this.href.startsWith(str)
    },
    includes: function (str: string) {
      return this.href.includes(str)
    }
  },
  writable: true
})

Object.defineProperty(window.navigator, 'clipboard', {
  value: {
    writeText: vi.fn().mockResolvedValue(undefined)
  },
  writable: true,
  configurable: true
})

Object.defineProperty(globalThis, 'location', {
  value: window.location,
  writable: true,
  configurable: true
})

// Create a manual mock for browser extension API
const browserMock = {
  storage: {
    local: {
      get: vi.fn().mockResolvedValue({}),
      set: vi.fn().mockResolvedValue(undefined),
      remove: vi.fn().mockResolvedValue(undefined),
      clear: vi.fn().mockResolvedValue(undefined)
    },
    session: {
      get: vi.fn().mockResolvedValue({}),
      set: vi.fn().mockResolvedValue(undefined),
      remove: vi.fn().mockResolvedValue(undefined),
      clear: vi.fn().mockResolvedValue(undefined)
    },
    sync: {
      get: vi.fn().mockResolvedValue({}),
      set: vi.fn().mockResolvedValue(undefined),
      remove: vi.fn().mockResolvedValue(undefined),
      clear: vi.fn().mockResolvedValue(undefined)
    },
    onChanged: {
      addListener: vi.fn(),
      removeListener: vi.fn()
    }
  },
  runtime: {
    sendMessage: vi.fn().mockResolvedValue(undefined),
    onMessage: {
      addListener: vi.fn(),
      removeListener: vi.fn()
    },
    getURL: vi
      .fn()
      .mockImplementation(
        (path) => `chrome-extension://mock-extension-id/${path}`
      ),
    getManifest: vi.fn().mockReturnValue({ version: '1.0.0' }),
    connect: vi.fn().mockReturnValue({
      onDisconnect: { addListener: vi.fn() },
      onMessage: { addListener: vi.fn() },
      postMessage: vi.fn()
    })
  },
  tabs: {
    query: vi.fn().mockResolvedValue([]),
    create: vi.fn().mockResolvedValue({}),
    sendMessage: vi.fn().mockResolvedValue(undefined)
  }
}

// Make browser available globally
global.browser = browserMock

vi.mock('webextension-polyfill', () => {
  return {
    default: browserMock,
    browser: browserMock
  }
})

vi.mock('@src/background/ExtensionDevice', () => {
  return {
    device: {
      initialize: vi.fn().mockResolvedValue(undefined),
      state: {
        decryptedSecrets: [],
        getAllSecretsDecrypted: vi.fn().mockResolvedValue([]),
        getSecretsDecryptedByTLD: vi.fn().mockResolvedValue([]),
        addSecrets: vi.fn().mockResolvedValue([]),
        requireSyncedSecrets: vi.fn().mockResolvedValue(undefined),
        encrypt: vi.fn().mockResolvedValue('encrypted-string'),
        decrypt: vi.fn().mockResolvedValue('decrypted-string'),
        save: vi.fn().mockResolvedValue(undefined)
      },
      platform: 'Mock OS',
      startLockInterval: vi.fn().mockResolvedValue(undefined),
      clearLockInterval: vi.fn().mockResolvedValue(undefined),
      generateDeviceName: vi.fn().mockReturnValue('Mock Device Name'),
      setLockTime: vi.fn(),
      onInitDone: vi.fn((callback) => callback()),
      isInitialized: true,
      id: 'mock-device-id',
      name: 'Mock Device Name',
      lockedState: null,
      fireToken: 'mock-fire-token',
      listenForUserLogin: vi.fn()
    },
    log: vi.fn(),
    isRunningInBgServiceWorker: false,
    getDecryptedSecretProp: vi.fn().mockReturnValue(''),
    extensionDeviceTrpc: {
      setLockInterval: {
        mutate: vi.fn().mockResolvedValue(undefined)
      }
    }
  }
})

// Global setup
beforeAll(() => {
  mockDate('2037-03-03T13:33:33.333Z')
})

// Global teardown
afterAll(() => {
  unmockDate()
  vi.clearAllMocks()
})
