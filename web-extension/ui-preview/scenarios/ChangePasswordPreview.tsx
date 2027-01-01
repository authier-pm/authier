import { useEffect, useState } from 'react'
import { EncryptedSecretType } from '@shared/generated/graphqlBaseTypes'
import {
  clearContentScriptVault,
  refreshInputWatch
} from '@src/content-script/contentScript'
import type { ILoginSecret } from '@src/util/useDeviceState'
import { setPreviewContentScriptState } from '../contentScriptTrpcMock'

const fieldClass =
  'w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-950 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20'

const savedLogins: ILoginSecret[] = [
  {
    id: 'preview-personal-login',
    kind: EncryptedSecretType.LOGIN_CREDENTIALS,
    encrypted: 'preview-cipher-personal',
    createdAt: '2026-06-01T00:00:00.000Z',
    lastUsedAt: '2026-12-20T09:00:00.000Z',
    loginCredentials: {
      username: 'personal@example.test',
      password: 'old-personal-password',
      url: 'http://127.0.0.1',
      label: 'Personal',
      iconUrl: null
    }
  },
  {
    id: 'preview-work-login',
    kind: EncryptedSecretType.LOGIN_CREDENTIALS,
    encrypted: 'preview-cipher-work',
    createdAt: '2026-06-02T00:00:00.000Z',
    lastUsedAt: '2026-12-19T14:30:00.000Z',
    loginCredentials: {
      username: 'work@example.test',
      password: 'old-work-password',
      url: 'http://127.0.0.1',
      label: 'Work Workspace',
      iconUrl: null
    }
  }
]

export function ChangePasswordPreview() {
  const params = new URLSearchParams(location.search)
  const step = params.get('step') ?? 'form'
  const isResetForm = params.has('reset')
  const keepUpdateError = params.has('update-error')
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')

  useEffect(() => {
    setPreviewContentScriptState({
      extensionDeviceReady: true,
      autofillEnabled: true,
      passwordCount: savedLogins.length,
      webInputs: [],
      secretsForHost: { loginCredentials: savedLogins, totpSecrets: [] }
    })
    void refreshInputWatch()
    return () => {
      setPreviewContentScriptState(null)
      clearContentScriptVault()
    }
  }, [])

  return (
    <main className="min-h-screen bg-slate-100 px-6 py-10 text-slate-950">
      <header className="mx-auto mb-6 flex max-w-xl items-center justify-between rounded-xl border border-slate-200 bg-white px-5 py-3 shadow-xs">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex size-7 items-center justify-center rounded-lg bg-slate-900 text-xs font-bold text-white">
            AC
          </span>
          <span className="text-sm font-semibold text-slate-900">
            Acme Cloud · Security settings
          </span>
        </div>
        <a
          className="text-xs font-medium text-slate-600 hover:text-slate-900"
          href="/logout"
          onClick={(event) => event.preventDefault()}
        >
          Log out
        </a>
      </header>

      {step === 'done' ? (
        <section className="mx-auto max-w-xl rounded-2xl border border-emerald-200 bg-white p-8 shadow-sm">
          <div className="inline-flex rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">
            Password updated
          </div>
          <h1 className="mt-3 text-2xl font-semibold text-slate-950">
            Your password has been changed
          </h1>
          <p className="mt-2 text-sm text-slate-600">
            All other active sessions were signed out. Confirm the Authier
            prompt to replace your stored password in place.
          </p>
          <a
            className="mt-6 inline-flex rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            href="/?scenario=change-password"
          >
            Back to security settings
          </a>
        </section>
      ) : (
        <form
          action="/"
          className="mx-auto grid max-w-xl gap-5 rounded-2xl border border-slate-200 bg-white p-8 shadow-sm"
          method="GET"
        >
          <input name="scenario" type="hidden" value="change-password" />
          <input name="step" type="hidden" value="done" />
          {isResetForm ? <input name="reset" type="hidden" value="1" /> : null}
          {keepUpdateError ? (
            <input name="update-error" type="hidden" value="1" />
          ) : null}

          <div>
            <h1 className="text-2xl font-semibold text-slate-950">
              {isResetForm ? 'Reset password' : 'Change password'}
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              {isResetForm
                ? 'Choose a new password for your account.'
                : 'Enter your current password and choose a new one.'}
            </p>
          </div>

          {isResetForm ? null : (
            <label className="grid gap-1.5 text-sm font-medium text-slate-800">
              Current password
              <input
                autoComplete="current-password"
                className={fieldClass}
                id="current-password"
                onChange={(event) =>
                  setCurrentPassword(event.currentTarget.value)
                }
                placeholder="Enter current password"
                type="password"
                value={currentPassword}
              />
            </label>
          )}

          <label className="grid gap-1.5 text-sm font-medium text-slate-800">
            New password
            <input
              autoComplete="new-password"
              className={fieldClass}
              id="new-password"
              onChange={(event) => setNewPassword(event.currentTarget.value)}
              placeholder="Choose a strong new password"
              type="password"
              value={newPassword}
            />
          </label>

          <label className="grid gap-1.5 text-sm font-medium text-slate-800">
            Confirm new password
            <input
              autoComplete="new-password"
              className={fieldClass}
              id="confirm-password"
              onChange={(event) =>
                setConfirmPassword(event.currentTarget.value)
              }
              placeholder="Re-enter your new password"
              type="password"
              value={confirmPassword}
            />
          </label>

          <div className="flex items-center justify-end gap-3 pt-1">
            <button
              className="rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800"
              type="submit"
            >
              Update password
            </button>
          </div>
        </form>
      )}
    </main>
  )
}
