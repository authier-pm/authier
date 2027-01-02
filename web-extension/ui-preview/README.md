# Extension UI preview

The `change-password` scenario runs the production content script, password-change
capture classifier, credential matcher, and update prompt against a realistic
change-password form with two saved accounts (`personal@example.test` and
`work@example.test`). Submitting performs a full-page GET navigation to
`&step=done` so navigation survival is exercised end-to-end. Add `&reset=1` for
a password-reset form without a current-password input or `&update-error=1` to
verify inline error retention. Run `pnpm playwright:ui-preview changePassword.spec.ts`
from `web-extension` to verify current-vs-new capture separation, matching by
current password, full-page navigation persistence, account switching, and
in-place updates. It captures `docs/screenshots/change-password-update-prompt.png`.

The `npm-totp` scenario pairs the production popup and click-to-fill handler
with a local npm-style sign-in form and a synthetic TOTP. Open
`/?scenario=npm-totp&save-error=1` to simulate a failed selector save. Run
`pnpm playwright:ui-preview npmTotp.spec.ts` from `web-extension` to verify
the selected input receives the complete code and capture
`docs/screenshots/npm-totp-filled.png`.

The `credential-edit` scenario renders the production credential editor with a
synthetic encrypted item and a local save mock. Open “Edit credential” to inspect
the form. Run `pnpm playwright:ui-preview credentialEdit.spec.ts` from
`web-extension` to verify that invalid generator settings do not block saving
valid credentials, while Formik still validates required credential fields. It
captures `docs/screenshots/credential-edit-generator-validation.png`.

The `add-item` scenario renders the production add-item page in the vault shell.
Its device mock records saves locally and supports `&save-error=1` for a failed
save and recovery, `&totp-limit=1` for an exhausted authenticator limit, and
`&logins-only=1` when TOTP sync is disabled. The real URL hash can supply a
prefilled site, for example `/?scenario=add-item#/addItem?url=https%3A%2F%2Fexample.com`.
Run `pnpm playwright:ui-preview addItem.spec.ts` from `web-extension` to verify
generation without submission or navigation, editing and saving custom labels,
keyboard generation, option validation, durable save failures, and responsive
scrolling. It captures
`docs/screenshots/add-item-desktop.png` and `docs/screenshots/add-item-mobile.png`.

The `pendingVault` scenario (`scenarios/pendingVault.ts`) runs in the production
extension with a synthetic mixed vault, including an unsupported future item.
Build with `API_URL=https://api.authier.test/graphql pnpm prodBuild`, then run `pnpm exec playwright test --config
playwrightOfflineVault.config.ts pendingSaves.spec.ts` from `web-extension`.
It saves a new login offline, checks encrypted local persistence, restarts the
entire browser, and retries a lost server acknowledgement without a duplicate.
The production pending-sync and upgrade notices are captured in
`docs/screenshots/vaultPendingSync.png`.

The `hacking-prize-blog` scenario embeds the withdrawal notice at the original
challenge URL. Start the Astro server on port 4321 alongside the preview, then
open `/?scenario=hacking-prize-blog`. Check the dated notice in English and Czech,
the contact for prior claims, and the collapsed archive on desktop and mobile.
Open the archive with the keyboard to verify that the previous terms remain
readable. See `docs/screenshots/hacking-prize-blog-desktop.jpg`.
Set `VITE_WEBSITE_PREVIEW_ORIGIN` when Astro uses a different port, for example
`VITE_WEBSITE_PREVIEW_ORIGIN=http://127.0.0.1:4323 pnpm preview:ui --port 4175`.

The `clock-skew` scenario renders the production warning above the real popup
TOTP list with a synthetic server clock sample. Controls simulate clocks ahead
and behind, a corrected sync, and closing/reopening the popup. Add `&offset=10000`
and `&uncertainty=0` to inspect the ten-second boundary. Run
`pnpm playwright:ui-preview clockSkew.spec.ts` from `web-extension` to verify the
threshold, directions, persistence, and recovery, and capture
`docs/screenshots/clock-skew-warning.png`.

The `android-icon` scenario imports the actual standard and round Android launcher
resources. Run `pnpm playwright:ui-preview androidIcon.spec.ts` from `web-extension`
to capture `docs/screenshots/android-icon-preview.png`.

