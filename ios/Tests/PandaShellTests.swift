import Compression
import XCTest
#if os(iOS)
@testable import Panda
#endif

final class PandaShellTests: XCTestCase {
  private let testKey = "panda-unit-key-0123456789"
  private var tempDir: URL!
  private var server: LocalProxyServer!

  override func setUpWithError() throws {
    tempDir = FileManager.default.temporaryDirectory.appendingPathComponent("panda-shell-tests-\(UUID().uuidString)")
    let webDir = tempDir.appendingPathComponent("web")
    let storageDir = tempDir.appendingPathComponent("storage")
    try FileManager.default.createDirectory(at: webDir, withIntermediateDirectories: true)
    try "<!doctype html><title>Panda</title>".write(
      to: webDir.appendingPathComponent("index.html"),
      atomically: true,
      encoding: .utf8
    )
    server = LocalProxyServer(
      webRoot: webDir,
      storageRoot: storageDir,
      platformName: "ios",
      appVersion: "1.2.1",
      sessionSecret: testKey
    )
    _ = try server.start()
  }

  override func tearDownWithError() throws {
    server?.stop()
    if let tempDir {
      try? FileManager.default.removeItem(at: tempDir)
    }
  }

  func testConfigAndStaticServing() throws {
    let configURL = URL(string: "\(server.origin)/__panda/config.json")!
    let (data, resp) = try syncRequest(URLRequest(url: configURL))
    XCTAssertEqual(resp.statusCode, 200)
    let json = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    XCTAssertEqual(json["platform"] as? String, "ios")
    XCTAssertEqual(json["version"] as? String, "1.2.1")
    XCTAssertEqual(json["token"] as? String, testKey)

    let indexURL = URL(string: "\(server.origin)/")!
    let (htmlData, htmlResp) = try syncRequest(URLRequest(url: indexURL))
    XCTAssertEqual(htmlResp.statusCode, 200)
    XCTAssertTrue(String(data: htmlData, encoding: .utf8)?.contains("<title>Panda</title>") == true)
  }

  func testUnauthorizedRequestsAreRejected() throws {
    var req = URLRequest(url: URL(string: "\(server.origin)/__panda/storage/user-state")!)
    req.httpMethod = "GET"
    let (_, resp) = try syncRequest(req)
    XCTAssertEqual(resp.statusCode, 401)
  }

  func testStorageRoundTripAndInvalidKeyRejection() throws {
    let payload = Data("{\"favorites\":[\"db-1292052\"]}".utf8)
    var getReq = URLRequest(url: URL(string: "\(server.origin)/__panda/storage/user-state")!)
    getReq.setValue(testKey, forHTTPHeaderField: "X-Panda-Token")
    let (_, missingResp) = try syncRequest(getReq)
    XCTAssertEqual(missingResp.statusCode, 404)

    var putReq = URLRequest(url: URL(string: "\(server.origin)/__panda/storage/user-state")!)
    putReq.httpMethod = "PUT"
    putReq.setValue(testKey, forHTTPHeaderField: "X-Panda-Token")
    putReq.httpBody = payload
    let (_, putResp) = try syncRequest(putReq)
    XCTAssertEqual(putResp.statusCode, 204)

    let (getData, getResp) = try syncRequest(getReq)
    XCTAssertEqual(getResp.statusCode, 200)
    XCTAssertEqual(getData, payload)

    let replacement = Data("{\"favorites\":[]}".utf8)
    putReq.httpBody = replacement
    let (_, replacementResp) = try syncRequest(putReq)
    XCTAssertEqual(replacementResp.statusCode, 204)
    let (reloaded, reloadedResp) = try syncRequest(getReq)
    XCTAssertEqual(reloadedResp.statusCode, 200)
    XCTAssertEqual(reloaded, replacement)

    var badReq = URLRequest(url: URL(string: "\(server.origin)/__panda/storage/..%2Fescape")!)
    badReq.setValue(testKey, forHTTPHeaderField: "X-Panda-Token")
    let (_, badResp) = try syncRequest(badReq)
    XCTAssertEqual(badResp.statusCode, 400)
  }

