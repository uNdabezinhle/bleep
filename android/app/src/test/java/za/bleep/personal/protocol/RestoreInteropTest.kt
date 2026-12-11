package za.bleep.personal.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import za.bleep.personal.net.Relay
import java.io.File

class RestoreInteropTest {
    @Test
    fun pairingAndRecoveryWorkInBothDirections() {
        val url = System.getenv("BLEEP_RESTORE_TEST_RELAY").orEmpty()
        val directory = System.getenv("BLEEP_RESTORE_TEST_DIR").orEmpty()
        assumeTrue(url.isNotBlank() && directory.isNotBlank())
        require(Regex("http://127\\.0\\.0\\.1:[0-9]+").matches(url))
        val exchange = File(directory)
        val password = "LocalRestoreOnly-721"
        val recoveryKey = Bytes.b64e(ByteArray(32) { 29 })
        fun await(name: String): String {
            val start = System.nanoTime()
            val file = File(exchange, name)
            while (System.nanoTime() - start < 35_000_000_000L) {
                if (file.isFile) file.readText().trim().takeIf { it.isNotBlank() }?.let { return it }
                Thread.sleep(100)
            }
            error("Timed out waiting for $name")
        }
        fun verify(session: Session, email: String): Session.PendingLink {
            val verification = runCatching { session.signIn(email, password) }.exceptionOrNull()
            check(verification is Session.RestoreVerification) { "Restore should require verification." }
            session.sendRestoreCode(verification)
            return session.verifyRestoreCode(verification, "012345")
        }

        val android = Session(Relay(url))
        android.signIn("android-pair@example.test", password)
        assertTrue(android.ready)
        File(exchange, "android-pair-ready").writeText(android.id.mailboxId)
        android.approveLink(await("web-pair-code"))
        val androidBackup = Session(Relay(url))
        androidBackup.signIn("android-key@example.test", password)
        androidBackup.saveRecoveryBackup(recoveryKey, null)
        androidBackup.pushHistory(force = true, rethrowConflict = true)
        File(exchange, "android-key-ready").writeText(androidBackup.id.mailboxId)

        val webMailbox = await("web-pair-ready")
        val androidPair = Session(Relay(url))
        val link = verify(androidPair, "web-pair@example.test")
        File(exchange, "android-pair-code").writeText(link.code.toString())
        await("web-pair-approved")
        androidPair.finishLink(link, checkNotNull(androidPair.readLink(link)))
        assertEquals(webMailbox, androidPair.id.mailboxId)
        assertEquals("Web Device", androidPair.id.displayName)
        assertNotEquals(await("web-pair-device"), androidPair.deviceId)

        val webBackupMailbox = await("web-key-ready")
        val androidRecovery = Session(Relay(url))
        val recovery = verify(androidRecovery, "web-key@example.test")
        assertTrue(androidRecovery.hasRecoveryKeyBackup(recovery))
        assertTrue(runCatching { androidRecovery.finishLinkFromRecoveryKey(recovery, Bytes.b64e(ByteArray(32))) }.isFailure)
        androidRecovery.finishLinkFromRecoveryKey(recovery, recoveryKey)
        assertEquals(webBackupMailbox, androidRecovery.id.mailboxId)
        assertEquals(1, androidRecovery.historyGeneration)
        assertNotEquals(await("web-key-device"), androidRecovery.deviceId)
        File(exchange, "android-done").writeText(androidRecovery.id.mailboxId)
    }
}
