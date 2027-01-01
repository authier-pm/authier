# Authier for Android

A native Kotlin and Jetpack Compose client for Authier. This is the current mobile client; the legacy React Native project has been removed.

## Install and stay up to date

Use **[Set up with Obtainium](https://www.authier.pm/download#android)** for automatic
updates from our signed GitHub Releases. Install Obtainium, open the setup link
again, confirm the Authier configuration, then install Authier through Obtainium.
Keep background updates enabled. Eligible updates install automatically on Android
12+; older Android versions receive an update notification requiring confirmation.
Checks run periodically, so publication does not instantly update every phone.

Already installed the signed APK? Install/update it in place through Obtainium to
let Obtainium handle subsequent updates. **Do not uninstall Authier**: uninstalling
clears the local vault. The configuration selects only native Android release APKs,
excludes prereleases and extension releases, and needs no GitHub account or token.

## Build and run

The launcher icons in `app/src/main/res/mipmap-*` contain the original golden-key
artwork at all five Android densities, including the round variants. Obtainium displays the installed APK's launcher
icon, so icon changes take effect when the updated APK is installed.

Install JDK 17 and Android SDK 36 with build tools 35.0.0, NDK 27.1.12297006 and CMake 3.22.1. The first build downloads SHA-256-pinned SentencePiece 0.2.0 sources for the small native SMS tokenizer; Gradle installs missing NDK/CMake packages when SDK licenses are accepted. On Apple Silicon, use an ARM64 JDK. Set `ANDROID_HOME` or create the ignored `local.properties` containing `sdk.dir=/absolute/path/to/Android/sdk`.

```sh
cd android-app
./gradlew :app:assembleDebug :app:testDebugUnitTest
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n dev.authier.android.debug/dev.authier.android.MainActivity
```

Open the project directory in Android Studio for regular development. Minimum supported Android version is 8.0 (API 26), target and compile SDK are 36. Debug builds use `dev.authier.android.debug` and can coexist with the signed production app, `dev.authier.android`. See [release publishing](releasing.md) for tag builds and GitHub Releases.

The server defaults to `https://api.authier.pm`. It must have the new `/api/v1` HTTP API deployed before this application can sign in. The sign-in screen has Server settings for self-hosted instances. For a backend running on the emulator host, a debug build can use `http://10.0.2.2:3000` (substitute the backend port). Release builds require HTTPS.

The HTTP client and wire models are generated from the monorepo OpenAPI contract. `ApiFacade.kt` maps them into the app's domain types; do not edit the `generated` directory by hand. See the root API documentation and generation scripts when changing a contract.

## Using a demo vault

On a fresh installation, tap **Try a demo vault** or enter `demo@authier.invalid` in the email field. Enter a test password of at least 12 characters and tap **Open demo vault**. No inbox, approval, or biometric prompt is required to access the vault. On the same installation, use that password to unlock it again.

Each demo provisions a separate online vault with a random address under `@demo.invalid` and two encrypted sample records. Only use test data. This uses the regular server, registration and sync APIs. Signing out clears the local copy. The server account has no recovery inbox, and opening another demo starts fresh. The alias cannot access a previous vault.

To pair a computer, use the unique address shown on **Devices** and the same test password in the Authier browser extension. Tap **Refresh devices** on Android and approve your own browser. Regular accounts retain their configured approval requirements.

## Implemented flows

- Create an account after choosing recovery safeguards: 0–10 other device approvals, a 5-minute–90-day waiting period, and additional notification addresses. Defaults match extension/web signup: one approval and 48 hours. The choice is submitted with registration and stored as JSON by the backend.
- Choose email approval, approval from another Authier device, both, or master-device-only approval. Master-device-only approval requires the current master and sends the login approval notification only to it. When both are enabled, choose whether either approval is enough or both are required. Another Authier device alone is recommended; email is the most convenient and least secure option. New accounts and accounts without a configured policy must choose before continuing. Salt and encrypted enrollment data remain unavailable until the selected approvals are complete.
- Unlock the local vault with the master password, including while offline. The password and plaintext vault items are never written to disk. Saved unlock keys are encrypted by Android Keystore.
- Create, edit, delete and search passwords and TOTP entries. Scan authenticator setup QR codes with the camera or enter a setup key manually. Generate random passwords and copy passwords or current verification codes.
- Keep an encrypted outbox while offline. Sync reuses each operation ID, detects stale writes, applies opaque cursor pages atomically, and retains deletion tombstones to avoid resurrecting records during history replay.
- Resolve conflicts by preserving/copying the local value, then discarding the pending change and loading the server version. Pending deletions can also be resolved from Settings.
- View/remove other devices, identify the master device, and transfer the master role after confirmation. Transfers are available only from the current master device; the app rechecks its role with the server before submitting, and the server enforces the restriction.
- Configure device-approval policy and select a per-phone idle lock timeout from 1 minute to 1 day, or lock on background. Timed unlock survives backgrounding, process death, force-stop and reboot until expiry. Changing the timeout works offline. Manual locking immediately clears the saved timed session.
- Refresh expired access tokens, reconnect a revoked/expired server session without dropping pending ciphertext, and sign out after pending changes are synchronized or discarded.

Android Autofill supports native app login forms with exact package associations, timed session recovery, password or fingerprint unlock, and account selection. Enable Authier from Settings. In another app, unlock Authier, choose or search for a saved login, and confirm “Use login and fill” to remember the app automatically. Linked accounts appear first on future requests; “Choose another saved login” links a different account. Each login currently supports one Android app; the confirmation explicitly identifies any link being replaced. Associations are encrypted and queued locally, then synced when Authier is next opened and unlocked. Items with pending writes must be synced or resolved before linking. Manual package entry remains available in the password editor. Autofill also supports HTTPS forms in the system-selected default browser and embedded WebViews whose website authorizes the installed app signing certificate through Digital Asset Links (`delegate_permission/common.get_login_creds`). Web logins match the exact scheme, host, and port of their saved website; a browser package is never saved as the association. Embedded-app verification needs connectivity. Unknown schemes, mixed-origin frames, and ambiguous password fields are excluded. Web origin reporting requires Android 9 or newer; native forms remain supported on Android 8.

For registration or password changes, tap **Create a strong password with Authier** in the autofill menu. Unlock if needed, review the username and generated password, regenerate or edit it, then choose **Save and fill**. A new encrypted login is saved locally and queued for sync before any value is returned to Android. Explicit new-password and confirmation fields receive the same value, while current-password fields remain unchanged. Ordinary single password fields also offer creation; fields explicitly marked current-password offer saved logins only. Canceling saves and fills nothing. This creates a separate login; existing vault passwords are never overwritten, and the target form still needs to be submitted by the user. The app offers only fields exposed through Android Autofill, not every password field visible on screen.

Passkeys created by the browser extension appear in **Vault → Passkeys** after syncing. You can search, rename or delete them on any supported Android version. The label editor patches the encrypted payload without replacing keys or dropping unknown fields. Passkeys never appear in password Autofill, password copying or TOTP editors.

On **Android 14 or newer**, open **Settings → Passkeys → Set up Android passkeys** and enable Authier in Android's password and passkey settings. When a website or app creates a passkey, choose Authier, verify your fingerprint or master password, and tap **Save passkey**. For sign-in, choose **Use Authier passkeys** and select the account. An already unlocked vault goes straight to account selection without asking for the master password or fingerprint again, retaining its existing lock timeout. A locked vault requires verification first. Fingerprint uses the existing authentication-per-use Keystore protection; master password remains available.

Existing extension passkeys work on Android without registering again. Passkeys created on Android work in the extension after syncing. Both use the same credential IDs, user handles, ES256/P-256 JWKs, zero signature counters and backup flags. New registration waits for encrypted backend persistence; a failed upload can be retried with the same operation ID. Canceling after a failed upload leaves an encrypted pending item, which can be synced or discarded in Settings. The website receives no successful registration until upload succeeds. Sign-in with an already synced credential needs no Authier network request. Native Android apps need an HTTPS Digital Asset Links check, so those requests require connectivity; trusted-browser sign-in works offline.

Only certificate-pinned browsers can supply website origins and client-data hashes. The bundled `passkeyBrowsers.json` is Google's [public privileged-app allowlist](https://www.gstatic.com/gpm-passkeys-privileged-apps/apps.json), retrieved on 2026-10-25; update it deliberately when supported browser signing certificates change. Native apps must be authorized for the RP through `delegate_permission/common.get_login_creds` in its `/.well-known/assetlinks.json`. Authier uses their signing-certificate origin. Browser RP validation includes related origins, so existing Meta/Google credentials retain their domain semantics. Unsupported algorithms, enterprise attestation, PRF evaluation and other unsupported required extensions fail without saving a credential; choose another provider for those requests.

Approval activities are private, screenshot-protected and tied to the current account. Verification expires after one minute. Backgrounding, cancellation or activity recreation clears the approval session; deleted or changed local records cannot be signed. Private keys only enter the existing AES-GCM encrypted snapshot/outbox. Deleting a passkey syncs to other Authier devices; also remove its registration in the website's security settings.

Push notifications use Firebase Cloud Messaging. After signing in, allow Android notifications; you can change the permission later in Settings → Notification settings. Tapping a sign-in notification opens Devices after unlocking. When approval from another Authier device is enabled, approval requests go to connected Authier devices. Email-only accounts use the approval email. With both approvals required, the sign-in and Devices screens show which approval is still pending. Foreground and background notifications use the same device-request channel. Token registration and rotation retry through WorkManager when offline.

The checked-in `app/src/debug/google-services.json` and `app/src/release/google-services.json` contain public Firebase client configuration for the native package IDs. Self-hosted builds should replace these with their own Firebase app configuration, using the same project as the backend service account. The backend must expose `/api/v1/session/updatePushToken` before installing the updated app. No database migration is needed for this endpoint.

The Credential Provider supports passkeys on Android 14+; password filling continues to use Android Autofill. Encrypted import/export is not implemented. Device approval checks on the sign-in screen remain explicit through the sign-in button.

## SMS codes to browsers

Tap **Cross-device SMS code sync** on the Vault screen, or open **Devices** or **Settings**. **Sync SMS codes to desktop browsers** relays verification codes from incoming texts to the Authier browser extension, where they appear under **From your phone** in the popup. It is off by default. Turning it on asks for the `RECEIVE_SMS` permission; Android describes the SMS permission group as "send and view SMS messages", but Authier can only receive them and never reads your inbox. Turning it off stops relaying immediately and, on Android 13+, revokes the permission when the app process ends. If Android reports the setting as restricted for a sideloaded APK, open App info → ⋮ → **Allow restricted settings**.

For every incoming SMS, `SmsCodeReceiver` runs `SmsCodeExtractor` (the Kotlin port of the extension's SMS extractor, tested against `shared/smsVerificationCodeVectors.json`). Messages without a code are discarded, and multi-part texts are joined first. A code is relayed only while the vault is unlocked: a valid timed unlock provides the vault key from Android Keystore without a prompt. A locked vault, or the **When app enters background** timeout, sends nothing. Authier encrypts only the code, the sender and the time with the vault key, then an expedited WorkManager job uploads the ciphertext to `/api/v1/verificationCodes/relay`. The worker rechecks the device, opt-in, timed unlock and 10-minute expiry before uploading or retrying. Retries reuse the upload ID. The sender label in the status message stays in memory and the status changes to ready only after the server acknowledges the upload. The server keeps the ciphertext for 10 minutes.

Android 17 withholds SMS containing a code from most apps **targeting API 37** for three hours ([behavior change](https://developer.android.com/about/versions/17/behavior-changes-17)). This app targets API 36, so it still receives them immediately. Raising `targetSdk` to 37 would silently delay relays until a supported alternative, such as the SMS User Consent API, is implemented. Android 15+ also hides codes in notifications from notification listeners, so reading the SMS app's notifications is not an alternative. Google Messages for Web in the browser is supported directly by the extension.

To verify the relay end to end, see `api:verify-sms-relay` in [the API documentation](../backend/orpc/README.md). An emulator can receive a text with `adb emu sms send 22000 "G-482913 is your Google verification code."`.

## Fingerprint unlock

Unlock once with your master password, then open Settings → Fingerprint unlock.
If no biometric is enrolled, **Register fingerprint in Android** opens system
settings; return to Authier and enable the feature. Confirm the biometric prompt
to wrap the vault key with an authentication-per-use Android Keystore key.
Opening the app with a locked vault automatically starts fingerprint unlock after
checking for a valid timed session. Dismiss the prompt or choose **Use master password**
to enter your password; dismissal stays in effect through screen rotation.
The lock screen and Autofill also offer **Unlock with fingerprint** to retry. Android can
also accept another Class 3 biometric. Cancellation, lockout or unavailable hardware
leave the master-password option available. Changing biometric enrollment invalidates
the biometric key; unlock with the password and set it up again.

## Local security

Timed sessions and biometric unlock keys live in `noBackupFilesDir/vault-unlock.json`
under separate AES-256-GCM Keystore keys, bound to the local account and device.
Only wrapped keys are persisted. Timed sessions include authenticated timestamps;
expiry is checked before revealing the vault or accepting an interaction, using
both wall time and elapsed time during the same boot. Reboot uses the original
wall-clock deadline. Backgrounding and restarting never renew the timeout by
themselves. Touch activity renews it. Sign-out clears both keys; manual lock clears
only the timed key, leaving fingerprint unlock available. Clearing app data or
losing Keystore keys requires a password again.

The atomic snapshot lives in the app's `noBackupFilesDir`. It contains ciphertext, metadata, sync state, and encrypted pending operations. Android Keystore protects persisted access/refresh tokens using AES-256-GCM. Android backup is disabled, and `FLAG_SECURE` prevents screenshots and recent-task previews for real vaults. Password/code clipboard entries are marked sensitive on Android 13+ and expire after 30 seconds. Cleanup runs when clipboard access is available; Android may defer this until Authier regains focus. Authier only clears its own expired clip.

Encrypted payloads are byte-compatible with Authier's browser client: PBKDF2-HMAC-SHA512 (600,000 iterations, 16-byte account salt), AES-256-GCM, and Base64 of `salt || 12-byte IV || ciphertext || 16-byte authentication tag`. Kotlin and WebCrypto both execute the checked-in interoperability vectors.

## Synthetic UI preview

SMS relay now uses complete, tested message templates first, then on-device MiniLM
for unrecognized wording. Ambiguous or explicitly excluded templates are terminal
rejections. Language identification must be confident and supported by the checked-in
validation-calibrated policy; otherwise the fallback abstains. Model inference never
sends an SMS body to a service. Only accepted codes enter the existing encrypted relay.

Enabling SMS relay schedules a separate 145 MB model/tokenizer download through
WorkManager. Existing templates work immediately. Downloads require connectivity,
retry transient failures, and verify pinned sizes and SHA-256 hashes before atomically
installing in `noBackupFilesDir`. Turning relay off cancels a pending download and
releases inference sessions. The downloaded files remain available for re-enabling.
The settings show waiting, progress, ready and retry states. An app upgrade also
schedules the download for phones with relay already enabled when the app opens.

The model manifest is `app/src/main/assets/smsModelManifest.json`; the language
thresholds are in `smsModelPolicy.json`. Model publication is separate from APK releases.
See `../ml/sms-code-extractor/usageAndroidHybrid.txt` for reproduction and native tests.
The existing exposed synthetic test remains below 97% precision; these checks do not
establish field accuracy or memory/latency on a physical phone.

Only debug builds accept the demo intent, which displays synthetic data and permits screenshots. The demo never talks to the API and never persists demo secrets. Real vault screenshots remain protected.

```sh
adb shell am force-stop dev.authier.android.debug
adb shell am start -n dev.authier.android.debug/dev.authier.android.MainActivity --ez demo true
adb exec-out screencap -p > captures/vault.png
adb shell am start -n dev.authier.android.debug/dev.authier.android.AutofillPreviewActivity
adb exec-out screencap -p > captures/autofill.png
```

Create `captures/` before capturing. A matching checked-in scenario is maintained in `web-extension/ui-preview` for the monorepo's UI review workflow. Native screenshots should be taken from this app, not substituted with that web scenario.

## Failed request details

Tap an API error banner to inspect its HTTP status, endpoint, response body, and
Cloudflare request ID (when available). The response text is selectable. Diagnostics
stay in memory, clear when dismissed or the vault locks, and contain no outgoing
request body or authorization headers. Responses over 64 KiB are explicitly truncated.

For a synthetic screenshot, launch the debug-only `ApiErrorPreviewActivity` and tap
the banner. This preview reads no vault data and makes no network requests.

## Unlock regression checks

Run `./gradlew :app:testDebugUnitTest :app:connectedDebugAndroidTest` with a clean
debug emulator. Instrumentation covers encrypted key recovery, expiry, account
isolation, offline timeout changes, backgrounding, activity recreation and manual
locking. The opt-in `UnlockRestartFixture` seeds an offline synthetic vault for
host-driven force-stop/reboot checks (`-e unlockFixture seed`, or `clear` to remove it).

For the real biometric crypto round trip, enroll a fingerprint on the emulator,
install the debug app and its androidTest APK, and run:

```sh
adb shell am instrument -w -e class dev.authier.android.BiometricUnlockTest \
  -e biometricTest true dev.authier.android.debug.test/androidx.test.runner.AndroidJUnitRunner
```

Run `adb emu finger touch 1` from another terminal for both the enable and unlock
prompts. This test uses authentication-per-use Keystore encryption and decryption
with the production prompt and clears its synthetic vault afterward.

The `openingLockedVaultPromptsAutomaticallyAndDismissalAllowsPassword` case needs
one fingerprint touch for enrollment and another for the final automatic unlock.
It checks automatic prompting, dismissal, rotation, password entry, and timed-session
recovery. It writes `android-fingerprint-password-fallback.png` into the debug app's
external files directory using only its synthetic test vault. Capture the final
automatic prompt with `adb emu screenrecord screenshot <directory>` before the
second fingerprint touch; Android's screenshot API masks the system biometric
window. Save that emulator capture as `docs/screenshots/android-fingerprint-auto-prompt.png`.

## Website icons

Password and TOTP rows use the same icon lookup as the browser extension: the
saved `iconUrl` first, otherwise DuckDuckGo’s favicon endpoint for the website’s
hostname. Missing or failed icons show a document placeholder. Only composed
rows in the lazy list start requests; leaving composition cancels unfinished work.
One shared Coil loader downsamples icons to their display size, reuses a 4 MiB
memory cache, and limits network concurrency to four requests (two per host).
It has no disk cache or vault API credentials. SVG and embedded browser icons
are supported. The debug vault uses public icons for its synthetic accounts.

## Camera TOTP setup

Open **Vault → 2FA codes → Add item → Scan QR code** and allow camera access.
Point the camera at the service’s authenticator setup QR code, review the account,
and tap **Save encrypted item**. The scanner also works while editing an entry.
Cancel, Android Back, and **Enter setup key manually** return to the draft without
saving or changing it. Permission denial offers a retry and Android app settings.

QR decoding uses bundled ZXing on the device, without Play Services or a network
request. The camera pauses on backgrounding and closes when scanning ends or the
vault locks. Setup keys stay in memory until the existing encrypted save flow runs;
real vault windows retain screenshot protection.

Supported QR payloads are single-account `otpauth://totp` links with a Base32 key,
SHA1, 6–8 digits, and a positive period (defaults: 6 digits / 30 seconds). Imported
custom periods and digit counts are preserved and displayed. SHA256/SHA512, HOTP,
and bulk migration QR codes show errors; the existing shared Authier generator
supports SHA1. Scanning never silently substitutes a different algorithm.

`TotpProvisioningTest` decodes generated QR pixels, checks RFC code output and
rejects malformed or unsupported setup data. `TotpEditorTest` covers cancellation,
Android Back, draft preservation, and explicit save. The `android-vault` UI preview
includes actual emulator captures of the camera entry and scanned-account review.

## Recovery signup preview

Launch the debug-only `RecoverySetupPreviewActivity` to render the production
recovery step with synthetic email addresses, without creating an account or
accessing a vault. Capture the initial view and scroll to the email fields for
`docs/screenshots/android-recovery-setup.png` and `android-recovery-emails.png`.
The `android-vault` UI preview includes both captures.

`RecoverySetupTest` verifies explicit creation, defaults, custom values, multiple
emails, validation, and busy/back behavior. `ApiFacadeTest` checks the actual JSON
registration request using a local mock server.

## Push notification validation

Run `./gradlew :app:testDebugUnitTest :app:connectedDebugAndroidTest -Pandroid.testInstrumentationRunnerArguments.class=dev.authier.android.PushNotificationsTest` to test the generated token-registration API and Android notification display. Add `-Pandroid.testInstrumentationRunnerArguments.liveFcm=true` on a disposable emulator with Google Play services to obtain an actual FCM token for a delivery smoke test; this writes the token only to the debug app cache (`push-smoke-token`), never to logs.

The debug-only `NotificationPreviewActivity` renders a synthetic sign-in alert with the production notification code. Grant notification permission and launch it with `--ez showNotification true` to capture the notification shade. The checked-in `android-notifications` UI preview displays the captured Android UI.

## Passkey regression checks

```sh
./gradlew :app:testDebugUnitTest
./gradlew :app:connectedDebugAndroidTest -Pandroid.testInstrumentationRunnerArguments.class=dev.authier.android.PasskeyProviderTest
cd ../web-extension
pnpm test:passkeys
```

The instrumentation suite requires a clean Android 14+ debug emulator with Chrome
installed. It supplies Android framework request parcels with the installed Chrome
signing identity and a synthetic vault. It checks fresh verification, incorrect
passwords, cancellation, account changes, deleted credentials, caller rejection,
and retrying encrypted backend persistence through MockWebServer. It does not
contact a live relying party or production Authier account.

`shared/passkeyInteropVectors.json` contains public, synthetic credentials generated
by the actual Kotlin and extension implementations. Both clients independently
verify signatures and decrypt the other client's AES-GCM envelopes; extension
tests also decode Android's CBOR attestation and COSE public key. Kotlin tests check
RP isolation, allow/exclude lists, browser client-data hashes, flags/counters,
unsupported requests, malformed keys, and label editing without losing key fields.

Capture approval screens from the debug-only `PasskeyPreviewActivity` (synthetic
data, no vault/network access). Use `--ez create true` for registration and
`--ez locked true` for the verification prompt. The `android-vault` UI-preview
scenario includes fresh captures of these screens and the real demo vault's
Passkeys tab.
