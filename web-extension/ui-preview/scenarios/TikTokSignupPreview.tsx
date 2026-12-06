import { useEffect, useState } from 'react'
import {
  clearContentScriptVault,
  refreshInputWatch
} from '@src/content-script/contentScript'
import { setPreviewContentScriptState } from '../contentScriptTrpcMock'

const fieldClass =
  'w-full rounded-lg border border-slate-400 bg-white px-3 py-2.5 text-base font-normal text-slate-950'

export function TikTokSignupPreview() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const nativeSubmit = new URLSearchParams(location.search).has('native-submit')

  useEffect(() => {
    setPreviewContentScriptState({
      extensionDeviceReady: true,
      autofillEnabled: true,
      passwordCount: 0,
      webInputs: [],
      secretsForHost: { loginCredentials: [], totpSecrets: [] }
    })
    void refreshInputWatch()
    return () => {
      setPreviewContentScriptState(null)
      clearContentScriptVault()
    }
  }, [])

  return (
    <main className="min-h-screen bg-slate-100 px-6 py-12 text-slate-950">
      <form
        className="mx-auto grid max-w-md gap-5 rounded-2xl border border-slate-200 bg-white p-8 shadow-sm"
        onSubmit={(event) => event.preventDefault()}
      >
        <h1 className="text-2xl font-semibold">TikTok Ads signup preview</h1>
        <label className="grid gap-2 text-sm font-medium">
          Email address
          <input
            className={fieldClass}
            name="email"
            onChange={(event) => setEmail(event.currentTarget.value)}
            placeholder="Please enter your email address."
            type="text"
            value={email}
          />
        </label>
        <label className="grid gap-2 text-sm font-medium">
          Password
          <input
            autoComplete="new-password"
            className={`${fieldClass} font-mono`}
            name="password"
            onChange={(event) => setPassword(event.currentTarget.value)}
            placeholder="Your password must be 6-20 characters"
            type="text"
            value={password}
          />
        </label>
        <button
          className="rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white disabled:bg-slate-200 disabled:text-slate-600"
          disabled={!email || !password}
          type={nativeSubmit ? 'submit' : 'button'}
        >
          Sign up
        </button>
      </form>
    </main>
  )
}
