import { ApolloClient, ApolloLink, InMemoryCache } from '@apollo/client'
import { ApolloProvider } from '@apollo/client/react'
import { setupI18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { useContext, useEffect, useState } from 'react'
import { EncryptedSecretType } from '@shared/generated/graphqlBaseTypes'
import {
  clearContentScriptVault,
  refreshInputWatch
} from '@src/content-script/contentScript'
import { messages } from '@src/locale/en/messages'
import { Home } from '@src/pages/Home'
import type { ITOTPSecret } from '@src/util/useDeviceState'
import {
  dispatchPreviewRuntimeMessage,
  setPreviewMessageHandler
} from '../browserMock'
import { setPreviewContentScriptState } from '../contentScriptTrpcMock'
import { DeviceStateContext } from '../deviceStateProvider'

const i18n = setupI18n({ locale: 'en', messages: { en: messages } })
const npmUrl = 'https://www.npmjs.com/login'
const totps: ITOTPSecret[] = [
  {
    id: 'npm-totp-preview',
    kind: EncryptedSecretType.TOTP,
    encrypted: '',
    createdAt: '2026-01-01T00:00:00Z',
    totp: {
      label: 'npm:demo',
      secret: 'JBSWY3DPEHPK3PXP',
      digits: 6,
      period: 30,
      url: npmUrl,
      iconUrl: new URL('../fixtures/exampleFavicon.svg', import.meta.url).href
    }
  }
]

function AuthierPopup() {
  const defaults = useContext(DeviceStateContext)
  const [client] = useState(
    () =>
      new ApolloClient({ cache: new InMemoryCache(), link: ApolloLink.empty() })
  )

  return (
    <aside
      aria-label="Authier popup"
      className="rounded-2xl border border-[color:var(--color-border)] bg-[color:var(--color-background)] p-3 text-[color:var(--color-foreground)] shadow-lg"
    >
      <I18nProvider i18n={i18n}>
        <ApolloProvider client={client}>
          <DeviceStateContext.Provider
            value={{
              ...defaults,
              currentURL: npmUrl,
              deviceState: { ...defaults.deviceState, secrets: totps },
              TOTPSecrets: totps,
              searchSecrets: (search) =>
                totps.filter((item) => item.totp.label.includes(search))
            }}
          >
            <Home />
          </DeviceStateContext.Provider>
        </ApolloProvider>
      </I18nProvider>
    </aside>
  )
}

export function NpmTotpPreview() {
  const [code, setCode] = useState('')
  const [submitted, setSubmitted] = useState(false)

  useEffect(() => {
    setPreviewContentScriptState({
      extensionDeviceReady: true,
      autofillEnabled: false,
      passwordCount: 0,
      webInputs: [],
      secretsForHost: { loginCredentials: [], totpSecrets: totps }
    })
    setPreviewMessageHandler(async (message) => {
      dispatchPreviewRuntimeMessage(message)
    })
    void refreshInputWatch()
    return () => {
      setPreviewMessageHandler(undefined)
      setPreviewContentScriptState(null)
      clearContentScriptVault()
    }
  }, [])

  return (
    <main className="min-h-screen bg-slate-100 px-6 py-16 text-slate-900">
      <div className="mx-auto grid max-w-4xl items-start gap-8 md:grid-cols-[1fr_350px]">
        <form
          className="grid gap-5 rounded-2xl border border-slate-200 bg-white p-8 shadow-sm"
          onSubmit={(event) => {
            event.preventDefault()
            setSubmitted(true)
          }}
        >
          <header>
            <p className="text-sm font-bold text-red-700">
              npm sign-in preview
            </p>
            <h1 className="mt-2 text-3xl font-bold">
              Two-factor authentication
            </h1>
            <p className="mt-2 text-slate-600">
              Enter the six-digit code from your authenticator.
            </p>
          </header>
          <label className="grid gap-2 font-semibold" htmlFor="npm-otp">
            One-time password
            <input
              autoComplete="one-time-code"
              className="rounded-lg border border-slate-400 bg-white px-4 py-2 font-mono text-lg tracking-widest focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-700"
              id="npm-otp"
              inputMode="numeric"
              maxLength={6}
              name="otp"
              required
              type="text"
              value={code}
              onChange={(event) => setCode(event.currentTarget.value)}
            />
          </label>
          <button
            className="rounded-lg bg-slate-900 px-4 py-2 font-semibold text-white"
            type="submit"
          >
            Sign in
          </button>
          <p role="status" className="sr-only">
            {submitted ? 'Preview form submitted' : ''}
          </p>
        </form>
        <AuthierPopup />
      </div>
    </main>
  )
}
