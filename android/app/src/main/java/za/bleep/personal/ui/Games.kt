package za.bleep.personal.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay

private fun gridWinner(board: List<Int>): Int {
    val directions = listOf(0 to 1, 1 to 0, 1 to 1, 1 to -1)
    for (row in 0..3) for (column in 0..3) {
        val player = board[row * 4 + column]
        if (player == 0) continue
        for ((dy, dx) in directions) {
            val y = row + dy * 2
            val x = column + dx * 2
            if (y in 0..3 && x in 0..3 && board[(row + dy) * 4 + column + dx] == player &&
                board[y * 4 + x] == player) return player
        }
    }
    return 0
}

private fun newDeck() = ((1..6).toList() + (1..6).toList()).shuffled()

@Composable
fun BleepGamesPane() {
    var mode by remember { mutableStateOf("grid") }
    var board by remember { mutableStateOf(List(16) { 0 }) }
    var deck by remember { mutableStateOf(newDeck()) }
    var shown by remember { mutableStateOf(listOf<Int>()) }
    var matched by remember { mutableStateOf(setOf<Int>()) }
    var tries by remember { mutableStateOf(0) }
    LaunchedEffect(shown, deck) {
        if (shown.size == 2) {
            delay(650)
            if (deck[shown[0]] == deck[shown[1]]) matched = matched + shown
            shown = emptyList()
        }
    }
    Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Play on this device. No money or prizes are involved.")
        Row {
            TextButton(onClick = { mode = "grid" }) { Text("Bleep Grid") }
            TextButton(onClick = { mode = "match" }) { Text("Bleep Match") }
        }
        if (mode == "grid") {
            val winner = gridWinner(board)
            val turn = board.count { it != 0 } % 2 + 1
            val draw = board.none { it == 0 } && winner == 0
            Text("Bleep Grid", fontSize = 20.sp)
            Text("Take turns placing marks. Three in a row wins.")
            Text(if (winner != 0) "Player $winner wins." else if (draw) "Draw." else "Player $turn’s turn.")
            for (row in 0..3) Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                for (col in 0..3) {
                    val index = row * 4 + col
                    val owner = board[index]
                    val cellLabel = if (owner == 0) "empty" else "player $owner"
                    OutlinedButton(modifier = Modifier.weight(1f).heightIn(min = 48.dp).semantics {
                        contentDescription = "Row ${row + 1}, column ${col + 1}, $cellLabel"
                    }, enabled = owner == 0 && winner == 0 && !draw,
                        onClick = { board = board.mapIndexed { i, mark -> if (index == i) turn else mark } }) {
                        Text(when (owner) { 1 -> "×"; 2 -> "○"; else -> "·" })
                    }
                }
            }
            TextButton(onClick = { board = List(16) { 0 } }) { Text("New round") }
        } else {
            Text("Bleep Match", fontSize = 20.sp)
            Text("Flip two cards at a time and find all six pairs.")
            Text(if (matched.size == deck.size) "All pairs found in $tries tries." else "${matched.size / 2} of 6 pairs · $tries tries")
            for (row in 0..2) Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                for (col in 0..3) {
                    val index = row * 4 + col
                    val visible = index in matched || index in shown
                    val cardLabel = if (visible) deck[index].toString() else "face down"
                    OutlinedButton(modifier = Modifier.weight(1f).heightIn(min = 48.dp).semantics {
                        contentDescription = "Card ${index + 1}, $cardLabel"
                    }, enabled = !visible && shown.size < 2, onClick = {
                        if (shown.size == 1) tries++
                        shown = shown + index
                    }) { Text(if (visible) deck[index].toString() else "?") }
                }
            }
            TextButton(onClick = { deck = newDeck(); shown = emptyList(); matched = emptySet(); tries = 0 }) { Text("Shuffle") }
        }
    }
}
