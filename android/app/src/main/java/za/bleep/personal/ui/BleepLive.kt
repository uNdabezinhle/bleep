package za.bleep.personal.ui

import android.Manifest
import android.content.pm.PackageManager
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.net.Uri
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.widget.MediaController
import android.widget.VideoView
import android.view.WindowManager
import androidx.compose.foundation.background
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import com.pedro.common.ConnectChecker
import com.pedro.library.generic.GenericStream
import com.pedro.library.util.sources.video.Camera2Source
import com.pedro.library.util.sources.audio.MicrophoneSource
import com.pedro.encoder.input.video.CameraHelper
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import za.bleep.personal.protocol.Session
import java.net.URI
import java.security.KeyStore
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager

private val categories = listOf("gaming", "music", "sports", "talk", "creative", "other")

@Composable
private fun LiveWindow(fullScreen: Boolean, content: @Composable () -> Unit) {
    val window = (LocalView.current.parent as? DialogWindowProvider)?.window
    DisposableEffect(window, fullScreen) {
        window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        val insets = window?.let { WindowCompat.getInsetsController(it, it.decorView) }
        if (fullScreen) insets?.hide(WindowInsetsCompat.Type.systemBars())
        onDispose { if (fullScreen) insets?.show(WindowInsetsCompat.Type.systemBars()) }
    }
    Column(Modifier.fillMaxSize().background(androidx.compose.material3.MaterialTheme.colorScheme.surface)
        .verticalScroll(rememberScrollState()).padding(12.dp)) { content() }
}

@Composable
private fun liveMessages(session: Session, id: String?, enabled: Boolean): JSONArray {
    var chat by remember(id) { mutableStateOf(JSONArray()) }
    LaunchedEffect(id, enabled) {
        if (id == null || !enabled) return@LaunchedEffect
        while (true) {
            val events = Channel<JSONArray>(Channel.CONFLATED)
            val socket = session.liveChat(id, object : WebSocketListener() {
                override fun onMessage(webSocket: WebSocket, text: String) {
                    runCatching { JSONObject(text).getJSONArray("items") }.getOrNull()?.let { events.trySend(it) }
                }
                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) { events.close() }
                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) { events.close() }
            })
            try { for (messages in events) chat = messages }
            finally { socket.close(1000, null); events.cancel() }
            delay(2500)
        }
    }
    return chat
}

@Composable
private fun LiveChatOverlay(chat: JSONArray, modifier: Modifier) {
    if (chat.length() == 0) return
    Column(modifier.fillMaxWidth(.75f).background(Color.Black.copy(alpha = .78f)).padding(8.dp)) {
        for (index in (chat.length() - 4).coerceAtLeast(0) until chat.length()) {
            val entry = chat.getJSONObject(index)
            Text("@${entry.getString("handle")}  ${entry.getString("text")}", color = Color.White,
                maxLines = 2, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
        }
    }
}

private fun liveIngestTrustManager(host: String): X509TrustManager {
    val factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
    factory.init(null as KeyStore?)
    val platform = factory.trustManagers.filterIsInstance<X509TrustManager>().single()
    return object : X509TrustManager by platform {
        override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
            platform.checkServerTrusted(chain, authType)
            val matches = chain.firstOrNull()?.subjectAlternativeNames.orEmpty().any { name ->
                name.getOrNull(0) == 2 && host.equals(name.getOrNull(1) as? String, ignoreCase = true)
            }
            if (!matches) throw CertificateException("The ingest certificate does not name the BleepLive host.")
        }
    }
}

