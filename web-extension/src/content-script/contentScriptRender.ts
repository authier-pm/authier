import { domRecorder, getWebInputKind, IInitStateRes } from './contentScript'
import { renderLoginCredOption } from './renderLoginCredOption'
import {
  loginPrompt,
  renderSaveCredentialsForm
} from './renderSaveCredentialsForm'

import debug from 'debug'

import { IDecryptedSecrets } from './autofill'
import { renderItemPopup } from './renderItemPopup'
import { recordDiv, renderToast } from './renderToast'
import { trpc } from './connectTRPC'
import { contentVaultSignal } from './contentVaultSession'

const log = debug('au:contentScript:renderer')
localStorage.debug = localStorage.debug || 'au:*' // enable all debug messages, TODO remove this for production

let clickCount = 0
let recording = false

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

/**
 * this handles showing the login credential options modal and the save credentials top bar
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

  // Render save credential modal after page-rerender
  if (saveLoginModalsState?.password) {
    log('rendering save credentials form')
    renderSaveCredentialsForm(
      saveLoginModalsState.username ?? null,
      saveLoginModalsState.password
    )
    return // the modal is already displayed
  }
}

export const showSavePromptIfAppropriate = async (
  secretsForHost: IDecryptedSecrets
) => {
  const signal = contentVaultSignal()
  if (loginPrompt) {
    return
  }

  await trpc.saveCapturedInputEvents.mutate({
    inputEvents: domRecorder.toJSON(),
    url: document.documentURI
  })
  if (signal.aborted) return

  const username = domRecorder.getUsername()
  const password = domRecorder.getPassword()

  const existingCredentialWithSamePassword =
    secretsForHost?.loginCredentials.find(
      ({ loginCredentials }) => loginCredentials.password === password
    )

  if (password && !existingCredentialWithSamePassword) {
    if (username) {
      renderSaveCredentialsForm(username, password)
    } else {
      // @ts-expect-error
      const fallbackUsernames: string[] =
        await trpc.getFallbackUsernames.query()
      if (signal.aborted) return
      log('fallbackUsernames', fallbackUsernames)
      renderSaveCredentialsForm(fallbackUsernames[0], password)
    }
  }
}
