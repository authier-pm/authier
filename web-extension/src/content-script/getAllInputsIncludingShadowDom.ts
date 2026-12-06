// this entire file is just for testing in a browser console

const uselessInputTypes = [
  'hidden',
  'submit',
  'button',
  'reset',
  'button',
  'checkbox',
  'radio',
  'file',
  'color',
  'image',
  'range',
  'search',
  'time'
]

export const getAllInputsIncludingShadowDom = (
  root: Element | Document | ShadowRoot
) => {
  const inputs: HTMLInputElement[] = []

  const searchNode = (node: Element | Document | ShadowRoot) => {
    const regularInputs = Array.from(
      node.querySelectorAll('input')
    ) as HTMLInputElement[]
    inputs.push(...regularInputs)

    const walker = document.createTreeWalker(
      node,
      NodeFilter.SHOW_ELEMENT,
      null
    )

    let currentNode = walker.currentNode
    while (currentNode) {
      const shadowRoot = (currentNode as Element).shadowRoot
      if (shadowRoot) {
        // console.log('currentNode11', currentNode)
        searchNode(shadowRoot)
      }
      const next = walker.nextNode()
      if (!next) break
      currentNode = next
    }
  }

  searchNode(root)
  return inputs
}

export const filterUselessInputs = (documentBody) => {
  const inputEls = getAllInputsIncludingShadowDom(documentBody)
  const inputElsArray = inputEls.filter((el) => {
    return (
      uselessInputTypes.includes(el.type) === false &&
      el.offsetWidth > 0 && // filter out hidden elements
      el.offsetHeight > 0 &&
      el.value === '' // filter out elements that already have a value
    )
  })
  return inputElsArray
}

/**
 * used for autofill in main world script context. It is needed to autofill inputs hidden in shadow DOM as content script cannot access them at all
 * for example reddit.com
 */
