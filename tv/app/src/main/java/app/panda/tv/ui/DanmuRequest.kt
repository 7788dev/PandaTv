package app.panda.tv.ui

import app.panda.tv.playback.DanmuTrack
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** Only the current request can publish a result or clear the loading state. */
internal class DanmuRequest(private val scope: CoroutineScope, private val changed: () -> Unit) {
    private var active: Any? = null
    private var job: Job? = null
    var loading: Long? = null
        private set

    fun start(
        target: Long,
        isCurrent: () -> Boolean,
        fetch: suspend () -> DanmuTrack?,
        complete: (DanmuTrack?) -> Unit,
    ): Job {
        cancel()
        val request = Any()
        active = request
        loading = target
        // Store ownership before a main-thread coroutine can complete immediately.
        val pending = scope.launch(start = CoroutineStart.LAZY) {
            val result = try {
                fetch()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                null
            }
            if (active !== request || !isCurrent()) return@launch
            complete(result)
        }
        job = pending
        // Completion also covers an early return and cancellation before the body starts.
        pending.invokeOnCompletion {
            if (active === request) {
                active = null
                job = null
                loading = null
                changed()
            }
        }
        changed()
        pending.start()
        return pending
    }

    fun cancel() {
        active = null
        loading = null
        val pending = job
        job = null
        pending?.cancel()
    }
}
