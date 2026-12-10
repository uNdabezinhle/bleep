package za.bleep.personal.ui

import android.app.DatePickerDialog
import android.app.TimePickerDialog
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import za.bleep.personal.protocol.ChatMsg
import za.bleep.personal.protocol.Peer
import za.bleep.personal.protocol.Session

data class PlanSource(val guest: String, val messageId: String)

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun BleepCalendarPane(
    session: Session,
    bump: () -> Unit,
    onCall: (Peer, String) -> Unit,
    source: PlanSource?,
    onSourceUsed: () -> Unit,
    checkInGuest: String?,
    onCheckInOpened: () -> Unit,
    targetId: String?,
    onTargetOpened: () -> Unit,
    onOpenSource: (Peer, ChatMsg) -> Unit,
) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val zone = ZoneId.systemDefault()
    val clock = remember { DateTimeFormatter.ofPattern("HH:mm") }
    var focusId by remember { mutableStateOf<String?>(null) }
    var date by remember { mutableStateOf(LocalDate.now()) }
    var checkIn by remember { mutableStateOf(false) }
    var compose by remember { mutableStateOf(false) }
    var edit by remember { mutableStateOf<String?>(null) }
    var title by remember { mutableStateOf("") }
    var description by remember { mutableStateOf("") }
    var plan by remember { mutableStateOf<PlanSource?>(null) }
    var guest by remember { mutableStateOf("") }
    var start by remember { mutableStateOf(System.currentTimeMillis()) }
    var end by remember { mutableStateOf(System.currentTimeMillis()) }
    var media by remember { mutableStateOf("audio") }
    var menu by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("") }
    var cancel by remember { mutableStateOf<JSONObject?>(null) }
    val contacts = session.peers.values.filter { it.accepted && !session.isBlocked(it) }

    fun at(value: Long) = Instant.ofEpochMilli(value).atZone(zone)
    LaunchedEffect(targetId) {
        val target = targetId?.let { session.meetings[it] } ?: return@LaunchedEffect
        onTargetOpened()
        if (!target.optBoolean("cancelled")) {
            date = at(target.getLong("start")).toLocalDate()
            focusId = targetId
        }
    }
    fun openEditor(owned: JSONObject? = null) {
        checkIn = false
        plan = null
        edit = owned?.getString("id")
        title = owned?.optString("title").orEmpty()
        description = owned?.optString("description").orEmpty()
        guest = owned?.optString("guest").orEmpty()
        start = owned?.optLong("start") ?: System.currentTimeMillis() + 30 * 60_000
        end = owned?.optLong("end") ?: start + 30 * 60_000
        media = owned?.optString("media") ?: "audio"
        compose = true
    }
    fun openCheckIn(contact: String, label: String = "Check-in", deadline: Long = System.currentTimeMillis() + 60 * 60_000) {
        openEditor()
        guest = contact
        title = label
        start = deadline
        checkIn = true
    }
    LaunchedEffect(checkInGuest) {
        if (checkInGuest != null) {
            openCheckIn(checkInGuest)
            onCheckInOpened()
        }
    }
    LaunchedEffect(source) {
        if (source != null) {
            onSourceUsed()
            val contact = contacts.find { it.mailboxId == source.guest } ?: return@LaunchedEffect
            openEditor()
            plan = source
            guest = contact.mailboxId
            title = "Plan with " + contact.displayName.take(90)
        }
    }
    fun pick(value: Long, onValue: (Long) -> Unit) {
        val current = at(value)
        DatePickerDialog(context, { _, year, month, day ->
            val selected = LocalDate.of(year, month + 1, day)
            TimePickerDialog(context, { _, hour, minute ->
                val local = selected.atTime(hour, minute)
                val offsets = zone.rules.getValidOffsets(local)
                if (offsets.size != 1) message = "Choose a time outside the clock change."
                else onValue(local.toInstant(offsets.single()).toEpochMilli())
            }, current.hour, current.minute, true).show()
        }, current.year, current.monthValue - 1, current.dayOfMonth).show()
    }
    fun send(draft: JSONObject, meetingId: String? = null, cancelled: Boolean = false, sourceMessageId: String? = null) {
        if (busy) return
        busy = true
        message = ""
        scope.launch {
            try {
                withContext(Dispatchers.IO) { session.scheduleMeeting(draft, meetingId, cancelled, sourceMessageId) }
                if (!cancelled) date = at(draft.getLong("start")).toLocalDate()
                plan = null
                compose = false
                message = when {
                    cancelled -> "Cancelled."
                    draft.optBoolean("checkIn") -> "Check-in sent to Bleep. Waiting for your contact to confirm."
                    else -> "Meeting invitation sent."
                }
                bump()
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                message = error.message ?: "Could not send the invitation."
            } finally { busy = false }
        }
    }
    fun checkInAction(meetingId: String, response: String? = null) {
        if (busy) return
        busy = true
        message = ""
        scope.launch {
            try {
                withContext(Dispatchers.IO) {
                    if (response == null) session.confirmCheckIn(meetingId)
                    else session.respondToMeeting(meetingId, response)
                }
                bump()
            } catch (error: CancellationException) { throw error }
            catch (error: Exception) { message = error.message ?: "Could not send. Try again when connected." }
            finally { busy = false }
        }
    }
    cancel?.let { event ->
        androidx.compose.material3.AlertDialog(
            onDismissRequest = { cancel = null },
            title = { Text("Cancel this meeting?") },
            confirmButton = { TextButton(onClick = { cancel = null; send(event, event.getString("id"), true) }) { Text("Cancel meeting") } },
            dismissButton = { TextButton(onClick = { cancel = null }) { Text("Keep meeting") } },
        )
    }
    Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row {
            TextButton(onClick = { date = date.minusDays(1) }) { Text("Previous") }
            TextButton(onClick = { date = LocalDate.now() }) { Text("Today") }
            TextButton(onClick = { date = date.plusDays(1) }) { Text("Next") }
        }
        Text(date.format(DateTimeFormatter.ofPattern("EEE, d MMM yyyy")), fontSize = 20.sp)
        TextButton(enabled = !busy, onClick = { openEditor() }) { Text("+ Schedule meeting") }
        if (message.isNotBlank()) Text(message)
        if (compose) {
            Field("Title", title) { title = it.take(100) }
            val excerpt = plan?.let { source -> session.threads[source.guest]?.find { it.id == source.messageId && !it.deleted }?.text }
            if (!excerpt.isNullOrBlank()) TextButton(onClick = { description = excerpt.take(1000) }) { Text("Use message in description") }
            Field("Description", description) { description = it.take(1000) }
            Column {
                TextButton(enabled = edit == null && plan == null, onClick = { menu = true }) { Text(contacts.find { it.mailboxId == guest }?.displayName ?: "Choose a Bleep contact") }
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                    contacts.forEach { peer -> DropdownMenuItem(text = { Text(peer.displayName) }, onClick = { guest = peer.mailboxId; menu = false }) }
                }
            }
            if (checkIn) Text("Check-in deadline")
            TextButton(onClick = { pick(start) { start = it } }) { Text("Starts · ${at(start).toLocalDate()} ${at(start).format(clock)}") }
            if (!checkIn) {
            TextButton(onClick = { pick(end) { end = it } }) { Text("Ends · ${at(end).toLocalDate()} ${at(end).format(clock)}") }
            TextButton(onClick = { media = if (media == "audio") "video" else "audio" }) { Text(if (media == "audio") "Call type: Voice" else "Call type: Video") }
            } else Text("Missed check-ins appear when your contact opens Bleep. Send your arrival while connected.")
            Text("Times shown in ${zone.id}.")
            TextButton(enabled = !busy && title.isNotBlank() && guest.isNotBlank(), onClick = {
                val draft = JSONObject().put("title", title.trim()).put("description", description.trim()).put("guest", guest)
                    .put("start", start).put("end", end).put("zone", zone.id).put("media", media)
                if (checkIn) draft.put("checkIn", true).put("end", start + 1)
                send(draft, edit, sourceMessageId = plan?.messageId)
            }) { Text(if (checkIn) "Send check-in" else "Send invitation") }
            TextButton(enabled = !busy, onClick = { plan = null; compose = false }) { Text("Close") }
        }
        val visible = session.meetings.values.filter { !it.optBoolean("cancelled") && at(it.optLong("start")).toLocalDate() == date }
            .sortedBy { it.optLong("start") }
        if (visible.isEmpty()) Text("No meetings on this date.")
        visible.forEach { meeting ->
            val owned = meeting.optString("host") == session.id.mailboxId
            val peer = contacts.find { it.mailboxId == meeting.optString(if (owned) "guest" else "host") }
            val meetingId = meeting.getString("id")
            val target = remember(meetingId) { BringIntoViewRequester() }
            LaunchedEffect(focusId, meetingId) {
                if (focusId == meetingId) {
                    withFrameNanos { }
                    target.bringIntoView()
                    focusId = null
                }
            }
            Text(meeting.optString("title"), modifier = Modifier.bringIntoViewRequester(target), fontSize = 18.sp)
            val arrivalCheck = meeting.optBoolean("checkIn")
            if (arrivalCheck) Text("Check in by ${at(meeting.getLong("start")).format(clock)}")
            else Text("${at(meeting.getLong("start")).format(clock)}–${at(meeting.getLong("end")).format(clock)}")
            if (meeting.optString("description").isNotBlank()) Text(meeting.optString("description"))
            if (owned && peer != null) {
                val sourceId = session.planSources[meeting.optString("id")]
                val original = session.threads[peer.mailboxId]?.find { it.id == sourceId && !it.deleted }
                if (original != null) TextButton(onClick = { onOpenSource(peer, original) }) { Text("Open original message") }
            }
            val response = meeting.optJSONObject("response")?.optString("choice")
            if (arrivalCheck) {
                val arrived = meeting.has("arrivedAt")
                Text(when {
                    arrived && response == "accepted" -> "Arrival acknowledged"
                    arrived && owned -> "Arrival sent to Bleep"
                    arrived -> "Arrival received"
                    response == "declined" -> if (owned) "Contact declined" else "You declined this check-in"
                    meeting.optLong("start") <= System.currentTimeMillis() -> "Deadline passed"
                    response == "accepted" -> "Contact confirmed"
                    owned -> "Waiting for contact to confirm"
                    else -> "Waiting for arrival"
                })
                if (owned && !arrived && response != "declined") {
                    TextButton(enabled = !busy, onClick = { checkInAction(meetingId) }) { Text("I'm here") }
                }
                if (!owned && peer != null && response == null) {
                    TextButton(enabled = !busy, onClick = { checkInAction(meetingId, "accepted") }) {
                        Text(if (arrived) "Acknowledge arrival" else "Confirm check-in")
                    }
                }
                if (!owned && peer != null && !arrived && response != "declined") {
                    TextButton(enabled = !busy, onClick = { checkInAction(meetingId, "declined") }) {
                        Text(if (response == "accepted") "Stop monitoring" else "Decline")
                    }
                }
                if (owned && !arrived) TextButton(enabled = !busy, onClick = { cancel = meeting }) { Text("Cancel check-in") }
                return@forEach
            }
            Text(when (response) { "accepted" -> "Accepted"; "tentative" -> "Tentative"; "declined" -> "Declined"; else -> "Awaiting response" })
            if (!owned && peer != null && meeting.optLong("end") > System.currentTimeMillis()) Row {
                listOf("accepted" to "Accept", "tentative" to "Tentative", "declined" to "Decline").forEach { (choice, label) ->
                    TextButton(enabled = !busy && response != choice, onClick = {
                        busy = true; message = ""
                        scope.launch {
                            try {
                                withContext(Dispatchers.IO) { session.respondToMeeting(meeting.getString("id"), choice) }
                                message = "Response sent."
                                bump()
                            } catch (error: CancellationException) { throw error }
                            catch (error: Exception) { message = error.message ?: "Could not send the response." }
                            finally { busy = false }
                        }
                    }) { Text(label) }
                }
            }
            Row {
                if (peer != null && response != "declined") TextButton(onClick = {
                    if (System.currentTimeMillis() in meeting.getLong("start") until meeting.getLong("end")) onCall(peer, meeting.optString("media"))
                    else message = "Join during the scheduled time."
                }) { Text("Join call") }
                if (owned) {
                    if (peer != null) TextButton(onClick = {
                        openCheckIn(peer.mailboxId, ("Check-in for " + meeting.optString("title")).take(100),
                            maxOf(meeting.optLong("start"), System.currentTimeMillis() + 60 * 60_000))
                    }) { Text("Add check-in") }
                    TextButton(enabled = !busy, onClick = { openEditor(meeting) }) { Text("Edit") }
                    TextButton(enabled = !busy, onClick = { cancel = meeting }) { Text("Cancel meeting") }
                }
            }
        }
    }
}
