import {
  defaultMasterDeviceResetConfig,
  type MasterDeviceResetConfig
} from '../../../shared/masterDeviceResetConfig'
import {
  forgetRememberedVault,
  readRememberedVault,
  rememberVault
} from '@shared/rememberedVault'
import { cleanupLegacyVault } from '@/lib/legacyVaultCleanup'
import { sessionBootstrapSchema } from '@shared/orpc/schemas'
import { z } from 'zod'
import {
  abToCryptoKey,
  cryptoKeyToString,
  base64ToBuffer,
  bufferToBase64,
  decryptDeviceSecretWithPassword,
  decryptString,
  generateEncryptionKey,
  initLocalDeviceAuthSecret
} from '@shared/cryptoUtils'
import type { VaultApiOutputs } from '@shared/orpc/contract'
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { onUnauthorizedSession } from '@/lib/authEvents'
import { orpcClient } from '@/lib/orpc'
import { collectVaultChanges, mergeVaultChanges } from '@/lib/vaultSync'
import { ORPCError } from '@orpc/client'
import {
  getOrCreateDeviceIdentity,
  type DeviceIdentity
} from '@/lib/deviceIdentity'
import { purgeLegacyVaultCredentials, setAccessToken } from '@/lib/accessToken'
import {
  decryptSecrets,
  encryptLoginSecret,
  encryptTotpSecret,
  type DecryptedVaultSecret,
  type LoginSecretValues,
  type TotpSecretValues
} from '@/lib/vaultSecrets'

type SessionBootstrap = VaultApiOutputs['session']['bootstrap']
type ApprovedChallenge = Extract<
  VaultApiOutputs['auth']['requestDeviceChallenge'],
  { status: 'approved' }
>
type PendingChallenge = Extract<
  VaultApiOutputs['auth']['requestDeviceChallenge'],
  { status: 'pending' }
>
type AuthenticatedSession = VaultApiOutputs['auth']['refresh']
type RefreshedTokens = VaultApiOutputs['auth']['refreshTokens']
type SessionAuthOptions = {
  email: string
  encryptionSalt: string
  authSecretEncrypted: string
  masterEncryptionKey: CryptoKey
}

type LockedVaultState = {
  userId: string
  email: string
  deviceName: string
  encryptionSalt: string
  authSecretEncrypted: string
  vaultLockTimeoutSeconds: number
}

type PendingLoginState = {
  email: string
  password: string
  lastResult: PendingChallenge
}

type VaultStatus = 'guest' | 'locked' | 'authenticated'

type VaultSessionContextValue = {
  status: VaultStatus
  deviceIdentity: DeviceIdentity
  session: SessionBootstrap | null
  lockedState: LockedVaultState | null
  decryptedSecrets: DecryptedVaultSecret[]
  skippedSecretsCount: number
  pendingLogin: PendingLoginState | null
  isBusy: boolean
  isSyncingVault: boolean
  submitLogin: (
    email: string,
    password: string
  ) => Promise<'authenticated' | 'pending'>
  pollPendingLogin: () => Promise<'authenticated' | 'pending'>
  requestMasterDeviceReset: (challengeId: number) => Promise<void>
  register: (
    email: string,
    password: string,
    config?: MasterDeviceResetConfig
  ) => Promise<void>
  unlockVault: (password: string) => Promise<void>
  syncVault: () => Promise<void>
  lockVault: () => void
  logout: () => Promise<void>
  createLoginSecret: (values: LoginSecretValues) => Promise<void>
  createTotpSecret: (values: TotpSecretValues) => Promise<void>
  updateLoginSecret: (id: string, values: LoginSecretValues) => Promise<void>
  updateTotpSecret: (id: string, values: TotpSecretValues) => Promise<void>
  deleteSecret: (id: string) => Promise<void>
}

const LOCKED_STATE_STORAGE_KEY = 'authier-vault-locked-state'
const STALE_SYNC_THRESHOLD_MS = 48 * 60 * 60 * 1000

const VaultSessionContext = createContext<VaultSessionContextValue | null>(null)

