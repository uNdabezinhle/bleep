package za.bleep.personal.ui

import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue

private val emojis = listOf("😀", "😂", "❤️", "👍", "👏", "🔥", "🎉", "🙌", "😍", "😮", "😢", "🙏", "💜", "👋", "✨", "💯")

@Composable
fun EmojiPicker(label: String = "Insert emoji", onPick: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Column {
        TextButton(onClick = { open = true }, modifier = Modifier.semantics { contentDescription = label }) { Text("😊") }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            for (line in emojis.chunked(4)) Row {
                for (emoji in line) TextButton(onClick = { open = false; onPick(emoji) }) { Text(emoji) }
            }
        }
    }
}

@Composable
fun EmojiField(label: String, value: String, limit: Int = Int.MAX_VALUE, modifier: Modifier = Modifier, onChange: (String) -> Unit) {
    var selection by remember { mutableStateOf(TextRange(value.length)) }
    val range = TextRange(selection.start.coerceIn(0, value.length), selection.end.coerceIn(0, value.length))
    Row(modifier) {
        OutlinedTextField(value = TextFieldValue(value, range), onValueChange = { edit ->
            if (edit.text.length <= limit) { selection = edit.selection; onChange(edit.text) }
        }, modifier = Modifier.weight(1f), label = { Text(label) }, colors = fieldColors())
        EmojiPicker { emoji ->
            val next = value.replaceRange(range.min, range.max, emoji)
            if (next.length <= limit) {
                selection = TextRange(range.min + emoji.length)
                onChange(next)
            }
        }
    }
}
