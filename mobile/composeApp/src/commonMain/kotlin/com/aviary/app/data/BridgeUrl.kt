package com.aviary.app.data

import io.ktor.http.Url

/**
 * Normalise the bridge address a person typed. HTTPS is required; plain HTTP is accepted only for the
 * loopback / Android-emulator hosts used in local development. The path is dropped: a bridge is an origin.
 */
fun normalizeBridgeUrl(input: String): String? {
    var raw = input.trim()
    if (raw.isEmpty()) return null
    if (!raw.contains("://")) raw = "https://$raw"
    val parsed = runCatching { Url(raw) }.getOrNull() ?: return null
    val scheme = parsed.protocol.name.lowercase()
    if (scheme != "http" && scheme != "https") return null
    if (parsed.host.isBlank()) return null
    if (scheme == "http" && parsed.host !in setOf("localhost", "127.0.0.1", "10.0.2.2", "::1")) return null
    val defaultPort = if (scheme == "https") 443 else 80
    val host = if (parsed.host.contains(":")) "[${parsed.host}]" else parsed.host
    val authority = if (parsed.port == defaultPort) host else "$host:${parsed.port}"
    return "$scheme://$authority"
}
