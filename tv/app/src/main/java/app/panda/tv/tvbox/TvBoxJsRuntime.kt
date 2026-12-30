package app.panda.tv.tvbox

import android.annotation.SuppressLint
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import app.panda.tv.model.Json
import app.panda.tv.net.PublicNetwork
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.brotli.dec.BrotliInputStream
import java.io.ByteArrayInputStream
import java.io.IOException
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

private val EXTERNAL_JS_API = Regex("\\.m?js(?:$|[?#])", RegexOption.IGNORE_CASE)
private val HTTP_JS_API = Regex("^https?://", RegexOption.IGNORE_CASE)
private val LOCAL_JS_HOST_SUFFIX = Regex("(?:^|\\.)(?:localhost|local|internal|home|lan|test|invalid|onion)$", RegexOption.IGNORE_CASE)

internal fun TvBoxSite.isJavaScript(): Boolean {
    if (type != 3) return false
    val value = api.trim()
    if (value == BUNDLED_DRPY_JS_API) return true
    if (value.startsWith("csp_", ignoreCase = true) || !HTTP_JS_API.containsMatchIn(value) || !EXTERNAL_JS_API.containsMatchIn(value)) return false
    val clean = value.substringBefore('#').trim()
    if (clean.isEmpty() || !EXTERNAL_JS_API.containsMatchIn(clean)) return false
    val uri = runCatching { PublicNetwork.validatePublicUrl(clean) }.getOrNull() ?: return false
    val host = uri.host?.lowercase(Locale.US)?.trimEnd('.') ?: return false
    if (LOCAL_JS_HOST_SUFFIX.containsMatchIn(host)) return false
    val bareHost = host.trimStart('[').trimEnd(']')
    return bareHost.contains(':') || host.contains('.')
}

/** Type-3 script-looking sites that must never fall back to a TVBox JAR. */
internal fun TvBoxSite.isUnsupportedScriptSite(): Boolean {
    if (type != 3 || isJavaScript()) return false
    val value = api.trim()
    if (value.startsWith("assets:", ignoreCase = true)) return true
    return !value.startsWith("csp_", ignoreCase = true) && EXTERNAL_JS_API.containsMatchIn(value)
}

/** The WebView loads only bundled host code. Downloaded scripts execute inside QuickJS WASM. */
internal class TvBoxJsRuntime(private val context: Context) {
    private val main = Handler(Looper.getMainLooper())
    private val lock = Any()
    private var browser: WebView? = null
    private var ready: CountDownLatch? = null
    private var loadError: String? = null
    private var closed = false
    private class PendingReply {
        private val latch = CountDownLatch(1)
        private var value = ""
        private var error: Throwable? = null
        val isDone get() = latch.count == 0L

        @Synchronized fun complete(text: String) {
            if (isDone) return
            value = text
            latch.countDown()
        }

        @Synchronized fun completeExceptionally(failure: Throwable) {
            if (isDone) return
            error = failure
            latch.countDown()
        }

        fun get(timeout: Long, unit: TimeUnit): String {
            if (!latch.await(timeout, unit)) throw IOException("TVBox JavaScript 调用超时")
            error?.let { throw it }
            return value
        }
    }
    private val pending = ConcurrentHashMap<String, PendingReply>()
    private val requests = ConcurrentHashMap<Call, Boolean>()
    private val downloads = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val client = PublicNetwork.publicHttpClientBuilder()
        .callTimeout(15, TimeUnit.SECONDS)
        .build()

    class Bridge(private val owner: TvBoxJsRuntime, private val loaded: CountDownLatch) {
        @JavascriptInterface fun ready() { synchronized(owner.lock) { if (!owner.closed && owner.ready === loaded) loaded.countDown() } }
        @JavascriptInterface fun complete(id: String, text: String, error: String) {
            owner.pending.remove(id)?.let { reply ->
                if (error.isNotEmpty()) reply.completeExceptionally(IOException(error.take(500)))
                else if (text.length > MAX_BYTES) reply.completeExceptionally(IOException("TVBox 脚本响应超出限制"))
                else reply.complete(text)
            }
        }
        @JavascriptInterface fun request(url: String, options: String): String = try {
            require(options.length <= MAX_BYTES) { "TVBox 请求超出限制" }
            owner.fetch(loaded, url, Json.parseObject(options))
        } catch (error: Exception) { Json.stringify(mapOf("error" to (error.message ?: "TVBox 网络请求失败"))) }

