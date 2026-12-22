// Agent and note tag rules, kept in step with server/tags.mjs and src/lib/tags.ts. This is immediate
// editor feedback only; the bridge/plugin validate again on save.

package com.aviary.app.domain

const val MAX_TAGS = 12
const val MAX_TAG_CHARS = 24
private val TAG_PATTERN = Regex("^[\\p{L}\\p{N}][\\p{L}\\p{N}._-]{0,23}$")

fun cleanTag(value: String): String = value.trim().replace(Regex("^#+"), "").trim()

fun tagProblem(value: String): String? {
    val tag = cleanTag(value)
    if (tag.isEmpty()) return "a tag cannot be empty"
    if (tag.length > MAX_TAG_CHARS) return "a tag is at most $MAX_TAG_CHARS characters"
    if (!TAG_PATTERN.matches(tag)) return "a tag uses letters, numbers and . _ - only"
    return null
}

data class AddTagsResult(val tags: List<String>, val error: String? = null)

/** One input line → tags. Spaces and commas separate; the first bad token is reported. */
fun addTags(current: List<String>, text: String): AddTagsResult {
    val parts = text.split(Regex("[\\s,]+")).map(::cleanTag).filter { it.isNotEmpty() }
    if (parts.isEmpty()) return AddTagsResult(current, "type a tag")
    for (part in parts) {
        tagProblem(part)?.let { return AddTagsResult(current, it) }
    }
    val next = current.toMutableList()
    val seen = next.map { it.lowercase() }.toMutableSet()
    for (part in parts) {
        val key = part.lowercase()
        if (seen.add(key)) next += part
    }
    if (next.size > MAX_TAGS) return AddTagsResult(current, "$MAX_TAGS tags at most")
    return AddTagsResult(next)
}

fun normaliseTags(input: List<String>): List<String> {
    val out = mutableListOf<String>()
    val seen = mutableSetOf<String>()
    for (value in input) {
        val tag = cleanTag(value)
        if (tagProblem(tag) != null) continue
        if (seen.add(tag.lowercase())) out += tag
        if (out.size == MAX_TAGS) break
    }
    return out
}
