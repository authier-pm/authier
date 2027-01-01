import recoverySetupScreenshot from '../../../docs/screenshots/android-recovery-setup.png'
import recoveryEmailsScreenshot from '../../../docs/screenshots/android-recovery-emails.png'
import createPasswordScreenshot from '../../../docs/screenshots/android-autofill-create.png'
import webAutofillScreenshot from '../../../docs/screenshots/android-autofill-web.png'
import unlockSettingsScreenshot from '../../../docs/screenshots/android-unlock-settings.png'
import fingerprintScreenshot from '../../../docs/screenshots/android-fingerprint-unlock.png'
import smsRelayScreenshot from '../../../docs/screenshots/android-sms-relay-settings.png'
import smsDisclosureScreenshot from '../../../docs/screenshots/android-sms-disclosure.png'
import demoVaultScreenshot from '../../../docs/screenshots/androidDemoVault.png'
import smsPairingScreenshot from '../../../docs/screenshots/androidSmsPairing.png'
import smsModelDownloadScreenshot from '../../../docs/screenshots/android-sms-model-download.png'
import automaticFingerprintScreenshot from '../../../docs/screenshots/android-fingerprint-auto-prompt.png'
import passwordFallbackScreenshot from '../../../docs/screenshots/android-fingerprint-password-fallback.png'
import errorScreenshot from '../../../docs/screenshots/android-api-error.png'
import vaultScreenshot from '../../../docs/screenshots/android-vault.png'
import totpScreenshot from '../../../docs/screenshots/android-totp.png'
import totpCameraEntryScreenshot from '../../../docs/screenshots/android-totp-camera-entry.png'
import totpCameraReviewScreenshot from '../../../docs/screenshots/android-totp-camera-review.png'
import autofillScreenshot from '../../../docs/screenshots/android-autofill.png'
import associationScreenshot from '../../../docs/screenshots/android-autofill-association.png'
import masterDevicesScreenshot from '../../../docs/screenshots/android-devices-master.png'
import transferMasterScreenshot from '../../../docs/screenshots/android-devices-transfer.png'
import memberDevicesScreenshot from '../../../docs/screenshots/android-devices-member.png'
import deviceHistoryScreenshot from '../../../docs/screenshots/android-devices-history.png'
import deviceSortOptionsScreenshot from '../../../docs/screenshots/android-devices-sort-options.png'
import devicesAddedScreenshot from '../../../docs/screenshots/android-devices-added.png'
import autofillEnabledScreenshot from '../../../docs/screenshots/android-autofill-settings-enabled.png'
import autofillDisabledScreenshot from '../../../docs/screenshots/android-autofill-settings-disabled.png'
import passkeysScreenshot from '../../../docs/screenshots/androidPasskeys.png'
import passkeyCreationScreenshot from '../../../docs/screenshots/androidPasskeyCreation.png'
import passkeySignInScreenshot from '../../../docs/screenshots/androidPasskeySignIn.png'

