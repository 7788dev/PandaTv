package app.panda.tv.tvbox

import android.content.Context
import android.util.Log
import app.panda.tv.model.Json
import com.github.catvod.crawler.Spider
import dalvik.system.DexClassLoader
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.FileOutputStream
import java.net.URLEncoder
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

/**
 * Executes TVBox routes across all major TVBox site types:
 * - Type 3: Dynamic Android DEX Spider JARs (`csp_*`, e.g., wex.json / facat.json)
 * - Type 0/1: MacCMS XML / JSON VOD APIs
 * - Type 4: Remote HTTP Spider JSON APIs
 *
 * Also handles CatVod `/proxy` calls (`com.github.catvod.spider.Proxy.proxy(Map)`).
 */
class TvBoxSpiderRuntime(
    private val appContext: Context,
    private val jarCacheDir: File,
    private val cloudStore: CloudDriveStore,
    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .followRedirects(true)
        .build(),
) {
    private val lock = Any()
    private val loaders = ConcurrentHashMap<String, DexClassLoader>()
    private val spiders = ConcurrentHashMap<String, Spider>()
    @Volatile
    private var activeConfig: TvBoxConfig? = null
    @Volatile
    private var primaryJarKey: String? = null

    fun currentConfig(): TvBoxConfig? = activeConfig

    fun fetchAndParseRoute(url: String, rawJson: String? = null): ParsedTvBoxPayload {
        if (!rawJson.isNullOrBlank()) {
            return TvBoxConfigParser.parseJsonText(rawJson, url)
        }
        val bytes = httpGetBytes(url)
        return TvBoxConfigParser.parse(bytes, url)
    }

    fun activateConfig(config: TvBoxConfig) {
        cloudStore.syncSpiderFiles()
        synchronized(lock) {
            if (activeConfig?.spider != config.spider) {
                destroySpidersLocked()
            }
            activeConfig = config
        }
    }

    fun ensureSpiderJarLoaded(jarSpec: String = activeConfig?.spider.orEmpty(), expectedMd5: String = activeConfig?.spiderMd5.orEmpty()): DexClassLoader? {
        val (url, specMd5) = TvBoxConfigParser.splitSpider(jarSpec, activeConfig?.sourceUrl.orEmpty())
        if (url.isBlank()) return null
        val md5 = specMd5.ifEmpty { expectedMd5 }.ifEmpty { sha256Short(url) }
        loaders[md5]?.let {
            primaryJarKey = md5
            return it
        }

        val jarFile = File(jarCacheDir, "spider-$md5.jar")
        val optDir = File(jarCacheDir, "opt-$md5").apply { mkdirs() }
        jarCacheDir.mkdirs()

        if (!jarFile.exists() || jarFile.length() == 0L) {
            val raw = httpGetBytes(url)
            val zipBytes = extractZipPayload(raw)
            val tmp = File(jarCacheDir, "spider-$md5.tmp")
            FileOutputStream(tmp).use { it.write(zipBytes) }
            if (jarFile.exists()) jarFile.delete()
            tmp.renameTo(jarFile)
        }

        // Android 14+ (targetSdk 34) requires dynamic DEX/JAR files to be read-only before DexClassLoader loads them.
        jarFile.setReadOnly()

        val loader = DexClassLoader(
            jarFile.absolutePath,
            optDir.absolutePath,
            appContext.applicationInfo.nativeLibraryDir,
            appContext.classLoader,
        )
        initSpiderJar(loader)
        loaders[md5] = loader
        primaryJarKey = md5
        return loader
    }

    private fun initSpiderJar(loader: DexClassLoader) {
        try {
            val initClass = loader.loadClass("com.github.catvod.spider.Init")
            val initMethod = initClass.getMethod("init", Context::class.java)
            initMethod.invoke(null, appContext)
        } catch (t: Throwable) {
            Log.w(TAG, "Spider Init.init warning: ${t.message}")
        }
    }

    private fun resolveSpider(site: TvBoxSite): Spider {
        val jarSpec = site.jar.ifBlank { activeConfig?.spider.orEmpty() }
        val cacheKey = "${jarSpec}|${site.key}|${site.api}"
        spiders[cacheKey]?.let { return it }

        val loader = ensureSpiderJarLoaded(jarSpec)
            ?: throw IllegalStateException("该线路未配置可用的 Spider JAR")
        val simpleName = site.api.removePrefix("csp_").trim()
        val className = if (simpleName.contains('.')) simpleName else "com.github.catvod.spider.$simpleName"
        val clazz = loader.loadClass(className)
        val instance = clazz.getDeclaredConstructor().newInstance() as Spider
        cloudStore.syncSpiderFiles()
        if (site.ext.isNotBlank()) {
            instance.init(appContext, site.ext)
        } else {
            instance.init(appContext)
        }
        spiders[cacheKey] = instance
        return instance
    }

    fun home(site: TvBoxSite): TvBoxHomeResult {
        return when (site.type) {
            3 -> {
                val spider = resolveSpider(site)
                val homeJson = spider.homeContent(site.filterable).orEmpty()
                val parsed = parseHomePayload(homeJson, site.key)
                if (parsed.items.isNotEmpty()) parsed
                else {
                    val videoJson = runCatching { spider.homeVideoContent().orEmpty() }.getOrDefault("")
                    val extra = parseVodListPayload(videoJson, site.key)
                    parsed.copy(items = extra)
                }
            }
            0, 1 -> {
                val text = httpGetText(site.api, site.headers)
                if (site.type == 0 || text.trimStart().startsWith("<")) parseXmlVodPayload(text, site.key)
                else parseHomePayload(text, site.key)
            }
            4 -> {
                val text = httpGetText(site.api, site.headers)
                parseHomePayload(text, site.key)
            }
            else -> TvBoxHomeResult(emptyList(), emptyList())
        }
    }

    fun category(site: TvBoxSite, tid: String, page: Int = 1): List<TvBoxVod> {
        return when (site.type) {
            3 -> {
                val spider = resolveSpider(site)
                val json = spider.categoryContent(tid, page.toString(), false, HashMap()).orEmpty()
                parseVodListPayload(json, site.key)
            }
            0, 1 -> {
                val url = appendQuery(site.api, mapOf("ac" to "detail", "t" to tid, "pg" to page.toString()))
                val text = httpGetText(url, site.headers)
                if (site.type == 0 || text.trimStart().startsWith("<")) parseXmlVodPayload(text, site.key).items
                else parseVodListPayload(text, site.key)
            }
            4 -> {
                val url = appendQuery(site.api, mapOf("t" to tid, "pg" to page.toString()))
                parseVodListPayload(httpGetText(url, site.headers), site.key)
            }
            else -> emptyList()
        }
    }

    fun search(site: TvBoxSite, keyword: String, quick: Boolean = true): List<TvBoxVod> {
        if (!site.searchable) return emptyList()
        return when (site.type) {
            3 -> {
                val spider = resolveSpider(site)
                val json = spider.searchContent(keyword, quick).orEmpty()
                parseVodListPayload(json, site.key)
            }
            0, 1 -> {
                val url = appendQuery(site.api, mapOf("ac" to "detail", "wd" to keyword))
                val text = httpGetText(url, site.headers)
                if (site.type == 0 || text.trimStart().startsWith("<")) parseXmlVodPayload(text, site.key).items
                else parseVodListPayload(text, site.key)
            }
            4 -> {
                val url = appendQuery(site.api, mapOf("wd" to keyword))
                parseVodListPayload(httpGetText(url, site.headers), site.key)
            }
            else -> emptyList()
        }
    }

    fun detail(site: TvBoxSite, vodId: String): TvBoxVod? {
        return when (site.type) {
            3 -> {
                val spider = resolveSpider(site)
                val json = spider.detailContent(listOf(vodId)).orEmpty()
                parseVodListPayload(json, site.key).firstOrNull()
            }
            0, 1 -> {
                val url = appendQuery(site.api, mapOf("ac" to "detail", "ids" to vodId))
                val text = httpGetText(url, site.headers)
                if (site.type == 0 || text.trimStart().startsWith("<")) parseXmlVodPayload(text, site.key).items.firstOrNull()
                else parseVodListPayload(text, site.key).firstOrNull()
            }
            4 -> {
                val url = appendQuery(site.api, mapOf("ac" to "detail", "ids" to vodId))
                parseVodListPayload(httpGetText(url, site.headers), site.key).firstOrNull()
            }
            else -> null
        }
    }

    fun play(site: TvBoxSite, flag: String, id: String): TvBoxPlayResult {
        val raw = when (site.type) {
            3 -> {
                val spider = resolveSpider(site)
                spider.playerContent(flag, id, emptyList()).orEmpty()
            }
            4 -> {
                val url = appendQuery(site.api, mapOf("flag" to flag, "play" to id))
                httpGetText(url, site.headers)
            }
            else -> return TvBoxPlayResult(url = id, headers = mergeHostHeaders(id, site.headers))
        }
        if (raw.isBlank()) return TvBoxPlayResult(url = id, headers = mergeHostHeaders(id, site.headers))
        return parsePlayPayload(raw, id, site.headers)
    }

    fun action(site: TvBoxSite, actionStr: String): String {
        if (site.type != 3) return ""
        val spider = resolveSpider(site)
        return spider.action(actionStr).orEmpty()
    }

    /**
     * Bridges local HTTP `/proxy?...` requests directly into loaded CatVod DEX spiders.
     */
    fun handleProxy(params: Map<String, String>): Array<Any>? {
        val loader = primaryJarKey?.let { loaders[it] } ?: loaders.values.firstOrNull() ?: return null
        return try {
            val proxyClass = loader.loadClass("com.github.catvod.spider.Proxy")
            val method = proxyClass.getMethod("proxy", Map::class.java)
            @Suppress("UNCHECKED_CAST")
            method.invoke(null, HashMap(params)) as? Array<Any>
        } catch (t: Throwable) {
            Log.w(TAG, "Spider Proxy.proxy failed: ${t.message}")
            null
        }
    }

    fun destroyAll() {
        synchronized(lock) {
            destroySpidersLocked()
            loaders.clear()
            primaryJarKey = null
        }
    }

    private fun destroySpidersLocked() {
        for (spider in spiders.values) {
            runCatching { spider.destroy() }
        }
        spiders.clear()
    }

    private fun parsePlayPayload(rawJson: String, fallbackUrl: String, siteHeaders: Map<String, String>): TvBoxPlayResult {
        return try {
            val root = Json.parseObject(TvBoxConfigParser.sanitizeTvBoxJson(rawJson))
            val rawUrl = root["url"]
            val url = when (rawUrl) {
                is String -> rawUrl.trim()
                is List<*> -> rawUrl.firstOrNull { it is String && it.startsWith("http") }?.toString()
                    ?: rawUrl.lastOrNull()?.toString().orEmpty()
                else -> fallbackUrl
            }.ifBlank { fallbackUrl }

            val headers = LinkedHashMap<String, String>(siteHeaders)
            val headerField = root["header"]
            val parsedHeaders = when (headerField) {
                is Map<*, *> -> headerField
                is String -> runCatching { Json.parseObject(headerField) }.getOrNull()
                else -> null
            }
            if (parsedHeaders != null) {
                for ((k, v) in parsedHeaders) {
                    val key = k?.toString()?.trim().orEmpty()
                    val value = v?.toString()?.trim().orEmpty()
                    if (key.isNotEmpty() && value.isNotEmpty()) headers[key] = value
                }
            }
            val parseFlag = (root["parse"] as? Number)?.toInt() == 1 || root["parse"] == "1"
            val jxFlag = (root["jx"] as? Number)?.toInt() == 1 || root["jx"] == "1"
            val danmaku = Json.text(root["danmaku"]).orEmpty()
            TvBoxPlayResult(
                url = url,
                headers = mergeHostHeaders(url, headers),
                parse = parseFlag,
                jx = jxFlag,
                danmaku = danmaku,
            )
        } catch (_: Exception) {
            TvBoxPlayResult(url = fallbackUrl, headers = mergeHostHeaders(fallbackUrl, siteHeaders))
        }
    }

    private fun mergeHostHeaders(url: String, existing: Map<String, String>): Map<String, String> {
        val merged = LinkedHashMap<String, String>(existing)
        val cfg = activeConfig ?: return merged
        val host = runCatching { java.net.URI(url).host.orEmpty() }.getOrDefault("")
        if (host.isNotEmpty()) {
            for (rule in cfg.hostHeaders) {
                if (host.equals(rule.host, ignoreCase = true) || host.endsWith(".${rule.host}", ignoreCase = true)) {
                    for ((k, v) in rule.headers) if (!merged.containsKey(k)) merged[k] = v
                }
            }
        }
        return merged
    }

    private fun httpGetBytes(url: String, headers: Map<String, String> = emptyMap()): ByteArray {
        val builder = Request.Builder()
            .url(url)
            .header("User-Agent", "okhttp/3.15")
        for ((k, v) in headers) builder.header(k, v)
        client.newCall(builder.build()).execute().use { resp ->
            if (!resp.isSuccessful) throw IllegalStateException("HTTP ${resp.code}")
            return resp.body?.bytes() ?: ByteArray(0)
        }
    }

    private fun httpGetText(url: String, headers: Map<String, String> = emptyMap()): String {
        return httpGetBytes(url, headers).toString(Charsets.UTF_8)
    }

    companion object {
        private const val TAG = "PandaTvBox"

        fun parsePlayLines(playFrom: String, playUrl: String): List<TvBoxPlayLine> {
            if (playUrl.isBlank()) return emptyList()
            val flags = playFrom.split("$$$")
            val groups = playUrl.split("$$$")
            val out = ArrayList<TvBoxPlayLine>(groups.size)
            for (i in groups.indices) {
                val flag = flags.getOrNull(i)?.trim().orEmpty().ifEmpty { "线路 ${i + 1}" }
                val episodes = ArrayList<TvBoxPlayEpisode>()
                for (entry in groups[i].split('#')) {
                    val trimmed = entry.trim()
                    if (trimmed.isEmpty()) continue
                    val sep = trimmed.indexOf('$')
                    val name = if (sep > 0) trimmed.substring(0, sep).trim() else "正片"
                    val url = if (sep >= 0) trimmed.substring(sep + 1).trim() else trimmed
                    if (url.isNotEmpty()) episodes.add(TvBoxPlayEpisode(name.ifEmpty { "第${episodes.size + 1}集" }, url))
                }
                if (episodes.isNotEmpty()) out.add(TvBoxPlayLine(flag, episodes))
            }
            return out
        }

        fun parseHomePayload(raw: String, siteKey: String): TvBoxHomeResult {
            if (raw.isBlank()) return TvBoxHomeResult(emptyList(), emptyList())
            return try {
                val root = Json.parseObject(TvBoxConfigParser.sanitizeTvBoxJson(raw))
                val categories = Json.list(root["class"]).mapNotNull { entry ->
                    val row = Json.row(entry)
                    val id = row["type_id"]?.toString()?.trim().orEmpty()
                    val name = row["type_name"]?.toString()?.trim().orEmpty()
                    if (id.isNotEmpty() && name.isNotEmpty()) TvBoxCategory(id, name) else null
                }
                val items = parseVodArray(Json.list(root["list"]), siteKey)
                TvBoxHomeResult(categories, items)
            } catch (_: Exception) {
                TvBoxHomeResult(emptyList(), emptyList())
            }
        }

        fun parseVodListPayload(raw: String, siteKey: String): List<TvBoxVod> {
            if (raw.isBlank()) return emptyList()
            return try {
                val root = Json.parseObject(TvBoxConfigParser.sanitizeTvBoxJson(raw))
                parseVodArray(Json.list(root["list"]), siteKey)
            } catch (_: Exception) {
                emptyList()
            }
        }

        private fun parseVodArray(list: List<Any?>, siteKey: String): List<TvBoxVod> {
            val out = ArrayList<TvBoxVod>(list.size)
            for (entry in list) {
                val row = Json.row(entry)
                val id = row["vod_id"]?.toString()?.trim().orEmpty()
                val name = row["vod_name"]?.toString()?.trim().orEmpty()
                if (id.isEmpty() && name.isEmpty()) continue
                out.add(
                    TvBoxVod(
                        id = id,
                        name = name.ifEmpty { id },
                        pic = row["vod_pic"]?.toString()?.trim().orEmpty(),
                        remarks = row["vod_remarks"]?.toString()?.trim().orEmpty(),
                        year = row["vod_year"]?.toString()?.trim().orEmpty(),
                        area = row["vod_area"]?.toString()?.trim().orEmpty(),
                        typeName = row["type_name"]?.toString()?.trim().orEmpty(),
                        content = row["vod_content"]?.toString()?.replace(Regex("<[^>]+>"), "")?.trim().orEmpty(),
                        actor = row["vod_actor"]?.toString()?.trim().orEmpty(),
                        director = row["vod_director"]?.toString()?.trim().orEmpty(),
                        playFrom = row["vod_play_from"]?.toString()?.trim().orEmpty(),
                        playUrl = row["vod_play_url"]?.toString()?.trim().orEmpty(),
                        tag = row["vod_tag"]?.toString()?.trim().orEmpty(),
                        siteKey = siteKey,
                    )
                )
            }
            return out
        }

        fun parseXmlVodPayload(xml: String, siteKey: String): TvBoxHomeResult {
            val categories = Regex("""<ty\s+id="([^"]+)"[^>]*>(.*?)</ty>""", RegexOption.DOT_MATCHES_ALL)
                .findAll(xml)
                .map { m -> TvBoxCategory(m.groupValues[1].trim(), stripCdata(m.groupValues[2])) }
                .toList()
            val items = Regex("""<video>(.*?)</video>""", RegexOption.DOT_MATCHES_ALL)
                .findAll(xml)
                .mapNotNull { m ->
                    val block = m.groupValues[1]
                    fun tag(name: String): String = Regex("""<$name[^>]*>(.*?)</$name>""", RegexOption.DOT_MATCHES_ALL)
                        .find(block)?.groupValues?.get(1)?.let(::stripCdata).orEmpty()
                    val id = tag("id")
                    val name = tag("name")
                    if (id.isEmpty() && name.isEmpty()) return@mapNotNull null
                    val ddMatches = Regex("""<dd\s+flag="([^"]*)"[^>]*>(.*?)</dd>""", RegexOption.DOT_MATCHES_ALL).findAll(block).toList()
                    val playFrom = ddMatches.joinToString("$$$") { it.groupValues[1].trim() }
                    val playUrl = ddMatches.joinToString("$$$") { stripCdata(it.groupValues[2]) }
                    TvBoxVod(
                        id = id,
                        name = name,
                        pic = tag("pic"),
                        remarks = tag("note"),
                        year = tag("year"),
                        area = tag("area"),
                        typeName = tag("type"),
                        content = tag("des"),
                        actor = tag("actor"),
                        director = tag("director"),
                        playFrom = playFrom,
                        playUrl = playUrl,
                        siteKey = siteKey,
                    )
                }.toList()
            return TvBoxHomeResult(categories, items)
        }

        private fun stripCdata(value: String): String =
            value.trim().removePrefix("<![CDATA[").removeSuffix("]]>").trim()

        fun extractZipPayload(raw: ByteArray): ByteArray {
            // TVBox spider jars are sometimes disguised as PNG/JPG with ZIP appended after image bytes.
            for (i in 0 until raw.size - 3) {
                if (raw[i] == 0x50.toByte() && raw[i + 1] == 0x4B.toByte() && raw[i + 2] == 0x03.toByte() && raw[i + 3] == 0x04.toByte()) {
                    return if (i == 0) raw else raw.copyOfRange(i, raw.size)
                }
            }
            return raw
        }

        private fun appendQuery(base: String, params: Map<String, String>): String {
            val sep = if ('?' in base) '&' else '?'
            val qs = params.entries.joinToString("&") { (k, v) ->
                "${URLEncoder.encode(k, "UTF-8")}=${URLEncoder.encode(v, "UTF-8")}"
            }
            return "$base$sep$qs"
        }

        private fun sha256Short(input: String): String {
            val digest = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
            return digest.take(8).joinToString("") { String.format(Locale.US, "%02x", it) }
        }
    }
}
