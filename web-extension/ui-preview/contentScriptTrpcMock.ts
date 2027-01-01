import {
  fingerprintPasswordForm,
  type PasswordFormSnapshot
} from '@shared/passwordFormClassification'
import type {
  ICapturedInput,
  ISaveLoginModalState
} from '@src/background/chromeRuntimeListener'
import type { IInitStateRes } from '@src/content-script/contentScript'
import {
  WebInputType,
  type WebInputElement
} from '@shared/generated/graphqlBaseTypes'

const PENDING_MODAL_STORAGE_KEY = 'preview-pending-save-login-modal'
const CAPTURED_INPUTS_STORAGE_KEY = 'preview-captured-inputs'
const SAVED_CREDENTIALS_STORAGE_KEY = 'preview-saved-login-credentials'
const UPDATED_CREDENTIALS_STORAGE_KEY = 'preview-updated-login-credentials'

let capturedInputEvents: ICapturedInput[] = []
let initialState: IInitStateRes | null = null

const readSessionJson = <T>(key: string): T | null => {
  const raw = sessionStorage.getItem(key)
  if (!raw) return null
  return JSON.parse(raw) as T
}

const writeSessionJson = (key: string, value: unknown) => {
  sessionStorage.setItem(key, JSON.stringify(value))
}

export const resetPreviewSaveModalState = () => {
  capturedInputEvents = []
  sessionStorage.removeItem(PENDING_MODAL_STORAGE_KEY)
  sessionStorage.removeItem(CAPTURED_INPUTS_STORAGE_KEY)
  sessionStorage.removeItem(SAVED_CREDENTIALS_STORAGE_KEY)
  sessionStorage.removeItem(UPDATED_CREDENTIALS_STORAGE_KEY)
}

export const setPreviewContentScriptState = (state: IInitStateRes | null) => {
  initialState = state
}

export const trpc = {
  getContentScriptInitialState: {
    query: async () => {
      if (!initialState) return null
      const pendingModal = readSessionJson<ISaveLoginModalState>(
        PENDING_MODAL_STORAGE_KEY
      )
      const previousInputs =
        readSessionJson<ICapturedInput[]>(CAPTURED_INPUTS_STORAGE_KEY) ??
        undefined
      return {
        ...initialState,
        saveLoginModalsState:
          initialState.saveLoginModalsState ?? pendingModal ?? undefined,
        previousCapturedInputEvents:
          initialState.previousCapturedInputEvents ?? previousInputs
      }
    }
  },
  addTOTPInput: {
    mutate: async (input: WebInputElement) => {
      if (new URLSearchParams(location.search).has('save-error')) {
        throw new Error('Preview selector sync is unavailable')
      }
      localStorage.setItem('preview-totp-input', JSON.stringify(input))
    }
  },
  executeMainWorldAutofillFunction: { mutate: async () => [] },
  classifyPasswordForm: {
    mutate: async (snapshot: PasswordFormSnapshot) => {
      const fingerprint = await fingerprintPasswordForm(snapshot)
      const key = `preview-web-inputs:${fingerprint}`
      const cached: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
      if (cached) return cached
      const result = {
        version: 1,
        fingerprint,
        result: {
          kind: 'SIGNUP',
          currentPasswordIndex: null,
          newPasswordIndexes: [0, 1],
          usernameIndex: null
        }
      }
      localStorage.setItem(key, JSON.stringify(result))
      localStorage.setItem(
        'preview-classification-requests',
        String(
          Number(localStorage.getItem('preview-classification-requests') ?? 0) +
            1
        )
      )
      localStorage.setItem(
        'preview-classification-snapshot',
        JSON.stringify(snapshot)
      )
      return result
    }
  },
  saveCapturedInputEvents: {
    mutate: async (input: { inputEvents: ICapturedInput[] }) => {
      capturedInputEvents = input.inputEvents
      const carryable = input.inputEvents.filter(
        (event) =>
          event.kind !== WebInputType.NEW_PASSWORD &&
          event.kind !== WebInputType.NEW_PASSWORD_CONFIRMATION
      )
      if (carryable.length > 0) {
        writeSessionJson(CAPTURED_INPUTS_STORAGE_KEY, carryable)
      } else {
        sessionStorage.removeItem(CAPTURED_INPUTS_STORAGE_KEY)
      }
    }
  },
  getCapturedInputEvents: {
    query: async () => ({
      capturedInputEvents:
        capturedInputEvents.length > 0
          ? capturedInputEvents
          : (readSessionJson<ICapturedInput[]>(CAPTURED_INPUTS_STORAGE_KEY) ??
            []),
      inputsUrl: location.href
    })
  },
  saveLoginCredentialsModalShown: {
    mutate: async (state: ISaveLoginModalState) => {
      writeSessionJson(PENDING_MODAL_STORAGE_KEY, state)
      if (state.capturedInputEvents) {
        capturedInputEvents = state.capturedInputEvents
      }
    }
  },
  hideLoginCredentialsModal: {
    mutate: async () => {
      capturedInputEvents = []
      sessionStorage.removeItem(PENDING_MODAL_STORAGE_KEY)
      sessionStorage.removeItem(CAPTURED_INPUTS_STORAGE_KEY)
    }
  },
  addLoginCredentials: {
    mutate: async (payload: {
      username: string | null
      password: string
      capturedInputEvents: ICapturedInput[]
      openInVault: boolean
      sourceUrl?: string
    }) => {
      const saved =
        readSessionJson<unknown[]>(SAVED_CREDENTIALS_STORAGE_KEY) ?? []
      saved.push(payload)
      writeSessionJson(SAVED_CREDENTIALS_STORAGE_KEY, saved)
      capturedInputEvents = []
      sessionStorage.removeItem(PENDING_MODAL_STORAGE_KEY)
      sessionStorage.removeItem(CAPTURED_INPUTS_STORAGE_KEY)
      return true
    }
  },
  updateLoginCredentials: {
    mutate: async (payload: {
      secretId: string
      username?: string | null
      password: string
      capturedInputEvents: ICapturedInput[]
      openInVault: boolean
      sourceUrl?: string
    }) => {
      if (new URLSearchParams(location.search).has('update-error')) {
        throw new Error(
          'Vault sync is offline. Retry once connected or save as new.'
        )
      }
      const updated =
        readSessionJson<unknown[]>(UPDATED_CREDENTIALS_STORAGE_KEY) ?? []
      updated.push(payload)
      writeSessionJson(UPDATED_CREDENTIALS_STORAGE_KEY, updated)
      capturedInputEvents = []
      sessionStorage.removeItem(PENDING_MODAL_STORAGE_KEY)
      sessionStorage.removeItem(CAPTURED_INPUTS_STORAGE_KEY)
      return { id: payload.secretId, version: 2 }
    }
  },
  getFallbackUsernames: { query: async () => [] }
}
