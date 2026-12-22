// Private/public mode and per-session sensitivity (Kotlin port of src/lib/privacy.ts).

package com.aviary.app.domain

import com.aviary.app.model.Session

val SENSITIVE_SESSION_TAGS = listOf("nsfw", "intimate")

fun sensitiveTag(tags: List<String>?): String? {
    if (tags == null) return null
    for (tag in tags) {
        val clean = tag.trim().lowercase()
        if (clean in SENSITIVE_SESSION_TAGS) return clean
    }
    return null
}

fun hasSensitiveTag(tags: List<String>?): Boolean = sensitiveTag(tags) != null

fun isSensitiveSession(scope: String, tags: List<String>?, overrides: Map<String, Boolean>? = null): Boolean {
    val override = overrides?.get(scope)
    if (override != null) return override
    return hasSensitiveTag(tags)
}

fun sensitiveLabel(scope: String, tags: List<String>?, overrides: Map<String, Boolean>? = null): String? {
    if (!isSensitiveSession(scope, tags, overrides)) return null
    return sensitiveTag(tags) ?: "nsfw"
}

fun hiddenInPublic(mode: String?, scope: String, tags: List<String>?, overrides: Map<String, Boolean>? = null): Boolean =
    mode == "public" && isSensitiveSession(scope, tags, overrides)

fun sessionTags(session: Session?): List<String>? = session?.tags

fun hiddenForSession(
    mode: String?,
    overrides: Map<String, Boolean>?,
    runtimeKey: String,
    session: Session,
): Boolean = hiddenInPublic(mode, "$runtimeKey|${session.id}", session.tags, overrides)

fun visibleSessionMap(
    mode: String?,
    overrides: Map<String, Boolean>?,
    sessions: Map<String, List<Session>>,
): Map<String, List<Session>> = sessions.mapValues { (runtimeKey, list) ->
    list.filter { !hiddenForSession(mode, overrides, runtimeKey, it) }
}
