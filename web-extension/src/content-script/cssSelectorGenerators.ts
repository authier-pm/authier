export const generateQuerySelectorForOrphanedElement = (
  el: HTMLInputElement | HTMLFormElement
) => {
  if (el.tagName.toLowerCase() === 'html') return 'HTML'
  let selector = el.tagName

  if (el.name) {
    selector += `[name="${el.name}"]`
  }

  if (el.className) {
    selector += `[class="${el.className}"]`
  }

  if (el.type) {
    selector += `[type="${el.type}"]`
  }

  if (el.autocomplete) {
    selector += `[autocomplete="${el.autocomplete}"]`
  }

  if (!el.className && !el.name) {
    if (el.placeholder) {
      selector += `[placeholder="${el.placeholder}"]`
    }

    if (el.title) {
      selector += `[title="${el.title}"]`
    }

    if (el.value && el.value.length > 0) {
      selector += `[value="${el.value}"]`
    }
  }

  return selector
}

export interface ICSSSelectorDomOrdinal {
  css: string
  domOrdinal: number
}

const escapeAttributeValue = (value: string) =>
  value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')

/**
 * very important
 *
 */
export function getCssSelectorForInput(
  element: HTMLInputElement | HTMLFormElement
): ICSSSelectorDomOrdinal {
  // we don't want to use id attribute as it can be dynamically generated, for example okta does it for their login forms
  let proposedSelector = element.tagName.toLowerCase()
  const nameAttr = element.getAttribute('name')
  if (nameAttr) {
    proposedSelector += `[name="${escapeAttributeValue(nameAttr)}"]`
  }
  const classAttr = element.getAttribute('class')
  if (classAttr) {
    proposedSelector += `[class="${escapeAttributeValue(classAttr)}"]`
  }
  const autocompleteAttr = element.getAttribute('autocomplete')
  if (autocompleteAttr) {
    proposedSelector += `[autocomplete="${escapeAttributeValue(autocompleteAttr)}"]`
  }

  const inputsForProposedSelector = document.querySelectorAll(proposedSelector)
  if (inputsForProposedSelector.length === 1) {
    return { css: proposedSelector, domOrdinal: 0 }
  } else {
    for (let index = 0; index < inputsForProposedSelector.length; index++) {
      const foundElement = inputsForProposedSelector[index]
      if (foundElement === element) {
        return { css: proposedSelector, domOrdinal: index }
      }
    }
    throw new Error('failed to resolve a CSS selector')
  }
}

export function getSelectorForElement(
  target: HTMLInputElement | HTMLFormElement
): ICSSSelectorDomOrdinal {
  let selector: ICSSSelectorDomOrdinal
  if (document.body.contains(target)) {
    const autocompleteAttr = target.getAttribute('autocomplete')
    if (autocompleteAttr && autocompleteAttr !== 'off') {
      const autocompleteSelector = `[autocomplete="${escapeAttributeValue(autocompleteAttr)}"]`
      if (document.body.querySelectorAll(autocompleteSelector).length === 1) {
        return { css: autocompleteSelector, domOrdinal: 0 } // if the input has autocomplete, we always honor that. There are websites that generate ids for elements randomly
      }
    }

    selector = getCssSelectorForInput(target)
  } else {
    // this input is not in DOM anymore--it was probably removed as part of the login flow(multi step login flow)
    selector = {
      css: generateQuerySelectorForOrphanedElement(target),
      domOrdinal: 0
    } // we fallback to generating selector from the orphaned element
  }

  return selector
}
