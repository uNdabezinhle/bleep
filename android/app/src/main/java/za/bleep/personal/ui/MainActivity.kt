package za.bleep.personal.ui

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.MediaRecorder
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.animation.animateColorAsState
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.IconButton
import androidx.compose.foundation.Canvas
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.widthIn
import androidx.compose.ui.Alignment
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import za.bleep.personal.BleepApp
import za.bleep.personal.R
import za.bleep.personal.net.RegionMismatch
import za.bleep.personal.net.Relay
import za.bleep.personal.protocol.Bytes
import za.bleep.personal.protocol.ChatMsg
import za.bleep.personal.protocol.Crypto
import za.bleep.personal.protocol.Erased
import za.bleep.personal.protocol.Guardian
import za.bleep.personal.protocol.Hit
import za.bleep.personal.protocol.LaterQueue
import za.bleep.personal.protocol.Peer
import za.bleep.personal.protocol.Polls
import za.bleep.personal.protocol.QuietHours
import za.bleep.personal.protocol.optionsOf
import za.bleep.personal.protocol.votesOf
import za.bleep.personal.protocol.REGION
import za.bleep.personal.protocol.Session
import za.bleep.personal.protocol.StatusItem
import org.webrtc.EglBase
import org.webrtc.SurfaceViewRenderer
import org.webrtc.VideoTrack
import java.io.File

private val Ink = Color(0xFF101827)
private val Paper = Color(0xFF1B273A)
private val Amber = Color(0xFF77BAFF)
private val TextC = Color(0xFFF1F5FF)
private val Mute = Color(0xFFB3C2D9)
private val Bad = Color(0xFFD46767)

class MainActivity : ComponentActivity() {
    private var registerLink by mutableStateOf<android.net.Uri?>(null)

    private fun receiveLink(incoming: android.content.Intent) {
        val uri = incoming.data ?: return
        if (incoming.action == android.content.Intent.ACTION_VIEW && uri.scheme == "https" &&
            uri.host == "bleep.de5.net" && uri.path == "/register" && uri.port in listOf(-1, 443)) {
            registerLink = uri
            incoming.data = null
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        receiveLink(intent)
        window.setFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE, android.view.WindowManager.LayoutParams.FLAG_SECURE)
        val app = application as BleepApp
        setContent { BleepRoot(app, registerLink) { registerLink = null } }
    }

    override fun onNewIntent(intent: android.content.Intent) {
        super.onNewIntent(intent)
        receiveLink(intent)
    }
}

