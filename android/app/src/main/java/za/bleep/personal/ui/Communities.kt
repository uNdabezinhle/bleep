package za.bleep.personal.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.net.Uri
import android.graphics.BitmapFactory
import android.widget.MediaController
import android.widget.VideoView
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.AlertDialog
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import za.bleep.personal.protocol.Session

@Composable
fun CommunitiesPane(session: Session) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val clipboard = context.getSystemService(ClipboardManager::class.java)
    var rooms by remember { mutableStateOf<JSONObject?>(null) }
    var room by remember { mutableStateOf<JSONObject?>(null) }
    var feed by remember { mutableStateOf(JSONObject()) }
    var detail by remember { mutableStateOf<JSONObject?>(null) }
    var query by remember { mutableStateOf("") }
    var title by remember { mutableStateOf("") }
    var description by remember { mutableStateOf("") }
    var draft by remember { mutableStateOf("") }
    var attachment by remember { mutableStateOf<Uri?>(null) }
    val pickAttachment = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { attachment = it }
    var showCreate by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var notice by remember { mutableStateOf("") }
    var reportId by remember { mutableStateOf<String?>(null) }
    var reason by remember { mutableStateOf("") }
    var confirmation by remember { mutableStateOf<String?>(null) }
    val roomPath = room?.optString("id")?.let { "/$it" }.orEmpty()
    val currentPost = detail?.optJSONObject("post")
    val postPath = currentPost?.optString("id")?.let { "$roomPath/posts/$it" }

    suspend fun request(path: String = "", method: String = "GET", body: JSONObject? = null): JSONObject =
        withContext(Dispatchers.IO) { session.community(path, method, body) }

    fun run(work: suspend () -> Unit) {
        if (busy) return
        busy = true
        notice = ""
        scope.launch {
            try { work() }
            catch (error: CancellationException) { throw error }
            catch (_: Exception) { notice = "Could not complete the Communities request." }
            finally { busy = false }
        }
    }

    suspend fun explore(offset: Int = 0) {
        val page = request("?q=${Uri.encode(query)}&offset=$offset")
        rooms = appendCommunityPage(rooms, page, offset)
    }

    suspend fun open(id: String) {
        val selected = request("/$id")
        val posts = request("/$id/posts")
        room = selected
        feed = posts
        detail = null
        draft = ""
        attachment = null
        reportId = null
    }

    LaunchedEffect(session.token) { run { explore() } }

    val pending = confirmation
    if (pending != null) AlertDialog(
        onDismissRequest = { confirmation = null },
        title = { Text(if (pending == roomPath) "Close community?" else "Remove this content?") },
        text = { Text("It will no longer be visible to community readers.") },
        confirmButton = { TextButton(onClick = {
            confirmation = null
            run {
                request(pending, "DELETE")
                if (pending == roomPath) { room = null; detail = null; explore() }
                else if (postPath != null && pending != postPath) detail = request(postPath)
                else room?.let { open(it.getString("id")) }
            }
        }) { Text("Confirm") } },
        dismissButton = { TextButton(onClick = { confirmation = null }) { Text("Cancel") } },
    )

    @Composable
    fun Moderation(item: JSONObject) {
        val id = item.getString("id")
        Row {
            TextButton(enabled = !busy, onClick = { reportId = id; reason = "" }) { Text("Report") }
            if (room?.optBoolean("owner") == true) TextButton(enabled = !busy, onClick = {
                confirmation = "$roomPath/posts/$id"
            }) { Text("Remove") }
        }
    }

    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(9.dp)) {
        Text("Posts are visible to signed-in Bleep members.")
        if (notice.isNotBlank()) Text(notice)
        val selected = room
        if (selected == null) {
            Field("Search communities", query) { query = it.take(60) }
            TextButton(enabled = !busy, onClick = { run { explore() } }) { Text("Search") }
            Text("Explore", fontSize = 20.sp)
            communityItems(rooms).forEach { item ->
                TextButton(enabled = !busy, onClick = { run { open(item.getString("id")) } }) {
                    Column {
                        Text(item.optString("name"))
                        if (item.optString("description").isNotBlank()) Text(item.optString("description"))
                    }
                }
            }
            if (rooms != null && communityItems(rooms).isEmpty()) Text("No communities found.")
            val next = rooms?.optInt("next", -1) ?: -1
            if (next >= 0) TextButton(enabled = !busy, onClick = { run { explore(next) } }) { Text("More communities") }
            if (rooms != null) TextButton(enabled = !busy, onClick = { showCreate = !showCreate }) { Text("Create a community") }
            if (showCreate) {
                Field("Name", title) { title = it.take(60) }
                Field("Description", description) { description = it.take(400) }
                TextButton(enabled = !busy && title.trim().length >= 2, onClick = {
                    run {
                        val created = request("", "POST", JSONObject().put("name", title).put("description", description))
                        title = ""; description = ""; showCreate = false
                        open(created.getString("id"))
                    }
                }) { Text("Create community") }
            }
        } else {
            TextButton(enabled = !busy, onClick = { run {
                if (postPath != null) open(selected.getString("id")) else { room = null; explore() }
            } }) { Text(if (postPath != null) "Back to feed" else "Back to Explore") }
            Text(selected.optString("name"), fontSize = 22.sp)
            if (selected.optString("description").isNotBlank()) Text(selected.optString("description"))
            val joined = selected.optBoolean("joined")
            if (!selected.optBoolean("owner")) TextButton(enabled = !busy, onClick = { run {
                val result = request("$roomPath/membership", if (joined) "DELETE" else "PUT")
                room = JSONObject(selected.toString()).put("joined", result.getBoolean("joined"))
            } }) { Text(if (joined) "Leave community" else "Join community") }
            if (selected.optBoolean("owner") && postPath == null) TextButton(enabled = !busy, onClick = {
                confirmation = roomPath
            }) { Text("Close community") }
            reportId?.let { target ->
                Field("Reason for reporting", reason) { reason = it.take(400) }
                Row {
                    TextButton(enabled = !busy && reason.isNotBlank(), onClick = { run {
                        request("$roomPath/posts/$target/report", "PUT", JSONObject().put("reason", reason))
                        reportId = null; reason = ""; notice = "Report submitted."
                    } }) { Text("Submit report") }
                    TextButton(onClick = { reportId = null; reason = "" }) { Text("Cancel") }
                }
            }
            if (currentPost != null && postPath != null) {
                CommunityPostText(currentPost)
                if (currentPost.optBoolean("media")) CommunityAttachment(session, postPath)
                Moderation(currentPost)
            }
            if (joined) {
                Field(if (postPath == null) "Write a post" else "Add a comment", draft) { draft = it.take(4000) }
                if (postPath == null) TextButton(enabled = !busy, onClick = {
                    pickAttachment.launch(arrayOf("image/png", "image/jpeg", "image/webp", "video/mp4"))
                }) { Text(if (attachment == null) "Attach image or video" else "Change attachment") }
                TextButton(enabled = !busy && draft.isNotBlank(), onClick = { run {
                    val file = if (postPath == null) attachment?.let { uri ->
                        withContext(Dispatchers.IO) {
                            val mime = context.contentResolver.getType(uri) ?: error("Unknown attachment type.")
                            val data = context.contentResolver.openInputStream(uri)?.use { input ->
                                val output = java.io.ByteArrayOutputStream()
                                val buffer = ByteArray(8192)
                                while (true) {
                                    val size = input.read(buffer)
                                    if (size < 0) break
                                    require(output.size() + size <= 4 * 1024 * 1024) { "Attachment is too large." }
                                    output.write(buffer, 0, size)
                                }
                                output.toByteArray()
                            } ?: error("Could not read the attachment.")
                            mime to data
                        }
                    } else null
                    val body = JSONObject().put("text", draft).put("name", session.id.displayName)
                    val created = request(if (postPath == null) "$roomPath/posts" else "$postPath/comments", "POST", body)
                    draft = ""
                    attachment = null
                    if (file != null) {
                        try { withContext(Dispatchers.IO) {
                            session.uploadCommunityAttachment("$roomPath/posts/${created.getString("id")}", file.first, file.second)
                        } }
                        catch (error: CancellationException) { throw error }
                        catch (_: Exception) { notice = "Post published. Its attachment could not be uploaded." }
                    }
                    if (postPath != null) detail = request(postPath) else feed = request("$roomPath/posts")
                } }) { Text(if (postPath == null) "Publish post" else "Comment") }
            }
            Text(if (postPath == null) "Latest posts" else "Comments", fontSize = 20.sp)
            val page = detail ?: feed
            if (communityItems(page).isEmpty()) Text(if (postPath == null) "No posts yet." else "No comments yet.")
            communityItems(page).forEach { item ->
                CommunityPostText(item)
                Moderation(item)
                if (postPath == null) Row {
                    TextButton(enabled = !busy, onClick = { run { detail = request("$roomPath/posts/${item.getString("id")}"); draft = "" } }) {
                        Text("Open discussion")
                    }
                    TextButton(onClick = {
                        val path = Uri.parse(session.boxUrl()).buildUpon().appendPath("app")
                            .appendQueryParameter("community", selected.getString("id")).appendQueryParameter("post", item.getString("id")).build()
                        clipboard?.setPrimaryClip(ClipData.newPlainText("Bleep post", path.toString()))
                        notice = "Post link copied."
                    }) { Text("Copy link") }
                }
            }
            val next = page.optInt("next", -1)
            if (next >= 0) TextButton(enabled = !busy, onClick = { run {
                val more = request("${postPath ?: "$roomPath/posts"}?offset=$next")
                val joinedPage = appendCommunityPage(page, more, next)
                if (postPath == null) feed = joinedPage else detail = joinedPage
            } }) { Text("Load more") }
        }
        if (busy) Text("Loading…")
    }
}

