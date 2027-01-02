# Security fixes: deployment and session behavior

This patch addresses C-1, C-2, and H-1 through H-5 from the security review.

- Secret reads, updates, deletes, bulk deletes, and usage events are scoped to the authenticated user. Master-password changes reject foreign/missing/duplicate secret IDs and invalid device challenges before changing any data.
- Device enrollment rechecks persisted approval, rejection, and IP blocking inside a transaction, binds the challenge to its user/device, and serializes enrollment-secret rotation across concurrent attempts.
- Reset email links use the configured `BACKEND_URL` origin (default `https://api.authier.pm`), never request headers. Configure this to the backend that serves `/confirm-master-device-reset`; local development may use an HTTP localhost origin.
- Autofill uses the public suffix list, including private suffixes, with a DNS label boundary. Lookalike domains and separate hosted tenants do not share credentials.
- Access tokens stay in memory or privileged extension `storage.session`; refresh tokens are renewed using an HttpOnly cookie. Plaintext JWTs and raw vault keys are never written to localStorage/browser.storage.local.
- Both clients remember unlocked vaults across reloads, new tabs, browser restarts, and extension updates without extra prompts, using a split 256-bit wrapping key derived via HKDF-SHA-256:
  - One 32-byte half and the AES-256-GCM ciphertext live in a private Origin Private File System (OPFS) file (`authier-remembered-vault-v2`), which is unlinked immediately on lock or logout.
  - The other 32-byte half lives in a host-only `SameSite=Strict` cookie (`authier_vk`; `Secure` on HTTPS, accessed via an ephemeral offscreen document from Chromium's MV3 service worker). Chromium encrypts cookies with a key stored outside the browser profile in the OS keychain/keyring (Keychain on macOS, DPAPI/App-Bound Encryption on Windows, libsecret/KWallet on Linux) and zeroes deleted cookie rows via SQLite `secure_delete`. On the web vault, the static origin receives the cookie half on page loads, but never receives the OPFS file half or ciphertext.
  - A generation/epoch token and Web Lock (`navigator.locks`) prevent in-flight saves or reads from resurrecting a locked or logged-out vault.
- The extension retains an allowlisted ciphertext-only fallback snapshot in local storage for explicit password unlocking. Generated-password history and active decrypted caches stay in privileged session storage and are cleared on lock/logout. The HttpOnly refresh cookie persists for the device's existing session lifetime; an expired cookie can be renewed automatically by proving possession of the remembered vault key through the existing approved-device login flow. Device revocation or a changed master password still requires fresh authentication.
- The old `authier-device-vault` IndexedDB store persisted a WebCrypto wrapping key alongside its ciphertext. The non-exportable flag did not protect a copied profile, and overwriting a record or calling `indexedDB.deleteDatabase` left recoverable key bytes in Chromium's LevelDB files. Upgrade cleanup removes the extension's own IndexedDB files with a strictly scoped `browsingData` call; the web vault uses a same-origin POST returning `Clear-Site-Data` from its own Worker. Firefox removes its per-database SQLite file. A keyless version-2 tombstone prevents old tabs from recreating the unsafe store. Failed cleanup blocks use of the updated vault until it succeeds.
- Known limits:
  - Firefox extensions (`moz-extension://`) cannot store cookies, so the Firefox extension stores its OPFS key file alone. Lock and logout still unlink the key file immediately, but a profile copied while logged in can open the vault.
  - On Linux without an unlocked desktop keyring, Chromium falls back to a publicly known encryption key (`v10`), so a profile copied while logged in can still open the vault (logout still removes the OPFS file immediately).
  - Malware running under the user's OS account can read an unlocked session or access the OS keyring while logged in.
  - Current-profile cleanup cannot erase previous filesystem snapshots, backups, unallocated disk space, or already-copied keys. Previously exposed credentials still require rotation.
- The web and extension clients generate enrollment secrets with cryptographic randomness. New server verifiers use PBKDF2-HMAC-SHA-256 with a random 128-bit salt and 600,000 iterations, checked in constant time. Hosted Cloudflare Workers reject native PBKDF2 calls above 100,000 iterations; the server uses a portable fallback for that specific error while retaining the 600,000-round format and verifying existing hashes unchanged. The server never stores the submitted plaintext enrollment secret.

## Database rollout

The generated migration is `backend/drizzle/migrations/20260906225610_dashing_mulholland_black/migration.sql`. It renames `User.addDeviceSecret` to `addDeviceSecretHash` and converts existing values to SHA-256 verifiers. Existing accounts remain usable; successful enrollment/password changes rotate to fresh secrets stored in the salted PBKDF2 format. There is no plaintext-verifier fallback.

Apply the migration manually as part of a coordinated backend deployment: the old backend expects the old column, while the new backend expects the renamed column. This patch does not run migrations against deployed databases. Migration compatibility is tested in PGlite.

These changes prevent the reported exploit paths. They cannot undo exposure of credentials or keys from an earlier compromise; previously exposed credentials need rotation.
