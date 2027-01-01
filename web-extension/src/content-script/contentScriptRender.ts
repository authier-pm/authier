import {
  domRecorder,
  getWebInputKind,
  type IInitStateRes
} from './contentScript'
import { renderLoginCredOption } from './renderLoginCredOption'
import {
  renderSaveCredentialsForm,
  type SaveCredentialsPromptCandidate
} from './renderSaveCredentialsForm'

import debug from 'debug'

import type { IDecryptedSecrets } from './autofill'
import { renderItemPopup } from './renderItemPopup'
import { recordDiv, renderToast } from './renderToast'
import { trpc } from './connectTRPC'
import { contentVaultSignal } from './contentVaultSession'
import type { ICapturedInput } from '../background/chromeRuntimeListener'
import { WebInputType } from '../../../shared/generated/graphqlBaseTypes'
import {
  classifyPasswordForm,
  isPasswordInput,
  isPlausibleUsernameInput,
  PasswordFormKind,
  resolveFormScope
} from './classifyPasswordForm'
import { getAllInputsIncludingShadowDom } from './getAllInputsIncludingShadowDom'
import { isElementVisibleInViewport } from './isElementInViewport'
import {
  extractCapturedPasswords,
  getAutofilledLoginId,
  getResolvedFormClassification,
  isPasswordWebInputType,
  isSavePromptDismissed,
  resolvePasswordCaptureKind
} from './passwordCapture'
import {
  getSingleVisibleEmailFromPage,
  getUsernameFromCapturedInputs
} from './DOMEventsRecorder'
import { matchExistingLoginCredentials } from './matchExistingCredential'
import type { ILoginSecret } from '@src/util/useDeviceState'

const log = debug('au:contentScript:renderer')
localStorage.debug = localStorage.debug || 'au:*' // enable all debug messages, TODO remove this for production

let clickCount = 0
let recording = false

const toPromptCandidates = (
  secrets: readonly ILoginSecret[]
): SaveCredentialsPromptCandidate[] =>
  secrets.map((secret) => ({
    id: secret.id,
    username: secret.loginCredentials.username,
    label: secret.loginCredentials.label
  }))

export const stopRecordingInputs = () => {
  document.removeEventListener('click', clicked)
  recordDiv?.remove()
  clickCount = 0
  recording = false
}

const hideToast = () => {
  const x = document.getElementById('toast')

  setTimeout(function () {
    x?.remove()
  }, 5000)
}

export function recordInputs(e?: KeyboardEvent) {
  if (
    e &&
    e.shiftKey &&
    e.ctrlKey &&
    (e.key === 'q' || e.key === 'Q') &&
    !recording
  ) {
    recording = true
    renderToast({
      header: 'Recording started',
      text: 'Press Ctrl + shift + Q to stop'
    })

    document.addEventListener('click', clicked)
  } else if (
    e &&
    e.shiftKey &&
    e.ctrlKey &&
    (e.key === 'q' || e.key === 'Q') &&
    recording
  ) {
    domRecorder.clearCapturedEvents()
    document.removeEventListener('click', clicked)
    recordDiv?.remove()
    clickCount = 0
    recording = false
    hideToast()
  }
}

async function clicked(e: MouseEvent) {
  const { target } = e
  if (
    !(target instanceof HTMLInputElement) ||
    (target.type !== 'password' && target.type !== 'text')
  ) {
    return
  }

  const signal = contentVaultSignal()
  domRecorder.addInputEvent({
    element: target,
    eventType: 'input',
    kind: getWebInputKind(target)
  })
  clickCount = clickCount + 1

  if (clickCount === 2) {
    await trpc.saveCapturedInputEvents.mutate({
      inputEvents: domRecorder.toJSON(),
      url: document.documentURI
    })
    if (signal.aborted) return

    recordDiv?.remove()
    recording = false
    clickCount = 0
    document.removeEventListener('click', clicked)

    //TODO: We can use inputs on page???
    renderItemPopup()
  }
}

const orderCandidatesWithPrimary = (
  primary: ILoginSecret,
  all: readonly ILoginSecret[]
): ILoginSecret[] => [
  primary,
  ...all.filter((secret) => secret.id !== primary.id)
]

/**
 * this handles showing the login credential options modal and the save/update credentials prompt
 */
