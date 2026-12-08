package app.panda.tv.tvbox

import app.panda.tv.model.Json
import app.panda.tv.storage.writeAtomic
import java.io.File
import java.util.UUID

data class TvBoxStoreState(
    val routes: List<TvBoxRouteEntry> = emptyList(),
    val activeRouteId: String? = null,
    val activeSiteKey: String? = null,
    val builtInEnabled: Boolean = true,
) {
    fun activeRoute(): TvBoxRouteEntry? = activeRouteId?.let { id -> routes.firstOrNull { it.id == id } }
    fun enabledRoutes(): List<TvBoxRouteEntry> = routes.filter { it.enabled }
}

/**
 * Atomic JSON persistence for user-added TVBox repositories, multi-repo sub-routes,
 * active route selection, and active site selection.
 */
class TvBoxStore(private val file: File) {
    private val lock = Any()
    private val listeners = ArrayList<(TvBoxStoreState) -> Unit>()
    private var state: TvBoxStoreState = loadInitial()

    fun get(): TvBoxStoreState = synchronized(lock) { state }

    fun subscribe(listener: (TvBoxStoreState) -> Unit): () -> Unit {
        synchronized(lock) { listeners.add(listener) }
        return { synchronized(lock) { listeners.remove(listener) } }
    }

    fun upsertRoute(
        name: String,
        url: String,
        rawJson: String? = null,
        isMultiRepo: Boolean = false,
        subRoutes: List<TvBoxSubRoute> = emptyList(),
        activeSubRouteUrl: String? = null,
        siteCount: Int = 0,
        activate: Boolean = true,
        vodOnly: Boolean = false,
        vodChildJson: String? = null,
        routeId: String? = null,
    ): TvBoxRouteEntry {
        val cleanUrl = url.trim()
        val cleanName = name.trim().ifEmpty { TvBoxConfigParser.guessNameFromUrl(cleanUrl) }
        var savedEntry: TvBoxRouteEntry
        val snapshot: TvBoxStoreState
        val targets: List<(TvBoxStoreState) -> Unit>
        synchronized(lock) {
            val existing = state.routes.firstOrNull {
                if (routeId != null) it.id == routeId
                else cleanUrl.isNotEmpty() && it.url.equals(cleanUrl, ignoreCase = !vodOnly)
            }
            require(routeId == null || existing != null) { "线路已删除" }
            require(state.routes.none { it.id != existing?.id && cleanUrl.isNotEmpty() && it.url == cleanUrl }) { "该线路已添加" }
            val now = System.currentTimeMillis()
            savedEntry = TvBoxRouteEntry(
                id = existing?.id ?: UUID.randomUUID().toString(),
                name = cleanName,
                url = cleanUrl,
                rawJson = rawJson,
                isMultiRepo = isMultiRepo,
                subRoutes = subRoutes,
                activeSubRouteUrl = activeSubRouteUrl ?: if (vodOnly) null else subRoutes.firstOrNull()?.url ?: existing?.activeSubRouteUrl,
                siteCount = siteCount,
                updatedAt = now,
                vodOnly = vodOnly,
                vodChildJson = vodChildJson,
                enabled = existing?.enabled == true || activate,
            )
            val updatedList = (listOf(savedEntry) + state.routes.filter { it.id != savedEntry.id }).take(MAX_ROUTES)
            val nextActiveId = if (activate) savedEntry.id else state.activeRouteId
            val next = state.copy(
                routes = updatedList,
                activeRouteId = nextActiveId,
                activeSiteKey = if (activate) null else state.activeSiteKey,
            )
            persistLocked(next)
            state = next
            snapshot = state
            targets = listeners.toList()
        }
        for (l in targets) l(snapshot)
        return savedEntry
    }

    fun selectRoute(
        routeId: String,
        subRouteUrl: String? = null,
        vodChildJson: String? = null,
        siteCount: Int? = null,
        expected: TvBoxRouteEntry? = null,
        activate: Boolean = true,
    ): TvBoxStoreState {
        val snapshot: TvBoxStoreState
        val targets: List<(TvBoxStoreState) -> Unit>
        synchronized(lock) {
            val current = state.routes.firstOrNull { it.id == routeId } ?: return state
            require(expected == null || current == expected) { "线路设置已更新，请重试" }
            require(subRouteUrl == null || current.subRoutes.any { it.url == subRouteUrl }) { "该子仓已不存在" }
            val updatedRoutes = state.routes.map { entry ->
                if (entry.id == routeId && subRouteUrl != null) {
                    entry.copy(
                        activeSubRouteUrl = subRouteUrl,
                        updatedAt = System.currentTimeMillis(),
                        vodChildJson = vodChildJson ?: entry.vodChildJson,
                        siteCount = siteCount ?: entry.siteCount,
                        enabled = entry.enabled || activate,
                    )
                } else if (entry.id == routeId && activate) entry.copy(enabled = true) else entry
            }
            val next = state.copy(routes = updatedRoutes, activeRouteId = if (activate) routeId else state.activeRouteId, activeSiteKey = null)
            persistLocked(next)
            state = next
            snapshot = state
            targets = listeners.toList()
        }
        for (l in targets) l(snapshot)
        return snapshot
    }

    fun useBuiltIn(): TvBoxStoreState {
        val snapshot: TvBoxStoreState
        val targets: List<(TvBoxStoreState) -> Unit>
        synchronized(lock) {
            val next = state.copy(activeRouteId = null, activeSiteKey = null, builtInEnabled = true,
                routes = state.routes.map { it.copy(enabled = false) })
            persistLocked(next)
            state = next
            snapshot = state
            targets = listeners.toList()
        }
        for (l in targets) l(snapshot)
        return snapshot
    }

