import {
  configureRememberedVaultCookieStore,
  forgetRememberedVault,
  readRememberedVault,
  rememberVault
} from '@shared/rememberedVault'
import { createExtensionOffscreenCookieStore } from './extensionCookieStore'
import { cleanupLegacyVault } from './legacyVaultCleanup'
import { backgroundStateSerializableLockedSchema } from './backgroundSchemas'
import { isSupportedSecretKind } from '@shared/secretKinds'
import {
  acknowledgePendingSecrets,
  belongsToVaultKey,
  enqueueSecrets,
  pendingSecretRecord,
  pendingSecretKeyId,
  isCurrentStoredVaultKey,
  readPendingSecrets,
  withVaultWriteLock,
  type PendingSecret
} from './pendingSecrets'
import { createQueuedSecret } from './createQueuedSecret'
import {
  isVaultLockExpired,
  newVaultLockDeadline,
  normalizeVaultLockTimeout
} from './vaultLockDeadline'
import { vaultLockTimeoutSchema } from '@shared/orpc/schemas'
import {
  lockedVaultSnapshotSchema,
  readLockedVaultSnapshot,
  saveLockedVaultSnapshot
} from './lockedVaultStorage'
import debug from 'debug'
import browser from 'webextension-polyfill'
import bowser from 'bowser'
import { removeToken } from '@src/util/accessTokenExtension'
import { recordClockSkew } from '@src/util/clockSkew'
import type {
  IBackgroundStateSerializable,
  IBackgroundStateSerializableLocked,
  SecretSerializedType
} from './backgroundPage'
import { EncryptedSecretType } from '../../../shared/generated/graphqlBaseTypes'
import { reencryptVaultSecrets } from './reencryptVaultSecrets'
import type { SecuritySettings } from './backgroundSchemas'
import { apolloClient } from '@src/apollo/apolloClient'
import {
  SyncEncryptedSecretsDocument,
  SyncEncryptedSecretsQuery,
  SyncEncryptedSecretsQueryVariables,
  MarkAsSyncedMutation,
  MarkAsSyncedMutationVariables,
  MarkAsSyncedDocument,
  LogoutMutation,
  LogoutMutationVariables,
  LogoutDocument
} from '@shared/graphql/ExtensionDevice.codegen'

import {
  ILoginSecret,
  ITOTPSecret,
  IPasskeySecret,
  LoginCredentialsTypeWithMeta,
  TotpTypeWithMeta
} from '@src/util/useDeviceState'

import {
  cryptoKeyToString,
  abToCryptoKey,
  enc,
  dec,
  base64ToBuffer,
  generateEncryptionKey,
  encryptedBuf_to_base64
} from '@util/generateEncryptionKey'
import { toast } from '@src/ExtensionProviders'
import { createTRPCProxyClient } from '@trpc/client'
import type { AppRouter } from './chromeRuntimeListener'
import { chromeLink } from '@capaj/trpc-browser/link'
import { constructURL, matchesCredentialHost } from '@shared/urlUtils'
import { loginCredentialsSchema } from '@shared/loginCredentialsSchema'
import { passkeySchema, type PasskeyData } from '@shared/passkeySchema'
import {
  WebInputsForHostsDocument,
  WebInputsForHostsQuery,
  WebInputsForHostsQueryVariables
} from './chromeRuntimeListener.codegen'
import { WebInputForAutofill } from './WebInputForAutofill'
import {
  getAutofillCredentialsEnabled,
  setAutofillCredentialsEnabled
} from '@src/util/autofillCredentialsPreference'

export const log = debug('au:Device')

// The plaintext `decryptedSecrets` cache is derived on demand via
// `getAllSecretsDecrypted()` and must never hit disk: strip it from every
// `storage.session` write. Restored states recompute it in `initialize()`.
// Remembered vault snapshots are encrypted with a split key: one half lives
// in OPFS (unlinked immediately on lock/logout) and the other in an
// OS-keyring-encrypted extension cookie (Chromium MV3).
export const toPersistedBackgroundState = (
  state: object | null | undefined
) => {
  const { decryptedSecrets: _secrets, ...persisted } = (state ?? {}) as Record<
    string,
    unknown
  >
  void _secrets
  return { ...persisted, decryptedSecrets: [] as never[] }
}

const port = browser.runtime.connect()
export const extensionDeviceTrpc = createTRPCProxyClient<AppRouter>({
  links: [chromeLink({ port })]
})

const browserInfo = bowser.getParser(navigator.userAgent)
const toolbarAction = browser.action ?? browser.browserAction
export const isRunningInBgServiceWorker =
  typeof window === 'undefined' ||
  location.pathname.endsWith('/backgroundPage.html')

if (
  typeof document === 'undefined' &&
  location.protocol === 'chrome-extension:'
) {
  configureRememberedVaultCookieStore(createExtensionOffscreenCookieStore())
}

export const VAULT_LOCK_ALARM = 'lock-authier-vault'

export type SecretTypeUnion = ILoginSecret | ITOTPSecret | IPasskeySecret

const isLoginSecret = (secret: SecretTypeUnion): secret is ILoginSecret =>
  'loginCredentials' in secret

