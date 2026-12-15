package app.panda.tv.tvbox

import app.panda.tv.model.Json
import app.panda.tv.storage.writeAtomic
import java.io.File
import java.util.UUID

internal class LiveSourceLimit(limit: Int) : IllegalArgumentException("直播源已达上限（$limit 条），请先移除一条")

/**
 * Atomic persistence for user-imported live sources plus their parsed channel cache.
 * Cache files live beside the JSON index so a source opens instantly after the first import
 * and keeps working when the upstream playlist is briefly unreachable.
 */
class LiveSourceStore(
    private val file: File,
    private val cacheDir: File = File(file.parentFile, "live-cache"),
    private val builtIn: LiveSourceEntry? = null,
) {
    private val lock = Any()
    private val listeners = ArrayList<(LiveSourceState) -> Unit>()
    private val channelFile = File(file.parentFile, file.nameWithoutExtension + "-last-channel.json")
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
        sourceId: String? = null,
    ): LiveSourceEntry {
        val cleanUrl = url.trim()
        val cleanName = name.trim().ifEmpty { TvBoxConfigParser.guessNameFromUrl(cleanUrl).ifBlank { "直播源" } }
        val snapshot: LiveSourceState
        val targets: List<(LiveSourceState) -> Unit>
        lateinit var saved: LiveSourceEntry
        synchronized(lock) {
            val imported = state.sources.filter { it.id != builtIn?.id }
            val existing = imported.firstOrNull {
                if (sourceId != null) it.id == sourceId else (ownerRouteId != null && it.ownerRouteId == ownerRouteId) ||
                    (ownerRouteId == null && cleanUrl.isNotEmpty() && it.url.equals(cleanUrl, ignoreCase = true)) ||
                    (ownerRouteId == null && cleanUrl.isEmpty() && it.name.equals(cleanName, ignoreCase = true))
            }
            require(sourceId == null || existing != null) { "直播源已删除" }
            val owner = ownerRouteId ?: existing?.ownerRouteId
            require(owner != null || state.sources.none {
                it.ownerRouteId == null && it.id != existing?.id && cleanUrl.isNotEmpty() && it.url == cleanUrl
            }) { "该直播源已添加" }
            if (existing == null && imported.size >= MAX_SOURCES) throw LiveSourceLimit(MAX_SOURCES)
            saved = LiveSourceEntry(
                id = existing?.id ?: UUID.randomUUID().toString(),
                name = cleanName,
                url = cleanUrl,
                kind = kind,
                rawText = rawText,
                channelCount = channelCount,
                groupCount = groupCount,
                ownerRouteId = owner,
                updatedAt = maxOf(System.currentTimeMillis(), (existing?.updatedAt ?: 0) + 1),
                enabled = existing?.enabled ?: true,
            )
            val updated = listOf(saved) + state.sources.filter { it.id != saved.id }
            val next = state.copy(
                sources = updated,
                activeSourceId = if (activate && saved.enabled) saved.id else state.activeSourceId,
            )
            persistSourceLocked(next, existing, saved, cacheJson)
            state = next
            snapshot = state
            targets = listeners.toList()
        }
        for (listener in targets) listener(snapshot)
        return saved
    }

    fun updateCounts(source: LiveSourceEntry, channelCount: Int, groupCount: Int, cacheJson: String): LiveSourceEntry? {
        if (source.id == builtIn?.id) return builtIn
        val snapshot: LiveSourceState
        val targets: List<(LiveSourceState) -> Unit>
        val updated: LiveSourceEntry
        synchronized(lock) {
            // An edit or newer refresh may have completed during the network request.
            val index = state.sources.indexOfFirst { it.id == source.id && it.updatedAt == source.updatedAt }
            if (index < 0) return null
            updated = state.sources[index].copy(
                channelCount = channelCount,
                groupCount = groupCount,
                updatedAt = maxOf(System.currentTimeMillis(), source.updatedAt + 1),
            )
            val list = state.sources.toMutableList().also { it[index] = updated }
            val next = state.copy(sources = list)
            persistSourceLocked(next, source, updated, cacheJson)
            state = next
            snapshot = state
            targets = listeners.toList()
        }
        for (listener in targets) listener(snapshot)
        return updated
    }

    fun setActive(id: String): LiveSourceState = mutate { current ->
        require(current.sources.any { it.id == id }) { "直播源已删除" }
        current.copy(sources = current.sources.map { if (it.id == id) it.copy(enabled = true) else it }, activeSourceId = id)
    }

    fun setEnabled(id: String, enabled: Boolean): LiveSourceState = mutate { current ->
        require(id != builtIn?.id) { "内置直播源始终可用" }
        require(current.sources.any { it.id == id }) { "直播源已删除" }
        val sources = current.sources.map { if (it.id == id) it.copy(enabled = enabled) else it }
        val active = current.activeSourceId?.takeIf { key -> sources.any { it.id == key && it.enabled } }
            ?: sources.firstOrNull { it.enabled }?.id
        current.copy(sources = sources, activeSourceId = active)
    }

    fun rememberChannel(channelId: String?) {
        val snapshot: LiveSourceState
        val targets: List<(LiveSourceState) -> Unit>
        synchronized(lock) {
            if (state.lastChannelId == channelId) return
            writeAtomic(channelFile, Json.stringify(mapOf("lastChannelId" to channelId)).toByteArray(Charsets.UTF_8))
            state = state.copy(lastChannelId = channelId)
            snapshot = state
            targets = listeners.toList()
        }
        for (listener in targets) listener(snapshot)
    }

    fun deleteSource(id: String): LiveSourceState {
        require(id != builtIn?.id) { "无法删除内置直播源" }
        var deleted: LiveSourceEntry? = null
        val snapshot = mutate { state ->
            deleted = state.sources.firstOrNull { it.id == id }
            val remaining = state.sources.filter { it.id != id }
            val nextActive = if (state.activeSourceId == id) remaining.firstOrNull { it.enabled }?.id else state.activeSourceId
            state.copy(sources = remaining, activeSourceId = nextActive)
        }
        deleted?.let { removeCache(it) }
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
        val source = get().sources.firstOrNull { it.id == id } ?: return null
        val target = cacheFile(source).takeIf { it.isFile } ?: legacyCache(source)
        if (!target.isFile || target.length() == 0L) return null
        return try {
            target.readText(Charsets.UTF_8)
        } catch (_: Exception) {
            null
        }
    }

    private fun legacyCache(source: LiveSourceEntry) = File(cacheDir, "${source.id}.json")
    private fun cacheFile(source: LiveSourceEntry) = File(cacheDir, "${source.id}-${source.updatedAt}.json")

    private fun removeCache(source: LiveSourceEntry) {
        cacheFile(source).delete()
        legacyCache(source).delete()
    }

    /** Write a separate revision first so a failed index replacement leaves the old playlist usable. */
    private fun persistSourceLocked(next: LiveSourceState, old: LiveSourceEntry?, source: LiveSourceEntry, cacheJson: String?) {
        val target = cacheFile(source)
        if (cacheJson != null) writeAtomic(target, cacheJson.toByteArray(Charsets.UTF_8))
        try {
            persistLocked(next)
        } catch (failure: Exception) {
            target.delete()
            throw failure
        }
        if (old != null) removeCache(old)
    }

    private fun mutate(change: (LiveSourceState) -> LiveSourceState): LiveSourceState {
        val snapshot: LiveSourceState
        val targets: List<(LiveSourceState) -> Unit>
        synchronized(lock) {
            val next = change(state)
            persistLocked(next)
            state = next
            snapshot = state
            targets = listeners.toList()
        }
        for (listener in targets) listener(snapshot)
        return snapshot
    }

    private fun loadInitial(): LiveSourceState {
        val defaults = LiveSourceState(listOfNotNull(builtIn), builtIn?.id)
        val saved = if (!file.exists()) defaults else try {
            val root = Json.parseObject(file.readText(Charsets.UTF_8))
            val sources = Json.list(root["sources"]).mapNotNull { raw ->
                val row = Json.row(raw)
                val id = Json.text(row["id"]) ?: return@mapNotNull null
                if (id == builtIn?.id) return@mapNotNull null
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
                    enabled = row["enabled"] as? Boolean ?: true,
                )
            } + defaults.sources
            val activeId = Json.text(root["activeSourceId"])?.takeIf { id -> sources.any { it.id == id && it.enabled } }
            LiveSourceState(
                sources = sources,
                activeSourceId = activeId ?: sources.firstOrNull { it.enabled }?.id,
                lastChannelId = Json.text(root["lastChannelId"]),
            )
        } catch (_: Exception) {
            defaults
        }
        if (!channelFile.isFile) return saved
        return try {
            val channel = Json.parseObject(channelFile.readText(Charsets.UTF_8))
            if ("lastChannelId" in channel) saved.copy(lastChannelId = Json.text(channel["lastChannelId"])) else saved
        } catch (_: Exception) {
            saved
        }
    }

    private fun persistLocked(next: LiveSourceState) {
        val payload = linkedMapOf<String, Any?>(
            "activeSourceId" to next.activeSourceId,
            "lastChannelId" to next.lastChannelId,
            "sources" to next.sources.filter { it.id != builtIn?.id }.map { source ->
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
                    "enabled" to source.enabled,
                )
            },
        )
        writeAtomic(file, Json.stringify(payload).toByteArray(Charsets.UTF_8))
    }

    companion object {
        private const val MAX_SOURCES = 32
    }
}
