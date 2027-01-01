package dev.authier.android

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Sync
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LifecycleResumeEffect
import kotlinx.coroutines.delay
import androidx.lifecycle.compose.collectAsStateWithLifecycle

@Composable
internal fun hasSmsPermission(): Boolean {
    val context = LocalContext.current
    fun granted() = ContextCompat.checkSelfPermission(context, Manifest.permission.RECEIVE_SMS) == PackageManager.PERMISSION_GRANTED
    var permitted by remember { mutableStateOf(granted()) }
    LifecycleResumeEffect(context) {
        permitted = granted()
        onPauseOrDispose { }
    }
    return permitted
}

@Composable
internal fun SmsRelaySettings(state: VaultUiState, model: VaultViewModel) {
    val context = LocalContext.current
    val permitted = state.demo || hasSmsPermission()
    var denied by remember { mutableStateOf(false) }
    var showDisclosure by remember { mutableStateOf(false) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        denied = !granted
        if (granted) model.setSmsRelay(true)
    }
    val active = state.smsRelayEnabled && permitted
    fun toggle(enabled: Boolean) {
        when {
            !enabled -> {
                model.setSmsRelay(false)
                // Stop receiving text messages at all once Authier no longer needs them.
                if (Build.VERSION.SDK_INT >= 33 && !state.demo) context.revokeSelfPermissionOnKill(Manifest.permission.RECEIVE_SMS)
            }
            state.demo -> model.setSmsRelay(true)
            else -> showDisclosure = true
        }
    }
    if (showDisclosure) AlertDialog(
        onDismissRequest = { showDisclosure = false },
        title = { Text("Allow cross-device SMS code sync?") },
        text = {
            Text(
                "Authier uses SMS access (RECEIVE_SMS) to detect verification codes in new text messages, even while the app is in the background. Sync stops when your vault locks.\n\n" +
                    "Your phone encrypts the code, sender and time for your paired Authier browser extensions. The server keeps this encrypted data for 10 minutes. Message bodies stay on this phone.\n\n" +
                    "Turn off sync anytime in Devices."
            )
        },
        confirmButton = {
            TextButton({
                showDisclosure = false
                if (permitted) model.setSmsRelay(true) else permission.launch(Manifest.permission.RECEIVE_SMS)
            }) { Text("Agree & Continue") }
        },
        dismissButton = {
            TextButton({ showDisclosure = false }) { Text("Decline") }
        }
    )
    SettingSection("CROSS-DEVICE SMS CODE SYNC", "Receive SMS verification codes in your Authier browser extension. Only the code, sender and time sync, end-to-end encrypted for 10 minutes.") {
        val browsers = state.devices.filter { it.isBrowser }
        if (browsers.isNotEmpty()) {
            Text("Paired · " + browsers.joinToString { it.name }, color = Mint, style = MaterialTheme.typography.bodySmall)
        } else {
            Text("Sign in to the Authier extension on Chrome, Firefox or Edge, then refresh Devices.", color = Muted, style = MaterialTheme.typography.bodySmall)
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Sync SMS codes to desktop browsers", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
            Switch(active, ::toggle, enabled = !state.busy, colors = SwitchDefaults.colors(checkedTrackColor = Mint))
        }
        if (active) {
            SmsTransferStatus()
            SmsModelDownloadStatus(state.demo)
        } else Text("Enabling sync downloads 145 MB of additional language support once.", color = Muted, style = MaterialTheme.typography.bodySmall)
        if (denied && !permitted) {
            Text("Android did not allow Authier to receive text messages. Allow SMS access in app settings to sync codes.", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
            TextButton({ context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}"))) }) { Text("Open app settings") }
        }
        if (active && state.lockTimeoutSeconds == 0) Text("Your vault locks as soon as Authier leaves the screen, so codes cannot sync. Choose a longer automatic lock in Settings.", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
        else Text("Keep the vault unlocked. Open the extension and look under From your phone.", color = Muted, style = MaterialTheme.typography.bodySmall)
    }
}

internal val DeviceInfo.isBrowser: Boolean
    get() = !isCurrent && logoutAt == null && (name.contains("extension", ignoreCase = true) ||
        platform.lowercase() in setOf("chrome", "firefox", "edge", "browser", "chromium"))

@Composable
private fun SmsTransferStatus() {
    val recent by SmsCodeRelay.recentSync.collectAsStateWithLifecycle()
    LaunchedEffect(recent) {
        val notice = recent ?: return@LaunchedEffect
        delay((notice.expiresAt - System.currentTimeMillis()).coerceAtLeast(0))
        SmsCodeRelay.expire(notice.id)
    }
    val message = when (val notice = recent) {
        null -> "Waiting for an incoming verification SMS"
        else -> if (notice.uploaded) "Code from ${notice.sender} ready in the extension" else "Sending encrypted code from ${notice.sender}…"
    }
    Surface(color = Mint.copy(alpha = .12f), shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
        Row(Modifier.padding(horizontal = 12.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Icon(if (recent?.uploaded == true) Icons.Outlined.CheckCircle else Icons.Outlined.Sync, null, tint = Mint, modifier = Modifier.size(18.dp))
            Text(message, color = Mint, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Medium)
        }
    }
}
