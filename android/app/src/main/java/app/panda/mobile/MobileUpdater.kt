package app.panda.mobile

import app.panda.tv.net.UpdateTransfer
import app.panda.tv.net.UpdateStream
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

data class UpdateAsset(
    val name: String,
    val url: String,
    val size: Long,
    val sha256: String,
)

data class UpdateStateSnapshot(
    val status: String,
    val name: String? = null,
    val transferred: Long = 0L,
    val total: Long = 0L,
    val error: String? = null,
    val phase: String? = null,
    val route: Int = -1,
    val bytesPerSecond: Long = 0L,
)

typealias UpdateStreamResponse = UpdateStream

class MobileUpdater(
    private val updatesDir: File,
    private val appVersion: String = "1.2.3",
    private val downloadPrefixes: List<String> = DEFAULT_PREFIXES,
    private val httpClient: OkHttpClient = defaultHttpClient(),
    private val streamOpener: ((String) -> UpdateStreamResponse)? = null,
) {
    private val lock = Any()
    private val executor: ExecutorService = Executors.newSingleThreadExecutor { runnable ->
        Thread({
            try {
                runnable.run()
            } catch (_: Throwable) {
                // A failed update download must never kill the player through Android's
                // default uncaught-exception handler.
                synchronized(lock) {
                    if (state.status == STATUS_DOWNLOADING) {
                        state = UpdateStateSnapshot(
                            status = STATUS_ERROR,
                            name = currentAsset?.name,
                            transferred = 0L,
                            total = 0L,
                            error = "安装包下载或校验失败",
                        )
                    }
                }
            }
        }, "panda-mobile-updater").apply { isDaemon = true }
    }

    private var generation = 0L
    private var currentAsset: UpdateAsset? = null
    private var state = UpdateStateSnapshot(status = STATUS_IDLE)
    private val activeCalls = mutableSetOf<Call>()

    fun status(): UpdateStateSnapshot = synchronized(lock) { state }

    fun startDownload(asset: UpdateAsset, preferred: Int = -1): UpdateStateSnapshot {
        if (!validateAsset(asset)) {
            return UpdateStateSnapshot(
                status = STATUS_ERROR,
                name = asset.name,
                transferred = 0L,
                total = asset.size.coerceAtLeast(0L),
                error = "无效的安装包参数",
            )
        }

        val myGen: Long
        synchronized(lock) {
            if (currentAsset == asset && state.status == STATUS_DOWNLOADING) {
                return state
            }
            generation += 1L
            myGen = generation
            activeCalls.forEach { it.cancel() }
            activeCalls.clear()
            val cached = File(updatesDir, asset.name)
            if (verifyFile(cached, asset)) {
                currentAsset = asset
                state = UpdateStateSnapshot(
                    status = STATUS_READY,
                    name = asset.name,
                    transferred = asset.size,
                    total = asset.size,
                )
                return state
            }
            currentAsset = asset
            state = UpdateStateSnapshot(
                status = STATUS_DOWNLOADING,
                name = asset.name,
                transferred = UpdateTransfer.partial(updatesDir, asset.sha256).length().coerceAtMost(asset.size),
                total = asset.size,
                phase = if (preferred in downloadPrefixes.indices) "downloading" else "probing",
            )
        }

        try {
            executor.execute { runDownload(asset, myGen, preferred) }
        } catch (_: Exception) {
            synchronized(lock) {
                if (generation == myGen) {
                    state = UpdateStateSnapshot(
                        status = STATUS_ERROR,
                        name = asset.name,
                        transferred = 0L,
                        total = asset.size,
                        error = "更新服务已停止",
                    )
                }
            }
        }
        return status()
    }

    fun verifiedReadyFile(): File? {
        val asset = synchronized(lock) {
            if (state.status != STATUS_READY) return null
            currentAsset
        } ?: return null

        val target = File(updatesDir, asset.name)
        if (verifyFile(target, asset)) return target

        synchronized(lock) {
            if (currentAsset == asset) {
                state = UpdateStateSnapshot(status = STATUS_IDLE)
                currentAsset = null
            }
        }
        return null
    }

    fun cancel(discard: Boolean = false) {
        synchronized(lock) {
            generation += 1L
            activeCalls.forEach { it.cancel() }
            activeCalls.clear()
            if (state.status == STATUS_DOWNLOADING) state = UpdateStateSnapshot(status = STATUS_IDLE)
            if (discard) currentAsset?.let { asset ->
                executor.execute { UpdateTransfer.partial(updatesDir, asset.sha256).delete() }
            }
        }
    }

    fun shutdown() {
        cancel()
        executor.shutdownNow()
    }

    private fun isActive(myGen: Long): Boolean = synchronized(lock) { generation == myGen }

    private fun runDownload(asset: UpdateAsset, myGen: Long, preferred: Int) {
        if (!isActive(myGen)) return
        updatesDir.mkdirs()
        val part = UpdateTransfer.partial(updatesDir, asset.sha256)
        cleanupCache(updatesDir, asset.name, part.name)
        try {
            UpdateTransfer.download(
                asset.url, asset.size, asset.sha256, File(updatesDir, asset.name), downloadPrefixes, preferred,
                open = { url, range, probe -> openStream(url, range, probe, myGen) },
                checkActive = { if (!isActive(myGen)) throw InterruptedException() },
                progress = { value ->
                    synchronized(lock) {
                        if (generation == myGen) state = state.copy(
                            transferred = value.transferred, phase = value.phase,
                            route = value.route, bytesPerSecond = value.bytesPerSecond,
                        )
                    }
                },
            )
            synchronized(lock) {
                if (generation == myGen) state = UpdateStateSnapshot(STATUS_READY, asset.name, asset.size, asset.size)
            }
        } catch (_: Exception) {
            synchronized(lock) {
                if (generation == myGen) state = UpdateStateSnapshot(
                    STATUS_ERROR, asset.name, part.length(), asset.size, "安装包下载或校验失败",
                )
            }
        }
    }

    private fun openStream(url: String, range: String?, probe: Boolean, myGen: Long): UpdateStream {
        if (!isActive(myGen)) throw InterruptedException()
        streamOpener?.let { return it(url) }
        val request = Request.Builder().url(url)
            .header("User-Agent", "PandaMobile/$appVersion")
            .header("Accept-Encoding", "identity")
            .apply { if (range != null) header("Range", range) }
            .build()
        val call = httpClient.newCall(request)
        if (probe) call.timeout().timeout(2400, TimeUnit.MILLISECONDS)
        synchronized(lock) {
            if (generation != myGen) throw InterruptedException()
            activeCalls.add(call)
        }
        fun finished() {
            synchronized(lock) { activeCalls.remove(call) }
        }
        try {
            val response = call.execute()
            val body = response.body
            if (body == null) {
                response.close()
                throw IOException("更新响应为空")
            }
            return UpdateStream(
                response.code, response.request.url.toString(), body.contentLength(),
                body.byteStream(), { finished(); response.close() }, response.header("Content-Range"),
            )
        } catch (error: Exception) {
            finished()
            throw error
        }
    }

    companion object {
        const val STATUS_IDLE = "idle"
        const val STATUS_DOWNLOADING = "downloading"
        const val STATUS_READY = "ready"
        const val STATUS_ERROR = "error"

        private const val MAX_APK_BYTES = 256L * 1024L * 1024L
        val DEFAULT_PREFIXES = UpdateTransfer.prefixes

        private val APK_NAME_REGEX = Regex("^Panda-Android-(\\d{1,6}\\.\\d{1,6}\\.\\d{1,6})\\.apk$")
        private val ASSET_URL_REGEX = Regex(
            "^https://github\\.com/7788dev/PandaTv/releases/download/[A-Za-z0-9][A-Za-z0-9._-]{0,127}/Panda-Android-\\d{1,6}\\.\\d{1,6}\\.\\d{1,6}\\.apk$",
        )
        private val SHA256_REGEX = Regex("^[0-9a-f]{64}$")

        fun defaultHttpClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(6, TimeUnit.SECONDS)
            .readTimeout(8, TimeUnit.SECONDS)
            .writeTimeout(15, TimeUnit.SECONDS)
            .followRedirects(true)
            .followSslRedirects(true)
            .build()

        fun validateAsset(asset: UpdateAsset): Boolean {
            if (!APK_NAME_REGEX.matches(asset.name)) return false
            if (!ASSET_URL_REGEX.matches(asset.url)) return false
            if (!asset.url.endsWith("/${asset.name}")) return false
            if (asset.size !in 1L..MAX_APK_BYTES) return false
            if (!SHA256_REGEX.matches(asset.sha256)) return false
            return true
        }

        fun verifyFile(file: File, asset: UpdateAsset) = UpdateTransfer.verified(file, asset.size, asset.sha256)

        fun cleanupCache(dir: File, keepName: String? = null, keepPart: String? = null) {
            dir.listFiles()?.forEach { file ->
                if (!file.isFile) return@forEach
                val name = file.name
                val stale = (name.endsWith(".part") && name != keepPart) ||
                    name.endsWith(".tmp") ||
                    (name.endsWith(".apk") && name != keepName)
                if (stale) {
                    file.delete()
                }
            }
        }

        fun sha256Hex(bytes: ByteArray): String =
            hexDigest(MessageDigest.getInstance("SHA-256").digest(bytes))

        private fun hexDigest(bytes: ByteArray): String {
            val sb = StringBuilder(bytes.size * 2)
            for (b in bytes) sb.append(String.format(Locale.US, "%02x", b))
            return sb.toString()
        }
    }
}
