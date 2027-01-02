package app.panda.tv.playback

data class DurationReading(val seconds: Double?, val source: String)

object DurationReader {
    private val missing = DurationReading(null, "missing")
    private val decimal = Regex("[0-9.]+")

    fun hls(text: String): DurationReading {
        var ended = false
        var pending: Double? = null
        var total = 0.0
        for (raw in text.lineSequence()) {
            val line = raw.trim()
            when {
                line == "#EXT-X-ENDLIST" -> ended = true
                line.startsWith("#EXTINF:") -> {
                    if (pending != null) return missing
                    val value = line.substring(8).substringBefore(',').trim()
                    if (!decimal.matches(value)) return missing
                    pending = value.toDoubleOrNull() ?: return missing
                    if (!pending.isFinite() || pending <= 0.0) return missing
                }
                line.isNotEmpty() && !line.startsWith('#') -> {
                    total += pending ?: return missing
                    pending = null
                }
            }
        }
        if (!ended || pending != null || total <= 0.0 || !total.isFinite()) return missing
        return DurationReading(total, "hls-extinf")
    }

    fun mp4(head: ByteArray): DurationReading {
        val index = indexOf(head, MVHD)
        if (index < 4 || index + 8 > head.size) return missing
        val version = head[index + 4].toInt() and 0xff
        if (version != 0 && version != 1) return missing
        val base = index + 8
        val durationEnd = base + if (version == 1) 28 else 16
        if (durationEnd > head.size) return missing
        val timescale = if (version == 1) u32(head, base + 16) else u32(head, base + 8)
        val duration = if (version == 1) u64(head, base + 20) else u32(head, base + 12)
        if (timescale <= 0L || duration <= 0L || (version == 0 && duration == 0xffff_ffffL)) return missing
        return DurationReading(duration.toDouble() / timescale.toDouble(), "mp4-moov")
    }

    private val MVHD = "mvhd".toByteArray(Charsets.US_ASCII)

    private fun indexOf(bytes: ByteArray, needle: ByteArray): Int {
        outer@ for (index in 0..bytes.size - needle.size) {
            for (offset in needle.indices) {
                if (bytes[index + offset] != needle[offset]) continue@outer
            }
            return index
        }
        return -1
    }

    private fun u32(bytes: ByteArray, offset: Int): Long {
        if (offset < 0 || offset + 4 > bytes.size) return -1L
        return ((bytes[offset].toLong() and 0xff) shl 24) or
            ((bytes[offset + 1].toLong() and 0xff) shl 16) or
            ((bytes[offset + 2].toLong() and 0xff) shl 8) or
            (bytes[offset + 3].toLong() and 0xff)
    }

    private fun u64(bytes: ByteArray, offset: Int): Long {
        val high = u32(bytes, offset)
        val low = u32(bytes, offset + 4)
        if (high < 0L || low < 0L) return -1L
        return (high shl 32) or low
    }
}