@Composable
fun BleepRoot(app: BleepApp, registerLink: android.net.Uri? = null, consumeLink: () -> Unit = {}) {
    val session = remember { Session(Relay()) }
    var gate by remember { mutableStateOf(if (app.vault.exists()) "lock" else "setup") }
    var err by remember { mutableStateOf("") }
    var tick by remember { mutableStateOf(0) }
    var pin by remember { mutableStateOf("") }
    var lastTouch by remember { mutableStateOf(System.currentTimeMillis()) }
    val scope = rememberCoroutineScope()
    val ctx = androidx.compose.ui.platform.LocalContext.current
    var verificationStatus by remember { mutableStateOf("") }
    LaunchedEffect(registerLink) {
        val token = registerLink?.getQueryParameter("confirm")?.takeIf { it.isNotBlank() }
            ?: return@LaunchedEffect
        verificationStatus = "Verifying email…"
        try {
            withContext(Dispatchers.IO) { Session(Relay("https://bleep.de5.net")).confirmAddress(token) }
            verificationStatus = "Email verified. You can sign in to your Bleep account."
        } catch (failure: Exception) {
            if (failure is kotlinx.coroutines.CancellationException) throw failure
            verificationStatus = failure.message ?: "Could not verify this link. Reopen the email to retry."
        }
        consumeLink()
    }
    fun persist() {
        if (pin.isNotEmpty() && session.ready) {
            app.live = session
            app.livePin = pin
            try { app.vault.save(pin, session.snapshot()) } catch (_: Exception) { }
        }
        tick++
    }
    LaunchedEffect(gate, session.listenBackground) {
        if (gate == "app" && session.listenBackground && pin.isNotEmpty()) {
            app.live = session
            app.livePin = pin
            ListenService.start(ctx)
        }
    }

    LaunchedEffect(gate) {
        if (gate != "app") return@LaunchedEffect
        lastTouch = System.currentTimeMillis()
        while (true) {
            delay(5000)
            val sec = session.autoLockSec
            if (sec > 0 && System.currentTimeMillis() - lastTouch > sec * 1000L) {
                persist()
                gate = "lock"
                break
            }
        }
    }

    val life = androidx.compose.ui.platform.LocalLifecycleOwner.current
    DisposableEffect(life, session) {
        val obs = androidx.lifecycle.LifecycleEventObserver { _, event ->
            session.uiResumed = event == androidx.lifecycle.Lifecycle.Event.ON_RESUME
            if (session.uiResumed) Notify.clearRing(ctx)
        }
        life.lifecycle.addObserver(obs)
        session.uiResumed = life.lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED)
        onDispose { life.lifecycle.removeObserver(obs) }
    }
    val call = remember { PhoneCall(ctx.applicationContext, session) }
    DisposableEffect(session) {
        session.onCall = { who, payload -> call.onSignal(who, payload) }
        onDispose {
            session.onCall = null
            call.hangup()
        }
    }
    var pendingCall by remember { mutableStateOf<Triple<Peer, String, Boolean>?>(null) }
    val askCall = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
        val job = pendingCall
        pendingCall = null
        if (job == null) return@rememberLauncherForActivityResult
        val (who, kind, answering) = job
        val micOk = result[Manifest.permission.RECORD_AUDIO] == true
        val camOk = kind != "video" || result[Manifest.permission.CAMERA] == true
        if (!micOk || !camOk) {
            call.error = "The microphone stays off until you allow it."
            return@rememberLauncherForActivityResult
        }
        if (answering) call.accept() else call.start(who, kind)
    }
    fun beginCall(who: Peer, kind: String, answering: Boolean) {
        val needCam = kind == "video"
        val micOk = ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        val camOk = !needCam || ContextCompat.checkSelfPermission(ctx, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        if (micOk && camOk) {
            if (answering) call.accept() else call.start(who, kind)
        } else {
            pendingCall = Triple(who, kind, answering)
            askCall.launch(
                if (needCam) arrayOf(Manifest.permission.RECORD_AUDIO, Manifest.permission.CAMERA)
                else arrayOf(Manifest.permission.RECORD_AUDIO),
            )
        }
    }
    Column(
        Modifier.fillMaxSize().background(Ink).pointerInput(Unit) {
            awaitPointerEventScope {
                while (true) {
                    val event = awaitPointerEvent(PointerEventPass.Initial)
                    if (event.changes.any { it.pressed }) lastTouch = System.currentTimeMillis()
                }
            }
        },
    ) {
        Row(
            Modifier.fillMaxWidth().padding(16.dp, 12.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text("BLEEP · personal", color = Amber, fontSize = 13.sp, fontFamily = FontFamily.Monospace)
            Text(REGION.replace("-", " · "), color = Amber, fontSize = 12.sp, fontFamily = FontFamily.Monospace)
        }
        if (call.phase != "idle") CallSheet(call, { beginCall(it, call.media, true) }, { call.hangup() })
        if (call.error.isNotBlank() && call.phase == "idle") Text(call.error, color = Bad, fontSize = 13.sp, modifier = Modifier.padding(horizontal = 16.dp))
        if (verificationStatus.isNotBlank()) Text(verificationStatus, color = TextC, modifier = Modifier.padding(horizontal = 16.dp))
        when (gate) {
            "setup" -> AccountPane(session, err, registerLink?.getQueryParameter("reset")) { p ->
                pin = p
                app.live = session
                app.livePin = p
                app.vault.save(p, session.snapshot())
                za.bleep.personal.store.Vault(ctx, pending = true).erase()
                gate = "app"
                err = ""
            }
            "lock" -> LockPane(err) { p ->
                err = ""
                pin = p
                scope.launch {
                    try {
                        val snap = app.vault.load(p)
                        app.live = session
                        app.livePin = p
                        withContext(Dispatchers.IO) {
                            session.restore(snap)
                            session.pullHistory()
                        }
                        gate = "app"
                    } catch (e: Erased) {
                        app.vault.erase()
                        gate = "setup"
                        err = "This device was erased. A phone that never contacts the box keeps its files. This one just did."
                    } catch (_: Exception) {
                        err = "Wrong PIN or damaged vault."
                    }
                }
            }
            "app" -> Box(Modifier.weight(1f).fillMaxWidth().navigationBarsPadding()) {
                AppPane(session, tick, { persist() }, { gate = "lock" }, { pin = it }, { who, kind -> beginCall(who, kind, false) }, {
                    call.hangup()
                    session.listenBackground = false
                    ListenService.stop(ctx)
                    app.live = null
                    app.livePin = ""
                    app.vault.erase()
                    gate = "setup"
                    err = "This device was erased. A phone that never contacts the box keeps its files. This one just did."
                })
            }
        }
    }
}

@Composable
fun AccountPane(session: Session, errIn: String, incomingReset: String? = null, onOpen: (String) -> Unit) {
    var mode by remember { mutableStateOf("signin") }
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var again by remember { mutableStateOf("") }
    var name by remember { mutableStateOf("") }
    var username by remember { mutableStateOf("") }
    var pin by remember { mutableStateOf("") }
    var resetToken by remember { mutableStateOf("") }
    var url by remember { mutableStateOf("https://bleep.de5.net") }
    var err by remember { mutableStateOf(errIn) }
    var notice by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var restoreAttempt by remember { mutableStateOf<Session.RestoreVerification?>(null) }
    var pendingLink by remember { mutableStateOf<Session.PendingLink?>(null) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(incomingReset) {
        if (!incomingReset.isNullOrBlank()) {
            resetToken = incomingReset
            url = "https://bleep.de5.net"
            mode = "reset"
        }
    }
    restoreAttempt?.let { attempt ->
        AndroidRestoreVerification(session, attempt, onVerified = { link ->
            restoreAttempt = null
            pendingLink = link
        }, onCancel = { restoreAttempt = null })
        return
    }
    pendingLink?.let { link ->
        AndroidLinkPane(session, link, onOpen) { pendingLink = null }
        return
    }
    Column(
        Modifier.verticalScroll(rememberScrollState()).padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(
            when (mode) {
                "signin" -> "Sign in"
                "reset" -> "New password"
                else -> "Create an account"
            },
            color = TextC,
            fontSize = 26.sp,
        )
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Image(painterResource(R.drawable.bleep_mark), contentDescription = null, modifier = Modifier.size(32.dp))
            Text("Bleep", color = Amber, fontSize = 22.sp)
        }
        Text("To open existing chats on this phone, link it from a device where Bleep is already open.", color = Mute)
        if (mode != "reset") {
            Row {
                TextButton(onClick = { mode = "signin" }) {
                    Text("Sign in", color = if (mode == "signin") Amber else Mute)
                }
                TextButton(onClick = { mode = "create" }) {
                    Text("Create an account", color = if (mode == "create") Amber else Mute)
                }
            }
        }
        if (mode != "reset") Field(if (mode == "signin") "Email or username" else "Email", email) { email = it }
        Field(if (mode == "reset") "New password" else "Password", password, password = true) { password = it }
        if (mode == "create") {
            Field("Password again", again, password = true) { again = it }
            Field("Username", username) { username = it.lowercase() }
            Text("Your username is published as your Bleep handle.", color = Mute)
            Field("Display name", name) { name = it }
        }
        if (mode != "reset") Field("Bleep lock PIN", pin, password = true) { pin = it }
        if (mode == "reset") Field("Reset token from the mail link", resetToken) { resetToken = it }
        Field("This box's URL", url) { url = it }
        if (err.isNotEmpty()) Text(err, color = Bad)
        if (notice.isNotEmpty()) Text(notice, color = Mute)
        AmberButton(
            when {
                busy -> "Working…"
                mode == "signin" -> "Open vault"
                mode == "reset" -> "Update password"
                else -> "Create account"
            },
        ) {
            if (busy) return@AmberButton
            err = ""
            notice = ""
            if (mode == "create") {
                if (password.length < 8) { err = "Password should be 8 characters or more."; return@AmberButton }
                if (password != again) { err = "Passwords do not match."; return@AmberButton }
                if (pin.length < 4) { err = "PIN should be 4 characters or more."; return@AmberButton }
                if (!Regex("[a-z][a-z0-9_]{2,23}").matches(username)) {
                    err = "Use 3 to 24 letters, digits, or underscores, starting with a letter."
                    return@AmberButton
                }
                if (name.isBlank()) { err = "Add a display name."; return@AmberButton }
                if (email.isBlank()) { err = "Enter an email."; return@AmberButton }
            }
            if (mode == "signin" && pin.length < 4) { err = "PIN should be 4 characters or more."; return@AmberButton }
            busy = true
            session.relayBase(url)
            scope.launch {
                try {
                    val link = withContext(Dispatchers.IO) {
                        when (mode) {
                            "reset" -> { session.completeReset(resetToken, password); null }
                            "signin" -> session.signIn(email, password)
                            else -> { session.signUp(email, password, name, Crypto.freshRecoverySeed(), username); null }
                        }
                    }
                    if (link != null) {
                        password = ""
                        pendingLink = link
                    } else if (mode == "reset") {
                        notice = "Password updated. The mailbox stays on the phone that already holds it."
                        mode = "signin"
                    } else if (mode == "create" && !session.ready) {
                        notice = session.lastDetail.ifBlank { "Check the inbox to confirm this address." }
                        mode = "signin"
                    } else {
                        if (session.lastDetail.isNotBlank()) notice = session.lastDetail
                        onOpen(pin)
                    }
                } catch (e: Session.RestoreVerification) {
                    password = ""
                    restoreAttempt = e
                } catch (e: RegionMismatch) {
                    err = e.message ?: "region"
                } catch (e: Exception) {
                    err = e.message ?: "failed"
                } finally {
                    busy = false
                }
            }
        }
        if (mode != "reset") TextButton(onClick = {
            if (email.isBlank()) { err = "Enter the email on the account."; return@TextButton }
            session.relayBase(url)
            scope.launch {
                try {
                    val res = withContext(Dispatchers.IO) { session.requestReset(email) }
                    notice = res.optString("detail")
                } catch (e: Exception) {
                    err = e.message ?: "failed"
                }
            }
        }) { Text("Forgot password", color = Mute) }
        if (mode != "reset") TextButton(onClick = { mode = "reset" }) { Text("I have a reset token", color = Mute) }
    }
}

@Composable
private fun AndroidRestoreVerification(
    session: Session,
    attempt: Session.RestoreVerification,
    onVerified: (Session.PendingLink) -> Unit,
    onCancel: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    var code by remember { mutableStateOf("") }
    var sent by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    fun perform(action: suspend () -> Unit) {
        if (busy) return
        busy = true
        error = ""
        scope.launch {
            try { action() }
            catch (failure: kotlinx.coroutines.CancellationException) { throw failure }
            catch (failure: Exception) { error = failure.message ?: "Email verification failed." }
            finally { busy = false }
        }
    }
    Column(Modifier.verticalScroll(rememberScrollState()).padding(24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text("Use my existing mailbox", color = TextC, fontSize = 26.sp)
        Text("Verify your email, then approve this device or use your saved recovery key.", color = TextC)
        if (sent) {
            Text("We sent a code to ${attempt.email}.", color = Mute)
            Field("Verification code", code) { code = it.filter { char -> char in '0'..'9' }.take(6) }
            TextButton(enabled = !busy && code.length == 6, onClick = {
                perform { onVerified(withContext(Dispatchers.IO) { session.verifyRestoreCode(attempt, code) }) }
            }) { Text("Verify code") }
        }
        TextButton(enabled = !busy, onClick = {
            perform {
                withContext(Dispatchers.IO) { session.sendRestoreCode(attempt) }
                sent = true
                code = ""
            }
        }) { Text(if (sent) "Resend code" else "Email me a code") }
        TextButton(onClick = onCancel) { Text("Back to sign in") }
        if (error.isNotEmpty()) Text(error, color = Bad)
    }
}

@Composable
private fun AndroidLinkPane(session: Session, link: Session.PendingLink, onOpen: (String) -> Unit, onCancel: () -> Unit) {
    val scope = rememberCoroutineScope()
    val context = androidx.compose.ui.platform.LocalContext.current
    val qr = remember(link) { qrBitmap(link.code.toString()) }
    var transfer by remember(link) { mutableStateOf<String?>(null) }
    var hasRecoveryKey by remember(link) { mutableStateOf(false) }
    var showRecoveryKey by remember(link) { mutableStateOf(false) }
    var recoveryKey by remember(link) { mutableStateOf("") }
    var pin by remember { mutableStateOf("") }
    var error by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var showBackup by remember { mutableStateOf(false) }
    var localVaultReady by remember(link) { mutableStateOf(false) }
    var passphrase by remember { mutableStateOf("") }
    val app = context.applicationContext as BleepApp
    val pendingVault = remember(app) { za.bleep.personal.store.Vault(app, pending = true) }
    val openBackup = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) scope.launch {
            busy = true
            try {
                withContext(Dispatchers.IO) {
                    val text = app.contentResolver.openInputStream(uri)?.bufferedReader()?.use { it.readText() }
                        ?: error("Could not read the export.")
                    session.finishLinkFromExport(link, app.vault.importBytes(passphrase, text))
                }
                onOpen(pin)
            } catch (ex: Exception) {
                error = ex.message ?: "Could not open the export."
            } finally {
                busy = false
            }
        }
    }
    LaunchedEffect(link, localVaultReady) {
        if (!localVaultReady) return@LaunchedEffect
        try {
            hasRecoveryKey = withContext(Dispatchers.IO) { runCatching { session.hasRecoveryKeyBackup(link) }.getOrDefault(false) }
            while (transfer == null) {
                transfer = withContext(Dispatchers.IO) { session.readLink(link) }
                if (transfer == null) delay(2000)
            }
        } catch (ex: kotlinx.coroutines.CancellationException) {
            throw ex
        } catch (ex: Exception) {
            error = ex.message ?: "Could not load the device link."
        }
    }
    Column(Modifier.verticalScroll(rememberScrollState()).padding(24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (!localVaultReady) {
            Text("Set up this device’s vault", color = TextC, fontSize = 26.sp)
            Text("Choose a local PIN. Link your existing vault to sync your chats and Bleep ID.", color = Mute)
            Field("Vault PIN", pin, password = true) { pin = it }
            TextButton(enabled = !busy && pin.length >= 4, onClick = {
                busy = true
                scope.launch {
                    try {
                        withContext(Dispatchers.IO) {
                            if (pendingVault.exists()) {
                                val stored = runCatching { pendingVault.load(pin) }
                                    .getOrElse { error("Enter the PIN you already set on this device.") }
                                check(stored.getString("mailbox") == link.code.mailbox) { "This local vault was set up for a different account." }
                            } else pendingVault.save(pin, org.json.JSONObject().put("mailbox", link.code.mailbox))
                        }
                        error = ""
                        localVaultReady = true
                    } catch (failure: Exception) {
                        if (failure is kotlinx.coroutines.CancellationException) throw failure
                        error = failure.message ?: "Could not set up the local vault."
                    } finally { busy = false }
                }
            }) { Text("Link existing vault", color = Amber) }
            if (error.isNotBlank()) Text(error, color = Bad)
            TextButton(enabled = !busy, onClick = {
                scope.launch {
                    withContext(Dispatchers.IO) { runCatching { session.cancelLink(link) } }
                    onCancel()
                }
            }) { Text("Back to sign in", color = Amber) }
            return@Column
        }
        Text(if (transfer == null) "Link existing vault" else "Device approved", color = TextC, fontSize = 26.sp)
        if (transfer == null) {
            Text("On an unlocked Bleep device, go to You → Link a device.", color = Mute)
            Image(qr.asImageBitmap(), "Device pairing QR code", Modifier.size(220.dp))
            TextButton(onClick = {
                val clipboard = context.getSystemService(android.content.ClipboardManager::class.java)
                clipboard.setPrimaryClip(android.content.ClipData.newPlainText("Bleep device link", link.code.toString()))
            }) { Text("Copy link code", color = Amber) }
            if (hasRecoveryKey) TextButton(enabled = !busy, onClick = { showRecoveryKey = !showRecoveryKey }) {
                Text("Recover with a recovery key", color = Amber)
            }
            if (showRecoveryKey) {
                Field("Recovery key", recoveryKey, password = true) { recoveryKey = it }
                Field("New vault PIN", pin, password = true) { pin = it }
                TextButton(enabled = !busy && pin.length >= 4 && recoveryKey.isNotBlank(), onClick = {
                    busy = true
                    scope.launch {
                        try {
                            withContext(Dispatchers.IO) { session.finishLinkFromRecoveryKey(link, recoveryKey) }
                            onOpen(pin)
                        } catch (ex: Exception) {
                            error = ex.message ?: "Could not open the backup."
                        } finally { busy = false; recoveryKey = "" }
                    }
                }) { Text("Open backed-up chats", color = Amber) }
            }
            TextButton(onClick = { showBackup = !showBackup }) { Text("Use an encrypted export", color = Amber) }
            if (showBackup) {
                Field("Export passphrase", passphrase, password = true) { passphrase = it }
                Field("New vault PIN", pin, password = true) { pin = it }
                TextButton(enabled = !busy && pin.length >= 4 && passphrase.isNotBlank(), onClick = {
                    openBackup.launch(arrayOf("application/json"))
                }) { Text("Choose encrypted export", color = Amber) }
            }
        } else {
            Field("Vault PIN", pin, password = true) { pin = it }
            AmberButton(if (busy) "Linking and syncing…" else "Link and sync vault") {
                val sealed = transfer ?: return@AmberButton
                if (busy || pin.length < 4) {
                    if (!busy) error = "PIN should be 4 characters or more."
                    return@AmberButton
                }
                busy = true
                scope.launch {
                    try {
                        withContext(Dispatchers.IO) { session.finishLink(link, sealed) }
                        onOpen(pin)
                    } catch (ex: Exception) {
                        error = ex.message ?: "Could not link this device."
                    } finally {
                        busy = false
                    }
                }
            }
        }
        if (error.isNotBlank()) Text(error, color = Bad)
        TextButton(enabled = !busy, onClick = {
            scope.launch {
                withContext(Dispatchers.IO) { runCatching { session.cancelLink(link) } }
                onCancel()
            }
        }) { Text("Back to sign in", color = Amber) }
    }
}

@Composable
fun LockPane(err: String, onUnlock: (String) -> Unit) {
    var pin by remember { mutableStateOf("") }
    Column(Modifier.padding(24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text("Bleep is locked", color = TextC, fontSize = 26.sp)
        Field("PIN", pin, password = true) { pin = it }
        if (err.isNotEmpty()) Text(err, color = Bad)
        AmberButton("Unlock") { onUnlock(pin) }
    }
}

@Composable
fun AppPane(session: Session, tick: Int, bump: () -> Unit, onLock: () -> Unit, onPin: (String) -> Unit, onStartCall: (Peer, String) -> Unit, onErased: () -> Unit) {
    var tab by remember { mutableStateOf("chats") }
    var peer by remember { mutableStateOf<Peer?>(null) }
    var groupId by remember { mutableStateOf<String?>(null) }
    var chamberId by remember { mutableStateOf<String?>(null) }
    var calendarTarget by remember { mutableStateOf<String?>(null) }
    var checkInGuest by remember { mutableStateOf<String?>(null) }
    var planSource by remember { mutableStateOf<PlanSource?>(null) }
    var jumpTo by remember { mutableStateOf<String?>(null) }
    var meetingReminder by remember { mutableStateOf<org.json.JSONObject?>(null) }
    val ctx = androidx.compose.ui.platform.LocalContext.current
    val scope = rememberCoroutineScope()
    DisposableEffect(session.captureNotice, peer?.mailboxId) {
        val open = peer
        if (Build.VERSION.SDK_INT < 34 || !session.captureNotice || open == null || ctx !is Activity) {
            return@DisposableEffect onDispose { }
        }
        val callback = Activity.ScreenCaptureCallback {
            scope.launch {
                withContext(Dispatchers.IO) { session.sendCapture(open) }
                bump()
            }
        }
        ctx.registerScreenCaptureCallback(ctx.mainExecutor, callback)
        onDispose { ctx.unregisterScreenCaptureCallback(callback) }
    }
    LaunchedEffect(session.token) {
        while (true) {
            delay(2500)
            if (session.uiResumed) {
                meetingReminder = session.nextMeetingReminder(active = meetingReminder)
            }
            try {
                withContext(Dispatchers.IO) {
                    session.poll()
                    session.pushHistory()
                }
                Notify.afterPoll(ctx, session)
                session.regionOk = true
                bump()
            } catch (_: Erased) {
                onErased()
            } catch (_: RegionMismatch) {
                session.regionOk = false
                bump()
            } catch (_: Exception) { }
        }
    }
    @Suppress("UNUSED_EXPRESSION")
    tick
    val threadOpen = peer != null || groupId != null || chamberId != null
    val entrance = remember { Animatable(1f) }
    LaunchedEffect(tab, threadOpen) {
        if (android.animation.ValueAnimator.areAnimatorsEnabled()) {
            entrance.snapTo(.72f)
            entrance.animateTo(1f, tween(160))
        } else {
            entrance.snapTo(1f)
        }
    }
    Column(Modifier.fillMaxSize()) {
        val reminder = meetingReminder
        val current = reminder?.let { session.meetings[it.optString("id")] }
        if (reminder != null && current != null && current.optLong("revision") == reminder.optLong("revision") &&
            !current.optBoolean("cancelled") && current.optJSONObject("response")?.optString("choice") != "declined" &&
            (if (current.optBoolean("checkIn")) !current.has("arrivedAt") else current.optLong("end") > System.currentTimeMillis())) {
            fun acknowledgeReminder() {
                session.acknowledgeMeetingReminder(current.optString("id"), current.optLong("revision"))
                meetingReminder = session.nextMeetingReminder()
                bump()
            }
            Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(if (current.optBoolean("checkIn")) "Check-in deadline passed. No arrival received." else "Upcoming BleepMeet", modifier = Modifier.weight(1f), color = TextC)
                TextButton(onClick = {
                    calendarTarget = current.optString("id")
                    peer = null; groupId = null; chamberId = null; tab = "calendar"; acknowledgeReminder()
                }) { Text(if (current.optBoolean("checkIn")) "View check-in" else "View meeting") }
                TextButton(onClick = { acknowledgeReminder() }) { Text("Dismiss") }
            }
        }
        Column(Modifier.weight(1f).graphicsLayer { alpha = entrance.value }) {
        if (!threadOpen) Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            val title = when (tab) {
                "updates" -> "Updates"
                "communities" -> "Communities"
                "calls" -> "Calls"
                "calendar" -> "BleepCalendar"
                "marketplace" -> "BleepMarketplace"
                "live" -> "BleepLive"
                "games" -> "BleepGames"
                "tools" -> "More"
                "me" -> "You"
                "report" -> "Guardian"
                "requests" -> "Requests"
                else -> "Chats"
            }
            Text(title, color = TextC, fontSize = 24.sp)
            Row {
                when (tab) {
                    "chats" -> TextButton(onClick = { tab = "requests" }) {
                        Text(if (session.requests.isEmpty()) "Requests" else "Requests · ${session.requests.size}", color = Amber)
                    }
                    "requests" -> TextButton(onClick = { tab = "chats" }) { Text("Back to chats", color = Amber) }
                    "calls" -> TextButton(onClick = { tab = "calendar" }) { Text("Schedule", color = Amber) }
                    "calendar" -> TextButton(onClick = { tab = "calls" }) { Text("Back to calls", color = Amber) }
                    "me" -> TextButton(onClick = { tab = "tools" }) { Text("More", color = Amber) }
                    "tools", "games" -> TextButton(onClick = { tab = "me" }) { Text("Back to You", color = Amber) }
                    "marketplace", "live" -> TextButton(onClick = { tab = "me" }) { Text("Back to You", color = Amber) }
                    "report" -> TextButton(onClick = { tab = "me" }) { Text("Back to You", color = Amber) }
                }
                TextButton(onClick = onLock) { Text("Lock", color = Mute) }
            }
        }
        when {
            peer != null || groupId != null || chamberId != null -> ThreadPane(
                session,
                peer,
                bump,
                groupId,
                chamberId,
                { chamberId = it; peer = null; groupId = null },
                { peer = null; groupId = null; chamberId = null },
                onStartCall,
                onCheckIn = { contact -> checkInGuest = contact.mailboxId; peer = null; tab = "calendar" },
                onPlan = { contact, message -> planSource = PlanSource(contact.mailboxId, message.id); peer = null; tab = "calendar" },
                jumpTo = jumpTo,
                onJumpUsed = { jumpTo = null },
            )
            tab == "me" -> MePane(session, bump, onPin, onErased)
            tab == "calls" -> DiallerPane(session, onStartCall)
            tab == "calendar" -> BleepCalendarPane(
                session, bump, onStartCall, planSource, { planSource = null }, checkInGuest, { checkInGuest = null },
                calendarTarget, { calendarTarget = null },
            ) { contact, message ->
                jumpTo = message.id; peer = contact; tab = "chats"
            }
            tab == "marketplace" -> MarketplacePane(session)
            tab == "live" -> BleepLivePane(session)
            tab == "games" -> BleepGamesPane()
            tab == "tools" -> Column(Modifier.padding(16.dp)) {
                Text("Bleep tools", color = TextC, fontSize = 22.sp)
                listOf("calendar" to "BleepCalendar", "marketplace" to "BleepMarketplace", "live" to "BleepLive", "games" to "BleepGames", "report" to "Guardian")
                    .forEach { (destination, label) -> TextButton(onClick = { tab = destination }) { Text(label, color = Amber) } }
            }
            tab == "communities" -> CommunitiesPane(session)
            tab == "requests" -> RequestsPane(
                session,
                bump,
                { groupId = it; tab = "chats" },
                { chamberId = it; tab = "chats" },
                { id -> peer = session.peers[id]; tab = "chats" },
            )
            tab == "report" -> GuardianReport(session, bump, { tab = "me" }, { tab = "chats" })
            else -> ChatsPane(
                session,
                bump,
                { peer = it; groupId = null; chamberId = null },
                { groupId = it; peer = null; chamberId = null },
                { chamberId = it; peer = null; groupId = null },
                updatesOnly = tab == "updates",
            )
        }
        }
        if (!threadOpen) Row(
            Modifier.fillMaxWidth().height(68.dp).background(Ink).selectableGroup().padding(horizontal = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            listOf(
                Triple("chats", "Chats", "M5 5h14v11H8l-3 3z"),
                Triple("updates", "Updates", "M4 12h4l3-7 3 14 3-7h3"),
                Triple("communities", "Communities", "M4 5h7v6H4z M13 5h7v6h-7z M4 13h7v6H4z M13 13h7v6h-7z"),
                Triple("calls", "Calls", "M6 4h4l1 5-2 2 4 4 2-2 5 1v4c0 1-1 2-2 2C10 20 4 14 4 6c0-1 1-2 2-2z"),
                Triple("me", "You", "M12 12a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M6 19c1-4 11-4 12 0"),
            ).forEach { (id, label, path) ->
                val active = id == tab || id == "chats" && tab == "requests" || id == "me" && tab in setOf("report", "marketplace", "live", "tools", "games") || id == "calls" && tab == "calendar"
                val pill by animateColorAsState(
                    if (active) Color(0xFF263F61) else Color.Transparent, tween(150), label = "Navigation highlight",
                )
                Column(
                    Modifier.weight(1f).height(60.dp).selectable(active, role = Role.Tab, onClick = { tab = id }),
                    horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center,
                ) {
                    Box(Modifier.size(width = 46.dp, height = 28.dp).background(pill, RoundedCornerShape(16.dp)),
                        contentAlignment = Alignment.Center) {
                        ActionIcon("", path, if (active) Amber else Mute)
                    }
                    Text(label, color = if (active) TextC else Mute, fontSize = 12.sp, maxLines = 1)
                }
            }
        }
    }
}

@Composable
fun MePane(session: Session, bump: () -> Unit, onPin: (String) -> Unit, onErased: () -> Unit) {
    val code = Crypto.bleepCode(session.id)
    val short = session.shortId?.let { Crypto.formatShortId(it) }.orEmpty()
    val qr = remember(short.ifBlank { code }) { qrBitmap(short.ifBlank { code }) }
    var showLong by remember { mutableStateOf(false) }
    val app = androidx.compose.ui.platform.LocalContext.current.applicationContext as BleepApp
    val scope = rememberCoroutineScope()
    var pass by remember { mutableStateOf("") }
    var note by remember { mutableStateOf("") }
    var currentPass by remember { mutableStateOf("") }
    var nextPass by remember { mutableStateOf("") }
    var nextPin by remember { mutableStateOf("") }
    var deviceRows by remember { mutableStateOf(org.json.JSONArray()) }
    var backupStatus by remember { mutableStateOf<org.json.JSONObject?>(null) }
    var recoveryCandidate by remember { mutableStateOf("") }
    var recoveryConfirmation by remember { mutableStateOf("") }
    var recoveryPin by remember { mutableStateOf("") }
    var recoveryBusy by remember { mutableStateOf(false) }
    LaunchedEffect(session.token) {
        backupStatus = withContext(Dispatchers.IO) { runCatching { session.recoveryBackupStatus() }.getOrNull() }
    }
    val create = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        scope.launch {
            try {
                val bytes = app.vault.exportBytes(pass, session.snapshot())
                app.contentResolver.openOutputStream(uri)?.use { it.write(bytes) }
                note = "Export written. Chambers were not a second file. Passphrase cannot be skipped."
            } catch (e: Exception) {
                note = e.message ?: "export failed"
            }
        }
    }
    val open = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        scope.launch {
            try {
                val text = app.contentResolver.openInputStream(uri)?.bufferedReader()?.readText() ?: error("empty")
                val snap = app.vault.importBytes(pass, text)
                withContext(Dispatchers.IO) { session.restore(snap) }
                app.vault.save(pass.takeIf { it.length >= 4 } ?: "restored", snap)
                note = "Restored. Re-check safety numbers — this is a new device as far as peers know."
                bump()
            } catch (e: Exception) {
                note = e.message ?: "import failed"
            }
        }
    }
    val photo = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        scope.launch {
            try {
                val bytes = withContext(Dispatchers.IO) {
                    val raw = app.contentResolver.openInputStream(uri)?.use { it.readBytes() } ?: ByteArray(0)
                    shrinkJpeg(raw, 512)
                }
                withContext(Dispatchers.IO) { session.setProfilePhoto(bytes) }
                note = "This photo is sealed to people you accepted. There is no public photo."
                bump()
            } catch (e: Exception) {
                note = e.message ?: "photo failed"
            }
        }
    }
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text(session.id.displayName, color = TextC, fontSize = 22.sp)
        ApproveAndroidLink(session)
        JpegFace(session.avatarB64, 96)
        Text("This photo is sealed to people you accepted. There is no public photo.", color = Mute, fontSize = 12.sp)
        TextButton(onClick = { photo.launch("image/*") }) { Text("Choose profile photo", color = Amber) }
        if (!session.avatarB64.isNullOrBlank()) {
            TextButton(onClick = {
                scope.launch {
                    withContext(Dispatchers.IO) { session.clearProfilePhoto() }
                    note = "Profile photo removed."
                    bump()
                }
            }) { Text("Remove profile photo", color = Mute) }
        }
        Text("Eight characters. A hyphen is optional. First contact is a request.", color = Mute)
        Image(qr.asImageBitmap(), "Bleep QR", Modifier.size(200.dp).background(Color.White).padding(8.dp))
        Text(if (short.isBlank()) "…" else short, color = Amber, fontSize = 28.sp, fontFamily = FontFamily.Monospace)
        TextButton(onClick = { showLong = !showLong }) { Text(if (showLong) "Hide long code" else "Long code", color = Mute) }
        if (showLong) Text(code, color = Mute, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
        TextButton(onClick = {
            session.captureNotice = !session.captureNotice
            bump()
        }) { Text(if (session.captureNotice) "Capture note on" else "Capture note off", color = Amber) }
        Text(
            if (session.captureNotice) "If this phone captures the screen, this chat gets a note."
            else "A capture on their side is not reported.",
            color = Mute,
            fontSize = 12.sp,
        )
        if (backupStatus?.optBoolean("allows_recovery_key") == true) {
            Text("Vault recovery", color = TextC)
            if (recoveryCandidate.isEmpty()) {
                TextButton(onClick = {
                    recoveryCandidate = Bytes.b64e(Bytes.random(32))
                }) { Text(if (backupStatus?.optBoolean("ready") == true) "Replace vault backup" else "Set up recovery key") }
            } else {
                Text("Save this key somewhere private, then enter it again to confirm.", color = TextC)
                SelectionContainer { Text(recoveryCandidate, color = Amber) }
                Field("Confirm recovery key", recoveryConfirmation, password = true) { recoveryConfirmation = it }
                Field("Vault PIN", recoveryPin, password = true) { recoveryPin = it }
                TextButton(enabled = !recoveryBusy && recoveryConfirmation.trim() == recoveryCandidate && recoveryPin.isNotEmpty(), onClick = {
                    recoveryBusy = true
                    scope.launch {
                        try {
                            val version = backupStatus?.optString("version")?.takeIf { it.isNotBlank() && it != "null" }
                            withContext(Dispatchers.IO) {
                                check(runCatching { app.vault.load(recoveryPin) }.isSuccess) { "Could not verify your vault PIN." }
                                session.saveRecoveryBackup(recoveryCandidate, version)
                            }
                            recoveryCandidate = ""
                            recoveryConfirmation = ""
                            backupStatus = withContext(Dispatchers.IO) { session.recoveryBackupStatus() }
                            note = "Recovery key backup saved."
                        } catch (error: kotlinx.coroutines.CancellationException) { throw error }
                        catch (error: Exception) { note = error.message ?: "Could not save the recovery backup." }
                        finally { recoveryPin = ""; recoveryBusy = false }
                    }
                }) { Text("Save recovery backup") }
                TextButton(enabled = !recoveryBusy, onClick = {
                    recoveryCandidate = ""; recoveryConfirmation = ""; recoveryPin = ""
                }) { Text("Cancel") }
            }
        }
        val listenCtx = androidx.compose.ui.platform.LocalContext.current
        val askListen = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            if (!granted) return@rememberLauncherForActivityResult
            session.listenBackground = true
            app.live = session
            ListenService.start(listenCtx)
            bump()
        }
        TextButton(onClick = {
            if (session.listenBackground) {
                session.listenBackground = false
                ListenService.stop(listenCtx)
                bump()
                return@TextButton
            }
            if (Build.VERSION.SDK_INT >= 33) {
                val perm = android.Manifest.permission.POST_NOTIFICATIONS
                if (listenCtx.checkSelfPermission(perm) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                    askListen.launch(perm)
                    return@TextButton
                }
            }
            session.listenBackground = true
            app.live = session
            ListenService.start(listenCtx)
            bump()
        }) { Text(if (session.listenBackground) "Stop listening" else "Listen in the background", color = Amber) }
        Text("Checks for mail about every 20 seconds while Bleep stays in the background. The notice says Bleep. It does not include the message or the sender. Listening stops if the phone stops the app. A call rings on this phone while Bleep is listening. It does not ring after the app is stopped.", color = Mute, fontSize = 12.sp)
        Text("Alert sound plays on this phone. It does not say who sent the message.", color = Mute, fontSize = 12.sp)
        TextButton(onClick = {
            session.alertSound = !session.alertSound
            bump()
        }) { Text(if (session.alertSound) "Alert sound on" else "Alert sound off", color = Amber) }
        var quietFrom by remember { mutableStateOf(QuietHours.clock(session.quietStartMin)) }
        var quietUntil by remember { mutableStateOf(QuietHours.clock(session.quietEndMin)) }
        Text("Quiet hours silence the alert and the ring. Messages still arrive. These hours stay on this phone.", color = Mute, fontSize = 12.sp)
        Field("Quiet from", quietFrom) { quietFrom = it }
        Field("Quiet until", quietUntil) { quietUntil = it }
        TextButton(onClick = {
            session.quietStartMin = QuietHours.parseClock(quietFrom)
            session.quietEndMin = QuietHours.parseClock(quietUntil)
            bump()
        }) { Text("Save quiet hours", color = Amber) }
        TextButton(onClick = {
            session.guardianMode = when (session.guardianMode) {
                "off" -> "warn"
                "warn" -> "strict"
                else -> "off"
            }
            bump()
        }) { Text("Checks ${session.guardianMode}", color = Amber) }
        Text("Off skips the sheet. Warn and strict open it. Hits stay on this phone.", color = Mute, fontSize = 12.sp)
        TextButton(onClick = {
            session.autoLockSec = when (session.autoLockSec) {
                60 -> 300
                300 -> 900
                900 -> 3600
                3600 -> 0
                else -> 60
            }
            bump()
        }) { Text("Lock ${lockLabel(session.autoLockSec)}", color = Amber) }
        if (!session.accountEmail.isNullOrBlank()) {
            Text("Signed in as ${session.accountEmail}", color = Mute, fontSize = 12.sp)
            Text("Erase marks a device. The wipe runs the next time it contacts this box. A device that never comes back keeps its local files. Thread text is shared. File bytes stay in separate sealed rows.", color = Mute, fontSize = 12.sp)
            Field("Current password", currentPass, password = true) { currentPass = it }
            Field("New password", nextPass, password = true) { nextPass = it }
            TextButton(onClick = {
                scope.launch {
                    try {
                        withContext(Dispatchers.IO) { session.changePassword(currentPass, nextPass) }
                        note = "Password updated."
                    } catch (e: Exception) {
                        note = if (e.message?.contains("Email or password") == true) "Email or password is wrong." else (e.message ?: "password failed")
                    }
                }
            }) { Text("Change password", color = Amber) }
            Field("New Bleep lock PIN", nextPin, password = true) { nextPin = it }
            TextButton(onClick = {
                if (nextPin.length < 4) { note = "PIN should be 4 characters or more."; return@TextButton }
                app.vault.save(nextPin, session.snapshot())
                onPin(nextPin)
                note = "PIN updated on this phone."
            }) { Text("Change PIN", color = Amber) }
            TextButton(onClick = {
                scope.launch {
                    try {
                        withContext(Dispatchers.IO) { session.removeHandle() }
                        note = "Handle removed. Directory search no longer returns it."
                    } catch (e: Exception) {
                        note = e.message ?: "remove failed"
                    }
                }
            }) { Text("Remove handle", color = Amber) }
            TextButton(onClick = {
                scope.launch {
                    try {
                        withContext(Dispatchers.IO) { session.closeAccount(currentPass) }
                        app.vault.erase()
                        onErased()
                    } catch (e: Exception) {
                        note = if (e.message?.contains("Email or password") == true) "Email or password is wrong." else (e.message ?: "close failed")
                    }
                }
            }) { Text("Close this mailbox", color = Bad) }
            TextButton(onClick = {
                scope.launch {
                    try {
                        deviceRows = withContext(Dispatchers.IO) { session.deviceRows() }
                        note = if (deviceRows.length() == 0) "No devices." else ""
                    } catch (e: Exception) {
                        note = e.message ?: "devices failed"
                    }
                }
            }) { Text("List devices", color = Amber) }
            for (i in 0 until deviceRows.length()) {
                val d = deviceRows.getJSONObject(i)
                val id = d.optString("device_id")
                Text(
                    d.optString("label") +
                        (if (d.optBoolean("this_device")) " · this phone" else "") +
                        (if (d.optBoolean("revoked")) " · revoked" else "") +
                        (if (d.optBoolean("erase_requested")) " · erase waiting" else ""),
                    color = Mute,
                    fontSize = 12.sp,
                )
                if (!d.optBoolean("this_device") && !d.optBoolean("revoked")) {
                    Row {
                        TextButton(onClick = {
                            scope.launch {
                                try {
                                    withContext(Dispatchers.IO) { session.revokeDevice(id) }
                                    deviceRows = withContext(Dispatchers.IO) { session.deviceRows() }
                                } catch (e: Exception) {
                                    note = e.message ?: "revoke failed"
                                }
                            }
                        }) { Text("Revoke", color = Amber) }
                        TextButton(onClick = {
                            scope.launch {
                                try {
                                    withContext(Dispatchers.IO) { session.eraseRemote(id) }
                                    note = "Erase is waiting for that device's next contact."
                                    deviceRows = withContext(Dispatchers.IO) { session.deviceRows() }
                                } catch (e: Exception) {
                                    note = e.message ?: "erase failed"
                                }
                            }
                        }) { Text("Erase", color = Bad) }
                    }
                }
            }
        }
        Text("Export / restore (forced passphrase, no cloud)", color = Mute, fontSize = 12.sp)
        Field("Export passphrase 8+", pass, password = true) { pass = it }
        AmberButton("Encrypted export") { create.launch("bleep-export.json") }
        AmberButton("Restore export") { open.launch(arrayOf("application/json", "*/*")) }
        Text("Erase this device wipes this phone. The mailbox stays for your other devices.", color = Mute, fontSize = 12.sp)
        TextButton(onClick = {
            scope.launch {
                try { withContext(Dispatchers.IO) { session.eraseThisDevice() } } catch (_: Exception) {}
                onErased()
            }
        }) { Text("Erase this device", color = Bad) }
        if (note.isNotEmpty()) Text(note, color = Mute, fontSize = 12.sp)
    }
}