The `android-updates` scenario embeds the production Astro download page. Start
`pnpm --dir landing-page dev` from the repository root alongside the preview, or
run `pnpm exec playwright test --config playwrightAndroidUpdates.config.ts` from
`web-extension`. This starts both servers, verifies the Obtainium link and mobile
layout, and captures `docs/screenshots/android-updates.png` and
`android-updates-mobile.png`.

The same suite covers `android-landing`, which embeds the real homepage and verifies
the configured Obtainium links in its hero, platform list, and closing call to action.
It captures `docs/screenshots/android-landing.png` and `android-landing-mobile.png`.

This checked-in harness renders extension UI against predictable mock browser
and device state. Use it for visual development and screenshots instead of
creating one-off harnesses outside the repository.

The `email-verification-codes` scenario runs the production Gmail DOM observer,
background message handler and popup component with a synthetic email and mock
browser APIs. Run `bun run playwright:ui-preview emailVerificationCodes.spec.ts`
to verify masked codes, copy/reveal, clipboard rejection, new inbox previews,
expiry, sender favicons with a mail-icon fallback, and opening the source Gmail
tab without copying the code. The popover's sender favicon carries a red mail
badge for a new code. The favicon response is a deterministic fixture.
The "Receive another email code" control also exercises bulk dismissal: the
popover counts each section's codes and preserves arrivals less than one second
old when "Dismiss all X temp codes" is clicked. The suite captures this action in
`docs/screenshots/email-verification-codes-dismiss-all.png`.
It captures `docs/screenshots/email-verification-codes.png` and
`docs/screenshots/email-verification-codes-copied.png`.

Add `&email-routing=1` to reproduce the link-only Cloudflare Email Routing email.
The same suite verifies that its footer postal address does not become a code,
that the popup and badge stay clear, and that a later genuine code still appears.
It captures `docs/screenshots/cloudflare-email-routing-no-code.png`.

Add `&bazoom=1` to reproduce the reported Bazoom email with its four-digit `2222`
code and `Gade 2F` postal footer. The same suite verifies detection, masking,
copying and badge clearing, and captures
`docs/screenshots/bazoom-email-verification-code.png`.

The `inline-verification-codes` scenario recreates Shopify's six separate code
inputs with React-controlled values and runs the production inline picker, fill
helper, and background handler. The Authier logo opens masked choices on click;
email suggestions match the current site's registrable domain. SMS codes are
explicit choices because phone sender IDs cannot reliably identify a website.
Run `pnpm playwright:ui-preview inlineVerificationCodes.spec.ts` to check filling,
single-field entry, late-mounted/replaced forms, keyboard dismissal, blocked
script-generated clicks, and mobile positioning. It captures
`docs/screenshots/inline-verification-codes.png`,
`docs/screenshots/inline-verification-codes-filled.png`, and
`docs/screenshots/inline-verification-codes-mobile.png`.
Use `&single=1` or `&late=1` for those scenario variants.

The `sms-verification-codes` scenario runs the production Google Messages for Web
observer against a sanitized Messages DOM (`fixtures/googleMessagesConversation.ts`),
and feeds the background an already-decrypted code relayed by an Android phone.
Run `bun run playwright:ui-preview smsVerificationCodes.spec.ts` to verify that
unread previews and the open thread's newest code appear masked while older codes,
amounts and card numbers do not, copying and revealing, a phone relay arriving
while the popup is open, and opening the Messages tab without copying. It captures
`docs/screenshots/sms-verification-codes.png` and
`docs/screenshots/sms-verification-codes-copied.png`.

Add `&phone-only=1` to the `sms-verification-codes` scenario to start with the
popup closed and no web-app codes. The same Playwright suite advances the mock
browser alarm, verifies that a phone SMS raises the toolbar badge without a popup,
then opens and copies it to clear the badge. It captures
`docs/screenshots/sms-background-badge.png`.

For a real Chromium extension smoke test, run `bun scripts/generateExtensionManifest.ts`,
`bun run prodBuild`, then `bunx playwright test --config playwrightVerificationCodes.config.ts`
from `web-extension`. It loads the production build into a disposable profile,
intercepts all network requests, and verifies Gmail and Google Messages injection,
native badge and alarm APIs, popup navigation, deduplication and expiry against
synthetic mail and texts.

