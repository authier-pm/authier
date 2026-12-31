import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EncryptedSecretType } from '@shared/generated/graphqlBaseTypes'
import { UpdateEncryptedSecretDocument } from '@shared/graphql/EncryptedSecrets.codegen'
import { updateLoginSecret } from './updateLoginSecret'
import type { DeviceState } from './ExtensionDevice'

const mocks = vi.hoisted(() => ({
  mutate: vi.fn(),
  device: { state: null as unknown }
}))

vi.mock('@src/apollo/apolloClient', () => ({
  apolloClient: { mutate: mocks.mutate }
}))
vi.mock('./ExtensionDevice', () => ({
  device: mocks.device
}))
vi.mock('./pendingSecrets', () => ({
  withVaultWriteLock: (_userId: string, work: () => Promise<unknown>) => work()
}))

const createMockDeviceState = (overrides: Record<string, unknown> = {}) => {
  const secretPayload = {
    username: 'work@example.com',
    password: 'old-password',
    url: 'https://accounts.example.com',
    label: 'Work Account',
    iconUrl: 'https://example.com/favicon.ico',
    androidUri: 'android://hash@com.example.work',
    iosUri: 'https://accounts.example.com/ios'
  }
  const stored = {
    id: 'secret-1',
    kind: EncryptedSecretType.LOGIN_CREDENTIALS,
    encrypted: JSON.stringify(secretPayload),
    version: 3,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: null as string | null,
    deletedAt: null as string | null
  }
  const state = {
    userId: 'user-1',
    email: 'owner@authier.test',
    secrets: [stored],
    requireSyncedSecrets: vi.fn().mockResolvedValue(undefined),
    decrypt: vi.fn(async (cipher: string) => cipher),
    encrypt: vi.fn(async (plain: string) => `enc:${plain}`),
    save: vi.fn().mockResolvedValue(undefined),
    ...overrides
  }
  return { state: state as unknown as DeviceState, stored, secretPayload }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('updateLoginSecret', () => {
  it('re-encrypts and updates the secret in place while preserving existing metadata', async () => {
    const { state, stored } = createMockDeviceState()
    mocks.device.state = state
    mocks.mutate.mockResolvedValueOnce({
      data: {
        me: {
          encryptedSecret: {
            id: 'secret-1',
            update: { id: 'secret-1', version: 4 }
          }
        }
      }
    })

    const result = await updateLoginSecret({
      deviceState: state,
      secretId: 'secret-1',
      password: 'new-strong-password',
      url: 'https://app.example.com/settings/security'
    })

    expect(result).toEqual({
      id: 'secret-1',
      version: 4,
      username: 'work@example.com'
    })
    const expectedPlain = JSON.stringify({
      username: 'work@example.com',
      password: 'new-strong-password',
      url: 'https://accounts.example.com',
      label: 'Work Account',
      iconUrl: 'https://example.com/favicon.ico',
      androidUri: 'android://hash@com.example.work',
      iosUri: 'https://accounts.example.com/ios'
    })
    expect(mocks.mutate).toHaveBeenCalledWith({
      mutation: UpdateEncryptedSecretDocument,
      variables: {
        id: 'secret-1',
        patch: {
          encrypted: `enc:${expectedPlain}`,
          kind: EncryptedSecretType.LOGIN_CREDENTIALS
        }
      }
    })
    const persisted = JSON.parse(stored.encrypted.replace(/^enc:/, ''))
    expect(persisted).toEqual({
      username: 'work@example.com',
      password: 'new-strong-password',
      url: 'https://accounts.example.com',
      label: 'Work Account',
      iconUrl: 'https://example.com/favicon.ico',
      androidUri: 'android://hash@com.example.work',
      iosUri: 'https://accounts.example.com/ios'
    })
    expect(stored.encrypted).toBe(`enc:${expectedPlain}`)
    expect(stored.version).toBe(4)
    expect(stored.updatedAt).not.toBeNull()
    expect(state.save).toHaveBeenCalledOnce()
  })

  it('rejects updating a login belonging to another website', async () => {
    const { state } = createMockDeviceState()
    mocks.device.state = state

    await expect(
      updateLoginSecret({
        deviceState: state,
        secretId: 'secret-1',
        password: 'attacker-password',
        url: 'https://evil.example.net/change-password'
      })
    ).rejects.toThrow('does not belong to the current website')

    expect(mocks.mutate).not.toHaveBeenCalled()
    expect(state.save).not.toHaveBeenCalled()
  })

  it('rejects updating a saved login from an insecure plain-http page', async () => {
    const { state } = createMockDeviceState()
    mocks.device.state = state

    await expect(
      updateLoginSecret({
        deviceState: state,
        secretId: 'secret-1',
        password: 'new-password',
        url: 'http://example.com/settings'
      })
    ).rejects.toThrow('insecure page')

    expect(mocks.mutate).not.toHaveBeenCalled()
  })

  it('propagates pending-sync errors without mutating local state', async () => {
    const { state, stored } = createMockDeviceState({
      requireSyncedSecrets: vi
        .fn()
        .mockRejectedValue(
          new Error('Synchronize the vault before editing this item.')
        )
    })
    mocks.device.state = state

    await expect(
      updateLoginSecret({
        deviceState: state,
        secretId: 'secret-1',
        password: 'new-password',
        url: 'https://example.com/settings'
      })
    ).rejects.toThrow('Synchronize the vault')

    expect(stored.version).toBe(3)
    expect(mocks.mutate).not.toHaveBeenCalled()
  })

  it('aborts if the vault locks while waiting for the update response', async () => {
    const { state, stored } = createMockDeviceState()
    mocks.device.state = state
    mocks.mutate.mockImplementationOnce(async () => {
      mocks.device.state = null
      return {
        data: {
          me: {
            encryptedSecret: {
              id: 'secret-1',
              update: { id: 'secret-1', version: 4 }
            }
          }
        }
      }
    })

    await expect(
      updateLoginSecret({
        deviceState: state,
        secretId: 'secret-1',
        password: 'new-password',
        url: 'https://example.com/settings'
      })
    ).rejects.toThrow('vault session changed')

    expect(stored.version).toBe(3)
    expect(state.save).not.toHaveBeenCalled()
  })
})
