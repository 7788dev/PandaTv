package app.panda.tv

import app.panda.tv.data.DoubanHttp
import app.panda.tv.data.HttpReply
import app.panda.tv.data.MetadataFetcher
import app.panda.tv.data.Normalize
import app.panda.tv.data.PartialPage
import app.panda.tv.model.Json
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MetadataFlightTest {
    @Test fun `a short actor preview cannot trap the person page in the same cached response`() = runBlocking {
        var calls = 0
        val http = DoubanHttp(fetcher = MetadataFetcher { _, _ ->
            val works = if (++calls == 1) "[1]" else "[1,2]"
            HttpReply(200, """{"works":$works,"total":2}""")
        }, intervalMs = 0L)
        val url = "https://m.douban.com/rexxar/api/v2/celebrity/42/works?start=0&count=30"
        assertEquals(1, http.json(url, 60000L, { Normalize.requiredArray(it, "works") }).size)
        suspend fun complete() = http.json(url, 60000L, { raw ->
            val works = Normalize.requiredArray(raw, "works")
            if (works.size < 2) throw PartialPage(works.size, 2, Json.row(raw))
            works
        })
        assertTrue(runCatching { complete() }.exceptionOrNull() is PartialPage)
        assertEquals(2, complete().size)
        assertEquals(2, calls)
    }

    @Test fun `a shared response is validated by each reader regardless of who requested it first`() = runBlocking {
        for (strictFirst in listOf(true, false)) {
            var calls = 0
            val started = CompletableDeferred<Unit>()
            val release = CompletableDeferred<Unit>()
            val http = DoubanHttp(fetcher = MetadataFetcher { _, _ ->
                calls++
                started.complete(Unit)
                release.await()
                HttpReply(200, """{"works":[1],"total":2}""")
            }, intervalMs = 0L)
            val url = "https://m.douban.com/rexxar/api/v2/celebrity/42/works?start=0&count=30"
            suspend fun read(strict: Boolean) = runCatching {
                http.json(url, 60000L, { raw ->
                    val works = Normalize.requiredArray(raw, "works")
                    if (strict && works.size < 2) throw PartialPage(works.size, 2, Json.row(raw))
                    works.size
                })
            }
            val leader = async { read(strictFirst) }
            started.await()
            val follower = async { read(!strictFirst) }
            yield()
            release.complete(Unit)
            val preview = if (strictFirst) follower else leader
            val full = if (strictFirst) leader else follower
            assertTrue(full.await().exceptionOrNull() is PartialPage)
            assertEquals(1, preview.await().getOrThrow())
            assertEquals(1, calls)
            assertEquals(1, read(false).getOrThrow())
            assertEquals(2, calls)
        }
    }

    @Test
    fun `cancelled suggestion leader cannot cancel a submitted search follower`() = runBlocking {
        var calls = 0
        val started = CompletableDeferred<Unit>()
        val http = DoubanHttp(fetcher = MetadataFetcher { _, _ ->
            if (++calls == 1) {
                started.complete(Unit)
                awaitCancellation()
            }
            HttpReply(200, "[\"verified identity\"]")
        }, intervalMs = 0L)
        val url = "https://movie.douban.com/j/subject_suggest?q=example"
        val leader = launch { http.json(url, 1000L, { it }) }
        started.await()
        val follower = async { http.json(url, 1000L, { it }) }
        yield()
        leader.cancelAndJoin()
        assertEquals(listOf("verified identity"), withTimeout(1000L) { follower.await() })
        assertEquals(2, calls)
    }
}
