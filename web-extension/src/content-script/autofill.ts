import { bodyInputChangeEmitter } from './domMutationObserver'
import debug from 'debug'
import { generate } from 'generate-password'
import { isElementVisibleInViewport } from './isElementInViewport'
import { domRecorder, getWebInputKind, IInitStateRes } from './contentScript'
import { WebInputType } from '../../../shared/generated/graphqlBaseTypes'
import 'notyf/notyf.min.css'
import { debounce, type DebouncedFunc } from 'lodash'
import { renderLoginCredOption } from './renderLoginCredOption'

import {
  ILoginSecret,
  ITOTPSecret,
  LoginCredentialsTypeWithMeta
} from '../util/useDeviceState'

import { trpc } from './connectTRPC'
import { selectLoginForPage } from './selectLoginForPage'
import { renderSaveCredentialsForm } from './renderSaveCredentialsForm'
import { matchExistingLoginCredentials } from './matchExistingCredential'
import {
  getActiveHostLoginCredentials,
  getAutofilledLoginId,
  recordAutofilledLoginId,
  setActiveHostLoginCredentials,
  setResolvedFormClassification
} from './passwordCapture'

import {
  generateQuerySelectorForOrphanedElement,
  getSelectorForElement
} from './cssSelectorGenerators'
import { notyf } from './notyf'
import { wait } from './wait'
import {
  filterUselessInputs,
  getAllInputsIncludingShadowDom
} from './getAllInputsIncludingShadowDom'
import {
  classifyPageForAutofill,
  classifyPasswordForm,
  PasswordFormClassification,
  PasswordFormKind,
  isNewPasswordInput,
  isPasswordInput,
  isPlausibleUsernameInput,
  resolveFormScope
} from './classifyPasswordForm'
import {
  isStoredPasswordAutofillTarget,
  selectStoredPasswordAutofillTarget
} from './storedPasswordAutofillPolicy'
import { renderPasswordGenerator } from './renderPasswordGenerator'
import { findGeneratedPasswordCompanions } from './findGeneratedPasswordCompanions'
import { resolvePasswordFormClassification } from './resolvePasswordFormClassification'
import { isLikelyOtpField } from './findOtpInputs'
import { fillOtpInputs } from './fillOtpInputs'
import {
  appendGeneratedPasswordHistoryEntry,
  createGeneratedPasswordHistoryEntry
} from '@src/util/generatedPasswordHistory'
import { generateTotpTokenSync } from '@shared/totp'
import { contentVaultSignal } from './contentVaultSession'

const log = debug('au:autofill')

export type IDecryptedSecrets = {
  loginCredentials: ILoginSecret[]
  totpSecrets: ITOTPSecret[]
}

export const autofillEventsDispatched = new Set<Event>()

function safeGenerateTotpCode(totpSecret: ITOTPSecret) {
  const otpCode = generateTotpTokenSync({ secret: totpSecret.totp.secret })

  if (otpCode === null) {
    log('failed to generate totp code')
  }

  return otpCode
}

export const markTotpFilled = (inputs: HTMLInputElement[]) => {
  inputs.forEach((el) => filledElements.add(el))
  inputTypesFilledForThisPage.add(WebInputType.TOTP)
  notyf.success('Autofilled 2FA code')
}

/** Use the same verified OTP fill for learned selectors and detected widgets. */
async function fillTotpCode(
  inputs: HTMLInputElement[],
  code: string,
  knownInput?: HTMLInputElement,
  signal = contentVaultSignal()
) {
  const filledInputs = await fillOtpInputs(
    inputs,
    code,
    autofillEventsDispatched,
    knownInput,
    signal
  )
  if (!filledInputs) return false
  markTotpFilled(filledInputs)
  return true
}

