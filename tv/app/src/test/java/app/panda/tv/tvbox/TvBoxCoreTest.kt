package app.panda.tv.tvbox

import okio.ByteString.Companion.encodeUtf8
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayInputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import javax.crypto.Cipher
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

class TvBoxCoreTest {
    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun `parses wex and facat style single-repo configs with comments, trailing commas, and spider md5`() {
        val raw = """
            // TVBox sample config
            {
              "spider": "https://img.example.com/spider.png;md5;3f9b9cac793a3e9b818131c8a7208800",
              "wallpaper": "https://wall.example.com/",
              "danmaku": "http://127.0.0.1:9978/proxy?do=danmaku&name={name}",
              "headers": [
                {"host": "cdn.example.com", "header": {"User-Agent": "okhttp/Mod-1.5"}}
              ],
              "sites": [
                {
                  "key": "Wexconfig",
                  "name": "配置中心",
                  "type": 3,
                  "api": "csp_PanConfigGuard",
                  "searchable": 0
                },
                {
                  "key": "csp_Duopan",
                  "name": "蜡笔影视",
                  "type": 3,
                  "api": "csp_Duopan",
                  "ext": {"site_urls": ["http://example.fun"]},
                },
                {
                  "key": "cms_local",
                  "name": "资源站",
                  "type": 1,
                  "api": "./api.php/provide/vod",
                  "searchable": 1,
                },
              ],
            }
        """.trimIndent()

        val parsed = TvBoxConfigParser.parse(raw.toByteArray(Charsets.UTF_8), "https://6296.kstore.vip/facat.json")
        assertTrue(parsed is ParsedTvBoxPayload.SingleConfig)
        val cfg = (parsed as ParsedTvBoxPayload.SingleConfig).config
        assertEquals("https://img.example.com/spider.png", cfg.spider)
        assertEquals("3f9b9cac793a3e9b818131c8a7208800", cfg.spiderMd5)
        assertEquals(3, cfg.sites.size)
        assertFalse(cfg.sites[0].searchable)
        assertTrue(cfg.sites[1].ext.contains("example.fun"))
        assertEquals("https://6296.kstore.vip/api.php/provide/vod", cfg.sites[2].api)
        assertEquals(1, cfg.hostHeaders.size)
        assertEquals("okhttp/Mod-1.5", cfg.hostHeaders[0].headers["User-Agent"])
    }