        @JavascriptInterface fun requestAsync(id: String, url: String, options: String) {
            owner.downloads.launch {
                val reply = try {
                    require(options.length <= MAX_BYTES)
                    owner.fetch(loaded, url, Json.parseObject(options), danmu = true)
                } catch (_: Exception) {
                    "{\"error\":\"DANMU_REQUEST_FAILED\"}"
                }
                owner.main.post {
                    val view = synchronized(owner.lock) { owner.browser.takeIf { owner.ready === loaded } }
                    view?.evaluateJavascript("window.pandaDanmuReply(${Json.stringify(id)},$reply)", null)
                }
            }
        }
    }

    fun run(source: Map<String, Any?>, call: Map<String, Any?>): String = invoke { id ->
        "window.pandaJsRun($id,${Json.stringify(source)},${Json.stringify(call)})"
    }

    fun danmu(request: Map<String, Any?>): String = invoke { id ->
        "window.pandaDanmuRun($id,${Json.stringify(request)})"
    }

    fun danmuWarmup(): String = invoke { id ->
        "window.pandaDanmuWarmup($id)"
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun invoke(script: (String) -> String): String {
        check(Looper.myLooper() != Looper.getMainLooper()) { "TVBox scripts must run off the UI thread" }
        val loaded = synchronized(lock) {
            check(!closed) { "TVBox JavaScript 引擎已关闭" }
            ready ?: CountDownLatch(1).also { latch ->
                ready = latch
                loadError = null
                main.post {
                    if (synchronized(lock) { closed || ready !== latch }) return@post
                    runCatching {
                        val view = WebView(context.applicationContext)
                        val attached = synchronized(lock) {
                            if (closed || ready !== latch) false else { browser = view; true }
                        }
                        if (!attached) { view.destroy(); return@post }
                        view.settings.apply {
                            javaScriptEnabled = true
                            allowFileAccess = false
                            allowContentAccess = false
                            domStorageEnabled = false
                            setSupportMultipleWindows(false)
                        }
                        view.addJavascriptInterface(Bridge(this, latch), "pandaJs")
                        view.webViewClient = object : WebViewClient() {
                            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                                // Wake pending callers immediately. The next request creates a fresh renderer.
                                synchronized(lock) {
                                    if (browser === view) detachBrowser("TVBox JavaScript 引擎已停止") else null
                                }?.destroy()
                                return true
                            }

                            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
                            @Suppress("DEPRECATION")
                            override fun shouldOverrideUrlLoading(view: WebView, url: String) = true
                            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
                                val address = request.url
                                val path = address.path.orEmpty().trimStart('/')
                                if (address.scheme != "https" || address.host != HOST || request.method != "GET" ||
                                    !path.matches(Regex("[A-Za-z0-9_./-]+")) || path.split('/').any { it == ".." }) return emptyResponse()
                                return runCatching {
                                    val mime = when (path.substringAfterLast('.')) {
                                        "html" -> "text/html"; "js" -> "text/javascript"; "wasm" -> "application/wasm"; else -> "application/octet-stream"
                                    }
                                    WebResourceResponse(mime, "UTF-8", context.assets.open("tvbox-js/$path"))
                                }.getOrElse { emptyResponse() }
                            }
                        }
                        view.loadUrl("https://$HOST/index.html")
                    }.onFailure { synchronized(lock) { if (ready === latch) loadError = it.message }; latch.countDown() }
                }
            }
        }
        check(loaded.await(10, TimeUnit.SECONDS)) { "TVBox JavaScript 引擎加载超时，请检查系统 WebView" }
        synchronized(lock) { loadError?.let { throw IOException("TVBox JavaScript 引擎加载失败: $it") } }
        val id = UUID.randomUUID().toString()
        val result = PendingReply()
        synchronized(lock) {
            check(!closed && ready === loaded) { "TVBox JavaScript 引擎已关闭" }
            pending[id] = result
        }
        val expression = script(Json.stringify(id))
        main.post {
            val view = synchronized(lock) { browser.takeIf { !closed && pending[id] === result } }
            if (view == null) result.completeExceptionally(IOException("TVBox JavaScript 引擎已关闭"))
            else view.evaluateJavascript(expression, null)
        }
        return try { result.get(45, TimeUnit.SECONDS) } finally {
            pending.remove(id)
            if (!result.isDone) main.post {
                val view = synchronized(lock) { browser.takeIf { ready === loaded } }
                view?.evaluateJavascript("window.pandaJsCancel(${Json.stringify(id)})", null)
            }
        }
    }

    private fun fetch(loaded: CountDownLatch, url: String, options: Map<String, Any?>, danmu: Boolean = false): String {
        var address = url
        var method = if (options["method"] == "POST") "POST" else "GET"
        val rawBody = Json.text(options["body"]).orEmpty()
        require(rawBody.length <= MAX_BYTES) { "TVBox 请求超出限制" }
        var headers = Json.row(options["headers"]).mapNotNull { (key, value) ->
            if (value is String && !key.startsWith("X-Panda-", true) && !"$key$value".contains(Regex("[\\r\\n]"))) key to value else null
        }.toMap()
        repeat(6) {
            PublicNetwork.validatePublicUrl(address)
            val request = Request.Builder().url(address).apply {
                headers.forEach { (key, value) -> header(key, value) }
                if (method == "POST") post(rawBody.toRequestBody(headers.entries.firstOrNull { it.key.equals("Content-Type", true) }?.value?.toMediaTypeOrNull()))
            }.build()
            val network = client.newCall(request)
            if (danmu) {
                val timeout = Json.positiveInt(options["timeoutMs"]) ?: 7000
                network.timeout().timeout(timeout.coerceIn(500, 15000).toLong(), TimeUnit.MILLISECONDS)
            }
            synchronized(lock) {
                check(!closed && ready === loaded) { "TVBox JavaScript 引擎已关闭" }
                requests[network] = true
            }
            try { network.execute().use { response ->
                val location = response.header("Location")
                if (response.code in setOf(301, 302, 303, 307, 308) && location != null && (!danmu || options["followRedirects"] != false)) {
                    val next = PublicNetwork.resolveUrl(address, location)
                    headers = PublicNetwork.headersForRedirect(address, next, headers)
                    if (response.code in setOf(301, 302, 303)) method = "GET"
                    address = next
                } else {
                    val bytes = response.body?.byteStream()?.let { input ->
                        val stream = if (danmu && options["decompress"] == "br") BrotliInputStream(input) else input
                        stream.use { PublicNetwork.readLimited(it, -1, MAX_BYTES) }
                    } ?: ByteArray(0)
                    val binary = danmu && options["binary"] == true
                    val reply = mutableMapOf<String, Any>(
                        "text" to if (binary) "" else bytes.toString(Charsets.UTF_8),
                        "url" to address,
                        "status" to response.code,
                        "headers" to response.headers.toMultimap().mapValues { it.value.joinToString(", ") },
                    )
                    if (binary) reply["base64"] = Base64.encodeToString(bytes, Base64.NO_WRAP)
                    return Json.stringify(reply)
                }
            } } finally { requests.remove(network) }
        }
        throw IOException("TVBox 请求重定向次数过多")
    }

    // Called with lock held, before a replacement can register any requests.
    private fun detachBrowser(message: String): WebView? {
        loadError = message
        ready?.countDown()
        ready = null
        requests.keys.forEach { it.cancel() }
        pending.values.forEach { it.completeExceptionally(IOException(message)) }
        pending.clear()
        return browser.also { browser = null }
    }

    fun close() {
        downloads.cancel()
        val view = synchronized(lock) {
            closed = true
            detachBrowser("TVBox 线路已更新")
        }
        main.post { view?.destroy() }
    }

    companion object {
        private const val HOST = "panda-tvbox.invalid"
        private const val MAX_BYTES = 2 * 1024 * 1024
        private fun emptyResponse() = WebResourceResponse("text/plain", "UTF-8", ByteArrayInputStream(ByteArray(0)))
    }
}
