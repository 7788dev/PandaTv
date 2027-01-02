package app.panda.tv.playback

import app.panda.tv.model.Json
import app.panda.tv.model.MediaItem
import app.panda.tv.model.MediaType
import app.panda.tv.model.Rules
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SeasonCatalogueTest {
    private val series = MediaItem("db-42", "回归动画", MediaType.ANIME, emptyList(), year = 1992, region = "日本")

    private fun listing(season: Int, size: Int, id: Int = 42, language: String = "国语版"): Map<String, Any> = mapOf(
        "vod_id" to "part-$season", "vod_name" to "回归动画第${season}季$language", "vod_douban_id" to id,
        "vod_year" to 1991 + season, "vod_area" to "日本", "type_name" to "日韩动漫", "vod_remarks" to "${size}集",
        "vod_play_from" to "main", "vod_play_url" to (1..size).joinToString("#") { episode ->
            "第${episode}集\$https://cdn.example.org/part-$season/$episode.mp4"
        },
    )

    private fun page(vararg rows: Map<String, Any>, pages: Int = 1): String =
        Json.stringify(mapOf("list" to rows.toList(), "pagecount" to pages))

    private fun playback(
        vararg providers: String,
        catalogueDeadlineMs: Long = 25_000L,
        request: suspend (String, Int) -> String,
    ): PlaybackService {
        val media = object : MediaFetcher {
            override suspend fun text(url: String, headers: Map<String, String>): Pair<String, String> = error("Unexpected manifest")
            override suspend fun open(url: String, headers: Map<String, String>) = admissionResponse(url).first
        }
        return PlaybackService({ admissionRules(providers.toList()) }, WarmMediaCache(),
            CatalogueFetcher { url, _ ->
                val name = url.substringAfter("https://").substringBefore('.')
                request(name, url.substringAfter("pg=").substringBefore('&').toInt())
            }, searchGraceMs = 40L, requeryDelayMs = 5L, mediaFetcher = media, catalogueDeadlineMs = catalogueDeadlineMs)
    }

    @Test fun `the first displayed catalogue waits for a verified cut and keeps its season boundaries`() = runBlocking {
        val requested = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val early = page(listing(1, 150, id = 0), listing(2, 874, id = 0))
        val tail = page(listing(7, 312, id = 0), listing(1, 1) + mapOf("vod_name" to series.title,
            "vod_play_url" to "第1162集\$https://cdn.example.org/latest.mp4"))
        val split = page(listing(7, 312, id = 0, language = "国语") + mapOf("vod_remarks" to "全312集", "vod_year" to 2021),
            listing(8, 84) + mapOf("vod_remarks" to "更新至84集", "vod_year" to 2020),
            listing(6, 156) + mapOf("vod_remarks" to "156集全", "vod_year" to 2012),
            listing(5, 156), listing(4, 156), listing(3, 156), listing(2, 873), pages = 2)
        val service = playback("early", "tail", "verified") { provider, number ->
            when {
                provider == "early" -> early
                provider == "tail" -> tail
                number == 1 -> split
                else -> {
                    requested.complete(Unit)
                    release.await()
                    page(listing(1, 480), pages = 2)
                }
            }
        }
        val initial = async { service.availability(series) }
        try {
            withTimeout(3000L) { requested.await() }
            delay(200L)
            assertFalse(initial.isCompleted)
        } finally {
            release.complete(Unit)
        }
        val result = withTimeout(3000L) { initial.await() }
        assertEquals(2373, result.episodes)
        assertNull(result.episodeKeys)
        assertNull(result.episodeNumbers)
        val prepared = service.prepareItem(series, 480)
        assertEquals(481, Rules.nextEpisode(prepared, 480))
        val targets = mapOf(1 to "1/1", 480 to "1/480", 481 to "2/1", 1162 to "2/682",
            1354 to "3/1", 1978 to "7/1", 2290 to "8/1", 2373 to "8/84")
        for ((episode, path) in targets) {
            assertEquals(listOf("verified"), service.sources(series, episode, complete = true).list.map { it.key })
            assertEquals("https://cdn.example.org/part-$path.mp4", service.resolve(prepared, episode).url)
        }
    }

    @Test fun `only compatible cuts offer a second choice for a numbered television series`() = runBlocking {
        val drama = series.copy(title = "另一部剧", type = MediaType.TV)
        fun part(season: Int, count: Int) = listing(season, count) + mapOf(
            "vod_name" to "另一部剧 Season $season", "type_name" to "日剧")
        val service = playback("joined", "first", "whole", "other", "gap") { provider, _ ->
            when (provider) {
                "joined" -> page(part(1, 4), part(2, 3))
                "first" -> page(part(1, 4))
                "whole" -> page(part(1, 7) + ("vod_name" to drama.title))
                "other" -> page(part(1, 3), part(2, 4))
                else -> page(part(1, 4) + ("vod_play_url" to "第4集\$https://cdn.example.org/4.mp4"))
            }
        }
        assertEquals(7, service.availability(drama, complete = true).episodes)
        assertEquals(listOf("joined", "first", "whole"), service.sources(drama, 4).list.map { it.key })
        assertEquals(listOf("joined", "whole"), service.sources(drama, 5).list.map { it.key })
        assertEquals("https://cdn.example.org/part-1/5.mp4", service.resolve(drama, 5, from = "whole").url)
    }

    @Test fun `a late edition cannot change the season of an episode that is already selectable`() {
        val source = admissionRules(listOf("a")).sources.single()
        fun edition(vararg spans: Int) = Candidate(source, "edition", emptyList(), false, false, seasonCounts = spans.toList())
        val short = edition(4, 3)
        val full = edition(4, 3, 2, 3)
        val previous = SeasonCatalogue.longestSeasonCounts(listOf(short, full))
        assertEquals(full.seasonCounts, previous)
        val late = edition(4, 3, 4, 3)
        assertEquals(listOf(short, full), SeasonCatalogue.consistentEditions(listOf(short, full, late), previous))
    }

    @Test fun `shared deadline preserves the first displayed season boundaries and compatible additions`() = runBlocking {
        val release = CompletableDeferred<Unit>()
        val original = listOf(listing(1, 4), listing(2, 3), listing(3, 2), listing(4, 3))
        val service = playback("first", "later", "other", "stalled", catalogueDeadlineMs = 1_200L) { provider, _ ->
            when (provider) {
                "first" -> page(*original.toTypedArray())
                "later" -> {
                    release.await()
                    page(*original.toTypedArray(), listing(5, 1))
                }
                "other" -> {
                    release.await()
                    page(listing(1, 4), listing(2, 3), listing(3, 4), listing(4, 3), listing(5, 1))
                }
                else -> awaitCancellation()
            }
        }
        val initial = service.availability(series)
        release.complete(Unit)
        assertEquals(12, initial.episodes)
        assertEquals(13, service.availability(series, complete = true).episodes)
        assertEquals("https://cdn.example.org/part-4/1.mp4", service.resolve(series, 10).url)
        assertEquals(listOf("later"), service.sources(series, 13).list.map { it.key })
    }

    @Test fun `second page may complete a hit but an unavailable extra page never discards the first`() = runBlocking {
        val primary = page(listing(1, 4), listing(2, 3), pages = 2)
        val service = playback("joined", "fallback") { provider, number ->
            if (number == 1) primary else if (provider == "joined") page(listing(3, 2)) else error("second page unavailable")
        }
        assertEquals(9, service.availability(series, complete = true).episodes)
        assertEquals(listOf("joined"), service.sources(series, 9).list.map { it.key })
        var secondPageRequests = 0
        val fallback = playback("only") { _, number ->
            if (number == 1) page(listing(1, 4), pages = 2) else {
                if (++secondPageRequests == 1) error("second page unavailable")
                page(listing(2, 3))
            }
        }
        assertEquals(4, fallback.availability(series, complete = true).episodes)
        assertEquals(4, fallback.availability(series, complete = true).episodes)
        assertEquals(1, secondPageRequests)
        assertEquals(7, fallback.availability(series, complete = true, userRetry = true).episodes)
        assertEquals(2, secondPageRequests)
        assertEquals(7, fallback.availability(series, complete = true, userRetry = true).episodes)
        assertEquals(2, secondPageRequests)
    }

    @Test fun `a sorted index of unnumbered titles never displaces a real numbered line`() = runBlocking {
        val sorted = (0 until 32).map { ('一' + it).toString() + "的故事" }
        val names = sorted.mapIndexed { index, name -> "$name\$https://cdn.example.org/title-$index.mp4" }
        val index = page(listing(1, 1) + ("vod_play_url" to names.joinToString("#")))
        val service = playback("numbered", "index") { provider, _ ->
            if (provider == "index") index else page(listing(1, 10))
        }
        val result = service.availability(series, complete = true)
        assertEquals(10, result.episodes)
        assertNull(result.episodeTitles)
        assertEquals(listOf("numbered"), service.sources(series, 1).list.map { it.key })
        val short = playback("short") { _, _ -> page(listing(1, 1) + ("vod_play_url" to names.take(4).joinToString("#"))) }
        assertEquals(sorted.take(4), short.availability(series, complete = true).episodeTitles)
        val named = PlaybackMatchers.parseTvBoxLines("cloud", "线路", names.joinToString("#"))
        assertEquals(emptyList<Line>(), SeasonCatalogue.orderedEpisodeLines(series, named))
        assertEquals(named, SeasonCatalogue.orderedEpisodeLines(series.copy(type = MediaType.VARIETY), named))
        val unsorted = named.map { it.copy(episodes = it.episodes.reversed()) }
        assertEquals(unsorted, SeasonCatalogue.orderedEpisodeLines(series, unsorted))
        val numbered = named.single().episodes.mapIndexed { index, episode ->
            episode.copy(title = (index + 1).toString().padStart(2, '0') + " 故事")
        }
        val subtitles = listOf(Line("main", numbered))
        assertEquals(subtitles, SeasonCatalogue.orderedEpisodeLines(series, subtitles))
        for (label in listOf("EP1 开场", "第1集 开场", "20271201 开场", "A-开场.mkv【4K】")) {
            val entries = named.single().episodes
            val labelled = listOf(Line("main", listOf(entries.first().copy(title = label)) + entries.drop(1)))
            assertEquals(labelled, SeasonCatalogue.orderedEpisodeLines(series, labelled))
        }
    }

    @Test fun `never join under a season-specific request or incomplete or contradictory evidence`() = runBlocking {
        val first = listing(1, 4)
        val second = listing(2, 3)
        val third = listing(3, 2)
        val pages = listOf(
            page(first, third),
            page(first, listing(2, 3, id = 0)),
            page(first, listing(2, 3, id = 0), third + ("vod_play_url" to "")),
            page(first, listing(2, 3, id = 0) + ("vod_year" to 2025), third),
            page(first, listing(2, 3, id = 999), third),
            page(first, listing(2, 3, language = "粤语版")),
            page(first, second + ("vod_area" to "中国大陆")),
            page(first, second + ("type_name" to "电影")),
            page(first, second + ("vod_year" to 2999)),
            page(first, second + ("vod_name" to "回归动画2国语版")),
            page(first + ("vod_remarks" to "全5集"), second),
            page(first + ("vod_remarks" to "更新至4集"), second),
            page(first - "vod_remarks", second),
            page(first, second, second + ("vod_id" to "ambiguous")),
            page(first, second + ("vod_id" to "part-1")),
            page(first, second, third + ("vod_remarks" to "全3集")),
            page(first, second, listing(4, 3)),
            page(first, second, listing(3, 2, id = 999)),
        )
        for (catalogue in pages) {
            val service = playback("source") { _, _ -> catalogue }
            assertEquals(4, service.availability(series, complete = true).episodes)
        }
        val service = playback("source") { _, _ -> page(first, second) }
        assertEquals(4, service.availability(series.copy(title = "回归动画第一季"), complete = true).episodes)
        assertEquals(4, service.availability(series, WorkHints(totalEpisodes = 10), complete = true).episodes)
        assertNull(service.availability(series, WorkHints(single = true), complete = true).episodes)
        val gap = first + ("vod_play_url" to first.getValue("vod_play_url").toString().substringAfter('#'))
        val sparse = playback("source") { _, _ -> page(gap, second) }
        assertEquals(listOf(2, 3, 4), sparse.availability(series, complete = true).episodeNumbers)
    }
}