    @Test
    fun `parses multi-repo urls, polyglot base64, and TVBox AES hex formats`() {
        val multiJson = """{"urls":[{"name":"肥猫","url":"https://6296.kstore.vip/facat.json"},{"name":"王二小","url":"./wex.json"}]}"""
        val polyglot = ("PNGFAKEHEADER**" + multiJson.encodeUtf8().base64()).toByteArray(Charsets.UTF_8)
        val parsedMulti = TvBoxConfigParser.parse(polyglot, "https://d.kstore.dev/download/9280/repo.json")
        assertTrue(parsedMulti is ParsedTvBoxPayload.MultiRepo)
        val routes = (parsedMulti as ParsedTvBoxPayload.MultiRepo).subRoutes
        assertEquals(2, routes.size)
        assertEquals("肥猫", routes[0].name)
        assertEquals("https://d.kstore.dev/download/9280/wex.json", routes[1].url)

        // AES-128-CBC hex TVBox encryption round-trip
        val plain = """{"sites":[{"key":"aes_site","name":"加密线路","type":1,"api":"https://a.example.com/vod"}]}"""
        val keyRaw = "pandakey"
        val ivRaw = "1700000000000" // 13 chars = 26 hex chars
        val cipher = Cipher.getInstance("AES/CBC/PKCS5Padding")
        cipher.init(
            Cipher.ENCRYPT_MODE,
            SecretKeySpec(keyRaw.padEnd(16, '0').toByteArray(Charsets.UTF_8), "AES"),
            IvParameterSpec(ivRaw.padEnd(16, '0').toByteArray(Charsets.UTF_8)),
        )
        val encHex = cipher.doFinal(plain.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
        val keyHex = keyRaw.toByteArray(Charsets.UTF_8).joinToString("") { "%02x".format(it) }
        val ivHex = ivRaw.toByteArray(Charsets.UTF_8).joinToString("") { "%02x".format(it) }
        val tvboxHex = "2423${keyHex}2324${encHex}${ivHex}"
        val decrypted = TvBoxConfigParser.parse(tvboxHex.toByteArray(Charsets.UTF_8), "https://enc.example.com/c.json")
        assertTrue(decrypted is ParsedTvBoxPayload.SingleConfig)
        assertEquals("aes_site", (decrypted as ParsedTvBoxPayload.SingleConfig).config.sites.single().key)
    }

    @Test
    fun `parses MacCMS XML, play lines, and polyglot spider ZIP offset`() {
        val xml = """
            <rss><class><ty id="1">电影</ty><ty id="2">剧集</ty></class>
            <list><video><id>42</id><name><![CDATA[三体]]></name><year>2023</year>
            <dl><dd flag="线路A"><![CDATA[第1集${'$'}https://a.com/1.m3u8#第2集${'$'}https://a.com/2.m3u8]]></dd></dl>
            </video></list></rss>
        """.trimIndent()
        val parsed = TvBoxSpiderRuntime.parseXmlVodPayload(xml, "xml_site")
        assertEquals(2, parsed.categories.size)
        assertEquals(1, parsed.items.size)
        val lines = TvBoxSpiderRuntime.parsePlayLines(parsed.items[0].playFrom, parsed.items[0].playUrl)
        assertEquals(1, lines.size)
        assertEquals("线路A", lines[0].flag)
        assertEquals(2, lines[0].episodes.size)
        assertEquals("https://a.com/2.m3u8", lines[0].episodes[1].url)

        val prefixed = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x50, 0x4B, 0x03, 0x04, 0x14, 0x00)
        val extracted = TvBoxSpiderRuntime.extractZipPayload(prefixed)
        assertEquals(6, extracted.size)
        assertEquals(0x50.toByte(), extracted[0])
        assertEquals(0x4B.toByte(), extracted[1])
    }

    @Test
    fun `persists TVBox routes and mirrors cloud drive credentials into spider files`() {
        val routeFile = File(tempFolder.root, "tvbox-routes.json")
        val store = TvBoxStore(routeFile)
        val r1 = store.upsertRoute(
            name = "王二小",
            url = "https://d.kstore.dev/download/9280/wex.json",
            siteCount = 95,
        )
        val r2 = store.upsertRoute(
            name = "多仓测试",
            url = "https://repo.example.com/multi.json",
            isMultiRepo = true,
            subRoutes = listOf(
                TvBoxSubRoute("肥猫", "https://6296.kstore.vip/facat.json"),
                TvBoxSubRoute("王二小", "https://d.kstore.dev/download/9280/wex.json"),
            ),
        )
        assertEquals(r2.id, store.get().activeRouteId)
        store.selectRoute(r2.id, "https://d.kstore.dev/download/9280/wex.json")
        store.selectSite("csp_Duopan")

        val reloaded = TvBoxStore(routeFile)
        assertEquals(2, reloaded.get().routes.size)
        assertEquals("https://d.kstore.dev/download/9280/wex.json", reloaded.get().activeRoute()?.effectiveUrl())
        assertEquals("csp_Duopan", reloaded.get().activeSiteKey)
        reloaded.deleteRoute(r2.id)
        assertEquals(r1.id, reloaded.get().activeRouteId)

        val syncDir = tempFolder.newFolder("spider-sync")
        val cloudFile = File(tempFolder.root, "cloud-drives.json")
        val cloudStore = CloudDriveStore(cloudFile, listOf(syncDir))
        cloudStore.save(CloudDriveProvider.QUARK, "__pus=abc123; __puus=xyz789", "测试用户")
        cloudStore.save(CloudDriveProvider.ALIPAN, "refresh-token-1234567890", "阿里用户")

        assertEquals("__pus=abc123; __puus=xyz789", File(syncDir, "TV/quark_cookie.txt").readText())
        assertEquals("refresh-token-1234567890", File(syncDir, "TV/token.txt").readText())
        assertTrue(File(syncDir, "TV/cloud_drives.json").readText().contains("refresh-token-1234567890"))

        val reloadedCloud = CloudDriveStore(cloudFile, listOf(syncDir))
        assertEquals("测试用户", reloadedCloud.get(CloudDriveProvider.QUARK)?.userName)
        reloadedCloud.remove(CloudDriveProvider.QUARK)
        assertNull(reloadedCloud.get(CloudDriveProvider.QUARK))
        assertFalse(File(syncDir, "TV/quark_cookie.txt").exists())
    }