export const contentScriptRender = (stateInit: IInitStateRes) => {
  const { saveLoginModalsState, secretsForHost, webInputs } = stateInit

  renderLoginCredOption({
    loginCredentials: secretsForHost.loginCredentials,
    webInputs
  })

  const isIframe = window.location !== window.parent.location
  if (isIframe) {
    return // don't show the save prompt in iframes, we only want to show it in the top-level page
  }

  // Render save/update credential modal restored after page navigation or SPA re-render
  if (saveLoginModalsState?.password) {
    log('rendering restored save/update credentials form')
    const existingLogins = secretsForHost.loginCredentials
    if (saveLoginModalsState.mode === 'update' && existingLogins.length > 0) {
      const matchedById = saveLoginModalsState.matchedSecretId
        ? existingLogins.find(
            (secret) => secret.id === saveLoginModalsState.matchedSecretId
          )
        : undefined
      if (matchedById) {
        const ordered = orderCandidatesWithPrimary(matchedById, existingLogins)
        void renderSaveCredentialsForm(
          matchedById.loginCredentials.username,
          saveLoginModalsState.password,
          saveLoginModalsState.capturedInputEvents,
          {
            mode: 'update',
            matchedSecretId: matchedById.id,
            candidateSecrets: toPromptCandidates(ordered),
            matchReason:
              saveLoginModalsState.matchReason ??
              (existingLogins.length > 1 && !saveLoginModalsState.username
                ? 'host-candidates'
                : 'username'),
            currentPassword: saveLoginModalsState.currentPassword,
            sourceUrl: saveLoginModalsState.sourceUrl,
            persist: false
          }
        )
        return
      }

      const plan = matchExistingLoginCredentials(existingLogins, {
        username: saveLoginModalsState.username ?? null,
        password: saveLoginModalsState.password,
        currentPassword: saveLoginModalsState.currentPassword
      })
      if (plan.action === 'update') {
        void renderSaveCredentialsForm(
          plan.username,
          plan.password,
          saveLoginModalsState.capturedInputEvents,
          {
            mode: 'update',
            matchedSecretId: plan.matchedSecret.id,
            candidateSecrets: toPromptCandidates(plan.candidateSecrets),
            matchReason: plan.matchReason,
            currentPassword: plan.currentPassword,
            sourceUrl: saveLoginModalsState.sourceUrl,
            persist: false
          }
        )
        return
      }
      if (plan.action === 'none') {
        return
      }
    }

    void renderSaveCredentialsForm(
      saveLoginModalsState.username ?? null,
      saveLoginModalsState.password,
      saveLoginModalsState.capturedInputEvents,
      {
        mode: 'create',
        sourceUrl: saveLoginModalsState.sourceUrl,
        persist: false
      }
    )
    return
  }
}

const getInputsInScope = (scope: HTMLElement): HTMLInputElement[] => {
  const raw =
    scope instanceof HTMLFormElement
      ? Array.from(scope.elements).filter(
          (el): el is HTMLInputElement => el instanceof HTMLInputElement
        )
      : getAllInputsIncludingShadowDom(scope)
  return raw.filter((el) => el.type !== 'hidden')
}

const findLastCapturedPasswordInput = (): HTMLInputElement | null => {
  for (
    let index = domRecorder.capturedInputEvents.length - 1;
    index >= 0;
    index--
  ) {
    const event = domRecorder.capturedInputEvents[index]
    if (
      event.element instanceof HTMLInputElement &&
      event.element.isConnected &&
      isPasswordWebInputType(event.kind)
    ) {
      return event.element
    }
  }
  return null
}

/**
 * Synchronously captures live values from the submitted form/scope before a
 * navigation can tear down the document or outrun the input debounce.
 */
