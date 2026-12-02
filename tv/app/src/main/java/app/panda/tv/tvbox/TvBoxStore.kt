package app.panda.tv.tvbox

import app.panda.tv.model.Json
import app.panda.tv.storage.writeAtomic
import java.io.File
import java.util.UUID

data class TvBoxStoreState(
    val routes: List<TvBoxRouteEntry> = emptyList(),
    val activeRouteId: String? = null,
    val activeSiteKey: String? = null,
) {
    fun activeRoute(): TvBoxRouteEntry? = activeRouteId?.let { id -> routes.firstOrNull { it.id == id } }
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
    ): TvBoxRouteEntry {
        val cleanUrl = url.trim()
        val cleanName = name.trim().ifEmpty { TvBoxConfigParser.guessNameFromUrl(cleanUrl) }
        var savedEntry: TvBoxRouteEntry
        val snapshot: TvBoxStoreState
        val targets: List<(TvBoxStoreState) -> Unit>
        synchronized(lock) {
            val existing = state.routes.firstOrNull {
                cleanUrl.isNotEmpty() && it.url.equals(cleanUrl, ignoreCase = true)
            }
            val now = System.currentTimeMillis()
            savedEntry = TvBoxRouteEntry(
                id = existing?.id ?: UUID.randomUUID().toString(),
                name = cleanName,
                url = cleanUrl,
                rawJson = rawJson ?: existing?.rawJson,
                isMultiRepo = isMultiRepo,
                subRoutes = subRoutes,
                activeSubRouteUrl = activeSubRouteUrl ?: subRoutes.firstOrNull()?.url ?: existing?.activeSubRouteUrl,
                siteCount = siteCount,
                updatedAt = now,
            )
            val updatedList = (listOf(savedEntry) + state.routes.filter { it.id != savedEntry.id }).take(MAX_ROUTES)
            val nextActiveId = if (activate) savedEntry.id else state.activeRouteId
            state = state.copy(
                routes = updatedList,
                activeRouteId = nextActiveId,
                activeSiteKey = if (activate) null else state.activeSiteKey,
            )
            persistLocked(state)
            snapshot = state
            targets = listeners.toList()
        }
        for (l in targets) l(snapshot)
        return savedEntry
    }

    fun selectRoute(routeId: String, subRouteUrl: String? = null): TvBoxStoreState {
        val snapshot: TvBoxStoreState
        val targets: List<(TvBoxStoreState) -> Unit>
        synchronized(lock) {
            val updatedRoutes = state.routes.map { entry ->
                if (entry.id == routeId && subRouteUrl != null) {
                    entry.copy(activeSubRouteUrl = subRouteUrl, updatedAt = System.currentTimeMillis())
                } else entry
            }
            if (updatedRoutes.none { it.id == routeId }) return state
            state = state.copy(routes = updatedRoutes, activeRouteId = routeId, activeSiteKey = null)
            persistLocked(state)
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
            state = state.copy(activeRouteId = null, activeSiteKey = null)
            persistLocked(state)
            snapshot = state
            targets = listeners.toList()
        }
        for (l in targets) l(snapshot)
        return snapshot
    }

    fun selectSite(siteKey: String?): TvBoxStoreState {
        val snapshot: TvBoxStoreState
        val targets: List<(TvBoxStoreState) -> Unit>
        synchronized(lock) {
            state = state.copy(activeSiteKey = siteKey)
            persistLocked(state)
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
            val nextActive = if (state.activeRouteId == routeId) remaining.firstOrNull()?.id else state.activeRouteId
            state = state.copy(
                routes = remaining,
                activeRouteId = nextActive,
                activeSiteKey = if (state.activeRouteId == routeId) null else state.activeSiteKey,
            )
            persistLocked(state)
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
            val routes = Json.list(root["routes"]).mapNotNull { parseRoute(it) }
            val activeRouteId = Json.text(root["activeRouteId"])?.takeIf { id -> routes.any { it.id == id } }
            val activeSiteKey = Json.text(root["activeSiteKey"])
            TvBoxStoreState(routes, activeRouteId, activeSiteKey)
        } catch (_: Exception) {
            TvBoxStoreState()
        }
    }

    private fun parseRoute(raw: Any?): TvBoxRouteEntry? {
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
        )
    }

    private fun persistLocked(next: TvBoxStoreState) {
        val payload = linkedMapOf<String, Any?>(
            "activeRouteId" to next.activeRouteId,
            "activeSiteKey" to next.activeSiteKey,
            "routes" to next.routes.map { r ->
                linkedMapOf<String, Any?>(
                    "id" to r.id,
                    "name" to r.name,
                    "url" to r.url,
                    "isMultiRepo" to r.isMultiRepo,
                    "activeSubRouteUrl" to r.activeSubRouteUrl,
                    "siteCount" to r.siteCount,
                    "updatedAt" to r.updatedAt,
                    "subRoutes" to r.subRoutes.map { sr -> linkedMapOf("name" to sr.name, "url" to sr.url) },
                ).apply {
                    if (r.rawJson != null) put("rawJson", r.rawJson)
                }
            },
        )
        writeAtomic(file, Json.stringify(payload).toByteArray(Charsets.UTF_8))
    }

    companion object {
        private const val MAX_ROUTES = 32
    }
}