@Composable
fun ChatsPane(session: Session, bump: () -> Unit, open: (Peer) -> Unit, openGroup: (String) -> Unit, openChamber: (String) -> Unit, updatesOnly: Boolean = false) {
    var code by remember { mutableStateOf("") }
    var hello by remember { mutableStateOf("Sawubona — request to message.") }
    var err by remember { mutableStateOf("") }
    var listMode by remember(updatesOnly) { mutableStateOf("chats") }
    var composing by remember { mutableStateOf(false) }
    var statusText by remember { mutableStateOf("") }
    var statusEditor by remember { mutableStateOf(false) }
    var statusEditId by remember { mutableStateOf<String?>(null) }
    var statusOpened by remember { mutableStateOf<StatusItem?>(null) }
    var confirmStatusDelete by remember { mutableStateOf(false) }
    var viewedStatuses by remember { mutableStateOf(setOf<String>()) }
    var statusHits by remember { mutableStateOf<List<Hit>>(emptyList()) }
    var statusFile by remember { mutableStateOf<Triple<ByteArray, String, String>?>(null) }
    var groupName by remember { mutableStateOf("") }
    var picked by remember { mutableStateOf(setOf<String>()) }
    var making by remember { mutableStateOf(false) }
    var leaving by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val ctx = androidx.compose.ui.platform.LocalContext.current
    val statusPick = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        scope.launch {
            try {
                val raw = withContext(Dispatchers.IO) {
                    ctx.contentResolver.openInputStream(uri)?.use { it.readBytes() } ?: ByteArray(0)
                }
                val mime = ctx.contentResolver.getType(uri) ?: "application/octet-stream"
                var name = uri.lastPathSegment ?: "file"
                ctx.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                    if (c.moveToFirst()) name = c.getString(0) ?: name
                }
                val bytes = if (mime.startsWith("image/")) shrinkJpeg(raw, 1280) else raw
                if (bytes.size > 512 * 1024) {
                    err = "Keep status files under 512 KB."
                    return@launch
                }
                val hits = if (session.guardianMode == "off") emptyList() else Guardian.scanFile(name, mime, bytes) + Guardian.scan(statusText)
                if (hits.isNotEmpty()) {
                    statusHits = hits
                    statusFile = Triple(bytes, mime, name)
                } else {
                    withContext(Dispatchers.IO) { session.publishStatus(statusText, bytes, mime, name, statusEditId) }
                    statusText = ""
                    statusEditor = false
                    statusEditId = null
                    err = ""
                    bump()
                }
            } catch (e: Exception) {
                err = e.message ?: "status failed"
            }
        }
    }
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (!updatesOnly) Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
            listOf("chats" to "Chats", "chambers" to "Chambers", "groups" to "Groups", "starred" to "Starred").forEach { (id, label) ->
                TextButton(onClick = { listMode = id }) {
                    Text(label, color = if (listMode == id) Amber else Mute, fontSize = 13.sp)
                }
            }
        }
        if (listMode == "starred") {
            val rows = (session.threads.flatMap { (key, list) -> list.map { key to it } } +
                session.groupThreads.flatMap { (key, list) -> list.map { key to it } })
                .filter { it.second.starred && !it.second.deleted }
            if (rows.isEmpty()) Text("No starred messages on this phone.", color = Mute)
            rows.forEach { (key, m) ->
                Text(
                    (m.pollQuestion ?: m.text).ifBlank { m.kind },
                    color = TextC,
                    modifier = Modifier.fillMaxWidth().clickable {
                        when {
                            key.startsWith("g:") -> openGroup(key.removePrefix("g:"))
                            else -> session.peers[key]?.let { open(it) }
                        }
                    }.padding(vertical = 8.dp),
                )
            }
            return@Column
        }
        if (listMode == "chambers") {
            if (session.chambers.isEmpty()) {
                Text("No chamber on this phone. A chamber is a separate chat with its own end date. Both people accept. Screenshots are not ours to delete.", color = Mute)
            }
            session.chambers.values.forEach { ch ->
                val whenBurn = java.time.Instant.ofEpochMilli(ch.burnAt).atZone(java.time.ZoneId.systemDefault()).toLocalDate()
                Text(ch.title, color = TextC, modifier = Modifier.fillMaxWidth().clickable { openChamber(ch.id) }.padding(vertical = 8.dp))
                Text(
                    (if (ch.unlocked) "Open" else "Locked") + " · burns $whenBurn. Screenshots are not ours to delete.",
                    color = Mute,
                    fontSize = 12.sp,
                )
            }
            Text("Main history does not hold chamber text. The chamber PIN stays in memory only while that chamber is open.", color = Mute, fontSize = 12.sp)
            return@Column
        }
        if (listMode == "groups") {
            if (session.groups.isEmpty()) {
                Text("No groups. A group stays small, and each person joins on purpose.", color = Mute)
            }
            session.groups.values.forEach { g ->
                val last = session.groupThreads["g:${g.id}"].orEmpty().lastOrNull { !it.deleted }
                Column(Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
                    Text(g.name, color = TextC, modifier = Modifier.fillMaxWidth().clickable { openGroup(g.id) })
                    if (last != null) Text(last.text.ifBlank { last.kind }, color = Mute, fontSize = 12.sp, maxLines = 1)
                    if (leaving == g.id) {
                        Text("Leave this group? People already in it keep their copy.", color = Mute, fontSize = 12.sp)
                        Row {
                            TextButton(onClick = {
                                scope.launch {
                                    try {
                                        withContext(Dispatchers.IO) { session.leaveGroup(g.id) }
                                        leaving = null
                                        bump()
                                    } catch (e: Exception) {
                                        err = e.message ?: "Could not leave the group."
                                    }
                                }
                            }) { Text("Leave group", color = Bad) }
                            TextButton(onClick = { leaving = null }) { Text("Stay", color = TextC) }
                        }
                    } else {
                        TextButton(onClick = { leaving = g.id }) { Text("Leave group", color = Amber) }
                    }
                }
            }
            TextButton(onClick = { making = !making }) { Text(if (making) "Hide new group" else "New group", color = Amber) }
            if (making) {
                Field("Group name", groupName) { groupName = it }
                Text("Pick up to 15 people. Join is explicit.", color = Mute, fontSize = 12.sp)
                session.peers.values.filter { it.accepted }.forEach { p ->
                    val on = p.mailboxId in picked
                    TextButton(onClick = {
                        picked = if (on) picked - p.mailboxId else if (picked.size >= 15) picked else picked + p.mailboxId
                    }) { Text((if (on) "✓ " else "") + chatName(p), color = if (on) Amber else TextC) }
                }
                AmberButton("Create group") {
                    scope.launch {
                        try {
                            val id = withContext(Dispatchers.IO) { session.createGroup(groupName, picked.toList()) }
                            groupName = ""
                            picked = emptySet()
                            making = false
                            bump()
                            openGroup(id.removePrefix("g:"))
                        } catch (e: Exception) {
                            err = e.message ?: "group failed"
                        }
                    }
                }
            }
            if (err.isNotEmpty()) Text(err, color = Bad)
            return@Column
        }
        if (!updatesOnly) {
        TextButton(onClick = { composing = !composing }) { Text(if (composing) "Close new chat" else "+ New chat", color = Amber) }
        if (composing) {
        Field("Bleep ID or handle", code) { code = it }
        var query by remember { mutableStateOf("") }
        var hits by remember { mutableStateOf(org.json.JSONArray()) }
        Field("Published handle", query) { query = it }
        AmberButton("Search handles") {
            scope.launch {
                try {
                    hits = withContext(Dispatchers.IO) { session.searchDirectory(query) }
                    if (query.trim().length >= 2 && hits.length() == 0) err = "No published handle with that prefix."
                    else err = ""
                } catch (e: Exception) {
                    err = e.message ?: "failed"
                }
            }
        }
        for (i in 0 until hits.length()) {
            val row = hits.getJSONObject(i)
            val handle = row.optString("handle")
            TextButton(onClick = {
                scope.launch {
                    try {
                        val p = session.addFromDirectory(row)
                        withContext(Dispatchers.IO) { session.sendIntro(p, hello) }
                        bump()
                        open(p)
                    } catch (e: Exception) {
                        err = e.message ?: "failed"
                    }
                }
            }) { Text("@$handle", color = Amber) }
        }
        Text("A hit is a published handle. Email is not searchable.", color = Mute, fontSize = 12.sp)
        Field("Request text", hello) { hello = it }
        if (err.isNotEmpty()) Text(err, color = Bad)
        AmberButton("Send request") {
            scope.launch {
                try {
                    val p = withContext(Dispatchers.IO) {
                        val added = session.addByCode(code)
                        session.sendIntro(added, hello)
                        added
                    }
                    code = ""
                    bump()
                    open(p)
                } catch (e: Exception) {
                    err = e.message ?: "failed"
                }
            }
        }
        }
        } else {
        Text("Status", color = TextC, fontSize = 16.sp)
        TextButton(onClick = { statusText = ""; statusEditId = null; statusEditor = true }) {
            Text("+ Add status", color = Amber)
        }
        val liveStatuses = session.statuses.filter { !it.deleted && it.until > System.currentTimeMillis() }.sortedByDescending { it.at }
        fun statusKey(item: StatusItem) = "${item.fromMailbox}/${item.id}/${item.revision}"
        val owns = liveStatuses.filter { it.fromMailbox == session.id.mailboxId }
        val contacts = liveStatuses.filter { it.fromMailbox != session.id.mailboxId && it.fromMailbox !in session.blocked }
        listOf("Your status" to owns, "Recent updates" to contacts.filter { statusKey(it) !in viewedStatuses },
            "Viewed updates" to contacts.filter { statusKey(it) in viewedStatuses }).forEach { (heading, items) ->
            if (items.isNotEmpty() || heading == "Recent updates") Text(heading, color = Mute)
            if (heading == "Recent updates" && items.isEmpty()) Text("No new updates.", color = Mute, fontSize = 12.sp)
            items.forEach { st ->
                Row(Modifier.fillMaxWidth().clickable {
                    statusOpened = st
                    viewedStatuses = viewedStatuses + statusKey(st)
                }.heightIn(min = 56.dp).padding(8.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(36.dp).background(Color(0xFF263F61), RoundedCornerShape(18.dp)), contentAlignment = Alignment.Center) {
                        Text(st.fromName.take(1).uppercase(), color = Amber)
                    }
                    Column {
                        Text(st.fromName.ifBlank { "Status" }, color = TextC)
                        Text(android.text.format.DateFormat.getTimeFormat(ctx).format(java.util.Date(st.at)), color = Mute, fontSize = 12.sp)
                    }
                }
            }
        }
        val open = statusOpened?.let { target -> liveStatuses.find { it.id == target.id && it.fromMailbox == target.fromMailbox } }
        if (open != null) AlertDialog(
            onDismissRequest = { statusOpened = null; confirmStatusDelete = false },
            title = { Text(if (confirmStatusDelete) "Delete this status?" else open.fromName) },
            text = {
                if (!confirmStatusDelete) Column {
                    open.text?.let { Text(it) }
                    if (!open.bytesB64.isNullOrBlank() && open.mime?.startsWith("image/") == true) JpegFace(open.bytesB64, 160)
                    else open.name?.let { Text(it) }
                }
            },
            confirmButton = {
                if (confirmStatusDelete) TextButton(onClick = {
                    statusOpened = null; confirmStatusDelete = false
                    scope.launch {
                        try { withContext(Dispatchers.IO) { session.deleteStatus(open.id) } }
                        catch (ex: Exception) { err = ex.message ?: "Could not delete status." }
                        finally { bump() }
                    }
                }) { Text("Delete") }
                else Row {
                    if (open.fromMailbox == session.id.mailboxId) {
                        TextButton(onClick = { statusText = open.text.orEmpty(); statusEditId = open.id; statusEditor = true; statusOpened = null }) { Text("Edit") }
                        TextButton(onClick = { confirmStatusDelete = true }) { Text("Delete") }
                    }
                    TextButton(onClick = { statusOpened = null }) { Text("Close") }
                }
            },
            dismissButton = { if (confirmStatusDelete) TextButton(onClick = { confirmStatusDelete = false }) { Text("Cancel") } },
        )
        if (statusEditor) {
        Text(if (statusEditId == null) "New status" else "Edit status", color = TextC)
        EmojiField("Status text", statusText) { statusText = it }
        if (statusHits.isNotEmpty()) {
            statusHits.forEach { Text(it.reason, color = Amber, fontSize = 13.sp) }
            Row {
                TextButton(onClick = { statusHits = emptyList(); statusFile = null }) { Text("Cancel", color = Mute) }
                TextButton(onClick = {
                    val file = statusFile
                    scope.launch {
                        try {
                            withContext(Dispatchers.IO) {
                                if (file != null && file.second.startsWith("image/") && statusHits.any { it.rule == "exif-gps" }) {
                                    session.publishStatus(statusText, Guardian.stripJpegExif(file.first), file.second, file.third, statusEditId)
                                } else if (file != null) {
                                    session.publishStatus(statusText, file.first, file.second, file.third, statusEditId)
                                } else session.publishStatus(statusText, editId = statusEditId)
                            }
                            statusText = ""
                            statusHits = emptyList()
                            statusFile = null
                            statusEditor = false; statusEditId = null; err = ""
                            bump()
                        } catch (e: Exception) {
                            err = e.message ?: "status failed"
                        }
                    }
                }) { Text("Share anyway", color = Amber) }
            }
        }
        Row {
            TextButton(onClick = { statusPick.launch("*/*") }) { Text("Add photo or file", color = Amber) }
            TextButton(onClick = {
                scope.launch {
                    try {
                        val hits = if (session.guardianMode == "off") emptyList() else Guardian.scan(statusText)
                        if (hits.isNotEmpty()) statusHits = hits
                        else {
                            withContext(Dispatchers.IO) { session.publishStatus(statusText, editId = statusEditId) }
                            statusText = ""
                            statusEditor = false; statusEditId = null; err = ""
                            bump()
                        }
                    } catch (e: Exception) {
                        err = e.message ?: "status failed"
                    }
                }
            }) { Text(if (statusEditId == null) "Share status" else "Save changes", color = Amber) }
        }
        TextButton(onClick = { statusEditor = false; statusEditId = null; statusHits = emptyList(); statusFile = null }) { Text("Cancel", color = Mute) }
        }
        if (err.isNotBlank()) Text(err, color = Mute)
        Text("Discover channels", color = TextC, fontSize = 20.sp)
        ChannelsBlock(session, bump)
        return@Column
        }
        var find by remember { mutableStateOf("") }
        Field("Search this phone", find) { find = it }
        val q = find.trim()
        val chats = session.peers.values.filter { it.accepted }.filter { p ->
            if (q.isEmpty()) true
            else {
                val name = p.nickname?.takeIf { it.isNotBlank() } ?: p.displayName
                name.contains(q, true) || session.threads[p.mailboxId].orEmpty().any { m -> !m.deleted && m.text.contains(q, true) }
            }
        }.sortedByDescending { p -> session.threads[p.mailboxId].orEmpty().lastOrNull { !it.deleted }?.at ?: 0L }
        if (chats.isEmpty()) Text(if (q.isBlank()) "No chats yet." else "No chats match your search.", color = Mute)
        chats.forEach { p ->
            val last = session.threads[p.mailboxId].orEmpty().lastOrNull { !it.deleted }
            Row(
                Modifier.fillMaxWidth().background(Paper, RoundedCornerShape(14.dp))
                    .clickable { open(p) }.heightIn(min = 60.dp).padding(12.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.size(36.dp).background(Color(0xFF263F61), RoundedCornerShape(12.dp)), contentAlignment = Alignment.Center) {
                    Text(chatName(p).take(1).uppercase(), color = Amber)
                }
                Column(Modifier.weight(1f)) {
                    Text(chatName(p), color = TextC, maxLines = 1)
                    if (last != null) {
                        val line = last.text.ifBlank {
                            when (last.kind) {
                                "photo" -> "Photo"
                                "voice" -> "Voice note"
                                else -> last.kind
                            }
                        }
                        Text(line, color = Mute, fontSize = 12.sp, maxLines = 1)
                    }
                }
                if (last != null) {
                    val date = java.util.Date(last.at)
                    val formatter = if (android.text.format.DateUtils.isToday(last.at)) {
                        android.text.format.DateFormat.getTimeFormat(ctx)
                    } else android.text.format.DateFormat.getDateFormat(ctx)
                    Text(formatter.format(date), color = Mute, fontSize = 11.sp, maxLines = 1)
                }
            }
        }
    }
}