    fun setEnabled(routeId: String?, enabled: Boolean): TvBoxStoreState {
        val snapshot: TvBoxStoreState
        val targets: List<(TvBoxStoreState) -> Unit>
        synchronized(lock) {
            require(routeId == null || state.routes.any { it.id == routeId }) { "线路已删除" }
            val routes = state.routes.map { if (it.id == routeId) it.copy(enabled = enabled) else it }
            val active = if (routeId != null && enabled) routeId
                else state.activeRouteId?.takeIf { id -> routes.any { it.id == id && it.enabled } } ?: routes.firstOrNull { it.enabled }?.id
            val next = state.copy(routes = routes, builtInEnabled = if (routeId == null) enabled else state.builtInEnabled,
                activeRouteId = active, activeSiteKey = null)
            persistLocked(next)
            state = next
            snapshot = next
            targets = listeners.toList()
        }
        for (listener in targets) listener(snapshot)
        return snapshot
    }

    fun selectSite(siteKey: String?): TvBoxStoreState {
        val snapshot: TvBoxStoreState
        val targets: List<(TvBoxStoreState) -> Unit>
        synchronized(lock) {
            val next = state.copy(activeSiteKey = siteKey)
            persistLocked(next)
            state = next
            snapshot = state
            targets = listeners.toList()
        }
        for (l in targets) l(snapshot)
        return snapshot
    }

    fun deleteRoute(routeId: String): TvBoxStoreState {
        val snapshot: TvBoxStoreState
        val targets: List<(TvBoxStoreState) -> Unit>
        synchronized(lock) {
            val remaining = state.routes.filter { it.id != routeId }
            val nextActive = if (state.activeRouteId == routeId) remaining.firstOrNull { it.enabled }?.id else state.activeRouteId
            val next = state.copy(
                routes = remaining,
                activeRouteId = nextActive,
                activeSiteKey = if (state.activeRouteId == routeId) null else state.activeSiteKey,
            )
            persistLocked(next)
            state = next
            snapshot = state
            targets = listeners.toList()
        }
        for (l in targets) l(snapshot)
        return snapshot
    }

    private fun loadInitial(): TvBoxStoreState {
        if (!file.exists()) return TvBoxStoreState()
        return try {
            val root = Json.parseObject(file.readText(Charsets.UTF_8))
            val legacyActive = Json.text(root["activeRouteId"])
            val routes = Json.list(root["routes"]).mapNotNull { parseRoute(it, legacyActive) }
            val activeRouteId = Json.text(root["activeRouteId"])?.takeIf { id -> routes.any { it.id == id } }
            val activeSiteKey = Json.text(root["activeSiteKey"])
            TvBoxStoreState(routes, activeRouteId, activeSiteKey, root["builtInEnabled"] as? Boolean ?: (activeRouteId == null))
        } catch (_: Exception) {
            TvBoxStoreState()
        }
    }

    private fun parseRoute(raw: Any?, legacyActive: String?): TvBoxRouteEntry? {
        val row = Json.row(raw)
        val id = Json.text(row["id"])?.takeIf { it.isNotBlank() } ?: return null
        val name = Json.text(row["name"])?.takeIf { it.isNotBlank() } ?: "自定义线路"
        val url = Json.text(row["url"]).orEmpty()
        val rawJson = Json.text(row["rawJson"])
        if (url.isBlank() && rawJson.isNullOrBlank()) return null
        val subRoutes = Json.list(row["subRoutes"]).mapNotNull { item ->
            val sr = Json.row(item)
            val su = Json.text(sr["url"])?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
            TvBoxSubRoute(Json.text(sr["name"]).orEmpty().ifBlank { TvBoxConfigParser.guessNameFromUrl(su) }, su)
        }
        return TvBoxRouteEntry(
            id = id,
            name = name,
            url = url,
            rawJson = rawJson,
            isMultiRepo = row["isMultiRepo"] == true,
            subRoutes = subRoutes,
            activeSubRouteUrl = Json.text(row["activeSubRouteUrl"]),
            siteCount = (row["siteCount"] as? Number)?.toInt() ?: 0,
            updatedAt = (row["updatedAt"] as? Number)?.toLong() ?: 0L,
            vodOnly = row["vodOnly"] == true,
            vodChildJson = Json.text(row["vodChildJson"]),
            enabled = row["enabled"] as? Boolean ?: (id == legacyActive),
        )
    }

    private fun persistLocked(next: TvBoxStoreState) {
        val payload = linkedMapOf<String, Any?>(
            "activeRouteId" to next.activeRouteId,
            "activeSiteKey" to next.activeSiteKey,
            "builtInEnabled" to next.builtInEnabled,
            "routes" to next.routes.map { r ->
                linkedMapOf<String, Any?>(
                    "id" to r.id,
                    "name" to r.name,
                    "url" to r.url,
                    "isMultiRepo" to r.isMultiRepo,
                    "activeSubRouteUrl" to r.activeSubRouteUrl,
                    "siteCount" to r.siteCount,
                    "updatedAt" to r.updatedAt,
                    "enabled" to r.enabled,
                    "subRoutes" to r.subRoutes.map { sr -> linkedMapOf("name" to sr.name, "url" to sr.url) },
                ).apply {
                    if (r.rawJson != null) put("rawJson", r.rawJson)
                    if (r.vodOnly) put("vodOnly", true)
                    if (r.vodChildJson != null) put("vodChildJson", r.vodChildJson)
                }
            },
        )
        writeAtomic(file, Json.stringify(payload).toByteArray(Charsets.UTF_8))
    }

    companion object {
        private const val MAX_ROUTES = 32
    }
}
