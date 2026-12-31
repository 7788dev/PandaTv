package app.panda.tv.data

import app.panda.tv.model.Json
import app.panda.tv.net.PublicNetwork
import app.panda.tv.net.PublicResponse
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import java.io.File
import java.io.IOException
import java.net.URI
import app.panda.tv.model.Base64Codec
import app.panda.tv.net.UpdateStream
import app.panda.tv.net.UpdateTransfer
import app.panda.tv.net.TransferProgress
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.security.KeyFactory
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.util.concurrent.ExecutorCompletionService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

data class TvUpdateAsset(val name: String, val url: String, val size: Long, val sha256: String)
data class TvRelease(val version: String, val page: String, val asset: TvUpdateAsset? = null, val notes: String? = null)

object TvUpdates {
    private const val REPOSITORY = "https://github.com/7788dev/PandaTv"
    private const val RELEASES = "https://api.github.com/repos/7788dev/PandaTv/releases"
    internal val downloadPrefixes = UpdateTransfer.prefixes
    private const val SIGNING_KEY = "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEArzJAQdtEa2FueGQp1WnxXOuALY11os9/YWvuZmnDJ4IaVillUxx9uQeq/+Y/LVSHmf6ErF33eSN8nX/6vYOHMs6zg8yvHgYrmjLxZBXGe+8BV26TsjGyj0pDs58ilbALslB1WOuU970Q6beCNzhsw0U+gDb6NxRLHh6sx9XnoIaQ72hlk7IJYGscclTMxVLHmWf8aB8AYzo0ieUD9LxMs1imXOPfph+4Y9GTD6DokArcTS4AR3yF3TztFBD3NnKh4GR8PqPD0EEz2vPcROkJw3PCIrIkedKl5BMVuQ11jmm19wAWCnpNeYePVTRZ5tLHMp1BaYo6TYIGuetVmpOHfQIDAQAB"
    private val transferLock = Mutex()
    private const val PAGE_SIZE = 30
    private val apk = Regex("""^Panda-TV-(\d{1,6}\.\d{1,6}\.\d{1,6})\.apk$""")
    private val releaseTag = Regex("[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}")
    private val assetDigest = Regex("sha256:([0-9a-f]{64})")

    fun compareVersions(left: String, right: String): Int {
        val a = left.split('.').map(String::toInt)
        val b = right.split('.').map(String::toInt)
        for (i in 0..2) if (a[i] != b[i]) return a[i].compareTo(b[i])
        return 0
    }

    internal fun signedRelease(text: String, spki: String = SIGNING_KEY): String {
        val envelope = Json.parseObject(text)
        val payload = envelope["payload"] as String
        val verifier = Signature.getInstance("SHA256withRSA")
        val key = KeyFactory.getInstance("RSA").generatePublic(X509EncodedKeySpec(Base64Codec.decode(spki)))
        verifier.initVerify(key)
        verifier.update("Panda Release v1\n$payload".toByteArray())
        check(verifier.verify(Base64Codec.decode(envelope["signature"] as String)))
        val release = Json.parseObject(payload)
        check(release["html_url"] == "$REPOSITORY/releases/tag/${release["tag_name"]}")
        return "[$payload]"
    }

    fun latest(): TvRelease? = latestManifest { source ->
        val (text, url) = PublicNetwork.getText(source, connectTimeoutMs = 2000,
            readTimeoutMs = 2400, limitBytes = 32768)
        check(url.startsWith("https://"))
        latest { signedRelease(text) }?.takeIf { it.asset != null }
    } ?: latest(::releasePage)

    internal fun latestManifest(read: (String) -> TvRelease?): TvRelease? {
        val executor = Executors.newFixedThreadPool(3)
        val results = ExecutorCompletionService<TvRelease?>(executor)
        val path = "$REPOSITORY/releases/latest/download/latest.json?t=${System.currentTimeMillis() / 300000}"
        try {
            val sources = listOf(downloadPrefixes[0], downloadPrefixes[3], "")
            for (prefix in sources) {
                results.submit {
                    try { read(prefix + path) } catch (_: Exception) { null }
                }
            }
            val until = System.nanoTime() + 3_200_000_000L
            var best: TvRelease? = null
            for (ignored in sources) {
                val result = results.poll(until - System.nanoTime(), TimeUnit.NANOSECONDS) ?: break
                val found = result.get() ?: continue
                if (best == null || compareVersions(found.version, best.version) > 0) best = found
            }
            return best
        } finally { executor.shutdownNow() }
    }

    private fun releasePage(page: Int): String {
        var lastErr: Exception? = null
        var result: String? = null
        for (attempt in 0..1) {
            try {
                val (text, finalUrl) = PublicNetwork.getText("$RELEASES?per_page=$PAGE_SIZE&page=$page",
                    headers = mapOf("Accept" to "application/vnd.github+json"),
                    connectTimeoutMs = 8000, readTimeoutMs = 10000, limitBytes = 2 * 1024 * 1024)
                check(PublicNetwork.originOf(URI(finalUrl)) == "https://api.github.com")
                result = text
                break
            } catch (e: Exception) {
                lastErr = e
                if (attempt == 0) Thread.sleep(300)
            }
        }
        return result ?: throw (lastErr ?: IOException("检查更新失败"))
    }