  func testStorageReadAndWriteErrors() throws {
    let target = tempDir.appendingPathComponent("storage/user-state.json")
    try FileManager.default.createDirectory(at: target, withIntermediateDirectories: true)
    let marker = target.appendingPathComponent("marker")
    let original = Data("preserved".utf8)
    try original.write(to: marker)

    var request = URLRequest(url: URL(string: "\(server.origin)/__panda/storage/user-state")!)
    request.setValue(testKey, forHTTPHeaderField: "X-Panda-Token")
    let (_, readResp) = try syncRequest(request)
    XCTAssertEqual(readResp.statusCode, 500)
    request.httpMethod = "PUT"
    request.httpBody = Data("{}".utf8)
    let (_, writeResp) = try syncRequest(request)
    XCTAssertEqual(writeResp.statusCode, 500)
    XCTAssertEqual(try Data(contentsOf: marker), original)
  }

  func testPlaylistRegistrationAndRetrieval() throws {
    let m3u8 = "#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:4.0,\nhttp://127.0.0.1/seg.ts\n#EXT-X-ENDLIST\n"
    var postReq = URLRequest(url: URL(string: "\(server.origin)/__panda/playlist")!)
    postReq.httpMethod = "POST"
    postReq.setValue(testKey, forHTTPHeaderField: "X-Panda-Token")
    postReq.httpBody = Data(m3u8.utf8)
    let (postData, postResp) = try syncRequest(postReq)
    XCTAssertEqual(postResp.statusCode, 200)
    let json = try XCTUnwrap(JSONSerialization.jsonObject(with: postData) as? [String: String])
    let id = try XCTUnwrap(json["id"])

    let getURL = URL(string: "\(server.origin)/__panda/playlist/\(testKey)/\(id).m3u8")!
    let (m3u8Data, m3u8Resp) = try syncRequest(URLRequest(url: getURL))
    XCTAssertEqual(m3u8Resp.statusCode, 200)
    XCTAssertEqual(m3u8Resp.value(forHTTPHeaderField: "Access-Control-Allow-Origin"), "*")
    XCTAssertEqual(String(data: m3u8Data, encoding: .utf8), m3u8)
  }

  func testNativeBrotliDecompressionRoundTrip() throws {
    let original = Data(String(repeating: "<d>Panda 弹幕测试</d>", count: 40).utf8)
    let compressed = try compressBrotli(original)
    let decompressed = LocalProxyServer.decompressBrotli(compressed)
    XCTAssertEqual(decompressed, original)
  }

  private func compressBrotli(_ input: Data) throws -> Data {
    let dstCapacity = max(4096, input.count * 2)
    let dst = UnsafeMutablePointer<UInt8>.allocate(capacity: dstCapacity)
    defer { dst.deallocate() }
    let encodedSize = input.withUnsafeBytes { rawBuf -> Int in
      guard let srcBase = rawBuf.bindMemory(to: UInt8.self).baseAddress else { return 0 }
      return compression_encode_buffer(dst, dstCapacity, srcBase, input.count, nil, COMPRESSION_BROTLI)
    }
    XCTAssertGreaterThan(encodedSize, 0)
    return Data(bytes: dst, count: encodedSize)
  }

  private func syncRequest(_ request: URLRequest) throws -> (Data, HTTPURLResponse) {
    let exp = expectation(description: "HTTP request")
    var outData = Data()
    var outResp: HTTPURLResponse?
    var outErr: Error?
    URLSession.shared.dataTask(with: request) { data, response, error in
      outData = data ?? Data()
      outResp = response as? HTTPURLResponse
      outErr = error
      exp.fulfill()
    }.resume()
    wait(for: [exp], timeout: 5)
    if let outErr { throw outErr }
    return (outData, try XCTUnwrap(outResp))
  }
}
