package za.bleep.personal.protocol

import org.json.JSONObject
import java.time.ZoneId

internal fun validMeeting(meeting: JSONObject): Boolean {
    val id = meeting.optString("id")
    val host = meeting.optString("host")
    val guest = meeting.optString("guest")
    val title = meeting.optString("title")
    val start = meeting.optLong("start", -1)
    val end = meeting.optLong("end", -1)
    return Regex("[a-f0-9-]{36}").matches(id) && Regex("[a-f0-9]{32}").matches(host) &&
        Regex("[a-f0-9]{32}").matches(guest) && host != guest &&
        title.isNotBlank() && title.length <= 100 && meeting.optString("description").length <= 1000 &&
        start > 0 && end > start && end - start <= 86_400_000 &&
        meeting.optLong("revision", -1) in 0..9_007_199_254_740_991L &&
        (!meeting.has("checkIn") || meeting.opt("checkIn") == true) &&
        (!meeting.has("arrivedAt") || (meeting.optBoolean("checkIn") && meeting.optLong("arrivedAt") in 1..9_007_199_254_740_991L)) &&
        meeting.optString("media") in setOf("audio", "video") &&
        meeting.optString("zone").length <= 80 && runCatching { ZoneId.of(meeting.optString("zone")) }.isSuccess
}

internal fun applyMeetingResponse(meeting: JSONObject, revision: Long, response: JSONObject): JSONObject {
    val choice = response.optString("choice")
    val at = response.optLong("at", -1)
    if (choice !in setOf("accepted", "tentative", "declined") || at <= 0 ||
        meeting.optBoolean("cancelled") || meeting.optLong("revision") != revision) return meeting
    val previous = meeting.optJSONObject("response")
    if (meeting.optBoolean("checkIn") && (choice == "tentative" || (meeting.has("arrivedAt") && choice == "declined") ||
            previous?.optString("choice") == "declined")) return meeting
    if (previous != null) {
        val priorTime = previous.optLong("at")
        val priorChoice = previous.optString("choice")
        val priority = listOf("tentative", "accepted", "declined")
        if (priorTime > at || (priorTime == at && priority.indexOf(priorChoice) >= priority.indexOf(choice))) return meeting
    }
    return JSONObject(meeting.toString()).put("response", JSONObject().put("choice", choice).put("at", at))
}