    internal fun updateSummary(body: String?): String? {
        if (body == null) return null
        val marker = "<!-- panda-updates-v1 "
        val start = body.lastIndexOf(marker)
        val text = if (start >= 0) {
            val end = body.indexOf(" -->", start)
            if (end < 0) return null
            val notes = runCatching { Json.parseObject(body.substring(start + marker.length, end)) }.getOrNull()
            (notes?.get("tv") ?: notes?.get("common")) as? String
        } else {
            body.lineSequence().map { it.trimStart(' ', '#', '*', '-').trim() }
                .firstOrNull { it.isNotEmpty() && !it.startsWith("What's Changed", true) &&
                    !it.startsWith("Full Changelog", true) && !it.startsWith("New Contributors", true) &&
                    !it.startsWith("https:", true) && !it.startsWith("http:", true) && !it.startsWith("<!--") }
        }?.trim()?.replace(Regex("\\s+"), " ")?.takeIf { it.isNotEmpty() } ?: return null
        return if (text.codePointCount(0, text.length) <= 40) text else text.substring(0, text.offsetByCodePoints(0, 39)) + "…"
    }

    fun latest(readPage: (Int) -> String): TvRelease? {
        var page = 1
        var latest: TvRelease? = null
        do {
            val releases = Json.parse(readPage(page)) as? List<*> ?: error("更新数据格式无效")
            for (value in releases) {
                val release = Json.row(value)
                if (release["draft"] != false || release["prerelease"] != false) continue
                val url = (release["html_url"] as? String)?.takeIf { it.startsWith("$REPOSITORY/releases/tag/") } ?: continue
                for (asset in Json.list(release["assets"]).map(Json::row)) {
                    if (asset["state"] != "uploaded") continue
                    val size = (asset["size"] as? Number)?.toLong()?.takeIf { it > 0L } ?: continue
                    val name = asset["name"] as? String ?: continue
                    val version = apk.matchEntire(name)?.groupValues?.get(1) ?: continue
                    if (latest != null && compareVersions(version, latest.version) <= 0) continue
                    val tag = (release["tag_name"] as? String)?.takeIf(releaseTag::matches)
                    val sha256 = (asset["digest"] as? String)?.let { assetDigest.matchEntire(it)?.groupValues?.get(1) }
                    val downloadUrl = tag?.let { "$REPOSITORY/releases/download/$it/$name" }
                    val download = if (downloadUrl != null && sha256 != null && downloadUrl == asset["browser_download_url"]) {
                        TvUpdateAsset(name, downloadUrl, size, sha256)
                    } else null
                    latest = TvRelease(version, url, download, updateSummary(release["body"] as? String))
                }
            }
            page++
        } while (releases.size == PAGE_SIZE)
        return latest
    }

    fun verifyFile(file: File, asset: TvUpdateAsset) = UpdateTransfer.verified(file, asset.size, asset.sha256)

    fun cleanupCache(directory: File, keepName: String? = null, keepPart: String? = null) {
        for (entry in directory.listFiles().orEmpty()) {
            val name = entry.name
            if (name != keepName && name != keepPart && (apk.matches(name) || name.startsWith("panda-update-"))) entry.delete()
        }
    }

    suspend fun discard(asset: TvUpdateAsset, directory: File) = transferLock.withLock {
        UpdateTransfer.partial(directory, asset.sha256).delete()
    }

    suspend fun download(
        asset: TvUpdateAsset,
        directory: File,
        preferred: Int = -1,
        progress: (TransferProgress) -> Unit = {},
        open: ((String) -> PublicResponse)? = null,
    ): File = transferLock.withLock {
        val cancellation = currentCoroutineContext()
        if (!directory.isDirectory && !directory.mkdirs()) throw IOException("无法创建更新缓存")
        cleanupCache(directory, asset.name, UpdateTransfer.partial(directory, asset.sha256).name)
        UpdateTransfer.download(
            asset.url, asset.size, asset.sha256, File(directory, asset.name), downloadPrefixes, preferred,
            open = { url, range, probe ->
                val headers = if (range == null) emptyMap() else mapOf("Range" to range)
                val response = open?.invoke(url) ?: PublicNetwork.openPublic(url, headers = headers,
                    connectTimeoutMs = if (probe) 2000 else 5500, readTimeoutMs = if (probe) 2400 else 8500)
                UpdateStream(response.statusCode, response.finalUrl, response.contentLength, response.stream,
                    response::close, response.contentRange)
            },
            checkActive = { cancellation.ensureActive() }, progress = progress,
        )
    }
}
