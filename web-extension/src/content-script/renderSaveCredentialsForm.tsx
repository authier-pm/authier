/** @jsxImportSource preact */
import { render } from 'preact'
import { PromptPassword } from './components/PromptPassword'
import { trpc } from './connectTRPC'
import { contentVaultSignal } from './contentVaultSession'
import type { ICapturedInput } from '../background/chromeRuntimeListener'
import {
  getSingleVisibleEmailFromPage,
  getUsernameFromCapturedInputs
} from './DOMEventsRecorder'
import type {
  CredentialMatchReason,
  CredentialPromptMode
} from './matchExistingCredential'

export interface SaveCredentialsPromptCandidate {
  id: string
  username: string
  label: string
}

export interface RenderSaveCredentialsFormOptions {
  mode?: CredentialPromptMode
  matchedSecretId?: string | null
  candidateSecrets?: SaveCredentialsPromptCandidate[]
  matchReason?: CredentialMatchReason
  currentPassword?: string
  sourceUrl?: string
  persist?: boolean
}

export let loginPrompt: HTMLDivElement | null = null
let promptContainer: HTMLDivElement | null = null
let activePromptSignature: string | null = null

const buildPromptSignature = ({
  mode,
  matchedSecretId,
  username,
  password
}: {
  mode: CredentialPromptMode
  matchedSecretId: string | null
  username: string | null
  password: string
}) => JSON.stringify([mode, matchedSecretId, username, password])

export const removeSaveCredentialsForm = () => {
  if (promptContainer) render(null, promptContainer)
  loginPrompt?.remove()
  loginPrompt = null
  promptContainer = null
  activePromptSignature = null
}

export async function renderSaveCredentialsForm(
  username: string | null,
  password: string,
  capturedInputEvents?: ICapturedInput[],
  options: RenderSaveCredentialsFormOptions = {}
) {
  const signal = contentVaultSignal()
  const sourceUrl = options.sourceUrl ?? document.documentURI
  const inputEvents = capturedInputEvents
    ? { capturedInputEvents, inputsUrl: sourceUrl }
    : await trpc.getCapturedInputEvents.query()
  if (signal.aborted) return

  const mode: CredentialPromptMode = options.mode ?? 'create'
  const candidateSecrets = options.candidateSecrets ?? []
  const matchedSecretId =
    mode === 'update'
      ? (options.matchedSecretId ?? candidateSecrets[0]?.id ?? null)
      : null

  const resolvedUsername =
    username ??
    getUsernameFromCapturedInputs(inputEvents.capturedInputEvents) ??
    getSingleVisibleEmailFromPage(document.body.innerText, location.hostname) ??
    null

  const signature = buildPromptSignature({
    mode,
    matchedSecretId,
    username: resolvedUsername,
    password
  })
  if (loginPrompt && activePromptSignature === signature) {
    return
  }

  const persistPromise =
    options.persist === false
      ? null
      : trpc.saveLoginCredentialsModalShown.mutate({
          username: resolvedUsername,
          password,
          currentPassword: options.currentPassword,
          mode,
          matchedSecretId,
          ...(options.matchReason ? { matchReason: options.matchReason } : {}),
          sourceUrl,
          capturedInputEvents: inputEvents.capturedInputEvents
        })

  removeSaveCredentialsForm()

  const newDiv = document.createElement('div')
  newDiv.id = 'authier-save-prompt'
  loginPrompt = newDiv
  activePromptSignature = signature

  const shadow = newDiv.attachShadow({ mode: 'closed' })

  const style = document.createElement('style')
  style.textContent = `
    :host {
      all: initial;
      position: fixed !important;
      z-index: 2147483647 !important;
      font-family: system-ui, -apple-system, sans-serif;
    }
  `
  shadow.appendChild(style)

  const container = document.createElement('div')
  promptContainer = container
  shadow.appendChild(container)

  const resolvedInputsUrl =
    'inputsUrl' in inputEvents && inputEvents.inputsUrl
      ? inputEvents.inputsUrl
      : sourceUrl

  render(
    <PromptPassword
      candidateSecrets={candidateSecrets}
      inputEvents={{
        capturedInputEvents: inputEvents.capturedInputEvents,
        inputsUrl: resolvedInputsUrl
      }}
      matchedSecretId={matchedSecretId}
      matchReason={options.matchReason}
      mode={mode}
      password={password}
      sourceUrl={sourceUrl}
      username={resolvedUsername}
    />,
    container
  )

  document.body.appendChild(loginPrompt)

  if (persistPromise) {
    await persistPromise
  }
}
