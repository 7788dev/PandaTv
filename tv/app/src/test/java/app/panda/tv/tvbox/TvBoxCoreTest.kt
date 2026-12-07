package app.panda.tv.tvbox

import app.panda.tv.model.MediaItem
import app.panda.tv.model.MediaType
import app.panda.tv.playback.CatalogueFetcher
import app.panda.tv.playback.PlaySource
import app.panda.tv.playback.PlaybackMatchers
import app.panda.tv.playback.PlaybackService
import app.panda.tv.playback.SourceRules
import app.panda.tv.playback.WarmMediaCache
import kotlinx.coroutines.runBlocking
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
    fun `persists TVBox routes and shares cloud files only for the approved plugin`() {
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

        reloaded.useBuiltIn()
        assertNull(reloaded.get().activeRouteId)
        assertNull(reloaded.get().activeRoute())
        val afterBuiltIn = TvBoxStore(routeFile)
        assertNull(afterBuiltIn.get().activeRouteId)
        assertNull(afterBuiltIn.get().activeRoute())
        assertEquals(1, afterBuiltIn.get().routes.size)

        val syncDir = tempFolder.newFolder("spider-sync")
        val cloudFile = File(tempFolder.root, "cloud-drives.json")
        val cloudStore = CloudDriveStore(cloudFile)
        cloudStore.save(CloudDriveProvider.QUARK, "__pus=abc123; __puus=xyz789", "测试用户")
        cloudStore.save(CloudDriveProvider.ALIPAN, "refresh-token-1234567890", "阿里用户")

        assertTrue(syncDir.list().orEmpty().isEmpty())
        SpiderCloudFiles.sync(syncDir, cloudStore.all())
        assertEquals("__pus=abc123; __puus=xyz789", File(syncDir, "TV/quark_cookie.txt").readText())
        assertEquals("__pus=abc123; __puus=xyz789", File(syncDir, ".quark").readText())
        assertEquals("__pus=abc123; __puus=xyz789", File(syncDir, "TV/.quark").readText())
        assertEquals("refresh-token-1234567890", File(syncDir, "TV/token.txt").readText())
        assertEquals("refresh-token-1234567890", File(syncDir, ".aliyun").readText())
        assertTrue(File(syncDir, "TV/cloud_drives.json").readText().contains("refresh-token-1234567890"))
        val secondPlugin = tempFolder.newFolder("second-plugin")
        SpiderCloudFiles.sync(secondPlugin, emptyMap())
        assertTrue(secondPlugin.list().orEmpty().isEmpty())
        val reloadedCloud = CloudDriveStore(cloudFile)
        assertEquals("测试用户", reloadedCloud.get(CloudDriveProvider.QUARK)?.userName)
        reloadedCloud.remove(CloudDriveProvider.QUARK)
        SpiderCloudFiles.sync(syncDir, reloadedCloud.all())
        assertNull(reloadedCloud.get(CloudDriveProvider.QUARK))
        assertFalse(File(syncDir, "TV/quark_cookie.txt").exists())
        assertFalse(File(syncDir, ".quark").exists())
        assertFalse(File(syncDir, "TV/.quark").exists())
        SpiderCloudFiles.sync(syncDir, emptyMap())
        assertFalse(File(syncDir, "TV/token.txt").exists())
        assertFalse(File(syncDir, "TV/cloud_drives.json").exists())
        assertNotNull(reloadedCloud.get(CloudDriveProvider.ALIPAN))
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
    fun `paired LAN console manages routes and cloud settings while the player proxy remains local`() {
        val routeStore = TvBoxStore(File(tempFolder.root, "lan-routes.json"))
        val cloudStore = CloudDriveStore(File(tempFolder.root, "lan-cloud.json"))
        var elapsed = 0L
        val server = TvBoxLanServer(
            tvBoxStore = routeStore,
            cloudStore = cloudStore,
            onPushRoute = { name, url, rawJson ->
                TvBoxImportResult(route = routeStore.upsertRoute(name = name, url = url, rawJson = rawJson, siteCount = 40))
            },
            onUseBuiltIn = { routeStore.useBuiltIn() },
            onCloudSaved = { provider, cred, user -> cloudStore.save(provider, cred, user) },
            onCloudDeleted = { provider -> cloudStore.remove(provider) },
            onProxyRequest = { params ->
                if (params["do"] == "ping") arrayOf(200, "text/plain", ByteArrayInputStream("pong".toByteArray()))
                else null
            },
            lanAddress = { "127.0.0.1" },
            elapsedNanos = { elapsed },
        )
        val proxyPort = server.startProxy(0)
        try {
            val pairing = server.startPairing(CloudDriveProvider.QUARK)
            val phone = TvBoxPhoneFixture(pairing.url)
            assertTrue(pairing.url.endsWith("&cloud=quark"))
            assertTrue(phone.get("/").contains("Panda TV 扫码推送中心"))
            assertEquals(401, phone.request("/api/status", token = null).first)
            assertEquals(401, phone.request("/api/route/builtin", "{}", token = "other-session").first)
            assertEquals(404, phone.request("/proxy").first)
            assertEquals(404, TvBoxPhoneFixture("http://127.0.0.1:$proxyPort/").request("/api/status").first)
            val pushRes = phone.post(
                "/api/route/push",
                """{"name":"肥猫","url":"https://6296.kstore.vip/facat.json"}""",
            )
            assertTrue(pushRes.contains("\"ok\":true"))
            assertEquals("https://6296.kstore.vip/facat.json", routeStore.get().activeRoute()?.url)

            val cloudRes = phone.post(
                "/api/cloud/save",
                """{"provider":"quark","userName":"手机推送","credential":"__pus=hello_world_123"}""",
            )
            assertTrue(cloudRes.contains("\"ok\":true"))
            assertEquals("__pus=hello_world_123", cloudStore.get(CloudDriveProvider.QUARK)?.credential)

            val status = phone.get("/api/status")
            assertTrue(status.contains("facat.json"))
            assertFalse(status.contains("__pus=hello_world_123"))

            val builtInRes = phone.post("/api/route/builtin", "{}")
            assertTrue(builtInRes.contains("\"ok\":true"))
            assertNull(routeStore.get().activeRoute())

            elapsed += java.util.concurrent.TimeUnit.MILLISECONDS.toNanos(pairing.lifetimeMs)
            assertEquals(403, phone.request("/api/cloud/delete", """{"provider":"quark"}""").first)
            assertNotNull(cloudStore.get(CloudDriveProvider.QUARK))
            val next = server.startPairing()
            val nextPhone = TvBoxPhoneFixture(next.url)
            server.closePairing(pairing)
            assertEquals(401, nextPhone.request("/api/status", token = phone.token).first)
            assertEquals(200, nextPhone.request("/api/status").first)
            server.closePairing(next)
            assertTrue(runCatching { nextPhone.get("/api/status") }.isFailure)
            assertEquals("pong", TvBoxPhoneFixture("http://127.0.0.1:$proxyPort/").get("/proxy?do=ping"))
        } finally {
            server.stop()
        }
    }

    @Test
    fun `PlaybackService defaults to built-in routes and replaces them when a custom TVBox route is active`() = runBlocking {
        val rules = SourceRules(
            version = 7,
            verifiedAt = "2026-12-02",
            maxDropRatio = 0.15,
            foreignBlockMaxSeconds = 60.0,
            sources = listOf(
                PlaySource(
                    key = "builtin1",
                    name = "内置一线",
                    api = "https://builtin.example.org/api",
                    enabled = true,
                    priority = 90,
                    adPaths = emptyList(),
                    fingerprints = emptyList(),
                )
            ),
        )
        val item = MediaItem(id = "db-999", title = "魔卡少女樱", type = MediaType.ANIME, year = 1998, genres = listOf("动画"), poster = "")
        var builtInCalls = 0
        var customActive = false
        val site = TvBoxSite(key = "custom_pan", name = "自定义网盘站", type = 3, api = "csp_Custom", searchable = true)
        val resolver = object : CustomRouteResolver {
            override fun hasActiveRoute(): Boolean = customActive
            override suspend fun loadActiveConfig(): TvBoxConfig = TvBoxConfig(sourceUrl = "https://custom.example/tvbox.json", sites = listOf(site))
            override fun search(site: TvBoxSite, keyword: String, quick: Boolean): List<TvBoxVod> = listOf(
                TvBoxVod(id = "v100", name = "魔卡少女樱", siteKey = site.key)
            )
            override fun detail(site: TvBoxSite, vodId: String): TvBoxVod = TvBoxVod(
                id = "v100",
                name = "魔卡少女樱",
                year = "1998",
                typeName = "动漫",
                playFrom = "夸克4K",
                playUrl = "第1集${'$'}quark://ep1#第2集${'$'}quark://ep2#第3集${'$'}quark://ep3",
                siteKey = site.key,
            )
            override fun play(site: TvBoxSite, flag: String, id: String): TvBoxPlayResult = TvBoxPlayResult(
                url = "https://cdn.custom.example/sakura-1.m3u8",
                headers = mapOf("Referer" to "https://custom.example/", "User-Agent" to "CustomTV/1.0"),
            )
        }
        val builtInFetcher = CatalogueFetcher { _, _ ->
            builtInCalls++
            """{"list":[{"vod_id":"b1","vod_name":"魔卡少女樱","vod_year":"1998","type_name":"动漫","vod_play_from":"m3u8","vod_play_url":"第1集${'$'}https://builtin.example.org/1.m3u8#第2集${'$'}https://builtin.example.org/2.m3u8"}]}"""
        }
        val playback = PlaybackService(
            rules = rules,
            warmCache = WarmMediaCache(rules),
            catalogueFetcher = builtInFetcher,
            searchGraceMs = 20L,
            customRoutes = resolver,
        )

        // 1. Default (no active custom route): uses built-in source
        val builtInAvail = playback.availability(item)
        assertEquals(2, builtInAvail.episodes)
        assertEquals(listOf("builtin1"), playback.sources(item, 1).list.map { it.key })
        assertTrue(builtInCalls > 0)

        // 2. Enable custom TVBox route + invalidate caches: replaces built-in sources seamlessly
        val beforeCalls = builtInCalls
        customActive = true
        playback.invalidateCaches()
        val customAvail = playback.availability(item)
        assertEquals(3, customAvail.episodes)
        assertEquals(listOf("tvbox:custom_pan"), playback.sources(item, 1).list.map { it.key })
        assertEquals(beforeCalls, builtInCalls) // built-in catalogue was NOT queried

        val resolved = playback.resolve(item, 1)
        assertEquals("https://cdn.custom.example/sakura-1.m3u8", resolved.url)
        assertEquals("hls", resolved.format)
        assertEquals("tvbox:custom_pan", resolved.sourceKey)
        assertEquals("https://custom.example/", resolved.headers["Referer"])

        // 3. Switch back to built-in + invalidate caches: seamlessly falls back to built-in
        customActive = false
        playback.invalidateCaches()
        assertEquals(2, playback.availability(item).episodes)
        assertEquals(listOf("builtin1"), playback.sources(item, 1).list.map { it.key })
    }

    @Test
    fun `extracts episode numbers from cloud drive filenames and prioritizes logged-in Quark lines`() = runBlocking {
        assertEquals(1, PlaybackMatchers.extractTvBoxEpisodeNumber("庆余年.Qing.Yu.Nian.2019.S01E01.4K.2160P.WEB-DL.H265.AAC-DHTCLUB.mp4[1.45GB]"))
        assertEquals(12, PlaybackMatchers.extractTvBoxEpisodeNumber("庆余年 第12集 4K.mkv[2.1GB]"))
        assertEquals(7, PlaybackMatchers.extractTvBoxEpisodeNumber("S01.EP07.2160p.mp4"))
        assertEquals(3, PlaybackMatchers.extractTvBoxEpisodeNumber("庆余年_03.mp4"))
        assertNull(PlaybackMatchers.extractTvBoxEpisodeNumber("2019.2160P.HDR.mp4"))

        val sep = "$$$"
        val lines = PlaybackMatchers.parseTvBoxLines(
            siteKey = "csp_Duopan",
            playFrom = "UC4K${sep}夸克4K${sep}阿里4K",
            playUrl = "S01E01.mp4[1GB]${'$'}uc1#S01E02.mp4[1GB]${'$'}uc2${sep}" +
                "庆余年.2019.S01E01.4K.mp4[1.4GB]${'$'}qk1#庆余年.2019.S01E02.4K.mp4[1.4GB]${'$'}qk2${sep}" +
                "S01E01.mp4${'$'}ali1#S01E02.mp4${'$'}ali2",
            loggedInDrives = setOf(CloudDriveProvider.QUARK),
        )
        assertEquals("夸克4K", lines.first().name)
        assertEquals(listOf(1, 2), lines.first().episodes.map { it.number })

        val rules = SourceRules(7, "2026-12-02", 0.15, 60.0, emptyList())
        val item = MediaItem(id = "db-qyn", title = "庆余年", type = MediaType.TV, year = 2019, genres = listOf("剧情"), poster = "")
        val ucSite = TvBoxSite(key = "csp_FeiMaoUC", name = "闪电优汐", type = 3, api = "csp_FeiMaoUC", searchable = true)
        val duoSite = TvBoxSite(key = "csp_Duopan", name = "多多盘", type = 3, api = "csp_Duopan", searchable = true)
        val resolver = object : CustomRouteResolver {
            override fun hasActiveRoute(): Boolean = true
            override fun configuredCloudProviders(): Set<CloudDriveProvider> = setOf(CloudDriveProvider.QUARK)
            override suspend fun loadActiveConfig(): TvBoxConfig = TvBoxConfig(
                sourceUrl = "https://6296.kstore.vip/facat.json",
                sites = listOf(ucSite, duoSite),
            )
            override fun search(site: TvBoxSite, keyword: String, quick: Boolean): List<TvBoxVod> =
                listOf(TvBoxVod(id = "${site.key}-1", name = "庆余年", siteKey = site.key))
            override fun detail(site: TvBoxSite, vodId: String): TvBoxVod = when (site.key) {
                "csp_FeiMaoUC" -> TvBoxVod(
                    id = vodId,
                    name = "庆余年",
                    playFrom = "优汐原画",
                    playUrl = "庆余年.2019.S01E01.4K.mp4[1.4GB]${'$'}uc_ep1#庆余年.2019.S01E02.4K.mp4[1.4GB]${'$'}uc_ep2",
                    siteKey = site.key,
                )
                else -> TvBoxVod(
                    id = vodId,
                    name = "庆余年",
                    playFrom = "UC4K${sep}夸克4K",
                    playUrl = "S01E01.mp4${'$'}uc_dup1#S01E02.mp4${'$'}uc_dup2${sep}庆余年.2019.S01E01.4K.mp4[1.4GB]${'$'}quark_ep1#庆余年.2019.S01E02.4K.mp4[1.4GB]${'$'}quark_ep2",
                    siteKey = site.key,
                )
            }
            override fun play(site: TvBoxSite, flag: String, id: String): TvBoxPlayResult = when (id) {
                "quark_ep1" -> TvBoxPlayResult(url = "http://127.0.0.1:9978/proxy?do=quark&id=1", headers = mapOf("User-Agent" to "Quark/1.0"))
                else -> TvBoxPlayResult(url = "")
            }
        }
        val playback = PlaybackService(
            rules = rules,
            warmCache = WarmMediaCache(rules),
            catalogueFetcher = CatalogueFetcher { _, _ -> "{}" },
            searchGraceMs = 20L,
            customRoutes = resolver,
        )
        val resolved = playback.resolve(item, 1)
        assertEquals("http://127.0.0.1:9978/proxy?do=quark&id=1", resolved.url)
        assertEquals("tvbox:csp_Duopan", resolved.sourceKey)
    }

}
