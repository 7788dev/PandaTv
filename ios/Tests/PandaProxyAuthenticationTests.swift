import Foundation
import Network
import XCTest
#if os(iOS)
import UIKit
import WebKit
@testable import Panda
#endif

final class PandaProxyAuthenticationTests: XCTestCase {
  func testCredentialsStayScopedToTheRunningInternalProxy() throws {
    let proxy = PublicRouteProxy()
    try proxy.start()
    defer { proxy.stop() }
    let space = URLProtectionSpace(proxyHost: "127.0.0.1", port: Int(proxy.port),
      type: NSURLProtectionSpaceHTTPProxy, realm: "Panda public routes", authenticationMethod: NSURLAuthenticationMethodHTTPBasic)
    let (disposition, credential) = proxy.authenticationResponse(challenge(space))
    XCTAssertEqual(disposition, .useCredential)
    XCTAssertEqual(credential?.user, "panda")
    XCTAssertFalse(credential?.password?.isEmpty ?? true)

    XCTAssertEqual(proxy.authenticationResponse(challenge(space, failures: 1)).0, .cancelAuthenticationChallenge)
    let other = URLProtectionSpace(proxyHost: "proxy.example.org", port: Int(proxy.port),
      type: NSURLProtectionSpaceHTTPProxy, realm: "Other", authenticationMethod: NSURLAuthenticationMethodHTTPBasic)
    let rejected = proxy.authenticationResponse(challenge(other))
    XCTAssertEqual(rejected.0, .cancelAuthenticationChallenge)
    XCTAssertNil(rejected.1)
    let wrongPort = URLProtectionSpace(proxyHost: "127.0.0.1", port: 1,
      type: NSURLProtectionSpaceHTTPProxy, realm: "Other", authenticationMethod: NSURLAuthenticationMethodHTTPBasic)
    XCTAssertEqual(proxy.authenticationResponse(challenge(wrongPort)).0, .cancelAuthenticationChallenge)

    proxy.stop()
    XCTAssertEqual(proxy.authenticationResponse(challenge(space)).0, .cancelAuthenticationChallenge)
  }

  func testServerTrustKeepsNormalTLSHandling() throws {
    let proxy = PublicRouteProxy()
    let space = URLProtectionSpace(host: "example.com", port: 443, protocol: "https", realm: nil,
      authenticationMethod: NSURLAuthenticationMethodServerTrust)
    let result = proxy.authenticationResponse(challenge(space))
    XCTAssertEqual(result.0, .performDefaultHandling)
    XCTAssertNil(result.1)
  }