The `kostkohratky-password` scenario reproduces the supplied Czech registration
form without live tokens. It runs production detection, classification validation,
the generator and password filling with a deterministic background classifier mock.
Run `bun run playwright:ui-preview kostkohratkyPassword.spec.ts` to verify the
first-field overlay, filling and cache reuse, and capture
`docs/screenshots/kostkohratky-password-generator.png`. The test also writes its
sanitized request to `web-extension/test-results/kostkohratky-classification-snapshot.json`.
To verify the real free router and database cache, set `OPENROUTER_API_KEY` in
`backend/.env`, then run from `backend`:

```sh
bun scripts/verifyPasswordFormClassification.ts ../web-extension/test-results/kostkohratky-classification-snapshot.json
```

The live check uses PGlite in memory. Production requires the generated database
migration and the `OPENROUTER_API_KEY` Worker secret before deploying the backend.

Add `&large-form=1` to the password scenario to include over a megabyte of terms
inside the form. Its browser test verifies that the classifier receives a compact
excerpt under 16,000 bytes of JSON-escaped HTML, preserves the password fields and
captions, and captures `docs/screenshots/kostkohratky-large-form-generator.png`.

The `tiktok-signup` scenario uses the text input with `autocomplete="new-password"`
found on TikTok Ads signup. Run `pnpm playwright:ui-preview tiktokSignup.spec.ts`
to verify Authier fills a generated password on load and offers to save it with
the signup email. The test captures `docs/screenshots/tiktok-signup-autofill.png`
and `docs/screenshots/tiktok-signup-save-prompt.png`.

Run it from `web-extension`:

```sh
pnpm preview:ui
```

Then open <http://127.0.0.1:4174>. The default scenario can also be selected
explicitly at <http://127.0.0.1:4174/?scenario=autofill-controls>.

To cover a new user-visible feature:

1. Add a preview component under `scenarios/` that imports the production UI.
2. Register it in `main.tsx` with a stable scenario name.
3. Extend the checked-in browser or device-state mocks when the component needs
   another capability.
4. Run `pnpm preview:ui:check` and capture the rendered scenario into
   `docs/screenshots/`.

Run the isolated Playwright suite for preview interactions with:

```sh
pnpm playwright:ui-preview
```

Keep reusable preview code and fixtures in this directory. Do not place them in
`/tmp`.

The `vault-scrolling` scenario renders the production vault with 662 synthetic
credentials loaded after its initial empty state. Add `&view=cards` to check the
card layout. Its first three credentials cover a full URL, a scheme-less URL,
and a missing URL. Table rows open the production detail page; the icon beside
each URL opens its website in a new tab. Run from `web-extension`:

```sh
pnpm exec playwright test --config playwrightVaultScrolling.config.ts
```

It verifies that tall windows fill with rows, the final credential is reachable,
clearing an empty search restores the list, and resizing updates the visible
items in Firefox and Chromium. Screenshots are captured under
`docs/screenshots/vault-scrolling-{table,cards}-{firefox,chromium}.png`.
Run `pnpm playwright:ui-preview vaultTableNavigation.spec.ts` to verify row and
keyboard navigation, website links, the top-level show/hide-secrets toggle, and
independent checkbox, copy, and delete controls. Row actions omit reveal and edit
buttons; clicking the row opens the editor. It captures
`docs/screenshots/vault-table-navigation.png`.

The `offline-vault` scenario (`scenarios/offlineVault.ts`) renders the actual built
extension in a disposable Chromium profile with encrypted synthetic passwords,
a TOTP and a passkey. All network traffic is intercepted. Run from `web-extension`:

```sh
bun run prodBuild
bunx playwright test --config playwrightOfflineVault.config.ts
```

It covers a disconnected network, HTTP 503 with an expired session, GraphQL
database errors, and session renewal returning no items before subsequent
requests fail. It checks that cached items render while requests are pending
and remain visible after retry and reload, search and password reveal work,
both card and table views remain populated, and a successful retry clears the
offline notice. It captures
`docs/screenshots/offline-vault.png`.

The `bitfinex-totp` scenario exercises the production account picker and OTP fill
against a synthetic Bitfinex login and its asynchronous document-level paste
handler. Its deliberately broad saved username selector also matches the OTP
boxes. The browser test verifies that the picker disappears on the second step,
checks every filled digit, and captures `docs/screenshots/bitfinex-totp.png`.