export async function handleGeneratedPasswordAutofill(
  password: string,
  options: {
    passwordInput?: HTMLInputElement
    showSavePrompt: boolean
    existingLogins?: ILoginSecret[]
  }
) {
  const signal = contentVaultSignal()
  await appendGeneratedPasswordHistoryEntry(
    createGeneratedPasswordHistoryEntry({
      pageUrl: window.location.href,
      password
    })
  )
  if (signal.aborted) return

  let capturedUsername: string | null = null
  let usernameFromInput = false
  let capturedCurrentPassword: string | undefined
  let formKind: PasswordFormKind | undefined

  if (options.passwordInput) {
    const classification = classifyPasswordForm(options.passwordInput)
    setResolvedFormClassification(classification)
    formKind = classification.kind
    const usernameInput = classification.usernameInput
    const username = usernameInput?.value.trim()

    if (usernameInput && username) {
      capturedUsername = username
      usernameFromInput = true
      domRecorder.addInputEvent({
        element: usernameInput,
        eventType: 'input',
        inputted: username,
        kind: getWebInputKind(usernameInput)
      })
    }

    const livePasswordInput = options.passwordInput.isConnected
      ? options.passwordInput
      : (classification.newPasswordInputs[0] ?? options.passwordInput)

    const currentPasswordInput = classification.currentPasswordInput
    if (
      currentPasswordInput &&
      currentPasswordInput !== livePasswordInput &&
      currentPasswordInput.value
    ) {
      capturedCurrentPassword = currentPasswordInput.value
      domRecorder.addInputEvent({
        element: currentPasswordInput,
        eventType: 'input',
        inputted: currentPasswordInput.value,
        kind: WebInputType.PASSWORD
      })
    }

    domRecorder.addInputEvent({
      element: livePasswordInput,
      eventType: 'input',
      inputted: password,
      kind: WebInputType.NEW_PASSWORD
    })

    for (const companion of classification.newPasswordInputs) {
      if (companion !== livePasswordInput && companion.value) {
        domRecorder.addInputEvent({
          element: companion,
          eventType: 'input',
          inputted: companion.value,
          kind: WebInputType.NEW_PASSWORD_CONFIRMATION
        })
      }
    }

    await trpc.saveCapturedInputEvents.mutate({
      inputEvents: domRecorder.toJSON(),
      url: document.documentURI
    })
    if (signal.aborted) return
    capturedUsername = capturedUsername ?? domRecorder.getUsername() ?? null
  }

  if (options.showSavePrompt) {
    const existingLogins =
      options.existingLogins ?? getActiveHostLoginCredentials()
    const currentPassword =
      capturedCurrentPassword ?? domRecorder.getCurrentPassword?.()
    const plan = matchExistingLoginCredentials(existingLogins, {
      username: capturedUsername,
      usernameFromInput,
      password,
      currentPassword,
      formKind,
      autofilledSecretId: getAutofilledLoginId()
    })

    if (plan.action === 'none') return

    if (plan.action === 'update') {
      await renderSaveCredentialsForm(
        plan.username,
        plan.password,
        domRecorder.toJSON(),
        {
          mode: 'update',
          matchedSecretId: plan.matchedSecret.id,
          candidateSecrets: plan.candidateSecrets.map((secret) => ({
            id: secret.id,
            username: secret.loginCredentials.username,
            label: secret.loginCredentials.label
          })),
          matchReason: plan.matchReason,
          currentPassword: plan.currentPassword,
          sourceUrl: document.documentURI
        }
      )
      return
    }

    await renderSaveCredentialsForm(capturedUsername, password)
  }
}

const attemptedSignupPasswordInputs = new WeakSet<HTMLInputElement>()

/** Returns true when the form needs a new password, bypassing stored autofill. */
async function handleNewPasswordCase(
  classification: PasswordFormClassification,
  isActive: () => boolean,
  onGeneratedPasswordFilled?: (input: HTMLInputElement) => void
) {
  if (
    classification.kind !== PasswordFormKind.SIGNUP &&
    classification.kind !== PasswordFormKind.CHANGE_PASSWORD
  ) {
    return false
  }

  const { newPasswordInputs, scope } = classification
  const targetInput = newPasswordInputs[0]
  if (
    classification.kind === PasswordFormKind.SIGNUP &&
    targetInput &&
    isNewPasswordInput(targetInput)
  ) {
    const input = newPasswordInputs.find(isFillableGeneratedPasswordInput)
    if (
      !input ||
      attemptedSignupPasswordInputs.has(input) ||
      newPasswordInputs.some((field) => field.value !== '')
    ) {
      return true
    }

    attemptedSignupPasswordInputs.add(input)
    const password = generatePasswordBasedOnUserConfig()
    const filledInput = await fillGeneratedPasswordIntoInput(input, password, {
      automaticScope: scope
    })
    if (!isActive()) return true

    if (filledInput) {
      attemptedSignupPasswordInputs.add(filledInput)
      onGeneratedPasswordFilled?.(filledInput)
      await handleGeneratedPasswordAutofill(password, {
        passwordInput: filledInput,
        showSavePrompt: !onGeneratedPasswordFilled
      })
    } else {
      const liveInput = resolveLiveGeneratedPasswordInput(input, scope)
      if (liveInput?.value === '') renderPasswordGenerator({ input: liveInput })
    }
    return true
  }

  if (targetInput) {
    log('offering the password generator for', classification.kind)
    renderPasswordGenerator({ input: targetInput })
  }

  return true
}

