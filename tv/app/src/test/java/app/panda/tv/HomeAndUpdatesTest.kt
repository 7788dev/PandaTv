package app.panda.tv

import app.panda.tv.data.*
import app.panda.tv.model.Json
import app.panda.tv.net.PublicResponse
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URLDecoder

class HomeAndUpdatesTest {
    @get:Rule val temporaryFolder = TemporaryFolder()

    private fun homeSource(gate: CompletableDeferred<Unit>, missingMovies: Boolean = false) = DoubanDataSource(
        fetcher = MetadataFetcher { raw, _ ->
            val url = URLDecoder.decode(raw, "UTF-8")
            if (url.contains("subject_collection/tv_hot/")) gate.await()
            if (url.contains("movie_latest") && missingMovies) return@MetadataFetcher HttpReply(404, "{}")
            val chart = url.contains("subject_collection/")
            val type = if (url.contains("movie")) "movie" else "tv"
            val genre = when {
                "综艺" in url -> "真人秀"
                "动画" in url -> "动画"
                "纪录片" in url -> "纪录片"
                else -> "剧情"
            }
            val id = (url.hashCode().toLong() + 2147483648).toString()
            val row = mapOf("id" to id, "title" to "片名$id", "type" to type, "genres" to listOf(genre),
                "cover_url" to "https://img1.doubanio.com/view/poster.jpg")
            HttpReply(200, Json.stringify(mapOf((if (chart) "subject_collection_items" else "items") to listOf(row), "total" to 1, "count" to 1)))
        }, homeRetryMs = emptyList())

    @Test fun coldHomeKeepsEveryPublishedShelf() = runBlocking {
        val gate = CompletableDeferred<Unit>()
        val snapshots = mutableListOf<List<String>>()
        val feed = withTimeout(5000) {
            homeSource(gate).home { update -> snapshots.add(update.shelves.map { it.id }); gate.complete(Unit) }
        }
        val finalIds = feed.shelves.map { it.id }
        assertEquals(setOf("continue","hot-tv","new-movie","rank","variety","anime","doc"), finalIds.toSet())
        assertTrue(snapshots.first().size < finalIds.size)
        assertTrue(snapshots.zipWithNext().all { (a,b) -> b.containsAll(a) })
        assertEquals(finalIds, snapshots.last())
    }

    @Test fun coldHomeKeepsUsableSectionsWhenOnePrimaryFeedFails() = runBlocking {
        val feed = homeSource(CompletableDeferred(Unit), missingMovies = true).home()
        assertTrue(feed.shelves.any { it.id == "hot-tv" })
        assertFalse(feed.shelves.any { it.id == "new-movie" })
    }

    @Test fun updateUsesTheSignedTvAssetFromPublishedStableReleases() {
        val origin = "https://github.com/7788dev/PandaTv/releases/download/v3.0.1/"
        val digest = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        fun release(name: String, draft: Boolean = false, pre: Boolean = false, url: String = origin + name) = mapOf("draft" to draft,
            "prerelease" to pre, "html_url" to "https://github.com/7788dev/PandaTv/releases/tag/v3.0.1",
            "tag_name" to "v3.0.1", "assets" to listOf(mapOf("state" to "uploaded", "name" to name, "size" to 5000,
                "browser_download_url" to url, "digest" to "sha256:$digest")))
        val rows = listOf(release("Panda-3.0.1-Setup.exe"), release("Panda-TV-5.0.0.apk", draft = true),
            release("Panda-TV-3.0.0.apk", pre = true), release("Panda-TV-2.0.0-unsigned.apk"),
            release("Panda-TV-1.0.9.apk"), release("Panda-TV-1.0.15.apk"))
        val latest = requireNotNull(TvUpdates.latest { Json.stringify(rows) })
        assertEquals("1.0.15", latest.version)
        assertEquals(TvUpdateAsset("Panda-TV-1.0.15.apk", origin + "Panda-TV-1.0.15.apk", 5000, digest), latest.asset)
        assertTrue(TvUpdates.compareVersions(latest.version, "1.0.9") > 0)
        assertNull(TvUpdates.latest { Json.stringify(listOf(release("Panda-TV-1.0.15.apk", url = "https://example.org/apk"))) }?.asset)
        assertNull(TvUpdates.latest { "[]" })
        assertTrue(runCatching { TvUpdates.latest { "{}" } }.isFailure)
    }

    @Test fun updateRetriesUnverifiedAndUnavailableMirrorsBeforeSavingTheOfficialApk() = runBlocking {
        val name = "Panda-TV-1.0.15.apk"
        val origin = "https://github.com/7788dev/PandaTv/releases/download/v1.1.5/$name"
        val digest = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        val directory = temporaryFolder.newFolder()
        val calls = mutableListOf<String>()
        val apk = TvUpdates.download(TvUpdateAsset(name, origin, 3, digest), directory) { url ->
            calls.add(url)
            if (url.startsWith("https://gh-proxy.com/")) throw IOException("unavailable")
            val body = if (url == origin) "abc" else "bad"
            val connection = object : HttpURLConnection(URI(url).toURL()) {
                override fun disconnect() = Unit
                override fun usingProxy() = false
                override fun connect() = Unit
            }
            PublicResponse(200, url, "application/octet-stream", 3, null, null, body.byteInputStream(), connection)
        }
        assertEquals(listOf("https://ghfast.top/$origin", "https://gh-proxy.com/$origin", origin), calls)
        assertEquals(listOf(name), directory.list()?.toList())
        assertEquals("abc", apk.readText())
    }
}
