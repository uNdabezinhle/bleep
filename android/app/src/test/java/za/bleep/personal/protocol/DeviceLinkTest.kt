package za.bleep.personal.protocol

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class DeviceLinkTest {
    @Test
    fun opensWebProtocolVector() {
        val link = DeviceLinkCode.parse("BLEEP-LINK1:abababababababababababababababab:b5835af53b0381179c096d2d3388cc9f:MdSras7slhE3kXA3k25gcW-sVzr-lNnahKgCBEjfwRI")
        val transfer = "V9tLNZ8jrl4Ubk4lEgVnBHIlBjSMFQwUdT0Mkz0E1CE.CgoKCgoKCgoKCgoK.ffmWDOolp0OKVo9yIuN-0sCt8aLfD6knZoaIrgAO1LSeUJO92mOHcjVg9sLFTup0qMSQqF5B_MVw4H7NB6y7MA.q9N7X7hcE7cNBqoBGPaw-wxPW5dTjC8W3wnPdVe80e6AWaInXsXmmEMMTp_YLvPSVqzqbc0F4I_ri-4sCS4vDA"
        val opened = DeviceLinkCrypto.open(link, ByteArray(32) { 8 }, "FEiwJjZV2vLyykYX-z2clgqcZAorSoz5FYAMc3Wu45o", transfer)
        assertArrayEquals(ByteArray(16) { 7 }, opened.seed)
        assertEquals("Bleep", opened.identity.displayName)
    }

    @Test
    fun transferIsBoundToRecipientAndRequest() {
        val seed = Crypto.freshRecoverySeed()
        val identity = Crypto.identityFromSeed("Bleep", seed)
        val recipient = Crypto.freshX()
        val link = DeviceLinkCode("ab".repeat(16), identity.mailboxId, Bytes.b64e(recipient.pk))
        val identityKey = Bytes.b64e(identity.edPk)
        val transfer = DeviceLinkCrypto.seal(link, identity, seed)
        val opened = DeviceLinkCrypto.open(DeviceLinkCode.parse(link.toString()), recipient.sk, identityKey, transfer)
        assertArrayEquals(seed, opened.seed)
        assertEquals("Bleep", opened.identity.displayName)
        assertThrows(Exception::class.java) {
            DeviceLinkCrypto.open(link, Crypto.freshX().sk, identityKey, transfer)
        }
        assertThrows(IllegalArgumentException::class.java) {
            DeviceLinkCrypto.open(link.copy(id = "cd".repeat(16)), recipient.sk, identityKey, transfer)
        }
    }
}