@Composable
fun RequestsPane(
    session: Session,
    bump: () -> Unit,
    onJoined: (String) -> Unit,
    onChamber: (String) -> Unit,
    onOpen: (String) -> Unit,
) {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (session.requests.isEmpty() && session.peers.values.none { !it.accepted }) Text("No requests.", color = Mute)
        session.requests.forEach { req ->
            val who = session.peers[req.peerId]?.displayName ?: "Request"
            if (!req.groupId.isNullOrBlank()) {
                Text("$who invited you to ${req.groupName ?: "a group"}. Join is explicit.", color = TextC)
                if (req.text.isNotBlank()) Text(req.text, color = Mute, fontSize = 13.sp)
                AmberButton("Join") {
                    session.acceptGroup(req.peerId, req.groupId, req.groupName ?: "Group")
                    bump()
                    onJoined(req.groupId)
                }
            } else if (req.chamberInvite) {
                Text("$who wants a chamber. Both of you accept. Screenshots are not ours to delete.", color = TextC)
                if (req.text.isNotBlank()) Text(req.text, color = Mute, fontSize = 13.sp)
                AmberButton("Accept chamber") {
                    session.acceptChamber(req.peerId, req.burnAt)
                    bump()
                    onChamber(req.peerId)
                }
            }
        }
        session.peers.values.filter { peer ->
            !peer.accepted && session.requests.any { it.peerId == peer.mailboxId && it.groupId.isNullOrBlank() && !it.chamberInvite }
        }.forEach { p ->
            val hello = session.requests.lastOrNull { it.peerId == p.mailboxId && it.groupId.isNullOrBlank() && !it.chamberInvite }?.text
            Column(Modifier.fillMaxWidth().padding(8.dp)) {
                Text(p.displayName, color = TextC)
                Text(hello?.ifBlank { null } ?: "Request to message", color = Mute, fontSize = 13.sp)
                AmberButton("Accept") {
                    session.accept(p.mailboxId)
                    bump()
                    onOpen(p.mailboxId)
                }
            }
        }
        session.peers.values.filter { peer -> !peer.accepted && session.requests.none { it.peerId == peer.mailboxId } }.forEach { p ->
            Row(Modifier.fillMaxWidth().padding(8.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                Text(p.displayName, color = TextC)
                AmberButton("Accept") {
                    session.accept(p.mailboxId)
                    bump()
                    onOpen(p.mailboxId)
                }
            }
        }
    }
}