export type AddSecretInput = Array<
  Omit<SecretSerializedType, 'id' | 'kind'> &
    (
      | { kind: EncryptedSecretType.TOTP; totp: TotpTypeWithMeta }
      | {
          kind: EncryptedSecretType.LOGIN_CREDENTIALS
          loginCredentials: LoginCredentialsTypeWithMeta
        }
      | { kind: EncryptedSecretType.PASSKEY; passkey: PasskeyData }
    )
>

export const getDecryptedSecretProp = (
  secret: SecretTypeUnion,
  prop: 'url' | 'label' | 'iconUrl' | 'username' | 'password' | 'totp'
) => {
  if (secret.kind === EncryptedSecretType.PASSKEY) {
    if (prop === 'username') return secret.passkey.userName
    if (prop === 'url' || prop === 'label' || prop === 'iconUrl')
      return secret.passkey[prop] ?? ''
    return ''
  }
  return (
    (secret.kind === EncryptedSecretType.TOTP
      ? secret.totp[prop]
      : secret.loginCredentials[prop]) ?? ''
  )
}

export class DeviceState implements IBackgroundStateSerializable {
  decryptedSecrets: (ILoginSecret | ITOTPSecret | IPasskeySecret)[] = []
  pendingSecretIds: string[] = []
  previousKeyPendingSecretsCount = 0
  #initialization: Promise<void>

  get initialized() {
    return this.#initialization
  }
  lockTimeEnd: number | null = null
  webInputs: WebInputForAutofill[]
  constructor(
    parameters: IBackgroundStateSerializable,
    { listenToStorage = true } = {}
  ) {
    Object.assign(this, parameters)
    this.vaultLockTimeoutSeconds = normalizeVaultLockTimeout(
      parameters.vaultLockTimeoutSeconds
    )
    this.autofillCredentialsEnabled =
      parameters.autofillCredentialsEnabled ?? true
    this.autofillForbiddenUrlPatterns =
      parameters.autofillForbiddenUrlPatterns ?? ''
    //log('device state created', this)

    if (listenToStorage)
      browser.storage.onChanged.addListener(this.onStorageChange)
    this.#initialization = this.initialize()
  }

  email: string
  userId: string
  deviceName: string

  encryptionSalt: string
  masterEncryptionKey: string
  secrets: Array<SecretSerializedType>
  vaultLockTimeoutSeconds: number
  syncTOTP: boolean
  autofillCredentialsEnabled: boolean
  autofillTOTPEnabled: boolean
  autofillForbiddenUrlPatterns: string
  uiLanguage: string
  theme: string
  authSecret: string
  authSecretEncrypted: string
  notificationOnVaultUnlock: boolean
  notificationOnWrongPasswordAttempts: number

  onStorageChange(
    changes: Record<string, browser.Storage.StorageChange>,
    areaName: string
  ) {
    if (areaName !== 'session' || !changes.backgroundState || !device.state)
      return
    if (!changes.backgroundState.newValue) {
      void device.clearLockInterval()
      device.state.masterEncryptionKey = ''
      device.state.authSecret = ''
      device.state.decryptedSecrets = []
      device.state.destroy()
      device.state = null
      const lockedSnapshot = lockedVaultSnapshotSchema.safeParse(
        changes.lockedState?.newValue
      )
      device.lockedState = lockedSnapshot.success ? lockedSnapshot.data : null
      device.listenForUserLogin()
      return
    }
    const nextSnapshot = backgroundStateSerializableLockedSchema.parse(
      changes.backgroundState.newValue
    )
    if (
      nextSnapshot.masterEncryptionKey !== device.state.masterEncryptionKey ||
      nextSnapshot.authSecretEncrypted !== device.state.authSecretEncrypted ||
      nextSnapshot.userId !== device.state.userId ||
      nextSnapshot.encryptionSalt !== device.state.encryptionSalt
    ) {
      const previousState = device.state
      previousState.destroy()
      previousState.masterEncryptionKey = ''
      previousState.authSecret = ''
      previousState.decryptedSecrets = []
      // Passkey approvals are bound to this exact session object. A rotation
      // arriving from another extension window must invalidate that approval.
      device.state = new DeviceState(nextSnapshot)
      void device.restoreVaultLockTimer()
      return
    }
    // Never overwrite the in-memory plaintext cache from disk: persisted
    // snapshots always carry `decryptedSecrets: []`.
    const { decryptedSecrets: _ignored, ...rest } = changes.backgroundState
      .newValue as Record<string, unknown>
    void _ignored
    Object.assign(device.state, rest)
    void device.restoreVaultLockTimer()
  }

  async initialize() {
    await this.restorePendingSecrets()
    this.decryptedSecrets = await this.getAllSecretsDecrypted()
  }

  get unsupportedSecretsCount() {
    return this.secrets.filter(
      ({ kind, deletedAt }) => !deletedAt && !isSupportedSecretKind(kind)
    ).length
  }

