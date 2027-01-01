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
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle

@Composable
internal fun SmsRelaySettings(state: VaultUiState, model: VaultViewModel) {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    fun hasPermission() = state.demo ||
        ContextCompat.checkSelfPermission(context, Manifest.permission.RECEIVE_SMS) == PackageManager.PERMISSION_GRANTED
    var permitted by remember { mutableStateOf(hasPermission()) }
    var denied by remember { mutableStateOf(false) }
    var showDisclosure by remember { mutableStateOf(false) }
    val recentSync by SmsCodeRelay.recentSync.collectAsStateWithLifecycle()
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        permitted = granted
        denied = !granted
        if (granted) model.setSmsRelay(true)
    }
    DisposableEffect(lifecycle) {
        // The permission can change in Android settings while Authier is in the background.
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_RESUME) permitted = hasPermission() }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    val active = state.smsRelayEnabled && permitted
    fun toggle(enabled: Boolean) {
        when {
            !enabled -> {
                model.setSmsRelay(false)
                // Stop receiving text messages at all once Authier no longer needs them.
                if (Build.VERSION.SDK_INT >= 33 && !state.demo) context.revokeSelfPermissionOnKill(Manifest.permission.RECEIVE_SMS)
            }
            permitted -> model.setSmsRelay(true)
            else -> showDisclosure = true
        }
    }
    if (showDisclosure) AlertDialog(
        onDismissRequest = { showDisclosure = false },
        title = { Text("Allow cross-device SMS code sync?") },
        text = {
            Text(
                "Authier uses the RECEIVE_SMS permission to detect incoming SMS verification codes on this phone and synchronize them end-to-end encrypted to your paired Authier desktop browser extensions (Chrome, Firefox, Edge).\n\nOnly the verification code, sender label, and timestamp are encrypted with your vault key and synced temporarily (auto-deleted after 10 minutes). Other messages are discarded locally and never leave this phone. Sync pauses whenever your vault is locked."
            )
        },
        confirmButton = {
            TextButton({
                showDisclosure = false
                permission.launch(Manifest.permission.RECEIVE_SMS)
            }) { Text("Agree & Continue") }
        },
        dismissButton = {
            TextButton({ showDisclosure = false }) { Text("Decline") }
        }
    )
    SettingSection("CROSS-DEVICE SMS CODE SYNC", "Synchronize incoming SMS verification codes from this phone to your paired Authier desktop browser extensions (Chrome, Firefox, Edge), end-to-end encrypted. Codes expire after 10 minutes; non-code texts never leave your phone.") {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Sync SMS codes to desktop browsers", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
            Switch(active, ::toggle, enabled = !state.busy, colors = SwitchDefaults.colors(checkedTrackColor = Mint))
        }
        if (active) {
            val freshSync = recentSync?.takeIf { System.currentTimeMillis() - it.syncedAt < SmsCodeRelay.LIFETIME_MS }
            Surface(color = Mint.copy(alpha = .12f), shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
                Row(Modifier.padding(horizontal = 12.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(if (freshSync != null) Icons.Outlined.CheckCircle else Icons.Outlined.Sync, null, tint = Mint, modifier = Modifier.size(18.dp))
                    Text(
                        if (freshSync != null) "Synced SMS code to desktop browsers · from ${freshSync.sender}"
                        else "Active · waiting for incoming SMS verification codes",
                        color = Mint, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Medium,
                    )
                }
            }
            SmsModelDownloadStatus(state.demo)
        } else Text("Enabling downloads additional language support once (145 MB). SMS text stays on this phone.", color = Muted, style = MaterialTheme.typography.bodySmall)
        if (denied) {
            Text("Android did not allow Authier to receive text messages. Allow SMS access in app settings to sync codes.", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
            TextButton({ context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}"))) }) { Text("Open app settings") }
        }
        if (active && state.lockTimeoutSeconds == 0) Text("Your vault locks as soon as Authier leaves the screen, so codes cannot sync. Choose a longer automatic lock in Settings.", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
        else Text("A locked vault syncs nothing. Open the Authier browser extension on desktop to view synced codes.", color = Muted, style = MaterialTheme.typography.bodySmall)
    }
}
