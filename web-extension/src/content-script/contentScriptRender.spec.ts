import { recordInputs, stopRecordingInputs } from './contentScriptRender'
import type { IInputRecord } from './DOMEventsRecorder'

const { addInputEvent, save } = vi.hoisted(() => ({
  addInputEvent: vi.fn<(event: IInputRecord) => void>(),
  save: vi.fn().mockResolvedValue(undefined)
}))
vi.mock('./contentScript', () => ({
  domRecorder: { addInputEvent, toJSON: () => [] },
  getWebInputKind: vi.fn()
}))
vi.mock('./connectTRPC', () => ({
  trpc: { saveCapturedInputEvents: { mutate: save } }
}))
vi.mock('./renderToast', () => ({ renderToast: vi.fn(), recordDiv: null }))
vi.mock('./renderItemPopup', () => ({ renderItemPopup: vi.fn() }))
vi.mock('./renderLoginCredOption', () => ({}))
vi.mock('./renderSaveCredentialsForm', () => ({}))

afterEach(() => {
  stopRecordingInputs()
  document.body.replaceChildren()
  vi.clearAllMocks()
})

it('saves after two text or password clicks, ignoring other targets', () => {
  const text = document.createElement('input')
  const password = document.createElement('input')
  password.type = 'password'
  const email = document.createElement('input')
  email.type = 'email'
  const div = Object.assign(document.createElement('div'), { type: 'text' })
  document.body.append(text, div, email, password)

  recordInputs(
    new KeyboardEvent('keydown', { key: 'q', ctrlKey: true, shiftKey: true })
  )
  text.click()
  div.click()
  email.click()

  expect(addInputEvent).toHaveBeenCalledTimes(1)
  expect(addInputEvent.mock.calls[0][0].element).toBe(text)
  expect(save).not.toHaveBeenCalled()

  password.click()

  expect(addInputEvent).toHaveBeenCalledTimes(2)
  expect(addInputEvent.mock.calls[1][0].element).toBe(password)
  expect(save).toHaveBeenCalledTimes(1)
})
