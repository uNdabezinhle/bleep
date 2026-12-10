package za.bleep.personal.protocol

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class MeetingTest {
    private fun meeting() = JSONObject()
        .put("id", "00000000-0000-4000-8000-000000000001")
        .put("host", "a".repeat(32))
        .put("guest", "b".repeat(32))
        .put("title", "BleepMeet")
        .put("description", "Encrypted invitation")
        .put("media", "audio")
        .put("start", 1_800_000_000_000L)
        .put("end", 1_800_001_800_000L)
        .put("zone", "Africa/Johannesburg")
        .put("revision", 1L)

    @Test
    fun invitationRequiresAValidZoneAndAValidTimeRange() {
        assertTrue(validMeeting(meeting()))
        assertFalse(validMeeting(meeting().put("zone", "Nowhere/Invalid")))
        assertFalse(validMeeting(meeting().put("end", 1_800_000_000_000L)))
    }

    @Test
    fun repliesAreRevisionBoundAndMostRecentReplyWins() {
        val event = meeting()
        val accepted = JSONObject().put("choice", "accepted").put("at", 10L)
        val declined = JSONObject().put("choice", "declined").put("at", 20L)
        assertSame(event, applyMeetingResponse(event, 0L, accepted))
        val replied = applyMeetingResponse(event, 1L, accepted)
        assertEquals("accepted", replied.getJSONObject("response").getString("choice"))
        val updated = applyMeetingResponse(replied, 1L, declined)
        assertEquals("declined", updated.getJSONObject("response").getString("choice"))
        assertSame(updated, applyMeetingResponse(updated, 1L, accepted))
        val cancelled = meeting().put("cancelled", true)
        assertSame(cancelled, applyMeetingResponse(cancelled, 1L, declined))
    }
}
