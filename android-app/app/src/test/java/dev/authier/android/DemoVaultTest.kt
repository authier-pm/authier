package dev.authier.android

import dev.authier.android.crypto.AuthierCrypto
import java.util.Base64
import javax.crypto.spec.SecretKeySpec
import org.junit.Assert.*
import org.junit.Test

class DemoVaultTest {
    @Test fun `only the reserved alias can start a demo and each gets a separate pairing address`() {
        assertTrue(DemoVault.isAlias("  Demo@AUTHIER.invalid "))
        assertFalse(DemoVault.isAlias("demo@authier.pm"))
        val first = DemoVault.newAddress(VaultSnapshot())
        val second = DemoVault.newAddress(VaultSnapshot())
        assertNotEquals(first, second)
        assertTrue(isRecoveryEmail(first))
        assertTrue(DemoVault.isSample(first))
        assertFalse(DemoVault.isAlias(first))
    }

    @Test fun `demo sign-in cannot take over a device with a vault or unsynced data`() {
        listOf(
            VaultSnapshot(email = "test@example.com"),
            VaultSnapshot(sealedTokens = "sealed"),
            VaultSnapshot(authSecretEncrypted = "locked"),
            VaultSnapshot(secrets = listOf(SecretRecord("id", "encrypted", "TOTP", 1, "now"))),
            VaultSnapshot(outbox = listOf(PendingWrite(operation = "delete", id = "uncommitted"))),
        ).forEach { snapshot ->
            assertThrows(IllegalArgumentException::class.java) { DemoVault.newAddress(snapshot) }
        }
    }

    @Test fun `sample records enter normal sync encrypted under the new vault key`() {
        val key = SecretKeySpec(ByteArray(32) { it.toByte() }, "AES")
        val salt = Base64.getEncoder().encodeToString(ByteArray(16) { 5 })
        val writes = DemoVault.sampleWrites(key, salt)
        assertEquals(setOf("LOGIN_CREDENTIALS", "TOTP"), writes.map { it.kind }.toSet())
        assertEquals(2, writes.map { it.id }.distinct().size)
        writes.forEach {
            assertEquals("create", it.operation)
            val encrypted = requireNotNull(it.encrypted)
            assertFalse(encrypted.contains("Example"))
            val item = vaultJson.decodeFromString<SecretContent>(AuthierCrypto.decrypt(key, encrypted))
            assertTrue(item.label.startsWith("Example"))
        }
    }
}