@Composable
fun ThreadPane(
    session: Session,
    peer: Peer?,
    bump: () -> Unit,
    groupId: String? = null,
    chamberId: String? = null,
    onOpenChamber: (String) -> Unit = {},
    onClose: () -> Unit = {},
    onStartCall: (Peer, String) -> Unit = { _, _ -> },
    onCheckIn: (Peer) -> Unit = {},
    onPlan: (Peer, ChatMsg) -> Unit = { _, _ -> },
    jumpTo: String? = null,
    onJumpUsed: () -> Unit = {},
) {
    var text by remember { mutableStateOf("") }
    var hits by remember { mutableStateOf<List<Hit>>(emptyList()) }
    var pending by remember { mutableStateOf<Triple<ByteArray, String, String>?>(null) }
    var recording by remember { mutableStateOf(false) }
    var recorder by remember { mutableStateOf<MediaRecorder?>(null) }
    var recFile by remember { mutableStateOf<File?>(null) }
    var viewOnce by remember { mutableStateOf(false) }
    var laterWhen by remember { mutableStateOf("") }
    var showLater by remember { mutableStateOf(false) }
    var showPoll by remember { mutableStateOf(false) }
    var pollQ by remember { mutableStateOf("") }
    var pollA by remember { mutableStateOf("") }
    var pollB by remember { mutableStateOf("") }
    var chamberPin by remember(chamberId) { mutableStateOf("") }
    var note by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    val ctx = androidx.compose.ui.platform.LocalContext.current
    val chamber = chamberId?.let { session.chambers[it] }
    val talk = if (chamberId != null) chamber?.peerMailboxId?.let { session.peers[it] } else peer
    val threadKey = when {
        chamberId != null -> "ch:$chamberId"
        groupId != null -> "g:$groupId"
        else -> peer!!.mailboxId
    }
    val group = groupId?.let { session.groups[it] }
    var reply by remember(threadKey) { mutableStateOf<ChatMsg?>(null) }
    fun safetyBlocked(): Boolean {
        if (groupId != null) {
            return session.groups[groupId]?.members?.any { session.peers[it.mailboxId]?.safetyChanged == true } == true
        }
        return talk?.safetyChanged == true
    }
    fun deliverText(body: String, rid: String?, rtext: String?, once: Boolean) {
        when {
            chamberId != null -> session.sendChamberText(chamberId, body, rid, rtext, once)
            groupId != null -> session.sendGroupText(groupId, body, rid, rtext, once)
            else -> session.sendText(talk!!, body, rid, rtext, once)
        }
    }
    fun deliverMedia(kind: String, bytes: ByteArray, mime: String, name: String, rid: String?, rtext: String?, once: Boolean) {
        when {
            chamberId != null -> session.sendChamberMedia(chamberId, kind, bytes, mime, name, rid, rtext, once)
            groupId != null -> session.sendGroupMedia(groupId, kind, bytes, mime, name, rid, rtext, once)
            else -> session.sendMedia(talk!!, kind, bytes, mime, name, rid, rtext, once)
        }
    }
    fun quoteOf(m: ChatMsg?): Pair<String?, String?> {
        if (m == null) return null to null
        return m.id to replyLine(m)
    }
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        scope.launch {
            val bytes = withContext(Dispatchers.IO) {
                ctx.contentResolver.openInputStream(uri)?.use { it.readBytes() } ?: ByteArray(0)
            }
            val mime = ctx.contentResolver.getType(uri) ?: "application/octet-stream"
            var name = uri.lastPathSegment ?: "file"
            ctx.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst()) name = c.getString(0) ?: name
            }
            val kind = when {
                mime.startsWith("video/") -> "file"
                mime.startsWith("image/") -> "photo"
                else -> "file"
            }
            val verified = if (group != null) group.members.all { m -> m.mailboxId == session.id.mailboxId || session.peers[m.mailboxId]?.verified == true } else talk?.verified == true
            val several = group != null && group.members.size > 2
            val g = if (session.guardianMode == "off") emptyList() else Guardian.scanFile(name, mime, bytes) + Guardian.scan(text, verified, several)
            if (g.isNotEmpty()) {
                hits = g
                pending = Triple(bytes, mime, name)
            } else {
                val (rid, rtext) = quoteOf(reply)
                withContext(Dispatchers.IO) { deliverMedia(kind, bytes, mime, name, rid, rtext, viewOnce) }
                reply = null
                viewOnce = false
            }
            bump()
        }
    }
    val mic = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        if (ok) {
            val f = File(ctx.cacheDir, "voice.m4a")
            val mr = MediaRecorder().apply {
                setAudioSource(MediaRecorder.AudioSource.MIC)
                setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
                setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
                setOutputFile(f.absolutePath)
                prepare(); start()
            }
            recorder = mr; recFile = f; recording = true
        }
    }
    val msgs = when {
        chamberId != null -> session.chamberThreads[threadKey]
        groupId != null -> session.groupThreads[threadKey]
        else -> session.threads[threadKey]
    }.orEmpty()
    var nick by remember(threadKey) { mutableStateOf(peer?.nickname.orEmpty()) }
    var showMedia by remember(threadKey) { mutableStateOf(false) }
    val dm = peer != null && groupId == null && chamberId == null
    val directContact = peer?.takeIf { dm && it.accepted && !session.isBlocked(it) }
    val messages = msgs.asReversed()
    val messageList = androidx.compose.foundation.lazy.rememberLazyListState()
    LaunchedEffect(jumpTo) {
        if (jumpTo != null) {
            val index = messages.indexOfFirst { it.id == jumpTo }
            if (index >= 0) messageList.scrollToItem(index)
            onJumpUsed()
        }
    }
    val dismissedPauses = remember(threadKey) { mutableStateMapOf<String, String>() }
    var reviewVerification by remember(threadKey) { mutableStateOf(false) }
    val safetyNumber = talk?.takeIf { groupId == null }?.let { contact ->
        remember(contact.edPk, contact.xPk, contact.mlkemPk) {
            val mine = if (session.id.pqSeed.size == 64) Crypto.pqPublic(session.id.pqSeed) else null
            val theirs = contact.mlkemPk?.takeIf { it.size == 1184 }
            Crypto.safetyNumber(
                Crypto.SafetyParty(session.id.edPk, session.id.xPk, mine.takeIf { theirs != null }),
                Crypto.SafetyParty(contact.edPk, contact.xPk, theirs.takeIf { mine != null }),
            )
        }
    }
    if (reviewVerification && safetyNumber != null) {
        AlertDialog(
            onDismissRequest = { reviewVerification = false },
            title = { Text("Contact verification") },
            text = { Text("Compare this safety number with your contact through a trusted channel.\n\n$safetyNumber") },
            confirmButton = { TextButton(onClick = { reviewVerification = false }) { Text("Done") } },
        )
    }
    Column(Modifier.fillMaxSize().padding(12.dp)) {
        if (dm && peer != null) JpegFace(peer.avatarB64, 40)
        Text(
            when {
                chamber != null -> chamber.title
                group != null -> group.name + " · ${group.members.size}"
                peer != null -> chatName(peer) + if (peer.verified) " · verified" else " · unverified"
                else -> "Chamber"
            },
            color = TextC,
            fontSize = 18.sp,
        )
        if (dm && peer != null && !peer.nickname.isNullOrBlank()) Text(peer.displayName, color = Mute, fontSize = 12.sp)
        if (chamber != null) {
            val whenBurn = java.time.Instant.ofEpochMilli(chamber.burnAt).atZone(java.time.ZoneId.systemDefault()).toLocalDate()
            Text("Burns $whenBurn. Screenshots are not ours to delete.", color = Mute, fontSize = 12.sp)
            Text("Main history does not hold chamber text.", color = Mute, fontSize = 12.sp)
        } else {
            Text(
                if (session.captureNotice) "If this phone captures the screen, this chat gets a note."
                else "A capture on their side is not reported.",
                color = Mute,
                fontSize = 12.sp,
            )
        }
        if (safetyNumber != null) {
            Text(
                safetyNumber,
                color = Amber,
                fontSize = 11.sp,
                fontFamily = FontFamily.Monospace,
            )
        }
        if (safetyBlocked()) {
            Text("Safety number changed. This is a new key. The composer is blocked until you verify — not a toast.", color = Bad, fontSize = 13.sp)
        }
        if (chamberId != null && (chamber == null || !chamber.unlocked)) {
            Text(
                if (chamber == null) "No chamber on this phone."
                else "This chamber is locked. A chamber PIN stays in memory only while it is open.",
                color = Mute,
                fontSize = 13.sp,
            )
            if (chamber != null) {
                Field("Chamber PIN", chamberPin, password = true) { chamberPin = it }
                AmberButton("Unlock") {
                    scope.launch {
                        val ok = withContext(Dispatchers.IO) { session.unlockChamber(chamber.id, chamberPin) }
                        note = if (ok) "" else "That PIN did not open this chamber."
                        if (ok) chamberPin = ""
                        bump()
                    }
                }
                TextButton(onClick = {
                    scope.launch {
                        withContext(Dispatchers.IO) { session.burnChamber(chamber.id) }
                        bump()
                        onClose()
                    }
                }) { Text("Burn", color = Bad) }
            }
            if (note.isNotEmpty()) Text(note, color = Bad, fontSize = 12.sp)
            return@Column
        }
        if (dm && peer != null) {
            LiveLocationButton(session, peer, bump)
        }
        if (directContact != null) TextButton(onClick = { onCheckIn(directContact) }) { Text("Check in by...") }
        Text("The system screenshot is blocked while Bleep is open. A photograph of the screen still works.", color = Mute, fontSize = 12.sp)
        Row {
            if (dm && peer != null) {
                TextButton(onClick = { onStartCall(peer, "audio") }) { Text("Call", color = Amber, fontSize = 12.sp) }
                TextButton(onClick = { onStartCall(peer, "video") }) { Text("Video", color = Amber, fontSize = 12.sp) }
                TextButton(onClick = { session.verifyPeer(peer); bump() }) { Text("Mark verified", color = Amber, fontSize = 12.sp) }
                TextButton(onClick = {
                    peer.disappearSec = nextDisappearSec(peer.disappearSec)
                    bump()
                }) { Text(disappearLabel(peer.disappearSec), color = Mute, fontSize = 12.sp) }
                TextButton(onClick = { cyclePeerMute(peer); bump() }) { Text(muteLabel(peer), color = Mute, fontSize = 12.sp) }
                TextButton(onClick = {
                    scope.launch {
                        try {
                            val id = withContext(Dispatchers.IO) { session.startChamber(peer) }
                            bump()
                            onOpenChamber(id)
                        } catch (e: Exception) {
                            note = e.message ?: "chamber failed"
                            bump()
                        }
                    }
                }) { Text("Start a chamber", color = Amber, fontSize = 12.sp) }
            }
            if (chamber != null) {
                TextButton(onClick = { session.lockChamber(chamber.id); bump() }) { Text("Lock", color = Amber, fontSize = 12.sp) }
                TextButton(onClick = {
                    scope.launch {
                        withContext(Dispatchers.IO) { session.burnChamber(chamber.id) }
                        bump()
                        onClose()
                    }
                }) { Text("Burn", color = Bad, fontSize = 12.sp) }
            }
            TextButton(onClick = { showMedia = !showMedia }) { Text(if (showMedia) "Hide photos" else "Photos and files", color = Mute, fontSize = 12.sp) }
        }
        if (dm && peer != null) {
            Field("Private name", nick) { nick = it }
            TextButton(onClick = { peer.nickname = nick.trim().ifBlank { null }; bump() }) { Text("Save private name", color = Amber, fontSize = 12.sp) }
        }
        if (note.isNotEmpty()) Text(note, color = Bad, fontSize = 12.sp)
        if (showMedia) {
            msgs.filter { it.kind == "photo" || it.kind == "file" || it.kind == "voice" }.forEach { m ->
                Text(if (m.kind == "voice") "Voice note" else (m.name ?: m.kind), color = TextC, fontSize = 13.sp)
            }
        }
        LazyColumn(Modifier.weight(1f), state = messageList, reverseLayout = true) {
            items(messages, key = { it.id }) { m ->
                val bg = if (m.fromMe) Color(0xFF203D60) else Paper
                val hidden = m.viewOnce && !m.fromMe && !m.viewed && !m.deleted
                BoxWithConstraints(
                    Modifier.fillMaxWidth(),
                    contentAlignment = if (m.fromMe) Alignment.CenterEnd else Alignment.CenterStart,
                ) {
                Column(
                    Modifier.widthIn(max = maxWidth * 0.85f).padding(6.dp).background(bg, RoundedCornerShape(12.dp)).padding(10.dp)
                        .pointerInput(m.id, hidden, m.viewed) {
                            detectTapGestures(
                                onLongPress = { reply = m },
                                onTap = {
                                    if (!hidden) return@detectTapGestures
                                    session.openViewOnce(threadKey, m.id)
                                    bump()
                                    scope.launch {
                                        delay(8000)
                                        session.sweep()
                                        bump()
                                    }
                                },
                            )
                        },
                ) {
                    if (hidden) {
                        Text("Open once", color = Amber)
                        Text("Capture is still possible.", color = Mute, fontSize = 12.sp)
                    } else if (m.deleted) {
                        Text("Deleted", color = Mute)
                    } else {
                        if (m.fileId != null && m.bytesB64 == null) {
                            TextButton(onClick = {
                                scope.launch {
                                    withContext(Dispatchers.IO) { session.openAttachment(threadKey, m.id) }
                                    bump()
                                }
                            }) { Text("Open ${m.name ?: "file"}", color = Amber) }
                        }
                        if (m.kind == "photo" && m.bytesB64 != null) {
                            val bmp = remember(m.bytesB64) {
                                val b = Bytes.b64d(m.bytesB64)
                                BitmapFactory.decodeByteArray(b, 0, b.size)?.asImageBitmap()
                            }
                            if (bmp != null) Image(bmp, "photo", Modifier.fillMaxWidth())
                        }
                        if (!m.replyText.isNullOrBlank()) Text(m.replyText, color = Mute, fontSize = 12.sp)
                        Text(
                            m.text + (if (m.viewOnce) " · Open once" else "") + (m.reacted?.let { "  $it" } ?: ""),
                            color = TextC,
                        )
                        if (directContact != null && session.guardianMode != "off" && m.kind == "text" &&
                            !m.fromMe && !m.viewOnce && dismissedPauses[m.id] != m.text) {
                            remember(m.text) { Guardian.pause(m.text) }?.let { reason ->
                                Text("Guardian Pause", color = Amber)
                                Text(reason, color = TextC, fontSize = 12.sp)
                                if (!directContact.safetyChanged) TextButton(onClick = { onStartCall(directContact, "audio") }) { Text("Call contact") }
                                TextButton(onClick = { reviewVerification = true }) { Text("Review contact verification") }
                                TextButton(onClick = { dismissedPauses[m.id] = m.text }) { Text("Dismiss") }
                            }
                        }
                        if (m.kind == "poll" && groupId != null) {
                            val opts = optionsOf(m.pollOptionsJson)
                            val counts = Polls.counts(votesOf(m.pollVotesJson), opts.size)
                            Text("Counts are what this phone has opened.", color = Mute, fontSize = 12.sp)
                            opts.forEachIndexed { i, opt ->
                                TextButton(onClick = {
                                    if (m.pollClosed) return@TextButton
                                    scope.launch {
                                        withContext(Dispatchers.IO) { session.voteGroupPoll(groupId, m.id, i) }
                                        bump()
                                    }
                                }) { Text("$opt · ${counts.getOrElse(i) { 0 }}", color = Amber, fontSize = 12.sp) }
                            }
                            if (m.fromMe && !m.pollClosed) {
                                TextButton(onClick = {
                                    scope.launch {
                                        withContext(Dispatchers.IO) { session.closeGroupPoll(groupId, m.id) }
                                        bump()
                                    }
                                }) { Text("Close poll", color = Mute, fontSize = 12.sp) }
                            }
                        }
                        if (m.viewOnce && m.viewed && !m.fromMe) Text("Capture is still possible.", color = Mute, fontSize = 12.sp)
                        if (directContact != null && !m.deleted && !m.viewOnce) EmojiPicker("React") { emoji ->
                            scope.launch {
                                withContext(Dispatchers.IO) { session.sendReact(directContact, m.id, emoji) }
                                bump()
                            }
                        }
                    }
                    Box(Modifier.align(Alignment.End)) {
                        var expanded by remember(m.id) { mutableStateOf(false) }
                        TextButton(onClick = { expanded = true }) { Text("Actions ⋯", color = Mute, fontSize = 12.sp) }
                        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
                            if (directContact != null && m.kind == "text" && !m.deleted && !m.viewOnce && (m.expiresAt ?: 0L) == 0L) {
                                DropdownMenuItem(text = { Text("Create plan") }, onClick = {
                                    expanded = false
                                    onPlan(directContact, m)
                                })
                            }
                            DropdownMenuItem(
                                text = { Text(if (m.starred) "Unstar" else "Star") },
                                onClick = { expanded = false; session.toggleStar(threadKey, m.id); bump() },
                            )
                            DropdownMenuItem(
                                text = { Text("Reply") },
                                onClick = { expanded = false; reply = m },
                            )
                            DropdownMenuItem(
                                text = { Text("Delete for me") },
                                onClick = { expanded = false; session.hideForMe(threadKey, m.id); bump() },
                            )
                        }
                    }
                }
                }
            }
        }
        if (hits.isNotEmpty()) {
            val canStrip = hits.any { it.rule == "exif-gps" }
            hits.forEach { Text(it.reason, color = Amber, fontSize = 13.sp) }
            Row {
                TextButton(onClick = { hits = emptyList(); pending = null }) { Text("Cancel", color = Mute) }
                if (canStrip) TextButton(onClick = {
                    val file = pending
                    scope.launch {
                        withContext(Dispatchers.IO) {
                            val (rid, rtext) = quoteOf(reply)
                            if (file != null) deliverMedia(if (file.second.startsWith("image/")) "photo" else "file", file.first, file.second, file.third, rid, rtext, viewOnce)
                            else deliverText(text, rid, rtext, viewOnce)
                        }
                        text = ""; reply = null; viewOnce = false; hits = emptyList(); pending = null; bump()
                    }
                }) { Text("Send with location", color = Mute) }
                TextButton(onClick = {
                    val file = pending
                    scope.launch {
                        withContext(Dispatchers.IO) {
                            if (file != null) {
                                val bytes = if (canStrip && file.second.startsWith("image/")) Guardian.stripJpegExif(file.first) else file.first
                                val (rid, rtext) = quoteOf(reply)
                                deliverMedia(if (file.second.startsWith("image/")) "photo" else "file", bytes, file.second, file.third, rid, rtext, viewOnce)
                            } else {
                                val (rid, rtext) = quoteOf(reply)
                                deliverText(text, rid, rtext, viewOnce)
                            }
                        }
                        text = ""; reply = null; viewOnce = false; hits = emptyList(); pending = null; bump()
                    }
                }) { Text(if (canStrip) "Send without location" else "Send anyway", color = Amber) }
            }
        }
        if (reply != null) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text(replyLine(reply!!), color = Mute, fontSize = 12.sp, modifier = Modifier.weight(1f))
                TextButton(onClick = { reply = null }) { Text("Cancel", color = Mute) }
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            IconButton(onClick = { viewOnce = !viewOnce }) {
                ActionIcon(if (viewOnce) "Turn off open once" else "Turn on open once", "M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z", if (viewOnce) Amber else Mute)
            }
            IconButton(onClick = { pick.launch("*/*") }) {
                ActionIcon("Attach file", "M21 11l-9 9a5 5 0 0 1-7-7l9-9a3 3 0 0 1 4 4l-9 9a1 1 0 0 1-2-2l8-8", Amber)
            }
            IconButton(onClick = {
                if (recording) {
                    try { recorder?.stop(); recorder?.release() } catch (_: Exception) {}
                    recorder = null; recording = false
                    val f = recFile
                    if (f != null && f.exists()) {
                        val (rid, rtext) = quoteOf(reply)
                        scope.launch {
                            val bytes = f.readBytes()
                            withContext(Dispatchers.IO) { deliverMedia("voice", bytes, "audio/mp4", "voice.m4a", rid, rtext, viewOnce) }
                            reply = null
                            viewOnce = false
                            bump()
                        }
                    }
                } else mic.launch(Manifest.permission.RECORD_AUDIO)
            }) {
                if (recording) ActionIcon("Stop and send voice note", "M6 6h12v12H6z", Bad)
                else ActionIcon("Record voice note", "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z M19 11a7 7 0 0 1-14 0 M12 18v3", Amber)
            }
            if (chamberId == null) {
                IconButton(onClick = { showLater = !showLater }) {
                    ActionIcon("Send later", "M12 8v5l3 2 M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", if (showLater) Amber else Mute)
                }
            }
            if (groupId != null) {
                IconButton(onClick = { showPoll = !showPoll }) {
                    ActionIcon("Create poll", "M4 20h16 M6 16v-5 M12 16V4 M18 16V8", if (showPoll) Amber else Mute)
                }
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            EmojiField("Message", text, modifier = Modifier.weight(1f)) { text = it }
            Button(
                onClick = {
                    if (safetyBlocked()) return@Button
                    val verified = if (group != null) group.members.all { m -> m.mailboxId == session.id.mailboxId || session.peers[m.mailboxId]?.verified == true } else talk?.verified == true
                    val several = group != null && group.members.size > 2
                    val g = if (session.guardianMode == "off") emptyList() else Guardian.scan(text, verified, several)
                    if (g.isNotEmpty()) hits = g
                    else scope.launch {
                        val (rid, rtext) = quoteOf(reply)
                        withContext(Dispatchers.IO) {
                            deliverText(text, rid, rtext, viewOnce)
                        }
                        text = ""; reply = null; viewOnce = false; bump()
                    }
                },
                colors = ButtonDefaults.buttonColors(containerColor = Amber, contentColor = Ink),
            ) { ActionIcon("Send message", "M22 2L11 13 M22 2l-7 20-4-9-9-4 20-7", Ink) }
        }
        if (showLater && chamberId == null) {
            Text("Sends while Bleep is open, or while this phone is listening. Otherwise it sends the next time you open Bleep. The relay does not see it early.", color = Mute, fontSize = 12.sp)
            Field("Minutes, or a clock like 18:30", laterWhen) { laterWhen = it }
            TextButton(onClick = {
                val whenAt = LaterQueue.parseSendAt(laterWhen, System.currentTimeMillis())
                if (text.isBlank() || whenAt < 0) {
                    note = "Choose a future time."
                    return@TextButton
                }
                note = session.scheduleText(threadKey, text, whenAt)
                text = ""
                showLater = false
                bump()
            }) { Text("Schedule", color = Amber) }
        }
        if (showPoll && groupId != null) {
            Field("Question", pollQ) { pollQ = it }
            Field("Choice 1", pollA) { pollA = it }
            Field("Choice 2", pollB) { pollB = it }
            TextButton(onClick = {
                scope.launch {
                    try {
                        withContext(Dispatchers.IO) { session.sendGroupPoll(groupId, pollQ, listOf(pollA, pollB)) }
                        pollQ = ""; pollA = ""; pollB = ""; showPoll = false
                    } catch (e: Exception) {
                        note = e.message ?: "A poll needs a question and at least two choices."
                    }
                    bump()
                }
            }) { Text("Send poll", color = Amber) }
        }
    }
}

