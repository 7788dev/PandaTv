package app.panda.tv.net

import java.io.Closeable
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorCompletionService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

data class TransferProgress(
    val phase: String,
    val transferred: Long,
    val route: Int = -1,
    val bytesPerSecond: Long = 0,
)

class UpdateStream(
    val statusCode: Int,
    val finalUrl: String,
    val contentLength: Long,
    val stream: InputStream,
    private val closer: () -> Unit,
    val contentRange: String? = null,
) : Closeable {
    override fun close() = closer()
}

typealias UpdateOpener = (url: String, range: String?, probe: Boolean) -> UpdateStream

/** A single writer per client. The digest identifies the same file across mirrors and restarts. */
object UpdateTransfer {
    val prefixes = listOf(
        "https://gh-proxy.org/",
        "https://hk.gh-proxy.com/",
        "https://edgeone.gh-proxy.com/",
        "https://ghfast.top/",
        "https://gh-proxy.com/",
        "",
    )
    private const val SAMPLE = 128 * 1024
    private val cooldown = ConcurrentHashMap<String, Long>()

    fun partial(dir: File, sha: String): File {
        require(sha.matches(Regex("[0-9a-f]{64}")))
        return File(dir, "panda-update-$sha.part")
    }

    fun verified(file: File, size: Long, sha: String): Boolean {
        if (!file.isFile || file.length() != size) return false
        return try {
            val hash = MessageDigest.getInstance("SHA-256")
            val buffer = ByteArray(65536)
            file.inputStream().use { input ->
                while (true) {
                    val n = input.read(buffer)
                    if (n == -1) break
                    hash.update(buffer, 0, n)
                }
            }
            hash.digest().joinToString("") { "%02x".format(it) } == sha
        } catch (_: IOException) { false }
    }

    private fun validate(response: UpdateStream, start: Long, end: Long, size: Long) {
        val partial = response.statusCode == 206
        val expected = if (partial) end - start + 1 else size
        if (!response.finalUrl.startsWith("https://") ||
            (if (partial) response.contentRange != "bytes $start-$end/$size" else response.statusCode != 200) ||
            (response.contentLength >= 0 && response.contentLength != expected)) {
            throw IOException("更新包响应无效")
        }
    }

    private data class Sample(val index: Int, val speed: Long, val partial: Boolean)
    private fun now() = System.nanoTime() / 1_000_000

    private fun probe(
        candidates: List<Int>, urls: List<String>, size: Long, resume: Boolean,
        open: UpdateOpener, checkActive: () -> Unit,
    ): Sample? {
        var best: Sample? = null
        val executor = Executors.newFixedThreadPool(3) { work -> Thread(work, "panda-update-probe").apply { isDaemon = true } }
        try {
            for (batch in candidates.chunked(3)) {
                checkActive()
                val completed = ExecutorCompletionService<Sample?>(executor)
                val until = now() + 2400
                val tasks = batch.map { index ->
                    completed.submit {
                        val start = now()
                        try {
                            open(urls[index], "bytes=0-${SAMPLE - 1}", true).use { response ->
                                validate(response, 0, SAMPLE - 1L, size)
                                val buffer = ByteArray(16384)
                                var read = 0
                                while (read < SAMPLE) {
                                    if (Thread.interrupted() || now() >= until) return@submit null
                                    val n = response.stream.read(buffer, 0, minOf(buffer.size, SAMPLE - read))
                                    if (n <= 0) return@submit null
                                    read += n
                                }
                                Sample(index, SAMPLE * 1000L / maxOf(1, now() - start), response.statusCode == 206)
                            }
                        } catch (_: Exception) { null }
                    }
                }
                var count = 0
                while (count < batch.size && now() < until) {
                    checkActive()
                    val task = completed.poll(100, TimeUnit.MILLISECONDS) ?: continue
                    count++
                    val value = task.get() ?: continue
                    if (best == null || (if (resume && best.partial != value.partial) value.partial else value.speed > best.speed)) {
                        best = value
                    }
                    if (!resume || value.partial) break
                }
                tasks.forEach { it.cancel(true) }
                if (best != null && best.speed >= 256 * 1024 && (!resume || best.partial)) break
            }
        } finally { executor.shutdownNow() }
        return best
    }

