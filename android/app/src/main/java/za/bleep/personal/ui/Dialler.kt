package za.bleep.personal.ui

import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import za.bleep.personal.protocol.Peer
import za.bleep.personal.protocol.Session

@Composable
fun DiallerPane(session: Session, onCall: (Peer, String) -> Unit) {
    var digits by remember { mutableStateOf("") }
    var match by remember { mutableStateOf<Peer?>(null) }
    var own by remember { mutableStateOf<JSONObject?>(null) }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val clipboard = context.getSystemService(ClipboardManager::class.java)
    fun edit(value: String) {
        val compact = value.replace(" ", "").replace("-", "")
        if (!Regex("[0-9]{0,12}").matches(compact)) return
        digits = compact
        match = null
        message = ""
    }
    fun runAction(action: suspend () -> Unit) {
        busy = true
        message = ""
        scope.launch {
            try {
                action()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                message = if (e.message?.contains("404") == true) "Bleep number unavailable."
                else e.message ?: "Could not complete the request."
            } finally {
                busy = false
            }
        }
    }
    LaunchedEffect(session.token) {
        try {
            own = withContext(Dispatchers.IO) { session.bleepNumber() }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            message = "Could not load number sharing."
        }
    }
    Column(Modifier.verticalScroll(rememberScrollState()).padding(20.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text("Dialler", fontSize = 24.sp)
        Text("Enter a Bleep number to call another Bleep user.")
        OutlinedTextField(
            value = digits, onValueChange = ::edit, label = { Text("Bleep number") },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
            modifier = Modifier.fillMaxWidth(), singleLine = true, enabled = !busy,
        )
        listOf(listOf("1", "2", "3"), listOf("4", "5", "6"), listOf("7", "8", "9"), listOf("Paste", "0", "Backspace")).forEach { row ->
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
                row.forEach { key ->
                    TextButton(enabled = !busy, onClick = {
                        when (key) {
                            "Paste" -> edit(clipboard?.primaryClip?.let { if (it.itemCount > 0) it.getItemAt(0).coerceToText(context).toString() else "" }.orEmpty().trim())
                            "Backspace" -> edit(digits.dropLast(1))
                            else -> edit(digits + key)
                        }
                    }) { Text(key) }
                }
            }
        }
        match?.let { Text("Call ${it.displayName}?") }
        TextButton(enabled = !busy && digits.length == 12, onClick = {
            runAction {
                val resolved = withContext(Dispatchers.IO) { session.resolveBleepNumber(digits) }
                val confirmed = match
                if (confirmed == null) match = resolved
                else {
                    if (confirmed.mailboxId != resolved.mailboxId) error("Bleep number unavailable.")
                    match = null
                    onCall(resolved, "audio")
                }
            }
        }) { Text(if (match == null) "Find Bleep user" else "Start voice call") }
        Text("Your Bleep number", fontSize = 20.sp)
        Text("Enable sharing to let signed-in Bleep users who have your number find and call you.")
        val enabled = own?.optBoolean("enabled") == true
        val number = own?.optString("number").orEmpty().takeIf { it.length == 12 }?.chunked(4)?.joinToString(" ")
        if (number != null) {
            Text(number)
            if (enabled) TextButton(onClick = {
                clipboard?.setPrimaryClip(ClipData.newPlainText("Bleep number", number))
            }) { Text("Copy Bleep number") }
        }
        TextButton(enabled = own != null && !busy, onClick = {
            runAction { own = withContext(Dispatchers.IO) { session.setBleepNumber(!enabled) } }
        }) { Text(if (enabled) "Turn off number sharing" else "Enable number sharing") }
        if (message.isNotBlank()) Text(message)
    }
}
