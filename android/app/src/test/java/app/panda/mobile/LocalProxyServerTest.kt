package app.panda.mobile

import com.sun.net.httpserver.HttpServer
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class LocalProxyServerTest {
    @Test fun liveReloadPreservesSignedQueryAndForwardsOnlyDeliveryDirectives() {
        val base = "https://cdn.example.org/live?channel=tv%2B1&sig=a%2fb%3D+~&channel=2"
        val url = base.toHttpUrl()
        val local = mapOf("live" to "1", "public" to "1", "u" to "encoded", "a" to "agent")
        assertEquals(url, LocalProxyServer.liveReloadUrl(url, local))
        val first = LocalProxyServer.liveReloadUrl(url, local + mapOf("_HLS_msn" to "42", "_HLS_part" to "0", "_HLS_skip" to "v2"))
        assertEquals("$base&_HLS_msn=42&_HLS_part=0&_HLS_skip=v2", first.toString())
        val next = LocalProxyServer.liveReloadUrl(first, mapOf("_HLS_msn" to "43", "_HLS_skip" to "YES"))
        assertEquals("$base&_HLS_msn=43&_HLS_skip=YES", next.toString())
        assertEquals("$base&_HLS_skip=YES", LocalProxyServer.liveReloadUrl(first, mapOf("_HLS_skip" to "YES")).toString())
        assertEquals(url, LocalProxyServer.liveReloadUrl(url, mapOf("_HLS_part" to "1")))
        assertEquals(url, LocalProxyServer.liveReloadUrl(url, mapOf("_HLS_msn" to "1&other=2", "_HLS_skip" to "no")))
        assertEquals(url, LocalProxyServer.liveReloadUrl(url, mapOf("_HLS_msn" to "18446744073709551616", "_HLS_part" to "-1")))
    }

    @Test fun liveVariantsReloadAndSegmentsStayOnThePublicProxy() {
        val playlist = "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,URI=\"audio\"\n#EXT-X-STREAM-INF:BANDWIDTH=50000\n../variant\n" +
            "#EXT-X-MAP:URI=\"init.mp4\"\n#EXTINF:4,\nsegment.ts?seq=3"
        val prefix = "http://127.0.0.1:1234/__panda/seg/test?public=1"
        val lines = LocalProxyServer.rewriteLive(playlist, "https://cdn.example.org/hls/list".toHttpUrl(), prefix).lines()
        assertTrue(lines[1].contains("$prefix&live=1"))
        assertTrue(lines[3].startsWith("$prefix&live=1"))
        assertEquals("https://cdn.example.org/variant", LocalProxyServer.decodeBase64Url(lines[3].substringAfter("&u=")))
        assertTrue(lines[4].contains("$prefix&u="))
        assertTrue(lines[6].startsWith("$prefix&u="))
        assertEquals("https://cdn.example.org/hls/segment.ts?seq=3", LocalProxyServer.decodeBase64Url(lines[6].substringAfter("&u=")))
    }

    private lateinit var tempDir: File
    private lateinit var server: LocalProxyServer
    private val testKey = "panda-android-test-key-012345"

    @Before
    fun setUp() {
        tempDir = File(System.getProperty("java.io.tmpdir"), "panda-android-test-${System.nanoTime()}").apply {
            mkdirs()
        }
        val staticFiles = mapOf(
            "index.html" to "<!doctype html><title>Panda</title>".toByteArray(StandardCharsets.UTF_8),
            "resources/play-sources.json" to "{\"sources\":[]}".toByteArray(StandardCharsets.UTF_8),
        )
        server = LocalProxyServer(
            staticAssetProvider = { path -> staticFiles[path] },
            storageRoot = File(tempDir, "storage"),
            appVersion = "1.2.1",
            arch = "arm64-v8a",
            sessionKey = testKey,
        )
        server.start()
    }

    @After
    fun tearDown() {
        server.stop()
        tempDir.deleteRecursively()
    }

    @Test
    fun servesConfigAndStaticFilesAndBlocksTraversal() {
        val (cfgCode, cfgBody) = request("GET", "/__panda/config.json")
        assertEquals(200, cfgCode)
        assertTrue(cfgBody.contains("\"platform\":\"android\""))
        assertTrue(cfgBody.contains("\"version\":\"1.2.1\""))

        val (idxCode, idxBody) = request("GET", "/")
        assertEquals(200, idxCode)
        assertTrue(idxBody.contains("<title>Panda</title>"))

        val (badCode, _) = request("GET", "/../secret.txt")
        assertEquals(403, badCode)
    }

    @Test
    fun rejectsMissingAuthorizationHeader() {
        val (code, _) = request("GET", "/__panda/storage/user-state")
        assertEquals(401, code)
    }

    @Test
    fun publicRoutesRejectLocalNetworkDestinations() {
        val local = server.origin + "/index.html"
        val fetch = URL(server.origin + "/__panda/fetch").openConnection() as HttpURLConnection
        try {
            fetch.requestMethod = "POST"
            fetch.doOutput = true
            fetch.setRequestProperty("X-Panda-Token", testKey)
            fetch.outputStream.use { it.write("""{"url":"$local","publicOnly":true}""".toByteArray()) }
            assertEquals(200, fetch.responseCode)
            assertEquals("0", fetch.getHeaderField("X-Upstream-Status"))
        } finally {
            fetch.disconnect()
        }

        val encoded = Base64.getUrlEncoder().withoutPadding().encodeToString(local.toByteArray())
        assertEquals(502, request("GET", "/__panda/seg/$testKey?u=$encoded&public=1").first)
    }

    @Test
    fun publicRoutesAllowResolvedFakeIpWhileBlockingLiteralAndPrivateAddresses() {
        assertFalse(LocalProxyServer.isPublicRouteUrl("http://198.18.0.1/api".toHttpUrl()))
        assertFalse(LocalProxyServer.isPublicRouteUrl("http://127.0.0.1/api".toHttpUrl()))
        assertFalse(LocalProxyServer.isPublicRouteUrl("http://192.168.1.1/api".toHttpUrl()))
        assertTrue(LocalProxyServer.isPublicRouteUrl("https://cj.lzcaiji.com/api.php/provide/vod/".toHttpUrl()))

        assertFalse(LocalProxyServer.isIpLiteral("cj.lzcaiji.com"))
        assertTrue(LocalProxyServer.isIpLiteral("198.18.0.1"))
        assertTrue(LocalProxyServer.isIpLiteral("[2001:db8::1]"))

        val fakeIp = InetAddress.getByName("198.18.0.42")
        assertFalse(LocalProxyServer.isPublicAddress(fakeIp, allowFakeIp = false))
        assertTrue(LocalProxyServer.isPublicAddress(fakeIp, allowFakeIp = true))
        assertTrue(LocalProxyServer.isPublicAddress(InetAddress.getByName("198.19.255.254"), allowFakeIp = true))
        assertFalse(LocalProxyServer.isPublicAddress(InetAddress.getByName("2001:2::1"), allowFakeIp = false))
        assertTrue(LocalProxyServer.isPublicAddress(InetAddress.getByName("2001:2::1"), allowFakeIp = true))

        for (blocked in listOf("127.0.0.1", "10.0.0.1", "172.16.0.1", "192.168.1.1", "169.254.1.1", "100.64.0.1", "::1", "fc00::1", "fe80::1", "64:ff9b::127.0.0.1", "64:ff9b::192.168.1.1")) {
            assertFalse("expected $blocked to stay blocked", LocalProxyServer.isPublicAddress(InetAddress.getByName(blocked), allowFakeIp = true))
        }
        assertTrue(LocalProxyServer.isPublicAddress(InetAddress.getByName("223.5.5.5"), allowFakeIp = false))
        assertTrue(LocalProxyServer.isPublicAddress(InetAddress.getByName("64:ff9b::223.5.5.5"), allowFakeIp = false))

        // Public POST requests (e.g. TVBox JS spiders) are allowed past method validation, while PUT/DELETE stay rejected.
        val local = server.origin + "/index.html"
        val postLocal = URL(server.origin + "/__panda/fetch").openConnection() as HttpURLConnection
        try {
            postLocal.requestMethod = "POST"
            postLocal.doOutput = true
            postLocal.setRequestProperty("X-Panda-Token", testKey)
            postLocal.outputStream.use { it.write("""{"url":"$local","method":"POST","body":"a=1","publicOnly":true}""".toByteArray()) }
            assertEquals(200, postLocal.responseCode)
            assertEquals("0", postLocal.getHeaderField("X-Upstream-Status"))
        } finally {
            postLocal.disconnect()
        }

        val deletePublic = URL(server.origin + "/__panda/fetch").openConnection() as HttpURLConnection
        try {
            deletePublic.requestMethod = "POST"
            deletePublic.doOutput = true
            deletePublic.setRequestProperty("X-Panda-Token", testKey)
            deletePublic.outputStream.use { it.write("""{"url":"https://cj.lzcaiji.com/","method":"DELETE","publicOnly":true}""".toByteArray()) }
            assertEquals(400, deletePublic.responseCode)
        } finally {
            deletePublic.disconnect()
        }
    }

    @Test
    fun mediaRelayPreservesPluginCredentialsAndFiltersApplicationHeaders() {
        val upstream = ServerSocket(0, 1, InetAddress.getLoopbackAddress())
        var captured = ""
        val worker = Thread {
            upstream.accept().use { socket ->
                val reader = socket.getInputStream().bufferedReader(StandardCharsets.US_ASCII)
                val lines = mutableListOf<String>()
                while (true) {
                    val line = reader.readLine() ?: break
                    if (line.isEmpty()) break
                    lines += line
                }
                captured = lines.joinToString("\n").lowercase()
                socket.getOutputStream().write("HTTP/1.1 200 OK\r\nContent-Type: video/mp2t\r\nContent-Length: 3\r\nConnection: close\r\n\r\nts!".toByteArray())
            }
        }.apply { isDaemon = true; start() }
        fun encoded(text: String) = Base64.getUrlEncoder().withoutPadding().encodeToString(text.toByteArray())
        val url = encoded("http://127.0.0.1:${upstream.localPort}/segment.ts")
        val headers = encoded("""{"Cookie":"session=1","Authorization":"Bearer source-token","Origin":"https://source.example.org","X-Video-Token":"video-token","X-Panda-Token":"private","Connection":"private"}""")
        try {
            assertEquals(200 to "ts!", request("GET", "/__panda/seg/$testKey?u=$url&h=$headers"))
            worker.join(1000)
            assertTrue(captured.contains("cookie: session=1"))
            assertTrue(captured.contains("authorization: bearer source-token"))
            assertTrue(captured.contains("origin: https://source.example.org"))
            assertTrue(captured.contains("x-video-token: video-token"))
            assertTrue(!captured.contains("x-panda-token") && !captured.contains("connection: private"))
        } finally { upstream.close() }
    }

    @Test
    fun persistsStorageAtomicallyAndRejectsInvalidKeys() {
        val path = "/__panda/storage/user-state"
        assertEquals(404, request("GET", path, testKey).first)
        val payload = "{\"favorites\":[\"db-1292052\"]}"
        val (putCode, _) = request("PUT", path, testKey, payload)
        assertEquals(204, putCode)

        val (getCode, getBody) = request("GET", path, testKey)
        assertEquals(200, getCode)
        assertEquals(payload, getBody)

        val replacement = "{\"favorites\":[]}"
        assertEquals(204, request("PUT", path, testKey, replacement).first)
        assertEquals(200 to replacement, request("GET", path, testKey))

        val (badCode, _) = request("GET", "/__panda/storage/..%2Fescape", testKey)
        assertEquals(400, badCode)
    }

    @Test
    fun reportsStorageFailuresAndCleansTemporaryFile() {
        val path = "/__panda/storage/user-state"
        val target = File(tempDir, "storage/user-state.json").apply { mkdirs() }
        val marker = File(target, "marker").apply { writeText("preserved") }
        assertEquals(500, request("GET", path, testKey).first)
        assertEquals(500, request("PUT", path, testKey, "{}").first)
        assertEquals("preserved", marker.readText())
        assertEquals(listOf(target.name), target.parentFile!!.list()!!.toList())
    }

    @Test
    fun rejectsOversizedAndIncompleteBodiesWithoutWritingStorage() {
        val path = "/__panda/storage/user-state"
        val original = "{\"favorites\":[\"keep\"]}"
        assertEquals(204, request("PUT", path, testKey, original).first)

        assertEquals(413, rawRequest(storagePutHead(path, 8L * 1024 * 1024 + 1)).first)
        assertEquals(413, rawRequest(storagePutHead(path, Long.MAX_VALUE)).first)
        assertEquals(200 to original, request("GET", path, testKey))

        val partial = "{\"favorites\":[".toByteArray(StandardCharsets.UTF_8)
        assertEquals(400, rawRequest(storagePutHead(path, partial.size + 16L), partial).first)
        assertEquals(200 to original, request("GET", path, testKey))

        val missingPath = "/__panda/storage/drpy-routes"
        assertEquals(400, rawRequest(storagePutHead(missingPath, 64L), "{}".toByteArray()).first)
        assertEquals(404, request("GET", missingPath, testKey).first)
        assertEquals(listOf("user-state.json"), File(tempDir, "storage").list()!!.toList())
    }

    @Test
    fun acceptsStorageBodyAtLoopbackLimit() {
        val path = "/__panda/storage/large-config"
        val body = ByteArray(8 * 1024 * 1024) { 'x'.code.toByte() }
        assertEquals(204, rawRequest(storagePutHead(path, body.size.toLong()), body).first)
        assertEquals(body.size.toLong(), File(tempDir, "storage/large-config.json").length())
    }

    @Test
    fun registersAndServesHlsPlaylistsWithCors() {
        val m3u8 = "#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:4.0,\nhttp://127.0.0.1/seg.ts\n#EXT-X-ENDLIST\n"
        val (postCode, postBody) = request("POST", "/__panda/playlist", testKey, m3u8)
        assertEquals(200, postCode)
        val id = Regex("\"id\":\"([^\"]+)\"").find(postBody)?.groupValues?.get(1)
        assertNotNull(id)

        val conn = URL("${server.origin}/__panda/playlist/$testKey/$id.m3u8").openConnection() as HttpURLConnection
        conn.requestMethod = "GET"
        assertEquals(200, conn.responseCode)
        assertEquals("*", conn.getHeaderField("Access-Control-Allow-Origin"))
        val served = conn.inputStream.bufferedReader(StandardCharsets.UTF_8).readText()
        assertEquals(m3u8, served)
        conn.disconnect()
    }

    @Test
    fun decodesBase64UrlAndBrotliPayload() {
        val decoded = LocalProxyServer.decodeBase64Url("aHR0cHM6Ly9tb3ZpZS5kb3ViYW4uY29tLw")
        assertEquals("https://movie.douban.com/", decoded)

        // Valid Brotli-compressed UTF-8 "Hello Panda!"
        val sampleBr = byteArrayOf(0x8b.toByte(), 0x05, 0x80.toByte(), 0x48, 0x65, 0x6c, 0x6c, 0x6f, 0x20, 0x50, 0x61, 0x6e, 0x64, 0x61, 0x21, 0x03)
        val out = LocalProxyServer.decompressBrotli(sampleBr)
        assertNotNull(out)
        assertEquals("Hello Panda!", String(out!!, StandardCharsets.UTF_8))
    }

    private fun segment(upstream: HttpServer, path: String = "video.mp4", format: String = ""): HttpURLConnection {
        val url = "http://127.0.0.1:${upstream.address.port}/$path"
        val encoded = Base64.getUrlEncoder().withoutPadding().encodeToString(url.toByteArray())
        return (URL("${server.origin}/__panda/seg/$testKey?u=$encoded$format").openConnection() as HttpURLConnection).apply {
            readTimeout = 3000
        }
    }

    @Test
    fun correctsMislabelledMp4WithoutRelabellingSegmentsOrErrors() {
        val upstream = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        upstream.createContext("/") { exchange ->
            exchange.use {
                val path = it.requestURI.path
                it.responseHeaders.set("Content-Type", if (path == "/file") "application/octet-stream" else "image/jpeg; charset=utf-8")
                it.sendResponseHeaders(if (path == "/missing") 404 else 200, 10)
                it.responseBody.write("0123456789".toByteArray())
            }
        }
        upstream.start()
        try {
            for (path in listOf("file", "clip", "missing", "segment")) {
                val client = segment(upstream, path, if (path == "segment") "" else "&format=mp4")
                try {
                    client.setRequestProperty("Range", "bytes=4-7")
                    assertEquals(if (path == "missing") 404 else 206, client.responseCode)
                    assertEquals(if (path == "clip" || path == "file") "video/mp4" else "image/jpeg",
                        client.contentType.substringBefore(';'))
                    if (path != "missing") assertEquals("4567", client.inputStream.bufferedReader().use { it.readText() })
                } finally { client.disconnect() }
            }
        } finally { upstream.stop(0) }
    }

    @Test
    fun mp4HeadUsesGetOnlyMediaAndReportsFileOrRangeLength() {
        val upstream = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        upstream.createContext("/") { exchange ->
            exchange.use {
                val range = it.requestHeaders.getFirst("Range")
                if (it.requestMethod != "GET" || range !in listOf("bytes=0-0", "bytes=7-9")) {
                    it.sendResponseHeaders(405, -1)
                    return@use
                }
                it.responseHeaders.set("Content-Type", "application/octet-stream")
                it.responseHeaders.set("Content-Range", "bytes ${range.substringAfter('=')}/5043210987")
                it.sendResponseHeaders(206, 0)
                it.responseBody.write(if (range == "bytes=0-0") byteArrayOf(0) else "789".toByteArray())
            }
        }
        upstream.start()
        try {
            for (range in listOf(null, "bytes=7-9")) {
                val client = segment(upstream, format = "&format=mp4")
                try {
                    client.requestMethod = "HEAD"
                    if (range != null) client.setRequestProperty("Range", range)
                    assertEquals(if (range == null) 200 else 206, client.responseCode)
                    assertEquals(if (range == null) "5043210987" else "3", client.getHeaderField("Content-Length"))
                    assertEquals(if (range == null) null else "bytes 7-9/5043210987", client.getHeaderField("Content-Range"))
                    assertEquals("video/mp4", client.contentType)
                    assertEquals(-1, client.inputStream.use { it.read() })
                } finally { client.disconnect() }
            }
        } finally { upstream.stop(0) }
    }

    @Test
    fun servesOpenSuffixClippedAndUnsatisfiableRangesWhenOriginIgnoresSeek() {
        val upstream = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        upstream.createContext("/") { exchange ->
            exchange.use {
                it.responseHeaders.set("Content-Type", "video/mp4")
                it.responseHeaders.set("Content-Length", "10")
                if (it.requestMethod == "HEAD") it.sendResponseHeaders(200, -1)
                else {
                    it.sendResponseHeaders(200, 10)
                    it.responseBody.write("0123456789".toByteArray())
                }
            }
        }
        upstream.start()
        try {
            for ((range, expected, bytes) in listOf(
                Triple("6-", "6-9", "6789"), Triple("-3", "7-9", "789"),
                Triple("8-999", "8-9", "89"), Triple("-100", "0-9", "0123456789"),
                Triple("10-", "*", ""), Triple("11-15", "*", ""),
            )) {
                for (method in listOf("GET", "HEAD")) {
                    val client = segment(upstream)
                    try {
                        client.requestMethod = method
                        client.setRequestProperty("Range", "bytes=$range")
                        assertEquals(range, if (bytes.isEmpty()) 416 else 206, client.responseCode)
                        assertEquals("bytes $expected/10", client.getHeaderField("Content-Range"))
                        assertEquals(bytes.length, client.contentLength)
                        if (method == "GET" && bytes.isNotEmpty()) {
                            assertEquals(bytes, client.inputStream.bufferedReader().use { it.readText() })
                        }
                    } finally {
                        client.disconnect()
                    }
                }
            }
        } finally {
            upstream.stop(0)
        }
    }

    @Test
    fun chunkedMediaStartsBeforeTheOriginFinishes() {
        val upstream = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val finish = CountDownLatch(1)
        upstream.createContext("/") { exchange ->
            exchange.use {
                it.sendResponseHeaders(200, 0)
                it.responseBody.write(42)
                it.responseBody.flush()
                finish.await(10, TimeUnit.SECONDS)
                it.responseBody.write(43)
            }
        }
        upstream.start()
        val client = segment(upstream)
        try {
            client.inputStream.use {
                assertEquals(42, it.read())
                finish.countDown()
                assertEquals(43, it.read())
                assertEquals(-1, it.read())
            }
        } finally {
            finish.countDown()
            client.disconnect()
            upstream.stop(0)
        }
    }

    /** A player that seeks or switches sources closes its socket mid-response. Writing must never escape as an exception. */
    @Test
    fun responseWritersTolerateDisconnectedPlayer() {
        val broken = object : OutputStream() {
            override fun write(b: Int) {
                throw IOException("Broken pipe")
            }

            override fun write(b: ByteArray, off: Int, len: Int) {
                throw IOException("Broken pipe")
            }
        }
        val writeResponse = LocalProxyServer::class.java.getDeclaredMethod(
            "writeResponse",
            OutputStream::class.java,
            Int::class.javaPrimitiveType,
            Map::class.java,
            ByteArray::class.java,
        )
        writeResponse.isAccessible = true
        writeResponse.invoke(server, broken, 200, mapOf("Content-Type" to "text/plain"), "ok".toByteArray())

        val writeStreaming = LocalProxyServer::class.java.getDeclaredMethod(
            "writeStreamingResponse",
            OutputStream::class.java,
            Int::class.javaPrimitiveType,
            Map::class.java,
            Long::class.javaPrimitiveType,
            java.io.InputStream::class.java,
            Long::class.javaPrimitiveType,
        )
        writeStreaming.isAccessible = true
        writeStreaming.invoke(
            server,
            broken,
            200,
            mapOf("Content-Type" to "video/mp2t"),
            1024L,
            ByteArrayInputStream(ByteArray(1024)),
            0L,
        )
    }

    /** Aborting an in-flight segment request must leave the proxy able to answer the next request. */
    @Test
    fun survivesClientAbortDuringSegmentStreaming() {
        val upstream = ServerSocket(0, 1, InetAddress.getLoopbackAddress())
        val upstreamThread = Thread {
            try {
                upstream.accept().use { peer ->
                    val input = peer.getInputStream()
                    val buffer = ByteArray(4096)
                    input.read(buffer)
                    val head = "HTTP/1.1 200 OK\r\nContent-Type: video/mp2t\r\nContent-Length: 8388608\r\n\r\n"
                    val out = peer.getOutputStream()
                    out.write(head.toByteArray(StandardCharsets.US_ASCII))
                    repeat(64) {
                        out.write(ByteArray(64 * 1024))
                        out.flush()
                        Thread.sleep(15)
                    }
                }
            } catch (_: Exception) {
                // The proxy or test client aborted the transfer.
            }
        }.apply {
            isDaemon = true
            start()
        }

        val upstreamUrl = "http://127.0.0.1:${upstream.localPort}/segment.ts"
        val encoded = Base64.getUrlEncoder().withoutPadding().encodeToString(upstreamUrl.toByteArray(StandardCharsets.UTF_8))
        val client = Socket(InetAddress.getLoopbackAddress(), server.port)
        client.use { socket ->
            val request = "GET /__panda/seg/$testKey?u=$encoded HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\n\r\n"
            socket.getOutputStream().write(request.toByteArray(StandardCharsets.US_ASCII))
            socket.getOutputStream().flush()
            val buffer = ByteArray(256)
            socket.getInputStream().read(buffer)
        }
        // Force an RST so the proxy's next socket write fails, as it does when a player seeks.
        client.close()
        Thread.sleep(120)

        val (code, body) = request("GET", "/__panda/config.json")
        assertEquals(200, code)
        assertTrue(body.contains("\"platform\":\"android\""))
        upstream.close()
        upstreamThread.interrupt()
    }

    @Test
    fun servesWasmWithApplicationWasmMimeType() {
        assertEquals("application/wasm", LocalProxyServer.mimeType("wasm"))
    }

    private fun request(method: String, path: String, token: String? = null, body: String? = null): Pair<Int, String> {
        val conn = URL("${server.origin}$path").openConnection() as HttpURLConnection
        conn.requestMethod = method
        if (token != null) conn.setRequestProperty("X-Panda-Token", token)
        if (body != null) {
            conn.doOutput = true
            conn.outputStream.use { it.write(body.toByteArray(StandardCharsets.UTF_8)) }
        }
        val code = conn.responseCode
        val stream = if (code >= 400) conn.errorStream else conn.inputStream
        val text = stream?.bufferedReader(StandardCharsets.UTF_8)?.readText() ?: ""
        conn.disconnect()
        return code to text
    }

    private fun storagePutHead(path: String, contentLength: Long): String =
        "PUT $path HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nX-Panda-Token: $testKey\r\n" +
            "Content-Type: application/json; charset=utf-8\r\nContent-Length: $contentLength\r\n\r\n"

    private fun rawRequest(head: String, body: ByteArray = ByteArray(0)): Pair<Int, String> {
        Socket(InetAddress.getLoopbackAddress(), server.port).use { socket ->
            socket.soTimeout = 20_000
            val output = socket.getOutputStream()
            output.write(head.toByteArray(StandardCharsets.US_ASCII))
            if (body.isNotEmpty()) output.write(body)
            output.flush()
            try {
                socket.shutdownOutput()
            } catch (_: IOException) {
            }
            val response = socket.getInputStream().bufferedReader(StandardCharsets.UTF_8).readText()
            val statusLine = response.substringBefore("\r\n").trim()
            val code = statusLine.split(' ').getOrNull(1)?.toIntOrNull() ?: error("Invalid HTTP response: $statusLine")
            return code to response.substringAfter("\r\n\r\n", "")
        }
    }
}