function imitateKeyInput(
  el: HTMLInputElement,
  input: string,
  replaceValue = false
) {
  const setNativeInputValue = (
    targetEl: HTMLInputElement,
    nextValue: string
  ) => {
    const valueSetter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value'
    )?.set

    if (valueSetter) {
      valueSetter.call(targetEl, nextValue)
      return
    }

    targetEl.value = nextValue
  }

  const dispatchTextInputEvent = (targetEl: HTMLInputElement, data: string) => {
    if (typeof InputEvent !== 'undefined') {
      const event = new InputEvent('input', {
        bubbles: true,
        cancelable: true,
        composed: true,
        data,
        inputType: replaceValue ? 'insertReplacementText' : 'insertText'
      })
      autofillEventsDispatched.add(event)
      targetEl.dispatchEvent(event)
      return
    }

    const event = new Event('input', { bubbles: true })
    autofillEventsDispatched.add(event)
    targetEl.dispatchEvent(event)
  }

  if (el) {
    if (el.value === input) {
      return
    }

    const dispatchAutofillEvent = (ev) => {
      autofillEventsDispatched.add(ev)
      el.dispatchEvent(ev)
    }
    const dispatchValueChange = (nextValue: string, data: string) => {
      setNativeInputValue(el, nextValue)
      // Input comes first so React's value tracker sees the change.
      dispatchTextInputEvent(el, data)
      dispatchAutofillEvent(new Event('change', { bubbles: true }))
    }

    if (replaceValue) {
      // A controlled form can replace the node during the first input event.
      // Give that event the complete value so the replacement can retain it.
      dispatchValueChange(input, input)
    } else {
      if (el.value !== '') el.value = ''
      for (const key of input) {
        const keyboardEventInit = {
          bubbles: true,
          cancelable: true,
          composed: true,
          key,
          keyCode: key.charCodeAt(0),
          location: 0
        }
        dispatchAutofillEvent(new KeyboardEvent('keydown', keyboardEventInit))
        dispatchAutofillEvent(new KeyboardEvent('keypress', keyboardEventInit))
        dispatchAutofillEvent(new KeyboardEvent('keyup', keyboardEventInit))
        dispatchValueChange(`${el.value}${key}`, key)
      }
    }

    // blur does not bubble, and React maps onBlur from focusout - dispatch both
    // so validation-on-blur pages like coinmate.io still fire
    dispatchAutofillEvent(new Event('blur', { bubbles: false }))
    dispatchAutofillEvent(new Event('focusout', { bubbles: true }))
  } else {
    console.error('el is null')
  }
}

export const autofillValueIntoInput = (
  element: HTMLInputElement,
  value: string,
  { replaceValue = false }: { replaceValue?: boolean } = {}
) => {
  log('autofillValueIntoInput:', element)

  if (filledElements.has(element)) {
    if (element.value === value) {
      return null
    }

    // Controlled inputs can be cleared by a framework re-render while keeping
    // the same DOM node. Let the next input-added/attribute mutation retry it.
    filledElements.delete(element)
  }
  if (element.childNodes.length > 0) {
    //we should again loop through the children of the element and find the right input
    //@ts-ignore
    imitateKeyInput(element.childNodes[0], value)
    filledElements.add(element)
  }

  if (!isElementVisibleInViewport(element)) {
    log('input is not visible in viewport, skipping autofill')
    return null // could be dangerous to autofill into a hidden element-if the website got hacked, someone could be using this: https://websecurity.dev/password-managers/autofill/
  }

  imitateKeyInput(element, value, replaceValue)
  filledElements.add(element)

  return element
}

const GENERATED_PASSWORD_FILL_ATTEMPTS = 2
const GENERATED_PASSWORD_IDENTITY_ATTRIBUTES = [
  'aria-label',
  'autocomplete',
  'id',
  'name',
  'placeholder'
] as const

const isFillableGeneratedPasswordInput = (input: HTMLInputElement) =>
  isPasswordInput(input) &&
  input.isConnected &&
  !input.matches(':disabled') &&
  !input.readOnly &&
  isElementVisibleInViewport(input)

export const resolveLiveGeneratedPasswordInput = (
  initialInput: HTMLInputElement,
  automaticScope?: HTMLElement
) => {
  const isCandidate = (input: HTMLInputElement) => {
    if (!isFillableGeneratedPasswordInput(input)) return false
    if (!automaticScope) return true
    return (
      isNewPasswordInput(input) && resolveFormScope(input) === automaticScope
    )
  }
  if (isCandidate(initialInput)) return initialInput

  const candidates = getAllInputsIncludingShadowDom(document.body).filter(
    isCandidate
  )
  const identityMatch = candidates.find((candidate) =>
    GENERATED_PASSWORD_IDENTITY_ATTRIBUTES.some((attribute) => {
      if (automaticScope && attribute === 'autocomplete') return false
      const initialValue = initialInput.getAttribute(attribute)
      return (
        Boolean(initialValue) &&
        candidate.getAttribute(attribute) === initialValue
      )
    })
  )
  if (identityMatch) {
    return identityMatch
  }
  if (automaticScope) return null

  const classification = classifyPageForAutofill(candidates, document.body)
  return classification.newPasswordInputs[0] ?? null
}

/**
 * Types the generated password into the confirmation fields next to `primary`.
 * Each pass looks the fields up again, because forms re-render them on input or
 * only reveal the confirmation box once the first password was typed.
 */
