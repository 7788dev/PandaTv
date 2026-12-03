package app.panda.mobile

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets

class LocalProxyServerTest {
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
    fun persistsStorageAtomicallyAndRejectsInvalidKeys() {
        val payload = "{\"favorites\":[\"db-1292052\"]}"
        val (putCode, _) = request("PUT", "/__panda/storage/user-state", testKey, payload)
        assertEquals(204, putCode)

        val (getCode, getBody) = request("GET", "/__panda/storage/user-state", testKey)
        assertEquals(200, getCode)
        assertEquals(payload, getBody)

        val (badCode, _) = request("GET", "/__panda/storage/..%2Fescape", testKey)
        assertEquals(400, badCode)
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
}
