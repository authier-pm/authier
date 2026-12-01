import {
  findSegmentedOtpInputs,
  findSingleOtpInput,
  pickWholeCodeEntryBox
} from './findOtpInputs'
import { isElementVisibleInViewport } from './isElementInViewport'
import { wait } from './wait'
import { contentVaultSignal } from './contentVaultSession'

const detectedOtpInputTypes = ['text', 'tel', 'number']
const editableOtpInputTypes = [
  ...detectedOtpInputTypes,
  'password',
  'search',
  'email',
  'url'
]

/** Write once: synthetic keystrokes also reach document-level OTP handlers. */
const writeOtpValue = (
  input: HTMLInputElement,
  value: string,
  dispatchedEvents: Set<Event>
) => {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value'
  )?.set
  if (!setter || !isElementVisibleInViewport(input)) {
    return false
  }

  input.focus()
  setter.call(input, value)
  for (const event of [
    new InputEvent('input', {
      bubbles: true,
      composed: true,
      data: value,
      inputType: 'insertReplacementText'
    }),
    new Event('change', { bubbles: true })
  ]) {
    dispatchedEvents.add(event)
    input.dispatchEvent(event)
  }
  return true
}

export const fillSingleOtpInput = async (
  input: HTMLInputElement,
  code: string,
  dispatchedEvents: Set<Event>,
  signal: AbortSignal
) => {
  if (
    signal.aborted ||
    !editableOtpInputTypes.includes(input.type) ||
    input.matches(':disabled') ||
    input.readOnly ||
    (input.maxLength !== -1 && input.maxLength < code.length)
  ) {
    return false
  }
  if (!writeOtpValue(input, code, dispatchedEvents)) return false

  await wait(50)
  return !signal.aborted && input.isConnected && input.value === code
}

const pasteOtpCode = (
  input: HTMLInputElement,
  code: string,
  dispatchedEvents: Set<Event>
) => {
  if (
    typeof DataTransfer === 'undefined' ||
    typeof ClipboardEvent === 'undefined'
  ) {
    return false
  }

  const clipboardData = new DataTransfer()
  clipboardData.setData('text/plain', code)
  const event = new ClipboardEvent('paste', {
    clipboardData,
    bubbles: true,
    cancelable: true,
    composed: true
  })
  input.focus()
  dispatchedEvents.add(event)
  input.dispatchEvent(event)
  return event.defaultPrevented
}

/** Returns only inputs verified to contain the exact code after the page renders. */
export const fillOtpInputs = async (
  inputs: HTMLInputElement[],
  code: string,
  dispatchedEvents: Set<Event>,
  knownInput?: HTMLInputElement,
  signal = contentVaultSignal()
): Promise<HTMLInputElement[] | null> => {
  if (signal.aborted) return null
  const segmented = findSegmentedOtpInputs(inputs, code.length)
  if (!segmented) {
    const input = findSingleOtpInput(inputs, code.length)?.input ?? knownInput
    if (
      !input ||
      !inputs.includes(input) ||
      !detectedOtpInputTypes.includes(input.type)
    )
      return null
    const filled = await fillSingleOtpInput(
      input,
      code,
      dispatchedEvents,
      signal
    )
    return filled ? [input] : null
  }

  const boxes = segmented.inputs
  if (!boxes.every(isElementVisibleInViewport)) return null
  const hasExactCode = () =>
    boxes.every((box, index) => box.isConnected && box.value === code[index])

  const entryBox = pickWholeCodeEntryBox(boxes, code.length)
  if (entryBox) {
    writeOtpValue(entryBox, code, dispatchedEvents)
    await wait(50)
    if (signal.aborted) return null
    if (hasExactCode()) return boxes
  }

  // Bitfinex consumes paste on document and updates controlled boxes later.
  // Yield a task, not just a microtask, before considering a fallback. If the
  // page consumed the paste, never send a second input sequence into its state.
  const pasteHandled = pasteOtpCode(boxes[0], code, dispatchedEvents)
  await wait(50)
  if (signal.aborted) return null
  if (hasExactCode()) return boxes
  if (pasteHandled) return null

  for (const [index, box] of boxes.entries()) {
    if (signal.aborted) return null
    writeOtpValue(box, code[index], dispatchedEvents)
    await wait(0)
  }
  await wait(50)
  if (signal.aborted) return null
  return hasExactCode() ? boxes : null
}
