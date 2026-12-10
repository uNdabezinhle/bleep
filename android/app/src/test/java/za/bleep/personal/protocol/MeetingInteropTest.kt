package za.bleep.personal.protocol

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import za.bleep.personal.net.Relay

class MeetingInteropTest {
    private fun await(message: String, condition: () -> Boolean) {
        val expires = System.nanoTime() + 35_000_000_000L
        while (System.nanoTime() < expires) {
            if (condition()) return
            Thread.sleep(350)
        }
        error(message)
    }

    @Test
    fun exchangesLiveInvitationsAndStatusWithWeb() {
        val url = System.getenv("BLEEP_ANDROID_INTEROP_RELAY").orEmpty()
        assumeTrue(url.isNotBlank())
        require(Regex("http://127\\.0\\.0\\.1:[0-9]+").matches(url))
        val session = Session(Relay(url))
        session.signUp("interop-android@example.test", "LocalInteropOnly-234", "Interop Android", ByteArray(16) { 43 })
        assertTrue(session.ready)
        val web = Crypto.identityFromSeed("Interop Web", ByteArray(16) { 31 })
        session.peers[web.mailboxId] = Peer(web.mailboxId, web.edPk, web.xPk, web.displayName, accepted = true,
            mlkemPk = Crypto.pqPublic(web.pqSeed))
        await("Web invitation did not arrive") {
            session.poll()
            session.meetings.isNotEmpty()
        }
        val invitation = session.meetings.values.single()
        val meetingId = invitation.getString("id")
        assertEquals("Interop meeting", invitation.getString("title"))
        session.respondToMeeting(meetingId, "tentative")
        session.publishStatus("Android initial")
        val status = session.statuses.single().id
        await("Web reschedule did not arrive") {
            session.poll()
            session.meetings[meetingId]?.optLong("revision") == 1L
        }
        assertEquals("Interop rescheduled", session.meetings[meetingId]?.getString("title"))
        assertEquals(null, session.meetings[meetingId]?.optJSONObject("response"))
        session.publishStatus("Android edited", editId = status)
        await("Web cancellation did not arrive") {
            session.poll()
            session.meetings[meetingId]?.optBoolean("cancelled") == true
        }
        session.deleteStatus(status)
        assertTrue(session.statuses.first { it.id == status }.deleted)

        val start = System.currentTimeMillis() + 30 * 60_000
        val draft = JSONObject().put("guest", web.mailboxId).put("title", "Android plan")
            .put("description", "").put("start", start).put("end", start + 30 * 60_000)
            .put("zone", "Africa/Johannesburg").put("media", "audio")
        session.scheduleMeeting(draft, sourceMessageId = "android-source-id")
        val ownId = session.meetings.values.single { it.optString("host") == session.id.mailboxId }.getString("id")
        assertEquals("android-source-id", session.snapshot().getJSONObject("planSources").getString(ownId))
        await("Web tentative response did not arrive") {
            session.poll()
            session.meetings[ownId]?.optJSONObject("response")?.optString("choice") == "tentative"
        }
        session.scheduleMeeting(draft.put("title", "Android rescheduled"), ownId)
        await("Web acceptance did not arrive") {
            session.poll()
            session.meetings[ownId]?.optJSONObject("response")?.optString("choice") == "accepted"
        }
        session.scheduleMeeting(draft, ownId, cancel = true)

        await("Web check-in did not arrive") {
            session.poll()
            session.meetings.values.any { it.optBoolean("checkIn") }
        }
        val checkIn = session.meetings.values.single { it.optBoolean("checkIn") }
        val checkInId = checkIn.getString("id")
        assertEquals(null, session.nextMeetingReminder(checkIn.getLong("start") - 1))
        val missed = session.nextMeetingReminder(checkIn.getLong("start"))
        assertEquals(checkInId, missed?.getString("id"))
        val olderId = java.util.UUID.randomUUID().toString()
        val older = JSONObject(checkIn.toString()).put("id", olderId)
            .put("start", checkIn.getLong("start") - 1).put("end", checkIn.getLong("start"))
        session.meetings[olderId] = older
        assertEquals(checkInId, session.nextMeetingReminder(checkIn.getLong("start"), active = missed)?.getString("id"))
        session.acknowledgeMeetingReminder(checkInId, checkIn.getLong("revision"))
        assertEquals(olderId, session.nextMeetingReminder(checkIn.getLong("start"))?.getString("id"))
        session.acknowledgeMeetingReminder(olderId, older.getLong("revision"))
        assertEquals(null, session.nextMeetingReminder(checkIn.getLong("start")))
        session.meetings.remove(olderId)
        session.respondToMeeting(checkInId, "accepted")
        await("Web arrival did not arrive") {
            session.poll()
            session.meetings[checkInId]?.has("arrivedAt") == true
        }
        session.respondToMeeting(checkInId, "accepted")
        await("Second check-in did not arrive") {
            session.poll()
            session.meetings.values.any { it.optString("title") == "Interop decline" }
        }
        val decline = session.meetings.values.single { it.optString("title") == "Interop decline" }
        session.respondToMeeting(decline.getString("id"), "declined")
        assertEquals(null, session.nextMeetingReminder(decline.getLong("start")))
    }
}