export function mainWorldAutofillFunction(
  loginCredentials: {
    username: string
    password: string
    lastUsedAt: string | null
  }[],
  expectedDocumentUrl?: string
) {
  if (expectedDocumentUrl && window.location.href !== expectedDocumentUrl)
    return []
  function isElementInViewport(el: HTMLElement): boolean {
    const rect = el.getBoundingClientRect()

    return (
      rect.top >= 0 &&
      rect.left >= 0 &&
      rect.bottom <=
        (window.innerHeight ||
          document.documentElement.clientHeight) /* or $(window).height() */ &&
      rect.right <=
        (window.innerWidth ||
          document.documentElement.clientWidth) /* or $(window).width() */
    )
  }

  function isHidden(el) {
    const style = window.getComputedStyle(el)
    return (
      el.hidden ||
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.visibility === 'collapse' ||
      style.opacity === '0'
    )
  }

  function imitateKeyInput(el: HTMLInputElement, input: string) {
    if (el) {
      if (el.value === input) {
        return
      }

      if (el.value !== '') {
        el.value = '' // reset if there is already some value
      }
      const dispatchAutofillEvent = (ev) => {
        el.dispatchEvent(ev)
      }
      // dispatch focus event

      for (let i = 0; i < input.length; i++) {
        const key = input[i]
        const keyboardEventInit = {
          bubbles: false,
          cancelable: false,
          composed: false,

          key: key,
          keyCode: key.charCodeAt(0),
          location: 0
        }
        const keyDown = new KeyboardEvent('keydown', keyboardEventInit)

        dispatchAutofillEvent(keyDown)

        const keyPress = new KeyboardEvent('keypress', keyboardEventInit)

        dispatchAutofillEvent(keyPress)

        const keyUp = new KeyboardEvent('keyup', keyboardEventInit)

        dispatchAutofillEvent(keyUp)
        el.value += key

        const change = new Event('change', { bubbles: true })

        dispatchAutofillEvent(change)
        // await sleep(2) // this is to make it a bit more realistic
      }

      const inputEvent = new Event('input', { bubbles: true })
      dispatchAutofillEvent(inputEvent)

      const blurEvent = new Event('blur', { bubbles: true }) // this is needed, because some websites actually trigger form validation on blur. for example coinmate.io
      dispatchAutofillEvent(blurEvent)
    } else {
      console.error('el is null')
    }
  }

  const filledElements = new Set<HTMLInputElement>()
  const autofillValueIntoInput = (element: HTMLInputElement, value: string) => {
    if (filledElements.has(element)) {
      return null
    }
    if (element.childNodes.length > 0) {
      //we should again loop through the children of the element and find the right input
      //@ts-ignore
      imitateKeyInput(element.childNodes[0], value)
      filledElements.add(element)
    }

    if (isElementInViewport(element) === false || isHidden(element)) {
      return null // could be dangerous to autofill into a hidden element-if the website got hacked, someone could be using this: https://websecurity.dev/password-managers/autofill/
    }

    element.style.backgroundColor = '#25DAC2'

    imitateKeyInput(element, value)
    filledElements.add(element)

    return element
  }

  const uselessInputTypes = [
    'hidden',
    'submit',
    'button',
    'reset',
    'button',
    'checkbox',
    'radio',
    'file',
    'color',
    'image',
    'range',
    'search',
    'time'
  ]

  function getAllInputsIncludingShadowDom(
    root: Element | Document | ShadowRoot
  ) {
    const inputs: HTMLInputElement[] = []

    const searchNode = (node: Element | Document | ShadowRoot) => {
      const regularInputs = Array.from(
        node.querySelectorAll('input')
      ) as HTMLInputElement[]
      inputs.push(...regularInputs)

      const elements = node.querySelectorAll('*')
      elements.forEach((element) => {
        if (element.shadowRoot) {
          searchNode(element.shadowRoot)
        }
      })
    }

    searchNode(root)
    return inputs
  }

  function filterUselessInputs(documentBody: Document | Element) {
    const inputEls = getAllInputsIncludingShadowDom(documentBody)
    const inputElsArray = inputEls.filter((el) => {
      return (
        !uselessInputTypes.includes(el.type) &&
        el.offsetWidth > 0 &&
        el.offsetHeight > 0 &&
        el.value === ''
      )
    })
    return inputElsArray
  }

  const allInputs = getAllInputsIncludingShadowDom(document.body)
  const inputs = filterUselessInputs(document.body)

  // This function is serialized into the page's MAIN world, so it cannot call
  // the imported content-script classifier. Keep its fallback deliberately
  // narrower: only an explicit, unambiguous current-password field is eligible,
  // and the presence of any new-password field makes the whole form ineligible.
  const passwordInputs = allInputs.filter((input) => input.type === 'password')
  if (
    allInputs.some(
      (input) =>
        (input.type === 'password' || input.type === 'text') &&
        input.autocomplete.toLowerCase().split(/\s+/).includes('new-password')
    )
  ) {
    return []
  }
  const currentPasswordInputs = passwordInputs.filter((input) =>
    input.autocomplete.toLowerCase().split(/\s+/).includes('current-password')
  )
  let storedPasswordTarget: HTMLInputElement | null = null

  const currentPasswordInput = currentPasswordInputs[0]
  if (
    currentPasswordInputs.length === 1 &&
    inputs.includes(currentPasswordInput) &&
    !currentPasswordInput.disabled &&
    !currentPasswordInput.readOnly &&
    !isHidden(currentPasswordInput) &&
    isElementInViewport(currentPasswordInput)
  ) {
    storedPasswordTarget = currentPasswordInput
  }

  if (passwordInputs.length > 0 && !storedPasswordTarget) {
    return []
  }

  const autofilledInputs: Array<{
    webInputType: 'USERNAME' | 'PASSWORD' | null
    username: string | null
  }> = []

  if (loginCredentials.length === 0) {
    return []
  }

  // This function is serialized into the page's MAIN world, so it cannot
  // import the isolated-world account selector. Preserve the chosen account here too.
  let username = allInputs
    .find(
      (input) =>
        input.autocomplete?.includes('username') ||
        input.autocomplete?.includes('email')
    )
    ?.value.trim()
  if (!username && location.hostname === 'accounts.google.com') {
    username =
      document
        .querySelector<HTMLInputElement>('input[autocomplete="username"]')
        ?.value.trim() ||
      document.getElementById('profileIdentifier')?.textContent?.trim()
  }
  let recentlyUsedLogin = [...loginCredentials].sort((a, b) =>
    (b.lastUsedAt ?? '').localeCompare(a.lastUsedAt ?? '')
  )[0]
  if (username) {
    const match = loginCredentials.find(
      (login) => login.username.trim().toLowerCase() === username.toLowerCase()
    )
    if (!match) return []
    recentlyUsedLogin = match
  } else if (
    storedPasswordTarget &&
    loginCredentials.length > 1 &&
    !allInputs.some(
      (input) =>
        input.autocomplete?.includes('username') ||
        input.autocomplete?.includes('email')
    )
  ) {
    return []
  }

  for (let index = 0; index < inputs.length; index++) {
    const input = inputs[index]

    if (
      input.autocomplete?.includes('username') ||
      input.autocomplete?.includes('email')
    ) {
      autofillValueIntoInput(input, recentlyUsedLogin.username)
      autofilledInputs.push({
        webInputType: 'USERNAME',
        username: recentlyUsedLogin.username
      })
    } else if (input === storedPasswordTarget) {
      autofillValueIntoInput(input, recentlyUsedLogin.password)
      autofilledInputs.push({
        webInputType: 'PASSWORD',
        username: recentlyUsedLogin.username
      })
    }
  }

  return autofilledInputs
}
