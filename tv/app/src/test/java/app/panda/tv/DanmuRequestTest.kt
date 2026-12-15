package app.panda.tv

import app.panda.tv.playback.DanmuBuffer
import app.panda.tv.playback.DanmuComment
import app.panda.tv.playback.DanmuTrack
import app.panda.tv.ui.DanmuRequest
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DanmuRequestTest {
    private val recovered = DanmuTrack("爱奇艺", listOf(DanmuComment(1000L, 1, 0xffffff, "恢复")))

    @Test fun `a failed warmup releases loading and the same window can retry with a new engine`() = runBlocking {
        var changes = 0
        val requests = DanmuRequest(this) { changes++ }
        val buffer = DanmuBuffer()
        val engine = Any()
        var runtime: Any? = engine
        val response = CompletableDeferred<DanmuTrack>()
        val pending = requests.start(0L, { runtime === engine }, { response.await() }) { buffer.store(0L, it, 0L) }
        yield()
        assertEquals(0L, requests.loading)

        runtime = null // prepare() closes the engine while its first request is suspended.
        response.complete(recovered)
        withTimeout(1000L) { pending.join() }
        assertNull(requests.loading)
        assertNull(buffer.at(1000L))
        assertEquals(2, changes)

        val target = buffer.next(1000L, 240_000L, 0L)!!
        val replacement = Any()
        runtime = replacement
        withTimeout(1000L) {
            requests.start(target, { runtime === replacement }, { recovered }) { buffer.store(target, it, 0L) }.join()
        }
        assertNull(requests.loading)
        assertEquals(recovered, buffer.at(1000L))
        assertEquals(4, changes)
    }

    @Test fun `late cancellation cleanup cannot clear a newer request or publish its old result`() = runBlocking {
        var changes = 0
        val requests = DanmuRequest(this) { changes++ }
        val entered = CompletableDeferred<Unit>()
        val oldResponse = CompletableDeferred<Unit>()
        val newResponse = CompletableDeferred<DanmuTrack>()
        val results = mutableListOf<DanmuTrack?>()
        val old = requests.start(0L, { true }, {
            withContext(NonCancellable) {
                entered.complete(Unit)
                oldResponse.await()
                recovered
            }
        }) { results.add(it) }
        withTimeout(1000L) { entered.await() }
        val current = requests.start(120_000L, { true }, { newResponse.await() }) { results.add(it) }
        yield()
        oldResponse.complete(Unit)
        withTimeout(1000L) { old.join() }
        assertEquals(120_000L, requests.loading)
        assertTrue(results.isEmpty())
        assertEquals(2, changes)

        newResponse.complete(recovered)
        withTimeout(1000L) { current.join() }
        assertNull(requests.loading)
        assertEquals(listOf(recovered), results)
        assertEquals(3, changes)
    }

    @Test fun `a failed fetch clears loading and follows the buffer retry delay`() = runBlocking {
        val requests = DanmuRequest(this) {}
        val buffer = DanmuBuffer()
        withTimeout(1000L) {
            requests.start(0L, { true }, { throw IOException("engine closed") }) { buffer.store(0L, it, 0L) }.join()
        }
        assertNull(requests.loading)
        assertTrue(buffer.willRetry(1000L))
        assertNull(buffer.next(1000L, 240_000L, 5999L))
        assertEquals(0L, buffer.next(1000L, 240_000L, 6000L))
    }

    @Test fun `a scope cancelled before launch cannot leave a loading window behind`() = runBlocking {
        val scope = CoroutineScope(SupervisorJob())
        scope.cancel()
        val requests = DanmuRequest(scope) {}
        var fetched = false
        val pending = requests.start(0L, { true }, { fetched = true; recovered }) {}
        withTimeout(1000L) { pending.join() }
        assertTrue(pending.isCancelled)
        assertTrue(!fetched)
        assertNull(requests.loading)
    }
}
