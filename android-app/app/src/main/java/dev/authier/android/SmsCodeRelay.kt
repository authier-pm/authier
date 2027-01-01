package dev.authier.android

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony
import androidx.core.app.NotificationCompat
import androidx.work.*
import dev.authier.android.crypto.AuthierCrypto
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import java.util.UUID
import java.util.concurrent.TimeUnit
import javax.crypto.SecretKey

/** Plaintext of a relayed code, matching shared/relayedVerificationCode.ts. */
@Serializable
internal data class RelayedCodePayload(val v: Int = 1, val code: String, val sender: String, val receivedAt: Long)

/** In-memory only status for confirming cross-device SMS sync in the UI; never persisted or logged. */
internal data class RelayedSmsNotice(val id: String, val sender: String, val expiresAt: Long, val uploaded: Boolean = false)

object SmsCodeRelay {
    const val LIFETIME_MS = 10 * 60 * 1000L
    private const val CHANNEL = "sms-code-relay"
    private val mutableRecentSync = MutableStateFlow<RelayedSmsNotice?>(null)
    internal val recentSync: StateFlow<RelayedSmsNotice?> = mutableRecentSync.asStateFlow()

    internal fun recordQueued(id: String, sender: String, expiresAt: Long) {
        mutableRecentSync.value = RelayedSmsNotice(id, senderLabel(sender), expiresAt)
    }

    internal fun recordUploaded(id: String) {
        // A delayed retry must never overwrite a newer notice or restore one after lock.
        mutableRecentSync.update { if (it?.id == id) it.copy(uploaded = true) else it }
    }

    internal fun clearRecent() {
        mutableRecentSync.value = null
    }

    internal fun expire(id: String) {
        mutableRecentSync.update { it?.takeUnless { notice -> notice.id == id } }
    }

    internal fun senderLabel(address: String): String =
        address.replace(Regex("\\s+"), " ").trim().take(64).ifBlank { "Unknown sender" }

    /** Only the code and sender leave the phone, encrypted with the vault key. */
    internal fun encrypt(key: SecretKey, encryptionSalt: String, code: String, sender: String, receivedAt: Long): String =
        AuthierCrypto.encrypt(key, vaultJson.encodeToString(RelayedCodePayload(code = code, sender = senderLabel(sender), receivedAt = receivedAt)), encryptionSalt)

    /**
     * Called for each incoming SMS. Relays only when enabled, signed in and unlocked:
     * a valid timed unlock provides the key without prompting, a locked vault sends nothing.
     */
    suspend fun relay(context: Context, sender: String, body: String, receivedAt: Long = System.currentTimeMillis()) {
        val snapshot = VaultStore(context).read()
        if (!snapshot.relaySmsCodes || snapshot.sealedTokens.isBlank()) return
        if (VaultUnlockStore(context).restore(snapshot) == null) return
        val code = AndroidSmsCodeExtractor.extract(context, body) ?: return
        // Inference can outlive a timed unlock or a settings change. Recheck both.
        val current = VaultStore(context).read()
        if (!current.relaySmsCodes || current.sealedTokens != snapshot.sealedTokens) return
        val key = VaultUnlockStore(context).restore(current) ?: return
        val encrypted = encrypt(key, snapshot.encryptionSalt, code, sender, receivedAt)
        val id = UUID.randomUUID().toString()
        val expiresAt = receivedAt + LIFETIME_MS
        recordQueued(id, sender, expiresAt)
        SmsCodeRelayWorker.enqueue(context, id, encrypted, expiresAt, current.deviceId)
    }

    internal fun notification(context: Context): Notification {
        context.getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, "Sending SMS codes to browsers", NotificationManager.IMPORTANCE_LOW)
        )
        return NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("Sending verification code")
            .setContentText("Your browser receives it end-to-end encrypted.")
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
    }
}

class SmsCodeReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
        // Long texts arrive in several parts from the same sender.
        val messages = Telephony.Sms.Intents.getMessagesFromIntent(intent).orEmpty()
            .groupBy { it.displayOriginatingAddress.orEmpty() }
            .mapValues { (_, parts) -> parts.joinToString("") { it.displayMessageBody.orEmpty() } }
        if (messages.isEmpty()) return
        val pending = goAsync()
        val app = context.applicationContext
        CoroutineScope(Dispatchers.Default).launch {
            // An exception here would crash Authier whenever any text message arrives.
            try {
                messages.forEach { (sender, body) -> SmsCodeRelay.relay(app, sender, body) }
            } catch (error: Exception) {
                android.util.Log.w("Authier", "SMS code was not relayed (${error.javaClass.simpleName})")
            } finally {
                pending.finish()
            }
        }
    }
}

/** Uploads ciphertext only after rechecking the opt-in, unlock and expiry on every attempt. */
class SmsCodeRelayWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val id = inputData.getString(ID) ?: return Result.failure()
        val encrypted = inputData.getString(ENCRYPTED) ?: return Result.failure()
        val deviceId = inputData.getString(DEVICE_ID) ?: return Result.success()
        val expiresAt = inputData.getLong(EXPIRES_AT, 0)
        return try {
            val sent = withSavedSession(VaultStore(applicationContext), allowed = { snapshot ->
                snapshot.deviceId == deviceId && snapshot.relaySmsCodes && System.currentTimeMillis() < expiresAt &&
                    VaultUnlockStore(applicationContext).restore(snapshot) != null
            }) { api -> api.relayVerificationCode(id, encrypted) }
            if (sent != null) SmsCodeRelay.recordUploaded(id) else SmsCodeRelay.expire(id)
            Result.success()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            // Retries reuse the id, so the server stores the code once. Never log the ciphertext.
            android.util.Log.w("Authier", "SMS code relay pending (${error.javaClass.simpleName})")
            if (error is ApiFailure && error.status in 400..499 && error.status != 408) {
                SmsCodeRelay.expire(id)
                Result.failure()
            } else Result.retry()
        }
    }

    // Android 11 and older run expedited work as a foreground service.
    override suspend fun getForegroundInfo() = ForegroundInfo(NOTIFICATION_ID, SmsCodeRelay.notification(applicationContext))

    companion object {
        private const val ID = "id"
        private const val ENCRYPTED = "encrypted"
        private const val EXPIRES_AT = "expiresAt"
        private const val DEVICE_ID = "deviceId"
        private const val NOTIFICATION_ID = 7_104

        fun enqueue(context: Context, id: String, encrypted: String, expiresAt: Long, deviceId: String) {
            val work = OneTimeWorkRequestBuilder<SmsCodeRelayWorker>()
                .setInputData(workDataOf(ID to id, ENCRYPTED to encrypted, EXPIRES_AT to expiresAt, DEVICE_ID to deviceId))
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                .setBackoffCriteria(BackoffPolicy.LINEAR, WorkRequest.MIN_BACKOFF_MILLIS, TimeUnit.MILLISECONDS)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork("relay-sms-code-$id", ExistingWorkPolicy.KEEP, work)
        }
    }
}