@Composable
fun GuardianReport(session: Session, bump: () -> Unit, onMe: () -> Unit, onChats: () -> Unit) {
    var panel by remember { mutableStateOf(0) }
    var rows by remember { mutableStateOf(org.json.JSONArray()) }
    var deviceErr by remember { mutableStateOf(false) }
    var devicesLoaded by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val labels = listOf("Overview", "Device", "Account", "People", "Chambers", "Next")
    LaunchedEffect(session.deviceId) {
        try {
            rows = withContext(Dispatchers.IO) { session.deviceRows() }
            deviceErr = false
        } catch (_: Exception) {
            deviceErr = true
        }
        devicesLoaded = true
    }
    var mineLabel: String? = null
    var mineErase = false
    var othersLive = 0
    for (i in 0 until rows.length()) {
        val d = rows.getJSONObject(i)
        if (d.optBoolean("this_device")) {
            mineLabel = d.optString("label")
            mineErase = d.optBoolean("erase_requested")
        } else if (!d.optBoolean("revoked")) {
            othersLive++
        }
    }
    val threads = session.threads.size
    val blocked = session.blocked.size
    val verified = session.peers.values.count { it.verified }
    val counts = listOf(
        "Threads" to threads,
        "Requests" to session.requests.size,
        "Blocked" to blocked,
        "Verified" to verified,
    )
    val chambers = session.chambers.values.toList()
    val openChambers = chambers.filter { it.unlocked || (session.chamberPins[it.id]?.length ?: 0) >= 4 }
    val lockedCount = chambers.size - openChambers.size
    val pinInMemory = chambers.any { (session.chamberPins[it.id]?.length ?: 0) >= 4 }
    val lockNever = session.autoLockSec == 0
    val timer = when (session.autoLockSec) {
        0 -> "Never"
        60 -> "60 seconds"
        300 -> "5 minutes"
        900 -> "15 minutes"
        3600 -> "1 hour"
        else -> "${session.autoLockSec} seconds"
    }
    val risks = mutableListOf<String>()
    if (!session.regionOk) risks += "Region pin does not match, so sending is stopped."
    if (lockNever) risks += "Lock is Never."
    if (othersLive > 0) risks += "A device you do not recognise is still live."
    if (!session.handle.isNullOrBlank()) risks += "Handle is published."
    if (openChambers.isNotEmpty()) risks += "A chamber is unlocked on this screen."
    if (!session.webPocketKnown) risks += "Another device has not pulled shared history yet, so its pocket is not on this phone."
    val unverifiedPeer = session.peers.values.any { it.accepted && !it.verified && !it.blocked }
    val chamberLine = if (chambers.isEmpty()) "None" else "$lockedCount locked · ${openChambers.size} open"
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("This report uses this phone and this account. The relay still stores sealed ciphertext, the email, device rows, and published handles. It does not score chats, store directory searches, or recommend people.", color = Mute, fontSize = 13.sp)
        Row(Modifier.fillMaxWidth()) {
            labels.forEachIndexed { i, label ->
                TextButton(onClick = { panel = i }) {
                    Text(label, color = if (panel == i) Amber else Mute, fontSize = 12.sp)
                }
            }
        }
        when (panel) {
            0 -> {
                counts.forEach { (label, n) -> Text("$n  $label", color = TextC) }
                Text(if (session.regionOk) "ZA-JHB · Region pin" else "Stopped · Fail closed", color = if (session.regionOk) Amber else Bad)
                Text(if (lockNever) "$timer · Open state" else "$timer · Lock timer", color = if (lockNever) Bad else TextC)
                Text("$chamberLine · Chambers", color = if (openChambers.isNotEmpty()) Bad else TextC)
                Text("${risks.size} risk ${if (risks.size == 1) "sentence applies" else "sentences apply"}.", color = Mute, fontSize = 12.sp)
            }
            1 -> {
                Text(if (session.regionOk) "Region pin: ZA-JHB." else "Region pin does not match. This client is fail-closed and is not sending.", color = TextC)
                Text(if (lockNever) "Lock timer: Never. Never is the open state." else "Lock timer: $timer.", color = TextC)
                Text(
                    if (mineLabel != null) "This device’s label is $mineLabel." else "This device’s label loads with the device list.",
                    color = TextC,
                )
                Text(
                    if (mineErase) "A remote erase is waiting for the next contact." else "A remote erase is not waiting on this device.",
                    color = TextC,
                )
                Text("A device that never talks to the relay keeps its local copy.", color = Mute, fontSize = 12.sp)
            }
            2 -> {
                if (session.accountEmail.isNullOrBlank()) {
                    Text("This phone has no email on the account row.", color = TextC)
                } else {
                    Text("Signed in. This page does not say whether the address is confirmed.", color = TextC)
                }
                if (session.handle.isNullOrBlank()) {
                    Text("No handle is published.", color = TextC)
                } else {
                    Text("Handle @${session.handle} is published. The prefix directory can return the handle and the identity public keys. It does not return the email.", color = TextC)
                }
                for (i in 0 until rows.length()) {
                    val d = rows.getJSONObject(i)
                    Text(
                        d.optString("label") + " · hour band " + d.optString("created_band") +
                            (if (d.optBoolean("this_device")) " · this phone" else "") +
                            (if (d.optBoolean("revoked")) " · revoked" else "") +
                            (if (d.optBoolean("erase_requested")) " · erase requested" else ""),
                        color = TextC,
                        fontSize = 13.sp,
                    )
                }
                if (!devicesLoaded && !deviceErr) Text("Loading device rows.", color = Mute, fontSize = 12.sp)
                if (devicesLoaded && rows.length() == 0 && !deviceErr) Text("No device rows loaded.", color = Mute, fontSize = 12.sp)
                if (deviceErr) Text("Device list did not load.", color = Bad)
                Text("A new sign-in cannot open a mailbox that already exists.", color = Mute, fontSize = 12.sp)
            }
            3 -> {
                counts.forEach { (label, n) -> Text("$n  $label", color = TextC) }
                Text("Counts only. No message text, no attachment bytes, and no ranking of who you talk to.", color = Mute, fontSize = 12.sp)
                Text("Blocked entries stay in the local set that shared history round-trips. The directory skips them on this device.", color = Mute, fontSize = 12.sp)
            }
            4 -> {
                Text(
                    if (chambers.isEmpty()) "No chamber on this device." else "$lockedCount locked. ${openChambers.size} unlocked.",
                    color = TextC,
                )
                Text(
                    if (pinInMemory) "A chamber PIN is only in memory while it is open."
                    else "No chamber PIN is in memory. A chamber PIN is only kept in memory while that chamber is open.",
                    color = TextC,
                )
                Text("Opening Bleep does not open a chamber. The chamber blob uses the chamber PIN.", color = TextC)
                Text("Main history does not hold chamber text.", color = TextC)
            }
            else -> {
                if (risks.isNotEmpty()) {
                    Text("Risks", color = TextC, fontSize = 16.sp)
                    risks.forEach { Text(it, color = TextC) }
                }
                Text("Recommendations", color = TextC, fontSize = 16.sp)
                if (lockNever) {
                    TextButton(onClick = { session.autoLockSec = 300; bump() }) { Text("Set a lock timer", color = Amber) }
                }
                if (!session.handle.isNullOrBlank()) {
                    TextButton(onClick = {
                        scope.launch {
                            try {
                                withContext(Dispatchers.IO) { session.removeHandle() }
                            } catch (_: Exception) {}
                            bump()
                        }
                    }) { Text("Remove the handle", color = Amber) }
                }
                if (othersLive > 0) TextButton(onClick = onMe) { Text("Revoke or erase a device", color = Amber) }
                if (unverifiedPeer) TextButton(onClick = onChats) { Text("Verify a safety number", color = Amber) }
                if (openChambers.isNotEmpty()) {
                    TextButton(onClick = {
                        openChambers.forEach { session.lockChamber(it.id) }
                        bump()
                    }) { Text("Lock the chamber", color = Amber) }
                }
                if (!session.accountEmail.isNullOrBlank()) {
                    TextButton(onClick = onMe) { Text("Erase this device", color = Amber) }
                    TextButton(onClick = onMe) { Text("Close this mailbox", color = Amber) }
                }
                Text("Erase this device wipes this vault and leaves the shared mailbox for the others. Close this mailbox is the separate action: every device loses it, and the email can be used again.", color = Mute, fontSize = 12.sp)
                Text("Verify a safety number before treating a peer as checked. Lock the chamber before you leave the screen.", color = Mute, fontSize = 12.sp)
                Text("What this page does not show", color = TextC, fontSize = 16.sp)
                Text("No behaviour score, no activity feed, and no risky contacts.", color = TextC)
                Text("No email search, no display-name search, and no recommendation list.", color = TextC)
                Text("No copy of the device key, device credential, or chamber PIN.", color = TextC)
            }
        }
    }
}

