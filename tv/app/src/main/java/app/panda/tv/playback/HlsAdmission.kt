package app.panda.tv.playback

import app.panda.tv.net.PublicNetwork
import app.panda.tv.net.PublicResponse

private val attributePattern = Regex("""(?:^|,)\s*([A-Z0-9-]+)=("[^"]*"|[^,]*)""")

internal fun hlsAttributes(line: String): Map<String, String> =
    attributePattern.findAll(line.substringAfter(':')).associate { it.groupValues[1] to it.groupValues[2].trim() }

internal fun requiredAudioPlaylist(text: String, group: String, base: String): String? {
    val tracks = text.lineSequence().map(String::trim).filter { it.startsWith("#EXT-X-MEDIA:") }
        .map(::hlsAttributes).filter { it["TYPE"] == "AUDIO" && it["GROUP-ID"] == group }.toList()
    val track = tracks.firstOrNull { it["DEFAULT"] == "YES" } ?: tracks.firstOrNull { it["AUTOSELECT"] == "YES" }
        ?: tracks.firstOrNull() ?: error("播放清单缺少音轨")
    return track["URI"]?.let { PublicNetwork.resolveUrl(base, it.removeSurrounding("\"")) }
}

data class HlsByteRange(val start: Long, val end: Long, val length: Long) {
    val header: String get() = "bytes=$start-$end"
}

internal fun hlsFirstByteRange(value: String): HlsByteRange {
    val (size, offset) = Regex("^(\\d+)@(\\d+)$").matchEntire(value.trim())?.destructured
        ?: error("媒体分片范围无效")
    val length = size.toLongOrNull() ?: error("媒体分片范围无效")
    val start = offset.toLongOrNull() ?: error("媒体分片范围无效")
    require(length > 0 && start <= Long.MAX_VALUE - (length - 1)) { "媒体分片范围无效" }
    return HlsByteRange(start, start + (length - 1), length)
}

private val completeRange = Regex("""bytes 0-(\d+)/(\d+)""", RegexOption.IGNORE_CASE)

internal fun hlsSegmentLength(response: PublicResponse, range: HlsByteRange?): Long? {
    if (response.statusCode == 200) return range?.length ?: response.contentLength
    if (response.statusCode != 206) return null
    val expected = if (range != null) {
        if (response.contentRange?.startsWith("bytes ${range.start}-${range.end}/") == false) return null
        range.length
    } else {
        // An unsolicited 206 must describe the entire object before sharing it with the player.
        val encoding = response.contentEncoding
        if (!encoding.isNullOrBlank() && !encoding.equals("identity", ignoreCase = true)) return null
        val (end, size) = completeRange.matchEntire(response.contentRange.orEmpty().trim())?.destructured ?: return null
        val total = size.toLongOrNull() ?: return null
        if (total <= 0L || end.toLongOrNull() != total - 1L) return null
        total
    }
    return expected.takeIf { response.contentLength == -1L || response.contentLength == it }
}
