import { AndroidNotificationsPreview } from './scenarios/AndroidNotificationsPreview'
import {
  MasterDeviceRecoveryPreview,
  MasterDeviceResetProgressPreview
} from './scenarios/MasterDeviceRecoveryPreview'
import { RememberedSessionPreview } from './scenarios/RememberedSessionPreview'
import { type ComponentType } from 'react'
import ReactDOM from 'react-dom/client'
import '@src/index.css'
import { AutofillControlsPreview } from './scenarios/AutofillControlsPreview'
import { AndroidVaultPreview } from './scenarios/AndroidVaultPreview'
import { AndroidIconPreview } from './scenarios/AndroidIconPreview'
import {
  AndroidLandingPreview,
  AndroidBlogPreview,
  AndroidUpdatesPreview,
  SeptemberReleaseBlogPreview,
  OctoberReleaseBlogPreview,
  HackingPrizeBlogPreview
} from './scenarios/AndroidUpdatesPreview'
import { BitfinexTotpPreview } from './scenarios/BitfinexTotpPreview'
import { NpmTotpPreview } from './scenarios/NpmTotpPreview'
import { KostkohratkyPasswordPreview } from './scenarios/KostkohratkyPasswordPreview'
import { GooglePasswordPreview } from './scenarios/GooglePasswordPreview'
import { TikTokSignupPreview } from './scenarios/TikTokSignupPreview'
import { ChangePasswordPreview } from './scenarios/ChangePasswordPreview'

import { PasskeyApprovalPreview } from './scenarios/PasskeyApprovalPreview'
import { PasskeyCreationSettingsPreview } from './scenarios/PasskeyCreationSettingsPreview'
import { PasskeyDeviceDefaultsPreview } from './scenarios/PasskeyDeviceDefaultsPreview'
import {
  PasskeySidebarPreview,
  PasskeyVaultPreview
} from './scenarios/PasskeyVaultPreview'
import { PasskeyPopupPreview } from './scenarios/PasskeyPopupPreview'
import { EmailVerificationCodesPreview } from './scenarios/EmailVerificationCodesPreview'
import { InlineVerificationCodesPreview } from './scenarios/InlineVerificationCodesPreview'
import { SmsVerificationCodesPreview } from './scenarios/SmsVerificationCodesPreview'
import { NewDevicePolicyPreview } from './scenarios/NewDevicePolicyPreview'
import { TotpLabelsPreview } from './scenarios/TotpLabelsPreview'
import { VaultScrollingPreview } from './scenarios/VaultScrollingPreview'
import { ClockSkewPreview } from './scenarios/ClockSkewPreview'
import { AddItemPreview } from './scenarios/AddItemPreview'
import { CredentialEditPreview } from './scenarios/CredentialEditPreview'
import { SignupPreview } from './scenarios/SignupPreview'

const DEFAULT_SCENARIO = 'autofill-controls'
const scenarios: Record<string, ComponentType> = {
  [DEFAULT_SCENARIO]: AutofillControlsPreview,
  'add-item': AddItemPreview,
  'credential-edit': CredentialEditPreview,
  signup: SignupPreview,
  'new-device-policy': NewDevicePolicyPreview,
  'master-device-recovery': MasterDeviceRecoveryPreview,
  'master-device-reset-progress': MasterDeviceResetProgressPreview,
  'remembered-session': RememberedSessionPreview,
  'passkey-vault': PasskeyVaultPreview,
  'passkey-sidebar': PasskeySidebarPreview,
  'passkey-popup': PasskeyPopupPreview,
  'passkey-approval': PasskeyApprovalPreview,
  'passkey-creation-settings': PasskeyCreationSettingsPreview,
  'passkey-device-defaults': PasskeyDeviceDefaultsPreview,
  'email-verification-codes': EmailVerificationCodesPreview,
  'inline-verification-codes': InlineVerificationCodesPreview,
  'sms-verification-codes': SmsVerificationCodesPreview,
  'android-vault': AndroidVaultPreview,
  'android-notifications': AndroidNotificationsPreview,
  'android-icon': AndroidIconPreview,
  'android-updates': AndroidUpdatesPreview,
  'android-blog': AndroidBlogPreview,
  'september-release-blog': SeptemberReleaseBlogPreview,
  'october-release-blog': OctoberReleaseBlogPreview,
  'hacking-prize-blog': HackingPrizeBlogPreview,
  'android-landing': AndroidLandingPreview,
  'bitfinex-totp': BitfinexTotpPreview,
  'npm-totp': NpmTotpPreview,
  'totp-labels': TotpLabelsPreview,
  'vault-scrolling': VaultScrollingPreview,
  'clock-skew': ClockSkewPreview,
  'kostkohratky-password': KostkohratkyPasswordPreview,
  'google-password': GooglePasswordPreview,
  'tiktok-signup': TikTokSignupPreview,
  'change-password': ChangePasswordPreview
}
const requestedScenario =
  new URLSearchParams(window.location.search).get('scenario') ??
  DEFAULT_SCENARIO
const Scenario = scenarios[requestedScenario]

if (!Scenario) {
  throw new Error(`Unknown UI preview scenario: ${requestedScenario}`)
}

document.body.classList.toggle(
  'extension-popup',
  !requestedScenario.startsWith('master-device-') &&
    requestedScenario !== 'new-device-policy' &&
    requestedScenario !== 'add-item' &&
    requestedScenario !== 'credential-edit' &&
    requestedScenario !== 'signup' &&
    !requestedScenario.startsWith('android-') &&
    requestedScenario !== 'bitfinex-totp' &&
    requestedScenario !== 'npm-totp' &&
    requestedScenario !== 'totp-labels' &&
    requestedScenario !== 'vault-scrolling' &&
    requestedScenario !== 'clock-skew' &&
    requestedScenario !== 'kostkohratky-password' &&
    requestedScenario !== 'google-password' &&
    requestedScenario !== 'tiktok-signup' &&
    requestedScenario !== 'change-password' &&
    requestedScenario !== 'email-verification-codes' &&
    requestedScenario !== 'inline-verification-codes' &&
    requestedScenario !== 'sms-verification-codes' &&
    !requestedScenario.endsWith('-blog') &&
    (!requestedScenario.startsWith('passkey-') ||
      requestedScenario === 'passkey-popup')
)

ReactDOM.createRoot(document.getElementById('ui-preview')!).render(<Scenario />)
