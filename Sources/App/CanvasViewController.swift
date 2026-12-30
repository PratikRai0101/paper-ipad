import MetalKit
import PhotosUI
import UIKit
import WebKit

/// Hosts the Dual-Plane Paper for iPad architecture:
/// - Plane 1: WKWebView running the zero-dependency 1:1 Paper DOM + WebGL2 engine offline via paper-app://
/// - Plane 2: 120Hz ProMotion Metal overlay (OverlayMetalRenderer) for zero-lag Pencil 2 ink & hover reticles
/// - Plane 3: Root-mounted M2 Hover, Pencil 2 Double-Tap (+ iOS 17.5+ Squeeze), simultaneous 2-finger
///            pan & pinch-to-zoom, 2/3-finger Undo/Redo, MicroAudioEngine, and LocalMCPServer (port 4318).
///
/// Subsystems live in focused extensions:
/// - `CanvasViewController+Bridge`: `WKScriptMessageHandler`, save/load/share/photo/home resource bridge helpers and `paper://` links.
/// - `CanvasViewController+MCP`: MCP server callbacks, schema validation, `runTool`, native resource/file tools and WebEngine forwarding.
/// - `CanvasViewController+Export`: screenshot, export, combined PDF, fill image, capture/raster/PDF pipelines and `ExportJob`.
/// - `CanvasViewController+Pencil`: Pencil/hardware input, hover, force, double-tap, pan/zoom/undo gestures and exclusion rects.
final class CanvasViewController: UIViewController, WKScriptMessageHandler, WKNavigationDelegate, PencilOverlayDelegate, UIPencilInteractionDelegate, UIGestureRecognizerDelegate, PHPickerViewControllerDelegate {
    var webView: WKWebView!
    private var metalView: MTKView!
    var metalRenderer: OverlayMetalRenderer?
    var pencilOverlay: PencilOverlayView!
    let audioEngine = MicroAudioEngine()
    let mcpServer = LocalMCPServer(port: 4318)
    let projectStore = ProjectStore()
    var mcpEndpointURL: String = "http://127.0.0.1:4318/mcp"
    var isWebReady = false
    /// Whether the launch project was handed to the canvas. Links wait for it, or it would replace what they opened.
    var hasRestoredLaunchProject = false
    /// The canvas on screen, so `open(_:)` can deliver a link that arrives while one exists.
    static weak var current: CanvasViewController?
    /// A `paper://` link that hasn't been opened yet. It can arrive before the canvas exists.
    static var pendingLink: URL?
    /// The project the canvas is showing, as far as native knows. Autosaves are written under this name.
    var currentProjectName: String?
    /// Old directory name -> new name, while the canvas may still send saves under a name an agent just changed.
    var renamedProjects: [String: String] = [:]
    /// Captures move the camera, so they run one at a time.
    var lastCapture: Task<Void, Never>?
    var lastHoverPoint: CGPoint = CGPoint(x: 540, y: 380)
    var lastValidAzimuthDeg: CGFloat = 132.0
    var isHoverJSInFlight: Bool = false
    var pendingHover: (point: CGPoint, zOffset: CGFloat, altitudeDeg: CGFloat, azimuthDeg: CGFloat, phase: String)?
    var lastForceDispatchTime: CFTimeInterval = 0
    var lastAutoThumbTime: CFTimeInterval = 0
    var activeTool: String = "select"
    var isForceDrillActive: Bool = false
    var lastPanTranslation: CGPoint = .zero
    var isPanZoomJSInFlight: Bool = false
    var pendingPanDx: CGFloat = 0
    var pendingPanDy: CGFloat = 0
    var pendingZoomFactor: CGFloat = 1.0
    var pendingZoomCenter: CGPoint = .zero

    override var prefersStatusBarHidden: Bool { true }
    override var prefersHomeIndicatorAutoHidden: Bool { true }

    override func viewDidLoad() {
        super.viewDidLoad()
        Self.current = self
        view.backgroundColor = UIColor(red: 0.933, green: 0.933, blue: 0.933, alpha: 1.0) // #EEEEEE Paper Light

        setupWebView()
        setupMetalAndPencilOverlay()
        audioEngine.attach(to: view)
        setupRootHardwareGestures()
        startMCPServer()
        loadWebEngine()
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleWillEnterForeground),
            name: UIApplication.willEnterForegroundNotification,
            object: nil
        )
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        metalRenderer?.invalidate()
    }

    @objc private func handleWillEnterForeground() {
        mcpServer.restartIfNeeded()
    }

    /// While the stage has `capturing-thumb`, only pages of the canvas are drawn: every drawer, bar, palette and popover on it
    /// is hidden, including any added while the capture runs. Covers screenshots, PDFs, shared snapshots and thumbnails.
    private static let captureStyleJS = """
    const style = document.createElement('style');
    style.textContent = `#canvasStage.capturing-thumb > :not(#canvasWorld):not(.canvas-world), #canvasStage.capturing-thumb .comment-pin {
      transition: none !important; animation: none !important; opacity: 0 !important; visibility: hidden !important;
    }`;
    document.head.appendChild(style);
    """

    private func setupWebView() {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(WebEngineSchemeHandler(), forURLScheme: WebEngineSchemeHandler.scheme)
        config.userContentController.add(self, name: "paperNative")
        config.allowsInlineMediaPlayback = true
        config.userContentController.addUserScript(WKUserScript(source: Self.captureStyleJS, injectionTime: .atDocumentEnd, forMainFrameOnly: true))

        webView = WKWebView(frame: view.bounds, configuration: config)
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        webView.navigationDelegate = self
        webView.isOpaque = true
        webView.backgroundColor = view.backgroundColor
        webView.scrollView.isScrollEnabled = false
        webView.scrollView.bounces = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        #if DEBUG
        webView.isInspectable = true
        #endif
        view.addSubview(webView)
    }

    private func setupMetalAndPencilOverlay() {
        metalView = MTKView(frame: view.bounds)
        metalView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(metalView)

        metalRenderer = OverlayMetalRenderer(mtkView: metalView)
        metalRenderer?.onMeasuredHz = { [weak self] hz in
            self?.pushNativeMetrics(hz: hz)
        }

        pencilOverlay = PencilOverlayView(frame: view.bounds)
        pencilOverlay.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        pencilOverlay.metalRenderer = metalRenderer
        pencilOverlay.delegate = self
        view.addSubview(pencilOverlay)
    }

    private func loadWebEngine() {
        let url = URL(string: "\(WebEngineSchemeHandler.scheme)://local/index.html")!
        webView.load(URLRequest(url: url))
    }

    // MARK: - WKNavigationDelegate (Lock WKWebView strictly to paper-app:// so artboard links can NEVER hijack the native bridge!)
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.cancel)
            return
        }
        let scheme = (url.scheme ?? "").lowercased()
        if scheme == WebEngineSchemeHandler.scheme || scheme == "about" {
            decisionHandler(.allow)
            return
        }
        // Open external http(s) links safely in Safari outside WKWebView (never give external origins window.webkit.messageHandlers!)
        if (scheme == "https" || scheme == "http"), navigationAction.navigationType == .linkActivated {
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
        }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        isWebReady = true
        pushNativeMetrics()
    }
}
