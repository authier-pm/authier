/** @jsxImportSource preact */
import type { ComponentChildren } from 'preact'
import { useState } from 'preact/hooks'
import browser from 'webextension-polyfill'

import { ICapturedInput } from '../../background/backgroundPage'
import { trpc } from '../connectTRPC'
import {
  markSavePromptDismissed,
  notifyPromptCompleted
} from '../passwordCapture'
import {
  removeSaveCredentialsForm,
  type SaveCredentialsPromptCandidate
} from '../renderSaveCredentialsForm'
import type {
  CredentialMatchReason,
  CredentialPromptMode
} from '../matchExistingCredential'
import { authierOverlayBaseStyles } from './authierOverlayStyles'

const savePromptStyles = `
  ${authierOverlayBaseStyles}

  .authier-save-card {
    background: #111827;
    border: 1px solid #334155;
    border-radius: 18px;
    box-shadow: 0 20px 56px rgba(0, 0, 0, 0.44);
    color: #f8fafc;
    padding: 16px;
    position: fixed;
    right: 16px;
    top: 16px;
    width: min(392px, calc(100vw - 32px));
  }

  .authier-save-card__header {
    align-items: flex-start;
    display: flex;
    gap: 12px;
  }

  .authier-save-card__mark {
    align-items: center;
    background: #0f73ff;
    border-radius: 12px;
    display: flex;
    flex: 0 0 auto;
    height: 38px;
    object-fit: contain;
    padding: 7px;
    width: 38px;
  }

  .authier-save-card__title-group {
    flex: 1;
    min-width: 0;
  }

  .authier-save-card__title {
    color: #ffffff;
    font-size: 16px;
    font-weight: 700;
    line-height: 1.25;
    margin: 0;
  }

  .authier-save-card__subtitle {
    color: #94a3b8;
    font-size: 12px;
    margin: 3px 0 0;
  }

  .authier-save-card__credentials {
    background: #1e293b;
    border: 1px solid #334155;
    border-radius: 12px;
    margin-top: 14px;
    overflow: hidden;
  }

  .authier-save-card__row {
    align-items: center;
    display: grid;
    gap: 10px;
    grid-template-columns: 92px minmax(0, 1fr) auto;
    min-height: 42px;
    padding: 8px 10px;
  }

  .authier-save-card__row + .authier-save-card__row {
    border-top: 1px solid #334155;
  }

  .authier-save-card__label {
    color: #94a3b8;
    font-size: 12px;
    font-weight: 600;
    white-space: nowrap;
  }

  .authier-save-card__value {
    color: #f8fafc;
    font-size: 13px;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .authier-save-card__value--password {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas,
      monospace;
    letter-spacing: 0.04em;
  }

  .authier-save-card__select {
    appearance: auto;
    background: #0f172a;
    border: 1px solid #475569;
    border-radius: 8px;
    color: #f8fafc;
    cursor: pointer;
    font-family: inherit;
    font-size: 13px;
    font-weight: 600;
    grid-column: 2 / span 2;
    max-width: 100%;
    min-width: 0;
    padding: 5px 8px;
    width: 100%;
  }

  .authier-save-card__select:focus-visible {
    outline: 3px solid rgba(96, 165, 250, 0.45);
    outline-offset: 1px;
  }

  .authier-save-card__reveal {
    all: unset;
    border-radius: 8px;
    box-sizing: border-box;
    color: #60a5fa;
    cursor: pointer;
    font-size: 12px;
    font-weight: 700;
    padding: 5px 7px;
  }

  .authier-save-card__reveal:hover {
    background: #334155;
    color: #bfdbfe;
  }

  .authier-save-card__reveal:focus-visible {
    outline: 3px solid rgba(96, 165, 250, 0.45);
    outline-offset: 1px;
  }

  .authier-save-card__error {
    color: #fca5a5;
    font-size: 12px;
    margin: 10px 2px 0;
  }

  .authier-save-card__actions {
    align-items: center;
    display: flex;
    gap: 8px;
    justify-content: flex-end;
    margin-top: 14px;
  }

  .authier-save-card__actions--split {
    justify-content: space-between;
  }

  .authier-save-card__action-group {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
  }

  .authier-save-card__link-button {
    all: unset;
    border-radius: 8px;
    box-sizing: border-box;
    color: #94a3b8;
    cursor: pointer;
    font-size: 12px;
    font-weight: 600;
    padding: 6px 8px;
    white-space: nowrap;
  }

  .authier-save-card__link-button:hover:not(:disabled) {
    background: #1e293b;
    color: #e2e8f0;
  }

  .authier-save-card__link-button:focus-visible {
    outline: 3px solid rgba(96, 165, 250, 0.45);
    outline-offset: 1px;
  }

  .authier-save-card__link-button:disabled {
    cursor: default;
    opacity: 0.62;
  }

  @media (max-width: 420px) {
    .authier-save-card {
      left: 12px;
      right: 12px;
      top: 12px;
      width: auto;
    }

    .authier-save-card__actions {
      flex-wrap: wrap;
    }

    .authier-save-card__action-group {
      flex-wrap: wrap;
    }
  }
`

