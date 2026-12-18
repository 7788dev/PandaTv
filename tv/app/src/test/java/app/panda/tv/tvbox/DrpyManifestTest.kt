package app.panda.tv.tvbox

import app.panda.tv.playback.MediaFetcher
import app.panda.tv.playback.PlaybackService
import app.panda.tv.playback.RemoteManifest
import app.panda.tv.playback.WarmMediaCache
import app.panda.tv.playback.admissionCatalogue
import app.panda.tv.playback.admissionMovie
import app.panda.tv.playback.admissionResponse
import app.panda.tv.playback.admissionRules
import app.panda.tv.playback.admissionSerial
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.net.URI
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class DrpyManifestTest {
    @get:Rule val temp = TemporaryFolder()
    private val bundled get() = File("../../resources/drpy/official-routes.json").readText()

    @Test fun officialRouteIsFirstButDoesNotBecomeAUserRepository() {
        val file = File(temp.root, "routes.json")
        file.writeText("""{"enabledRouteOrder":[null],"routes":[]}""")
        val store = TvBoxStore(file)
        assertEquals(listOf(BUILTIN_DRPY_ID, null), store.get().enabledRouteOrder)
        assertTrue(store.get().enabledRoutes().isEmpty())
        assertTrue(runCatching { store.deleteRoute(BUILTIN_DRPY_ID) }.isFailure)
        store.setEnabled(BUILTIN_DRPY_ID, false)
        assertFalse(TvBoxStore(file).get().drpyEnabled)
        assertTrue(store.get().builtInEnabled)
        store.setEnabled(BUILTIN_DRPY_ID, true)
        store.promoteRoute(null)
        assertEquals(listOf(null, BUILTIN_DRPY_ID), TvBoxStore(file).get().enabledRouteOrder)
        store.promoteRoute(BUILTIN_DRPY_ID)
        assertEquals(null, store.get().activeRouteId)
    }

    @Test fun downloadedRulesMustBeValidAndCannotDowngradeCachedRules() = runBlocking {
        val file = File(temp.root, "drpy.json")
        val shipped = bundled
        val version = DrpyManifest.parse(shipped).version
        val downloaded = shipped.replace("\"version\": $version", "\"version\": " + (version + 1))
        fun load(text: String) = RemoteManifest(this, file, "drpy/official-routes.json", 2 * 1024 * 1024,
            DrpyManifest::parse, DrpyManifest::version, fetch = { text }, bundled = { shipped })
        assertEquals(version + 1, load(downloaded).load().version)
        assertEquals(version + 1, load(shipped).load().version)
        assertEquals(version + 1, load("{}").load().version)
        assertEquals(downloaded, file.readText())
        assertTrue(runCatching { DrpyManifest.parse(shipped.replace("assets://panda/drpy.js", "assets://other.js")) }.isFailure)
        assertTrue(DrpyManifest.parse(shipped.replace("\"enabled\": true", "\"enabled\": false")).config.sites.isEmpty())
    }

    @Test fun numberedEpisodesCanAppearWhilePlaybackWaitsForOfficialSearch() = runBlocking {
        val config = DrpyManifest.parse(bundled).config
        val release = CountDownLatch(1)
        val routes = object : CustomRouteResolver {
            override fun hasActiveRoute() = true
            override fun enabledRouteOrder() = listOf(BUILTIN_DRPY_ID, null)
            override suspend fun loadActiveConfig() = config
            override fun search(site: TvBoxSite, keyword: String, quick: Boolean): List<TvBoxVod> {
                release.await(4, TimeUnit.SECONDS)
                return listOf(TvBoxVod(id = "1", name = admissionSerial.title, year = "2023", typeName = "电视剧",
                    siteKey = site.key, playFrom = "官方", playUrl = "第1集\$opaque"))
            }
            override fun detail(site: TvBoxSite, vodId: String): TvBoxVod? = null
            override fun play(site: TvBoxSite, flag: String, id: String) = error("Catalogue only")
        }
        val playback = PlaybackService({ admissionRules(listOf("builtin")) }, WarmMediaCache(), admissionCatalogue(admissionSerial),
            customRoutes = routes)
        val choices = async(start = CoroutineStart.UNDISPATCHED) { playback.sources(admissionSerial, 1) }
        try {
            assertEquals(3, withTimeout(900L) { playback.availability(admissionSerial) }.episodes)
            assertFalse(choices.isCompleted)
        } finally {
            release.countDown()
        }
        assertEquals("tvbox:${config.sites.first().key}", withTimeout(900L) { choices.await() }.list.first().key)
    }

    @Test fun officialMatchOrMissAndManualChoiceDoNotWaitForAnUnrelatedRoute() = runBlocking {
        val config = DrpyManifest.parse(bundled).config
        val official = config.sites.first()
        val slow = TvBoxSite("other:slow", "Other", 3, "csp_Slow")
        for (match in listOf(true, false)) {
            val release = CountDownLatch(1)
            val routes = object : CustomRouteResolver {
                override fun hasActiveRoute() = true
                override fun enabledRouteOrder() = listOf(BUILTIN_DRPY_ID, null, "other")
                override suspend fun loadActiveConfig() = config.copy(sites = listOf(official, slow))
                override fun search(site: TvBoxSite, keyword: String, quick: Boolean): List<TvBoxVod> {
                    if (site == slow) release.await(4, TimeUnit.SECONDS)
                    if (site != official || !match) return emptyList()
                    return listOf(TvBoxVod(id = "1", name = admissionMovie.title, year = "2023", typeName = "电影",
                        siteKey = site.key, playFrom = "官方", playUrl = "正片\$opaque"))
                }
                override fun detail(site: TvBoxSite, vodId: String): TvBoxVod? = null
                override fun play(site: TvBoxSite, flag: String, id: String) = TvBoxPlayResult("https://official.example.org/video.mp4")
            }
            val media = object : MediaFetcher {
                override suspend fun text(url: String, headers: Map<String, String>) = error("Unexpected playlist")
                override suspend fun open(url: String, headers: Map<String, String>) = admissionResponse(url).first
            }
            val playback = PlaybackService({ admissionRules(listOf("builtin")) }, WarmMediaCache(), admissionCatalogue(),
                mediaFetcher = media, customRoutes = routes)
            try {
                val expected = if (match) "tvbox:${official.key}" else "builtin"
                val choices = withTimeout(900L) { playback.sources(admissionMovie, 1) }
                assertEquals(expected, choices.list.first().key)
                val selected = withTimeout(900L) { playback.resolve(admissionMovie, 1, from = expected) }
                assertEquals(expected, selected.sourceKey)
            } finally {
                release.countDown()
            }
        }
    }

    @Test fun officialSourceMustReturnReadableMediaBeforeWinning() = runBlocking {
        val config = DrpyManifest.parse(bundled).config
        val site = config.sites.first()
        assertEquals("$BUILTIN_DRPY_ID:ikanpp-official", site.key)
        assertTrue(site.isJavaScript())
        assertTrue(site.ext.contains("var rule"))
        val state = TvBoxStoreState()
        val routes = object : CustomRouteResolver {
            override fun hasActiveRoute() = true
            override fun enabledRouteOrder() = state.enabledRouteOrder
            override suspend fun loadActiveConfig() = config
            override fun search(site: TvBoxSite, keyword: String, quick: Boolean) = listOf(TvBoxVod(
                id = "1", name = admissionMovie.title, year = "2023", typeName = "电影", siteKey = site.key,
                playFrom = "官方", playUrl = "正片\$opaque",
            ))
            override fun detail(site: TvBoxSite, vodId: String): TvBoxVod? = null
            override fun play(site: TvBoxSite, flag: String, id: String) = TvBoxPlayResult("https://official.example.org/video.mp4")
        }
        for (status in listOf(200, 403)) {
            val probes = mutableListOf<String>()
            val media = object : MediaFetcher {
                override suspend fun text(url: String, headers: Map<String, String>) = error("Unexpected playlist")
                override suspend fun open(url: String, headers: Map<String, String>) = admissionResponse(url,
                    status = if (URI(url).host == "official.example.org") status else 200,
                ).first.also { probes.add(URI(url).host) }
            }
            val playback = PlaybackService({ admissionRules(listOf("builtin")) }, WarmMediaCache(), admissionCatalogue(),
                searchGraceMs = 10L, mediaFetcher = media, customRoutes = routes)
            val selected = playback.resolve(admissionMovie, 1)
            assertEquals(if (status == 200) "tvbox:${site.key}" else "builtin", selected.sourceKey)
            assertEquals("official.example.org", probes.first())
            assertEquals(if (status == 200) 1 else 2, probes.size)
        }
    }
}