  private async restorePendingSecrets() {
    const entries = await readPendingSecrets(this.userId)
    if (!entries.length) {
      this.pendingSecretIds = []
      this.previousKeyPendingSecretsCount = 0
      return
    }
    const owner = {
      userId: this.userId,
      keyId: await pendingSecretKeyId(this.masterEncryptionKey)
    }
    const pending = entries.filter((entry) => belongsToVaultKey(entry, owner))
    this.pendingSecretIds = pending.map(({ operation }) => operation.id)
    this.previousKeyPendingSecretsCount = entries.length - pending.length
    const records = new Map(this.secrets.map((secret) => [secret.id, secret]))
    for (const entry of pending) {
      // A server-confirmed record wins over an ambiguous create acknowledgement.
      if (!records.get(entry.operation.id)?.version) {
        records.set(entry.operation.id, pendingSecretRecord(entry))
      }
    }
    this.secrets = [...records.values()]
  }

  async flushPendingSecrets() {
    if (!(await readPendingSecrets(this.userId)).length) return
    // Web Locks coordinate all extension windows, including a restarted worker.
    // Idempotency on the backend covers crashes after the server commits.
    return navigator.locks.request(`authier-pending-sync:${this.userId}`, () =>
      withVaultWriteLock(this.userId, async () => {
        const key = this.masterEncryptionKey
        const isCurrentSession = () =>
          device.state === this &&
          this.masterEncryptionKey === key &&
          key !== ''
        if (!isCurrentSession()) return
        const entries = await readPendingSecrets(this.userId)
        const owner = {
          userId: this.userId,
          keyId: await pendingSecretKeyId(key)
        }
        const confirmed = new Map<
          PendingSecret,
          Awaited<ReturnType<typeof createQueuedSecret>>
        >()
        try {
          for (const entry of entries) {
            if (
              !belongsToVaultKey(entry, owner) ||
              !isSupportedSecretKind(entry.operation.kind)
            )
              continue
            if (!isCurrentSession()) return
            const saved = await createQueuedSecret(entry, isCurrentSession)
            // A late response must not unlock the vault or publish to another user.
            if (!isCurrentSession()) return
            confirmed.set(entry, saved)
          }
        } finally {
          // Persist a batch once, including successes before a later failure.
          // Keep the queue intact until every acknowledgement has been cached.
          if (confirmed.size && isCurrentSession()) {
            const records = new Map(
              this.secrets.map((secret) => [secret.id, secret])
            )
            for (const saved of confirmed.values()) {
              // Idempotent retries return the original create response, which
              // can predate an update or deletion already received by this device.
              if ((records.get(saved.id)?.version ?? 0) < saved.version)
                records.set(saved.id, saved)
            }
            this.secrets = [...records.values()]
            await this.save()
            if (isCurrentSession()) {
              await acknowledgePendingSecrets([...confirmed.keys()])
              if (isCurrentSession()) await this.save()
            }
          }
        }
      })
    )
  }

  async requireSyncedSecrets(ids?: readonly string[]) {
    const entries = await readPendingSecrets(this.userId)
    if (entries.some(({ operation }) => !ids || ids.includes(operation.id))) {
      throw new Error(
        'This item is saved on this device. Synchronize the vault before editing, deleting, or changing the master password.'
      )
    }
  }

  async setMasterEncryptionKey(masterPassword: string) {
    const key = await generateEncryptionKey(
      masterPassword,
      base64ToBuffer(this.encryptionSalt)
    )
    this.masterEncryptionKey = await cryptoKeyToString(key)
    this.save()
  }

  /**
   * @returns string in base64
   */
  async encrypt(stringToEncrypt: string): Promise<string> {
    const cryptoKey = await abToCryptoKey(
      base64ToBuffer(this.masterEncryptionKey)
    )
    const iv = self.crypto.getRandomValues(new Uint8Array(12))
    const salt = base64ToBuffer(this.encryptionSalt)

    const encrypted = await self.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      cryptoKey,
      enc.encode(stringToEncrypt)
    )