    fun download(
        url: String, size: Long, sha: String, destination: File,
        sources: List<String>, preferred: Int, open: UpdateOpener,
        checkActive: () -> Unit, progress: (TransferProgress) -> Unit,
        clock: () -> Long = ::now,
    ): File {
        checkActive()
        val dir = requireNotNull(destination.parentFile)
        val preference = File(dir, "route.txt")
        val part = partial(dir, sha)
        if (verified(destination, size, sha)) return destination
        if (part.length() >= size && !verified(part, size, sha) && !part.delete()) {
            throw IOException("无法清理更新缓存")
        }
        val urls = sources.map { it + url }
        val routes = sources.indices.toMutableList()
        val sample = preferred !in routes && size > SAMPLE * 2
        fun first(index: Int?) {
            if (index != null && routes.remove(index)) routes.add(0, index)
        }
        if (part.length() < size && sample) {
            val time = now()
            val recent = runCatching { preference.readText().toIntOrNull() }.getOrNull()
            routes.sortBy { i ->
                when {
                    (cooldown[sources[i]] ?: 0L) > time -> 3
                    i == recent -> 0
                    i == 0 || i == 3 || sources[i].isEmpty() -> 1
                    else -> 2
                }
            }
            progress(TransferProgress("probing", part.length()))
            first(probe(routes, urls, size, part.length() > 0, open, checkActive)?.index)
        } else first(preferred)

        val originalOrder = routes.toList()
        var fullRetry = false
        var resumed = false
        val buffer = ByteArray(65536)

        // Keep the current connection and partial file until the next response
        // has produced usable bytes at the requested offset.
        fun connect(index: Int, start: Long, handoff: Boolean = false): Pair<UpdateStream, Int> {
            checkActive()
            val range = if (start == 0L) null else "bytes=$start-"
            val response = open(urls[index], range, false)
            try {
                validate(response, start, size - 1, size)
                if (handoff && response.statusCode != 206) throw IOException("线路不支持续传")
                var skip = if (response.statusCode == 200) start else 0L
                while (skip > 0) {
                    checkActive()
                    val read = response.stream.read(buffer, 0, minOf(buffer.size.toLong(), skip).toInt())
                    if (read <= 0) throw IOException("更新包不完整")
                    skip -= read
                }
                val first = response.stream.read(buffer)
                checkActive()
                if (first <= 0 || first > size - start) throw IOException("更新包大小异常")
                return response to first
            } catch (error: Exception) {
                response.close()
                throw error
            }
        }

        while (part.length() < size && routes.isNotEmpty()) {
            checkActive()
            var index = routes.removeAt(0)
            val start = if (fullRetry) 0L else part.length()
            if (start > 0) resumed = true
            try {
                var (response, n) = connect(index, start)
                try {
                    var position = start
                    var lastTime = clock()
                    var lastBytes = start
                    var rate = 0L
                    var lastReport = 0L
                    var nextProbe = lastTime + 5000
                    FileOutputStream(part, start > 0).use { output ->
                        while (n > 0) {
                            checkActive()
                            if (position + n > size) throw IOException("更新包超出预期大小")
                            output.write(buffer, 0, n)
                            position += n
                            val time = clock()
                            if (time - lastTime >= 800) {
                                rate = (position - lastBytes) * 1000 / (time - lastTime)
                                lastTime = time
                                lastBytes = position
                            }
                            if (time - lastReport >= 160 || position == size) {
                                progress(TransferProgress("downloading", position, index, rate))
                                lastReport = time
                            }
                            if (sample && !fullRetry && routes.isNotEmpty() && time >= nextProbe && rate < SAMPLE && size - position > SAMPLE) {
                                nextProbe = time + 15000
                                val next = probe(routes, urls, size, true, open, checkActive)
                                if (next != null && next.partial && next.speed > maxOf(rate * 2, 65536L)) {
                                    routes.remove(next.index)
                                    val replacement = try {
                                        connect(next.index, position, handoff = true)
                                    } catch (_: IOException) { null }
                                    if (replacement != null) {
                                        val previous = response
                                        response = replacement.first
                                        n = replacement.second
                                        resumed = true
                                        cooldown[sources[index]] = now() + 60000
                                        index = next.index
                                        previous.close()
                                        progress(TransferProgress("switching", position))
                                        lastTime = clock()
                                        lastBytes = position
                                        rate = 0L
                                        lastReport = 0L
                                        continue
                                    }
                                    cooldown[sources[next.index]] = now() + 60000
                                }
                            }
                            checkActive()
                            n = response.stream.read(buffer)
                        }
                    }
                } finally { response.close() }
            } catch (_: IOException) {
                // Keep the exact bytes already committed to this digest's partial file.
            }
            checkActive()
            if (part.length() == size) {
                progress(TransferProgress("verifying", size, index))
                if (verified(part, size, sha)) {
                    if (size > SAMPLE * 2) runCatching { preference.writeText(index.toString()) }
                    cooldown.remove(sources[index])
                    break
                }
                if (!part.delete()) throw IOException("无法清理更新缓存")
            }
            cooldown[sources[index]] = now() + 60000
            if (routes.isEmpty() && !fullRetry && (part.length() > 0 || resumed)) {
                fullRetry = true
                routes.addAll(originalOrder)
            }
            if (routes.isNotEmpty()) progress(TransferProgress("switching", part.length()))
        }
        checkActive()
        if (part.length() != size) throw IOException("安装包下载或校验失败")
        if (!part.renameTo(destination)) throw IOException("无法保存更新安装包")
        return destination
    }
}
