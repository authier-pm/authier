import { invalidateContentVaultSession } from './contentVaultSession'
import {
  loginPrompt,
  removeSaveCredentialsForm,
  renderSaveCredentialsForm
} from './renderSaveCredentialsForm'

const { query, save } = vi.hoisted(() => ({
  query: vi.fn(),
  save: vi.fn().mockResolvedValue(undefined)
}))
vi.mock('./connectTRPC', () => ({
  trpc: {
    getCapturedInputEvents: { query },
    saveLoginCredentialsModalShown: { mutate: save }
  }
}))
vi.mock('./components/PromptPassword', () => ({ PromptPassword: () => null }))

afterEach(() => {
  invalidateContentVaultSession()
  removeSaveCredentialsForm()
  vi.clearAllMocks()
})

it('does not recreate a password prompt from a response received after locking', async () => {
  let resolve!: (value: { capturedInputEvents: [] }) => void
  query.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done
    })
  )
  const rendering = renderSaveCredentialsForm(
    'test@example.com',
    'saved-password'
  )
  invalidateContentVaultSession()
  removeSaveCredentialsForm()
  resolve({ capturedInputEvents: [] })
  await rendering
  expect(loginPrompt).toBeNull()
  expect(document.getElementById('authier-save-prompt')).toBeNull()
  expect(save).not.toHaveBeenCalled()
})

it('persists update metadata immediately when captured events are provided and skips re-persisting restored prompts', async () => {
  await renderSaveCredentialsForm('work@example.com', 'rotated-pass', [], {
    mode: 'update',
    matchedSecretId: 'secret-work',
    currentPassword: 'old-work-password',
    sourceUrl: 'https://accounts.example.com/settings/password',
    persist: true
  })

  expect(query).not.toHaveBeenCalled()
  expect(save).toHaveBeenCalledWith({
    username: 'work@example.com',
    password: 'rotated-pass',
    currentPassword: 'old-work-password',
    mode: 'update',
    matchedSecretId: 'secret-work',
    sourceUrl: 'https://accounts.example.com/settings/password',
    capturedInputEvents: []
  })

  save.mockClear()
  removeSaveCredentialsForm()

  await renderSaveCredentialsForm('work@example.com', 'rotated-pass', [], {
    mode: 'update',
    matchedSecretId: 'secret-work',
    sourceUrl: 'https://accounts.example.com/settings/password',
    persist: false
  })
  expect(save).not.toHaveBeenCalled()
  expect(document.getElementById('authier-save-prompt')).not.toBeNull()
})

it('updates an already open prompt when the password changes', async () => {
  await renderSaveCredentialsForm('work@example.com', 'first-pass', [], {
    mode: 'update',
    matchedSecretId: 'secret-work'
  })
  expect(save).toHaveBeenCalledTimes(1)

  // Identical payload does not re-persist.
  await renderSaveCredentialsForm('work@example.com', 'first-pass', [], {
    mode: 'update',
    matchedSecretId: 'secret-work'
  })
  expect(save).toHaveBeenCalledTimes(1)

  // Changed password updates the prompt and persists the new value.
  await renderSaveCredentialsForm('work@example.com', 'second-pass', [], {
    mode: 'update',
    matchedSecretId: 'secret-work'
  })
  expect(save).toHaveBeenCalledTimes(2)
  expect(save).toHaveBeenLastCalledWith(
    expect.objectContaining({ password: 'second-pass' })
  )
})