@Composable
fun BleepLivePane(session: Session) {
    val scope = rememberCoroutineScope()
    var status by remember { mutableStateOf<JSONObject?>(null) }
    var view by remember { mutableStateOf("live") }
    var query by remember { mutableStateOf("") }
    var category by remember { mutableStateOf("") }
    var items by remember { mutableStateOf(JSONArray()) }
    var selected by remember { mutableStateOf<String?>(null) }
    var studio by remember { mutableStateOf(false) }
    var studioLive by remember { mutableStateOf(false) }
    var fullScreen by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf("") }
    var offset by remember { mutableIntStateOf(0) }
    var next by remember { mutableStateOf<Int?>(null) }
    var generation by remember { mutableIntStateOf(0) }
    LaunchedEffect(session) {
        try { status = withContext(Dispatchers.IO) { session.live("/status") } }
        catch (failure: Exception) { if (failure is CancellationException) throw failure; error = "BleepLive is unavailable." }
    }
    LaunchedEffect(status, view, query, category, selected, offset, generation) {
        if (status?.optBoolean("enabled") != true || selected != null) return@LaunchedEffect
        delay(200)
        try {
            val filter = if (category.isEmpty()) "" else "&category=" + Uri.encode(category)
            val response = withContext(Dispatchers.IO) {
                session.live(if (view == "reports") "/reports" else "/broadcasts?view=$view&q=${Uri.encode(query)}&offset=$offset$filter")
            }
            items = response.optJSONArray("items") ?: JSONArray()
            next = response.optInt("next").takeIf { it > 0 }
            error = ""
        } catch (failure: Exception) {
            if (failure is CancellationException) throw failure
            error = failure.message ?: "Could not load BleepLive."
        }
    }
    Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (error.isNotEmpty()) Text(error)
        if (status == null) { Text("Loading BleepLive"); return@Column }
        if (status?.optBoolean("enabled") != true) { Text("BleepLive is unavailable."); return@Column }
        if (status?.optBoolean("can_broadcast") == true) TextButton(onClick = { studio = !studio }) {
            Text(if (studio) "Close studio" else "Creator studio")
        }
        if (studio) Dialog(onDismissRequest = { if (!studioLive) studio = false else fullScreen = false },
            properties = DialogProperties(usePlatformDefaultWidth = false)) {
            LiveWindow(studioLive && fullScreen) {
                if (!studioLive) TextButton(onClick = { studio = false }) { Text("Close studio") }
                if (studioLive) TextButton(onClick = { fullScreen = !fullScreen }) {
                    Text(if (fullScreen) "Exit full screen" else "Full screen")
                }
                AndroidLiveStudio(session, fullScreen = studioLive && fullScreen, onCreated = {
                    studioLive = true
                    fullScreen = true
                }, onEnded = { studioLive = false; generation++ })
            }
        }
        val id = selected
        if (id != null) {
            TextButton(onClick = { selected = null }) { Text("Browse broadcasts") }
            if (fullScreen) Dialog(onDismissRequest = { fullScreen = false },
                properties = DialogProperties(usePlatformDefaultWidth = false)) {
                LiveWindow(true) {
                    TextButton(onClick = { fullScreen = false }) { Text("Exit full screen") }
                    key(id) { LiveWatch(session, id, fullScreen = true) }
                }
            } else {
                TextButton(onClick = { fullScreen = true }) { Text("Full screen") }
                key(id) { LiveWatch(session, id) }
            }
            return@Column
        }
        Row {
            listOf("live" to "Live", "following" to "Following", "replays" to "Replays").forEach { (mode, label) ->
                TextButton(onClick = { view = mode; offset = 0 }) { Text(label) }
            }
        }
        if (status?.optBoolean("can_broadcast") == true) TextButton(onClick = { view = "mine"; offset = 0 }) { Text("My broadcasts") }
        if (status?.optBoolean("moderator") == true) TextButton(onClick = { view = "reports" }) { Text("Reports") }
        if (view != "reports") {
            Field("Search by title or handle", query) { query = it.take(120); offset = 0 }
            CategoryPicker(category.ifEmpty { "All categories" }, true) { category = it; offset = 0 }
        }
        if (items.length() == 0) Text("No broadcasts to show.")
        for (index in 0 until items.length()) {
            val item = items.getJSONObject(index)
            if (view == "reports") {
                Text(item.optString("reason"))
                TextButton(onClick = { selected = item.getString("broadcast_id") }) { Text("Review broadcast") }
                TextButton(onClick = {
                    scope.launch {
                        try { withContext(Dispatchers.IO) { session.live("/reports/" + item.getString("id"), "DELETE") }; generation++ }
                        catch (failure: Exception) { if (failure is CancellationException) throw failure; error = "Could not resolve the report." }
                    }
                }) { Text("Resolve") }
            } else {
                TextButton(onClick = { selected = item.getString("id"); fullScreen = view != "replays" }) { Text(item.getString("title")) }
                Text("@${item.getString("channel")} · ${item.getString("category")}")
            }
        }
        if (offset > 0) TextButton(onClick = { offset = (offset - 24).coerceAtLeast(0) }) { Text("Previous") }
        next?.let { page -> TextButton(onClick = { offset = page }) { Text("Next") } }
    }
}