    return encryptedBuf_to_base64(encrypted, iv, salt)
  }

  /**
   * @param encrypted in base64
   * @returns pure string
   */
  async decrypt(encrypted: string): Promise<string> {
    const cryptoKey = await abToCryptoKey(
      base64ToBuffer(this.masterEncryptionKey)
    )
    const encryptedDataBuff = base64ToBuffer(encrypted)
    if (encryptedDataBuff.length < 16 + 12 + 16) {
      throw new Error('Invalid encrypted payload')
    }
    const iv = encryptedDataBuff.slice(16, 16 + 12)
    const data = encryptedDataBuff.slice(16 + 12)

    const decrypted = await self.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      cryptoKey,
      data
    )

    return dec.decode(decrypted)
  }

  async save() {
    await cleanupLegacyVault()
    //TODO: Fix perf
    await this.restorePendingSecrets()
    const decryptedSecrets = await this.getAllSecretsDecrypted()
    if (device.state !== this) return
    device.lockedState = null
    this.decryptedSecrets = decryptedSecrets
    const rememberedSnapshot =
      backgroundStateSerializableLockedSchema.parse(this)
    const maxAgeSeconds =
      typeof this.lockTimeEnd === 'number' && Number.isFinite(this.lockTimeEnd)
        ? Math.ceil((this.lockTimeEnd - Date.now()) / 1000)
        : undefined
    await Promise.all([
      browser.storage.session.set({
        backgroundState: toPersistedBackgroundState(this),
        lockedState: null
      }),
      setAutofillCredentialsEnabled(this.autofillCredentialsEnabled),
      saveLockedVaultSnapshot(this),
      rememberVault(
        rememberedSnapshot,
        maxAgeSeconds !== undefined ? { maxAgeSeconds } : undefined
      )
    ])
    if (isRunningInBgServiceWorker) {
      const icon = browser.runtime.getURL('icon-48.png')
      toolbarAction.setIcon({ path: icon })
    }
  }

  getSecretDecryptedById(id: string) {
    const secret = this.decryptedSecrets.find((secret) => secret.id === id)
    if (secret) {
      return this.decryptSecret(secret)
    }
  }

  /**
   * Only offer secrets within the same registrable domain, respecting public
   * and private suffixes. Sibling service subdomains may share credentials.
   */
  async getSecretsDecryptedByTLD(host: string) {
    const secrets = this.decryptedSecrets.filter(
      (secret): secret is ILoginSecret | ITOTPSecret => {
        if (
          secret.kind !== EncryptedSecretType.LOGIN_CREDENTIALS &&
          secret.kind !== EncryptedSecretType.TOTP
        )
          return false
        const url = getDecryptedSecretProp(secret, 'url')

        return matchesCredentialHost(host, url)
      }
    )
    return Promise.all(
      secrets.map((secret) => {
        return this.decryptSecret(secret)
      })
    )
  }

  getAllSecretsDecrypted() {
    return Promise.all(
      this.secrets
        .filter(
          ({ kind, deletedAt }) => !deletedAt && isSupportedSecretKind(kind)
        )
        .map((secret) => {
          return this.decryptSecret(secret)
        })
    )
  }

  private async decryptSecret(secret: SecretSerializedType) {
    if (!isSupportedSecretKind(secret.kind))
      throw new Error('Update Authier to display this item type')
    const decrypted = await this.decrypt(secret.encrypted)

    let secretDecrypted: ILoginSecret | ITOTPSecret | IPasskeySecret
    if (secret.kind === EncryptedSecretType.TOTP) {
      secretDecrypted = {
        ...secret,
        totp: JSON.parse(decrypted)
      } as ITOTPSecret
    } else if (secret.kind === EncryptedSecretType.LOGIN_CREDENTIALS) {
      const parsed: {
        iconUrl: null
        label: string
        password: string
        url: string
        username: string
      } = JSON.parse(decrypted)

      try {
        loginCredentialsSchema.parse(parsed)
        secretDecrypted = {
          loginCredentials: parsed,
          ...secret
        } as ILoginSecret
      } catch (err: unknown) {
        secretDecrypted = {
          ...secret,
          loginCredentials: {
            username: '',
            password: '',
            parseError: err as Error,
            label: parsed.label,
            url: parsed.url
          }
        } as ILoginSecret
      }
    } else if (secret.kind === EncryptedSecretType.PASSKEY) {
      secretDecrypted = {
        ...secret,
        kind: EncryptedSecretType.PASSKEY,
        passkey: passkeySchema.parse(JSON.parse(decrypted))
      }
    } else {
      throw new Error('Unknown secret type')
    }

    return secretDecrypted
  }

  /**
   * fetches newly added/deleted/updated secrets from the backend and updates the device state
   */
  async backendSync() {
    await this.flushPendingSecrets().catch(() => {
      // A quota or upload failure must not block remote updates and deletions.
      // The durable queue and pending-save indicator retain the unsent items.
      console.warn('Some locally saved items are still waiting to synchronize')
    })
    if (device.state !== this) return
    const syncKey = this.masterEncryptionKey
    const startedAt = Date.now()
    const startedMonotonic = performance.now()
    const { data } = await apolloClient.query<
      SyncEncryptedSecretsQuery,
      SyncEncryptedSecretsQueryVariables
    >({
      query: SyncEncryptedSecretsDocument,
      fetchPolicy: 'network-only',
      // A shared in-flight response could predate this clock measurement.
      context: { queryDeduplication: false }
    })
    const finishedAt = Date.now()
    const elapsedMs = performance.now() - startedMonotonic
    // A lock, login, or password rotation invalidates this response's key.
    if (device.state !== this || this.masterEncryptionKey !== syncKey) return
    if (data) {
      await recordClockSkew({
        serverTime: data.osTime,
        startedAt,
        finishedAt,
        elapsedMs
      }).catch((error: unknown) => {
        console.warn('Could not save the clock check', error)
      })
      if (device.state !== this || this.masterEncryptionKey !== syncKey) return
      const deviceState = device.state
      if (data && deviceState) {
        const backendRemovedSecrets =
          data.currentDevice.encryptedSecretsToSync.filter(
            ({ deletedAt }) => deletedAt
          )
        const newAndUpdatedSecrets =
          data.currentDevice.encryptedSecretsToSync.filter(
            ({ deletedAt }) => !deletedAt
          )

        const secretsBeforeSync = deviceState.secrets
        const unchangedSecrets = secretsBeforeSync.filter(
          ({ id }) =>
            !backendRemovedSecrets.find(
              (removedSecret) => id === removedSecret.id
            ) &&
            !newAndUpdatedSecrets.find(
              (updatedSecret) => id === updatedSecret.id
            )
        )

        deviceState.secrets = [...unchangedSecrets, ...newAndUpdatedSecrets]

        await this.initialize()
        if (device.state !== this || this.masterEncryptionKey !== syncKey)
          return
        const webInputs = await this.getWebInputs()
        if (device.state !== this || this.masterEncryptionKey !== syncKey)
          return

        this.webInputs = webInputs
        await this.save()

        await apolloClient.mutate<
          MarkAsSyncedMutation,
          MarkAsSyncedMutationVariables
        >({ mutation: MarkAsSyncedDocument })

        const actuallyRemovedOnThisDevice = backendRemovedSecrets.filter(
          ({ id: removedId }) => {
            return secretsBeforeSync.find(({ id }) => removedId === id)
          }
        )
        log('actuallyRemovedOnThisDevice', actuallyRemovedOnThisDevice)
        return {
          removedSecrets: actuallyRemovedOnThisDevice.length,
          newAndUpdatedSecrets: newAndUpdatedSecrets.length
        }
      }
    }
  }

  async findExistingSecret(secret: LoginCredentialsTypeWithMeta) {
    const hostname = constructURL(secret.url).hostname
    if (!hostname) {
      return undefined
    }
    const existingSecretsOnHostname =
      await this.getSecretsDecryptedByTLD(hostname)

    return existingSecretsOnHostname.find(
      (s) => isLoginSecret(s) && s.loginCredentials.username === secret.username
      // (isTotpSecret(s) && s.totp === secret.) // TODO we need to test this with import of TOTP from bitwarden
    )
  }

  /**
   * invokes the backend mutation and pushes the new secret to the bgState
   * @param secrets
   * @returns the added secret in base64
   */
  async addSecrets(secrets: AddSecretInput) {
    const key = this.masterEncryptionKey
    const owner = {
      userId: this.userId,
      keyId: await pendingSecretKeyId(key)
    }
    const pending: PendingSecret[] = await Promise.all(
      secrets.map(async (secret) => {
        let payload:
          | TotpTypeWithMeta
          | LoginCredentialsTypeWithMeta
          | PasskeyData
          | undefined
        if (secret.kind === EncryptedSecretType.PASSKEY) {
          payload = passkeySchema.parse(secret.passkey)
        } else if (secret.kind === EncryptedSecretType.TOTP) {
          payload = secret.totp
        } else {
          payload = secret.loginCredentials
        }
        if (!payload) throw new Error('Missing secret payload')
        const stringToEncrypt = JSON.stringify(payload)

        const encrypted = await this.encrypt(stringToEncrypt)

        return {
          ...owner,
          createdAt: new Date().toISOString(),
          operation: {
            id: crypto.randomUUID(),
            operationId: crypto.randomUUID(),
            encrypted,
            kind: secret.kind
          }
        }
      })
    )

    // No network request or successful-save response before durable ciphertext.
    // Failure here must propagate; the caller still owns its unsaved input.
    await withVaultWriteLock(this.userId, async () => {
      if (
        device.state !== this ||
        this.masterEncryptionKey !== key ||
        !(await isCurrentStoredVaultKey(owner))
      )
        throw new Error('Unlock the vault to save this item')
      await enqueueSecrets(pending)
    })
    if (device.state === this && this.masterEncryptionKey === key) {
      await this.save().catch(() => {
        // The durable queue can rebuild the cache after a restart.
        console.warn('Saved locally; the vault view could not be refreshed')
      })
      void this.flushPendingSecrets().catch(() => {
        // Keep ciphertext and both IDs for the next alarm/manual sync.
      })
    }
    return pending.map(pendingSecretRecord)
  }

  /**
   * called on each backend sync
   */
  async getWebInputs() {
    const hostnames = this.decryptedSecrets
      .filter(
        (secret): secret is ILoginSecret | ITOTPSecret =>
          secret.kind === EncryptedSecretType.LOGIN_CREDENTIALS ||
          secret.kind === EncryptedSecretType.TOTP
      )
      .map((s) =>
        s.kind === EncryptedSecretType.TOTP
          ? s.totp.url
          : s.loginCredentials.url
      )
      .filter((h) => !!h)
      .map((h) => constructURL(h as string).hostname) as string[]
    const { data } = await apolloClient.query<
      WebInputsForHostsQuery,
      WebInputsForHostsQueryVariables
    >({
      query: WebInputsForHostsDocument,
      variables: {
        hosts: hostnames
      },
      fetchPolicy: 'network-only'
    })
    return data?.webInputs ?? []
  }

  async removeSecret(secretId: string) {
    await this.requireSyncedSecrets([secretId])
    await browser.storage.session.set({
      backgroundState: {
        ...toPersistedBackgroundState(device.state),
        secrets: device.state?.secrets.filter((s) => s.id !== secretId)
      }
    })
    this.secrets = this.secrets.filter((s) => s.id !== secretId)
    await this.save()
  }

  async removeSecrets(secretIds: string[]) {
    await this.requireSyncedSecrets(secretIds)
    await browser.storage.session.set({
      backgroundState: {
        ...toPersistedBackgroundState(device.state),
        secrets: device.state?.secrets.filter((s) => !secretIds.includes(s.id))
      }
    })
    this.secrets = this.secrets.filter((s) => !secretIds.includes(s.id))
    await this.save()
  }

  destroy() {
    browser.storage.onChanged.removeListener(this.onStorageChange)
  }
}

