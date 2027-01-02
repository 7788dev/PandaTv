#if os(iOS)
import UIKit
import WebKit
import XCTest
@testable import Panda

final class PandaWebStartupTests: XCTestCase {
  @MainActor
  func testProductionWebViewStartsAndFitsTheDevice() async throws {
    try await verifyStartup(profile: "current", script: nil)
  }

  @MainActor
  func testProductionWebViewStartsWithIOS15RuntimeCapabilities() async throws {
    try await verifyStartup(profile: "iOS15", script: Self.ios15Capabilities)
  }

  @MainActor
  func testServerStartupRunsOffMainThreadAndRetriesAfterFailure() async throws {
    let firstAttempt = DispatchSemaphore(value: 1)
    let controller = WebShellViewController(startProxy: { server in
      XCTAssertFalse(Thread.isMainThread)
      if firstAttempt.wait(timeout: .now()) == .success { throw URLError(.cannotConnectToHost) }
      try server.start()
    }, configureWebView: { _ in
      XCTAssertTrue(Thread.isMainThread)
    })
    controller.loadViewIfNeeded()
    let retry = try await waitForStartupView(UIButton.self, in: controller)
    XCTAssertEqual(retry.accessibilityIdentifier, "reloadPage")
    XCTAssertFalse(controller.view.subviews.contains { $0 is WKWebView })
    retry.sendActions(for: .touchUpInside)
    XCTAssertNil(retry.superview)
    _ = try await waitForStartupView(WKWebView.self, in: controller)
    XCTAssertEqual(controller.view.subviews.filter { $0 is WKWebView }.count, 1)
  }

  @MainActor
  private func waitForStartupView<View: UIView>(_ type: View.Type, in controller: WebShellViewController) async throws -> View {
    let deadline = Date().addingTimeInterval(35)
    var result: UIView?
    repeat {
      result = controller.view.subviews.first { $0 is WKWebView || $0.accessibilityIdentifier == "reloadPage" }
      if result != nil { break }
      try await Task.sleep(nanoseconds: 100_000_000)
    } while Date() < deadline
    return try XCTUnwrap(result as? View, "Expected \(type) after starting the local proxy")
  }

  @MainActor
  private func verifyStartup(profile: String, script: String?) async throws {
    let controller = WebShellViewController(configureWebView: { configuration in
      if let script { configuration.userContentController.addUserScript(WKUserScript(source: script,
        injectionTime: .atDocumentStart, forMainFrameOnly: true)) }
    })
    let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
    let previous = scene?.windows.first(where: { $0.isKeyWindow })
    let window = scene.map { UIWindow(windowScene: $0) } ?? UIWindow(frame: UIScreen.main.bounds)
    window.rootViewController = controller
    window.makeKeyAndVisible()
    defer { window.isHidden = true; window.rootViewController = nil; previous?.makeKeyAndVisible() }
    controller.loadViewIfNeeded()
    let webView = try await waitForStartupView(WKWebView.self, in: controller)
    let deadline = Date().addingTimeInterval(45)
    var ready = false
    while Date() < deadline {
      ready = (try? await webView.evaluateJavaScript("document.querySelector('.app') !== null")) as? Bool ?? false
      if ready { break }
      try await Task.sleep(nanoseconds: 100_000_000)
    }
    if !ready {
      let message = try? await webView.evaluateJavaScript("document.body.innerText")
      XCTFail("Production WebView did not start: \(message ?? "no page")")
      return
    }
    let rawGeometry = try await webView.evaluateJavaScript("""
      ({viewport: innerWidth, page: document.documentElement.scrollWidth,
        form: document.querySelector('.app').getAttribute('data-form-factor')})
      """)
    let geometry = try XCTUnwrap(rawGeometry as? [String: Any])
    let form = UIDevice.current.userInterfaceIdiom == .pad ? "tablet" : "phone"
    XCTAssertEqual(geometry["form"] as? String, form)
    XCTAssertLessThanOrEqual((geometry["page"] as? Double) ?? .infinity, ((geometry["viewport"] as? Double) ?? 0) + 1)
    let compatReady = (try? await webView.evaluateJavaScript("""
      Object.hasOwn({ok: 1}, 'ok') && [10, 20, 30].at(-1) === 30 && 'abc'.at(-1) === 'c' &&
      [1, 2, 3, 2].findLast(v => v === 2) === 2 && [1, 2, 3, 2].findLastIndex(v => v === 2) === 3
      """)) as? Bool ?? false
    XCTAssertTrue(compatReady, "Safari 15 compatibility polyfills must be installed")
    if profile == "current" { await waitForArtwork(webView, selector: ".m-hero__card .hero__img[data-loaded]") }
    let snapshot = try await captureSnapshot(webView)
    let attachment = XCTAttachment(image: snapshot)
    attachment.name = "startup-\(form)-\(profile)"
    attachment.lifetime = .keepAlways
    add(attachment)

    for (routeName, hash, readyExpr) in [
      ("channel", "#/channel/movie", "document.querySelector('.filters') !== null"),
      ("settings", "#/settings", "document.querySelector('.page__title')?.textContent === '设置' && !!document.querySelector('.settings__body .switch')"),
    ] {
      _ = try? await webView.evaluateJavaScript("location.hash = '\(hash)'")
      let routeDeadline = Date().addingTimeInterval(10)
      var routeReady = false
      while Date() < routeDeadline {
        routeReady = (try? await webView.evaluateJavaScript(readyExpr)) as? Bool ?? false
        if routeReady { break }
        try await Task.sleep(nanoseconds: 100_000_000)
      }
      XCTAssertTrue(routeReady, "Route \(routeName) did not render for \(form)-\(profile)")
      if routeName == "channel" && profile == "current" {
        await waitForArtwork(webView, selector: ".grid .card__img[data-loaded]")
      }
      try await Task.sleep(nanoseconds: 350_000_000)
      let rawRouteGeometry = try await webView.evaluateJavaScript("""
        ({viewport: innerWidth, page: document.documentElement.scrollWidth,
          form: document.querySelector('.app')?.getAttribute('data-form-factor')})
        """)
      let routeGeometry = try XCTUnwrap(rawRouteGeometry as? [String: Any])
      XCTAssertEqual(routeGeometry["form"] as? String, form)
      XCTAssertLessThanOrEqual((routeGeometry["page"] as? Double) ?? .infinity, ((routeGeometry["viewport"] as? Double) ?? 0) + 1)
      let routeShot = try await captureSnapshot(webView)
      let routeAttachment = XCTAttachment(image: routeShot)
      routeAttachment.name = "\(routeName)-\(form)-\(profile)"
      routeAttachment.lifetime = .keepAlways
      add(routeAttachment)
    }
    if profile == "current" {
      controller.setFullscreen(true)
      controller.webViewWebContentProcessDidTerminate(webView)
      XCTAssertFalse(controller.prefersStatusBarHidden)
      XCTAssertEqual(controller.supportedInterfaceOrientations, WebShellViewController.browsingOrientations)
      try await waitForHome(webView)
      controller.webViewWebContentProcessDidTerminate(webView)
      let retry = try XCTUnwrap(controller.view.subviews.first { $0.accessibilityIdentifier == "reloadPage" } as? UIButton)
      _ = try await webView.evaluateJavaScript("location.hash = '#/settings'")
      retry.sendActions(for: .touchUpInside)
      XCTAssertNil(retry.superview)
      try await waitForHome(webView)
    }
  }