    @Test
    fun `parses CloudDriveAuth CAS token and Alipan confirmed payload`() {
        val casRoot = mapOf("data" to mapOf("members" to mapOf("token" to "tok_quark_999")))
        assertEquals("tok_quark_999", CloudDriveAuth.parseCasToken(casRoot))

        val bizJson = """{"pds_login_result":{"refreshToken":"ali_rt_abcdef","nickName":"PandaUser"}}"""
        val pollRoot = mapOf(
            "content" to mapOf(
                "data" to mapOf(
                    "qrCodeStatus" to "CONFIRMED",
                    "bizExt" to bizJson.encodeUtf8().base64(),
                )
            )
        )
        val res = CloudDriveAuth.parseAlipanPollResponse(pollRoot)
        assertTrue(res is QrPollResult.Confirmed)
        val confirmed = res as QrPollResult.Confirmed
        assertEquals("ali_rt_abcdef", confirmed.credential)
        assertEquals("PandaUser", confirmed.userName)
    }

    @Test
    fun `LAN QR push server serves web console, route push, cloud save, and spider proxy`() {
        val routeStore = TvBoxStore(File(tempFolder.root, "lan-routes.json"))
        val cloudStore = CloudDriveStore(File(tempFolder.root, "lan-cloud.json"))
        val server = TvBoxLanServer(
            tvBoxStore = routeStore,
            cloudStore = cloudStore,
            onPushRoute = { name, url, rawJson ->
                routeStore.upsertRoute(name = name, url = url, rawJson = rawJson, siteCount = 40)
            },
            onCloudSaved = { provider, cred, user -> cloudStore.save(provider, cred, user) },
            onCloudDeleted = { provider -> cloudStore.remove(provider) },
            onProxyRequest = { params ->
                if (params["do"] == "ping") arrayOf(200, "text/plain", ByteArrayInputStream("pong".toByteArray()))
                else null
            },
        )
        val port = server.start(0)
        try {
            // 1. Web console HTML
            val html = httpGet("http://127.0.0.1:$port/")
            assertTrue(html.contains("Panda TV 扫码推送中心"))

            // 2. Push TVBox route
            val pushRes = httpPost(
                "http://127.0.0.1:$port/api/route/push",
                """{"name":"肥猫","url":"https://6296.kstore.vip/facat.json"}""",
            )
            assertTrue(pushRes.contains("\"ok\":true"))
            assertEquals("https://6296.kstore.vip/facat.json", routeStore.get().activeRoute()?.url)

            // 3. Push Cloud Drive cookie
            val cloudRes = httpPost(
                "http://127.0.0.1:$port/api/cloud/save",
                """{"provider":"quark","userName":"手机推送","credential":"__pus=hello_world_123"}""",
            )
            assertTrue(cloudRes.contains("\"ok\":true"))
            assertEquals("__pus=hello_world_123", cloudStore.get(CloudDriveProvider.QUARK)?.credential)

            // 4. Status endpoint masks credentials and returns routes
            val status = httpGet("http://127.0.0.1:$port/api/status")
            assertTrue(status.contains("facat.json"))
            assertFalse(status.contains("__pus=hello_world_123"))

            // 5. Local CatVod spider /proxy bridge
            val proxyOut = httpGet("http://127.0.0.1:$port/proxy?do=ping")
            assertEquals("pong", proxyOut)
            assertNotNull(server.pushUrl("cloud=quark"))
        } finally {
            server.stop()
        }
    }

    private fun httpGet(url: String): String {
        val conn = URL(url).openConnection() as HttpURLConnection
        conn.connectTimeout = 5000
        conn.readTimeout = 5000
        return conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
    }

    private fun httpPost(url: String, jsonBody: String): String {
        val conn = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput = true
            connectTimeout = 5000
            readTimeout = 5000
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
        }
        conn.outputStream.use { it.write(jsonBody.toByteArray(Charsets.UTF_8)) }
        return conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
    }
}
