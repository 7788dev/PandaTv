package app.panda.tv.tvbox

import app.panda.tv.model.Json
import app.panda.tv.storage.writeAtomic
import java.io.File
import java.util.UUID

/**
 * Atomic persistence for user-imported live sources plus their parsed channel cache.
 * Cache files live beside the JSON index so a source opens instantly after the first import
 * and keeps working when the upstream playlist is briefly unreachable.
 */
class LiveSourceStore(
    private val file: File,
    private val cacheDir: File = File(file.parentFile, "live-cache"),
) {
    private val lock = Any()
    private val listeners = ArrayList<(LiveSourceState) -> Unit>()
    private var state: LiveSourceState = loadInitial()

    fun get(): LiveSourceState = synchronized(lock) { state }

    fun subscribe(listener: (LiveSourceState) -> Unit): () -> Unit {
        synchronized(lock) { listeners.add(listener) }
        return { synchronized(lock) { listeners.remove(listener) } }
    }

    fun upsertSource(
        name: String,
        url: String,
        kind: String = "playlist",
        rawText: String? = null,
        channelCount: Int = 0,
        groupCount: Int = 0,
        ownerRouteId: String? = null,
        activate: Boolean = true,
        cacheJson: String? = null,
    ): LiveSourceEntry {
        val cleanUrl = url.trim()
        val cleanName = name.trim().ifEmpty { TvBoxConfigParser.guessNameFromUrl(cleanUrl).ifBlank { "直播源" } }
        val snapshot: LiveSourceState
        val targets: List<(LiveSourceState) -> Unit>
        lateinit var saved: LiveSourceEntry
        synchronized(lock) {
            val existing = state.sources.firstOrNull {
                (ownerRouteId != null && it.ownerRouteId == ownerRouteId) ||
                    (ownerRouteId == null && cleanUrl.isNotEmpty() && it.url.equals(cleanUrl, ignoreCase = true)) ||
                    (ownerRouteId == null && cleanUrl.isEmpty() && it.name.equals(cleanName, ignoreCase = true))
            }
            saved = LiveSourceEntry(
                id = existing?.id ?: UUID.randomUUID().toString(),
                name = cleanName,
                url = cleanUrl,
                kind = kind,
                rawText = rawText ?: existing?.rawText,
                channelCount = channelCount,
                groupCount = groupCount,
                ownerRouteId = ownerRouteId ?: existing?.ownerRouteId,
                updatedAt = System.currentTimeMillis(),
            )
            val updated = (listOf(saved) + state.sources.filter { it.id != saved.id }).take(MAX_SOURCES)
            state = state.copy(
                sources = updated,
                activeSourceId = if (activate) saved.id else state.activeSourceId,
            )
            persistLocked(state)
            snapshot = state
            targets = listeners.toList()
        }
        cacheJson?.let { writeCacheLocked(saved.id, it) }
        for (listener in targets) listener(snapshot)
        return saved
    }

    fun updateCounts(id: String, channelCount: Int, groupCount: Int, cacheJson: String? = null): LiveSourceEntry? {
        val snapshot: LiveSourceState
        val targets: List<(LiveSourceState) -> Unit>
        var updated: LiveSourceEntry? = null
        synchronized(lock) {
            val index = state.sources.indexOfFirst { it.id == id }
            if (index < 0) return null
            updated = state.sources[index].copy(
                channelCount = channelCount,
                groupCount = groupCount,
                updatedAt = System.currentTimeMillis(),
            )
            val list = state.sources.toMutableList().also { it[index] = updated!! }
            state = state.copy(sources = list)
            persistLocked(state)
            snapshot = state
            targets = listeners.toList()
        }
        cacheJson?.let { writeCacheLocked(id, it) }
        for (listener in targets) listener(snapshot)
        return updated
    }

    fun setActive(id: String): LiveSourceState = mutate { it.copy(activeSourceId = id) }

    fun rememberChannel(channelId: String?) {
        val current = get()
        if (current.lastChannelId == channelId) return
        mutate { it.copy(lastChannelId = channelId) }
    }

    fun deleteSource(id: String): LiveSourceState {
        val snapshot = mutate { state ->
            val remaining = state.sources.filter { it.id != id }
            val nextActive = if (state.activeSourceId == id) remaining.firstOrNull()?.id else state.activeSourceId
            state.copy(sources = remaining, activeSourceId = nextActive)
        }
        cacheFile(id).delete()
        return snapshot
    }

    fun deleteOwnedByRoute(routeId: String) {
        val owned = get().sources.filter { it.ownerRouteId == routeId }
        for (source in owned) deleteSource(source.id)
    }

    fun deleteAllRouteOwned() {
        val owned = get().sources.filter { !it.ownerRouteId.isNullOrBlank() }
        for (source in owned) deleteSource(source.id)
    }

    fun findOwnedByRoute(routeId: String): LiveSourceEntry? =
        get().sources.firstOrNull { it.ownerRouteId == routeId }

    fun readCache(id: String): String? {
        val target = cacheFile(id)
        if (!target.isFile || target.length() == 0L) return null
        return try {
            target.readText(Charsets.UTF_8)
        } catch (_: Exception) {
            null
        }
    }

    fun cacheFile(id: String): File = File(cacheDir, "$id.json")

    private fun writeCacheLocked(id: String, cacheJson: String) {
        try {
            cacheDir.mkdirs()
            writeAtomic(cacheFile(id), cacheJson.toByteArray(Charsets.UTF_8))
        } catch (_: Exception) {
            // A failed cache write must not lose the source index; the source can be re-fetched.
        }
    }

    private fun mutate(change: (LiveSourceState) -> LiveSourceState): LiveSourceState {
        val snapshot: LiveSourceState
        val targets: List<(LiveSourceState) -> Unit>
        synchronized(lock) {
            state = change(state)
            persistLocked(state)
            snapshot = state
            targets = listeners.toList()
        }
        for (listener in targets) listener(snapshot)
        return snapshot
    }

    private fun loadInitial(): LiveSourceState {
        if (!file.exists()) return LiveSourceState()
        return try {
            val root = Json.parseObject(file.readText(Charsets.UTF_8))
            val sources = Json.list(root["sources"]).mapNotNull { raw ->
                val row = Json.row(raw)
                val id = Json.text(row["id"]) ?: return@mapNotNull null
                val name = Json.text(row["name"]) ?: "直播源"
                LiveSourceEntry(
                    id = id,
                    name = name,
                    url = Json.text(row["url"]).orEmpty(),
                    kind = Json.text(row["kind"]).orEmpty().ifBlank { "playlist" },
                    rawText = Json.text(row["rawText"]),
                    channelCount = (row["channelCount"] as? Number)?.toInt() ?: 0,
                    groupCount = (row["groupCount"] as? Number)?.toInt() ?: 0,
                    ownerRouteId = Json.text(row["ownerRouteId"]),
                    updatedAt = (row["updatedAt"] as? Number)?.toLong() ?: 0L,
                )
            }
            val activeId = Json.text(root["activeSourceId"])?.takeIf { id -> sources.any { it.id == id } }
            LiveSourceState(
                sources = sources,
                activeSourceId = activeId ?: sources.firstOrNull()?.id,
                lastChannelId = Json.text(root["lastChannelId"]),
            )
        } catch (_: Exception) {
            LiveSourceState()
        }
    }

    private fun persistLocked(next: LiveSourceState) {
        val payload = linkedMapOf<String, Any?>(
            "activeSourceId" to next.activeSourceId,
            "lastChannelId" to next.lastChannelId,
            "sources" to next.sources.map { source ->
                linkedMapOf<String, Any?>(
                    "id" to source.id,
                    "name" to source.name,
                    "url" to source.url,
                    "kind" to source.kind,
                    "rawText" to source.rawText,
                    "channelCount" to source.channelCount,
                    "groupCount" to source.groupCount,
                    "ownerRouteId" to source.ownerRouteId,
                    "updatedAt" to source.updatedAt,
                )
            },
        )
        writeAtomic(file, Json.stringify(payload).toByteArray(Charsets.UTF_8))
    }

    companion object {
        private const val MAX_SOURCES = 32
    }
}