The `remembered-session` scenario renders the unlocked popup using the shared split-key (OPFS + cookie) snapshot store. Restarting the browser restores it without a password prompt. Its Playwright test captures `docs/screenshots/remembered-session-restart.png`.

The built-extension regression `tests/security/vaultKeyPersistence.spec.ts` reproduces the legacy LevelDB key remnant, runs the real upgrade cleanup, verifies split-key restoration across browser restart and extension reload, checks that a profile copy without the cookie stays locked, exercises lock/logout scrubbing, and scans the closed profile for synthetic key bytes. Build with `API_URL=https://api.authier.pm/graphql pnpm prodBuild`, then run `pnpm exec playwright test --config playwrightSecurity.config.ts vaultKeyPersistence.spec.ts`. All account traffic is mocked.

For the web vault's real Worker cleanup and split-key browser profile check, build `vault-web`, then run `pnpm exec playwright test --config playwrightVaultWeb.config.ts` from `web-extension`. This verifies same-origin clearing of historical IndexedDB key files, preservation of the public device identity, and split-key persistence and logout scrubbing. Browser tests use disposable profiles and synthetic keys; they do not test physical disk recovery.

The `passkey-vault` scenario renders the production passkey table and label editor,
including the website and account without exposing key material. Its Playwright
tests exercise editing and returning to the list, verify that all other passkey
data survives, and check failed sync with `failSave=1`. They capture
`docs/screenshots/passkey-vault-list.png` and `docs/screenshots/passkey-vault.png`.
The preview uses synthetic passkeys and mock encryption and sync.
The `passkey-sidebar` scenario shows the production vault navigation with Passkeys
selected and its fingerprint icon distinct from the TOTP key icon. The captured
navigation is saved in `docs/screenshots/passkey-sidebar.png`.
The `passkey-approval` scenario renders the extension's passkey approval dialog.
Add `&operation=get&unlocked=1` to show account selection and explicit sign-in
approval using the unlocked vault, with no master-password input. Run
`pnpm playwright:ui-preview passkeyApproval.spec.ts` to check unlocked sign-in,
locked-vault verification, creation and provider fallback, and capture
`docs/screenshots/passkeySignInUnlocked.png`.

The `android-vault` scenario displays actual emulator captures of the Kotlin app's
password, TOTP and native autofill screens. Compose cannot be imported into this React harness;
the captures are the production native UI with debug-only synthetic data, not a
second web implementation. Refresh `docs/screenshots/android-vault.png` and
`android-totp.png` from the Android demo intent (see `android-app/README.md`) and
`android-autofill.png` from its debug `AutofillPreviewActivity` and
`android-autofill-association.png` after selecting a login in that preview, then run its
Playwright test to render `docs/screenshots/android-ui-preview.png`.

The gallery includes `android-autofill-settings-enabled.png` and
`android-autofill-settings-disabled.png`, captured from the debug demo intent with
`--ei tab 2`. These use Android's actual selected autofill provider, even in demo
mode: select the debug Authier service in a disposable emulator for the enabled
capture, then select another provider for the disabled capture. Restore the
emulator's previous provider afterward. `AndroidAutofillSettingsTest` checks
returning without setup, selecting Authier, and switching to another provider
while the settings screen is paused.

The Android gallery also includes `android-api-error.png`, captured from the debug-only
`ApiErrorPreviewActivity` after tapping its error banner. It uses the production
response dialog with a synthetic HTTP 500 payload and makes no network requests.

The device-management captures are `android-devices-master.png`,
`android-devices-transfer.png`, and `android-devices-member.png`. Force-stop the
debug app, launch the demo intent with `--ei tab 1`, capture the master view, tap
**Make master device** for the confirmation, then **Transfer master role** for
the non-master view. Demo transfers change only synthetic in-memory state.
`DeviceManagementTest` checks confirmation/cancellation, badge placement, busy
controls, and non-master/unknown/stale-role restrictions in production Compose.

The Android gallery includes `android-sms-relay-settings.png`, captured from the
debug demo intent with `--ei tab 2` after scrolling to **SMS codes to browsers** and
turning it on (demo mode needs no SMS permission and sends nothing).

