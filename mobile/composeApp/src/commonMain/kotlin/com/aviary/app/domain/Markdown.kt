// A safe Markdown subset for agent messages (the Kotlin port of src/lib/markdown.ts): paragraphs,
// headings, lists, quotes, rules, fenced code, GFM tables and inline emphasis/code/links. Raw HTML is
// never markup, and only http(s) and mailto links can become clickable.

package com.aviary.app.domain

sealed interface Inline {
    data class Text(val text: String) : Inline
    data class Code(val text: String) : Inline
    data class Strong(val children: List<Inline>) : Inline
    data class Emph(val children: List<Inline>) : Inline
    data class Del(val children: List<Inline>) : Inline
    data class Link(val href: String, val children: List<Inline>) : Inline
}

enum class TableAlign { LEFT, CENTER, RIGHT }

sealed interface Block {
    data class Paragraph(val children: List<Inline>) : Block
    data class Heading(val level: Int, val children: List<Inline>) : Block
    data class ListBlock(val ordered: Boolean, val start: Int?, val items: List<List<Inline>>) : Block
    data class Quote(val blocks: List<Block>) : Block
    data class CodeBlock(val text: String, val lang: String?) : Block
    data object Rule : Block
    data class Table(val align: List<TableAlign>, val header: List<List<Inline>>, val rows: List<List<List<Inline>>>) : Block
}

private const val MAX_DEPTH = 8
private const val ESCAPABLE = "\\`*_{}[]()#+-.!~|>"

/** Only http(s) and mailto links survive; anything else stays the literal text the agent wrote. */
fun safeHref(raw: String): String? {
    val value = raw.trim()
    if (value.isEmpty()) return null
    if (value.any { it.isWhitespace() || it.code < 0x20 || it.code == 0x7f }) return null
    val lowered = value.lowercase()
    if (!lowered.startsWith("http://") && !lowered.startsWith("https://") && !lowered.startsWith("mailto:")) return null
    if (lowered.startsWith("mailto:")) {
        return if (value.length > 7) value else null
    }
    val rest = value.substringAfter("://")
    val host = rest.substringBefore('/').substringBefore('?').substringBefore('#')
    if (host.isEmpty() || host.startsWith(":") || host.contains('\\')) return null
    return value
}

private fun pushText(out: MutableList<Inline>, text: String) {
    if (text.isEmpty()) return
    val last = out.lastOrNull()
    if (last is Inline.Text) out[out.lastIndex] = Inline.Text(last.text + text) else out += Inline.Text(text)
}

private fun findClosing(source: String, delim: String, from: Int): Int {
    var index = from
    while (true) {
        index = source.indexOf(delim, index)
        if (index == -1) return -1
        if (index > 0 && source[index - 1] == '\\') {
            index += delim.length
            continue
        }
        return index
    }
}

private val LINK = Regex("^\\[([^\\]]*)\\]\\(([^)]*)\\)")

private fun parseInline(source: String, allowLinks: Boolean = true, depth: Int = 0): List<Inline> {
    val out = mutableListOf<Inline>()
    var i = 0
    while (i < source.length) {
        val ch = source[i]
        if (ch == '\\' && i + 1 < source.length && ESCAPABLE.contains(source[i + 1])) {
            pushText(out, source[i + 1].toString())
            i += 2
            continue
        }
        if (ch == '`') {
            var runLength = 1
            while (i + runLength < source.length && source[i + runLength] == '`') runLength += 1
            val run = "`".repeat(runLength)
            val end = findClosing(source, run, i + runLength)
            if (end == -1) {
                pushText(out, run)
                i += runLength
                continue
            }
            out += Inline.Code(source.substring(i + runLength, end))
            i = end + runLength
            continue
        }
        if (ch == '*' || ch == '_' || ch == '~') {
            val doubled = i + 1 < source.length && source[i + 1] == ch && (ch == '*' || ch == '_' || ch == '~')
            val delim = if (doubled) "$ch$ch" else ch.toString()
            if (ch == '_' && i > 0 && source[i - 1].isLetterOrDigit()) {
                pushText(out, ch.toString())
                i += 1
                continue
            }
            if (ch == '~' && !doubled) {
                pushText(out, ch.toString())
                i += 1
                continue
            }
            val end = findClosing(source, delim, i + delim.length)
            if (end == -1) {
                pushText(out, delim)
                i += delim.length
                continue
            }
            val raw = source.substring(i + delim.length, end)
            if (raw.isBlank() || raw.startsWith(" ") || raw.endsWith(" ")) {
                pushText(out, delim)
                i += delim.length
                continue
            }
            if (depth >= MAX_DEPTH) {
                pushText(out, source.substring(i, end + delim.length))
                i = end + delim.length
                continue
            }
            val children = parseInline(raw, allowLinks, depth + 1)
            out += when {
                doubled && ch == '~' -> Inline.Del(children)
                doubled -> Inline.Strong(children)
                else -> Inline.Emph(children)
            }
            i = end + delim.length
            continue
        }
        if (ch == '[' && allowLinks) {
            val match = LINK.find(source.substring(i))
            if (match != null) {
                val whole = match.value
                val label = match.groupValues[1]
                val url = match.groupValues[2]
                val href = safeHref(url)
                if (href == null) pushText(out, whole)
                else out += Inline.Link(href, parseInline(label, false, depth + 1))
                i += whole.length
                continue
            }
        }
        var j = i + 1
        while (j < source.length && !"\\`*_~[".contains(source[j])) j += 1
        pushText(out, source.substring(i, j))
        i = j
    }
    return out
}