const isSyncStale = (lastSyncAt: string | null) => {
  if (!lastSyncAt) {
    return true
  }

  const lastSyncTime = Date.parse(lastSyncAt)

  if (Number.isNaN(lastSyncTime)) {
    return true
  }

  return Date.now() - lastSyncTime >= STALE_SYNC_THRESHOLD_MS
}

const readStoredJson = <T,>(key: string): T | null => {
  const rawValue = window.localStorage.getItem(key)

  if (!rawValue) {
    return null
  }

  try {
    return JSON.parse(rawValue) as T
  } catch {
    return null
  }
}

export function VaultSessionProvider({ children }: { children: ReactNode }) {
  const [deviceIdentity] = useState(getOrCreateDeviceIdentity)
  const [refreshToken, setRefreshToken] = useState<string | null>(() => {
    purgeLegacyVaultCredentials()
    return null
  })
  const [lockedState, setLockedStateState] = useState<LockedVaultState | null>(
    () => readStoredJson<LockedVaultState>(LOCKED_STATE_STORAGE_KEY)
  )
  const [session, setSession] = useState<SessionBootstrap | null>(null)
  const [masterKey, setMasterKey] = useState<CryptoKey | null>(null)
  const [decryptedSecrets, setDecryptedSecrets] = useState<
    DecryptedVaultSecret[]
  >([])
  const [skippedSecretsCount, setSkippedSecretsCount] = useState(0)
  const [pendingLogin, setPendingLogin] = useState<PendingLoginState | null>(
    null
  )
  const [isBusy, setIsBusy] = useState(false)
  const [isSyncingVault, setIsSyncingVault] = useState(false)
  const sessionEpochRef = useRef(0)
  const syncCursorRef = useRef<string | undefined>(undefined)
  const deletedVersionsRef = useRef(new Map<string, number>())
  const syncVaultPromiseRef = useRef<Promise<void> | null>(null)
  const lastKnownSyncAtRef = useRef<string | null>(null)
  const attemptedAutoSyncKeyRef = useRef<string | null>(null)

  let status: VaultStatus = 'guest'
  if (lockedState) status = 'locked'
  if (session) status = 'authenticated'

  const clearUnlockedSession = () => {
    sessionEpochRef.current += 1
    syncCursorRef.current = undefined
    deletedVersionsRef.current.clear()
    const forgotten = forgetRememberedVault()
    setAccessToken(null)
    setSession(null)
    setMasterKey(null)
    setPendingLogin(null)
    setDecryptedSecrets([])
    setSkippedSecretsCount(0)
    setRefreshToken(null)
    return forgotten
  }

  const clearVaultSession = () => {
    const forgotten = clearUnlockedSession()
    setRefreshToken(null)
    setLockedState(null)
    return forgotten
  }

  useEffect(() => {
    const unsubscribe = onUnauthorizedSession(() => {
      void clearVaultSession()
    })
    return () => {
      unsubscribe()
      sessionEpochRef.current += 1
      setAccessToken(null)
    }
  }, [])

  useEffect(() => {
    if (!session || !masterKey) {
      setDecryptedSecrets([])
      setSkippedSecretsCount(0)
      return
    }

    let cancelled = false

    void decryptSecrets(session.secrets, masterKey).then((result) => {
      if (!cancelled) {
        setDecryptedSecrets(result.secrets)
        setSkippedSecretsCount(result.failedCount)
      }
    })

    return () => {
      cancelled = true
    }
  }, [masterKey, session])

  useEffect(() => {
    lastKnownSyncAtRef.current = session?.currentDevice.lastSyncAt ?? null
  }, [session?.currentDevice.lastSyncAt])

  useEffect(() => {
    if (!session || !lockedState) {
      return
    }

    const timeoutSeconds = session.currentDevice.vaultLockTimeoutSeconds

    if (timeoutSeconds === 0) {
      return
    }

    let timeoutId: number | undefined

    const scheduleLock = () => {
      window.clearTimeout(timeoutId)
      timeoutId = window.setTimeout(() => {
        clearUnlockedSession()
      }, timeoutSeconds * 1000)
    }

    const events: Array<keyof WindowEventMap> = [
      'mousemove',
      'keydown',
      'pointerdown',
      'touchstart'
    ]

    scheduleLock()

    const onActivity = () => scheduleLock()

    events.forEach((eventName) =>
      window.addEventListener(eventName, onActivity)
    )

    return () => {
      window.clearTimeout(timeoutId)
      events.forEach((eventName) =>
        window.removeEventListener(eventName, onActivity)
      )
    }
  }, [lockedState, session])

  const setLockedState = (nextLockedState: LockedVaultState | null) => {
    setLockedStateState(nextLockedState)

    if (nextLockedState) {
      window.localStorage.setItem(
        LOCKED_STATE_STORAGE_KEY,
        JSON.stringify(nextLockedState)
      )
      return
    }

    window.localStorage.removeItem(LOCKED_STATE_STORAGE_KEY)
  }

  const completeAuthenticatedSession = async (
    authenticatedSession: AuthenticatedSession,
    options: SessionAuthOptions,
    shouldComplete = () => true
  ) => {
    await cleanupLegacyVault()
    if (!shouldComplete()) return
    sessionEpochRef.current += 1
    syncCursorRef.current = undefined
    deletedVersionsRef.current.clear()
    setAccessToken(authenticatedSession.accessToken)
    setRefreshToken(authenticatedSession.refreshToken)
    setMasterKey(options.masterEncryptionKey)
    setSession(authenticatedSession.session)
    setLockedState({
      userId: authenticatedSession.session.user.id,
      email: options.email,
      deviceName: authenticatedSession.session.currentDevice.name,
      encryptionSalt: options.encryptionSalt,
      authSecretEncrypted: options.authSecretEncrypted,
      vaultLockTimeoutSeconds:
        authenticatedSession.session.currentDevice.vaultLockTimeoutSeconds
    })
    setPendingLogin(null)
  }

  const resolveStoredMasterKey = async () => masterKey

  const applyRefreshedTokens = (tokens: RefreshedTokens) => {
    setAccessToken(tokens.accessToken)
    setRefreshToken(tokens.refreshToken)
  }

  const refreshAuthTokens = async (nextRefreshToken = refreshToken) => {
    const epoch = sessionEpochRef.current
    const refreshedTokens = await orpcClient.auth.refreshTokens({
      refreshToken: nextRefreshToken ?? undefined
    })

    if (epoch !== sessionEpochRef.current)
      throw new Error('Vault session changed')
    applyRefreshedTokens(refreshedTokens)

    return refreshedTokens
  }

  const refreshAuthenticatedSession = async (
    options: SessionAuthOptions,
    nextRefreshToken = refreshToken
  ) => {
    const authenticatedSession = await orpcClient.auth.refresh({
      refreshToken: nextRefreshToken ?? undefined
    })

    await completeAuthenticatedSession(authenticatedSession, options)
  }

  const resumeEnrolledDevice = async ({
    email,
    encryptionSalt,
    currentAddDeviceSecret,
    authSecretEncrypted,
    masterEncryptionKey,
    shouldComplete = () => true
  }: {
    email: string
    encryptionSalt: string
    currentAddDeviceSecret: string
    authSecretEncrypted: string
    masterEncryptionKey: CryptoKey
    shouldComplete?: () => boolean
  }) => {
    const authenticatedSession = await orpcClient.auth.resumeDevice({
      email,
      deviceInput: deviceIdentity,
      currentAddDeviceSecret,
      input: {
        addDeviceSecret: currentAddDeviceSecret,
        addDeviceSecretEncrypted: authSecretEncrypted,
        encryptionSalt,
        firebaseToken: null,
        devicePlatform: deviceIdentity.platform
      }
    })

    if (!shouldComplete()) return
    await completeAuthenticatedSession(
      authenticatedSession,
      {
        email,
        encryptionSalt,
        authSecretEncrypted,
        masterEncryptionKey
      },
      shouldComplete
    )
  }

  useEffect(() => {
    let cancelled = false
    const epoch = sessionEpochRef.current
    void readRememberedVault()
      .then(async (stored) => {
        const snapshot = z
          .object({ session: sessionBootstrapSchema, masterKey: z.string() })
          .safeParse(stored)
        if (!snapshot.success || cancelled || epoch !== sessionEpochRef.current)
          return
        const restoredKey = await abToCryptoKey(
          base64ToBuffer(snapshot.data.masterKey)
        )
        if (cancelled || epoch !== sessionEpochRef.current) return
        const email = snapshot.data.session.user.email
        const storedLockedState = readStoredJson<LockedVaultState>(
          LOCKED_STATE_STORAGE_KEY
        )
        if (!email || !storedLockedState) return
        let currentAddDeviceSecret: string
        try {
          currentAddDeviceSecret = await decryptString(
            restoredKey,
            storedLockedState.authSecretEncrypted
          )
        } catch {
          clearVaultSession()
          throw new Error('Unable to verify remembered device secret')
        }
        try {
          await resumeEnrolledDevice({
            email,
            encryptionSalt: storedLockedState.encryptionSalt,
            currentAddDeviceSecret,
            authSecretEncrypted: storedLockedState.authSecretEncrypted,
            masterEncryptionKey: restoredKey,
            shouldComplete: () =>
              !cancelled && epoch === sessionEpochRef.current
          })
        } catch (error) {
          if (cancelled || epoch !== sessionEpochRef.current) return
          if (error instanceof ORPCError && error.status === 401) {
            clearVaultSession()
          }
          throw error
        }
      })
      .catch((error: unknown) =>
        console.warn('Unable to restore remembered vault session', error)
      )
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!session || !masterKey) return
    let cancelled = false
    const epoch = sessionEpochRef.current
    void cryptoKeyToString(masterKey)
      .then(async (serializedKey) => {
        if (!cancelled && epoch === sessionEpochRef.current)
          await rememberVault({ session, masterKey: serializedKey })
      })
      .catch((error: unknown) =>
        console.warn('Unable to remember vault session', error)
      )
    return () => {
      cancelled = true
    }
  }, [session, masterKey])

  useEffect(() => {
    if (status !== 'authenticated' || !refreshToken || !lockedState) {
      return
    }

    const syncStaleVault = () => {
      const syncKey = lastKnownSyncAtRef.current ?? 'never'

      if (
        document.visibilityState === 'hidden' ||
        syncVaultPromiseRef.current ||
        attemptedAutoSyncKeyRef.current === syncKey ||
        !isSyncStale(lastKnownSyncAtRef.current)
      ) {
        return
      }

      attemptedAutoSyncKeyRef.current = syncKey

      void syncVault().catch((error) => {
        if (attemptedAutoSyncKeyRef.current === syncKey) {
          attemptedAutoSyncKeyRef.current = null
        }
        console.warn('Unable to sync stale vault session.', error)
      })
    }

    window.addEventListener('focus', syncStaleVault)
    document.addEventListener('visibilitychange', syncStaleVault)

    return () => {
      window.removeEventListener('focus', syncStaleVault)
      document.removeEventListener('visibilitychange', syncStaleVault)
    }
  }, [lockedState, masterKey, refreshToken, status])

  const completeApprovedLogin = async (
    challenge: ApprovedChallenge,
    email: string,
    password: string,
    rememberedKey?: CryptoKey,
    shouldComplete = () => true
  ) => {
    const masterEncryptionKey =
      rememberedKey ??
      (await generateEncryptionKey(
        password,
        base64ToBuffer(challenge.encryptionSalt)
      ))

    let currentAddDeviceSecret: string

    try {
      currentAddDeviceSecret = await decryptString(
        masterEncryptionKey,
        challenge.addDeviceSecretEncrypted
      )
    } catch {
      throw new Error('Login failed, check your email or password')
    }

    const nextDeviceSecrets = await initLocalDeviceAuthSecret(
      masterEncryptionKey,
      base64ToBuffer(challenge.encryptionSalt)
    )

    const authenticatedSession = await orpcClient.auth.completeDeviceLogin({
      challengeId: challenge.challengeId,
      currentAddDeviceSecret,
      input: {
        ...nextDeviceSecrets,
        encryptionSalt: challenge.encryptionSalt,
        firebaseToken: null,
        devicePlatform: deviceIdentity.platform
      }
    })

    if (!shouldComplete()) return
    await completeAuthenticatedSession(
      authenticatedSession,
      {
        email,
        encryptionSalt: challenge.encryptionSalt,
        authSecretEncrypted: nextDeviceSecrets.addDeviceSecretEncrypted,
        masterEncryptionKey
      },
      shouldComplete
    )
  }

  const submitLogin = async (email: string, password: string) => {
    await cleanupLegacyVault()
    setIsBusy(true)

    try {
      const result = await orpcClient.auth.requestDeviceChallenge({
        email,
        deviceInput: deviceIdentity
      })

      if (result.status === 'approved') {
        await completeApprovedLogin(result, email, password)
        return 'authenticated' as const
      }

      setPendingLogin({
        email,
        password,
        lastResult: result
      })

      return 'pending' as const
    } finally {
      setIsBusy(false)
    }
  }

  const pollPendingLogin = async () => {
    if (!pendingLogin) {
      throw new Error('No pending login request')
    }

    const result = await orpcClient.auth.requestDeviceChallenge({
      email: pendingLogin.email,
      deviceInput: deviceIdentity
    })

    if (result.status === 'approved') {
      await completeApprovedLogin(
        result,
        pendingLogin.email,
        pendingLogin.password
      )
      return 'authenticated' as const
    }

    setPendingLogin({
      ...pendingLogin,
      lastResult: result
    })

    return 'pending' as const
  }

  const requestMasterDeviceReset = async (challengeId: number) => {
    if (!pendingLogin) {
      throw new Error('No pending login request')
    }

    await orpcClient.auth.initiateMasterDeviceReset({
      email: pendingLogin.email,
      deviceInput: deviceIdentity,
      decryptionChallengeId: challengeId
    })
  }

  const reauthenticateLockedDevice = async (
    email: string,
    password: string,
    rememberedKey?: CryptoKey
  ) => {
    const result = await orpcClient.auth.requestDeviceChallenge({
      email,
      deviceInput: deviceIdentity
    })

    if (result.status !== 'approved') {
      setPendingLogin({
        email,
        password,
        lastResult: result
      })
      throw new Error('Session expired. Log in again to approve this device')
    }

    await completeApprovedLogin(result, email, password, rememberedKey)
  }

  const register = async (
    email: string,
    password: string,
    config = defaultMasterDeviceResetConfig
  ) => {
    await cleanupLegacyVault()
    setIsBusy(true)

    try {
      const salt = crypto.getRandomValues(new Uint8Array(16))
      const encryptionSalt = bufferToBase64(salt)
      const masterEncryptionKey = await generateEncryptionKey(password, salt)
      const nextDeviceSecrets = await initLocalDeviceAuthSecret(
        masterEncryptionKey,
        salt
      )

      const authenticatedSession = await orpcClient.auth.register({
        masterDeviceResetConfig: config,
        userId: crypto.randomUUID(),
        deviceId: deviceIdentity.id,
        deviceName: deviceIdentity.name,
        email,
        input: {
          ...nextDeviceSecrets,
          encryptionSalt,
          firebaseToken: null,
          devicePlatform: deviceIdentity.platform
        }
      })

      await completeAuthenticatedSession(authenticatedSession, {
        email,
        encryptionSalt,
        authSecretEncrypted: nextDeviceSecrets.addDeviceSecretEncrypted,
        masterEncryptionKey
      })
    } finally {
      setIsBusy(false)
    }
  }

  const unlockVault = async (password: string) => {
    await cleanupLegacyVault()
    if (!lockedState) {
      throw new Error('No locked vault available')
    }

    setIsBusy(true)

    try {
      const decryptResult = await decryptDeviceSecretWithPassword(password, {
        encryptionSalt: lockedState.encryptionSalt,
        authSecretEncrypted: lockedState.authSecretEncrypted
      })

      if ('error' in decryptResult) {
        throw new Error('Wrong master password')
      }

      if (!refreshToken) {
        try {
          await resumeEnrolledDevice({
            email: lockedState.email,
            encryptionSalt: lockedState.encryptionSalt,
            currentAddDeviceSecret: decryptResult.addDeviceSecret,
            authSecretEncrypted: lockedState.authSecretEncrypted,
            masterEncryptionKey: decryptResult.masterEncryptionKey
          })
        } catch {
          try {
            await refreshAuthenticatedSession({
              email: lockedState.email,
              encryptionSalt: lockedState.encryptionSalt,
              authSecretEncrypted: lockedState.authSecretEncrypted,
              masterEncryptionKey: decryptResult.masterEncryptionKey
            })
          } catch {
            await reauthenticateLockedDevice(
              lockedState.email,
              password,
              decryptResult.masterEncryptionKey
            )
          }
        }
        return
      }

      try {
        await refreshAuthenticatedSession({
          email: lockedState.email,
          encryptionSalt: lockedState.encryptionSalt,
          authSecretEncrypted: lockedState.authSecretEncrypted,
          masterEncryptionKey: decryptResult.masterEncryptionKey
        })
      } catch {
        try {
          await resumeEnrolledDevice({
            email: lockedState.email,
            encryptionSalt: lockedState.encryptionSalt,
            currentAddDeviceSecret: decryptResult.addDeviceSecret,
            authSecretEncrypted: lockedState.authSecretEncrypted,
            masterEncryptionKey: decryptResult.masterEncryptionKey
          })
        } catch {
          await reauthenticateLockedDevice(
            lockedState.email,
            password,
            decryptResult.masterEncryptionKey
          )
        }
      }
    } finally {
      setIsBusy(false)
    }
  }

  const syncVault = async () => {
    if (syncVaultPromiseRef.current) {
      return syncVaultPromiseRef.current
    }

    setIsSyncingVault(true)

    const epoch = sessionEpochRef.current
    const syncPromise = (async () => {
      if (!lockedState) {
        throw new Error('Vault is locked')
      }

      const currentMasterKey = await resolveStoredMasterKey()

      if (!currentMasterKey) {
        throw new Error('Vault is locked')
      }

      await refreshAuthTokens()

      const synced = await collectVaultChanges(
        orpcClient.mobile.sync,
        syncCursorRef.current
      ).catch((error: unknown) => {
        if (
          error instanceof ORPCError &&
          error.code === 'CURSOR_INVALID' &&
          syncCursorRef.current
        ) {
          return collectVaultChanges(orpcClient.mobile.sync)
        }
        throw error
      })
      if (epoch !== sessionEpochRef.current) return
      const syncedAt = new Date().toISOString()

      setSession((currentSession) => {
        if (!currentSession || epoch !== sessionEpochRef.current) {
          return currentSession
        }

        return {
          ...currentSession,
          secrets: mergeVaultChanges(
            currentSession.secrets,
            synced.secrets,
            deletedVersionsRef.current
          ),
          currentDevice: {
            ...currentSession.currentDevice,
            lastSyncAt: syncedAt
          }
        }
      })
      syncCursorRef.current = synced.cursor
      lastKnownSyncAtRef.current = syncedAt
    })().finally(() => {
      syncVaultPromiseRef.current = null
      setIsSyncingVault(false)
    })

    syncVaultPromiseRef.current = syncPromise

    return syncPromise
  }

  const lockVault = () => {
    void clearUnlockedSession()
  }

  const logout = async () => {
    try {
      if (session) {
        await orpcClient.auth.logout({})
      }
    } finally {
      await clearVaultSession()
    }
  }

  const updateSecretsState = (
    updater: (
      current: SessionBootstrap['secrets']
    ) => SessionBootstrap['secrets']
  ) => {
    setSession((currentSession) => {
      if (!currentSession) {
        return currentSession
      }

      return {
        ...currentSession,
        secrets: updater(currentSession.secrets)
      }
    })
  }

  const ensureVaultCanWrite = () => {
    if (!masterKey || !lockedState) {
      throw new Error('Vault is locked')
    }

    return {
      masterKey,
      salt: base64ToBuffer(lockedState.encryptionSalt)
    }
  }

  const getSecretVersion = (id: string) => {
    const secret = session?.secrets.find((item) => item.id === id)
    if (!secret)
      throw new Error(
        'Vault item no longer exists. Sync the vault and try again.'
      )
    return secret.version
  }

  const createLoginSecret = async (values: LoginSecretValues) => {
    const cryptoContext = ensureVaultCanWrite()
    const encrypted = await encryptLoginSecret(
      values,
      cryptoContext.masterKey,
      cryptoContext.salt
    )
    const created = await orpcClient.mobile.create({
      id: crypto.randomUUID(),
      operationId: crypto.randomUUID(),
      kind: 'LOGIN_CREDENTIALS',
      encrypted
    })

    updateSecretsState((currentSecrets) => [created, ...currentSecrets])
  }

  const createTotpSecret = async (values: TotpSecretValues) => {
    const cryptoContext = ensureVaultCanWrite()
    const encrypted = await encryptTotpSecret(
      values,
      cryptoContext.masterKey,
      cryptoContext.salt
    )
    const created = await orpcClient.mobile.create({
      id: crypto.randomUUID(),
      operationId: crypto.randomUUID(),
      kind: 'TOTP',
      encrypted
    })

    updateSecretsState((currentSecrets) => [created, ...currentSecrets])
  }

  const updateLoginSecret = async (id: string, values: LoginSecretValues) => {
    const cryptoContext = ensureVaultCanWrite()
    const encrypted = await encryptLoginSecret(
      values,
      cryptoContext.masterKey,
      cryptoContext.salt
    )
    const updated = await orpcClient.mobile.update({
      id,
      operationId: crypto.randomUUID(),
      expectedVersion: getSecretVersion(id),
      kind: 'LOGIN_CREDENTIALS',
      encrypted
    })

    updateSecretsState((currentSecrets) =>
      currentSecrets.map((secret) => (secret.id === id ? updated : secret))
    )
  }

  const updateTotpSecret = async (id: string, values: TotpSecretValues) => {
    const cryptoContext = ensureVaultCanWrite()
    const encrypted = await encryptTotpSecret(
      values,
      cryptoContext.masterKey,
      cryptoContext.salt
    )
    const updated = await orpcClient.mobile.update({
      id,
      operationId: crypto.randomUUID(),
      expectedVersion: getSecretVersion(id),
      kind: 'TOTP',
      encrypted
    })

    updateSecretsState((currentSecrets) =>
      currentSecrets.map((secret) => (secret.id === id ? updated : secret))
    )
  }

  const deleteSecret = async (id: string) => {
    const deleted = await orpcClient.mobile.delete({
      id,
      operationId: crypto.randomUUID(),
      expectedVersion: getSecretVersion(id)
    })
    deletedVersionsRef.current.set(id, deleted.version)

    updateSecretsState((currentSecrets) =>
      currentSecrets.filter((secret) => secret.id !== id)
    )
  }

  return (
    <VaultSessionContext.Provider
      value={{
        status,
        deviceIdentity,
        session,
        lockedState,
        decryptedSecrets,
        skippedSecretsCount,
        pendingLogin,
        isBusy,
        isSyncingVault,
        submitLogin,
        pollPendingLogin,
        requestMasterDeviceReset,
        register,
        unlockVault,
        syncVault,
        lockVault,
        logout,
        createLoginSecret,
        createTotpSecret,
        updateLoginSecret,
        updateTotpSecret,
        deleteSecret
      }}
    >
      {children}
    </VaultSessionContext.Provider>
  )
}

export const useVaultSession = () => {
  const context = useContext(VaultSessionContext)

  if (!context) {
    throw new Error('useVaultSession must be used inside VaultSessionProvider')
  }

  return context
}