`android-sms-model-download.png` shows the production download notices in synthetic
downloading, ready and retry states. Capture it from the debug-only
`SmsModelPreviewActivity`; it makes no network calls and reads no vault. The
`android-vault` scenario includes the new capture.

The Android gallery includes `android-unlock-settings.png` and
`android-fingerprint-unlock.png`. Capture the production Compose screens with the
debug demo intent and `--ei tab 2` (settings) or `--ez locked true` (unlock),
force-stopping the debug app before each launch. These scenarios cover a one-day
idle timeout that survives app restarts and the biometric unlock alternative.

The gallery also includes `android-fingerprint-auto-prompt.png` and
`android-fingerprint-password-fallback.png`, captured by the opt-in Android
`BiometricUnlockTest.openingLockedVaultPromptsAutomaticallyAndDismissalAllowsPassword`
test. These show the real system prompt opening automatically and the production
password form after dismissal, using an encrypted synthetic vault. Capture the
prompt through the emulator console (see `android-app/README.md`), pull the fallback
from the debug app's external files directory into `docs/screenshots/`, and run
`pnpm playwright:ui-preview androidVault.spec.ts` to refresh the gallery.

The `android-blog` scenario embeds the production native Android launch article.
Run the `Android launch article` test in `playwrightAndroidUpdates.config.ts` to
verify desktop/mobile layout, screenshot assets and download links, and capture
`docs/screenshots/android-blog-desktop.png` and `android-blog-mobile.png`.

The `september-release-blog` scenario embeds the article covering extension
1.2.13 and Android 0.1.5. With the Astro server running on port 4321, open
`/?scenario=september-release-blog` to inspect the production article. Its browser
check runs with `bunx playwright test --config playwrightAndroidUpdates.config.ts
--grep 'September release article'` and captures `september-release-blog-desktop.png`
and `september-release-blog-mobile.png` in `docs/screenshots/`.

The `october-release-blog` scenario embeds the product update covering changes
since September 16, including extension 1.2.14–1.2.16, Android 0.1.6, and clearly
labeled follow-up features. Start the Astro server on port 4321 alongside the
preview, then open `/?scenario=october-release-blog`. Desktop and mobile captures
are `docs/screenshots/october-release-blog-desktop.png` and
`october-release-blog-mobile.png`. The article’s screenshots render production
SMS, inline verification, and recovery UI against synthetic accounts; its SMS
capture comes from the 1.2.16 release tag so the preview matches that release.

The `android-vault` password and authenticator captures show the production
lazy-loading favicon component. Refresh both native screenshots after icon changes.
`FaviconLoadingTest` uses a local HTTP server and 1,000 synthetic rows to verify
that off-screen entries do not bulk-fetch and returning to a row uses memory cache.

The Android gallery includes device history and sorting captures:
`android-devices-history.png`, `android-devices-sort-options.png`, and
`android-devices-added.png`. Launch the debug demo with `--ez demo true --ei tab 1`
to show the production device list with synthetic sync and added timestamps.
Capture the default order, open the sort menu, then choose **Added · newest first**
to show a never-synced device at the top. `DeviceManagementTest` checks the native
sort interaction and that a refresh preserves the selection; `DeviceHistoryTest`
checks both directions, missing sync timestamps, and time zones.

The Android gallery also includes `android-totp-camera-entry.png` and
`android-totp-camera-review.png`. Capture these from the debug demo vault’s
**2FA codes → Add item → Scan QR code** flow. The review capture must follow an
actual camera scan of a synthetic `otpauth://totp` QR code, with the setup key
hidden. Run `pnpm playwright:ui-preview androidVault.spec.ts` to render the gallery.

The Android gallery includes generated-password review and exact-origin website
matching. Capture `android-autofill-create.png` from the debug
`AutofillPreviewActivity` with `--ez web true --ez create true`, and
`android-autofill-web.png` with `--ez web true`. Force-stop the debug app between
launches. These invoke the actual production Compose screens with synthetic
accounts; they never access a vault or save generated credentials. The native
fixture separately exercises real encrypted saving and Android field filling.

The `master-device-recovery` scenario renders the production shared onboarding
form with the default one approval / 48-hour policy and additional email inputs.
`master-device-reset-progress` renders the production approval and waiting status.
Run `pnpm playwright:ui-preview masterDeviceRecovery.spec.ts` to check limits,
zero-approval recovery, multiple email addresses and mobile overflow, and capture
`docs/screenshots/master-device-recovery.png`, `master-device-recovery-mobile.png`
and `master-device-reset-progress.png`.

