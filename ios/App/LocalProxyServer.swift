import Compression
import Foundation
import Network
import Security

struct NativeActionEvent {
  let name: String
  let payload: [String: Any]
}

private final class NoRedirectSessionDelegate: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}

final class LocalProxyServer {
  let sessionSecret: String
  let platformName: String
  let appVersion: String
  let webRoot: URL
  let storageRoot: URL

  var onNativeAction: ((NativeActionEvent) -> Void)?

  private var listener: NWListener?
  private let queue = DispatchQueue(label: "app.panda.ios.proxy", qos: .userInitiated, attributes: .concurrent)
  private let stateLock = NSLock()
  private var playlists: [String: String] = [:]
  private var playlistOrder: [String] = []
  private let maxPlaylists = 32
  private let noRedirectDelegate = NoRedirectSessionDelegate()
  private lazy var redirectSession: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.httpShouldSetCookies = false
    config.httpCookieAcceptPolicy = .never
    config.requestCachePolicy = .reloadIgnoringLocalCacheData
    config.urlCache = nil
    config.timeoutIntervalForRequest = 20
    config.timeoutIntervalForResource = 45
    return URLSession(configuration: config)
  }()
  private lazy var noRedirectSession: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.httpShouldSetCookies = false
    config.httpCookieAcceptPolicy = .never
    config.requestCachePolicy = .reloadIgnoringLocalCacheData
    config.urlCache = nil
    config.timeoutIntervalForRequest = 20
    config.timeoutIntervalForResource = 45
    return URLSession(configuration: config, delegate: noRedirectDelegate, delegateQueue: nil)
  }()

  private(set) var port: UInt16 = 0

  var origin: String {
    "http://127.0.0.1:\(port)"
  }

  init(
    webRoot: URL,
    storageRoot: URL,
    platformName: String,
    appVersion: String,
    sessionSecret: String = LocalProxyServer.generateSecret()
  ) {
    self.webRoot = webRoot.standardizedFileURL
    self.storageRoot = storageRoot.standardizedFileURL
    self.platformName = platformName
    self.appVersion = appVersion
    self.sessionSecret = sessionSecret
    try? FileManager.default.createDirectory(at: self.storageRoot, withIntermediateDirectories: true)
  }

  deinit {
    stop()
  }

  @discardableResult
  func start() throws -> UInt16 {
    if port != 0, listener != nil { return port }
    let params = NWParameters.tcp
    params.allowLocalEndpointReuse = true
    params.requiredLocalEndpoint = NWEndpoint.hostPort(host: .ipv4(.loopback), port: .any)

    let nwListener = try NWListener(using: params)
    let readySem = DispatchSemaphore(value: 0)
    var startError: Error?

    nwListener.stateUpdateHandler = { [weak self] state in
      switch state {
      case .ready:
        if let actualPort = nwListener.port?.rawValue {
          self?.port = actualPort
        }
        readySem.signal()
      case .failed(let error):
        startError = error
        readySem.signal()
      default:
        break
      }
    }

    nwListener.newConnectionHandler = { [weak self] connection in
      self?.handleConnection(connection)
    }

    self.listener = nwListener
    nwListener.start(queue: queue)

    if readySem.wait(timeout: .now() + 5) == .timedOut {
      nwListener.cancel()
      throw NSError(domain: "LocalProxyServer", code: -1, userInfo: [NSLocalizedDescriptionKey: "Timed out starting loopback proxy"])
    }
    if let err = startError {
      nwListener.cancel()
      throw err
    }
    guard port != 0 else {
      nwListener.cancel()
      throw NSError(domain: "LocalProxyServer", code: -2, userInfo: [NSLocalizedDescriptionKey: "Failed to bind loopback port"])
    }
    return port
  }

  func stop() {
    listener?.cancel()
    listener = nil
    port = 0
  }

  // MARK: - Connection & HTTP Parsing

  private func handleConnection(_ connection: NWConnection) {
    connection.start(queue: queue)
    readRequest(on: connection, buffer: Data(), expectedTotal: nil)
  }

  private func readRequest(on connection: NWConnection, buffer: Data, expectedTotal: Int?) {
    let maxRequestBytes = 8 * 1024 * 1024
    connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, isComplete, error in
      guard let self else {
        connection.cancel()
        return
      }
      if error != nil {
        connection.cancel()
        return
      }
      var next = buffer
      if let chunk = data, !chunk.isEmpty {
        next.append(chunk)
      }
      if next.count > maxRequestBytes {
        self.sendResponse(connection, status: 413, headers: ["Content-Type": "text/plain"], body: Data("Payload Too Large".utf8))
        return
      }

      var total = expectedTotal
      if total == nil, let sepRange = next.range(of: Data("\r\n\r\n".utf8)) {
        let headerData = next.subdata(in: 0..<sepRange.lowerBound)
        let contentLength = self.parseContentLength(headerData)
        total = sepRange.upperBound + max(0, contentLength)
      }

      if let required = total, next.count >= required {
        let fullData = next.prefix(required)
        self.dispatchRawHTTP(Data(fullData), on: connection)
        return
      }

      if isComplete {
        if !next.isEmpty {
          self.dispatchRawHTTP(next, on: connection)
        } else {
          connection.cancel()
        }
        return
      }

      self.readRequest(on: connection, buffer: next, expectedTotal: total)
    }
  }

  private func parseContentLength(_ headerData: Data) -> Int {
    guard let text = String(data: headerData, encoding: .utf8) else { return 0 }
    for line in text.split(separator: "\r\n").dropFirst() {
      guard let colon = line.firstIndex(of: ":") else { continue }
      let name = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
      if name == "content-length" {
        let raw = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
        return Int(raw) ?? 0
      }
    }
    return 0
  }

  private struct ParsedHTTPRequest {
    let method: String
    let target: String
    let path: String
    let queryItems: [String: String]
    let headers: [String: String]
    let body: Data
  }

  private func dispatchRawHTTP(_ raw: Data, on connection: NWConnection) {
    guard let req = parseHTTPRequest(raw) else {
      sendResponse(connection, status: 400, headers: ["Content-Type": "text/plain"], body: Data("Bad Request".utf8))
      return
    }

    if req.method == "OPTIONS" {
      sendResponse(connection, status: 204, headers: corsHeaders(), body: Data())
      return
    }

    if req.path == "/__panda/config.json" && req.method == "GET" {
      handleConfig(on: connection)
      return
    }
    if req.path == "/__panda/fetch" && req.method == "POST" {
      guard isAuthorizedHeader(req) else {
        sendResponse(connection, status: 401, headers: ["Content-Type": "text/plain"], body: Data("Unauthorized".utf8))
        return
      }
      handleProxyFetch(req, on: connection)
      return
    }
    if req.path.hasPrefix("/__panda/img/") && req.method == "GET" {
      let tokenPart = String(req.path.dropFirst("/__panda/img/".count))
      guard tokenPart == sessionSecret else {
        sendResponse(connection, status: 401, headers: ["Content-Type": "text/plain"], body: Data("Unauthorized".utf8))
        return
      }
      handleImageProxy(req, on: connection)
      return
    }
    if req.path == "/__panda/playlist" && req.method == "POST" {
      guard isAuthorizedHeader(req) else {
        sendResponse(connection, status: 401, headers: ["Content-Type": "text/plain"], body: Data("Unauthorized".utf8))
        return
      }
      handleRegisterPlaylist(req, on: connection)
      return
    }
    if req.path.hasPrefix("/__panda/playlist/") && req.method == "GET" {
      handleGetPlaylist(req, on: connection)
      return
    }
    if req.path.hasPrefix("/__panda/seg/") && req.method == "GET" {
      let tokenPart = String(req.path.dropFirst("/__panda/seg/".count))
      guard tokenPart == sessionSecret else {
        sendResponse(connection, status: 401, headers: ["Content-Type": "text/plain"], body: Data("Unauthorized".utf8))
        return
      }
      handleSegmentProxy(req, on: connection)
      return
    }
    if req.path.hasPrefix("/__panda/storage/") {
      guard isAuthorizedHeader(req) else {
        sendResponse(connection, status: 401, headers: ["Content-Type": "text/plain"], body: Data("Unauthorized".utf8))
        return
      }
      handleStorage(req, on: connection)
      return
    }
    if req.path.hasPrefix("/__panda/native/") && req.method == "POST" {
      guard isAuthorizedHeader(req) else {
        sendResponse(connection, status: 401, headers: ["Content-Type": "text/plain"], body: Data("Unauthorized".utf8))
        return
      }
      handleNativeAction(req, on: connection)
      return
    }

    if req.method == "GET" || req.method == "HEAD" {
      handleStatic(req, on: connection)
      return
    }

    sendResponse(connection, status: 404, headers: ["Content-Type": "text/plain"], body: Data("Not Found".utf8))
  }

  private func parseHTTPRequest(_ raw: Data) -> ParsedHTTPRequest? {
    guard let sep = raw.range(of: Data("\r\n\r\n".utf8)),
          let headerText = String(data: raw.subdata(in: 0..<sep.lowerBound), encoding: .utf8)
    else { return nil }
    let lines = headerText.components(separatedBy: "\r\n")
    guard let first = lines.first else { return nil }
    let parts = first.split(separator: " ")
    guard parts.count >= 2 else { return nil }
    let method = String(parts[0]).uppercased()
    let target = String(parts[1])

    var headers: [String: String] = [:]
    for line in lines.dropFirst() {
      guard let colon = line.firstIndex(of: ":") else { continue }
      let name = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
      let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
      headers[name] = value
    }

    let components = URLComponents(string: "http://127.0.0.1" + target)
    let path = components?.path ?? target
    var queryItems: [String: String] = [:]
    for item in components?.queryItems ?? [] {
      queryItems[item.name] = item.value ?? ""
    }

    let body = raw.subdata(in: sep.upperBound..<raw.endIndex)
    return ParsedHTTPRequest(method: method, target: target, path: path, queryItems: queryItems, headers: headers, body: body)
  }

  private func isAuthorizedHeader(_ req: ParsedHTTPRequest) -> Bool {
    req.headers["x-panda-token"] == sessionSecret
  }

  // MARK: - Route Handlers

  private func handleConfig(on connection: NWConnection) {
    let obj: [String: Any] = [
      "token": sessionSecret,
      "platform": platformName,
      "version": appVersion,
      "arch": "arm64",
      "origin": origin,
    ]
    let data = (try? JSONSerialization.data(withJSONObject: obj)) ?? Data("{}".utf8)
    sendResponse(connection, status: 200, headers: [
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    ], body: data)
  }

  private func handleProxyFetch(_ req: ParsedHTTPRequest, on connection: NWConnection) {
    guard let json = (try? JSONSerialization.jsonObject(with: req.body)) as? [String: Any],
          let urlString = json["url"] as? String,
          let url = URL(string: urlString),
          let scheme = url.scheme?.lowercased(),
          scheme == "http" || scheme == "https"
    else {
      sendResponse(connection, status: 400, headers: ["Content-Type": "text/plain"], body: Data("Invalid URL".utf8))
      return
    }

    let method = (json["method"] as? String ?? "GET").uppercased()
    let customHeaders = json["headers"] as? [String: String] ?? [:]
    let bodyString = json["body"] as? String
    let timeoutMs = (json["timeoutMs"] as? Double) ?? Double(json["timeoutMs"] as? Int ?? 8500)
    let followRedirects = (json["followRedirects"] as? Bool) ?? true
    let decompress = (json["decompress"] as? String) ?? "auto"

    var upstreamReq = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: max(1.0, timeoutMs / 1000.0))
    upstreamReq.httpMethod = method
    for (k, v) in customHeaders {
      upstreamReq.setValue(v, forHTTPHeaderField: k)
    }
    if let bodyString, !bodyString.isEmpty {
      upstreamReq.httpBody = Data(bodyString.utf8)
    }

    let session = followRedirects ? redirectSession : noRedirectSession
    let task = session.dataTask(with: upstreamReq) { [weak self] data, response, error in
      guard let self else {
        connection.cancel()
        return
      }
      if let error {
        self.sendResponse(connection, status: 200, headers: [
          "Content-Type": "text/plain; charset=utf-8",
          "X-Upstream-Status": "0",
          "X-Upstream-Url": urlString,
          "Cache-Control": "no-store",
        ], body: Data(error.localizedDescription.utf8))
        return
      }

      let httpResp = response as? HTTPURLResponse
      let status = httpResp?.statusCode ?? 200
      let finalUrl = httpResp?.url?.absoluteString ?? urlString

      var lowerHeaders: [String: String] = [:]
      if let all = httpResp?.allHeaderFields {
        for (rawKey, rawVal) in all {
          let k = String(describing: rawKey).lowercased()
          let v = String(describing: rawVal)
          lowerHeaders[k] = v
        }
      }
      let headersJsonData = (try? JSONSerialization.data(withJSONObject: lowerHeaders)) ?? Data("{}".utf8)
      let headersJson = String(data: headersJsonData, encoding: .utf8) ?? "{}"

      var payload = data ?? Data()
      if decompress == "br", !payload.isEmpty {
        if let decoded = Self.decompressBrotli(payload), !decoded.isEmpty {
          payload = decoded
        }
      }

      self.sendResponse(connection, status: 200, headers: [
        "Content-Type": "application/octet-stream",
        "X-Upstream-Status": String(status),
        "X-Upstream-Url": finalUrl,
        "X-Upstream-Headers": headersJson,
        "Cache-Control": "no-store",
      ], body: payload)
    }
    task.resume()
  }

  private func handleImageProxy(_ req: ParsedHTTPRequest, on connection: NWConnection) {
    guard let encoded = req.queryItems["u"],
          let rawUrl = Self.decodeBase64Url(encoded),
          let url = URL(string: rawUrl),
          let scheme = url.scheme?.lowercased(),
          scheme == "http" || scheme == "https"
    else {
      sendResponse(connection, status: 400, headers: ["Content-Type": "text/plain"], body: Data("Invalid image URL".utf8))
      return
    }

    var upstream = URLRequest(url: url, cachePolicy: .returnCacheDataElseLoad, timeoutInterval: 15)
    upstream.setValue("https://movie.douban.com/", forHTTPHeaderField: "Referer")
    upstream.setValue(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
      forHTTPHeaderField: "User-Agent"
    )
    upstream.setValue("image/webp,image/apng,image/*,*/*;q=0.8", forHTTPHeaderField: "Accept")

    redirectSession.dataTask(with: upstream) { [weak self] data, response, error in
      guard let self else {
        connection.cancel()
        return
      }
      guard error == nil, let httpResp = response as? HTTPURLResponse, let data else {
        self.sendResponse(connection, status: 502, headers: ["Content-Type": "text/plain"], body: Data("Bad Gateway".utf8))
        return
      }
      let contentType = httpResp.value(forHTTPHeaderField: "Content-Type") ?? "image/jpeg"
      var headers = self.corsHeaders()
      headers["Content-Type"] = contentType
      headers["Cache-Control"] = "public, max-age=86400"
      self.sendResponse(connection, status: httpResp.statusCode, headers: headers, body: data)
    }.resume()
  }

  private func handleRegisterPlaylist(_ req: ParsedHTTPRequest, on connection: NWConnection) {
    guard let text = String(data: req.body, encoding: .utf8), !text.isEmpty else {
      sendResponse(connection, status: 400, headers: ["Content-Type": "text/plain"], body: Data("Empty playlist".utf8))
      return
    }
    let id = UUID().uuidString.lowercased()
    stateLock.lock()
    playlists[id] = text
    playlistOrder.append(id)
    while playlistOrder.count > maxPlaylists {
      let oldest = playlistOrder.removeFirst()
      playlists.removeValue(forKey: oldest)
    }
    stateLock.unlock()

    let body = Data("{\"id\":\"\(id)\"}".utf8)
    sendResponse(connection, status: 200, headers: [
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    ], body: body)
  }

  private func handleGetPlaylist(_ req: ParsedHTTPRequest, on connection: NWConnection) {
    let tail = String(req.path.dropFirst("/__panda/playlist/".count))
    let parts = tail.split(separator: "/", maxSplits: 1)
    guard parts.count == 2, String(parts[0]) == sessionSecret else {
      sendResponse(connection, status: 401, headers: ["Content-Type": "text/plain"], body: Data("Unauthorized".utf8))
      return
    }
    var id = String(parts[1])
    if id.hasSuffix(".m3u8") { id = String(id.dropLast(5)) }

    stateLock.lock()
    let m3u8 = playlists[id]
    stateLock.unlock()

    guard let m3u8 else {
      sendResponse(connection, status: 404, headers: ["Content-Type": "text/plain"], body: Data("Not Found".utf8))
      return
    }
    var headers = corsHeaders()
    headers["Content-Type"] = "application/vnd.apple.mpegurl; charset=utf-8"
    headers["Cache-Control"] = "no-store"
    sendResponse(connection, status: 200, headers: headers, body: Data(m3u8.utf8))
  }

  private func handleSegmentProxy(_ req: ParsedHTTPRequest, on connection: NWConnection) {
    guard let encoded = req.queryItems["u"],
          let rawUrl = Self.decodeBase64Url(encoded),
          let url = URL(string: rawUrl),
          let scheme = url.scheme?.lowercased(),
          scheme == "http" || scheme == "https"
    else {
      sendResponse(connection, status: 400, headers: ["Content-Type": "text/plain"], body: Data("Invalid segment URL".utf8))
      return
    }

    var upstream = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)
    upstream.setValue(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
      forHTTPHeaderField: "User-Agent"
    )
    if let r = req.queryItems["r"], let ref = Self.decodeBase64Url(r), !ref.isEmpty {
      upstream.setValue(ref, forHTTPHeaderField: "Referer")
    }
    if let rangeHeader = req.headers["range"] {
      upstream.setValue(rangeHeader, forHTTPHeaderField: "Range")
    }

    redirectSession.dataTask(with: upstream) { [weak self] data, response, error in
      guard let self else {
        connection.cancel()
        return
      }
      guard error == nil, let httpResp = response as? HTTPURLResponse, let data else {
        self.sendResponse(connection, status: 502, headers: self.corsHeaders(), body: Data("Upstream segment error".utf8))
        return
      }
      var headers = self.corsHeaders()
      headers["Content-Type"] = httpResp.value(forHTTPHeaderField: "Content-Type") ?? "video/mp2t"
      headers["Accept-Ranges"] = "bytes"
      if let cr = httpResp.value(forHTTPHeaderField: "Content-Range") {
        headers["Content-Range"] = cr
      }
      headers["Cache-Control"] = "no-store"
      self.sendResponse(connection, status: httpResp.statusCode, headers: headers, body: data)
    }.resume()
  }

  private func handleStorage(_ req: ParsedHTTPRequest, on connection: NWConnection) {
    let rawKey = String(req.path.dropFirst("/__panda/storage/".count))
    let decodedKey = rawKey.removingPercentEncoding ?? rawKey
    guard Self.isValidStorageKey(decodedKey) else {
      sendResponse(connection, status: 400, headers: ["Content-Type": "text/plain"], body: Data("Invalid key".utf8))
      return
    }
    let fileURL = storageRoot.appendingPathComponent("\(decodedKey).json")

    if req.method == "GET" {
      do {
        let data = try Data(contentsOf: fileURL)
        sendResponse(connection, status: 200, headers: [
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
        ], body: data)
      } catch let error as NSError {
        let missing = error.domain == NSCocoaErrorDomain && error.code == NSFileReadNoSuchFileError
        sendResponse(connection, status: missing ? 404 : 500, headers: ["Content-Type": "text/plain"], body: Data())
      }
      return
    }

    if req.method == "PUT" {
      do {
        try FileManager.default.createDirectory(at: storageRoot, withIntermediateDirectories: true)
        try req.body.write(to: fileURL, options: .atomic)
        sendResponse(connection, status: 204, headers: [:], body: Data())
      } catch {
        sendResponse(connection, status: 500, headers: ["Content-Type": "text/plain"], body: Data(error.localizedDescription.utf8))
      }
      return
    }

    sendResponse(connection, status: 405, headers: ["Content-Type": "text/plain"], body: Data("Method Not Allowed".utf8))
  }

  private func handleNativeAction(_ req: ParsedHTTPRequest, on connection: NWConnection) {
    let actionName = String(req.path.dropFirst("/__panda/native/".count))
    let payload = ((try? JSONSerialization.jsonObject(with: req.body)) as? [String: Any]) ?? [:]
    let event = NativeActionEvent(name: actionName, payload: payload)
    DispatchQueue.main.async { [weak self] in
      self?.onNativeAction?(event)
    }
    sendResponse(connection, status: 204, headers: [:], body: Data())
  }

  private func handleStatic(_ req: ParsedHTTPRequest, on connection: NWConnection) {
    var relPath = req.path
    if relPath == "/" || relPath.isEmpty {
      relPath = "/index.html"
    }
    let cleaned = relPath.removingPercentEncoding ?? relPath
    if cleaned.contains("..") {
      sendResponse(connection, status: 403, headers: ["Content-Type": "text/plain"], body: Data("Forbidden".utf8))
      return
    }
    let trimmed = cleaned.hasPrefix("/") ? String(cleaned.dropFirst()) : cleaned
    let candidate = webRoot.appendingPathComponent(trimmed).standardizedFileURL
    let rootPath = webRoot.path.hasSuffix("/") ? webRoot.path : webRoot.path + "/"
    guard candidate.path.hasPrefix(rootPath),
          let data = try? Data(contentsOf: candidate)
    else {
      sendResponse(connection, status: 404, headers: ["Content-Type": "text/plain"], body: Data("Not Found".utf8))
      return
    }
    let mime = Self.mimeType(for: candidate.pathExtension.lowercased())
    let cache = trimmed.hasPrefix("assets/") ? "public, max-age=31536000, immutable" : "no-cache"
    let headers: [String: String] = [
      "Content-Type": mime,
      "Cache-Control": cache,
    ]
    sendResponse(connection, status: 200, headers: headers, body: req.method == "HEAD" ? Data() : data)
  }

  // MARK: - HTTP Response Writer

  private func corsHeaders() -> [String: String] {
    [
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Panda-Token, Range",
    ]
  }

  private func sendResponse(_ connection: NWConnection, status: Int, headers: [String: String], body: Data) {
    var response = "HTTP/1.1 \(status) \(Self.reasonPhrase(for: status))\r\n"
    var merged = headers
    if status != 204 {
      merged["Content-Length"] = String(body.count)
    }
    merged["Connection"] = "close"
    for (k, v) in merged {
      let safeValue = v.replacingOccurrences(of: "\r", with: "").replacingOccurrences(of: "\n", with: "")
      response += "\(k): \(safeValue)\r\n"
    }
    response += "\r\n"
    var packet = Data(response.utf8)
    if status != 204 {
      packet.append(body)
    }

    connection.send(content: packet, completion: .contentProcessed { _ in
      connection.cancel()
    })
  }

  // MARK: - Utilities

  static func generateSecret() -> String {
    var bytes = [UInt8](repeating: 0, count: 24)
    _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
    return bytes.map { String(format: "%02x", $0) }.joined()
  }

  static func decodeBase64Url(_ input: String) -> String? {
    var base64 = input.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    let rem = base64.count % 4
    if rem != 0 {
      base64 += String(repeating: "=", count: 4 - rem)
    }
    guard let data = Data(base64Encoded: base64) else { return nil }
    return String(data: data, encoding: .utf8)
  }

  static func isValidStorageKey(_ key: String) -> Bool {
    guard !key.isEmpty, key.count <= 64, key != ".", !key.contains("..") else { return false }
    return key.unicodeScalars.allSatisfy { scalar in
      (scalar >= "a" && scalar <= "z")
        || (scalar >= "A" && scalar <= "Z")
        || (scalar >= "0" && scalar <= "9")
        || scalar == "-" || scalar == "_" || scalar == "."
    }
  }

  static func decompressBrotli(_ input: Data) -> Data? {
    if input.isEmpty { return Data() }
    let chunkSize = 65536
    let dstBuffer = UnsafeMutablePointer<UInt8>.allocate(capacity: chunkSize)
    defer { dstBuffer.deallocate() }

    var output = Data()
    return input.withUnsafeBytes { rawBuf -> Data? in
      guard let srcBase = rawBuf.bindMemory(to: UInt8.self).baseAddress else { return nil }
      var stream = compression_stream(
        dst_ptr: dstBuffer,
        dst_size: chunkSize,
        src_ptr: srcBase,
        src_size: input.count,
        state: nil
      )
      guard compression_stream_init(&stream, COMPRESSION_STREAM_DECODE, COMPRESSION_BROTLI) != COMPRESSION_STATUS_ERROR else {
        return nil
      }
      defer { compression_stream_destroy(&stream) }
      stream.src_ptr = srcBase
      stream.src_size = input.count

      while true {
        stream.dst_ptr = dstBuffer
        stream.dst_size = chunkSize
        let status = compression_stream_process(&stream, Int32(COMPRESSION_STREAM_FINALIZE.rawValue))
        let produced = chunkSize - stream.dst_size
        if produced > 0 {
          output.append(dstBuffer, count: produced)
        }
        switch status {
        case COMPRESSION_STATUS_OK:
          if produced == 0 && stream.src_size == 0 {
            return output
          }
        case COMPRESSION_STATUS_END:
          return output
        default:
          return nil
        }
      }
    }
  }

  static func mimeType(for ext: String) -> String {
    switch ext {
    case "html": return "text/html; charset=utf-8"
    case "js", "mjs": return "application/javascript; charset=utf-8"
    case "css": return "text/css; charset=utf-8"
    case "json": return "application/json; charset=utf-8"
    case "svg": return "image/svg+xml"
    case "png": return "image/png"
    case "jpg", "jpeg": return "image/jpeg"
    case "webp": return "image/webp"
    case "woff2": return "font/woff2"
    case "tsv": return "text/tab-separated-values; charset=utf-8"
    case "m3u8": return "application/vnd.apple.mpegurl; charset=utf-8"
    default: return "application/octet-stream"
    }
  }

  static func reasonPhrase(for status: Int) -> String {
    switch status {
    case 200: return "OK"
    case 204: return "No Content"
    case 206: return "Partial Content"
    case 400: return "Bad Request"
    case 401: return "Unauthorized"
    case 403: return "Forbidden"
    case 404: return "Not Found"
    case 405: return "Method Not Allowed"
    case 413: return "Payload Too Large"
    case 500: return "Internal Server Error"
    case 502: return "Bad Gateway"
    default: return "OK"
    }
  }
}