/**
 * This class is used to manage the state of Authier extension. It is used in vault, popup and service worker.
 * Uses session storage to store the state of the device and events to keep the state in sync between vault, popup and service worker
 */
class ExtensionDevice {
  state: DeviceState | null = null
  fireToken: string | null = null
  lockedState: IBackgroundStateSerializableLocked | null = null
  id: string | null = null
  name: string
  initCallbacks: (() => void)[] = []
  isInitialized = false
  lockInterval: ReturnType<typeof setInterval> | null = null
  private lockTimerGeneration = 0
  private loginListener:
    | ((
        changes: Record<string, browser.Storage.StorageChange>,
        areaName: string
      ) => void)
    | null = null

  constructor() {
    if (isRunningInBgServiceWorker) {
      browser.alarms?.onAlarm.addListener((alarm) => {
        if (alarm.name !== VAULT_LOCK_ALARM) return
        this.onInitDone(() => {
          void this.ensureUnlocked()
        })
      })
    }
  }

  async startLockInterval(lockTime: number) {
    await extensionDeviceTrpc.setLockInterval.mutate({ time: lockTime })
  }

  onInitDone(callback: () => void) {
    if (this.isInitialized) {
      callback()
    } else {
      this.initCallbacks.push(callback)
    }
  }

  get platform() {
    return browserInfo.getOSName()
  }
  /**
   * runs on startup
   */
  async initialize() {
    this.isInitialized = false
    this.state?.destroy()
    this.state = null
    await cleanupLegacyVault()
    const [id, persistedLockedState] = await Promise.all([
      this.getDeviceId(),
      readLockedVaultSnapshot()
    ])
    // Read the live session after device-ID/migration I/O, and re-read after
    // restoring a remembered snapshot so a concurrent login or lock wins.
    let storage = (await browser.storage.session.get()) as {
      backgroundState: IBackgroundStateSerializable | null
      lockedState: IBackgroundStateSerializableLocked | null
    }
    this.id = id
    this.lockedState = storage.lockedState ?? persistedLockedState
    let storedState: IBackgroundStateSerializable | null =
      storage.backgroundState ?? null

    if (storage.lockedState) {
      this.lockedState = storage.lockedState
      storedState = null
    } else if (!storedState) {
      const rememberedSnapshot = await readRememberedVault()
      storage = (await browser.storage.session.get()) as {
        backgroundState: IBackgroundStateSerializable | null
        lockedState: IBackgroundStateSerializableLocked | null
      }
      if (storage.backgroundState) {
        storedState = storage.backgroundState
      } else if (storage.lockedState) {
        this.lockedState = storage.lockedState
        storedState = null
      } else {
        const remembered =
          backgroundStateSerializableLockedSchema.safeParse(rememberedSnapshot)
        storedState = remembered.success ? remembered.data : null
      }
    }

    // Never decrypt or re-persist a timed-out snapshot, including legacy
    // snapshots which cannot establish when the vault was last unlocked.
    if (storedState && isVaultLockExpired(storedState)) {
      this.lockedState = lockedVaultSnapshotSchema.parse({
        ...storedState,
        vaultLockTimeoutSeconds: normalizeVaultLockTimeout(
          storedState.vaultLockTimeoutSeconds
        )
      })
      storedState = null
      await forgetRememberedVault()
      await saveLockedVaultSnapshot(this.lockedState)
    }

    if (storedState) {
      this.state = new DeviceState(storedState)
      this.name = storedState.deviceName
      await this.state.save()
    } else {
      this.listenForUserLogin()
      if (this.lockedState) {
        await browser.storage.session.set({
          backgroundState: null,
          lockedState: this.lockedState
        })
      } else {
        // no state and no locked state, this is a new device
        this.name = this.generateDeviceName()
      }
    }

    await this.restoreVaultLockTimer()

    this.fireToken = null // TODO: remove this
    this.isInitialized = true
    const initCallbacks = this.initCallbacks
    this.initCallbacks = []
    initCallbacks.forEach((callback) => callback())
    log('Extension device initialized with id ', this.id)
  }

