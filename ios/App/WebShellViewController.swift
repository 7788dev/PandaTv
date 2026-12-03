import UIKit
import WebKit

final class WebShellViewController: UIViewController, WKNavigationDelegate, WKUIDelegate {
  private var webView: WKWebView!
  private var proxyServer: LocalProxyServer?
  private var isFullscreen = false

  override var preferredStatusBarStyle: UIStatusBarStyle {
    .lightContent
  }

  override var prefersStatusBarHidden: Bool {
    isFullscreen
  }

  override var prefersHomeIndicatorAutoHidden: Bool {
    isFullscreen
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = UIColor(red: 14.0 / 255.0, green: 13.0 / 255.0, blue: 11.0 / 255.0, alpha: 1.0)
    startServerAndLoadWebView()
  }

  private func startServerAndLoadWebView() {
    let webRoot = Bundle.main.url(forResource: "WebBundle", withExtension: nil)
      ?? Bundle.main.bundleURL.appendingPathComponent("WebBundle")
    let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
      ?? FileManager.default.temporaryDirectory
    let storageRoot = appSupport.appendingPathComponent("panda-storage", isDirectory: true)
    let platform = UIDevice.current.userInterfaceIdiom == .pad ? "ipados" : "ios"
    let version = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "1.2.2"

    let server = LocalProxyServer(
      webRoot: webRoot,
      storageRoot: storageRoot,
      platformName: platform,
      appVersion: version
    )
    server.onNativeAction = { [weak self] event in
      self?.handleNativeAction(event)
    }

    do {
      _ = try server.start()
    } catch {
      showBootError(error.localizedDescription)
      return
    }
    self.proxyServer = server

    let config = WKWebViewConfiguration()
    config.allowsInlineMediaPlayback = true
    config.mediaTypesRequiringUserActionForPlayback = []
    config.allowsPictureInPictureMediaPlayback = true
    config.allowsAirPlayForMediaPlayback = true

    let bootstrapPayload: [String: Any] = [
      "token": server.sessionSecret,
      "platform": platform,
      "version": version,
      "arch": "arm64",
      "origin": server.origin,
    ]
    if let jsonData = try? JSONSerialization.data(withJSONObject: bootstrapPayload),
       let jsonText = String(data: jsonData, encoding: .utf8)
    {
      let script = WKUserScript(
        source: "window.__PANDA_NATIVE__ = \(jsonText);",
        injectionTime: .atDocumentStart,
        forMainFrameOnly: true
      )
      config.userContentController.addUserScript(script)
    }

    let wv = WKWebView(frame: view.bounds, configuration: config)
    wv.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    wv.isOpaque = false
    wv.backgroundColor = view.backgroundColor
    wv.scrollView.backgroundColor = view.backgroundColor
    wv.scrollView.contentInsetAdjustmentBehavior = .never
    wv.scrollView.bounces = false
    wv.allowsBackForwardNavigationGestures = false
    wv.navigationDelegate = self
    wv.uiDelegate = self
    view.addSubview(wv)
    self.webView = wv

    if let url = URL(string: "\(server.origin)/index.html") {
      wv.load(URLRequest(url: url))
    }
  }

  private func handleNativeAction(_ event: NativeActionEvent) {
    switch event.name {
    case "fullscreen":
      let enabled = (event.payload["enabled"] as? Bool) ?? false
      isFullscreen = enabled
      UIView.animate(withDuration: 0.2) {
        self.setNeedsStatusBarAppearanceUpdate()
      }
      setNeedsUpdateOfHomeIndicatorAutoHidden()

    case "orientation":
      guard UIDevice.current.userInterfaceIdiom != .pad else { return }
      let mode = (event.payload["mode"] as? String) ?? "portrait"
      let targetMask: UIInterfaceOrientationMask
      switch mode {
      case "landscape":
        targetMask = .landscape
      case "auto":
        targetMask = [.portrait, .landscapeLeft, .landscapeRight]
      default:
        targetMask = .portrait
      }
      AppOrientation.mask = targetMask
      if #available(iOS 16.0, *) {
        setNeedsUpdateOfSupportedInterfaceOrientations()
        if let scene = view.window?.windowScene {
          let prefs = UIWindowScene.GeometryPreferences.iOS(interfaceOrientations: targetMask)
          scene.requestGeometryUpdate(prefs) { _ in }
        }
      } else {
        if mode == "landscape" {
          UIDevice.current.setValue(UIInterfaceOrientation.landscapeRight.rawValue, forKey: "orientation")
        } else {
          UIDevice.current.setValue(UIInterfaceOrientation.portrait.rawValue, forKey: "orientation")
        }
        UIViewController.attemptRotationToDeviceOrientation()
      }

    case "open-url":
      if let raw = event.payload["url"] as? String,
         let url = URL(string: raw),
         let scheme = url.scheme?.lowercased(),
         scheme == "https" || scheme == "http"
      {
        UIApplication.shared.open(url, options: [:], completionHandler: nil)
      }

    default:
      break
    }
  }

  private func showBootError(_ message: String) {
    let label = UILabel()
    label.translatesAutoresizingMaskIntoConstraints = false
    label.textColor = UIColor(red: 239.0 / 255.0, green: 234.0 / 255.0, blue: 226.0 / 255.0, alpha: 1.0)
    label.font = .systemFont(ofSize: 15)
    label.numberOfLines = 0
    label.textAlignment = .center
    label.text = "Panda 启动失败：\(message)"
    view.addSubview(label)
    NSLayoutConstraint.activate([
      label.centerXAnchor.constraint(equalTo: view.centerXAnchor),
      label.centerYAnchor.constraint(equalTo: view.centerYAnchor),
      label.leadingAnchor.constraint(greaterThanOrEqualTo: view.leadingAnchor, constant: 24),
      label.trailingAnchor.constraint(lessThanOrEqualTo: view.trailingAnchor, constant: -24),
    ])
  }

  // MARK: - WKNavigationDelegate

  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = navigationAction.request.url else {
      decisionHandler(.allow)
      return
    }
    if url.host == "127.0.0.1" || url.host == "localhost" || url.scheme == "about" || url.scheme == "blob" {
      decisionHandler(.allow)
      return
    }
    if navigationAction.navigationType == .linkActivated,
       let scheme = url.scheme?.lowercased(),
       scheme == "http" || scheme == "https"
    {
      UIApplication.shared.open(url, options: [:], completionHandler: nil)
      decisionHandler(.cancel)
      return
    }
    decisionHandler(.allow)
  }

  func webView(
    _ webView: WKWebView,
    createWebViewWith configuration: WKWebViewConfiguration,
    for navigationAction: WKNavigationAction,
    windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    if let url = navigationAction.request.url,
       let scheme = url.scheme?.lowercased(),
       scheme == "http" || scheme == "https"
    {
      UIApplication.shared.open(url, options: [:], completionHandler: nil)
    }
    return nil
  }
}
