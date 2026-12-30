package app.panda.mobile

import com.google.gson.JsonArray
import com.google.gson.JsonObject
import java.io.Closeable
import java.io.IOException
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

internal class MobileCasting(
    private val discover: () -> List<DlnaDevice>,
    private val dlna: Dlna,
    private val prepare: (DlnaDevice, String, String) -> PreparedCast,
) : Closeable {
    private class Renderer {
        var devices = emptyMap<String, DlnaDevice>()
        @Volatile var awaitingMedia: CountDownLatch? = null
    }

    private val renderer = AtomicReference<Renderer?>(Renderer())
    private var active: Session? = null

    private class Session(val owner: Renderer, val id: String, val device: DlnaDevice, val media: PreparedCast) {
        var position = 0.0
        var paused = false
        var stoppedSince: Long? = null
        var statusFailures = 0

        fun snapshot(stopped: Boolean = false) = JsonObject().apply {
            addProperty("id", id)
            addProperty("name", device.name)
            addProperty("position", position)
            addProperty("paused", paused)
            addProperty("stopped", stopped)
        }
    }

    fun handle(action: String, payload: JsonObject): JsonObject {
        // Capture the caller before waiting behind an in-flight SOAP request.
        val owner = renderer.get() ?: throw IOException("Casting is unavailable")
        return handle(owner, action, payload)
    }

    private fun requireCurrent(owner: Renderer) {
        if (owner !== renderer.get()) throw IOException("Cast cancelled")
    }

    @Synchronized
    private fun handle(owner: Renderer, action: String, payload: JsonObject): JsonObject {
        requireCurrent(owner)
        // A new page can reach the controller before the cleanup worker.
        stopOrphanedCast()
        if (action == "discover") {
            owner.devices = discover().associateBy { it.id }
            return JsonObject().apply {
                add("devices", JsonArray().apply {
                    owner.devices.values.forEach { device -> add(JsonObject().apply {
                        addProperty("id", device.id)
                        addProperty("name", device.name)
                    }) }
                })
            }
        }
        if (action == "start") return start(owner, payload)
        val session = active?.takeIf { it.id == payload.get("id")?.asString } ?: throw IOException("Cast ended")
        if (action == "stop") {
            // A stopped receiver often resets both clocks to zero before we disconnect.
            if (session.stoppedSince == null) {
                val current = runCatching { dlna.position(session.device) }.getOrNull()
                if (current != null && current > 0) session.position = current
            }
            stop(session)
            return session.snapshot(stopped = true)
        }
        when (action) {
            "pause" -> { dlna.pause(session.device); session.paused = true }
            "play" -> { dlna.play(session.device); session.paused = false }
            "seek" -> {
                val position = payload.get("position")?.asDouble
                    ?.takeIf { it in 0.0..Int.MAX_VALUE.toDouble() }?.toInt()
                    ?: throw IllegalArgumentException("Invalid cast position")
                dlna.seek(session.device, position)
                session.position = position.toDouble()
            }
            "status" -> {
                val state = runCatching { dlna.state(session.device) }.getOrNull()
                val position = runCatching { dlna.position(session.device) }.getOrNull()
                session.statusFailures = if (state == null && position == null) session.statusFailures + 1 else 0
                // Some receivers report STOPPED briefly while opening the media.
                val now = System.nanoTime()
                if (state == "STOPPED" || state == "NO_MEDIA_PRESENT") {
                    if (session.stoppedSince == null) session.stoppedSince = now
                } else session.stoppedSince = null
                if (session.statusFailures >= 2 || (session.stoppedSince?.let { now - it > 5_000_000_000L } == true)) {
                    stop(session, sendStop = false)
                    return session.snapshot(stopped = true)
                }
                if (state == "PAUSED_PLAYBACK" || state == "PLAYING") session.paused = state == "PAUSED_PLAYBACK"
                if (position != null && session.stoppedSince == null && state != "TRANSITIONING") session.position = position
            }
            else -> throw IllegalArgumentException("Invalid cast action")
        }
        return session.snapshot()
    }

    private fun start(owner: Renderer, payload: JsonObject): JsonObject {
        if (active != null) throw IOException("A cast is already playing")
        val device = owner.devices[payload.get("deviceId")?.asString] ?: throw IOException("Receiver unavailable")
        val url = payload.get("url")?.asString ?: throw IllegalArgumentException("Missing media")
        val format = payload.get("format")?.asString ?: throw IllegalArgumentException("Missing format")
        val title = payload.get("title")?.asString.orEmpty().filterNot(Char::isISOControl).take(160)
        val position = payload.get("position")?.asDouble?.takeIf { it.isFinite() && it > 0 }?.toInt() ?: 0
        // A client can send stop during startup, before it receives the start response.
        val id = payload.get("id")?.asString?.takeIf { it.length in 1..80 } ?: UUID.randomUUID().toString()
        val session = Session(owner, id, device, prepare(device, url, format))
        var loaded = false
        owner.awaitingMedia = session.media.fetched
        try {
            requireCurrent(owner)
            dlna.load(device, session.media.url, title, session.media.mime)
            loaded = true
            requireCurrent(owner)
            dlna.play(device)
            if (!session.media.fetched.await(8, TimeUnit.SECONDS)) throw IOException("Receiver did not request media")
            requireCurrent(owner)
            if (position > 0) {
                if (runCatching { dlna.seek(device, position) }.isSuccess) session.position = position.toDouble()
            }
            requireCurrent(owner)
            active = session
            return session.snapshot().apply { addProperty("resumed", position == 0 || session.position > 0) }
        } catch (failure: Exception) {
            stop(session, sendStop = loaded)
            throw failure
        } finally {
            owner.awaitingMedia = null
        }
    }

    private fun stop(session: Session, sendStop: Boolean = true) {
        active = null
        session.media.close()
        if (sendStop) runCatching { dlna.stop(session.device) }
    }

    @Synchronized
    private fun stopOrphanedCast() {
        active?.takeIf { it.owner !== renderer.get() }?.let { stop(it) }
    }

    fun resetForRenderer() = replaceRenderer(Renderer())

    override fun close() = replaceRenderer(null)

    private fun replaceRenderer(next: Renderer?) {
        // Never block the UI on the controller lock or reopen a closed controller.
        val old = renderer.getAndUpdate { if (it == null) null else next } ?: return
        old.awaitingMedia?.countDown()
        Thread({ stopOrphanedCast() }, "panda-cast-close").apply {
            isDaemon = true
            start()
        }
    }
}

internal class PreparedCast(val url: String, val mime: String, val fetched: CountDownLatch, relay: Closeable) : Closeable by relay