  listenForUserLogin() {
    this.state = null
    if (this.loginListener) return
    const onStorageChangeLogin = (
      changes: Record<string, browser.Storage.StorageChange>,
      areaName: string
    ) => {
      const nextBackgroundState = changes.backgroundState?.newValue
      const nextLockedState = changes.lockedState?.newValue

      if (areaName === 'session' && nextBackgroundState) {
        if (!this.state) {
          this.state = new DeviceState(
            nextBackgroundState as IBackgroundStateSerializable
          )
          void this.restoreVaultLockTimer()
        }
        browser.storage.onChanged.removeListener(onStorageChangeLogin)
        this.loginListener = null
      } else if (areaName === 'session' && nextLockedState) {
        this.lockedState = nextLockedState as IBackgroundStateSerializableLocked
      }
    }
    this.loginListener = onStorageChangeLogin
    browser.storage.onChanged.addListener(onStorageChangeLogin)
  }

  generateDeviceName(): string {
    return `${browserInfo.getOSName()} ${browserInfo.getBrowserName()} extension`
  }
  async clearLocalStorage() {
    const state = this.state
    this.state = null
    this.lockedState = null
    state?.destroy()
    if (state) {
      state.masterEncryptionKey = ''
      state.authSecret = ''
      state.decryptedSecrets = []
    }
    await this.clearLockInterval()
    const [deviceId, autofillCredentialsEnabled] = await Promise.all([
      this.getDeviceId(),
      getAutofillCredentialsEnabled()
    ])
    await forgetRememberedVault()
    await browser.storage.session.clear()
    await browser.storage.local.remove('lockedState')
    this.state = null

    await Promise.all([
      browser.storage.local.set({ deviceId }),
      setAutofillCredentialsEnabled(autofillCredentialsEnabled)
    ])
  }
  /**
   * @returns a stored deviceId or a new UUID if the extension was just installed
   */
  async getDeviceId() {
    const storage = await browser.storage.local.get('deviceId')
    if (!storage.deviceId) {
      const deviceId = crypto.randomUUID()
      await browser.storage.local.set({ deviceId: deviceId })
      log('Creating new deviceID', deviceId)
      return deviceId
    } else {
      log('Got deviceID', storage.deviceId)
      return storage.deviceId as ReturnType<typeof crypto.randomUUID>
    }
  }