private val FENCE = Regex("^ {0,3}(`{3,}|~{3,})\\s*([^\\s`]*)\\s*$")
private val HEADING = Regex("^ {0,3}(#{1,6})\\s+(.*)$")
private val RULE = Regex("^ {0,3}([-*_])(?:\\s*\\1){2,}\\s*$")
private val QUOTE = Regex("^ {0,3}>\\s?(.*)$")
private val LIST = Regex("^ {0,3}([-*+]|(\\d{1,9})[.)])\\s+(.*)$")
private val TABLE_DELIMITER = Regex("^:?-{3,}:?$")

private fun startsBlock(line: String): Boolean =
    FENCE.matches(line) || HEADING.matches(line) || RULE.matches(line) || QUOTE.matches(line) || LIST.matches(line)

private fun hasUnescapedPipe(line: String): Boolean {
    for (i in line.indices) {
        if (line[i] == '|' && (i == 0 || line[i - 1] != '\\')) return true
    }
    return false
}

private fun tableCells(line: String): List<String> {
    var text = line.trim()
    if (text.startsWith("|")) text = text.substring(1)
    if (text.endsWith("|") && !text.endsWith("\\|")) text = text.dropLast(1)
    val cells = mutableListOf<String>()
    val current = StringBuilder()
    var i = 0
    while (i < text.length) {
        val ch = text[i]
        if (ch == '\\' && i + 1 < text.length && text[i + 1] == '|') {
            current.append("\\|")
            i += 2
            continue
        }
        if (ch == '|') {
            cells += current.toString().trim()
            current.clear()
            i += 1
            continue
        }
        current.append(ch)
        i += 1
    }
    cells += current.toString().trim()
    return cells
}

private data class TableHead(val header: List<String>, val align: List<TableAlign>)

private fun tableAt(lines: List<String>, index: Int): TableHead? {
    val headerLine = lines.getOrNull(index) ?: return null
    val delimiterLine = lines.getOrNull(index + 1) ?: return null
    if (!hasUnescapedPipe(headerLine) || !hasUnescapedPipe(delimiterLine)) return null
    val header = tableCells(headerLine)
    val delimiter = tableCells(delimiterLine)
    if (header.isEmpty() || header.size != delimiter.size) return null
    val align = mutableListOf<TableAlign>()
    for (cell in delimiter) {
        if (!TABLE_DELIMITER.matches(cell)) return null
        align += when {
            cell.startsWith(":") && cell.endsWith(":") -> TableAlign.CENTER
            cell.endsWith(":") -> TableAlign.RIGHT
            else -> TableAlign.LEFT
        }
    }
    return TableHead(header, align)
}

private fun startsBlockAt(lines: List<String>, index: Int): Boolean =
    startsBlock(lines[index]) || tableAt(lines, index) != null

fun parseMarkdown(source: String): List<Block> {
    val lines = source.replace("\r\n", "\n").replace('\r', '\n').split("\n")
    val blocks = mutableListOf<Block>()
    var i = 0
    while (i < lines.size) {
        val line = lines[i]
        if (line.isBlank()) {
            i += 1
            continue
        }
        val fence = FENCE.matchEntire(line)
        if (fence != null) {
            val marker = fence.groupValues[1]
            val body = mutableListOf<String>()
            i += 1
            while (i < lines.size && !lines[i].trim().startsWith(marker)) {
                body += lines[i]
                i += 1
            }
            if (i < lines.size) i += 1
            blocks += Block.CodeBlock(body.joinToString("\n"), fence.groupValues[2].takeIf { it.isNotEmpty() })
            continue
        }
        val heading = HEADING.matchEntire(line)
        if (heading != null) {
            val text = heading.groupValues[2].replace(Regex("\\s+#+\\s*$"), "").trim()
            blocks += Block.Heading(heading.groupValues[1].length, parseInline(text))
            i += 1
            continue
        }
        if (RULE.matches(line)) {
            blocks += Block.Rule
            i += 1
            continue
        }
        if (QUOTE.matches(line)) {
            val body = mutableListOf<String>()
            while (i < lines.size) {
                val quoted = QUOTE.matchEntire(lines[i]) ?: break
                body += quoted.groupValues[1]
                i += 1
            }
            blocks += Block.Quote(parseMarkdown(body.joinToString("\n")))
            continue
        }
        val list = LIST.matchEntire(line)
        if (list != null) {
            val ordered = list.groupValues[2].isNotEmpty()
            val start = if (ordered) list.groupValues[2].toIntOrNull() else null
            val items = mutableListOf<List<Inline>>()
            while (i < lines.size) {
                val item = LIST.matchEntire(lines[i]) ?: break
                if (item.groupValues[2].isNotEmpty() != ordered) break
                var text = item.groupValues[3]
                i += 1
                while (i < lines.size && lines[i].trim().isNotEmpty() && !LIST.matches(lines[i])) {
                    text += "\n" + lines[i].trim()
                    i += 1
                }
                items += parseInline(text)
            }
            blocks += Block.ListBlock(ordered, start, items)
            continue
        }
        val table = tableAt(lines, i)
        if (table != null) {
            val header = table.header.map { parseInline(it) }
            val rows = mutableListOf<List<List<Inline>>>()
            i += 2
            while (i < lines.size) {
                val rowLine = lines[i]
                if (rowLine.isBlank() || !hasUnescapedPipe(rowLine)) break
                if (startsBlock(rowLine)) break
                val cells = tableCells(rowLine)
                rows += table.header.indices.map { column -> parseInline(cells.getOrElse(column) { "" }) }
                i += 1
            }
            blocks += Block.Table(table.align, header, rows)
            continue
        }
        val body = mutableListOf<String>()
        while (i < lines.size && lines[i].isNotBlank() && !startsBlockAt(lines, i)) {
            body += lines[i]
            i += 1
        }
        blocks += Block.Paragraph(parseInline(body.joinToString("\n")))
    }
    return blocks
}
