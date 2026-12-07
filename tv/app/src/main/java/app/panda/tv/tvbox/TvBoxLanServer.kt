package app.panda.tv.tvbox

import app.panda.tv.model.Json
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.util.Locale
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Separate listeners for phone pairing and the CatVod player proxy. The proxy is bound to loopback.
 */
class TvBoxLanServer(
    private val tvBoxStore: TvBoxStore,
    private val cloudStore: CloudDriveStore,
    private val liveStore: LiveSourceStore? = null,
    private val onPushRoute: (name: String, url: String, rawJson: String?) -> TvBoxImportResult,
    private val onPushLive: (name: String, url: String, rawJson: String?) -> LiveSourceEntry = { _, _, _ ->
        throw IllegalStateException("直播源导入未配置")
    },
    private val onActivateRoute: (routeId: String, subRouteUrl: String?) -> Unit = { _, _ -> },
    private val onUseBuiltIn: () -> Unit = {},
    private val onDeleteRoute: (routeId: String) -> Unit = {},
    private val onActivateLive: (sourceId: String) -> Unit = {},
    private val onDeleteLive: (sourceId: String) -> Unit = {},
    private val onCloudSaved: (provider: CloudDriveProvider, credential: String, userName: String) -> Unit = { _, _, _ -> },
    private val onCloudDeleted: (provider: CloudDriveProvider) -> Unit = {},
    private val onSearchPushed: (query: String) -> Unit = {},
    private val onProxyRequest: (Map<String, String>) -> Array<Any>? = { null },
    private val lanAddress: () -> String? = { discoverLanIpv4() },
    private val elapsedNanos: () -> Long = System::nanoTime,
) {
    private class Listener(val socket: ServerSocket, workers: Int) {
        val clients = ConcurrentHashMap<Socket, Unit>()
        val pool = Executors.newFixedThreadPool(workers) { runnable ->
            Thread(runnable, "PandaTvHttpWorker").apply { isDaemon = true }
        }

        fun close() {
            runCatching { socket.close() }
            for (client in clients.keys) runCatching { client.close() }
            pool.shutdownNow()
        }
    }

    class Pairing internal constructor(val url: String, val lifetimeMs: Long)

    private class PairingSession(
        val listener: Listener,
        val pairing: Pairing,
        val token: String,
        val expiresAt: Long,
    )

    private val expiration = Executors.newSingleThreadScheduledExecutor { runnable ->
        Thread(runnable, "PandaTvPairingExpiry").apply { isDaemon = true }
    }
    private var expirationTask: java.util.concurrent.ScheduledFuture<*>? = null
    private var proxy: Listener? = null
    @Volatile private var paired: PairingSession? = null

    @Synchronized
    fun startProxy(preferredPort: Int = 9978): Int {
        proxy?.let { return it.socket.localPort }
        val created = Listener(bind(InetAddress.getByName("127.0.0.1"), preferredPort), 8)
        proxy = created
        accept(created, proxyOnly = true)
        return created.socket.localPort
    }

    @Synchronized
    fun startPairing(provider: CloudDriveProvider? = null): Pairing {
        paired?.let { closePairing(it.pairing) }
        val ip = lanAddress() ?: throw IllegalStateException("电视尚未连接到局域网")
        val listener = Listener(bind(InetAddress.getByName(ip), 0), 6)
        val token = UUID.randomUUID().toString()
        val fragment = if (provider == null) "" else "&cloud=${provider.id}"
        val pairing = Pairing("http://$ip:${listener.socket.localPort}/#pair=$token$fragment", PAIRING_MS)
        paired = PairingSession(listener, pairing, token, elapsedNanos() + TimeUnit.MILLISECONDS.toNanos(PAIRING_MS))
        accept(listener, proxyOnly = false)
        expirationTask = expiration.schedule({ closePairing(pairing) }, PAIRING_MS, TimeUnit.MILLISECONDS)
        return pairing
    }

    @Synchronized
    fun closePairing(pairing: Pairing) {
        val session = paired ?: return
        if (session.pairing !== pairing) return
        paired = null
        expirationTask?.cancel(false)
        expirationTask = null
        session.listener.close()
    }

    @Synchronized
    fun stop() {
        paired?.let { closePairing(it.pairing) }
        proxy?.close()
        proxy = null
    }

    private fun bind(address: InetAddress, preferredPort: Int): ServerSocket {
        fun listen(port: Int): ServerSocket = ServerSocket().apply {
            try {
                reuseAddress = true
                bind(InetSocketAddress(address, port))
            } catch (error: Exception) {
                close()
                throw error
            }
        }
        if (preferredPort > 0) {
            try { return listen(preferredPort) } catch (_: java.net.BindException) {
                // The player receives the actual proxy port when the standard port is occupied.
            }
        }
        return listen(0)
    }

    private fun accept(listener: Listener, proxyOnly: Boolean) {
        Thread({
            while (!listener.socket.isClosed) {
                val client = try { listener.socket.accept() } catch (_: java.io.IOException) { break }
                if (listener.clients.size >= MAX_CLIENTS || listener.socket.isClosed) {
                    runCatching { client.close() }
                    continue
                }
                listener.clients[client] = Unit
                try {
                    listener.pool.execute {
                        try {
                            if (!listener.socket.isClosed) handleClient(client, listener, proxyOnly)
                        } catch (_: Exception) {
                            // A phone or player may disconnect before completing a request.
                        } finally {
                            listener.clients.remove(client)
                            runCatching { client.close() }
                        }
                    }
                } catch (_: java.util.concurrent.RejectedExecutionException) {
                    listener.clients.remove(client)
                    runCatching { client.close() }
                }
            }
        }, "PandaTvHttpListener").apply { isDaemon = true; start() }
    }

    private fun handleClient(socket: Socket, listener: Listener, proxyOnly: Boolean) {
        socket.use { s ->
            s.soTimeout = 15_000
            val input = BufferedInputStream(s.getInputStream())
            val output = s.getOutputStream()
            val req = readRequest(input) ?: return
            try {
                if (proxyOnly) {
                    val port = listener.socket.localPort
                    val localHost = req.headers["host"] in setOf("127.0.0.1:$port", "localhost:$port")
                    if (req.path != "/proxy" || !localHost || req.headers.containsKey("origin") ||
                        req.headers["sec-fetch-site"] == "cross-site" || req.method !in setOf("GET", "HEAD", "POST")) {
                        writeResponse(output, 404, "text/plain", ByteArray(0), responseHeaders)
                        return
                    }
                    dispatchProxy(req, output)
                    return
                }
                val session = paired
                val host = "${listener.socket.inetAddress.hostAddress}:${listener.socket.localPort}"
                if (session?.listener !== listener || elapsedNanos() - session.expiresAt >= 0 ||
                    req.headers["host"] != host || (req.headers["origin"]?.let { it != "http://$host" } == true)) {
                    writeJson(output, 403, mapOf("ok" to false, "error" to "配对已失效，请重新扫码"))
                    return
                }
                if (req.path.startsWith("/api/") && !MessageDigest.isEqual(
                        session.token.toByteArray(Charsets.US_ASCII),
                        req.headers["x-panda-pairing"].orEmpty().toByteArray(Charsets.US_ASCII),
                    )) {
                    writeJson(output, 401, mapOf("ok" to false, "error" to "请扫描电视上的配对二维码"))
                    return
                }
                dispatch(req, output)
            } catch (e: Exception) {
                writeJson(output, 400, linkedMapOf("ok" to false, "error" to (e.message ?: "请求处理失败")))
            }
        }
    }

    private fun dispatch(req: HttpReq, out: OutputStream) {
        when {
            (req.path == "/" || req.path == "/index.html") && req.method == "GET" -> {
                writeResponse(out, 200, "text/html; charset=utf-8", WEB_CONSOLE_HTML.toByteArray(Charsets.UTF_8), consoleHeaders)
            }
            req.path == "/api/status" && req.method == "GET" -> {
                val tvState = tvBoxStore.get()
                val clouds = cloudStore.all()
                val body = linkedMapOf<String, Any?>(
                    "ok" to true,
                    "activeRouteId" to tvState.activeRouteId,
                    "routes" to tvState.routes.map { r ->
                        linkedMapOf<String, Any?>(
                            "id" to r.id,
                            "name" to r.name,
                            "url" to r.url,
                            "isMultiRepo" to r.isMultiRepo,
                            "activeSubRouteUrl" to r.activeSubRouteUrl,
                            "siteCount" to r.siteCount,
                            "subRoutes" to r.subRoutes.map { sr -> linkedMapOf("name" to sr.name, "url" to sr.url) },
                        )
                    },
                    "clouds" to CloudDriveProvider.values().map { p ->
                        val acc = clouds[p]
                        linkedMapOf<String, Any?>(
                            "id" to p.id,
                            "name" to p.displayName,
                            "kind" to p.credentialKind,
                            "loggedIn" to (acc != null),
                            "userName" to (acc?.userName.orEmpty()),
                            "masked" to (acc?.maskedCredential().orEmpty()),
                        )
                    },
                    "liveSources" to (liveStore?.get()?.sources ?: emptyList()).map { source ->
                        linkedMapOf<String, Any?>(
                            "id" to source.id,
                            "name" to source.name,
                            "url" to source.url,
                            "channelCount" to source.channelCount,
                            "groupCount" to source.groupCount,
                        )
                    },
                    "activeLiveSourceId" to liveStore?.get()?.activeSourceId,
                )
                writeJson(out, 200, body)
            }
            req.path == "/api/live/push" && req.method == "POST" -> {
                val body = Json.parseObject(req.body.toString(Charsets.UTF_8))
                val name = Json.text(body["name"]).orEmpty().trim()
                val url = Json.text(body["url"]).orEmpty().trim()
                val rawJson = Json.text(body["rawJson"])?.trim()?.takeIf { it.isNotEmpty() }
                if (url.isEmpty() && rawJson == null) {
                    writeJson(out, 400, linkedMapOf("ok" to false, "error" to "请提供直播源地址或 M3U/TXT/TVBox JSON 内容"))
                    return
                }
                val saved = onPushLive(name, url, rawJson)
                writeJson(
                    out,
                    200,
                    linkedMapOf(
                        "ok" to true,
                        "kind" to "live",
                        "live" to linkedMapOf(
                            "id" to saved.id,
                            "name" to saved.name,
                            "channelCount" to saved.channelCount,
                            "groupCount" to saved.groupCount,
                        ),
                    ),
                )
            }
            req.path == "/api/live/activate" && req.method == "POST" -> {
                val body = Json.parseObject(req.body.toString(Charsets.UTF_8))
                val id = Json.text(body["id"]).orEmpty().trim()
                if (id.isEmpty()) {
                    writeJson(out, 400, linkedMapOf("ok" to false, "error" to "缺少直播源 ID"))
                    return
                }
                onActivateLive(id)
                writeJson(out, 200, linkedMapOf("ok" to true))
            }
            req.path == "/api/live/delete" && req.method == "POST" -> {
                val body = Json.parseObject(req.body.toString(Charsets.UTF_8))
                val id = Json.text(body["id"]).orEmpty().trim()
                if (id.isNotEmpty()) onDeleteLive(id)
                writeJson(out, 200, linkedMapOf("ok" to true))
            }
            req.path == "/api/route/push" && req.method == "POST" -> {
                val body = Json.parseObject(req.body.toString(Charsets.UTF_8))
                val name = Json.text(body["name"]).orEmpty().trim()
                val url = Json.text(body["url"]).orEmpty().trim()
                val rawJson = Json.text(body["rawJson"])?.trim()?.takeIf { it.isNotEmpty() }
                if (url.isEmpty() && rawJson == null) {
                    writeJson(out, 400, linkedMapOf("ok" to false, "error" to "请提供 TVBox 线路地址或 JSON 配置"))
                    return
                }
                val result = onPushRoute(name, url, rawJson)
                writeJson(
                    out,
                    200,
                    linkedMapOf(
                        "ok" to true,
                        "kind" to when {
                            result.hasRoute && result.hasLive -> "both"
                            result.hasLive -> "live"
                            else -> "route"
                        },
                        "message" to when {
                            result.hasRoute && result.hasLive -> "线路与 ${result.channelCount} 个直播频道推送成功！"
                            result.hasLive -> "直播源推送成功！共 ${result.channelCount} 个频道 / ${result.groupCount} 个分组"
                            else -> "线路推送成功！"
                        },
                        "route" to result.route?.let { saved ->
                            linkedMapOf(
                                "id" to saved.id,
                                "name" to saved.name,
                                "url" to saved.url,
                                "isMultiRepo" to saved.isMultiRepo,
                                "siteCount" to saved.siteCount,
                            )
                        },
                        "live" to result.liveSource?.let { saved ->
                            linkedMapOf(
                                "id" to saved.id,
                                "name" to saved.name,
                                "channelCount" to saved.channelCount,
                                "groupCount" to saved.groupCount,
                            )
                        },
                    ),
                )
            }
            req.path == "/api/route/activate" && req.method == "POST" -> {
                val body = Json.parseObject(req.body.toString(Charsets.UTF_8))
                val id = Json.text(body["id"]).orEmpty().trim()
                val subUrl = Json.text(body["subRouteUrl"])?.trim()?.takeIf { it.isNotEmpty() }
                if (id.isEmpty()) {
                    writeJson(out, 400, linkedMapOf("ok" to false, "error" to "缺少线路 ID"))
                    return
                }
                onActivateRoute(id, subUrl)
                writeJson(out, 200, linkedMapOf("ok" to true))
            }
            req.path == "/api/route/builtin" && req.method == "POST" -> {
                onUseBuiltIn()
                writeJson(out, 200, linkedMapOf("ok" to true))
            }
            req.path == "/api/route/delete" && req.method == "POST" -> {
                val body = Json.parseObject(req.body.toString(Charsets.UTF_8))
                val id = Json.text(body["id"]).orEmpty().trim()
                if (id.isNotEmpty()) onDeleteRoute(id)
                writeJson(out, 200, linkedMapOf("ok" to true))
            }
            req.path == "/api/cloud/save" && req.method == "POST" -> {
                val body = Json.parseObject(req.body.toString(Charsets.UTF_8))
                val provider = CloudDriveProvider.fromId(Json.text(body["provider"]))
                    ?: run {
                        writeJson(out, 400, linkedMapOf("ok" to false, "error" to "不支持的网盘类型"))
                        return
                    }
                val credential = Json.text(body["credential"]).orEmpty().trim()
                val userName = Json.text(body["userName"]).orEmpty().trim()
                if (credential.isEmpty()) {
                    writeJson(out, 400, linkedMapOf("ok" to false, "error" to "凭证内容不能为空"))
                    return
                }
                onCloudSaved(provider, credential, userName)
                writeJson(out, 200, linkedMapOf("ok" to true, "provider" to provider.id))
            }
            req.path == "/api/cloud/delete" && req.method == "POST" -> {
                val body = Json.parseObject(req.body.toString(Charsets.UTF_8))
                val provider = CloudDriveProvider.fromId(Json.text(body["provider"]))
                if (provider != null) onCloudDeleted(provider)
                writeJson(out, 200, linkedMapOf("ok" to true))
            }
            req.path == "/api/search/push" && req.method == "POST" -> {
                val body = Json.parseObject(req.body.toString(Charsets.UTF_8))
                val q = Json.text(body["query"]).orEmpty().trim()
                if (q.isNotEmpty()) onSearchPushed(q)
                writeJson(out, 200, linkedMapOf("ok" to true))
            }
            else -> writeResponse(out, 404, "text/plain; charset=utf-8", "Not Found".toByteArray(), responseHeaders)
        }
    }

    private fun dispatchProxy(req: HttpReq, out: OutputStream) {
        val params = LinkedHashMap<String, String>(req.query)
        for ((k, v) in req.headers) params[k] = v
        req.headers["range"]?.let { params["Range"] = it }
        req.headers["user-agent"]?.let { params["User-Agent"] = it }
        req.headers["referer"]?.let { params["Referer"] = it }
        if (req.body.isNotEmpty()) params["postData"] = req.body.toString(Charsets.UTF_8)
        val result = onProxyRequest(params)
        if (result == null || result.size < 3) {
            writeResponse(out, 404, "text/plain; charset=utf-8", "Not Found".toByteArray(), responseHeaders)
            return
        }
        val code = (result[0] as? Number)?.toInt() ?: 200
        val mime = result[1]?.toString().orEmpty().ifBlank { "application/octet-stream" }
        val payload = result[2]
        val extraHeaders = LinkedHashMap<String, String>(responseHeaders)
        val rawHeaders = result.getOrNull(3) as? Map<*, *>
        if (rawHeaders != null) {
            for ((k, v) in rawHeaders) {
                if (k != null && v != null) extraHeaders[k.toString()] = v.toString()
            }
        }
        if (req.method == "HEAD") {
            if (payload is InputStream) runCatching { payload.close() }
            writeResponse(out, code, mime, ByteArray(0), extraHeaders)
        } else {
            when (payload) {
                is InputStream -> streamResponse(out, code, mime, payload, extraHeaders)
                is ByteArray -> writeResponse(out, code, mime, payload, extraHeaders)
                is String -> writeResponse(out, code, mime, payload.toByteArray(Charsets.UTF_8), extraHeaders)
                else -> writeResponse(out, code, mime, ByteArray(0), extraHeaders)
            }
        }
    }

    private fun writeJson(out: OutputStream, status: Int, data: Map<String, Any?>) {
        val bytes = Json.stringify(data).toByteArray(Charsets.UTF_8)
        writeResponse(out, status, "application/json; charset=utf-8", bytes, responseHeaders)
    }

    private fun writeResponse(
        out: OutputStream,
        status: Int,
        contentType: String,
        body: ByteArray,
        headers: Map<String, String>,
    ) {
        try {
            val sb = StringBuilder()
            sb.append("HTTP/1.1 ").append(status).append(' ').append(statusText(status)).append("\r\n")
            sb.append("Content-Type: ").append(contentType).append("\r\n")
            sb.append("Content-Length: ").append(body.size).append("\r\n")
            sb.append("Connection: close\r\n")
            for ((k, v) in headers) {
                if (!k.equals("Content-Length", true) && !k.equals("Content-Type", true)) {
                    sb.append(k).append(": ").append(v).append("\r\n")
                }
            }
            sb.append("\r\n")
            out.write(sb.toString().toByteArray(Charsets.US_ASCII))
            if (body.isNotEmpty()) out.write(body)
            out.flush()
        } catch (_: Exception) {
            // The requesting browser or player closed its socket.
        }
    }

    private fun streamResponse(
        out: OutputStream,
        status: Int,
        contentType: String,
        stream: InputStream,
        headers: Map<String, String>,
    ) {
        stream.use { input ->
            try {
                val sb = StringBuilder()
                sb.append("HTTP/1.1 ").append(status).append(' ').append(statusText(status)).append("\r\n")
                sb.append("Content-Type: ").append(contentType).append("\r\n")
                sb.append("Connection: close\r\n")
                for ((k, v) in headers) {
                    if (!k.equals("Content-Type", true)) {
                        sb.append(k).append(": ").append(v).append("\r\n")
                    }
                }
                sb.append("\r\n")
                out.write(sb.toString().toByteArray(Charsets.US_ASCII))
                val buf = ByteArray(32 * 1024)
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    if (n > 0) out.write(buf, 0, n)
                }
                out.flush()
            } catch (_: Exception) {
                // Client closed range stream early (normal during ExoPlayer seek/probe).
            }
        }
    }

    private val responseHeaders = mapOf(
        "Cache-Control" to "no-store",
        "X-Content-Type-Options" to "nosniff",
    )
    private val consoleHeaders = responseHeaders + mapOf(
        "Content-Security-Policy" to "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        "Referrer-Policy" to "no-referrer",
        "X-Frame-Options" to "DENY",
    )

    private data class HttpReq(
        val method: String,
        val path: String,
        val query: Map<String, String>,
        val headers: Map<String, String>,
        val body: ByteArray,
    )

    private fun readRequest(input: BufferedInputStream): HttpReq? {
        val headerBuf = ByteArrayOutputStream()
        var matched = 0
        var b: Int
        while (headerBuf.size() < 64 * 1024) {
            b = input.read()
            if (b < 0) break
            headerBuf.write(b)
            matched = when {
                (matched == 0 || matched == 2) && b == '\r'.code -> matched + 1
                (matched == 1 || matched == 3) && b == '\n'.code -> matched + 1
                else -> 0
            }
            if (matched == 4) break
        }
        if (matched != 4) return null
        val headerText = headerBuf.toByteArray().toString(Charsets.UTF_8)
        val lines = headerText.split("\r\n")
        val first = lines.firstOrNull()?.split(' ') ?: return null
        if (first.size < 2) return null
        val method = first[0].uppercase(Locale.US)
        val rawTarget = first[1]
        val qIdx = rawTarget.indexOf('?')
        val path = if (qIdx >= 0) rawTarget.substring(0, qIdx) else rawTarget
        val query = LinkedHashMap<String, String>()
        if (qIdx >= 0 && qIdx + 1 < rawTarget.length) {
            for (part in rawTarget.substring(qIdx + 1).split('&')) {
                val eq = part.indexOf('=')
                if (eq > 0) {
                    val k = runCatching { URLDecoder.decode(part.substring(0, eq), "UTF-8") }.getOrDefault(part.substring(0, eq))
                    val v = runCatching { URLDecoder.decode(part.substring(eq + 1), "UTF-8") }.getOrDefault(part.substring(eq + 1))
                    query[k] = v
                }
            }
        }
        val headers = LinkedHashMap<String, String>()
        var contentLength = 0
        for (i in 1 until lines.size) {
            val line = lines[i]
            if (line.isEmpty()) break
            val colon = line.indexOf(':')
            if (colon > 0) {
                val k = line.substring(0, colon).trim().lowercase(Locale.US)
                val v = line.substring(colon + 1).trim()
                headers[k] = v
                if (k == "content-length") {
                    contentLength = v.toIntOrNull()?.takeIf { it in 0..2 * 1024 * 1024 } ?: return null
                }
            }
        }
        val body = if (contentLength > 0) {
            val data = ByteArray(contentLength)
            var off = 0
            while (off < contentLength) {
                val n = input.read(data, off, contentLength - off)
                if (n <= 0) break
                off += n
            }
            if (off != contentLength) return null
            data
        } else ByteArray(0)
        return HttpReq(method, path, query, headers, body)
    }

    private fun statusText(code: Int): String = when (code) {
        200 -> "OK"
        204 -> "No Content"
        206 -> "Partial Content"
        302 -> "Found"
        400 -> "Bad Request"
        401 -> "Unauthorized"
        403 -> "Forbidden"
        404 -> "Not Found"
        else -> "Status"
    }

    companion object {
        private const val PAIRING_MS = 5 * 60_000L
        private const val MAX_CLIENTS = 32
        fun discoverLanIpv4(): String? {
            return try {
                val interfaces = NetworkInterface.getNetworkInterfaces() ?: return null
                var fallback: String? = null
                while (interfaces.hasMoreElements()) {
                    val nif = interfaces.nextElement()
                    if (!nif.isUp || nif.isLoopback || nif.isVirtual) continue
                    val name = nif.name.lowercase(Locale.US)
                    val addrs = nif.inetAddresses
                    while (addrs.hasMoreElements()) {
                        val addr = addrs.nextElement()
                        if (addr is Inet4Address && !addr.isLoopbackAddress) {
                            val ip = addr.hostAddress ?: continue
                            if (name.startsWith("wlan") || name.startsWith("eth")) return ip
                            if (fallback == null) fallback = ip
                        }
                    }
                }
                fallback
            } catch (_: Exception) {
                null
            }
        }

        private val WEB_CONSOLE_HTML = """
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1" />
<title>Panda TV 扫码配置中心</title>
<style>
  :root{--bg:#0e0d0b;--card:#171613;--line:#2d2a26;--text:#efeae2;--sub:#a9a398;--accent:#79d4a1;--danger:#f3705e}
  *{box-sizing:border-box} body{margin:0;background:var(--bg);color:var(--text);font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;padding:16px}
  .wrap{max-width:560px;margin:0 auto}
  h1{font-size:20px;margin:4px 0 4px} .sub{color:var(--sub);font-size:13px;margin:0 0 16px}
  .tabs{display:flex;gap:8px;margin-bottom:14px}
  .tab{flex:1;padding:10px;border-radius:999px;border:1px solid var(--line);background:var(--card);color:var(--sub);font-weight:600;cursor:pointer}
  .tab.active{background:rgba(121,212,161,.16);border-color:var(--accent);color:var(--accent)}
  .card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px;margin-bottom:14px}
  label{display:block;font-size:13px;color:var(--sub);margin:10px 0 6px}
  input,textarea,select{width:100%;padding:10px 12px;border-radius:10px;border:1px solid var(--line);background:#0e0d0b;color:var(--text);font-size:14px}
  textarea{min-height:84px;resize:vertical}
  .row{display:flex;gap:8px;margin-top:12px}
  .btn{padding:10px 16px;border-radius:999px;border:none;font-weight:600;font-size:14px;cursor:pointer}
  .btn-primary{background:var(--accent);color:#0e0d0b;flex:1}
  .btn-ghost{background:#24221e;color:var(--text)}
  .btn-danger{background:rgba(243,112,94,.16);color:var(--danger)}
  .item{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 0;border-bottom:1px solid var(--line)}
  .item:last-child{border-bottom:none}
  .item-title{font-weight:600;font-size:14px} .item-meta{font-size:12px;color:var(--sub);word-break:break-all}
  .badge{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;background:rgba(121,212,161,.18);color:var(--accent);margin-left:6px}
  .toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#23211d;border:1px solid var(--accent);color:var(--text);padding:10px 18px;border-radius:999px;font-size:13px;display:none}
  .hidden{display:none}
</style>
</head>
<body>
<div class="wrap">
  <h1>Panda TV 扫码推送中心</h1>
  <p class="sub">同 WiFi 推送 TVBox 线路、直播源与网盘凭证</p>
  <div class="tabs">
    <button class="tab active" id="tab-route" onclick="switchTab('route')">TVBox 线路</button>
    <button class="tab" id="tab-live" onclick="switchTab('live')">直播源</button>
    <button class="tab" id="tab-cloud" onclick="switchTab('cloud')">网盘凭证</button>
    <button class="tab" id="tab-search" onclick="switchTab('search')">快捷搜索</button>
  </div>

  <div id="pane-route">
    <div class="card">
      <label>线路名称（可选）</label>
      <input id="routeName" placeholder="例如：肥猫线路 / 王二小线路" />
      <label>TVBox 仓库 / 线路地址（支持单仓、多仓 JSON，也支持只含 lives 的直播配置）</label>
      <input id="routeUrl" placeholder="https://example.com/tvbox.json" />
      <label>或直接粘贴 JSON 配置（可选，留空则拉取上方地址）</label>
      <textarea id="routeJson" placeholder='{"spider":"...","sites":[...]}'></textarea>
      <div class="row">
        <button class="btn btn-primary" onclick="pushRoute()">推送并启用线路</button>
      </div>
    </div>
    <div class="card">
      <div class="item-title" style="margin-bottom:8px">已保存线路</div>
      <div id="routeList"><div class="item-meta">加载中…</div></div>
    </div>
  </div>

  <div id="pane-live" class="hidden">
    <div class="card">
      <label>直播源名称（可选）</label>
      <input id="liveName" placeholder="例如：央视频道 / IPTV 直播" />
      <label>直播源地址（支持 M3U / M3U8 / TXT / TVBox JSON 的 lives 配置）</label>
      <input id="liveUrl" placeholder="https://example.com/live.m3u 或 https://example.com/tvbox.json" />
      <label>或直接粘贴 M3U / TXT / TVBox JSON（可选）</label>
      <textarea id="liveText" placeholder="#EXTM3U&#10;#EXTINF:-1 group-title=&quot;央视频道&quot;,CCTV1&#10;http://..."></textarea>
      <div class="row">
        <button class="btn btn-primary" onclick="pushLive()">导入直播源</button>
      </div>
    </div>
    <div class="card">
      <div class="item-title" style="margin-bottom:8px">已导入直播源</div>
      <div id="liveList"><div class="item-meta">加载中…</div></div>
    </div>
  </div>

  <div id="pane-cloud" class="hidden">
    <div class="card">
      <label>选择网盘</label>
      <select id="cloudProvider"></select>
      <label>备注账号名（可选）</label>
      <input id="cloudUser" placeholder="例如：我的夸克账号" />
      <label id="cloudCredLabel">Cookie / Refresh Token</label>
      <textarea id="cloudCred" placeholder="粘贴网盘 Cookie 或 Refresh Token"></textarea>
      <div class="row">
        <button class="btn btn-primary" onclick="saveCloud()">推送并同步到电视</button>
      </div>
    </div>
    <div class="card">
      <div class="item-title" style="margin-bottom:8px">网盘登录状态</div>
      <div id="cloudList"><div class="item-meta">加载中…</div></div>
    </div>
  </div>

  <div id="pane-search" class="hidden">
    <div class="card">
      <label>推送搜索词到电视</label>
      <input id="searchQuery" placeholder="输入片名或演员名" />
      <div class="row">
        <button class="btn btn-primary" onclick="pushSearch()">发送到电视搜索</button>
      </div>
    </div>
  </div>
</div>
<div class="toast" id="toast"></div>
<script>
const pairing = new URLSearchParams(location.hash.slice(1));
const pairToken = pairing.get('pair');
let statusData = null;
function toast(msg){const el=document.getElementById('toast');el.textContent=msg;el.style.display='block';clearTimeout(el._t);el._t=setTimeout(()=>el.style.display='none',2600)}
function switchTab(name){
  ['route','live','cloud','search'].forEach(k=>{
    document.getElementById('pane-'+k).classList.toggle('hidden',k!==name);
    document.getElementById('tab-'+k).classList.toggle('active',k===name);
  });
}
async function loadStatus(){
  statusData = await request('/api/status');
  if(!statusData.ok){
    document.getElementById('routeList').textContent=statusData.error;
    return;
  }
  renderRoutes();
  renderLives();
  renderClouds();
}
async function request(path, body){
  if(!pairToken) return {ok:false,error:'请扫描电视上的配对二维码'};
  try {
    const headers = {'X-Panda-Pairing':pairToken};
    const options = {headers,cache:'no-store',redirect:'error'};
    if(body !== undefined){
      options.method = 'POST';
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    return await (await fetch(path,options)).json();
  } catch {
    return {ok:false,error:'无法连接电视，请确认同一网络并重新扫码'};
  }
}
async function change(path, body, message, refresh = true){
  const data = await request(path,body);
  toast(data.ok ? message : (data.error || '操作失败'));
  if(data.ok && refresh) await loadStatus();
}
function renderRoutes(){
  const box = document.getElementById('routeList');
  if(!statusData){ box.innerHTML='<div class="item-meta">加载中…</div>'; return; }
  const isBuiltIn = !statusData.activeRouteId;
  const builtInRow = '<div class="item"><div><div class="item-title">内置默认线路'+(isBuiltIn?'<span class="badge">当前使用</span>':'')+'</div><div class="item-meta">默认播放片源，未启用自定义线路时自动使用</div></div>'
    + '<div style="display:flex;gap:6px">'+(isBuiltIn?'':'<button class="btn btn-ghost" onclick="useBuiltIn()">切回内置</button>')+'</div></div>';
  const customRows = (statusData.routes||[]).map(r=>{
    const active = r.id === statusData.activeRouteId;
    const sub = r.isMultiRepo ? ('多仓 · ' + (r.subRoutes||[]).length + ' 条线路') : ('站点数 ' + (r.siteCount||0));
    return '<div class="item"><div><div class="item-title">'+esc(r.name)+(active?'<span class="badge">当前使用</span>':'')+'</div><div class="item-meta">'+esc(r.url||'本地 JSON')+' · '+sub+'</div></div>'
      + '<div style="display:flex;gap:6px">'
      + (active?'':'<button class="btn btn-ghost" onclick="activateRoute(\''+esc(r.id)+'\')">启用</button>')
      + '<button class="btn btn-danger" onclick="deleteRoute(\''+esc(r.id)+'\')">删除</button></div></div>';
  }).join('');
  box.innerHTML = builtInRow + customRows;
}
function renderLives(){
  const box = document.getElementById('liveList');
  if(!statusData){ box.innerHTML='<div class="item-meta">加载中…</div>'; return; }
  const lives = statusData.liveSources || [];
  if(!lives.length){ box.innerHTML='<div class="item-meta">暂未导入直播源。导入后电视导航栏会自动出现「直播」分类。</div>'; return; }
  box.innerHTML = lives.map(s=>{
    const active = s.id === statusData.activeLiveSourceId;
    const meta = (s.channelCount||0) + ' 个频道 · ' + (s.groupCount||0) + ' 个分组';
    return '<div class="item"><div><div class="item-title">'+esc(s.name)+(active?'<span class="badge">当前使用</span>':'')+'</div><div class="item-meta">'+esc(s.url||'本地导入')+' · '+meta+'</div></div>'
      + '<div style="display:flex;gap:6px">'
      + (active?'':'<button class="btn btn-ghost" onclick="activateLive(\''+esc(s.id)+'\')">启用</button>')
      + '<button class="btn btn-danger" onclick="deleteLive(\''+esc(s.id)+'\')">删除</button></div></div>';
  }).join('');
}
function renderClouds(){
  const sel = document.getElementById('cloudProvider');
  const prev = sel.value;
  sel.innerHTML = (statusData.clouds||[]).map(c=>'<option value="'+esc(c.id)+'">'+esc(c.name)+' ('+esc(c.kind)+')</option>').join('');
  if(prev) sel.value = prev;
  const box = document.getElementById('cloudList');
  box.innerHTML = (statusData.clouds||[]).map(c=>'<div class="item"><div><div class="item-title">'+esc(c.name)+(c.loggedIn?'<span class="badge">已登录</span>':'')+'</div><div class="item-meta">'+(c.loggedIn?esc((c.userName?c.userName+' · ':'')+c.masked):'未登录')+'</div></div>'
    + (c.loggedIn?'<button class="btn btn-danger" onclick="deleteCloud(\''+esc(c.id)+'\')">退出</button>':'')+'</div>').join('');
}
function esc(s){return String(s||'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]))}
async function pushRoute(){
  const name=document.getElementById('routeName').value.trim();
  const url=document.getElementById('routeUrl').value.trim();
  const rawJson=document.getElementById('routeJson').value.trim();
  if(!url && !rawJson){ toast('请填写线路地址或粘贴 JSON'); return; }
  toast('正在解析并推送线路…');
  const data = await request('/api/route/push',{name,url,rawJson});
  if(data.ok){ toast(data.message||'推送成功！'); document.getElementById('routeName').value=''; document.getElementById('routeUrl').value=''; document.getElementById('routeJson').value=''; loadStatus(); }
  else toast('失败：'+(data.error||'未知错误'));
}
async function pushLive(){
  const name=document.getElementById('liveName').value.trim();
  const url=document.getElementById('liveUrl').value.trim();
  const rawJson=document.getElementById('liveText').value.trim();
  if(!url && !rawJson){ toast('请填写直播源地址或粘贴内容'); return; }
  toast('正在解析直播源…');
  const data = await request('/api/live/push',{name,url,rawJson});
  if(data.ok){ toast('直播源导入成功：'+(data.live?.channelCount||0)+' 个频道'); document.getElementById('liveName').value=''; document.getElementById('liveUrl').value=''; document.getElementById('liveText').value=''; loadStatus(); }
  else toast('失败：'+(data.error||'未知错误'));
}
async function activateLive(id){
  await change('/api/live/activate',{id},'已切换直播源');
}
async function deleteLive(id){
  await change('/api/live/delete',{id},'已删除直播源');
}
async function activateRoute(id){
  await change('/api/route/activate',{id},'已切换线路');
}
async function useBuiltIn(){
  await change('/api/route/builtin',{},'已切回内置默认线路');
}
async function deleteRoute(id){
  await change('/api/route/delete',{id},'已删除线路');
}
async function saveCloud(){
  const provider=document.getElementById('cloudProvider').value;
  const userName=document.getElementById('cloudUser').value.trim();
  const credential=document.getElementById('cloudCred').value.trim();
  if(!credential){ toast('请填写网盘凭证'); return; }
  const data = await request('/api/cloud/save',{provider,userName,credential});
  if(data.ok){ toast('网盘凭证已同步到电视！'); document.getElementById('cloudCred').value=''; loadStatus(); }
  else toast('保存失败：'+(data.error||'未知错误'));
}
async function deleteCloud(provider){
  await change('/api/cloud/delete',{provider},'已清除凭证');
}
async function pushSearch(){
  const query=document.getElementById('searchQuery').value.trim();
  if(!query){ toast('请输入搜索词'); return; }
  await change('/api/search/push',{query},'已发送搜索请求到电视',false);
}
const provider = pairing.get('cloud');
if(provider){
  switchTab('cloud');
  loadStatus().then(()=>{if(statusData.ok)document.getElementById('cloudProvider').value=provider;});
} else { loadStatus(); }
</script>
</body>
</html>
        """.trimIndent()
    }
}