const formatCandidateLabel = (candidate: SaveCredentialsPromptCandidate) => {
  const normalizedLabel = candidate.label.trim()
  if (
    !normalizedLabel ||
    normalizedLabel === candidate.username ||
    normalizedLabel.startsWith(`${candidate.username} | `)
  ) {
    return candidate.username
  }
  return `${candidate.username} (${normalizedLabel})`
}

const getPromptSubtitle = (
  isUpdateMode: boolean,
  matchReason: CredentialMatchReason | undefined,
  candidateCount: number
) => {
  if (!isUpdateMode) {
    return 'Keep these credentials in your Authier vault.'
  }
  if (candidateCount > 1 && matchReason === 'host-candidates') {
    return 'Choose which saved login to update in your Authier vault.'
  }
  return 'Replace the saved password for this login in your Authier vault.'
}

const getErrorMessage = (error: unknown, fallback: string) => {
  if (error instanceof Error && error.message.trim()) {
    return error.message
  }
  return fallback
}

const CredentialRow = ({
  action,
  label,
  password,
  value
}: {
  action?: ComponentChildren
  label: string
  password?: boolean
  value: string
}) => (
  <div className="authier-save-card__row">
    <span className="authier-save-card__label">{label}</span>
    <span
      className={`authier-save-card__value${
        password ? ' authier-save-card__value--password' : ''
      }`}
      title={value}
    >
      {value}
    </span>
    {action ?? <span />}
  </div>
)

const AccountRow = ({
  isUpdateMode,
  usernameDisplay,
  candidateSecrets,
  selectedSecretId,
  onSelectSecret
}: {
  isUpdateMode: boolean
  usernameDisplay: string
  candidateSecrets: SaveCredentialsPromptCandidate[]
  selectedSecretId: string | null
  onSelectSecret: (secretId: string) => void
}) => {
  if (isUpdateMode && candidateSecrets.length > 1) {
    return (
      <div className="authier-save-card__row">
        <label
          className="authier-save-card__label"
          htmlFor="authier-account-select"
        >
          Account
        </label>
        <select
          aria-label="Account to update"
          className="authier-save-card__select"
          id="authier-account-select"
          onChange={(event) => onSelectSecret(event.currentTarget.value)}
          value={selectedSecretId ?? candidateSecrets[0].id}
        >
          {candidateSecrets.map((candidate) => (
            <option key={candidate.id} value={candidate.id}>
              {formatCandidateLabel(candidate)}
            </option>
          ))}
        </select>
      </div>
    )
  }

  return (
    <CredentialRow
      label={isUpdateMode ? 'Account' : 'Username'}
      value={usernameDisplay}
    />
  )
}

export interface PromptPasswordProps {
  username: string | null
  password: string
  mode?: CredentialPromptMode
  matchedSecretId?: string | null
  candidateSecrets?: SaveCredentialsPromptCandidate[]
  matchReason?: CredentialMatchReason
  sourceUrl?: string
  inputEvents: {
    capturedInputEvents: ICapturedInput[]
    inputsUrl: string
  }
}

