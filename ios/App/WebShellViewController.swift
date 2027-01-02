import UIKit
import WebKit

final class WebShellViewController: UIViewController, WKNavigationDelegate, WKUIDelegate {
  typealias ProxyStarter = @Sendable (LocalProxyServer) throws -> Void

  private var webView: WKWebView!
  private var proxyServer: LocalProxyServer?
  private var startingServer = false
  private var bootErrorButton: UIButton?
  private var lastRecovery: TimeInterval?
  private var isFullscreen = false
  private let startProxy: ProxyStarter
  private let configureWebView: (WKWebViewConfiguration) -> Void

  init(
    startProxy: @escaping ProxyStarter = { try $0.start() },
    configureWebView: @escaping (WKWebViewConfiguration) -> Void = { _ in }
  ) {
    self.startProxy = startProxy
    self.configureWebView = configureWebView
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) {
    self.startProxy = { try $0.start() }
    self.configureWebView = { _ in }
    super.init(coder: coder)
  }

  static var browsingOrientations: UIInterfaceOrientationMask {
    UIDevice.current.userInterfaceIdiom == .pad ? .all : .portrait
  }

  override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
    isFullscreen ? .landscape : Self.browsingOrientations
  }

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
    view.backgroundColor = UIColor(red: 11.0 / 255.0, green: 12.0 / 255.0, blue: 15.0 / 255.0, alpha: 1.0)
    startServerAndLoadWebView()
  }

  private func startServerAndLoadWebView() {
    guard !startingServer else { return }
    startingServer = true
    let platform = UIDevice.current.userInterfaceIdiom == .pad ? "ipados" : "ios"
    let version = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "1.2.3"

    DispatchQueue.global(qos: .userInitiated).async { [weak self, startProxy] in
      let webRoot = Bundle.main.url(forResource: "WebBundle", withExtension: nil)
        ?? Bundle.main.bundleURL.appendingPathComponent("WebBundle")
      let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
        ?? FileManager.default.temporaryDirectory
      let server = LocalProxyServer(
        webRoot: webRoot,
        storageRoot: appSupport.appendingPathComponent("panda-storage", isDirectory: true),
        platformName: platform,
        appVersion: version
      )
      do {
        try startProxy(server)
        DispatchQueue.main.async { [weak self] in self?.finishStartup(server) }
      } catch {
        DispatchQueue.main.async { [weak self] in self?.finishStartup(nil) }
      }
    }
  }

  private func finishStartup(_ server: LocalProxyServer?) {
    startingServer = false
    guard let server else {
      showBootError()
      return
    }
    server.onNativeAction = { [weak self] event in
      self?.handleNativeAction(event)
    }
    self.proxyServer = server

    let config = WKWebViewConfiguration()
    config.allowsInlineMediaPlayback = true
    config.mediaTypesRequiringUserActionForPlayback = []
    config.allowsPictureInPictureMediaPlayback = true
    config.allowsAirPlayForMediaPlayback = true
    configureWebView(config)

    let bootstrapPayload: [String: Any] = [
      "token": server.sessionSecret,
      "platform": server.platformName,
      "ipaTransfer": true,
      "version": server.appVersion,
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

    loadHome()
  }

  @objc private func loadHome() {
    bootErrorButton?.removeFromSuperview()
    bootErrorButton = nil
    guard let server = proxyServer else {
      startServerAndLoadWebView()
      return
    }
    // A terminated player may have been in fullscreen. Start at the local
    // home page so a broken stream cannot immediately reopen itself.
    guard let url = URL(string: "\(server.origin)/index.html"),
          webView.load(URLRequest(url: url)) != nil else {
      showBootError()
      return
    }
  }

  private func handleNativeAction(_ event: NativeActionEvent) {
    switch event.name {
    case "history-transfer":
      if let id = event.payload["id"] as? String, UUID(uuidString: id) != nil {
        webView?.evaluateJavaScript("window.__pandaHistory && window.__pandaHistory('\(id)')")
      }
    case "fullscreen":
      setFullscreen((event.payload["enabled"] as? Bool) ?? false)

    case "share-ipa":
      guard let file = event.payload["file"] as? URL, presentedViewController == nil else { return }
      let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
      sheet.popoverPresentationController?.sourceView = view
      sheet.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
      sheet.popoverPresentationController?.permittedArrowDirections = []
      sheet.completionWithItemsHandler = { _, _, _, _ in try? FileManager.default.removeItem(at: file) }
      present(sheet, animated: true)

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

  func setFullscreen(_ enabled: Bool) {
    guard isFullscreen != enabled else { return }
    isFullscreen = enabled
    guard let scene = viewIfLoaded?.window?.windowScene else { return }

    UIView.animate(withDuration: 0.2) {
      self.setNeedsStatusBarAppearanceUpdate()
    }
    setNeedsUpdateOfHomeIndicatorAutoHidden()

    let target: UIInterfaceOrientation?
    if enabled && !scene.interfaceOrientation.isLandscape {
      target = .landscapeRight
    } else if !enabled && Self.browsingOrientations == .portrait && scene.interfaceOrientation != .portrait {
      target = .portrait
    } else {
      target = nil
    }

    if #available(iOS 16.0, *) {
      setNeedsUpdateOfSupportedInterfaceOrientations()
      if let target {
        let mask: UIInterfaceOrientationMask = target == .landscapeRight ? .landscapeRight : .portrait
        scene.requestGeometryUpdate(.iOS(interfaceOrientations: mask)) { error in
          NSLog("Panda orientation request failed: %@", error.localizedDescription)
        }
      }
    } else {
      if let target {
        // UIKit pairs interface landscape values with the opposite device-orientation values.
        UIDevice.current.setValue(target.rawValue, forKey: "orientation")
      }
      UIViewController.attemptRotationToDeviceOrientation()
    }
  }

  private func showBootError(_ message: String = "Panda 启动失败") {
    let retry = bootErrorButton ?? UIButton(type: .system)
    retry.setTitle("\(message)，轻点重新加载", for: .normal)
    guard bootErrorButton == nil else { return }
    retry.translatesAutoresizingMaskIntoConstraints = false
    retry.tintColor = .white
    retry.backgroundColor = view.backgroundColor
    retry.titleLabel?.font = .preferredFont(forTextStyle: .body)
    retry.titleLabel?.numberOfLines = 0
    retry.titleLabel?.textAlignment = .center
    retry.accessibilityIdentifier = "reloadPage"
    retry.addTarget(self, action: #selector(loadHome), for: .touchUpInside)
    view.addSubview(retry)
    bootErrorButton = retry
    NSLayoutConstraint.activate([
      retry.centerYAnchor.constraint(equalTo: view.centerYAnchor),
      retry.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 24),
      retry.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -24),
      retry.heightAnchor.constraint(greaterThanOrEqualToConstant: 48),
    ])
  }

  // MARK: - WKNavigationDelegate

  func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge,
               completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
    let space = challenge.protectionSpace
    let internalPort = proxyServer?.publicProxyPort ?? 0
    if space.isProxy(), internalPort != 0,
       ["127.0.0.1", "localhost"].contains(space.host.lowercased()),
       space.port == Int(internalPort) {
      completionHandler(.cancelAuthenticationChallenge, nil)
      return
    }
    completionHandler(.performDefaultHandling, nil)
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    if (error as NSError).code != NSURLErrorCancelled { showBootError() }
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    if (error as NSError).code != NSURLErrorCancelled { showBootError() }
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    guard webView === self.webView else { return }
    setFullscreen(false)
    let now = ProcessInfo.processInfo.systemUptime
    if let lastRecovery, now - lastRecovery < 60 {
      showBootError("页面已停止")
      return
    }
    lastRecovery = now
    loadHome()
  }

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
