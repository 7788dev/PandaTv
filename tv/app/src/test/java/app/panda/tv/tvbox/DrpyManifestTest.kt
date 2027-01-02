package app.panda.tv.tvbox

import app.panda.tv.model.Copy
import app.panda.tv.playback.CatalogueFetcher
import app.panda.tv.playback.MediaFetcher
import app.panda.tv.playback.PlaybackService
import app.panda.tv.playback.RemoteManifest
import app.panda.tv.playback.WarmMediaCache
import app.panda.tv.playback.admissionCatalogue
import app.panda.tv.playback.admissionMovie
import app.panda.tv.playback.admissionResponse
import app.panda.tv.playback.admissionRules
import app.panda.tv.playback.admissionSerial
import kotlinx.coroutines.CompletableDeferred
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

    private fun deniedOfficial(failAtDetail: Boolean = false, other: TvBoxSite? = null) = object : CustomRouteResolver {
        val config = DrpyManifest.parse(bundled).config
        val requests = mutableListOf<String>()
        override fun hasActiveRoute() = true
        override fun enabledRouteOrder() = listOfNotNull(BUILTIN_DRPY_ID, other?.key?.substringBefore(':')) + listOf(null)
        override suspend fun loadActiveConfig() = config.copy(sites = config.sites + listOfNotNull(other))
        @Synchronized override fun search(site: TvBoxSite, keyword: String, quick: Boolean): List<TvBoxVod> {
            if (site == other) return emptyList()
            requests.add(site.key)
            if (!failAtDetail) error("站点请求失败（HTTP 403）")
            return listOf(TvBoxVod(id = "one", name = admissionSerial.title, year = "2023", typeName = "电视剧", siteKey = site.key))
        }
        override fun detail(site: TvBoxSite, vodId: String): TvBoxVod = error("站点请求失败（HTTP 403）")
        override fun play(site: TvBoxSite, flag: String, id: String) = error("A rejected site cannot supply media")
    }

    @Test fun aDeniedOfficialLookupIsNotHiddenByEmptyOrFailedCatalogues() = runBlocking {
        for (failAtDetail in listOf(false, true)) for (networkFailure in listOf(false, true)) {
            val routes = deniedOfficial(failAtDetail)
            val playback = PlaybackService({ admissionRules(listOf("builtin")) }, WarmMediaCache(), CatalogueFetcher { _, _ ->
                if (networkFailure) error("unreachable catalogue")
                """{"list":[]}"""
            }, requeryDelayMs = 1L, customRoutes = routes)
            val error = runCatching { withTimeout(1500L) { playback.prepareItem(admissionSerial, 1) } }.exceptionOrNull()
            assertEquals(Copy.Extra.DRPY_ACCESS_DENIED, Copy.errorText(error))
            assertEquals(routes.config.sites.map { it.key }.sorted(), routes.requests.sorted())
        }
    }

    @Test fun aDeniedOfficialLookupIsNotHiddenByAnEmptyImportedSite() = runBlocking {
        val routes = deniedOfficial(other = TvBoxSite("other:empty", "Empty", 3, "csp_Empty"))
        val playback = PlaybackService({ admissionRules(emptyList()) }, WarmMediaCache(), customRoutes = routes)
        val error = runCatching { playback.availability(admissionSerial) }.exceptionOrNull()
        assertEquals(Copy.Extra.DRPY_ACCESS_DENIED, Copy.errorText(error))
        val retry = runCatching { playback.availability(admissionSerial) }.exceptionOrNull()
        assertEquals(Copy.Extra.DRPY_ACCESS_DENIED, Copy.errorText(retry))
        assertEquals(routes.config.sites.flatMap { listOf(it.key, it.key) }.sorted(), routes.requests.sorted())
    }

    @Test fun stalledConfigurationCannotHoldTheEpisodePreviewOrBlockTheFallback() = runBlocking {
        val blocked = CompletableDeferred<Unit>()
        val routes = object : CustomRouteResolver by deniedOfficial() {
            override suspend fun loadActiveConfig(): TvBoxConfig? {
                blocked.await()
                return null
            }
        }
        val playback = PlaybackService({ admissionRules(listOf("builtin")) }, WarmMediaCache(), admissionCatalogue(admissionSerial),
            customRoutes = routes, catalogueDeadlineMs = 600L)
        try {
            val player = async(start = CoroutineStart.UNDISPATCHED) { playback.prepareItem(admissionSerial, 2) }
            val preview = withTimeout(1500L) { playback.availability(admissionSerial) }
            assertEquals(3, preview.episodes)
            assertFalse(player.isCompleted)
            assertEquals(preview, withTimeout(1500L) { playback.availability(admissionSerial, complete = true) })
            assertEquals(3, withTimeout(1500L) { player.await() }.episodes)
            assertEquals("builtin", playback.sources(admissionSerial, 2).list.single().key)
        } finally {
            blocked.complete(Unit)
        }
    }

    private fun importedSites(order: List<String?>, names: List<String>, episodeCount: (String) -> Int) =
        object : CustomRouteResolver {
            override fun hasActiveRoute() = true
            override fun enabledRouteOrder() = order
            override suspend fun loadActiveConfig() = TvBoxConfig("https://config.example.org",
                sites = names.map { TvBoxSite("route:$it", it, 3, "csp_Example") })
            override fun search(site: TvBoxSite, keyword: String, quick: Boolean): List<TvBoxVod> {
                val count = episodeCount(site.name)
                if (count == 0) return emptyList()
                val episodes = (1..count).joinToString("#") { "第${it}集\$opaque-$it" }
                return listOf(TvBoxVod(id = "1", name = admissionSerial.title, year = "2023", typeName = "电视剧",
                    siteKey = site.key, playFrom = "line", playUrl = episodes))
            }
            override fun detail(site: TvBoxSite, vodId: String): TvBoxVod? = null
            override fun play(site: TvBoxSite, flag: String, id: String) = error("Catalogue only")
        }

    @Test fun sharedDeadlineKeepsImportedEpisodesFoundAfterThePreview() = runBlocking {
        val second = CountDownLatch(1)
        val blocked = CountDownLatch(1)
        val routes = importedSites(listOf("route"), listOf("fast", "second", "blocked")) { site ->
            when (site) {
                "fast" -> 1
                "second" -> { second.await(3, TimeUnit.SECONDS); 3 }
                else -> { blocked.await(3, TimeUnit.SECONDS); 0 }
            }
        }
        val playback = PlaybackService({ error("Imported only") }, WarmMediaCache(), customRoutes = routes,
            searchGraceMs = 20L, catalogueDeadlineMs = 800L)
        try {
            assertEquals(1, withTimeout(1500L) { playback.availability(admissionSerial) }.episodes)
            second.countDown()
            assertEquals(3, withTimeout(1500L) { playback.prepareItem(admissionSerial, 2) }.episodes)
            assertEquals(listOf("fast", "second"), playback.sources(admissionSerial, 1, complete = true).list.map { it.name })
        } finally {
            second.countDown()
            blocked.countDown()
        }
    }

    @Test fun sharedDeadlineCombinesLaterBuiltInResultsWithAnImportedRouteStillInGrace() = runBlocking {
        val blocked = CountDownLatch(1)
        val second = CompletableDeferred<Unit>()
        val catalogue = admissionCatalogue(admissionSerial)
        val routes = importedSites(listOf(null, "route"), listOf("third", "slow")) { site ->
            if (site == "slow") blocked.await(3, TimeUnit.SECONDS)
            1
        }
        val playback = PlaybackService({ admissionRules(listOf("first", "second", "stalled")) }, WarmMediaCache(),
            CatalogueFetcher { url, timeout ->
                when (URI(url).host.substringBefore('.')) {
                    "stalled" -> blocked.await(3, TimeUnit.SECONDS)
                    "second" -> second.await()
                }
                catalogue.getJson(url, timeout)
            }, customRoutes = routes, searchGraceMs = 5000L, catalogueDeadlineMs = 1000L)
        try {
            assertEquals("first", withTimeout(1500L) { playback.sources(admissionSerial, 1) }.list.single().key)
            second.complete(Unit)
            val sources = withTimeout(1500L) { playback.sources(admissionSerial, 1, complete = true) }
            assertEquals(listOf("first", "second", "third"), sources.list.map { it.name })
        } finally {
            second.complete(Unit)
            blocked.countDown()
        }
    }

    @Test fun sharedDeadlineReleasesReadersAndNextPlayStartsANewLookup() = runBlocking {
        val blocked = CompletableDeferred<Unit>()
        var loads = 0
        val official = deniedOfficial()
        val routes = object : CustomRouteResolver by official {
            override suspend fun loadActiveConfig(): TvBoxConfig {
                if (++loads == 1) blocked.await()
                return official.config
            }
        }
        val playback = PlaybackService({ admissionRules(emptyList()) }, WarmMediaCache(), customRoutes = routes,
            catalogueDeadlineMs = 350L)
        try {
            val cancelled = async(start = CoroutineStart.UNDISPATCHED) { playback.availability(admissionSerial) }
            val other = async(start = CoroutineStart.UNDISPATCHED) { runCatching { playback.prepareItem(admissionSerial, 1) } }
            cancelled.cancel()
            assertEquals(Copy.Extra.TIMEOUT, Copy.errorText(withTimeout(1500L) { other.await() }.exceptionOrNull()))
            assertTrue(cancelled.isCancelled)
            val retry = runCatching { withTimeout(1500L) { playback.availability(admissionSerial) } }.exceptionOrNull()
            assertEquals(Copy.Extra.DRPY_ACCESS_DENIED, Copy.errorText(retry))
            assertEquals(2, loads)
        } finally {
            blocked.complete(Unit)
        }
    }

    @Test fun aStalledDefaultManifestCannotMaskTheOfficialRefusal() = runBlocking {
        val blocked = CompletableDeferred<Unit>()
        val playback = PlaybackService({ blocked.await(); admissionRules(emptyList()) }, WarmMediaCache(),
            customRoutes = deniedOfficial(), catalogueDeadlineMs = 350L)
        try {
            val error = runCatching { withTimeout(1500L) { playback.prepareItem(admissionSerial, 1) } }.exceptionOrNull()
            assertEquals(Copy.Extra.DRPY_ACCESS_DENIED, Copy.errorText(error))
        } finally {
            blocked.complete(Unit)
        }
    }

    @Test fun aDeniedOfficialLookupStillPlaysTheRequestedEpisodeFromAnEnabledCatalogue() = runBlocking {
        val routes = deniedOfficial()
        val media = object : MediaFetcher {
            override suspend fun text(url: String, headers: Map<String, String>) = error("Unexpected playlist")
            override suspend fun open(url: String, headers: Map<String, String>) = admissionResponse(url).first
        }
        val playback = PlaybackService({ admissionRules(listOf("builtin")) }, WarmMediaCache(), admissionCatalogue(admissionSerial),
            customRoutes = routes, mediaFetcher = media)
        val prepared = withTimeout(1500L) { playback.prepareItem(admissionSerial, 2) }
        val selected = withTimeout(1500L) { playback.resolve(prepared, 2) }
        assertEquals("builtin", selected.sourceKey)
        assertTrue(selected.url.endsWith("/episode-2.mp4"))
        assertEquals(routes.config.sites.map { it.key }.sorted(), routes.requests.sorted())
    }

    @Test fun changzhangPlaysWhenIkanRejectsTheCatalogue() = runBlocking {
        val config = DrpyManifest.parse(bundled).config
        val ikan = "$BUILTIN_DRPY_ID:ikanpp-official"
        val changzhang = "$BUILTIN_DRPY_ID:changzhang"
        assertEquals(listOf(ikan, changzhang), config.sites.map { it.key })
        assertTrue(config.sites.all { it.isJavaScript() && it.ext.contains("var rule") })
        val routes = object : CustomRouteResolver {
            override fun hasActiveRoute() = true
            override fun enabledRouteOrder() = listOf(BUILTIN_DRPY_ID)
            override suspend fun loadActiveConfig() = config
            override fun search(site: TvBoxSite, keyword: String, quick: Boolean): List<TvBoxVod> {
                if (site.key == ikan) error("站点请求失败（HTTP 403）")
                return listOf(TvBoxVod(id = "1", name = admissionSerial.title, year = "2023", typeName = "电视剧",
                    siteKey = site.key, playFrom = "厂长资源", playUrl = "第1集\$one#第2集\$two"))
            }
            override fun detail(site: TvBoxSite, vodId: String): TvBoxVod? = null
            override fun play(site: TvBoxSite, flag: String, id: String): TvBoxPlayResult {
                assertEquals(changzhang, site.key)
                return TvBoxPlayResult("https://media.example.org/$id.mp4")
            }
        }
        val media = object : MediaFetcher {
            override suspend fun text(url: String, headers: Map<String, String>) = error("Unexpected playlist")
            override suspend fun open(url: String, headers: Map<String, String>) = admissionResponse(url).first
        }
        val playback = PlaybackService({ admissionRules(emptyList()) }, WarmMediaCache(), customRoutes = routes, mediaFetcher = media)
        val prepared = playback.prepareItem(admissionSerial, 2)
        assertEquals(2, prepared.episodes)
        assertEquals("tvbox:$changzhang", playback.sources(prepared, 2).list.single().key)
        val selected = playback.resolve(prepared, 2)
        assertEquals("tvbox:$changzhang", selected.sourceKey)
        assertEquals("https://media.example.org/two.mp4", selected.url)
    }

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
                if (site != config.sites.first()) return emptyList()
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
            override suspend fun loadActiveConfig() = config.copy(sites = listOf(site))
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
