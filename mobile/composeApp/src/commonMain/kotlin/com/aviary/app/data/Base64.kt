package com.aviary.app.data

private const val TABLE = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

/** Standard base64 with padding, enough for inline note attachments. */
fun encodeBase64(bytes: ByteArray): String {
    val out = StringBuilder(((bytes.size + 2) / 3) * 4)
    var i = 0
    while (i < bytes.size) {
        val b0 = bytes[i].toInt() and 0xff
        val b1 = if (i + 1 < bytes.size) bytes[i + 1].toInt() and 0xff else 0
        val b2 = if (i + 2 < bytes.size) bytes[i + 2].toInt() and 0xff else 0
        val n = (b0 shl 16) or (b1 shl 8) or b2
        out.append(TABLE[(n ushr 18) and 0x3f])
        out.append(TABLE[(n ushr 12) and 0x3f])
        out.append(if (i + 1 < bytes.size) TABLE[(n ushr 6) and 0x3f] else '=')
        out.append(if (i + 2 < bytes.size) TABLE[n and 0x3f] else '=')
        i += 3
    }
    return out.toString()
}