  // Exercise the real CONNECT/TLS path, including URLSession's session delegate.
  func testHTTPSConnectAuthenticatesWithoutAPerTaskDelegate() async throws {
    let proxy = PublicRouteProxy()
    try proxy.start()
    defer { proxy.stop() }
    let session = proxy.makeSession(resourceTimeout: 20)
    defer { session.invalidateAndCancel() }
    let request = URLRequest(url: try XCTUnwrap(URL(string: "https://example.com/")))
    let (data, response) = try await session.data(for: request)
    XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
    XCTAssertFalse(data.isEmpty)

    let (bytes, scopedResponse) = try await proxy.response(request, session: session, followRedirects: false)
    defer { bytes.task.cancel() }
    XCTAssertEqual(scopedResponse.statusCode, 200)
  }

#if os(iOS)
  @MainActor
  func testWebKitDecodesMediaThroughTheAuthenticatedProxy() async throws {
    guard #available(iOS 17.0, *) else { throw XCTSkip("WebKit proxy configuration requires iOS 17") }
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent("panda-media-auth-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let clip = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "cast", withExtension: "mp4"))
    try FileManager.default.copyItem(at: clip, to: directory.appendingPathComponent("clip.mp4"))
    try """
      <!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
      <video muted autoplay playsinline src="http://media.example.org/clip.mp4"></video>
      """.write(to: directory.appendingPathComponent("fixture.html"), atomically: true, encoding: .utf8)
    let server = LocalProxyServer(webRoot: directory, storageRoot: directory.appendingPathComponent("storage"),
      platformName: "ios", appVersion: "test")
    try server.start()
    defer { server.stop() }
    let port = try XCTUnwrap(NWEndpoint.Port(rawValue: server.port))
    let address = NWEndpoint.Host.ipv4(try XCTUnwrap(IPv4Address("8.8.8.8")))
    let proxy = PublicRouteProxy(resolver: { _ in [address] }, connector: { _, _ in
      NWConnection(host: .ipv4(.loopback), port: port, using: .tcp)
    })
    try proxy.start()
    defer { proxy.stop() }
    for fallback in [false, true] {
      let endpoint = NWEndpoint.hostPort(host: .ipv4(.loopback), port: try XCTUnwrap(NWEndpoint.Port(rawValue: proxy.port)))
      var proxyConfiguration: ProxyConfiguration
      if fallback { proxyConfiguration = ProxyConfiguration(httpCONNECTProxy: endpoint) }
      else { proxyConfiguration = try XCTUnwrap(proxy.webKitProxy()) }
      proxyConfiguration.allowFailover = false
      let configuration = WKWebViewConfiguration()
      configuration.websiteDataStore = .nonPersistent()
      configuration.websiteDataStore.proxyConfigurations = [proxyConfiguration]
      configuration.allowsInlineMediaPlayback = true
      configuration.mediaTypesRequiringUserActionForPlayback = []
      let view = WKWebView(frame: UIScreen.main.bounds, configuration: configuration)
      let delegate = ProxyMediaNavigationDelegate(proxy)
      view.navigationDelegate = delegate
      let controller = UIViewController()
      controller.view = view
      let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
      let previous = scene?.windows.first(where: { $0.isKeyWindow })
      let window = scene.map { UIWindow(windowScene: $0) } ?? UIWindow(frame: UIScreen.main.bounds)
      window.rootViewController = controller
      window.makeKeyAndVisible()
      defer { view.stopLoading(); window.isHidden = true; window.rootViewController = nil; previous?.makeKeyAndVisible() }
      view.load(URLRequest(url: try XCTUnwrap(URL(string: "http://parser.example.org/fixture.html"))))
      let deadline = Date().addingTimeInterval(15)
      var decoded = false
      while Date() < deadline {
        decoded = (try? await view.evaluateJavaScript("document.querySelector('video')?.readyState >= 2 && document.querySelector('video')?.currentTime > 0")) as? Bool ?? false
        if decoded { break }
        try await Task.sleep(nanoseconds: 100_000_000)
      }
      XCTAssertTrue(decoded, "Media must decode with proxy authentication fallback=\(fallback)")
      withExtendedLifetime(delegate) {}
    }
  }

  @MainActor
  func testWebKitHandlesAProxyChallengeWithoutPreconfiguredCredentials() async throws {
    guard #available(iOS 17.0, *) else { throw XCTSkip("WebKit proxy configuration requires iOS 17") }
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent("panda-auth-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    try """
      <!doctype html><video preload="none" src="http://media.example.org/clip.mp4"></video>
      """.write(to: directory.appendingPathComponent("fixture.html"), atomically: true, encoding: .utf8)
    let server = LocalProxyServer(webRoot: directory, storageRoot: directory.appendingPathComponent("storage"),
      platformName: "ios", appVersion: "test")
    try server.start()
    defer { server.stop() }
    let port = try XCTUnwrap(NWEndpoint.Port(rawValue: server.port))
    let publicAddress = NWEndpoint.Host.ipv4(try XCTUnwrap(IPv4Address("8.8.8.8")))
    let proxy = PublicRouteProxy(resolver: { _ in [publicAddress] }, connector: { _, _ in
      NWConnection(host: .ipv4(.loopback), port: port, using: .tcp)
    })
    try proxy.start()
    defer { proxy.stop() }
    var configuration = ProxyConfiguration(httpCONNECTProxy: .hostPort(host: .ipv4(.loopback),
      port: try XCTUnwrap(NWEndpoint.Port(rawValue: proxy.port))))
    configuration.allowFailover = false
    let result = await TvBoxPageSniffer.sniff(try XCTUnwrap(URL(string: "http://parser.example.org/fixture.html")),
      headers: [:], proxy: configuration, authenticate: proxy.authenticationResponse)
    XCTAssertTrue(result?.contains("http://media.example.org/clip.mp4") == true)
  }
#endif

  private func challenge(_ space: URLProtectionSpace, failures: Int = 0) -> URLAuthenticationChallenge {
    URLAuthenticationChallenge(protectionSpace: space, proposedCredential: nil, previousFailureCount: failures,
      failureResponse: nil, error: nil, sender: IgnoringChallengeSender())
  }
}

private final class IgnoringChallengeSender: NSObject, URLAuthenticationChallengeSender {
  func use(_ credential: URLCredential, for challenge: URLAuthenticationChallenge) {}
  func continueWithoutCredential(for challenge: URLAuthenticationChallenge) {}
  func cancel(_ challenge: URLAuthenticationChallenge) {}
  func performDefaultHandling(for challenge: URLAuthenticationChallenge) {}
  func rejectProtectionSpaceAndContinue(with challenge: URLAuthenticationChallenge) {}
}

#if os(iOS)
private final class ProxyMediaNavigationDelegate: NSObject, WKNavigationDelegate {
  private let proxy: PublicRouteProxy
  init(_ proxy: PublicRouteProxy) { self.proxy = proxy }
  func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge,
               completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
    let response = proxy.authenticationResponse(challenge)
    completionHandler(response.0, response.1)
  }
}
#endif
