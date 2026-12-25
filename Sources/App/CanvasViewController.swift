import MetalKit
import UIKit
import WebKit

/// Hosts the Dual-Plane Paper for iPad architecture:
/// - Plane 1: WKWebView running the zero-dependency 1:1 Paper DOM + WebGL2 engine offline via paper-app://
/// - Plane 2: 120Hz ProMotion Metal overlay (OverlayMetalRenderer) for zero-lag Pencil 2 ink & hover reticles
/// - Plane 3: Native PencilOverlayView (M2 zOffset Hover, Double-Tap, Force-to-Drill, 2/3-finger undo)
///            + MicroAudioEngine + embedded LocalMCPServer (port 4318)
final class CanvasViewController: UIViewController, WKScriptMessageHandler, WKNavigationDelegate, PencilOverlayDelegate {
    private var webView: WKWebView!
    private var metalView: MTKView!
    private var metalRenderer: OverlayMetalRenderer?
    private var pencilOverlay: PencilOverlayView!
    private let audioEngine = MicroAudioEngine()
    private let mcpServer = LocalMCPServer(port: 4318)
    private var mcpEndpointURL: String = "http://127.0.0.1:4318/mcp/write_html"
    private var isWebReady = false

    override var prefersStatusBarHidden: Bool { true }
    override var prefersHomeIndicatorAutoHidden: Bool { true }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0.933, green: 0.933, blue: 0.933, alpha: 1.0) // #EEEEEE Paper Light

        setupWebView()
        setupMetalAndPencilOverlay()
        startMCPServer()
        loadWebEngine()
    }

    private func setupWebView() {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(WebEngineSchemeHandler(), forURLScheme: WebEngineSchemeHandler.scheme)
        config.userContentController.add(self, name: "paperNative")
        config.allowsInlineMediaPlayback = true

        webView = WKWebView(frame: view.bounds, configuration: config)
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        webView.navigationDelegate = self
        webView.isOpaque = true
        webView.backgroundColor = view.backgroundColor
        webView.scrollView.isScrollEnabled = false
        webView.scrollView.bounces = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        #if DEBUG
        if #available(iOS 16.4, *) {
            webView.isInspectable = true
        }
        #endif
        view.addSubview(webView)
    }

    private func setupMetalAndPencilOverlay() {
        metalView = MTKView(frame: view.bounds)
        metalView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(metalView)

        metalRenderer = OverlayMetalRenderer(mtkView: metalView)
        metalRenderer?.onMeasuredHz = { [weak self] hz in
            guard let self, self.isWebReady else { return }
            let js = "window.__paperBridge && window.__paperBridge.setNativeMetrics(\(String(format: "%.1f", hz)), \(self.jsString(self.mcpEndpointURL)));"
            self.webView.evaluateJavaScript(js, completionHandler: nil)
        }

        pencilOverlay = PencilOverlayView(frame: view.bounds)
        pencilOverlay.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        pencilOverlay.metalRenderer = metalRenderer
        pencilOverlay.delegate = self
        view.addSubview(pencilOverlay)
    }

    private func startMCPServer() {
        mcpEndpointURL = mcpServer.start()
        mcpServer.onWriteHTML = { [weak self] id, name, html in
            guard let self else { return }
            self.audioEngine.play(.commit)
            let js = "window.__paperBridge && window.__paperBridge.mcpUpsertHtml(\(self.jsString(id)), \(self.jsString(name)), \(self.jsString(html)));"
            self.webView.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    private func loadWebEngine() {
        let url = URL(string: "\(WebEngineSchemeHandler.scheme)://local/index.html")!
        webView.load(URLRequest(url: url))
    }

    // MARK: - WKNavigationDelegate
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        isWebReady = true
        let js = "window.__paperBridge && window.__paperBridge.setNativeMetrics(120, \(jsString(mcpEndpointURL)));"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    // MARK: - WKScriptMessageHandler (WebEngine -> Native)
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "paperNative",
              let body = message.body as? [String: Any],
              let type = body["type"] as? String else {
            return
        }

        switch type {
        case "microAudio":
            if let kindRaw = body["kind"] as? String,
               let kind = MicroAudioEngine.ClickKind(rawValue: kindRaw) {
                audioEngine.play(kind)
            }
        case "themeChanged":
            let isDark = (body["theme"] as? String) == "dark"
            view.backgroundColor = isDark
                ? UIColor(red: 0.157, green: 0.157, blue: 0.157, alpha: 1.0) // #282828
                : UIColor(red: 0.933, green: 0.933, blue: 0.933, alpha: 1.0) // #EEEEEE
            webView.backgroundColor = view.backgroundColor
        case "toolChanged":
            let tool = (body["tool"] as? String) ?? "select"
            pencilOverlay.capturesInkStrokes = (tool == "sketch" || tool == "agent")
        default:
            break
        }
    }

    // MARK: - PencilOverlayDelegate (Native 120Hz/240Hz -> WebEngine)
    func pencilDidHover(point: CGPoint, zOffset: CGFloat, altitudeDeg: CGFloat, azimuthDeg: CGFloat, phase: String) {
        guard isWebReady else { return }
        let js = String(
            format: "window.__paperBridge && window.__paperBridge.hover(%.1f,%.1f,%.3f,%.1f,%.1f,'%@');",
            point.x, point.y, zOffset, altitudeDeg, azimuthDeg, phase
        )
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    func pencilDidDoubleTap(at point: CGPoint) {
        audioEngine.play(.radialTick)
        guard isWebReady else { return }
        let js = String(format: "window.__paperBridge && window.__paperBridge.doubleTap(%.1f,%.1f);", point.x, point.y)
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    func pencilDidForceDrill(point: CGPoint, normForce: CGFloat, phase: String) {
        guard isWebReady else { return }
        let js = String(
            format: "window.__paperBridge && window.__paperBridge.forceDrill(%.1f,%.1f,%.3f,'%@');",
            point.x, point.y, normForce, phase
        )
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    func pencilDidCommitStroke(points: [CGPoint]) {
        guard isWebReady, points.count >= 4 else { return }
        let flat = points.flatMap { [String(format: "%.1f", $0.x), String(format: "%.1f", $0.y)] }.joined(separator: ",")
        let js = "window.__paperBridge && window.__paperBridge.commitStroke([\(flat)]);"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    func canvasDidTwoFingerUndo() {
        audioEngine.play(.snap)
        webView.evaluateJavaScript("window.__paperBridge && window.__paperBridge.undo();", completionHandler: nil)
    }

    func canvasDidThreeFingerRedo() {
        audioEngine.play(.snap)
        webView.evaluateJavaScript("window.__paperBridge && window.__paperBridge.redo();", completionHandler: nil)
    }

    private func jsString(_ str: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: [str]),
              let arr = String(data: data, encoding: .utf8),
              arr.count >= 2 else {
            return "\"\""
        }
        return String(arr.dropFirst().dropLast())
    }
}