@Composable
private fun CategoryPicker(value: String, all: Boolean = false, choose: (String) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    Column {
        TextButton(onClick = { expanded = true }) { Text("Category · $value") }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            val options = if (all) listOf("") + categories else categories
            options.forEach { item ->
                DropdownMenuItem(text = { Text(item.ifEmpty { "All categories" }) }, onClick = { expanded = false; choose(item) })
            }
        }
    }
}

@Composable
private fun LiveWatch(session: Session, id: String, fullScreen: Boolean = false) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val path = "/broadcasts/$id"
    var item by remember { mutableStateOf<JSONObject?>(null) }
    var showChat by remember { mutableStateOf(true) }
    var message by remember { mutableStateOf("") }
    var reportId by remember { mutableStateOf<String?>(null) }
    var reportReason by remember { mutableStateOf("") }
    var error by remember { mutableStateOf("") }
    var notice by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    suspend fun refresh() { item = withContext(Dispatchers.IO) { session.live(path) } }
    fun action(suffix: String, method: String, body: JSONObject? = null, success: () -> Unit = {}) {
        if (busy) return
        busy = true
        scope.launch {
            try {
                withContext(Dispatchers.IO) { session.live(path + suffix, method, body) }
                success()
                refresh()
            } catch (failure: Exception) {
                if (failure is CancellationException) throw failure
                error = failure.message ?: "Could not update the broadcast."
            } finally { busy = false }
        }
    }
    LaunchedEffect(id) {
        while (true) {
            try { refresh() }
            catch (failure: Exception) {
                if (failure is CancellationException) throw failure
                item = null; error = "Broadcast unavailable."
            }
            delay(4000)
        }
    }
    val current = item
    val live = current?.optString("state") == "live"
    val chat = liveMessages(session, id, live)
    if (error.isNotEmpty()) Text(error)
    if (notice.isNotEmpty()) Text(notice)
    if (current == null) return
    Text(current.getString("title"))
    Text("@${current.getString("channel")} · ${current.getString("category")}")
    val url = current.optString("playback").takeIf { it.startsWith("https://") }
    if (url != null) key(url) {
        val player = remember { VideoView(context) }
        DisposableEffect(player) { onDispose { player.stopPlayback() } }
        Box(Modifier.fillMaxWidth().height(if (fullScreen) (LocalConfiguration.current.screenHeightDp * .66f).dp else 220.dp)) {
        AndroidView(factory = {
            player.apply {
                setMediaController(MediaController(context))
                setOnPreparedListener { start() }
                setOnErrorListener { _, _, _ -> error = "Video could not be played."; true }
                setVideoURI(Uri.parse(url))
            }
        }, modifier = Modifier.fillMaxSize())
        if (current.optBoolean("paused")) Text("Broadcast paused", color = Color.White,
            modifier = Modifier.align(Alignment.Center).background(Color.Black).padding(10.dp))
        if (live && showChat) LiveChatOverlay(chat, Modifier.align(Alignment.BottomStart))
        }
    } else Text(if (current.optString("state") == "starting") "Waiting for video" else "Broadcast ended")
    if (live) TextButton(onClick = { showChat = !showChat }) { Text(if (showChat) "Hide chat" else "Show chat") }
    if (!current.optBoolean("mine")) TextButton(enabled = !busy, onClick = {
        action("/follow", if (current.optBoolean("following")) "DELETE" else "PUT")
    }) { Text(if (current.optBoolean("following")) "Unfollow" else "Follow") }
    TextButton(onClick = {
        val share = android.content.Intent(android.content.Intent.ACTION_SEND).setType("text/plain")
            .putExtra(android.content.Intent.EXTRA_TEXT, session.liveWatchLink(id))
        context.startActivity(android.content.Intent.createChooser(share, "Share broadcast"))
    }) { Text("Share broadcast") }
    TextButton(onClick = { reportId = ""; reportReason = "" }) { Text("Report broadcast") }
    val replay = current.optString("replay")
    val moderate = current.optBoolean("can_moderate")
    if (moderate && current.optString("state") != "ended") TextButton(enabled = !busy, onClick = { action("/end", "POST") }) { Text("End broadcast") }
    if (current.optBoolean("mine") && replay == "ready") TextButton(enabled = !busy, onClick = { action("/replay", "PUT") }) { Text("Publish replay") }
    if (moderate && replay == "published") TextButton(enabled = !busy, onClick = { action("/replay?unpublish=true", "PUT") }) { Text("Unpublish replay") }
    if (moderate && replay in listOf("ready", "published")) {
        var confirmDelete by remember { mutableStateOf(false) }
        TextButton(enabled = !busy, onClick = { confirmDelete = true }) { Text("Delete replay") }
        if (confirmDelete) androidx.compose.material3.AlertDialog(onDismissRequest = { confirmDelete = false },
            title = { Text("Delete this replay?") },
            confirmButton = { TextButton(onClick = { confirmDelete = false; action("/replay", "DELETE") }) { Text("Delete") } },
            dismissButton = { TextButton(onClick = { confirmDelete = false }) { Text("Cancel") } })
    }
    reportId?.let { chatId ->
        Field("Reason for report", reportReason) { reportReason = it.take(500) }
        TextButton(enabled = !busy && reportReason.trim().length >= 3, onClick = {
            val body = JSONObject().put("reason", reportReason)
            if (chatId.isNotEmpty()) body.put("chat_id", chatId)
            action("/report", "POST", body) { reportId = null; notice = "Report submitted." }
        }) { Text("Submit report") }
        TextButton(onClick = { reportId = null }) { Text("Cancel report") }
    }
    if (live && showChat) {
        Text("Live chat")
        for (index in 0 until chat.length()) {
            val entry = chat.getJSONObject(index)
            key(entry.getString("id")) {
                Text("@${entry.getString("handle")}  ${entry.getString("text")}")
                Row {
                    TextButton(onClick = { reportId = entry.getString("id"); reportReason = "" }) { Text("Report") }
                    if (moderate) {
                        var expanded by remember { mutableStateOf(false) }
                        Column {
                            TextButton(onClick = { expanded = true }) { Text("Moderate") }
                            DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
                                listOf("remove" to "Remove message", "mute" to "Mute for 10 minutes", "ban" to "Ban",
                                    "restore" to "Restore access").forEach { (choice, label) ->
                                    DropdownMenuItem(text = { Text(label) }, onClick = {
                                        expanded = false
                                        action("/chat/${entry.getString("id")}/moderate", "POST", JSONObject().put("action", choice))
                                    })
                                }
                            }
                        }
                    }
                }
            }
        }
        EmojiField("Message", message, 400) { message = it }
        TextButton(enabled = !busy && message.isNotBlank(), onClick = {
            action("/chat", "POST", JSONObject().put("text", message)) { message = "" }
        }) { Text("Send") }
    }
}

