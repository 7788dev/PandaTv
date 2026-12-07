package app.panda.tv.tvbox

import android.content.Context
import android.os.Environment
import android.util.Log
import app.panda.tv.model.Json
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.security.MessageDigest

/**
 * Pluggable interface allowing PlaybackService to resolve custom TVBox routes
 * transparently without requiring an Android Context in unit tests.
 */
interface CustomRouteResolver {
    fun hasActiveRoute(): Boolean
    fun configuredCloudProviders(): Set<CloudDriveProvider> = emptySet()
    suspend fun loadActiveConfig(): TvBoxConfig?
    fun search(site: TvBoxSite, keyword: String, quick: Boolean = true): List<TvBoxVod>
    fun detail(site: TvBoxSite, vodId: String): TvBoxVod?
    fun play(site: TvBoxSite, flag: String, id: String): TvBoxPlayResult
}

/**
 * Coordinates TVBox custom repository management, spider DEX runtime, same-WiFi QR push server,
 * and cloud drive authentication + credential synchronization.
 */
class TvBoxManager(
    private val appContext: Context,
    baseDir: File,
) : CustomRouteResolver {
    val routeStore = TvBoxStore(File(baseDir, "tvbox-routes.json"))
    val liveStore = LiveSourceStore(File(baseDir, "live-sources.json"), File(baseDir, "live-cache"))
    val cloudStore = CloudDriveStore(File(baseDir, "cloud-drives.json"))
    val cloudAuth = CloudDriveAuth()
    val runtime = TvBoxSpiderRuntime(
        appContext = appContext,
        jarCacheDir = File(baseDir, "tvbox-jars"),
        cloudStore = cloudStore,
        lanPortProvider = { lanServer.startProxy() },
    )

    private val routeCacheDir = File(baseDir, "tvbox-route-cache").apply { mkdirs() }

    init {
        val accounts = cloudStore.all()
        @Suppress("DEPRECATION")
        val legacyDirectories = listOfNotNull(baseDir, appContext.cacheDir, appContext.getExternalFilesDir(null),
            runCatching { Environment.getExternalStorageDirectory() }.getOrNull())
        for (dir in legacyDirectories) SpiderCloudFiles.clearLegacy(dir, accounts)
        SpiderContext.clearLegacyPreferences(appContext)
        cloudStore.subscribe {
            Thread { runCatching { runtime.syncActiveSpiderCloudCredentials() } }.start()
        }
    }

    @Volatile
    var onRemoteEvent: ((TvBoxRemoteEvent) -> Unit)? = null

    @Volatile
    var onActiveRouteChanged: (() -> Unit)? = null

    @Volatile
    var onLiveSourcesChanged: (() -> Unit)? = null

    private val lanServer: TvBoxLanServer = TvBoxLanServer(
        tvBoxStore = routeStore,
        liveStore = liveStore,
        cloudStore = cloudStore,
        onPushRoute = { name, url, rawJson ->
            val result = importRouteBlocking(name, url, rawJson)
            onRemoteEvent?.invoke(TvBoxRemoteEvent.RoutePushed(result))
            result
        },
        onPushLive = { name, url, rawJson ->
            val source = importLiveBlocking(name, url, rawJson)
            onRemoteEvent?.invoke(TvBoxRemoteEvent.LiveSourcePushed(source))
            source
        },
        onActivateRoute = { routeId, subUrl ->
            selectStoredRoute(routeId, subUrl)
            val config = runCatching { loadActiveConfigBlocking(forceReload = true) }.getOrNull()
            val active = routeStore.get().activeRoute()
            if (config != null && active != null) syncRouteLivesAsync(active, config)
            onActiveRouteChanged?.invoke()
            onRemoteEvent?.invoke(TvBoxRemoteEvent.RouteActivated(routeId))
        },
        onUseBuiltIn = {
            useBuiltInRoutes()
            onRemoteEvent?.invoke(TvBoxRemoteEvent.BuiltInActivated)
        },
        onDeleteRoute = { routeId ->
            deleteRoute(routeId)
            onRemoteEvent?.invoke(TvBoxRemoteEvent.RouteDeleted(routeId))
        },
        onActivateLive = { sourceId ->
            liveStore.setActive(sourceId)
            onLiveSourcesChanged?.invoke()
            onRemoteEvent?.invoke(TvBoxRemoteEvent.LiveSourceActivated(sourceId))
        },
        onDeleteLive = { sourceId ->
            deleteLiveSource(sourceId)
            onRemoteEvent?.invoke(TvBoxRemoteEvent.LiveSourceDeleted(sourceId))
        },
        onCloudSaved = { provider, credential, userName ->
            val resolvedName = userName.ifBlank { cloudAuth.verifyCredential(provider, credential) }
            val account = cloudStore.save(provider, credential, resolvedName)
            onRemoteEvent?.invoke(TvBoxRemoteEvent.CloudUpdated(account))
        },
        onCloudDeleted = { provider ->
            cloudStore.remove(provider)
            onRemoteEvent?.invoke(TvBoxRemoteEvent.CloudRemoved(provider))
        },
        onSearchPushed = { query ->
            onRemoteEvent?.invoke(TvBoxRemoteEvent.SearchPushed(query))
        },
        onProxyRequest = { params -> runtime.handleProxy(params) },
    )

    override fun hasActiveRoute(): Boolean = routeStore.get().activeRoute() != null

    override fun configuredCloudProviders(): Set<CloudDriveProvider> = cloudStore.all().keys

    override suspend fun loadActiveConfig(): TvBoxConfig? = loadActiveConfig(forceReload = false)

    override fun search(site: TvBoxSite, keyword: String, quick: Boolean): List<TvBoxVod> =
        runtime.search(site, keyword, quick)

    override fun detail(site: TvBoxSite, vodId: String): TvBoxVod? =
        runtime.detail(site, vodId)

    override fun play(site: TvBoxSite, flag: String, id: String): TvBoxPlayResult =
        runtime.play(site, flag, id)

    fun startPairing(provider: CloudDriveProvider? = null) = lanServer.startPairing(provider)

    fun closePairing(pairing: TvBoxLanServer.Pairing) = lanServer.closePairing(pairing)

    suspend fun pluginConfig(route: TvBoxRouteEntry): TvBoxConfig? = withContext(Dispatchers.IO) {
        (readRoute(route, refresh = false) as? ParsedTvBoxPayload.SingleConfig)?.config?.forRoute(route)
    }

    suspend fun approveJar(review: SpiderJarReview, shareCloud: Boolean) = withContext(Dispatchers.IO) {
        runtime.approveJar(review, shareCloud)
        onActiveRouteChanged?.invoke()
    }

    suspend fun revokeJar(route: String, spec: SpiderJarSpec) = withContext(Dispatchers.IO) {
        runtime.revokeJar(route, spec)
        onActiveRouteChanged?.invoke()
    }

    suspend fun importRoute(name: String, url: String, rawJson: String? = null): TvBoxImportResult =
        withContext(Dispatchers.IO) { importRouteBlocking(name, url, rawJson) }

    suspend fun importLive(name: String, url: String, rawText: String? = null): LiveSourceEntry =
        withContext(Dispatchers.IO) { importLiveBlocking(name, url, rawText) }

    fun importRouteBlocking(name: String, url: String, rawJson: String? = null): TvBoxImportResult {
        val parsed = try {
            runtime.fetchAndParseRoute(url, rawJson)
        } catch (jsonError: Exception) {
            // A direct M3U/TXT live playlist pasted into the route box is imported as live.
            val raw = rawJson?.trim().orEmpty()
            if (raw.isNotEmpty() && looksLikeLivePlaylist(raw)) {
                val source = importLiveBlocking(name, "", raw)
                return TvBoxImportResult(liveSource = source, channelCount = source.channelCount, groupCount = source.groupCount)
            }
            if (raw.isEmpty() && url.isNotBlank() && looksLikeLivePlaylist(runtime.fetchText(url))) {
                val source = importLiveBlocking(name, url)
                return TvBoxImportResult(liveSource = source, channelCount = source.channelCount, groupCount = source.groupCount)
            }
            throw jsonError
        }
        val result = when (parsed) {
            is ParsedTvBoxPayload.LiveOnly -> {
                val source = importLiveSpecsBlocking(name, parsed.lives, url, rawJson)
                TvBoxImportResult(liveSource = source, channelCount = source.channelCount, groupCount = source.groupCount)
            }
            is ParsedTvBoxPayload.MultiRepo -> {
                val firstSub = parsed.subRoutes.first()
                var firstCount = 0
                var firstConfig: TvBoxConfig? = null
                runCatching {
                    val subPayload = runtime.fetchAndParseRoute(firstSub.url)
                    if (subPayload is ParsedTvBoxPayload.SingleConfig) {
                        firstCount = subPayload.config.sites.size
                        firstConfig = subPayload.config
                    }
                }
                val saved = routeStore.upsertRoute(
                    name = name,
                    url = url,
                    rawJson = rawJson,
                    isMultiRepo = true,
                    subRoutes = parsed.subRoutes,
                    activeSubRouteUrl = firstSub.url,
                    siteCount = firstCount,
                    activate = true,
                )
                firstConfig?.let { config ->
                    runtime.activateConfig(config.forRoute(saved))
                    syncRouteLivesBlocking(saved, config)
                } ?: discardInactiveConfig(saved)
                TvBoxImportResult(route = saved)
            }
            is ParsedTvBoxPayload.SingleConfig -> {
                if (parsed.config.sites.isEmpty() && parsed.config.lives.isNotEmpty()) {
                    val source = importLiveSpecsBlocking(name, parsed.config.lives, url, rawJson)
                    TvBoxImportResult(liveSource = source, channelCount = source.channelCount, groupCount = source.groupCount)
                } else {
                    val saved = routeStore.upsertRoute(
                        name = name,
                        url = url,
                        rawJson = rawJson,
                        isMultiRepo = false,
                        subRoutes = emptyList(),
                        activeSubRouteUrl = null,
                        siteCount = parsed.config.sites.size,
                        activate = true,
                    )
                    runtime.activateConfig(parsed.config.forRoute(saved))
                    val live = syncRouteLivesBlocking(saved, parsed.config)
                    TvBoxImportResult(
                        route = saved,
                        liveSource = live,
                        channelCount = live?.channelCount ?: 0,
                        groupCount = live?.groupCount ?: 0,
                    )
                }
            }
        }
        if (result.hasRoute) onActiveRouteChanged?.invoke()
        return result
    }

    fun importLiveBlocking(name: String, url: String, rawText: String? = null): LiveSourceEntry {
        val playlist = buildLivePlaylistBlocking(url, rawText)
        val sourceName = name.trim().ifBlank {
            if (url.isNotBlank()) TvBoxConfigParser.guessNameFromUrl(url) else "直播源"
        }
        val source = liveStore.upsertSource(
            name = sourceName,
            url = url.trim(),
            kind = if (rawText?.trimStart()?.trim()?.startsWith("{") == true) "tvbox" else "playlist",
            rawText = rawText,
            channelCount = playlist.channelCount,
            groupCount = playlist.groupCount,
            activate = true,
            cacheJson = LivePlaylistParser.toCacheJson(playlist),
        )
        onLiveSourcesChanged?.invoke()
        return source
    }

    /** Fetches and parses a direct M3U/TXT playlist or a TVBox JSON whose `lives` describe streams. */
    fun buildLivePlaylistBlocking(url: String, rawText: String? = null): ParsedLivePlaylist {
        val targetUrl = LivePlaylistParser.expandProxyLiveUrl(url)
        val text = when {
            !rawText.isNullOrBlank() -> rawText
            url.isNotBlank() -> runtime.fetchText(targetUrl)
            else -> throw IllegalArgumentException("请提供直播源地址或内容")
        }
        val clean = text.trimStart('\uFEFF').trim()
        if (clean.startsWith("{") || clean.startsWith("//") || clean.startsWith("/*")) {
            val decoded = TvBoxConfigParser.decodePayloadText(text.toByteArray(Charsets.UTF_8))
            val root = Json.parseObject(TvBoxConfigParser.sanitizeTvBoxJson(decoded))
            val specs = TvBoxConfigParser.parseLives(root["lives"], targetUrl.ifBlank { url })
            if (specs.isEmpty()) throw IllegalStateException("该 TVBox 配置不含直播源（lives）")
            return buildFromLiveSpecsBlocking(specs, targetUrl.ifBlank { url }, depth = 0)
        }
        val playlist = LivePlaylistParser.parse(clean, targetUrl.ifBlank { url })
        if (playlist.channels.isEmpty()) throw IllegalStateException("未解析到直播频道，请检查直播源格式")
        return playlist
    }

    private fun looksLikeLivePlaylist(text: String): Boolean {
        val clean = text.trimStart('\uFEFF').trim()
        if (clean.startsWith("#EXTM3U", true) || clean.contains("#EXTINF") || clean.contains("#genre#")) return true
        val firstLine = clean.lineSequence().firstOrNull { it.isNotBlank() && !it.startsWith("#") }.orEmpty()
        val comma = firstLine.indexOf(',')
        return comma > 0 && firstLine.substring(comma + 1).trim().startsWith("http", true)
    }

    private fun importLiveSpecsBlocking(name: String, specs: List<TvBoxLiveSpec>, baseUrl: String, rawJson: String?): LiveSourceEntry {
        val playlist = buildFromLiveSpecsBlocking(specs, baseUrl, depth = 0)
        val source = liveStore.upsertSource(
            name = name.trim().ifBlank { specs.firstOrNull { it.name.isNotBlank() }?.name ?: "直播源" },
            url = baseUrl,
            kind = "tvbox",
            rawText = rawJson,
            channelCount = playlist.channelCount,
            groupCount = playlist.groupCount,
            activate = true,
            cacheJson = LivePlaylistParser.toCacheJson(playlist),
        )
        onLiveSourcesChanged?.invoke()
        return source
    }

    private fun syncRouteLivesAsync(route: TvBoxRouteEntry, config: TvBoxConfig) {
        Thread({
            runCatching { syncRouteLivesBlocking(route, config) }
        }, "panda-route-lives").apply { isDaemon = true }.start()
    }

    /**
     * A TVBox route owns its `lives`: importing or switching to a route with live content adds a
     * live source automatically; a route without `lives` removes only the source it previously
     * contributed, leaving manual live imports untouched.
     */
    private fun syncRouteLivesBlocking(route: TvBoxRouteEntry, config: TvBoxConfig): LiveSourceEntry? {
        val existing = liveStore.findOwnedByRoute(route.id)
        if (config.lives.isEmpty()) {
            if (existing != null) {
                liveStore.deleteSource(existing.id)
                onLiveSourcesChanged?.invoke()
            }
            return null
        }
        return try {
            val playlist = buildFromLiveSpecsBlocking(config.lives, config.sourceUrl, depth = 0)
            val source = liveStore.upsertSource(
                name = route.name,
                url = route.effectiveUrl(),
                kind = "route",
                rawText = liveSpecsJson(config.lives),
                channelCount = playlist.channelCount,
                groupCount = playlist.groupCount,
                ownerRouteId = route.id,
                activate = true,
                cacheJson = LivePlaylistParser.toCacheJson(playlist),
            )
            onLiveSourcesChanged?.invoke()
            source
        } catch (_: Exception) {
            existing
        }
    }

    private fun liveSpecsJson(specs: List<TvBoxLiveSpec>): String = Json.stringify(
        linkedMapOf(
            "lives" to specs.map { spec ->
                linkedMapOf<String, Any?>(
                    "name" to spec.name,
                    "type" to spec.type,
                    "url" to spec.url,
                    "ua" to spec.userAgent,
                    "header" to spec.headers,
                    "epg" to spec.epg,
                    "logo" to spec.logo,
                    "channels" to spec.inlineChannels.map { seed ->
                        linkedMapOf<String, Any?>(
                            "name" to seed.name,
                            "group" to seed.group,
                            "urls" to seed.urls,
                            "logo" to seed.logo,
                        )
                    },
                )
            },
        )
    )

    private fun buildFromLiveSpecsBlocking(specs: List<TvBoxLiveSpec>, baseUrl: String, depth: Int): ParsedLivePlaylist {
        val playlists = ArrayList<ParsedLivePlaylist>(specs.size)
        var lastError: Throwable? = null
        for (spec in specs) {
            try {
                playlistForSpecBlocking(spec, baseUrl, depth)?.let(playlists::add)
            } catch (error: Exception) {
                lastError = error
            }
        }
        if (playlists.isEmpty()) {
            throw lastError ?: IllegalStateException("未解析到直播频道，请检查直播源格式")
        }
        val merged = LivePlaylistParser.mergePlaylists(playlists)
        if (merged.channels.isEmpty()) {
            throw lastError ?: IllegalStateException("未解析到直播频道，请检查直播源格式")
        }
        return merged
    }

    private fun playlistForSpecBlocking(spec: TvBoxLiveSpec, baseUrl: String, depth: Int): ParsedLivePlaylist? {
        if (spec.inlineChannels.isNotEmpty()) {
            val channels = ArrayList<LiveChannel>()
            for (seed in spec.inlineChannels) {
                val group = seed.group.ifBlank { spec.name.ifBlank { "未分组" } }
                for (url in seed.urls) {
                    channels.add(
                        LiveChannel(
                            id = "",
                            name = seed.name,
                            group = group,
                            logo = seed.logo,
                            lines = listOf(
                                LiveStreamLine(
                                    url = url,
                                    userAgent = spec.userAgent,
                                    referer = spec.headers.entries.firstOrNull { it.key.equals("Referer", true) }?.value.orEmpty(),
                                    headers = spec.headers.filterKeys { !it.equals("User-Agent", true) && !it.equals("Referer", true) },
                                )
                            ),
                        )
                    )
                }
            }
            return LivePlaylistParser.applyDefaults(LivePlaylistParser.fromChannels(channels), spec)
        }
        if (spec.url.isBlank()) return null
        val realUrl = LivePlaylistParser.expandProxyLiveUrl(spec.url)
        if (realUrl.isBlank()) throw IllegalStateException("直播源地址无法解析：${spec.url}")
        val text = runtime.fetchText(realUrl, spec.headers)
        val clean = text.trimStart('\uFEFF').trim()
        if (depth < 2 && (clean.startsWith("{") || clean.startsWith("//") || clean.startsWith("/*"))) {
            val decoded = TvBoxConfigParser.decodePayloadText(text.toByteArray(Charsets.UTF_8))
            val nested = TvBoxConfigParser.parseLives(Json.parseObject(TvBoxConfigParser.sanitizeTvBoxJson(decoded))["lives"], realUrl)
            if (nested.isNotEmpty()) return buildFromLiveSpecsBlocking(nested, realUrl, depth + 1)
        }
        val parsed = LivePlaylistParser.parse(clean, realUrl)
        return LivePlaylistParser.applyDefaults(parsed, spec)
    }

    fun loadLivePlaylistBlocking(sourceId: String? = null): ParsedLivePlaylist? {
        val state = liveStore.get()
        val source = sourceId?.let { id -> state.sources.firstOrNull { it.id == id } } ?: state.activeSource() ?: return null
        liveStore.readCache(source.id)?.let { cached ->
            LivePlaylistParser.fromCacheJson(cached)?.let { if (it.channels.isNotEmpty()) return it }
        }
        return try {
            refreshLiveSourceBlocking(source.id)
        } catch (_: Exception) {
            null
        }
    }

    suspend fun loadLivePlaylist(sourceId: String? = null): ParsedLivePlaylist? =
        withContext(Dispatchers.IO) { loadLivePlaylistBlocking(sourceId) }

    fun refreshLiveSourceBlocking(sourceId: String): ParsedLivePlaylist? {
        val source = liveStore.get().sources.firstOrNull { it.id == sourceId } ?: return null
        val playlist = buildLivePlaylistBlocking(source.url, source.rawText)
        liveStore.updateCounts(source.id, playlist.channelCount, playlist.groupCount, LivePlaylistParser.toCacheJson(playlist))
        onLiveSourcesChanged?.invoke()
        return playlist
    }

    suspend fun refreshLiveSource(sourceId: String): ParsedLivePlaylist? =
        withContext(Dispatchers.IO) { refreshLiveSourceBlocking(sourceId) }

    fun deleteLiveSource(sourceId: String) {
        liveStore.deleteSource(sourceId)
        onLiveSourcesChanged?.invoke()
    }

    suspend fun loadActiveConfig(forceReload: Boolean = false): TvBoxConfig? =
        withContext(Dispatchers.IO) { loadActiveConfigBlocking(forceReload) }

    fun loadActiveConfigBlocking(forceReload: Boolean = false): TvBoxConfig? {
        val active = routeStore.get().activeRoute() ?: return null
        val effectiveUrl = active.effectiveUrl()
        val existing = runtime.currentConfig()
        if (!forceReload && existing?.pluginScope == pluginScope(active, effectiveUrl) && existing.sites.isNotEmpty()) {
            return existing
        }
        val payload = readRoute(active)
        if (routeStore.get().activeRoute()?.let { it.id to it.effectiveUrl() } != (active.id to effectiveUrl)) return null
        return when (payload) {
            is ParsedTvBoxPayload.SingleConfig -> {
                val config = payload.config.forRoute(active)
                runtime.activateConfig(config)
                if (payload.config.sites.size != active.siteCount) {
                    routeStore.upsertRoute(
                        name = active.name,
                        url = active.url,
                        rawJson = active.rawJson,
                        isMultiRepo = active.isMultiRepo,
                        subRoutes = active.subRoutes,
                        activeSubRouteUrl = active.activeSubRouteUrl,
                        siteCount = payload.config.sites.size,
                        activate = true,
                    )
                }
                config
            }
            is ParsedTvBoxPayload.MultiRepo -> {
                val first = payload.subRoutes.firstOrNull() ?: return null
                val sub = runtime.fetchAndParseRoute(first.url)
                if (sub is ParsedTvBoxPayload.SingleConfig) {
                    val config = sub.config.forRoute(active)
                    runtime.activateConfig(config)
                    config
                } else null
            }
            is ParsedTvBoxPayload.LiveOnly -> null
        }
    }

    private fun readRoute(route: TvBoxRouteEntry, refresh: Boolean = true): ParsedTvBoxPayload {
        val url = route.effectiveUrl()
        val saved = route.rawJson?.takeUnless { route.isMultiRepo }
        if (!saved.isNullOrBlank()) return runtime.fetchAndParseRoute(url, saved)
        if (!refresh) {
            val current = runtime.currentConfig()
            if (current?.pluginScope == pluginScope(route, url)) return ParsedTvBoxPayload.SingleConfig(current)
        }
        val cache = routeCache(route, url)
        val oldSingleRouteCache = File(routeCacheDir, "${route.id}.bin").takeUnless { route.isMultiRepo }
        try {
            val bytes = runtime.fetchRawRouteBytes(url)
            val parsed = TvBoxConfigParser.parse(bytes, url)
            runCatching { app.panda.tv.storage.writeAtomic(cache, bytes) }
            return parsed
        } catch (error: Exception) {
            val fallback = listOfNotNull(cache, oldSingleRouteCache).firstOrNull { it.isFile && it.length() > 0 }
                ?: throw error
            Log.w(TAG, "Using cached TVBox route")
            return TvBoxConfigParser.parse(fallback.readBytes(), url)
        }
    }

    private fun routeCache(route: TvBoxRouteEntry, url: String): File {
        val key = MessageDigest.getInstance("SHA-256").digest(url.toByteArray()).joinToString("") { "%02x".format(it) }
        return File(routeCacheDir, "${route.id}-$key.bin")
    }

    private fun pluginScope(route: TvBoxRouteEntry, url: String) = "${route.id}:$url"

    private fun TvBoxConfig.forRoute(route: TvBoxRouteEntry) = copy(pluginScope = pluginScope(route, sourceUrl))

    private fun discardInactiveConfig(route: TvBoxRouteEntry?) {
        val active = runtime.currentConfig() ?: return
        if (route == null || active.pluginScope != pluginScope(route, route.effectiveUrl())) runtime.destroyAll()
    }

    private fun selectStoredRoute(routeId: String, subRouteUrl: String?) {
        val selected = routeStore.selectRoute(routeId, subRouteUrl).activeRoute()
        discardInactiveConfig(selected)
    }

    suspend fun selectRoute(routeId: String, subRouteUrl: String? = null): TvBoxConfig? = withContext(Dispatchers.IO) {
        selectStoredRoute(routeId, subRouteUrl)
        val cfg = loadActiveConfigBlocking(forceReload = true)
        val active = routeStore.get().activeRoute()
        if (cfg != null && active != null) syncRouteLivesAsync(active, cfg)
        onActiveRouteChanged?.invoke()
        cfg
    }

    fun useBuiltInRoutes() {
        routeStore.useBuiltIn()
        runtime.destroyAll()
        liveStore.deleteAllRouteOwned()
        onLiveSourcesChanged?.invoke()
        onActiveRouteChanged?.invoke()
    }

    fun deleteRoute(routeId: String) {
        routeStore.deleteRoute(routeId)
        liveStore.deleteOwnedByRoute(routeId)
        discardInactiveConfig(routeStore.get().activeRoute())
        onLiveSourcesChanged?.invoke()
        onActiveRouteChanged?.invoke()
    }

    fun shutdown() {
        lanServer.stop()
        runtime.destroyAll()
    }

    companion object {
        private const val TAG = "PandaTvBox"
    }
}

sealed class TvBoxRemoteEvent {
    data class RoutePushed(val result: TvBoxImportResult) : TvBoxRemoteEvent()
    data class RouteActivated(val routeId: String) : TvBoxRemoteEvent()
    object BuiltInActivated : TvBoxRemoteEvent()
    data class RouteDeleted(val routeId: String) : TvBoxRemoteEvent()
    data class LiveSourcePushed(val source: LiveSourceEntry) : TvBoxRemoteEvent()
    data class LiveSourceActivated(val sourceId: String) : TvBoxRemoteEvent()
    data class LiveSourceDeleted(val sourceId: String) : TvBoxRemoteEvent()
    data class CloudUpdated(val account: CloudDriveAccount) : TvBoxRemoteEvent()
    data class CloudRemoved(val provider: CloudDriveProvider) : TvBoxRemoteEvent()
    data class SearchPushed(val query: String) : TvBoxRemoteEvent()
}