The `signup` scenario renders the extension's signup route and recovery step with
a mock registration response. Run `pnpm playwright:ui-preview signup.spec.ts`
to verify wheel and keyboard scrolling to the submit button and capture
`docs/screenshots/signupRecoveryScroll.png`.

The Android gallery also includes `android-recovery-setup.png` and
`android-recovery-emails.png`, captured from the debug-only
`RecoverySetupPreviewActivity`. It renders the production native signup step
with synthetic addresses and never calls registration. `RecoverySetupTest`
covers the controls; run `pnpm playwright:ui-preview androidVault.spec.ts` to
render the updated gallery.

The `new-device-policy` scenario renders the production existing-account onboarding
with an in-memory Apollo transport and synthetic vault background. Add `&error=1`
for a failed save followed by a successful retry, or `&configured=1` for an account
that has already chosen a policy. Add `&configured=1&settings=1` to edit an existing
choice. Master-device-only selection replaces the email and any-device methods and captures `docs/screenshots/new-device-policy-master.png`. Add `&pending=1&master=1` to inspect master-only login instructions, or `&pending=1&emailApproved=1` to show a login waiting for the second
required approval. Run `pnpm playwright:ui-preview newDevicePolicy.spec.ts` to check
mandatory method selection, email/device options, either/both approval modes,
settings changes, retry behavior, keyboard focus, dark/light themes, and mobile
scrolling. Captures: `docs/screenshots/new-device-policy-dark.png`,
`new-device-policy-light.png`, `new-device-policy-mobile.png`, and
`new-device-approval-pending.png`. The native `NewDeviceApprovalSelectionTest` also captures `docs/screenshots/new-device-approval-master-android.png` from the production Compose setup screen.

The node-side `scenarios/newDeviceEmailApproval.ts` fixture renders the production
email approval and rejection page with synthetic tokens and device details. It
runs outside the Vite registry so the real response headers, CSP and form scripts
remain intact without importing backend modules into the browser bundle. All
network requests are intercepted; the scenario never sends email or accesses a
real account. Run `pnpm playwright:security emailApproval.spec.ts` from
`web-extension` to check email-only and both-required approval, explicit rejection
from either email link, expired links, and token removal from browser URLs.
Captures: `docs/screenshots/new-device-email-approval.png`,
`new-device-email-approval-both.png`, `new-device-email-rejection.png`, and
`new-device-email-rejection-link.png`.

The `totp-labels` scenario decodes a rendered synthetic Microsoft QR code through
the production scanner and builds an account-first label. The `source` query
parameter selects `qr`, `page` (default), `session`, or `missing`. The session
scenario records an email input before moving to a setup page without an email;
`missing` renders the production account-email form. Run
`bun run playwright:ui-preview totpLabels.spec.ts` from `web-extension` to verify
all four flows and capture `docs/screenshots/totp-account-label.png` and
`docs/screenshots/totp-account-email-prompt.png`. Session fallback is stored only
for the current browser session, separately for regular and private windows.

The `android-notifications` scenario displays the real Android notification shade
captured after a Firebase delivery to a disposable emulator. Run
`bun run playwright:ui-preview androidNotifications.spec.ts` to render it.
The native `NotificationPreviewActivity` can also produce a synthetic request
without sending anything to the backend; see `android-app/README.md`.

The `google-password` scenario reproduces Google's password challenge with the
supplied `Passwd` input and `autocomplete="current-password webauthn"`, a hidden
username and selected account outside the form, and ten synthetic saved accounts.
It runs production autofill without learned selectors. Add `&stale-selector=1`,
`&no-identity=1`, or `&late=1` to exercise a stale selector, an unknown account,
or a late-mounted form. The replacement control exercises live input replacement.
Run `pnpm playwright:ui-preview googlePassword.spec.ts` from `web-extension` to
verify the adjacent picker, all ten choices, selected-account autofill, explicitly
choosing another account, no automatic submit, resizing, scrolling, and opening
above a field near the viewport bottom. It captures
`docs/screenshots/google-password-picker.png` with the production dropdown open.
