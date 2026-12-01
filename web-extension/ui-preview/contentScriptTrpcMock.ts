import {
  fingerprintPasswordForm,
  type PasswordFormSnapshot
} from '@shared/passwordFormClassification'
import type { ICapturedInput } from '@src/background/chromeRuntimeListener'
import type { IInitStateRes } from '@src/content-script/contentScript'
import type { WebInputElement } from '@shared/generated/graphqlBaseTypes'

let capturedInputEvents: ICapturedInput[] = []
let initialState: IInitStateRes | null = null

export const setPreviewContentScriptState = (state: IInitStateRes | null) => {
  initialState = state
}

export const trpc = {
  getContentScriptInitialState: { query: async () => initialState },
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
    }
  },
  getCapturedInputEvents: {
    query: async () => ({ capturedInputEvents, inputsUrl: location.href })
  },
  saveLoginCredentialsModalShown: { mutate: async () => undefined },
  hideLoginCredentialsModal: { mutate: async () => undefined },
  getFallbackUsernames: { query: async () => [] }
}