/** A compact prompt for saving or updating credentials in Authier. */
export const PromptPassword = ({
  username,
  password,
  mode = 'create',
  matchedSecretId = null,
  candidateSecrets = [],
  matchReason,
  sourceUrl,
  inputEvents
}: PromptPasswordProps) => {
  const [isHidden, setIsHidden] = useState(true)
  const [busyAction, setBusyAction] = useState<
    'primary' | 'edit' | 'save-as-new' | null
  >(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [selectedSecretId, setSelectedSecretId] = useState<string | null>(
    matchedSecretId ?? candidateSecrets[0]?.id ?? null
  )

  const isUpdateMode = mode === 'update' && Boolean(selectedSecretId)
  const selectedCandidate = candidateSecrets.find(
    (candidate) => candidate.id === selectedSecretId
  )
  const resolvedUsername = selectedCandidate?.username ?? username
  const usernameDisplay = resolvedUsername ?? 'Not captured'
  const effectiveSourceUrl = sourceUrl ?? inputEvents.inputsUrl
  const isBusy = busyAction !== null

  const saveNewCredential = async (
    openInVault: boolean,
    action: 'primary' | 'edit' | 'save-as-new'
  ) => {
    setBusyAction(action)
    setErrorMessage(null)
    try {
      await trpc.addLoginCredentials.mutate({
        capturedInputEvents: inputEvents.capturedInputEvents,
        openInVault,
        username: isUpdateMode ? resolvedUsername : username,
        password,
        sourceUrl: effectiveSourceUrl
      })
      notifyPromptCompleted()
      removeSaveCredentialsForm()
    } catch (error) {
      setErrorMessage(
        getErrorMessage(error, 'Could not save this login. Please try again.')
      )
      setBusyAction(null)
    }
  }

  const updateExistingCredential = async (
    openInVault: boolean,
    action: 'primary' | 'edit'
  ) => {
    if (!selectedSecretId) return
    setBusyAction(action)
    setErrorMessage(null)
    try {
      await trpc.updateLoginCredentials.mutate({
        secretId: selectedSecretId,
        username: resolvedUsername,
        password,
        capturedInputEvents: inputEvents.capturedInputEvents,
        openInVault,
        sourceUrl: effectiveSourceUrl
      })
      notifyPromptCompleted()
      removeSaveCredentialsForm()
    } catch (error) {
      setErrorMessage(
        getErrorMessage(
          error,
          'Could not update this login. Please try again or save as new.'
        )
      )
      setBusyAction(null)
    }
  }

  const dismiss = async () => {
    markSavePromptDismissed(password)
    notifyPromptCompleted()
    removeSaveCredentialsForm()
    await trpc.hideLoginCredentialsModal.mutate()
  }

  const dialogLabel = isUpdateMode
    ? 'Update login in Authier'
    : 'Save login to Authier'
  const title = isUpdateMode ? 'Update password?' : 'Save this login?'
  const subtitle = getPromptSubtitle(
    isUpdateMode,
    matchReason,
    candidateSecrets.length
  )
  const passwordLabel = isUpdateMode ? 'New password' : 'Password'
  const primaryIdleLabel = isUpdateMode ? 'Update' : 'Save'
  const primaryBusyLabel = isUpdateMode ? 'Updating…' : 'Saving…'
  const primaryLabel =
    busyAction === 'primary' ? primaryBusyLabel : primaryIdleLabel

  return (
    <>
      <style>{savePromptStyles}</style>
      <section
        aria-label={dialogLabel}
        className="authier-save-card authier-surface"
        role="dialog"
      >
        <header className="authier-save-card__header">
          <img
            alt=""
            className="authier-save-card__mark"
            src={browser.runtime.getURL('icon-128.png')}
          />
          <div className="authier-save-card__title-group">
            <h2 className="authier-save-card__title">{title}</h2>
            <p className="authier-save-card__subtitle">{subtitle}</p>
          </div>
          <button
            aria-label={
              isUpdateMode
                ? 'Dismiss update password prompt'
                : 'Dismiss save login prompt'
            }
            className="authier-icon-button"
            onClick={dismiss}
            type="button"
          >
            ✕
          </button>
        </header>

        <div className="authier-save-card__credentials">
          <AccountRow
            candidateSecrets={candidateSecrets}
            isUpdateMode={isUpdateMode}
            onSelectSecret={(nextId) => {
              setSelectedSecretId(nextId)
              setErrorMessage(null)
            }}
            selectedSecretId={selectedSecretId}
            usernameDisplay={usernameDisplay}
          />
          <CredentialRow
            action={
              <button
                aria-label={isHidden ? 'Show password' : 'Hide password'}
                className="authier-save-card__reveal"
                onClick={() => setIsHidden((hidden) => !hidden)}
                type="button"
              >
                {isHidden ? 'Show' : 'Hide'}
              </button>
            }
            label={passwordLabel}
            password
            value={isHidden ? '•'.repeat(password.length) : password}
          />
        </div>

        {errorMessage ? (
          <p
            aria-live="polite"
            className="authier-save-card__error"
            role="alert"
          >
            {errorMessage}
          </p>
        ) : null}

        {isUpdateMode ? (
          <div className="authier-save-card__actions authier-save-card__actions--split">
            <button
              className="authier-save-card__link-button"
              disabled={isBusy}
              onClick={() => saveNewCredential(false, 'save-as-new')}
              type="button"
            >
              {busyAction === 'save-as-new' ? 'Saving…' : 'Save as new'}
            </button>
            <div className="authier-save-card__action-group">
              <button
                className="authier-button authier-button--secondary"
                disabled={isBusy}
                onClick={() => updateExistingCredential(true, 'edit')}
                type="button"
              >
                Update &amp; edit
              </button>
              <button
                className="authier-button authier-button--primary"
                disabled={isBusy}
                onClick={() => updateExistingCredential(false, 'primary')}
                type="button"
              >
                {primaryLabel}
              </button>
            </div>
          </div>
        ) : (
          <div className="authier-save-card__actions">
            <button
              className="authier-button authier-button--secondary"
              disabled={isBusy}
              onClick={() => saveNewCredential(true, 'edit')}
              type="button"
            >
              Save &amp; edit
            </button>
            <button
              className="authier-button authier-button--primary"
              disabled={isBusy}
              onClick={() => saveNewCredential(false, 'primary')}
              type="button"
            >
              {primaryLabel}
            </button>
          </div>
        )}
      </section>
    </>
  )
}
