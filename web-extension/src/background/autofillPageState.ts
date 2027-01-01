import { WebInputType } from '@shared/generated/graphqlBaseTypes'
import type {
  ICapturedInput,
  ISaveLoginModalState
} from './chromeRuntimeListener'

export const PENDING_SAVE_MODAL_TTL_MS = 5 * 60 * 1000

export const saveLoginModalsStates = new Map<string, ISaveLoginModalState>()
export const capturedInputsByDocument = new Map<string, ICapturedInput[]>()
export const capturedInputsByNavigation = new Map<string, ICapturedInput[]>()

const isExpired = (state: ISaveLoginModalState, now: number) =>
  typeof state.createdAt === 'number' &&
  now - state.createdAt > PENDING_SAVE_MODAL_TTL_MS

const deleteKeysForTab = <T>(
  map: Map<string, T>,
  tabId: number,
  keepKeys: readonly (string | null | undefined)[] = []
) => {
  const prefix = `${tabId}:`
  const retained = new Set(
    keepKeys.filter((key): key is string => Boolean(key))
  )
  for (const key of map.keys()) {
    if (key.startsWith(prefix) && !retained.has(key)) {
      map.delete(key)
    }
  }
}

export const setPendingSaveLoginModal = (
  tabId: number,
  navigationKey: string,
  state: ISaveLoginModalState,
  now = Date.now()
) => {
  deleteKeysForTab(saveLoginModalsStates, tabId, [navigationKey])
  saveLoginModalsStates.set(navigationKey, {
    ...state,
    createdAt: state.createdAt ?? now
  })
}

export const getPendingSaveLoginModal = (
  navigationKey: string | null,
  documentKey?: string,
  now = Date.now()
): ISaveLoginModalState | undefined => {
  for (const key of [navigationKey, documentKey]) {
    if (!key) continue
    const state = saveLoginModalsStates.get(key)
    if (!state) continue
    if (isExpired(state, now)) {
      saveLoginModalsStates.delete(key)
      continue
    }
    return state
  }
  return undefined
}

export const deletePendingSaveLoginModal = (
  navigationKey: string | null,
  documentKey?: string
) => {
  if (navigationKey) saveLoginModalsStates.delete(navigationKey)
  if (documentKey) saveLoginModalsStates.delete(documentKey)
}

/**
 * Clears both the pending save/update prompt and carried-over captured inputs
 * once a credential flow is saved, updated, or dismissed so completed captures
 * cannot bleed into later logins on the same site.
 */
export const clearCompletedCaptureState = (
  navigationKey: string | null,
  documentKey?: string
) => {
  deletePendingSaveLoginModal(navigationKey, documentKey)
  if (navigationKey) capturedInputsByNavigation.delete(navigationKey)
  if (documentKey) capturedInputsByDocument.delete(documentKey)
}

const isCarryableStepInput = (input: ICapturedInput) =>
  input.kind !== WebInputType.NEW_PASSWORD &&
  input.kind !== WebInputType.NEW_PASSWORD_CONFIRMATION

export const setNavigationCapturedInputs = (
  tabId: number,
  navigationKey: string,
  inputs: ICapturedInput[]
) => {
  deleteKeysForTab(capturedInputsByNavigation, tabId, [navigationKey])
  const carryable = inputs.filter(isCarryableStepInput)
  if (carryable.length === 0) {
    capturedInputsByNavigation.delete(navigationKey)
    return
  }
  capturedInputsByNavigation.set(navigationKey, carryable)
}

export const clearNavigationStateForOtherSites = (
  tabId: number,
  keepNavigationKey: string | null,
  keepDocumentKey?: string
) => {
  deleteKeysForTab(saveLoginModalsStates, tabId, [
    keepNavigationKey,
    keepDocumentKey
  ])
  deleteKeysForTab(capturedInputsByNavigation, tabId, [
    keepNavigationKey,
    keepDocumentKey
  ])
}

export const clearAutofillStateForTab = (tabId: number) => {
  deleteKeysForTab(saveLoginModalsStates, tabId)
  deleteKeysForTab(capturedInputsByNavigation, tabId)
  deleteKeysForTab(capturedInputsByDocument, tabId)
}

export const clearAutofillPageState = () => {
  saveLoginModalsStates.clear()
  capturedInputsByDocument.clear()
  capturedInputsByNavigation.clear()
}