  @MainActor
  private func waitForHome(_ webView: WKWebView) async throws {
    let deadline = Date().addingTimeInterval(15)
    while Date() < deadline {
      let ready = try? await webView.evaluateJavaScript("""
        location.pathname === '/index.html' && ['', '#/'].includes(location.hash) && !!document.querySelector('.app')
        """)
      if ready as? Bool == true { return }
      try await Task.sleep(nanoseconds: 100_000_000)
    }
    XCTFail("Failed to restore the local home page")
  }

  // Capture live content when available, keeping the layout check independent of the CDN.
  @MainActor
  private func waitForArtwork(_ webView: WKWebView, selector: String) async {
    let deadline = Date().addingTimeInterval(6)
    while Date() < deadline {
      let loaded = try? await webView.evaluateJavaScript("document.querySelector('\(selector)') !== null")
      if loaded as? Bool == true { break }
      try? await Task.sleep(nanoseconds: 250_000_000)
    }
  }

  @MainActor
  private func captureSnapshot(_ webView: WKWebView) async throws -> UIImage {
    try await withCheckedThrowingContinuation { continuation in
      webView.takeSnapshot(with: nil) { image, error in
        if let error {
          continuation.resume(throwing: error)
        } else if let image {
          continuation.resume(returning: image)
        } else {
          continuation.resume(throwing: NSError(domain: "PandaWebStartupTests", code: 1))
        }
      }
    }
  }

  static let ios15Capabilities = """
    (() => {
      Reflect.deleteProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback');
      Reflect.deleteProperty(window, 'VideoFrame');
      Reflect.deleteProperty(window, 'OffscreenCanvas');
      Reflect.deleteProperty(Object, 'hasOwn');
      Reflect.deleteProperty(window, 'structuredClone');
      Reflect.deleteProperty(Array.prototype, 'at');
      Reflect.deleteProperty(String.prototype, 'at');
      Reflect.deleteProperty(Array.prototype, 'findLast');
      Reflect.deleteProperty(Array.prototype, 'findLastIndex');
      Reflect.deleteProperty(Crypto.prototype, 'randomUUID');
      Reflect.deleteProperty(AbortSignal.prototype, 'throwIfAborted');
      const original = RegExp;
      const check = args => { if (/\\(\\?<([=!])/.test(String(args[0]))) throw new SyntaxError('RegExp lookbehind unavailable'); };
      window.RegExp = new Proxy(original, {
        // WebKit checks the receiver of RegExp.$1 and other static getters.
        get(target, key) { return Reflect.get(target, key, target); },
        construct(target, args, newTarget) { check(args); return Reflect.construct(target, args, newTarget); },
        apply(target, thisArg, args) { check(args); return Reflect.apply(target, thisArg, args); }
      });
    })();
    """
}
#endif