const captureLiveInputsInScope = (
  scope?: HTMLElement
): {
  formKind?: PasswordFormKind
  hasEmptyVisibleConfirmation: boolean
} => {
  const candidateScope =
    scope ??
    (() => {
      const lastPassword = findLastCapturedPasswordInput()
      return lastPassword ? resolveFormScope(lastPassword) : undefined
    })()

  if (!candidateScope || !candidateScope.isConnected) {
    return { formKind: undefined, hasEmptyVisibleConfirmation: false }
  }

  const scopedInputs = getInputsInScope(candidateScope)
  const firstPassword = scopedInputs.find(isPasswordInput)
  if (!firstPassword) {
    return { formKind: undefined, hasEmptyVisibleConfirmation: false }
  }

  const classification =
    getResolvedFormClassification(firstPassword) ??
    classifyPasswordForm(firstPassword)
  const inputsToInspect = getInputsInScope(classification.scope)

  let hasEmptyVisibleConfirmation = false

  for (const input of inputsToInspect) {
    if (isPasswordInput(input)) {
      const kind = resolvePasswordCaptureKind(input, classification)
      if (input.value) {
        domRecorder.addInputEvent({
          element: input,
          eventType: 'input',
          inputted: input.value,
          kind
        })
      } else if (
        kind === WebInputType.NEW_PASSWORD_CONFIRMATION &&
        !input.disabled &&
        !input.readOnly &&
        isElementVisibleInViewport(input)
      ) {
        hasEmptyVisibleConfirmation = true
      }
    } else if (
      input.value.trim() &&
      (input === classification.usernameInput ||
        isPlausibleUsernameInput(input))
    ) {
      domRecorder.addInputEvent({
        element: input,
        eventType: 'input',
        inputted: input.value,
        kind: getWebInputKind(input, classification)
      })
    }
  }

  return {
    formKind: classification.kind,
    hasEmptyVisibleConfirmation
  }
}

export interface ShowSavePromptOptions {
  scope?: HTMLElement
  previousCapturedInputEvents?: ICapturedInput[]
  autofilledSecretId?: string | null
  isExplicitSubmit?: boolean
}

export const showSavePromptIfAppropriate = async (
  secretsForHost: IDecryptedSecrets,
  options: ShowSavePromptOptions = {}
) => {
  const signal = contentVaultSignal()
  if (signal.aborted) return

  const { formKind, hasEmptyVisibleConfirmation } = captureLiveInputsInScope(
    options.scope
  )
  const currentEvents = domRecorder.toJSON()
  const previousEvents = options.previousCapturedInputEvents ?? []

  // Extract the password to save strictly from the active document's events so
  // a prior page's NEW_PASSWORD or PASSWORD capture can never override a later
  // login on the same site.
  const capturedPasswords = extractCapturedPasswords(currentEvents, {
    formKind,
    hasEmptyVisibleConfirmation
  })
  if (!capturedPasswords.passwordToSave) {
    return
  }

  // Carry over currentPassword from an earlier step ONLY when this step is a
  // new-password capture that has no current-password input of its own.
  const carriedCurrentPassword =
    capturedPasswords.isNewPasswordCapture && !capturedPasswords.currentPassword
      ? extractCapturedPasswords(previousEvents).currentPassword
      : undefined
  const currentPassword =
    capturedPasswords.currentPassword ?? carriedCurrentPassword

  const usernameFromInput =
    domRecorder.getUsernameFromInputs() ??
    getUsernameFromCapturedInputs(previousEvents) ??
    null
  const visiblePageEmail =
    getSingleVisibleEmailFromPage(document.body.innerText, location.hostname) ??
    null
  const capturedUsername = usernameFromInput ?? visiblePageEmail

  const plan = matchExistingLoginCredentials(
    secretsForHost?.loginCredentials ?? [],
    {
      username: capturedUsername,
      usernameFromInput: Boolean(usernameFromInput),
      password: capturedPasswords.passwordToSave,
      currentPassword,
      formKind,
      autofilledSecretId: options.autofilledSecretId ?? getAutofilledLoginId()
    }
  )

  if (plan.action === 'none') {
    return
  }

  if (!options.isExplicitSubmit && isSavePromptDismissed(plan.password)) {
    return
  }

  // Render and persist immediately (no prior awaits) so a native form submit
  // navigation cannot drop the pending prompt before it reaches the background.
  if (plan.action === 'update') {
    await renderSaveCredentialsForm(
      plan.username,
      plan.password,
      currentEvents,
      {
        mode: 'update',
        matchedSecretId: plan.matchedSecret.id,
        candidateSecrets: toPromptCandidates(plan.candidateSecrets),
        matchReason: plan.matchReason,
        currentPassword: plan.currentPassword,
        sourceUrl: document.documentURI,
        persist: true
      }
    )
    return
  }

  await renderSaveCredentialsForm(plan.username, plan.password, currentEvents, {
    mode: 'create',
    currentPassword: plan.currentPassword,
    sourceUrl: document.documentURI,
    persist: true
  })
}
