package app.panda.tv.tvbox

import android.content.Context
import android.os.Environment
import android.util.Log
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
    val cloudStore = CloudDriveStore(
        file = File(baseDir, "cloud-drives.json"),
        spiderSyncDirs = listOfNotNull(
            baseDir,
            appContext.cacheDir,
            appContext.getExternalFilesDir(null),
            runCatching {
                @Suppress("DEPRECATION")
                Environment.getExternalStorageDirectory()
            }.getOrNull(),
        ),
        onSpiderSync = { accounts -> syncSpiderSharedPreferences(accounts) },
    )
    val cloudAuth = CloudDriveAuth()
    val runtime = TvBoxSpiderRuntime(
        appContext = appContext,
        jarCacheDir = File(baseDir, "tvbox-jars"),
        cloudStore = cloudStore,
        lanPortProvider = { lanServer.port.takeIf { it > 0 } ?: 9978 },
    )

    private val routeCacheDir = File(baseDir, "tvbox-route-cache").apply { mkdirs() }

    init {
        cloudStore.subscribe {
            Thread { runCatching { runtime.syncActiveSpiderCloudCredentials() } }.start()
        }
    }

    @Volatile
    var onRemoteEvent: ((TvBoxRemoteEvent) -> Unit)? = null

    @Volatile
    var onActiveRouteChanged: (() -> Unit)? = null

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
            runCatching { loadActiveConfigBlocking(forceReload = true) }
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
        val saved = when (parsed) {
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
        onActiveRouteChanged?.invoke()
        return saved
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
        val cacheFile = File(routeCacheDir, "${active.id}.bin")
        val payload = try {
            if (!active.isMultiRepo && !active.rawJson.isNullOrBlank()) {
                runtime.fetchAndParseRoute(effectiveUrl, active.rawJson)
            } else {
                val bytes = runtime.fetchRawRouteBytes(effectiveUrl)
                runCatching { cacheFile.writeBytes(bytes) }
                TvBoxConfigParser.parse(bytes, effectiveUrl)
            }
        } catch (err: Exception) {
            if (cacheFile.exists() && cacheFile.length() > 0L) {
                Log.w(TAG, "Remote route fetch failed for ${active.name}, using cached route: ${err.message}")
                TvBoxConfigParser.parse(cacheFile.readBytes(), effectiveUrl)
            } else {
                throw err
            }
        }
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
        val cfg = loadActiveConfigBlocking(forceReload = true)
        onActiveRouteChanged?.invoke()
        cfg
    }

    fun useBuiltInRoutes() {
        routeStore.useBuiltIn()
        runtime.destroyAll()
        onActiveRouteChanged?.invoke()
    }

    fun deleteRoute(routeId: String) {
        routeStore.deleteRoute(routeId)
        if (routeStore.get().activeRoute() == null) runtime.destroyAll()
        onActiveRouteChanged?.invoke()
    }

    fun shutdown() {
        lanServer.stop()
        runtime.destroyAll()
    }

    /**
     * Mirrors logged-in cloud drive credentials into standard spider SharedPreferences
     * (e.g. `<pkg>_preferences` used by CatVod/facat spiders via `.quark`/`mi.quark`)
     * so users never have to scan a duplicate QR code inside spider dialogs.
     */
    private fun syncSpiderSharedPreferences(accounts: Map<CloudDriveProvider, CloudDriveAccount>) {
        val defaultPrefs = appContext.getSharedPreferences("${appContext.packageName}_preferences", Context.MODE_PRIVATE)
        val markerPrefs = appContext.getSharedPreferences("panda_cloud_sync_markers", Context.MODE_PRIVATE)
        val mappings = listOf(
            Triple(CloudDriveProvider.QUARK, ".quark", "mi.quark"),
            Triple(CloudDriveProvider.UC, ".uc", "mi.uc"),
            Triple(CloudDriveProvider.BAIDU, ".baidu", "mi.baidu"),
            Triple(CloudDriveProvider.ALIPAN, ".aliyun", "mi.aliyun"),
        )
        val defEdit = defaultPrefs.edit()
        val markEdit = markerPrefs.edit()
        var dirty = false
        for ((provider, plainKey, encryptedKey) in mappings) {
            val cred = accounts[provider]?.credential?.trim().orEmpty()
            val hash = if (cred.isEmpty()) "" else sha256Hex(cred)
            val prevHash = markerPrefs.getString(provider.id, null)
            val hasSpiderEntry = !defaultPrefs.getString(encryptedKey, "").isNullOrBlank() ||
                !defaultPrefs.getString(plainKey, "").isNullOrBlank()
            if (cred.isEmpty()) {
                if (prevHash != "" || hasSpiderEntry) {
                    defEdit.remove(plainKey).remove(encryptedKey).remove(provider.id)
                    markEdit.putString(provider.id, "")
                    dirty = true
                }
            } else if (prevHash != hash || !hasSpiderEntry) {
                defEdit.remove(encryptedKey).putString(plainKey, cred).putString(provider.id, cred)
                markEdit.putString(provider.id, hash)
                dirty = true
            }
        }
        if (dirty) {
            defEdit.apply()
            markEdit.apply()
        }
    }

    companion object {
        private const val TAG = "PandaTvBox"

        private fun sha256Hex(text: String): String =
            MessageDigest.getInstance("SHA-256")
                .digest(text.toByteArray(Charsets.UTF_8))
                .joinToString("") { "%02x".format(it) }
    }
}

sealed class TvBoxRemoteEvent {
    data class RoutePushed(val route: TvBoxRouteEntry) : TvBoxRemoteEvent()
    data class RouteActivated(val routeId: String) : TvBoxRemoteEvent()
    object BuiltInActivated : TvBoxRemoteEvent()
    data class RouteDeleted(val routeId: String) : TvBoxRemoteEvent()
    data class CloudUpdated(val account: CloudDriveAccount) : TvBoxRemoteEvent()
    data class CloudRemoved(val provider: CloudDriveProvider) : TvBoxRemoteEvent()
    data class SearchPushed(val query: String) : TvBoxRemoteEvent()
}