// Compose runs in Android, so this scenario displays captures from the actual
// debug app instead of maintaining a second implementation of its UI in React.
const screens = [
  {
    title: 'Demo sign-in',
    image: demoVaultScreenshot,
    description:
      'Open a separate online vault with sample data. The phone needs no email confirmation or trusted device to get started.'
  },
  {
    title: 'Pair a browser',
    image: smsPairingScreenshot,
    description:
      'Use the unique address shown in Devices and the same test password in the extension. Approve the browser on the phone.'
  },
  {
    title: 'SMS codes to browsers',
    image: smsRelayScreenshot,
    description:
      'After the encrypted transfer succeeds, the sender appears on the phone. Open From your phone in the extension to copy the code.'
  },
  {
    title: 'Synced passkeys',
    image: passkeysScreenshot,
    description:
      'The native Passkeys tab lists the same encrypted credentials as the browser extension. Open an item to rename or delete it.'
  },
  {
    title: 'Create a passkey',
    image: passkeyCreationScreenshot,
    description:
      'After fingerprint or master-password verification, explicitly save the passkey. Registration waits for encrypted server persistence.'
  },
  {
    title: 'Sign in with a passkey',
    image: passkeySignInScreenshot,
    description:
      'Android 14+ can use an existing extension passkey after vault sync. An unlocked vault goes straight to account selection without another password prompt. Account cards show the website favicon alongside the account and domain.'
  },
  {
    title: 'Autofill set up',
    image: autofillEnabledScreenshot,
    description:
      'A green check confirms Android has selected Authier as its autofill service. Returning from Android settings refreshes the status automatically.'
  },
  {
    title: 'Autofill not set up',
    image: autofillDisabledScreenshot,
    description:
      'When Authier is not selected, settings show Not set up and the setup action. Canceling setup or selecting another provider leaves this status unchanged.'
  },
  {
    title: 'Recovery setup',
    image: recoverySetupScreenshot,
    description:
      'Android signup asks for a recovery policy before account creation: one other device approval and 48 hours by default, with the same bounds as extension and web signup.'
  },
  {
    title: 'Recovery notification emails',
    image: recoveryEmailsScreenshot,
    description:
      'Add multiple notification addresses before creating the account. The selected JSON configuration is sent with registration.'
  },
  {
    title: 'Create a password',
    image: createPasswordScreenshot,
    description:
      'Review or regenerate a strong password, then save it encrypted before filling the new-password and confirmation fields.'
  },
  {
    title: 'Website autofill',
    image: webAutofillScreenshot,
    description:
      'Match saved logins by exact HTTPS origin in the default browser or a verified embedded web form.'
  },
  {
    title: 'Device sync history',
    image: deviceHistoryScreenshot,
    description:
      'Each device shows its last sync and added date in the phone’s local time. The default order shows the most recently synced devices first.'
  },
  {
    title: 'Device sorting options',
    image: deviceSortOptionsScreenshot,
    description:
      'Choose newest or oldest first for either Last synced or Added. Devices that have never synced stay last when sorting by sync time.'
  },
  {
    title: 'Devices sorted by added date',
    image: devicesAddedScreenshot,
    description:
      'Sorting by Added puts the newest device first even if it has never synced. Changing the order preserves each device’s management actions.'
  },
  {
    title: 'Master device',
    image: masterDevicesScreenshot,
    description:
      'The current master is labeled. Only that device offers actions to transfer the role to another connected device.'
  },
  {
    title: 'Confirm master transfer',
    image: transferMasterScreenshot,
    description:
      'Review which device will take over and confirm before relinquishing the master role.'
  },
  {
    title: 'After master transfer',
    image: memberDevicesScreenshot,
    description:
      'The badge moves to the new master and transfer controls disappear from the former master.'
  },
  {
    title: 'Unlock settings',
    image: unlockSettingsScreenshot,
    description:
      'Choose an idle timeout up to one day that survives backgrounding and app restarts, and enable fingerprint unlock.'
  },
  {
    title: 'SMS prominent disclosure',
    image: smsDisclosureScreenshot,
    description:
      'Before requesting the Android RECEIVE_SMS permission, Authier displays a prominent disclosure explaining how verification codes are extracted locally and relayed end-to-end encrypted.'
  },
  {
    title: 'Additional SMS languages',
    image: smsModelDownloadScreenshot,
    description:
      'Enabling SMS relay downloads language support once. Existing templates keep working during downloads and retries; extraction stays on the phone.'
  },
  {
    title: 'Automatic fingerprint prompt',
    image: automaticFingerprintScreenshot,
    description:
      'Opening a locked vault starts Android biometric authentication automatically. Choose Use master password or dismiss the prompt to enter your password.'
  },
  {
    title: 'Master password fallback',
    image: passwordFallbackScreenshot,
    description:
      'Dismissing fingerprint authentication leaves the password form ready, without reopening the prompt or showing an error. The fingerprint button remains available to retry.'
  },
  {
    title: 'Fingerprint unlock',
    image: fingerprintScreenshot,
    description:
      'Use Android biometrics after your timeout expires, with the master password available as a fallback.'
  },
  {
    title: 'Server response',
    image: errorScreenshot,
    description:
      'Tap a failed request banner to inspect the returned status, endpoint, request ID and payload.'
  },
  {
    title: 'Passwords',
    image: vaultScreenshot,
    description:
      'The demo includes a sample password and a 2FA entry. Tap Cross-device SMS code sync to open Devices.'
  },
  {
    title: 'Authenticator',
    image: totpScreenshot,
    description:
      'TOTP codes generated locally on Android, with lazy-loaded website icons.'
  },
  {
    title: 'Scan a setup code',
    image: totpCameraEntryScreenshot,
    description:
      'Add a 2FA account with the Android camera, with manual setup keys available as a fallback.'
  },
  {
    title: 'Review scanned account',
    image: totpCameraReviewScreenshot,
    description:
      'An actual emulator camera scan fills the account and code settings. Review before saving to the encrypted vault.'
  },
  {
    title: 'Autofill',
    image: autofillScreenshot,
    description:
      'Search saved logins directly from another app’s autofill request.'
  },
  {
    title: 'Link a login',
    image: associationScreenshot,
    description:
      'Confirm the target app before saving its association and filling.'
  }
]

export const AndroidVaultPreview = () => (
  <main
    style={{
      minHeight: '100vh',
      background: '#101513',
      color: '#e6eee9',
      padding: '40px',
      fontFamily: 'system-ui, sans-serif'
    }}
  >
    <div style={{ maxWidth: 1100, margin: '0 auto' }}>
      <p
        style={{
          color: '#8dccad',
          textTransform: 'uppercase',
          letterSpacing: '.16em',
          fontSize: 12
        }}
      >
        Authier / native Android
      </p>
      <h1 style={{ fontSize: 32, margin: '12px 0' }}>
        Your vault, on Android.
      </h1>
      <p style={{ color: '#a5b7ac', maxWidth: 640, lineHeight: 1.6 }}>
        Actual Jetpack Compose screens captured in the Android emulator. These
        preview accounts contain only sample data.
      </p>
      <div
        style={{ display: 'flex', flexWrap: 'wrap', gap: 32, marginTop: 32 }}
      >
        {screens.map((screen) => (
          <figure key={screen.title} style={{ margin: 0, width: 340 }}>
            <img
              src={screen.image}
              alt={`Authier Android ${screen.title} screen`}
              style={{
                width: '100%',
                display: 'block',
                borderRadius: 20,
                border: '1px solid #34473c'
              }}
            />
            <figcaption style={{ marginTop: 16 }}>
              <strong>{screen.title}</strong>
              <p style={{ color: '#a5b7ac', fontSize: 14, lineHeight: 1.5 }}>
                {screen.description}
              </p>
            </figcaption>
          </figure>
        ))}
      </div>
    </div>
  </main>
)