const fillGeneratedPasswordCompanions = async (
  primary: HTMLInputElement,
  password: string,
  signal: AbortSignal,
  automatic: boolean
) => {
  for (let attempt = 0; attempt < GENERATED_PASSWORD_FILL_ATTEMPTS; attempt++) {
    if (signal.aborted) return
    const pendingCompanions = findGeneratedPasswordCompanions(primary).filter(
      (companion) =>
        companion.value !== password &&
        (!automatic ||
          (isNewPasswordInput(companion) && companion.value === ''))
    )
    if (pendingCompanions.length === 0) {
      return
    }

    for (const companion of pendingCompanions) {
      imitateKeyInput(companion, password, automatic)
      filledElements.add(companion)
      generatedPasswordElements.add(companion)
    }
    await wait(0)
  }
}

/**
 * Fills and verifies a generated password against the current live input, then
 * repeats it into any confirmation fields of the same form. Some controlled
 * forms replace their input during the first synthetic input event, so a
 * successful write to the original detached node is not enough.
 */
export const fillGeneratedPasswordIntoInput = async (
  initialInput: HTMLInputElement,
  password: string,
  { automaticScope }: { automaticScope?: HTMLElement } = {}
) => {
  const signal = contentVaultSignal()
  for (let attempt = 0; attempt < GENERATED_PASSWORD_FILL_ATTEMPTS; attempt++) {
    if (signal.aborted) return null
    const currentInput = resolveLiveGeneratedPasswordInput(
      initialInput,
      automaticScope
    )
    if (
      !currentInput ||
      (automaticScope &&
        currentInput.value !== '' &&
        currentInput.value !== password)
    ) {
      return null
    }

    autofillValueIntoInput(currentInput, password, {
      replaceValue: automaticScope !== undefined
    })
    await wait(0)
    if (signal.aborted) return null

    const verifiedInput = resolveLiveGeneratedPasswordInput(
      currentInput,
      automaticScope
    )
    if (verifiedInput?.value === password) {
      generatedPasswordElements.add(verifiedInput)
      await fillGeneratedPasswordCompanions(
        verifiedInput,
        password,
        signal,
        automaticScope !== undefined
      )
      return signal.aborted ? null : verifiedInput
    }

    filledElements.delete(currentInput)
  }

  return null
}

export const fillStringIntoInput = ({
  inputEl,
  loginCredential,
  inputType
}: {
  inputEl: HTMLInputElement
  loginCredential: LoginCredentialsTypeWithMeta

  inputType: WebInputType
}) => {
  if (inputTypesFilledForThisPage.has(inputType)) {
    const hasLiveFilledInput = Array.from(filledElements).some(
      (element) =>
        element.isConnected &&
        element.value !== '' &&
        element.type === inputEl.type
    )

    if (hasLiveFilledInput) {
      log(`inputType ${inputType} already filled for this page`)
      return
    }

    // Some apps replace their password input during hydration. The old node is
    // no longer useful and must not prevent filling the replacement.
    inputTypesFilledForThisPage.delete(inputType)
  }

  const el = autofillValueIntoInput(inputEl, loginCredential.password)

  if (el) {
    inputTypesFilledForThisPage.add(inputType)
  }

  if (el) {
    notyf.success(
      `Autofilled password for ${
        loginCredential.username
      } into element ${generateQuerySelectorForOrphanedElement(el)}`
    )
  }

  return el
}

export const getElementCoordinates = (el: HTMLElement) => {
  const rect = el.getBoundingClientRect()
  return {
    x: rect.x,
    y: rect.y
  }
}

/**
 * tracks which input types have been autofilled for this page, so we don't autofill them again
 */
export const inputTypesFilledForThisPage = new Set<WebInputType>()

/**
 * tracks autofilled elements, so we don't autofill them again. We clear this set when user decides to autofill again with different credentials
 */
export const filledElements = new Set<HTMLInputElement>()

const generatedPasswordElements = new WeakSet<HTMLInputElement>()

export const resetAutofillStateForThisPage = ({
  preserveGeneratedPasswords = false
}: {
  preserveGeneratedPasswords?: boolean
} = {}) => {
  for (const el of Array.from(filledElements)) {
    if (
      preserveGeneratedPasswords &&
      el.isConnected &&
      generatedPasswordElements.has(el)
    ) {
      continue
    }
    el.value = ''
    filledElements.delete(el)
  }
  inputTypesFilledForThisPage.clear()
  recordAutofilledLoginId(null)
}

