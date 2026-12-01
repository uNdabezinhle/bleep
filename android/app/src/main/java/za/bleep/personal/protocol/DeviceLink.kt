package za.bleep.personal.protocol

import org.json.JSONObject

data class DeviceLinkCode(val id: String, val mailbox: String, val key: String) {
    override fun toString() = "BLEEP-LINK1:$id:$mailbox:$key"

    companion object {
        fun parse(value: String): DeviceLinkCode {
            val parts = Regex("^BLEEP-LINK1:([a-f0-9]{32}):([a-f0-9]{32}):([A-Za-z0-9_-]{43})$")
                .matchEntire(value.trim())?.groupValues ?: error("Invalid device link.")
            return DeviceLinkCode(parts[1], parts[2], parts[3])
        }
    }
}

object DeviceLinkCrypto {
    data class Contents(val seed: ByteArray, val identity: Identity, val prekeys: JSONObject?)

    fun seal(link: DeviceLinkCode, identity: Identity, seed: ByteArray, prekeys: JSONObject? = null): String {
        require(link.mailbox == identity.mailboxId) { "This link belongs to a different account." }
        val sender = Crypto.freshX()
        val publicKey = Bytes.b64e(sender.pk)
        val nonce = Bytes.random(12)
        val nonce64 = Bytes.b64e(nonce)
        val context = "$link:$publicKey:$nonce64"
        val key = Crypto.kdf(Crypto.dh(sender.sk, Bytes.b64d(link.key)), context.toByteArray(), "bleep-device-link-v1")
        val contents = JSONObject().put("seed", Bytes.b64e(seed)).put("name", identity.displayName).put("prekeys", prekeys)
        val ciphertext = Bytes.b64e(Crypto.aeadEncrypt(key, nonce, contents.toString().toByteArray(), context.toByteArray()))
        val signature = Bytes.b64e(Crypto.sign(identity.edSk, "$context:$ciphertext".toByteArray()))
        return listOf(publicKey, nonce64, ciphertext, signature).joinToString(".")
    }

    fun open(link: DeviceLinkCode, secret: ByteArray, identityKey: String, transfer: String): Contents {
        val parts = transfer.split(".")
        require(parts.size == 4) { "Invalid pairing transfer." }
        val (publicKey, nonce, ciphertext, signature) = parts
        val context = "$link:$publicKey:$nonce"
        val identity = Bytes.b64d(identityKey)
        require(Crypto.verify(identity, "$context:$ciphertext".toByteArray(), Bytes.b64d(signature))) {
            "Invalid pairing signature."
        }
        val key = Crypto.kdf(Crypto.dh(secret, Bytes.b64d(publicKey)), context.toByteArray(), "bleep-device-link-v1")
        val contents = JSONObject(Bytes.fromUtf8(Crypto.aeadDecrypt(key, Bytes.b64d(nonce), Bytes.b64d(ciphertext), context.toByteArray())))
        val seed = Bytes.b64d(contents.getString("seed"))
        require(seed.size == 16) { "Invalid pairing seed." }
        val derived = Crypto.identityFromSeed(contents.getString("name"), seed)
        require(derived.mailboxId == link.mailbox && derived.edPk.contentEquals(identity)) {
            "Pairing transfer does not match this account."
        }
        return Contents(seed, derived, contents.optJSONObject("prekeys"))
    }
}