@Composable
private fun AndroidLiveStudio(session: Session, fullScreen: Boolean, onCreated: (String) -> Unit, onEnded: () -> Unit) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var title by remember { mutableStateOf("") }
    var category by remember { mutableStateOf("gaming") }
    var record by remember { mutableStateOf(false) }
    var preparing by remember { mutableStateOf(false) }
    var cameraReady by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var active by remember { mutableStateOf<String?>(null) }
    var paused by remember { mutableStateOf(false) }
    var showChat by remember { mutableStateOf(true) }
    var cameraFacing by remember { mutableStateOf(CameraHelper.Facing.BACK) }
    var microphoneWasMuted by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("") }
    val lifecycle = androidx.compose.ui.platform.LocalLifecycleOwner.current
    val encoder = remember {
        GenericStream(context, object : ConnectChecker {
            override fun onConnectionStarted(url: String) { scope.launch { message = "Connecting to BleepLive…" } }
            override fun onConnectionSuccess() { scope.launch { message = "Camera and microphone are broadcasting." } }
            override fun onConnectionFailed(reason: String) { scope.launch { message = "Ingest disconnected. End the session to retry." } }
            override fun onNewBitrate(bitrate: Long) = Unit
            override fun onDisconnect() { scope.launch { message = "Camera disconnected." } }
            override fun onAuthError() { scope.launch { message = "The media host rejected this stream." } }
            override fun onAuthSuccess() = Unit
        })
    }
    val chat = liveMessages(session, active, active != null)
    val cameraSource = encoder.videoSource as? Camera2Source
    val canFlipCamera = remember(context, cameraReady) {
        if (!cameraReady || cameraSource == null) false
        else runCatching {
            val manager = context.getSystemService(CameraManager::class.java)
            val directions = manager.cameraIdList.map { id ->
                manager.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING)
            }
            CameraCharacteristics.LENS_FACING_FRONT in directions && CameraCharacteristics.LENS_FACING_BACK in directions
        }.getOrDefault(false)
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
        preparing = result.values.all { it } && result.isNotEmpty()
        if (!preparing) message = "Camera and microphone permissions are required."
    }
    fun stopCamera() {
        if (encoder.isStreaming) encoder.stopStream()
        if (encoder.isOnPreview) encoder.stopPreview()
        cameraReady = false
        preparing = false
    }
    DisposableEffect(lifecycle, encoder) {
        val observer = androidx.lifecycle.LifecycleEventObserver { _, event ->
            if (event == androidx.lifecycle.Lifecycle.Event.ON_STOP) stopCamera()
        }
        lifecycle.lifecycle.addObserver(observer)
        onDispose { lifecycle.lifecycle.removeObserver(observer); encoder.release() }
    }
    Text("Creator studio")
    if (active == null) {
        Text("Your live video and chat are public.")
        Field("Title", title) { title = it.take(120) }
        CategoryPicker(category) { category = it }
        Row { Checkbox(checked = record, onCheckedChange = { record = it }); Text("Record a private replay") }
    }
    if (message.isNotEmpty()) Text(message)
    if (!preparing && active == null) TextButton(onClick = {
        val required = arrayOf(Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO)
        if (required.all { ContextCompat.checkSelfPermission(context, it) == PackageManager.PERMISSION_GRANTED }) preparing = true
        else permission.launch(required)
    }) { Text("Preview camera and microphone") }
    if (preparing) Box(Modifier.fillMaxWidth().height(if (fullScreen) (LocalConfiguration.current.screenHeightDp * .70f).dp else 220.dp)) {
        AndroidView(factory = {
        SurfaceView(context).apply {
            holder.addCallback(object : SurfaceHolder.Callback {
                override fun surfaceCreated(holder: SurfaceHolder) = Unit
                override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
                    if (encoder.isOnPreview || encoder.isStreaming) return
                    try {
                        check(encoder.prepareVideo(1280, 720, 2_000_000) && encoder.prepareAudio(48_000, true, 96_000))
                        encoder.startPreview(holder.surface, width, height)
                        cameraReady = true
                    } catch (_: Exception) { message = "This device could not start the camera preview." }
                }
                override fun surfaceDestroyed(holder: SurfaceHolder) { stopCamera() }
            })
        }
        }, modifier = Modifier.fillMaxSize())
        if (active != null && showChat) LiveChatOverlay(chat, Modifier.align(Alignment.BottomStart))
    }
    if (cameraReady && canFlipCamera && !paused) TextButton(enabled = !busy, onClick = {
        try { cameraSource?.switchCamera(); cameraSource?.let { cameraFacing = it.getCameraFacing() } }
        catch (_: Exception) { message = "Could not switch cameras." }
    }) { Text("Flip camera") }
    val runningId = active
    if (runningId != null) {
        TextButton(onClick = { showChat = !showChat }) { Text(if (showChat) "Hide chat" else "Show chat") }
        TextButton(enabled = !busy && encoder.isStreaming, onClick = {
            busy = true
            scope.launch {
                val microphone = encoder.audioSource as? MicrophoneSource
                try {
                    if (paused) {
                        withContext(Dispatchers.IO) { session.live("/broadcasts/$runningId/pause", "PUT", JSONObject().put("paused", false)) }
                        val camera = Camera2Source(context)
                        if (cameraFacing == CameraHelper.Facing.FRONT) camera.switchCamera()
                        encoder.changeVideoSource(camera)
                        if (!microphoneWasMuted) microphone?.unMute()
                        paused = false
                        message = "Broadcast resumed."
                    } else {
                        checkNotNull(microphone)
                        microphoneWasMuted = microphone.isMuted()
                        microphone.mute()
                        encoder.changeVideoSource(LiveHoldingSource())
                        paused = true
                        withContext(Dispatchers.IO) { session.live("/broadcasts/$runningId/pause", "PUT", JSONObject().put("paused", true)) }
                        message = "Broadcast paused."
                    }
                } catch (failure: Exception) {
                    if (failure is CancellationException) throw failure
                    if (!paused) stopCamera()
                    message = if (paused) "Could not update the room. Your feed remains paused." else "Could not pause safely. The camera was stopped."
                } finally { busy = false }
            }
        }) { Text(if (paused) "Resume broadcast" else "Pause broadcast") }
    }
    if (active == null) {
        TextButton(enabled = !busy && cameraReady && title.trim().length >= 3, onClick = {
            busy = true
            scope.launch {
                try {
                    val input = withContext(Dispatchers.IO) { session.live("/broadcasts", "POST", JSONObject()
                        .put("title", title.trim()).put("category", category).put("source", "android").put("record", record)) }
                    val id = input.getString("id")
                    active = id
                    try {
                        val base = input.getString("rtmps")
                        val endpoint = URI(base)
                        require(endpoint.scheme == "rtmps" && cameraReady)
                        val host = requireNotNull(endpoint.host)
                        encoder.getStreamClient().addCertificates(arrayOf(liveIngestTrustManager(host)))
                        encoder.startStream(base + "/" + input.getString("key"))
                        onCreated(id)
                    } catch (error: Exception) {
                        withContext(Dispatchers.IO) { session.live("/broadcasts/$id/end", "POST") }
                        active = null
                        throw error
                    }
                } catch (failure: Exception) {
                    if (failure is CancellationException) throw failure
                    message = "Could not start broadcasting."
                } finally { busy = false }
            }
        }) { Text("Go live") }
    } else TextButton(enabled = !busy, onClick = {
        val id = active ?: return@TextButton
        stopCamera()
        busy = true
        scope.launch {
            try {
                withContext(Dispatchers.IO) { session.live("/broadcasts/$id/end", "POST") }
                if (paused) {
                    encoder.changeVideoSource(Camera2Source(context))
                    (encoder.audioSource as? MicrophoneSource)?.unMute()
                }
                active = null
                paused = false
                onEnded()
            }
            catch (failure: Exception) { if (failure is CancellationException) throw failure; message = "Could not confirm the end. Retry when connected." }
            finally { busy = false }
        }
    }) { Text("End stream") }
}