@Composable
private fun CommunityPostText(post: JSONObject) {
    Text(post.optString("name"), fontSize = 16.sp)
    Text(post.optString("text"))
    if (post.optBoolean("media")) Text("Media attached")
}

@Composable
private fun CommunityAttachment(session: Session, path: String) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var bytes by remember(path) { mutableStateOf<Pair<String, ByteArray>?>(null) }
    var status by remember(path) { mutableStateOf("") }
    val data = bytes
    if (data == null) {
        TextButton(enabled = status != "Loading…", onClick = {
            status = "Loading…"
            scope.launch {
                try { bytes = withContext(Dispatchers.IO) { session.communityAttachment(path) }; status = "" }
                catch (error: CancellationException) { throw error }
                catch (_: Exception) { status = "Attachment unavailable." }
            }
        }) { Text("View attachment") }
        if (status.isNotBlank()) Text(status)
    } else if (data.first == "video/mp4") {
        val file = remember(data) {
            java.io.File.createTempFile("bleep-community-", ".mp4", context.cacheDir).apply { writeBytes(data.second) }
        }
        AndroidView(
            factory = { viewContext -> VideoView(viewContext).apply {
                setMediaController(MediaController(viewContext).also { it.setAnchorView(this) })
                setVideoURI(Uri.fromFile(file))
                setOnPreparedListener { seekTo(1) }
            } },
            onRelease = { it.stopPlayback() },
            modifier = Modifier.fillMaxWidth().height(240.dp),
        )
        DisposableEffect(file) { onDispose { file.delete() } }
    } else {
        val bitmap = remember(data) {
            val content = data.second
            val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(content, 0, content.size, options)
            var sample = 1
            while (maxOf(options.outWidth, options.outHeight) / sample > 1600) sample *= 2
            BitmapFactory.decodeByteArray(content, 0, content.size,
                BitmapFactory.Options().apply { inSampleSize = sample })?.asImageBitmap()
        }
        if (bitmap != null) Image(bitmap, "Image attached to this post", Modifier.fillMaxWidth())
        else Text("This image could not be displayed.")
    }
}

private fun communityItems(page: JSONObject?): List<JSONObject> {
    val items = page?.optJSONArray("items") ?: return emptyList()
    return (0 until items.length()).map { items.getJSONObject(it) }
}

private fun appendCommunityPage(previous: JSONObject?, page: JSONObject, offset: Int): JSONObject {
    if (offset == 0) return page
    return JSONObject(page.toString()).put("items", JSONArray(communityItems(previous) + communityItems(page)))
}
