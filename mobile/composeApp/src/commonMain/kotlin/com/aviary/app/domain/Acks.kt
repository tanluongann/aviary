// Failed-turn acknowledgements, byte-for-byte compatible with the web client's signatures so one
// person's browser and phone agree about a dismissed alert (Kotlin port of src/lib/acks.ts).

package com.aviary.app.domain

import com.aviary.app.model.ErrorAcks
import com.aviary.app.model.SessionError

private const val MAX_SESSIONS = 500
private const val MAX_PER_SESSION = 12
private const val MAX_SIGNATURE = 800
private const val MAX_MESSAGE = 500

private fun jsonString(value: String): String {
    val out = StringBuilder("\"")
    for (ch in value) {
        when (ch) {
            '"' -> out.append("\\\"")
            '\\' -> out.append("\\\\")
            '\b' -> out.append("\\b")
            '\u000C' -> out.append("\\f")
            '\n' -> out.append("\\n")
            '\r' -> out.append("\\r")
            '\t' -> out.append("\\t")
            else -> {
                if (ch.code < 0x20) {
                    out.append("\\u")
                    out.append(ch.code.toString(16).padStart(4, '0'))
                } else {
                    out.append(ch)
                }
            }
        }
    }
    return out.append('"').toString()
}

fun errorSignature(error: SessionError?, fallbackAt: String? = null): String? {
    if (error == null) return null
    val message = error.message.take(MAX_MESSAGE)
    val turn = error.turn?.toString() ?: "\"\""
    return "[" + jsonString(error.at ?: fallbackAt ?: "") + "," +
        jsonString(error.code ?: "") + "," + turn + "," + jsonString(message) + "]"
}

fun isErrorAcknowledged(acks: ErrorAcks, scope: String, error: SessionError?, fallbackAt: String? = null): Boolean {
    val signature = errorSignature(error, fallbackAt) ?: return false
    return acks[scope]?.contains(signature) == true
}

fun acknowledgeError(acks: ErrorAcks, scope: String, error: SessionError, fallbackAt: String? = null): ErrorAcks {
    val signature = errorSignature(error, fallbackAt) ?: return acks
    val existing = acks[scope] ?: emptyList()
    if (existing.contains(signature)) return acks
    val next = LinkedHashMap(acks)
    next[scope] = (existing + signature).takeLast(MAX_PER_SESSION)
    while (next.size > MAX_SESSIONS) {
        val first = next.keys.firstOrNull() ?: break
        next.remove(first)
    }
    return next
}

fun cleanAcks(input: ErrorAcks?): ErrorAcks {
    if (input == null) return emptyMap()
    val out = LinkedHashMap<String, List<String>>()
    for ((scope, value) in input) {
        if (scope.isEmpty() || scope.length > 300) continue
        if (out.size >= MAX_SESSIONS) break
        val signatures = mutableListOf<String>()
        for (entry in value) {
            if (entry.isEmpty() || entry.length > MAX_SIGNATURE || signatures.contains(entry)) continue
            signatures += entry
            if (signatures.size >= MAX_PER_SESSION) break
        }
        if (signatures.isNotEmpty()) out[scope] = signatures
    }
    return out
}

fun mergeAcks(local: ErrorAcks, incoming: ErrorAcks): ErrorAcks {
    val out = LinkedHashMap(local)
    for ((scope, signatures) in incoming) {
        val merged = (out[scope] ?: emptyList()).toMutableList()
        for (signature in signatures) if (!merged.contains(signature)) merged += signature
        out[scope] = merged.takeLast(MAX_PER_SESSION)
    }
    return out
}

fun sameAcks(a: ErrorAcks, b: ErrorAcks): Boolean {
    val left = a.filterValues { it.isNotEmpty() }
    val right = b.filterValues { it.isNotEmpty() }
    if (left.size != right.size) return false
    return left.all { (key, value) ->
        val other = right[key]
        other != null && value.size == other.size && value.all { other.contains(it) }
    }
}