@Composable
fun LiveLocationButton(session: Session, peer: Peer, bump: () -> Unit) {
    var sharing by remember { mutableStateOf(false) }
    val ctx = androidx.compose.ui.platform.LocalContext.current
    val scope = rememberCoroutineScope()
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) sharing = true
    }
    LaunchedEffect(sharing) {
        if (!sharing) return@LaunchedEffect
        val mgr = ctx.getSystemService(android.location.LocationManager::class.java) ?: run {
            sharing = false
            return@LaunchedEffect
        }
        val until = System.currentTimeMillis() + 15 * 60 * 1000
        var lastSent = 0L
        val listener = object : android.location.LocationListener {
            override fun onLocationChanged(loc: android.location.Location) {
                val now = System.currentTimeMillis()
                if (now > until) {
                    sharing = false
                    return
                }
                if (now - lastSent < 15_000L) return
                lastSent = now
                scope.launch {
                    withContext(Dispatchers.IO) { session.sendLocation(peer, loc.latitude, loc.longitude, until) }
                    bump()
                }
            }
        }
        val provider = listOf(
            android.location.LocationManager.GPS_PROVIDER,
            android.location.LocationManager.NETWORK_PROVIDER,
        ).firstOrNull { mgr.allProviders.contains(it) }
        if (provider == null) {
            sharing = false
            return@LaunchedEffect
        }
        try {
            mgr.getLastKnownLocation(provider)?.let { listener.onLocationChanged(it) }
            mgr.requestLocationUpdates(provider, 20_000L, 0f, listener, android.os.Looper.getMainLooper())
            delay((until - System.currentTimeMillis()).coerceAtLeast(0L))
        } catch (_: SecurityException) {
        } finally {
            runCatching { mgr.removeUpdates(listener) }
            sharing = false
        }
    }
    TextButton(onClick = {
        if (sharing) {
            sharing = false
            return@TextButton
        }
        val fine = android.Manifest.permission.ACCESS_FINE_LOCATION
        if (ctx.checkSelfPermission(fine) == android.content.pm.PackageManager.PERMISSION_GRANTED) sharing = true
        else ask.launch(fine)
    }) { Text(if (sharing) "Stop live location" else "Live location", color = Amber, fontSize = 12.sp) }
    if (sharing) Text("Sharing this chat for 15 minutes. It stops when you leave or tap Stop. Location is not sent in the background.", color = Mute, fontSize = 12.sp)
}

