package app.panda.tv.tvbox

import android.content.Context
import android.util.Log
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

/**
 * Coordinates TVBox custom repository management, spider DEX runtime, same-WiFi QR push server,
 * and cloud drive authentication + credential synchronization.
 */
class TvBoxManager(
    private val appContext: Context,
    baseDir: File,
) {
    val routeStore = TvBoxStore(File(baseDir, "tvbox-routes.json"))
    val cloudStore = CloudDriveStore(
        file = File(baseDir, "cloud-drives.json"),
        spiderSyncDirs = listOfNotNull(
            baseDir,
            appContext.cacheDir,
            appContext.getExternalFilesDir(null),
        ),
    )
    val cloudAuth = CloudDriveAuth()
    val runtime = TvBoxSpiderRuntime(
        appContext = appContext,
        jarCacheDir = File(baseDir, "tvbox-jars"),
        cloudStore = cloudStore,
    )

    @Volatile
    var onRemoteEvent: ((TvBoxRemoteEvent) -> Unit)? = null

    val lanServer: TvBoxLanServer = TvBoxLanServer(
        tvBoxStore = routeStore,
        cloudStore = cloudStore,
        onPushRoute = { name, url, rawJson ->
            val saved = importRouteBlocking(name, url, rawJson)
            onRemoteEvent?.invoke(TvBoxRemoteEvent.RoutePushed(saved))
            saved
        },
        onActivateRoute = { routeId, subUrl ->
            routeStore.selectRoute(routeId, subUrl)
            runCatching { loadActiveConfigBlocking() }
            onRemoteEvent?.invoke(TvBoxRemoteEvent.RouteActivated(routeId))
        },
        onDeleteRoute = { routeId ->
            routeStore.deleteRoute(routeId)
            onRemoteEvent?.invoke(TvBoxRemoteEvent.RouteDeleted(routeId))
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

    fun ensureLanServerStarted(): String {
        val port = lanServer.start(9978)
        Log.i(TAG, "LAN push & spider proxy server listening on port $port (${lanServer.pushUrl()})")
        return lanServer.pushUrl()
    }

    fun pushUrl(fragment: String = ""): String {
        lanServer.start(9978)
        return lanServer.pushUrl(fragment)
    }

    suspend fun importRoute(name: String, url: String, rawJson: String? = null): TvBoxRouteEntry =
        withContext(Dispatchers.IO) { importRouteBlocking(name, url, rawJson) }

    fun importRouteBlocking(name: String, url: String, rawJson: String? = null): TvBoxRouteEntry {
        ensureLanServerStarted()
        val parsed = runtime.fetchAndParseRoute(url, rawJson)
        return when (parsed) {
            is ParsedTvBoxPayload.MultiRepo -> {
                val firstSub = parsed.subRoutes.first()
                var firstCount = 0
                runCatching {
                    val subPayload = runtime.fetchAndParseRoute(firstSub.url)
                    if (subPayload is ParsedTvBoxPayload.SingleConfig) {
                        runtime.activateConfig(subPayload.config)
                        firstCount = subPayload.config.sites.size
                    }
                }
                routeStore.upsertRoute(
                    name = name,
                    url = url,
                    rawJson = rawJson,
                    isMultiRepo = true,
                    subRoutes = parsed.subRoutes,
                    activeSubRouteUrl = firstSub.url,
                    siteCount = firstCount,
                    activate = true,
                )
            }
            is ParsedTvBoxPayload.SingleConfig -> {
                runtime.activateConfig(parsed.config)
                routeStore.upsertRoute(
                    name = name,
                    url = url,
                    rawJson = rawJson,
                    isMultiRepo = false,
                    subRoutes = emptyList(),
                    activeSubRouteUrl = null,
                    siteCount = parsed.config.sites.size,
                    activate = true,
                )
            }
        }
    }

    suspend fun loadActiveConfig(forceReload: Boolean = false): TvBoxConfig? =
        withContext(Dispatchers.IO) { loadActiveConfigBlocking(forceReload) }

    fun loadActiveConfigBlocking(forceReload: Boolean = false): TvBoxConfig? {
        val active = routeStore.get().activeRoute() ?: return null
        val effectiveUrl = active.effectiveUrl()
        val existing = runtime.currentConfig()
        if (!forceReload && existing != null && existing.sourceUrl == effectiveUrl && existing.sites.isNotEmpty()) {
            return existing
        }
        ensureLanServerStarted()
        val payload = runtime.fetchAndParseRoute(effectiveUrl, if (active.isMultiRepo) null else active.rawJson)
        return when (payload) {
            is ParsedTvBoxPayload.SingleConfig -> {
                runtime.activateConfig(payload.config)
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
                payload.config
            }
            is ParsedTvBoxPayload.MultiRepo -> {
                val first = payload.subRoutes.firstOrNull() ?: return null
                val sub = runtime.fetchAndParseRoute(first.url)
                if (sub is ParsedTvBoxPayload.SingleConfig) {
                    runtime.activateConfig(sub.config)
                    sub.config
                } else null
            }
        }
    }

    suspend fun selectRoute(routeId: String, subRouteUrl: String? = null): TvBoxConfig? = withContext(Dispatchers.IO) {
        routeStore.selectRoute(routeId, subRouteUrl)
        loadActiveConfigBlocking(forceReload = true)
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
    data class RoutePushed(val route: TvBoxRouteEntry) : TvBoxRemoteEvent()
    data class RouteActivated(val routeId: String) : TvBoxRemoteEvent()
    data class RouteDeleted(val routeId: String) : TvBoxRemoteEvent()
    data class CloudUpdated(val account: CloudDriveAccount) : TvBoxRemoteEvent()
    data class CloudRemoved(val provider: CloudDriveProvider) : TvBoxRemoteEvent()
    data class SearchPushed(val query: String) : TvBoxRemoteEvent()
}
