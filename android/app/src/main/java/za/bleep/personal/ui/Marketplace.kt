package za.bleep.personal.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.net.Uri
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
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
import java.text.NumberFormat
import java.util.Currency
import java.util.Locale
import za.bleep.personal.protocol.Crypto
import za.bleep.personal.protocol.Session

@Composable
fun MarketplacePane(session: Session) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val categories = listOf("electronics", "home", "clothing", "books", "sports", "other")
    val format = remember { NumberFormat.getCurrencyInstance(Locale.forLanguageTag("en-ZA")).apply { currency = Currency.getInstance("ZAR") } }
    var results by remember { mutableStateOf(listOf<JSONObject>()) }
    var available by remember { mutableStateOf(false) }
    var next by remember { mutableStateOf(-1) }
    var query by remember { mutableStateOf("") }
    var category by remember { mutableStateOf("") }
    var title by remember { mutableStateOf("") }
    var description by remember { mutableStateOf("") }
    var price by remember { mutableStateOf("") }
    var listingCategory by remember { mutableStateOf("other") }
    var create by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("") }
    var closing by remember { mutableStateOf<JSONObject?>(null) }

    suspend fun browse(offset: Int = 0) {
        val path = "?q=${Uri.encode(query)}&offset=$offset" + if (category.isBlank()) "" else "&category=$category"
        val response = withContext(Dispatchers.IO) { session.marketplace(path) }
        val items = response.getJSONArray("items")
        val found = (0 until items.length()).map { items.getJSONObject(it) }
        results = if (offset == 0) found else results + found
        next = response.optInt("next", -1)
        available = true
    }
    fun act(work: suspend () -> Unit) {
        if (busy) return
        message = ""; busy = true
        scope.launch {
            try { work() }
            catch (error: CancellationException) { throw error }
            catch (error: Exception) {
                message = if (error.message?.startsWith("404") == true) "Marketplace pilot is unavailable."
                    else error.message?.takeIf { !it.startsWith("4") && !it.startsWith("5") } ?: "Could not complete the Marketplace request."
            } finally { busy = false }
        }
    }
    LaunchedEffect(session.token) { act { browse() } }
    closing?.let { listing ->
        AlertDialog(onDismissRequest = { closing = null }, title = { Text("Close listing?") },
            confirmButton = { TextButton(onClick = { closing = null; act {
                withContext(Dispatchers.IO) { session.marketplace("/${listing.getString("id")}", "DELETE") }
                browse()
            } }) { Text("Close listing") } },
            dismissButton = { TextButton(onClick = { closing = null }) { Text("Keep listing") } })
    }
    Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Browse physical goods and contact sellers in Bleep. Checkout is unavailable in this pilot.")
        if (message.isNotBlank()) Text(message)
        Field("Search listings", query) { query = it.take(90) }
        ListingCategory(category.ifBlank { "All categories" }, listOf("") + categories) { category = it }
        TextButton(enabled = !busy, onClick = { act { browse() } }) { Text("Search") }
        if (available) TextButton(enabled = !busy, onClick = { create = !create }) { Text(if (create) "Close form" else "+ Create a listing") }
        if (create) {
            Field("Title", title) { title = it.take(90) }
            Field("Description", description) { description = it.take(1200) }
            Field("Price (ZAR)", price) { price = it.take(9) }
            ListingCategory(listingCategory, categories) { listingCategory = it }
            TextButton(enabled = !busy && title.trim().length >= 3 && description.isNotBlank(), onClick = { act {
                require(Regex("[0-9]{1,6}(\\.[0-9]{1,2})?").matches(price)) { "Enter a valid price in rand." }
                val cents = price.toBigDecimal().movePointRight(2).intValueExact()
                val body = JSONObject().put("title", title.trim()).put("description", description.trim())
                    .put("category", listingCategory).put("price_cents", cents)
                withContext(Dispatchers.IO) { session.marketplace(method = "POST", body = body) }
                title = ""; description = ""; price = ""; create = false; browse(); message = "Listing published."
            } }) { Text("Publish listing") }
        }
        if (available && results.isEmpty()) Text("No listings found.")
        results.forEach { listing ->
            Text(listing.optString("title"), fontSize = 18.sp)
            Text(format.format(listing.optInt("price_cents") / 100.0))
            Text(listing.optString("description"))
            Row {
                if (listing.optBoolean("mine")) TextButton(enabled = !busy, onClick = { closing = listing }) { Text("Close listing") }
                else {
                    val handle = listing.optString("seller_handle").takeUnless { it.isBlank() || it == "null" }
                    val short = listing.optString("seller_short_id").takeIf { it.length == 8 }
                    val contact = handle?.let { "@$it" } ?: short?.let(Crypto::formatShortId)
                    if (contact != null) TextButton(onClick = {
                        context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText("Seller contact", contact))
                        message = "Seller contact copied. Add it from Chats."
                    }) { Text("Copy seller contact") }
                }
            }
        }
        if (next >= 0) TextButton(enabled = !busy, onClick = { act { browse(next) } }) { Text("More listings") }
    }
}

@Composable
private fun ListingCategory(label: String, options: List<String>, select: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Column {
        TextButton(onClick = { open = true }) { Text("Category: $label") }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            options.forEach { item -> DropdownMenuItem(text = { Text(item.ifBlank { "All categories" }) },
                onClick = { select(item); open = false }) }
        }
    }
}
