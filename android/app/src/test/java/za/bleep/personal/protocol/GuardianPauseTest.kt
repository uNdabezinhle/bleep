package za.bleep.personal.protocol

import org.json.JSONArray
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class GuardianPauseTest {
    @Test
    fun matchesTheSharedWebAndAndroidCases() {
        val fixture = generateSequence(File(".").absoluteFile) { it.parentFile }
            .map { File(it, "client/src/guardian/pause-cases.json") }
            .first { it.isFile }
        val cases = JSONArray(fixture.readText())
        for (index in 0 until cases.length()) {
            val test = cases.getJSONArray(index)
            val message = test.getString(0)
            val alert = Guardian.pause(message)
            if (test.isNull(1)) assertNull(message, alert)
            else assertTrue(message, alert?.contains(test.getString(1)) == true)
        }
    }
}
