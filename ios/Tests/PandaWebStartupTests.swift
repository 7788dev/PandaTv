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
  private func verifyStartup(profile: String, script: String?) async throws {
    let controller = WebShellViewController { configuration in
      if let script { configuration.userContentController.addUserScript(WKUserScript(source: script,
        injectionTime: .atDocumentStart, forMainFrameOnly: true)) }
    }
    let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
    let previous = scene?.windows.first(where: { $0.isKeyWindow })
    let window = scene.map { UIWindow(windowScene: $0) } ?? UIWindow(frame: UIScreen.main.bounds)
    window.rootViewController = controller
    window.makeKeyAndVisible()
    defer { window.isHidden = true; window.rootViewController = nil; previous?.makeKeyAndVisible() }
    controller.loadViewIfNeeded()
    let webView = try XCTUnwrap(controller.view.subviews.compactMap { $0 as? WKWebView }.first)
    let deadline = Date().addingTimeInterval(20)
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
    let snapshot = try await webView.takeSnapshot(with: nil)
    let attachment = XCTAttachment(image: try XCTUnwrap(snapshot))
    attachment.name = "startup-\(form)-\(profile)"
    attachment.lifetime = .keepAlways
    add(attachment)
  }

  private static let ios15Capabilities = """
    (() => {
      Reflect.deleteProperty(Object, 'hasOwn');
      Reflect.deleteProperty(window, 'structuredClone');
      Reflect.deleteProperty(Array.prototype, 'at');
      Reflect.deleteProperty(Array.prototype, 'findLast');
      Reflect.deleteProperty(Crypto.prototype, 'randomUUID');
      Reflect.deleteProperty(AbortSignal.prototype, 'throwIfAborted');
      const original = RegExp;
      const check = args => { if (/\\(\\?<([=!])/.test(String(args[0]))) throw new SyntaxError('RegExp lookbehind unavailable'); };
      window.RegExp = new Proxy(original, {
        construct(target, args, newTarget) { check(args); return Reflect.construct(target, args, newTarget); },
        apply(target, thisArg, args) { check(args); return Reflect.apply(target, thisArg, args); }
      });
    })();
    """
}
#endif