  generateBackendSecret() {
    return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
      byte.toString(16).padStart(2, '0')
    ).join('')
  }

  /**
   * @returns strings in base64
   */
  async initLocalDeviceAuthSecret(
    masterEncryptionKey: CryptoKey,
    salt: Uint8Array
  ): Promise<{
    addDeviceSecret: string
    addDeviceSecretEncrypted: string
  }> {
    const authSecret = this.generateBackendSecret()
    const iv = self.crypto.getRandomValues(new Uint8Array(12))

    const addDeviceSecretAb = await self.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      masterEncryptionKey,
      enc.encode(authSecret)
    )

    const addDeviceSecretEncrypted = encryptedBuf_to_base64(
      addDeviceSecretAb,
      iv,
      salt
    )

    return {
      addDeviceSecret: authSecret,
      addDeviceSecretEncrypted: addDeviceSecretEncrypted
    }
  }

  async lock() {
    const stateToLock = this.state
    if (!stateToLock) return

    if (isRunningInBgServiceWorker) {
      const lockIcon = browser.runtime.getURL('icon-lock-48.png')
      toolbarAction.setIcon({ path: lockIcon })
    }

    log('locking device')

    const {
      email,
      userId,
      secrets,
      encryptionSalt,
      vaultLockTimeoutSeconds: lockTime,
      syncTOTP,
      autofillCredentialsEnabled,
      autofillTOTPEnabled,
      autofillForbiddenUrlPatterns,
      uiLanguage,
      theme,
      authSecretEncrypted,
      notificationOnWrongPasswordAttempts,
      notificationOnVaultUnlock
    } = stateToLock

    this.lockedState = {
      email,
      notificationOnWrongPasswordAttempts,
      notificationOnVaultUnlock,
      userId,
      secrets,
      deviceName: this.name,
      encryptionSalt,
      authSecretEncrypted,
      vaultLockTimeoutSeconds: lockTime,
      syncTOTP,
      autofillTOTPEnabled,
      autofillCredentialsEnabled,
      autofillForbiddenUrlPatterns,
      uiLanguage,
      theme
    }
    stateToLock.destroy()
    stateToLock.masterEncryptionKey = ''
    stateToLock.authSecret = ''
    stateToLock.decryptedSecrets = []
    this.state = null
    this.listenForUserLogin()
    // Invalidate the live session before any asynchronous persistence. An
    // in-flight save or request must observe that the vault is already locked.
    await this.clearLockInterval()
    await forgetRememberedVault()
    await saveLockedVaultSnapshot(this.lockedState)
    await browser.storage.session.set({
      lockedState: this.lockedState,
      backgroundState: null
    }) // restore deviceId so that we keep it even after logout
    await browser.storage.session.remove([
      'currentAddDeviceSecret',
      'addDeviceSecretEncrypted',
      'generatedPasswordHistory'
    ])
  }
  async clearAndReload() {
    await removeToken()
    await device.clearLocalStorage()

    device.listenForUserLogin()
    browser.runtime.reload()
  }

  async logout() {
    try {
      await apolloClient.mutate<LogoutMutation, LogoutMutationVariables>({
        mutation: LogoutDocument
      })
    } catch (err: any) {
      toast({
        title: `There was an error logging out: ${err.message} \n., you will need to deauthorize the device manually in device management.`,
        status: 'error',
        onCloseComplete: () => {
          this.clearAndReload()
        }
      })
    } finally {
      await this.clearAndReload()
    }
    await this.clearAndReload()
  }

  async serializeSecrets(
    secrets: readonly SecretSerializedType[],
    newKey: CryptoKey
  ) {
    const state = this.state
    if (!state) {
      throw new Error('device not initialized')
    }
    await state.requireSyncedSecrets()
    return reencryptVaultSecrets(
      secrets,
      state.masterEncryptionKey,
      newKey,
      state.encryptionSalt
    )
  }

  async setDeviceSettings(config: SecuritySettings) {
    if (!this.state) {
      console.warn('cannot set device settings, device not initialized')
      return
    }

    this.state.autofillCredentialsEnabled = config.autofillCredentialsEnabled
    this.state.autofillTOTPEnabled = config.autofillTOTPEnabled
    this.state.autofillForbiddenUrlPatterns =
      config.autofillForbiddenUrlPatterns ??
      this.state.autofillForbiddenUrlPatterns
    this.state.syncTOTP = config.syncTOTP
    this.state.uiLanguage = config.uiLanguage
    this.state.notificationOnWrongPasswordAttempts =
      config.notificationOnWrongPasswordAttempts
    this.state.notificationOnVaultUnlock = config.notificationOnVaultUnlock

    await this.setLockTime(config.vaultLockTimeoutSeconds)
  }

  async save(deviceState: IBackgroundStateSerializable) {
    const previous = this.state
    const sameAccount = previous?.userId === deviceState.userId
    let deadline = deviceState.lockTimeEnd
    if (normalizeVaultLockTimeout(deviceState.vaultLockTimeoutSeconds) === 0) {
      deadline = null
    } else if (deadline === undefined || deadline === null) {
      deadline =
        sameAccount && previous.lockTimeEnd
          ? previous.lockTimeEnd
          : newVaultLockDeadline(deviceState.vaultLockTimeoutSeconds)
    }
    this.state = new DeviceState({
      ...deviceState,
      lockTimeEnd: deadline
    })
    previous?.destroy()
    await this.restoreVaultLockTimer()
    if (!this.state) return
    await this.state.save()
  }

  async unlock(
    resolveKeys: (
      snapshot: IBackgroundStateSerializableLocked
    ) => Promise<
      Pick<IBackgroundStateSerializable, 'masterEncryptionKey' | 'authSecret'>
    >
  ) {
    const snapshot = this.lockedState
    if (!snapshot || this.state) throw new Error('Vault session changed')
    await cleanupLegacyVault()
    const keys = await resolveKeys(snapshot)
    // A password derivation can finish after logout or another window changes
    // the account. Check immediately before installing the unlocked session.
    if (this.lockedState !== snapshot || this.state)
      throw new Error('Vault session changed. Try unlocking again.')
    await this.save({ ...snapshot, ...keys })
  }

  async commitPasswordRotation(
    previousState: DeviceState,
    nextState: IBackgroundStateSerializable
  ) {
    if (this.state === previousState) {
      await this.save(nextState)
      return
    }
    const lockedState = this.lockedState
    if (
      this.state ||
      !lockedState ||
      lockedState.userId !== previousState.userId ||
      lockedState.encryptionSalt !== previousState.encryptionSalt ||
      lockedState.authSecretEncrypted !== previousState.authSecretEncrypted
    ) {
      return
    }
    // Completing the server request must not undo an automatic/manual lock.
    // Keep its ciphertext and verifier current so the new password unlocks it.
    const nextLockedState = lockedVaultSnapshotSchema.parse(nextState)
    this.lockedState = nextLockedState
    await saveLockedVaultSnapshot(nextLockedState)
    await browser.storage.session.set({
      backgroundState: null,
      lockedState: nextLockedState
    })
  }

  async ensureUnlocked() {
    if (this.state && isVaultLockExpired(this.state)) await this.lock()
    return Boolean(this.state?.masterEncryptionKey)
  }

  async restoreVaultLockTimer() {
    if (!isRunningInBgServiceWorker) return
    const generation = ++this.lockTimerGeneration
    if (this.lockInterval) clearInterval(this.lockInterval)
    this.lockInterval = null
    const unlocked = await this.ensureUnlocked()
    if (generation !== this.lockTimerGeneration) return
    if (!unlocked || !this.state?.lockTimeEnd) {
      await browser.alarms?.clear(VAULT_LOCK_ALARM)
      return
    }
    // Alarms wake suspended MV3 service workers. The persisted absolute
    // deadline also protects restarts and delays while the computer sleeps.
    await browser.alarms?.create(VAULT_LOCK_ALARM, {
      when: this.state.lockTimeEnd
    })
    if (generation !== this.lockTimerGeneration) return
    this.lockInterval = setInterval(() => {
      void this.ensureUnlocked()
    }, 1000)
  }

  // null is when user disables the vault lock
  async setLockTime(lockTime: number) {
    if (!this.state) {
      console.warn('cannot set device settings, device not initialized')
      return
    }
    vaultLockTimeoutSchema.parse(lockTime)
    this.state.vaultLockTimeoutSeconds = lockTime
    this.state.lockTimeEnd = newVaultLockDeadline(lockTime)
    await this.restoreVaultLockTimer()
    await this.state?.save()
  }

  async clearLockInterval() {
    this.lockTimerGeneration++
    if (this.lockInterval) {
      clearInterval(this.lockInterval)
    }
    this.lockInterval = null
    if (isRunningInBgServiceWorker)
      await browser.alarms?.clear(VAULT_LOCK_ALARM)
  }

  async setWebInputs(inputs: WebInputForAutofill[]) {
    if (!this.state) {
      console.warn('cannot set web inputs, device not initialized')
      return
    }
    this.state.webInputs = inputs
    await this.state.save()
  }
}
if (
  location.href.startsWith('chrome-extension://') === false &&
  location.href.startsWith('moz-extension://') === false
) {
  console.warn('location.href', location.href)

  throw new Error(
    'This file should only be imported in vault/popup/service worker' // importing in content script adds unnecessary performance overhead to each page user visits
  )
}
export const device = new ExtensionDevice()
export const deviceInitialization = device.initialize()
