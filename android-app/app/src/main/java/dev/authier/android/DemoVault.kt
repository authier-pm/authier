package dev.authier.android

import dev.authier.android.crypto.AuthierCrypto
import kotlinx.serialization.encodeToString
import java.util.UUID
import javax.crypto.SecretKey

/** This reserved address starts a fresh, isolated online vault. It never authenticates an existing user. */
internal object DemoVault {
    const val ALIAS = "demo@authier.invalid"
    private const val DOMAIN = "@demo.invalid"

    fun isAlias(email: String) = email.trim().equals(ALIAS, ignoreCase = true)

    fun isSample(email: String) = email.endsWith(DOMAIN)

    fun newAddress(snapshot: VaultSnapshot): String {
        require(snapshot.email.isBlank() && snapshot.authSecretEncrypted.isBlank() &&
            snapshot.sealedTokens.isBlank() && snapshot.secrets.isEmpty() && snapshot.outbox.isEmpty()) {
            "Sign out of your current vault before trying a demo."
        }
        return UUID.randomUUID().toString().replace("-", "").take(16) + DOMAIN
    }

    fun sampleWrites(key: SecretKey, salt: String): List<PendingWrite> {
        val login = SecretContent("Example login", "https://example.com", "alex@example.com", "Sample password only")
        val otp = SecretContent("Example 2FA", "https://example.com", secret = "JBSWY3DPEHPK3PXP")
        return listOf("LOGIN_CREDENTIALS" to login, "TOTP" to otp).map { (kind, item) ->
            PendingWrite(operation = "create", id = UUID.randomUUID().toString(), kind = kind,
                encrypted = AuthierCrypto.encrypt(key, vaultJson.encodeToString(item), salt))
        }
    }
}