export const autofill = (
  initState: IInitStateRes,
  {
    userInitiated = false,
    onGeneratedPasswordFilled
  }: {
    userInitiated?: boolean
    onGeneratedPasswordFilled?: (input: HTMLInputElement) => void
  } = {}
) => {
  let stopped = false
  const signal = contentVaultSignal()
  const isActive = () => !stopped && !signal.aborted
  let onInputAddedHandler:
    | DebouncedFunc<(input: HTMLInputElement) => Promise<void>>
    | undefined
  const { secretsForHost, webInputs } = initState
  if (!userInitiated) {
    setActiveHostLoginCredentials(secretsForHost.loginCredentials)
  }

  let firstLoginCred: ILoginSecret | undefined =
    secretsForHost.loginCredentials[0]
  const totpSecret = secretsForHost.totpSecrets[0]
  log('autofill secrets snapshot', {
    loginCredentialsCount: secretsForHost.loginCredentials.length,
    totpSecretsCount: secretsForHost.totpSecrets.length,
    hasTotpSecret: Boolean(totpSecret)
  })

  /** Use the live form for the picker, even when learned selectors are stale. */
  const offerCredentialPicker = (
    classification: PasswordFormClassification
  ) => {
    if (!isActive()) return
    if (secretsForHost.loginCredentials.length === 0) {
      return
    }

    const pickerInputs = [
      classification.currentPasswordInput,
      classification.usernameInput
    ].filter((input): input is HTMLInputElement => input !== null)
    if (pickerInputs.length === 0) {
      return
    }

    renderLoginCredOption({
      loginCredentials: secretsForHost.loginCredentials,
      webInputs: pickerInputs.map((input) => {
        const selector = getSelectorForElement(input)
        return {
          createdAt: new Date().toString(),
          domPath: selector.css,
          domOrdinal: selector.domOrdinal,
          host: location.host,
          url: location.href,
          kind:
            input.type === 'password'
              ? WebInputType.PASSWORD
              : WebInputType.USERNAME_OR_EMAIL
        }
      })
    })
  }

  //NOTE: scan all inputs
  /**
   *
   * @returns array of all useful inputs on the page
   */
  const scanKnownWebInputsAndFillWhenFound = async () => {
    if (!isActive()) return
    const { body } = document
    /**
     * filter text, email, password, tel
     */
    let usefulInputs = filterUselessInputs(body)

    //Distinguish between register and login from by the number of inputs
    //Then Distinguish between phased and not phased

    //Register screen
    //After certain condition is met, we can assume this is register page

    if (usefulInputs.length === 0) {
      await wait(400)
      if (!isActive()) return

      usefulInputs = filterUselessInputs(body)
    }

    if (usefulInputs.length === 0) {
      const filledInputs = (await trpc.executeMainWorldAutofillFunction.mutate({
        url: location.href,
        credentials: secretsForHost.loginCredentials.map((cred) => ({
          username: cred.loginCredentials.username,
          password: cred.loginCredentials.password,
          lastUsedAt: cred.lastUsedAt ?? null
        }))
      })) as Array<{
        webInputType: WebInputType | null
        username: string | null
      }>
      if (!isActive()) return

      const filled = filledInputs.find(
        (input) => input.webInputType === WebInputType.PASSWORD
      )
      if (filled) {
        notyf.success(`Autofilled password for ${filled.username}`)
      }
    }

    log('usefulInputs', usefulInputs)

    if (totpSecret && !inputTypesFilledForThisPage.has(WebInputType.TOTP)) {
      // generate first, so a segmented widget only matches at one box per digit
      const totpCode = safeGenerateTotpCode(totpSecret)
      if (
        totpCode &&
        (await fillTotpCode(usefulInputs, totpCode, undefined, signal))
      ) {
        return
      }
      if (!isActive()) return
    }

    /**
     * Everything below this point needs to know what kind of page we are on. A
     * change-password or signup form must never receive the stored password, and
     * a page we cannot confidently read gets the credential picker instead of a
     * silent fill.
     */
    const localClassification = classifyPageForAutofill(usefulInputs, body)
    const classification = await resolvePasswordFormClassification(
      localClassification,
      webInputs
    )
    if (!isActive() || !classification.scope.isConnected) return
    setResolvedFormClassification(classification)
    const storedPasswordTarget =
      selectStoredPasswordAutofillTarget(classification)

    // arm this before any of the bail-outs below - even on a page we refuse to
    // autofill, the next form to appear may be a login form
    armInputAddedHandler()

    if (
      userInitiated &&
      classification.kind === PasswordFormKind.CHANGE_PASSWORD &&
      classification.currentPasswordInput &&
      firstLoginCred
    ) {
      // Explicit picker choice on a change-password form: fill only the current
      // password (never a new-password field) and remember which vault entry
      // was chosen so the subsequent update prompt targets it directly.
      const filledEl = fillStringIntoInput({
        inputEl: classification.currentPasswordInput,
        loginCredential: firstLoginCred.loginCredentials,
        inputType: WebInputType.PASSWORD
      })
      if (filledEl) {
        recordAutofilledLoginId(firstLoginCred.id)
        domRecorder.addInputEvent({
          element: filledEl,
          eventType: 'input',
          inputted: firstLoginCred.loginCredentials.password,
          kind: WebInputType.PASSWORD
        })
      }
      const nextNewPasswordInput = classification.newPasswordInputs[0]
      if (nextNewPasswordInput && nextNewPasswordInput.value === '') {
        renderPasswordGenerator({ input: nextNewPasswordInput })
      }
      return
    }

    if (
      await handleNewPasswordCase(
        classification,
        isActive,
        onGeneratedPasswordFilled
      )
    ) {
      if (
        isActive() &&
        classification.kind === PasswordFormKind.CHANGE_PASSWORD
      ) {
        offerCredentialPicker(classification)
      }
      return
    }
    if (!isActive()) return

    if (
      classification.kind === PasswordFormKind.UNKNOWN ||
      (!userInitiated &&
        classification.signals.includes('openrouter:classification'))
    ) {
      log('page kind is unknown, offering the picker instead of autofilling')
      offerCredentialPicker(classification)
      return
    }

    firstLoginCred = selectLoginForPage(
      secretsForHost.loginCredentials,
      classification,
      { userInitiated }
    )
    if (storedPasswordTarget && !firstLoginCred) {
      offerCredentialPicker(classification)
      return
    }

    // Fill known inputs
    let foundInputsCount = 0
    for (const webInputGql of webInputs) {
      if (webInputGql.formClassification) continue
      const inputElList = body.querySelectorAll(
        webInputGql.domPath
      ) as NodeListOf<HTMLInputElement>

      const inputEl = inputElList[webInputGql.domOrdinal]

      //NOTE: We found element by DOM path
      if (inputEl) {
        // log('webInputGql was found')

        log(`autofilled by domPath ${webInputGql.domPath}`)
        if (
          webInputGql.kind === WebInputType.PASSWORD &&
          firstLoginCred &&
          inputEl.type === 'password' && // we don't want to autofill password to any other type of input
          // DOM paths are matched loosely by URL. Reuse the same production
          // policy as classifier-based fill so a learned path cannot authorize
          // a different password field.
          isStoredPasswordAutofillTarget(classification, inputEl)
        ) {
          foundInputsCount++
          const el = fillStringIntoInput({
            inputEl,
            loginCredential: firstLoginCred.loginCredentials,
            inputType: webInputGql.kind
          })

          if (el) {
            filledElements.add(el)
            recordAutofilledLoginId(firstLoginCred.id)
          }
        } else if (
          [
            WebInputType.EMAIL,
            WebInputType.USERNAME,
            WebInputType.USERNAME_OR_EMAIL
          ].includes(webInputGql.kind) &&
          firstLoginCred &&
          isPlausibleUsernameInput(inputEl)
        ) {
          foundInputsCount++
          const el = autofillValueIntoInput(
            inputEl,
            firstLoginCred.loginCredentials.username
          )
          if (el) {
            filledElements.add(el)
            recordAutofilledLoginId(firstLoginCred.id)
          }
        } else if (webInputGql.kind === WebInputType.TOTP) {
          if (!totpSecret) {
            log('no totp secret')
            return
          }
          foundInputsCount++
          const totpCode = safeGenerateTotpCode(totpSecret)
          if (!totpCode) {
            return
          }
          await fillTotpCode(usefulInputs, totpCode, inputEl, signal)
          if (!isActive()) return
        }

        if (filledElements.size >= 2) {
          break
        }
        //NOTE: We did not find element by DOM path
      } else {
        // TODO we must let API know the element was not found. API will increase notFoundCount for this element and if it reaches a certain threshold, we should delete the element from the DB
      }
    }

    //NOTE: Guess web inputs, if we have credentials without DOM PATHS
    const mappedPasswordWasFilled =
      storedPasswordTarget !== null &&
      filledElements.has(storedPasswordTarget) &&
      storedPasswordTarget.value !== ''
    const shouldSearchForCredentialInputs =
      foundInputsCount === 0 ||
      (storedPasswordTarget !== null && !mappedPasswordWasFilled)

    if (
      shouldSearchForCredentialInputs &&
      secretsForHost.loginCredentials.length > 0
    ) {
      const autofillResult = await searchInputsAndAutofill(body, classification)
      if (!isActive()) return
      if (autofillResult) {
        await trpc.saveCapturedInputEvents.mutate({
          inputEvents: domRecorder.toJSON(),
          url: document.documentURI
        })
        if (!isActive()) return
      }
      log('autofillResult', autofillResult)
    } else if (secretsForHost.loginCredentials.length > 1) {
      offerCredentialPicker(classification)
    }

    /**
     * Watches for inputs that show up after the initial scan - SPA route changes,
     * multi step logins, lazily rendered forms. Armed on every page, including the
     * ones we refuse to autofill, because the next form on the page may well be a
     * login form.
     */
    function armInputAddedHandler() {
      onInputAddedHandler?.cancel()

      //TODO: write a test for this
      // Catch new inputs
      onInputAddedHandler = debounce(
        async (inputEl) => {
          if (!isActive()) return
          log('onInputAddedHandler received input', {
            id: inputEl?.id,
            type: inputEl?.type,
            ariaLabel: inputEl?.getAttribute?.('aria-label'),
            autocomplete: inputEl?.autocomplete
          })
          const looksLikeOtp = isLikelyOtpField(inputEl)
          const totpAlreadyFilled = inputTypesFilledForThisPage.has(
            WebInputType.TOTP
          )
          let dynamicTotpSecret = totpSecret
          if (looksLikeOtp && !dynamicTotpSecret) {
            try {
              const refreshedState =
                await trpc.getContentScriptInitialState.query(location.href)
              if (!isActive()) return
              dynamicTotpSecret =
                refreshedState?.secretsForHost?.totpSecrets?.[0] ??
                dynamicTotpSecret
              log('refetched content script state for OTP', {
                totpSecretsCount:
                  refreshedState?.secretsForHost?.totpSecrets?.length ?? 0,
                hasTotpSecretAfterRefetch: Boolean(dynamicTotpSecret)
              })
            } catch (error) {
              log('failed to refetch content script state for OTP', error)
            }
          }

          if (looksLikeOtp) {
            log('segmented TOTP gate state', {
              hasTotpSecret: Boolean(dynamicTotpSecret),
              totpAlreadyFilled,
              filledElementsSize: filledElements.size
            })
          }
          if (dynamicTotpSecret && !totpAlreadyFilled) {
            log('checking for TOTP inputs on inputAdded')
            const totpCode = safeGenerateTotpCode(dynamicTotpSecret)
            if (
              totpCode &&
              (await fillTotpCode(
                filterUselessInputs(document.body),
                totpCode,
                undefined,
                signal
              ))
            ) {
              return
            }
            if (!isActive()) return
          }

          for (const filledElement of filledElements) {
            if (
              filledElement.value === '' ||
              !isElementVisibleInViewport(filledElement)
            ) {
              filledElements.delete(filledElement)
            }
          }

          log('onInputAddedHandler', inputEl)

          // The mutation observer batches all inputs through one trailing
          // debounce. The last event may be a checkbox or helper field even
          // though a password input was added in the same render, so always
          // rescan the live form instead of trusting only `inputEl`.
          const dynamicClassification = classifyPageForAutofill(
            filterUselessInputs(document.body)
          )
          setResolvedFormClassification(dynamicClassification)
          if (
            await handleNewPasswordCase(
              dynamicClassification,
              isActive,
              onGeneratedPasswordFilled
            )
          ) {
            if (
              isActive() &&
              dynamicClassification.kind === PasswordFormKind.CHANGE_PASSWORD
            ) {
              offerCredentialPicker(dynamicClassification)
            }
            return
          }
          if (!isActive() || filledElements.size >= 2) return

          if (dynamicClassification.currentPasswordInput) {
            if (dynamicClassification.kind === PasswordFormKind.LOGIN) {
              await searchInputsAndAutofill(
                document.body,
                dynamicClassification
              )
              return
            }

            offerCredentialPicker(dynamicClassification)
            return
          }

          // For one input on page
          if (inputEl.type === 'username' || inputEl.type === 'email') {
            if (
              firstLoginCred &&
              secretsForHost.loginCredentials.length === 1
            ) {
              autofillValueIntoInput(
                inputEl,
                firstLoginCred.loginCredentials.username
              )
            } else {
              // todo show prompt to user to select which credential to use
            }
          }
        },
        500,
        {
          trailing: true,
          leading: false
        }
      )
    }

    if (!firstLoginCred && !totpSecret) {
      log('no secrets for host')
      return () => {}
    }

    if (filledElements.size === 2) {
      const filledElementsArray = Array.from(filledElements)
      const form = filledElementsArray[0]?.form
      const areFilledElementsVisible = filledElementsArray.every((inputEl) =>
        isElementVisibleInViewport(inputEl)
      )

      const mayAutoSubmit =
        classification.kind === PasswordFormKind.LOGIN &&
        classification.confidence === 'high'

      if (
        mayAutoSubmit &&
        form &&
        isElementVisibleInViewport(form) &&
        areFilledElementsVisible
      ) {
        const clickEvent = new MouseEvent('click', {
          view: window,
          bubbles: true,
          cancelable: true
        })
        const submitButton = form.querySelector(
          '[type="submit"]'
        ) as HTMLElement | null
        if (submitButton) {
          submitButton.dispatchEvent(clickEvent)
        }

        let notAPasswordInput: HTMLInputElement | null = null

        for (const el of filledElements) {
          if (el?.type !== 'password') {
            notAPasswordInput = el
            break
          }
        }

        if (notAPasswordInput) {
          notyf.success(
            `Submitted autofilled form for user "${notAPasswordInput.value}"`
          )
        }
      } else {
        log(
          'skipping submit for autofilled form',
          mayAutoSubmit
            ? 'because form or filled inputs are not visible in viewport'
            : `because page kind is ${classification.kind} (${classification.confidence} confidence)`
        )
      }
    }

    async function searchInputsAndAutofill(
      documentBody: HTMLElement,
      formClassification: PasswordFormClassification
    ) {
      if (!isActive()) return false
      const storedPasswordTarget =
        selectStoredPasswordAutofillTarget(formClassification)
      // only look inside the credential form - a flat scan of the whole document
      // is how a site-wide search box ends up being treated as the username field
      const inputElsArray = (
        filterUselessInputs(documentBody) as HTMLInputElement[]
      ).filter((el) => formClassification.scope.contains(el))
      log('inputElsArray', inputElsArray)

      const matchingLogin = selectLoginForPage(
        secretsForHost.loginCredentials,
        formClassification,
        { userInitiated }
      )
      // Password-only steps can fill successfully without ever visiting the
      // username branch. Keep account choices available on those steps too.
      if (secretsForHost.loginCredentials.length > 1 || !matchingLogin) {
        offerCredentialPicker(formClassification)
      }
      if (!matchingLogin) {
        return false
      }

      if (!formClassification.usernameInput && storedPasswordTarget) {
        const filled = fillStringIntoInput({
          inputEl: storedPasswordTarget,
          loginCredential: matchingLogin.loginCredentials,
          inputType: WebInputType.PASSWORD
        })
        if (filled) {
          recordAutofilledLoginId(matchingLogin.id)
        }
        return filled
      } else {
        for (let index = 0; index < inputElsArray.length; index++) {
          const input = inputElsArray[index]
          if (input.type === 'password') {
            if (input !== storedPasswordTarget) {
              continue
            }

            //Save password input, if we have more credentials with no DOM PATH
            if (
              webInputs.length === 0 &&
              secretsForHost.loginCredentials.length > 1
            ) {
              domRecorder.addInputEvent({
                element: input,
                eventType: 'input',
                kind: WebInputType.PASSWORD,
                inputted: input.value
              })
            }

            // the classifier already picked the username field out of the form,
            // which avoids grabbing whatever input happens to precede the password
            const usernameInputEl = formClassification.usernameInput
            if (usernameInputEl) {
              log('found username input', usernameInputEl)

              //Save username input, if we have more credentials with no DOM PATH then let user choose which psw to use
              if (
                webInputs.length === 0 &&
                secretsForHost.loginCredentials.length > 1 &&
                !usernameInputEl.value.trim()
              ) {
                domRecorder.addInputEvent({
                  element: usernameInputEl,
                  eventType: 'input',
                  kind: WebInputType.USERNAME_OR_EMAIL,
                  inputted: usernameInputEl.value
                })
              } else {
                const recentlyUsedLogin = matchingLogin

                const autofilledElUsername = autofillValueIntoInput(
                  usernameInputEl,
                  recentlyUsedLogin.loginCredentials.username
                )

                domRecorder.addInputEvent({
                  element: usernameInputEl,
                  eventType: 'input',
                  inputted: recentlyUsedLogin.loginCredentials.username,
                  kind: WebInputType.USERNAME
                })

                const autofilledElPassword = autofillValueIntoInput(
                  input,
                  recentlyUsedLogin.loginCredentials.password
                )

                if (autofilledElUsername || autofilledElPassword) {
                  recordAutofilledLoginId(recentlyUsedLogin.id)
                }

                domRecorder.addInputEvent({
                  element: input,
                  eventType: 'input',
                  inputted: recentlyUsedLogin.loginCredentials.password,
                  kind: WebInputType.PASSWORD
                })

                return !!autofilledElUsername || !!autofilledElPassword
              }
            }

            // The live-form picker above lets the user choose the account.
            if (secretsForHost.loginCredentials.length > 1) {
              log('choose credential', domRecorder.toJSON())
              return true
            }

            return false
          }
        }
      }

      // we have not found any password inputs, let's try to find a username input as this could be a multi step login page where the password is entered later

      for (let index = 0; index < inputElsArray.length; index++) {
        const input = inputElsArray[index]

        if (
          input.autocomplete?.includes('username') ||
          input.autocomplete?.includes('email')
        ) {
          const recentlyUsedLogin = matchingLogin

          const autofilledElUsername = autofillValueIntoInput(
            input,
            recentlyUsedLogin.loginCredentials.username
          )

          return !!autofilledElUsername
        }
      }
      return false
    }
  }

  const onInputAddedRelay = (inputEl: HTMLInputElement) => {
    if (isActive()) onInputAddedHandler?.(inputEl)
  }

  const initAutofill = () => {
    if (!isActive()) return
    scanKnownWebInputsAndFillWhenFound()

    //If input shows on loaded page

    bodyInputChangeEmitter.on('inputAdded', onInputAddedRelay)
  }
  const initTimeout = setTimeout(initAutofill, 150) // let's wait a bit for the page to load

  const stop = () => {
    stopped = true
    onInputAddedHandler?.cancel()
    signal.removeEventListener('abort', stop)
    bodyInputChangeEmitter.off('inputAdded', onInputAddedRelay)
    clearTimeout(initTimeout)
    inputTypesFilledForThisPage.clear()
  }
  signal.addEventListener('abort', stop, { once: true })
  return stop
}

export const debouncedAutofill = debounce(autofill, 300, {
  trailing: true,
  leading: false
})

export function generatePasswordBasedOnUserConfig() {
  const config = {
    // TODO get config from device.state
    length: 12,
    numbers: true,
    uppercase: true,
    symbols: true,
    strict: true
  }
  return generate(config)
}