@Composable
fun ChannelsBlock(session: Session, bump: () -> Unit) {
    var name by remember { mutableStateOf("") }
    var post by remember { mutableStateOf("") }
    var rooms by remember { mutableStateOf(org.json.JSONArray()) }
    var open by remember { mutableStateOf<String?>(null) }
    var posts by remember { mutableStateOf(org.json.JSONArray()) }
    var err by remember { mutableStateOf("") }
    var loading by remember { mutableStateOf(true) }
    var refresh by remember { mutableStateOf(0) }
    var create by remember { mutableStateOf(false) }
    var creating by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf("") }
    var search by remember { mutableStateOf("") }
    var message by remember { mutableStateOf("") }
    val context = androidx.compose.ui.platform.LocalContext.current
    val scope = rememberCoroutineScope()
    LaunchedEffect(session.token, refresh, search) {
        loading = true
        err = ""
        try { rooms = withContext(Dispatchers.IO) { session.channelNames(search) } }
        catch (e: kotlinx.coroutines.CancellationException) { throw e }
        catch (e: Exception) { err = e.message ?: "Could not load channels." }
        finally { loading = false }
    }
    fun openChannel(id: String) {
        open = if (open == id) null else id
        posts = org.json.JSONArray()
        if (open == null) return
        scope.launch {
            try {
                val result = withContext(Dispatchers.IO) { session.channelPosts(id) }
                if (open == id) posts = result
            } catch (e: kotlinx.coroutines.CancellationException) { throw e }
            catch (e: Exception) { if (open == id) err = e.message ?: "Could not load posts." }
        }
    }
    Text("A public channel is readable by any Bleep account. The relay stores the text in the clear.", color = Mute, fontSize = 12.sp)
    if (message.isNotBlank()) Text(message, color = Mute)
    if (session.followedChannels.isNotEmpty()) Text("Following", color = TextC, fontSize = 17.sp)
    session.followedChannels.toList().forEach { (id, label) ->
        Row(verticalAlignment = Alignment.CenterVertically) {
            TextButton(modifier = Modifier.weight(1f), onClick = { openChannel(id) }) { Text(label) }
            TextButton(onClick = { session.followedChannels.remove(id); bump() }) { Text("Unfollow") }
        }
    }
    Field("Search channels", query) { query = it.take(40) }
    TextButton(enabled = !loading, onClick = { if (search == query.trim()) refresh++ else search = query.trim() }) { Text("Search") }
    if (loading) Text("Loading channels…", color = Mute)
    else if (rooms.length() == 0 && err.isBlank()) Text("No public channels yet.", color = Mute)
    TextButton(onClick = { create = !create }) { Text(if (create) "Cancel" else "+ Create channel", color = Amber) }
    if (create) Field("Channel name", name) { name = it }
    if (create) TextButton(enabled = name.isNotBlank() && !creating, onClick = {
        creating = true
        scope.launch {
            try {
                withContext(Dispatchers.IO) { session.createChannel(name.trim()) }
                name = ""
                create = false
                refresh++
                bump()
            } catch (e: kotlinx.coroutines.CancellationException) { throw e }
            catch (e: Exception) { err = e.message ?: "Could not create the channel." }
            finally { creating = false }
        }
    }) { Text("Create channel", color = Amber) }
    for (i in 0 until rooms.length()) {
        val row = rooms.getJSONObject(i)
        val id = row.optString("id")
        val label = row.optString("name")
        if (id in session.followedChannels) continue
        Row(Modifier.fillMaxWidth().background(Paper, RoundedCornerShape(14.dp)).clickable {
            openChannel(id)
        }.heightIn(min = 52.dp).padding(12.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(32.dp).background(Color(0xFF263F61), RoundedCornerShape(10.dp)), contentAlignment = Alignment.Center) {
                Text(label.take(1).uppercase(), color = Amber)
            }
            Text(label, color = TextC, modifier = Modifier.weight(1f))
            TextButton(onClick = { session.followedChannels[id] = label; bump() }) { Text("Follow") }
        }
    }
    if (open != null) {
        TextButton(onClick = {
            val id = open ?: return@TextButton
            val link = android.net.Uri.parse(session.boxUrl()).buildUpon().appendPath("app").appendQueryParameter("channel", id).build()
            context.getSystemService(android.content.ClipboardManager::class.java)
                ?.setPrimaryClip(android.content.ClipData.newPlainText("Bleep channel", link.toString()))
            message = "Channel link copied."
        }) { Text("Copy channel link") }
        for (i in 0 until posts.length()) {
            val p = posts.getJSONObject(i)
            Text(p.optString("name") + " " + p.optString("text"), color = TextC, fontSize = 13.sp)
        }
        EmojiField("Post", post) { post = it }
        TextButton(enabled = post.isNotBlank(), onClick = {
            val id = open ?: return@TextButton
            scope.launch {
                try {
                    withContext(Dispatchers.IO) { session.postChannel(id, post.trim()) }
                    post = ""
                    posts = withContext(Dispatchers.IO) { session.channelPosts(id) }
                } catch (e: Exception) { err = e.message ?: "post failed" }
            }
        }) { Text("Post", color = Amber) }
    }
    if (err.isNotEmpty()) {
        Text(err, color = Bad)
        TextButton(onClick = { refresh++ }) { Text("Refresh channels", color = Amber) }
    }
}

fun chatName(p: Peer) = p.nickname?.takeIf { it.isNotBlank() } ?: p.displayName

@Composable
private fun CallSheet(call: PhoneCall, onAnswer: (Peer) -> Unit, onHangup: () -> Unit) {
    val who = call.peer
    val title = when (call.phase) {
        "active" -> "In call"
        "ringing-in" -> "Incoming call"
        "ringing-out" -> "Ringing…"
        else -> "Calling…"
    }
    Column(Modifier.fillMaxWidth().padding(12.dp).background(Paper, RoundedCornerShape(12.dp)).padding(12.dp)) {
        Text(title, color = TextC, fontSize = 18.sp)
        Text(chatName(who ?: return), color = Mute, fontSize = 13.sp)
        Text("Signalling is sealed. TURN never sees a name. The call stays while Bleep is open.", color = Mute, fontSize = 12.sp)
        if (call.media == "video") {
            val egl = call.egl()
            val remote = call.remoteTrack
            val local = call.localTrack
            if (egl != null && remote != null) CallVideo(remote, egl, mirror = false, Modifier.fillMaxWidth().height(220.dp))
            if (egl != null && local != null) CallVideo(local, egl, mirror = true, Modifier.fillMaxWidth().height(120.dp))
        }
        if (call.error.isNotBlank()) Text(call.error, color = Bad, fontSize = 13.sp)
        Row {
            if (call.phase == "ringing-in" && who != null) {
                TextButton(onClick = { onAnswer(who) }) { Text("Answer", color = Amber) }
            }
            TextButton(onClick = onHangup) {
                Text(if (call.phase == "ringing-in") "Decline" else "Hang up", color = Bad)
            }
        }
    }
}

@Composable
private fun CallVideo(track: VideoTrack, egl: EglBase, mirror: Boolean, modifier: Modifier) {
    var view by remember { mutableStateOf<SurfaceViewRenderer?>(null) }
    AndroidView(
        factory = { ctx ->
            SurfaceViewRenderer(ctx).apply {
                init(egl.eglBaseContext, null)
                setMirror(mirror)
                setEnableHardwareScaler(true)
                view = this
            }
        },
        modifier = modifier,
        onRelease = { renderer ->
            view = null
            renderer.release()
        },
    )
    DisposableEffect(track, view) {
        val renderer = view
        if (renderer != null) track.addSink(renderer)
        onDispose {
            if (renderer != null) track.removeSink(renderer)
        }
    }
}

fun replyLine(m: ChatMsg): String {
    val t = m.text.trim()
    if (t.isNotEmpty()) return t.take(80)
    return when (m.kind) {
        "photo" -> "Photo"
        "voice" -> "Voice note"
        "file" -> "File"
        else -> "Message"
    }
}

fun nextDisappearSec(sec: Int?): Int? = when (sec) {
    null -> 86400
    86400 -> 604800
    604800 -> 7776000
    else -> null
}

fun disappearLabel(sec: Int?) = when (sec) {
    null -> "Disappear 24h"
    86400 -> "Disappear 7 days"
    604800 -> "Disappear 90 days"
    else -> "Keep history"
}

fun cyclePeerMute(peer: Peer) {
    val now = System.currentTimeMillis()
    val until = peer.mutedUntil
    if (until != null && until > 0 && until <= now) peer.mutedUntil = null
    val current = peer.mutedUntil
    val active = current != null && (current < 0 || current > now)
    peer.mutedUntil = when {
        !active -> now + 8 * 3600_000
        current != null && current > now && current - now <= 8 * 3600_000 + 120_000 -> now + 7 * 86400_000
        current != null && current > now -> -1L
        else -> null
    }
}

fun muteLabel(peer: Peer): String {
    val now = System.currentTimeMillis()
    val until = peer.mutedUntil
    if (until == null || (until > 0 && until <= now)) return "Mute 8 hours"
    if (until < 0) return "Unmute"
    if (until - now <= 8 * 3600_000 + 120_000) return "Mute 1 week"
    return "Mute until I turn it off"
}

fun lockLabel(sec: Int): String = when (sec) {
    0 -> "never"
    60 -> "60 seconds"
    300 -> "5 minutes"
    900 -> "15 minutes"
    3600 -> "1 hour"
    else -> "$sec seconds"
}

@Composable
private fun ApproveAndroidLink(session: Session) {
    val app = androidx.compose.ui.platform.LocalContext.current.applicationContext as BleepApp
    val scope = rememberCoroutineScope()
    var expanded by remember { mutableStateOf(false) }
    var code by remember { mutableStateOf("") }
    var pin by remember { mutableStateOf("") }
    var note by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    val takeQr = rememberLauncherForActivityResult(ActivityResultContracts.TakePicturePreview()) { bitmap ->
        if (bitmap != null) scope.launch {
            try {
                code = withContext(Dispatchers.Default) { decodeLinkQr(bitmap) }
                note = ""
            } catch (_: Exception) {
                note = "Could not read the QR code. Try again or paste the link code."
            }
        }
    }
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) {
            runCatching { takeQr.launch(null) }.onFailure { note = "No camera app is available." }
        } else {
            note = "Camera unavailable. Use a QR image or paste the link code."
        }
    }
    val readQr = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) scope.launch {
            try {
                code = withContext(Dispatchers.IO) {
                    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    app.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
                    require(bounds.outWidth > 0 && bounds.outHeight > 0)
                    var sample = 1
                    while (maxOf(bounds.outWidth, bounds.outHeight) / sample > 1600) sample *= 2
                    val options = BitmapFactory.Options().apply { inSampleSize = sample }
                    val bitmap = app.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) }
                        ?: error("Could not read the QR image.")
                    decodeLinkQr(bitmap)
                }
                note = ""
            } catch (_: Exception) {
                note = "Could not read the QR image. Paste the link code instead."
            }
        }
    }
    TextButton(onClick = { expanded = !expanded; pin = "" }) { Text("Link a device", color = Amber) }
    if (expanded) {
        Field("Link code", code) { code = it }
        TextButton(onClick = { camera.launch(Manifest.permission.CAMERA) }) { Text("Scan QR code", color = Amber) }
        TextButton(onClick = { readQr.launch("image/*") }) { Text("Read QR image", color = Amber) }
        Field("Vault PIN", pin, password = true) { pin = it }
        TextButton(enabled = !busy && pin.isNotBlank() && code.isNotBlank(), onClick = {
            val enteredPin = pin
            val enteredCode = code
            pin = ""
            busy = true
            scope.launch {
                try {
                    withContext(Dispatchers.IO) {
                        check(runCatching { app.vault.load(enteredPin) }.isSuccess) { "Could not verify your vault PIN." }
                        session.approveLink(enteredCode)
                    }
                    code = ""
                    note = "Device approved. Continue on the new device."
                } catch (ex: Exception) {
                    note = ex.message ?: "Could not approve the device."
                } finally {
                    busy = false
                }
            }
        }) { Text("Approve device", color = Amber) }
    }
    if (note.isNotBlank()) Text(note, color = Mute)
}

private fun decodeLinkQr(bitmap: Bitmap): String {
    val pixels = IntArray(bitmap.width * bitmap.height)
    bitmap.getPixels(pixels, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)
    val source = com.google.zxing.RGBLuminanceSource(bitmap.width, bitmap.height, pixels)
    val binary = com.google.zxing.BinaryBitmap(com.google.zxing.common.HybridBinarizer(source))
    val text = com.google.zxing.qrcode.QRCodeReader().decode(binary).text
    return za.bleep.personal.protocol.DeviceLinkCode.parse(text).toString()
}

@Composable
private fun ActionIcon(label: String, pathData: String, color: Color) {
    val path = remember(pathData) { PathParser().parsePathString(pathData).toPath() }
    Canvas(Modifier.size(22.dp).then(if (label.isBlank()) Modifier else Modifier.semantics { contentDescription = label })) {
        scale(size.width / 24f, size.height / 24f, pivot = androidx.compose.ui.geometry.Offset.Zero) {
            drawPath(path, color, style = Stroke(width = 1.8f, cap = StrokeCap.Round, join = StrokeJoin.Round))
        }
    }
}

@Composable
fun Field(label: String, value: String, password: Boolean = false, on: (String) -> Unit) {
    OutlinedTextField(
        value, on, label = { Text(label, color = Mute) },
        modifier = Modifier.fillMaxWidth(),
        visualTransformation = if (password) androidx.compose.ui.text.input.PasswordVisualTransformation()
        else androidx.compose.ui.text.input.VisualTransformation.None,
        colors = fieldColors(),
    )
}

@Composable
fun AmberButton(label: String, onClick: () -> Unit) {
    Button(
        onClick,
        colors = ButtonDefaults.buttonColors(containerColor = Amber, contentColor = Ink),
        modifier = Modifier.fillMaxWidth(),
    ) { Text(label) }
}

@Composable
fun fieldColors() = OutlinedTextFieldDefaults.colors(
    focusedTextColor = TextC,
    unfocusedTextColor = TextC,
    focusedBorderColor = Amber,
    unfocusedBorderColor = Mute,
)

@Composable
fun JpegFace(b64: String?, edge: Int) {
    if (b64.isNullOrBlank()) return
    val bmp = remember(b64) {
        try {
            val raw = Bytes.b64d(b64)
            BitmapFactory.decodeByteArray(raw, 0, raw.size)?.asImageBitmap()
        } catch (_: Exception) {
            null
        }
    }
    if (bmp != null) Image(bmp, "Profile photo", Modifier.size(edge.dp))
}

fun shrinkJpeg(bytes: ByteArray, maxEdge: Int): ByteArray {
    val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return bytes
    val longest = maxOf(bmp.width, bmp.height).coerceAtLeast(1)
    val scale = maxEdge.toFloat() / longest
    val scaled = if (scale < 1f) {
        Bitmap.createScaledBitmap(bmp, (bmp.width * scale).toInt().coerceAtLeast(1), (bmp.height * scale).toInt().coerceAtLeast(1), true)
    } else bmp
    val out = java.io.ByteArrayOutputStream()
    scaled.compress(Bitmap.CompressFormat.JPEG, 82, out)
    return out.toByteArray()
}

fun qrBitmap(content: String): Bitmap {
    val bits = QRCodeWriter().encode(content, BarcodeFormat.QR_CODE, 512, 512)
    val bmp = Bitmap.createBitmap(bits.width, bits.height, Bitmap.Config.RGB_565)
    for (x in 0 until bits.width) for (y in 0 until bits.height) {
        bmp.setPixel(x, y, if (bits[x, y]) 0xFF101114.toInt() else 0xFFFFFFFF.toInt())
    }
    return bmp
}
