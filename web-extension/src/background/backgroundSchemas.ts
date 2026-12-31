import { WebInputType } from '@shared/generated/graphqlBaseTypes'
import { z } from 'zod'

export const capturedInputSchema = z.object({
  cssSelector: z.string().min(1),
  domOrdinal: z.number(),
  type: z.union([
    z.literal('input'),
    z.literal('submit'),
    z.literal('keydown')
  ]),
  kind: z.nativeEnum(WebInputType),
  inputted: z.string().optional()
})

export const contentScriptContextSchema = z.object({
  capturedInputEvents: z.array(capturedInputSchema),
  openInVault: z.boolean()
})

export const saveLoginModalModeSchema = z.enum(['create', 'update'])

export const saveLoginModalMatchReasonSchema = z.enum([
  'autofilled',
  'username',
  'current-password',
  'single-host-login',
  'host-candidates'
])

export const loginCredentialSchema = z.object({
  username: z.string().nullable(),
  password: z.string()
})

export const saveLoginModalStateSchema = loginCredentialSchema.extend({
  currentPassword: z.string().optional(),
  mode: saveLoginModalModeSchema.optional(),
  matchedSecretId: z.string().nullable().optional(),
  matchReason: saveLoginModalMatchReasonSchema.optional(),
  sourceUrl: z.string().url().optional(),
  capturedInputEvents: z.array(capturedInputSchema).optional(),
  createdAt: z.number().optional()
})

export const loginDraftSchema = z.object({
  email: z.string(),
  password: z.string()
})

export const loginCredentialsFromContentScriptSchema =
  contentScriptContextSchema.extend({
    username: z.string().nullable(),
    password: z.string(),
    sourceUrl: z.string().url().optional()
  })

export const updateLoginCredentialsFromContentScriptSchema =
  contentScriptContextSchema.extend({
    secretId: z.string().min(1),
    username: z.string().nullable().optional(),
    password: z.string().min(1),
    sourceUrl: z.string().url().optional()
  })

export const encryptedDataSchema = loginCredentialSchema.extend({
  iconUrl: z.string().nullable(),
  url: z.string(),
  label: z.string()
})

export const capturedEventsPayloadSchema = z.object({
  url: z.string(),
  inputEvents: z.array(capturedInputSchema)
})

export const webInputElementSchema = z.object({
  domOrdinal: z.number(),
  domPath: z.string(),
  kind: z.nativeEnum(WebInputType),
  url: z.string()
})

export const settingsSchema = z.object({
  autofillCredentialsEnabled: z.boolean(),
  autofillTOTPEnabled: z.boolean(),
  autofillForbiddenUrlPatterns: z.string().optional(),
  uiLanguage: z.string(),
  syncTOTP: z.boolean(),
  vaultLockTimeoutSeconds: z.number(),
  notificationOnVaultUnlock: z.boolean(),
  notificationOnWrongPasswordAttempts: z.number()
})

export type SecuritySettings = z.infer<typeof settingsSchema>

export const backgroundStateSerializableLockedSchema = z.object({
  email: z.string(),
  userId: z.string(),
  secrets: z.array(
    z.object({
      id: z.string(),
      encrypted: z.string(),
      kind: z.string().min(1),
      version: z.number().int().positive().optional(),
      createdAt: z.string(),
      deletedAt: z.string().nullable().optional(),
      updatedAt: z.string().nullable().optional()
    })
  ),
  encryptionSalt: z.string(),
  deviceName: z.string(),
  authSecretEncrypted: z.string(),
  authSecret: z.string(),
  vaultLockTimeoutSeconds: z.number().nullable(),
  lockTimeEnd: z.number().nullable().optional(),
  autofillCredentialsEnabled: z.boolean().nullable(),
  autofillTOTPEnabled: z.boolean().nullable(),
  autofillForbiddenUrlPatterns: z.string().default(''),
  uiLanguage: z.string().nullable(),
  syncTOTP: z.boolean().nullable(),
  theme: z.string(),
  masterEncryptionKey: z.string(),
  notificationOnVaultUnlock: z.boolean(),
  notificationOnWrongPasswordAttempts: z.number()
})

export const payloadSchema = z.union([
  capturedEventsPayloadSchema,
  webInputElementSchema,
  settingsSchema,
  backgroundStateSerializableLockedSchema,
  loginCredentialsFromContentScriptSchema,
  updateLoginCredentialsFromContentScriptSchema,
  saveLoginModalStateSchema,
  encryptedDataSchema,
  loginCredentialSchema,
  contentScriptContextSchema
])
