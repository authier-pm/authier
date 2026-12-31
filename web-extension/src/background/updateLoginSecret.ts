import { EncryptedSecretType } from '@shared/generated/graphqlBaseTypes'
import {
  UpdateEncryptedSecretDocument,
  type UpdateEncryptedSecretMutation,
  type UpdateEncryptedSecretMutationVariables
} from '@shared/graphql/EncryptedSecrets.codegen'
import { loginCredentialsSchema } from '@shared/loginCredentialsSchema'
import { matchesCredentialHost } from '@shared/urlUtils'
import { apolloClient } from '@src/apollo/apolloClient'
import { isSecureContextUrl } from './autofillSender'
import { device, type DeviceState } from './ExtensionDevice'
import { withVaultWriteLock } from './pendingSecrets'

export interface UpdateLoginSecretInput {
  deviceState: DeviceState
  secretId: string
  password: string
  username?: string | null
  url: string
}

/**
 * Updates an existing login credential's password in-place after verifying the
 * vault session, secure context, and registrable-domain ownership.
 */
export async function updateLoginSecret({
  deviceState,
  secretId,
  password,
  username,
  url
}: UpdateLoginSecretInput) {
  if (!isSecureContextUrl(url)) {
    throw new Error('Cannot update a saved login on an insecure page.')
  }

  const hostname = new URL(url).hostname

  return withVaultWriteLock(deviceState.userId, async () => {
    if (device.state !== deviceState) {
      throw new Error('Unlock your vault to update this login.')
    }

    await deviceState.requireSyncedSecrets([secretId])
    if (device.state !== deviceState) {
      throw new Error('Unlock your vault to update this login.')
    }

    const stored = deviceState.secrets.find(
      (secret) => secret.id === secretId && !secret.deletedAt
    )
    if (!stored) {
      throw new Error('This login is no longer in your vault.')
    }
    if (stored.kind !== EncryptedSecretType.LOGIN_CREDENTIALS) {
      throw new Error('This item is not a login credential.')
    }

    const parsedJson: unknown = JSON.parse(
      await deviceState.decrypt(stored.encrypted)
    )
    const existing = loginCredentialsSchema.parse(parsedJson)
    if (!matchesCredentialHost(hostname, existing.url)) {
      throw new Error('This login does not belong to the current website.')
    }

    const preservedFields =
      typeof parsedJson === 'object' && parsedJson !== null ? parsedJson : {}
    const resolvedUsername =
      existing.username || username?.trim() || deviceState.email
    const updatedPayload = {
      ...preservedFields,
      ...existing,
      iconUrl: existing.iconUrl ?? null,
      password,
      username: resolvedUsername
    }
    const encrypted = await deviceState.encrypt(JSON.stringify(updatedPayload))
    if (device.state !== deviceState) {
      throw new Error('Your vault session changed. Unlock and try again.')
    }

    const result = await apolloClient.mutate<
      UpdateEncryptedSecretMutation,
      UpdateEncryptedSecretMutationVariables
    >({
      mutation: UpdateEncryptedSecretDocument,
      variables: {
        id: secretId,
        patch: {
          encrypted,
          kind: EncryptedSecretType.LOGIN_CREDENTIALS
        }
      }
    })
    const updated = result.data?.me?.encryptedSecret?.update
    if (updated?.id !== secretId) {
      throw new Error('Could not update this login. Please try again.')
    }
    if (device.state !== deviceState) {
      throw new Error('Your vault session changed. Unlock and try again.')
    }

    stored.encrypted = encrypted
    stored.version = updated.version
    stored.updatedAt = new Date().toJSON()
    await deviceState.save()

    return {
      id: secretId,
      version: updated.version,
      username: resolvedUsername
    }
  })
}
