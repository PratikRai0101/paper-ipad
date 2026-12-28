import MetalKit
import PDFKit
import PhotosUI
import UIKit
import UIKit.UIGestureRecognizerSubclass
import WebKit

/// 100% passive Apple Pencil 240Hz force observer.
/// CRITICAL UIKit invariant: NEVER transitions to `.began` or `.changed` — always remains `.possible`
/// until ending in `.failed`, with `cancelsTouchesInView = false`. That guarantees it can NEVER
/// block or intercept any finger tap, Apple Pencil button tap, drag, resize, or WKWebView event,
/// while still receiving 240Hz `UITouch.force` updates even when the Pencil tip is held completely still!
private final class PassivePencilForceObserver: UIGestureRecognizer {
    var onForceSample: ((CGPoint, CGFloat, CGFloat, String) -> Void)?
    private var startPoint: CGPoint = .zero
    private var isTracking: Bool = false
    private var movedTooFar: Bool = false
    private var drillEngaged: Bool = false

    override init(target: Any?, action: Selector?) {
        super.init(target: target, action: action)
        allowedTouchTypes = [NSNumber(value: UITouch.TouchType.pencil.rawValue)]
        cancelsTouchesInView = false
        delaysTouchesBegan = false
        delaysTouchesEnded = false
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesBegan(touches, with: event)
        guard let touch = touches.first, touch.type == .pencil, let v = view else { return }
        startPoint = touch.preciseLocation(in: v)
        isTracking = true
        movedTooFar = false
        drillEngaged = false
        let maxF = max(0.01, touch.maximumPossibleForce)
        let norm = max(0.0, min(1.0, touch.force / maxF))
        onForceSample?(startPoint, norm, touch.force, "began")
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesMoved(touches, with: event)
        guard isTracking, let touch = touches.first, touch.type == .pencil, let v = view else { return }
        let pt = touch.preciseLocation(in: v)
        let dist = hypot(pt.x - startPoint.x, pt.y - startPoint.y)
        if !drillEngaged && dist > 18.0 {
            movedTooFar = true
        }
        guard !movedTooFar else { return }
        let maxF = max(0.01, touch.maximumPossibleForce)
        let norm = max(0.0, min(1.0, touch.force / maxF))
        if norm >= 0.26 {
            drillEngaged = true
        }
        onForceSample?(pt, norm, touch.force, "moved")
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesEnded(touches, with: event)
        if isTracking {
            let pt = touches.first?.preciseLocation(in: view) ?? startPoint
            onForceSample?(pt, 0.0, 0.0, "ended")
        }
        isTracking = false
        movedTooFar = false
        drillEngaged = false
        state = .failed
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesCancelled(touches, with: event)
        if isTracking {
            onForceSample?(startPoint, 0.0, 0.0, "ended")
        }
        isTracking = false
        movedTooFar = false
        drillEngaged = false
        state = .failed
    }

    override func reset() {
        super.reset()
        isTracking = false
        movedTooFar = false
        drillEngaged = false
    }
}

/// Hosts the Dual-Plane Paper for iPad architecture:
/// - Plane 1: WKWebView running the zero-dependency 1:1 Paper DOM + WebGL2 engine offline via paper-app://
/// - Plane 2: 120Hz ProMotion Metal overlay (OverlayMetalRenderer) for zero-lag Pencil 2 ink & hover reticles
/// - Plane 3: Root-mounted M2 Hover, Pencil 2 Double-Tap (+ iOS 17.5+ Squeeze), simultaneous 2-finger
///            pan & pinch-to-zoom, 2/3-finger Undo/Redo, MicroAudioEngine, and LocalMCPServer (port 4318).
final class CanvasViewController: UIViewController, WKScriptMessageHandler, WKNavigationDelegate, PencilOverlayDelegate, UIPencilInteractionDelegate, UIGestureRecognizerDelegate, PHPickerViewControllerDelegate {
    private var webView: WKWebView!
    private var metalView: MTKView!
    private var metalRenderer: OverlayMetalRenderer?
    private var pencilOverlay: PencilOverlayView!
    private let audioEngine = MicroAudioEngine()
    private let mcpServer = LocalMCPServer(port: 4318)
    private let projectStore = ProjectStore()
    private var mcpEndpointURL: String = "http://127.0.0.1:4318/mcp"
    private var isWebReady = false
    /// The project the canvas is showing, as far as native knows. Autosaves are written under this name.
    private var currentProjectName: String?
    /// Old directory name -> new name, while the canvas may still send saves under a name an agent just changed.
    private var renamedProjects: [String: String] = [:]
    /// Captures move the camera, so they run one at a time.
    private var lastCapture: Task<Void, Never>?
    private var lastHoverPoint: CGPoint = CGPoint(x: 540, y: 380)
    private var lastHoverDispatchTime: CFTimeInterval = 0
    private var lastValidAzimuthDeg: CGFloat = 132.0
    private var isHoverJSInFlight: Bool = false
    private var pendingHover: (point: CGPoint, zOffset: CGFloat, altitudeDeg: CGFloat, azimuthDeg: CGFloat, phase: String)?
    private var lastForceDispatchTime: CFTimeInterval = 0
    private var lastAutoThumbTime: CFTimeInterval = 0
    private var activeTool: String = "select"
    private var isForceDrillActive: Bool = false
    private var lastPanTranslation: CGPoint = .zero
    private var isPanZoomJSInFlight: Bool = false
    private var pendingPanDx: CGFloat = 0
    private var pendingPanDy: CGFloat = 0
    private var pendingZoomFactor: CGFloat = 1.0
    private var pendingZoomCenter: CGPoint = .zero

    override var prefersStatusBarHidden: Bool { true }
    override var prefersHomeIndicatorAutoHidden: Bool { true }

    override func viewDidLoad() {
        super.viewDidLoad()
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
    }

    @objc private func handleWillEnterForeground() {
        mcpServer.restartIfNeeded()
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
            let js = "window.__paperBridge && window.__paperBridge.setNativeMetrics(\(String(format: "%.1f", hz)), \(self.jsString(self.mcpEndpointURL)), \(self.jsString(self.mcpServer.sessionToken)), \(self.mcpServer.isListening ? "true" : "false"));"
            self.webView.evaluateJavaScript(js, completionHandler: nil)
        }

        pencilOverlay = PencilOverlayView(frame: view.bounds)
        pencilOverlay.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        pencilOverlay.metalRenderer = metalRenderer
        pencilOverlay.delegate = self
        view.addSubview(pencilOverlay)
    }

    /// Mounts M2 Hover, Pencil 2 Double-Tap, 2-finger pan/pinch, and 2/3-finger Undo/Redo
    /// directly on the root view so they work reliably in EVERY tool mode (not blocked by hitTest).
    private func setupRootHardwareGestures() {
        // 1. M2 iPad Pro 3D Electromagnetic Hover (zOffset 0..12mm + altitude + azimuth)
        let hover = UIHoverGestureRecognizer(target: self, action: #selector(handleRootHover(_:)))
        hover.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.pencil.rawValue)]
        hover.delegate = self
        view.addGestureRecognizer(hover)

        // 2. Apple Pencil 2 Double-Tap (+ iOS 17.5+ Pencil Pro Squeeze fallback) on root view
        let pencilInteraction = UIPencilInteraction()
        pencilInteraction.delegate = self
        view.addInteraction(pencilInteraction)

        // 3. Simultaneous Two-Finger Pan & Pinch-to-Zoom (palm-rejected: fingers only, never Pencil!)
        let twoFingerPan = UIPanGestureRecognizer(target: self, action: #selector(handleTwoFingerPan(_:)))
        twoFingerPan.minimumNumberOfTouches = 2
        twoFingerPan.maximumNumberOfTouches = 2
        twoFingerPan.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
        twoFingerPan.cancelsTouchesInView = false
        twoFingerPan.delegate = self
        view.addGestureRecognizer(twoFingerPan)

        let pinch = UIPinchGestureRecognizer(target: self, action: #selector(handlePinch(_:)))
        pinch.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
        pinch.cancelsTouchesInView = false
        pinch.delegate = self
        view.addGestureRecognizer(pinch)

        // 4. Two-Finger Tap = Undo, Three-Finger Tap = Redo
        let twoFingerTap = UITapGestureRecognizer(target: self, action: #selector(handleTwoFingerTap))
        twoFingerTap.numberOfTouchesRequired = 2
        twoFingerTap.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
        twoFingerTap.cancelsTouchesInView = false
        twoFingerTap.delegate = self
        view.addGestureRecognizer(twoFingerTap)

        let threeFingerTap = UITapGestureRecognizer(target: self, action: #selector(handleThreeFingerTap))
        threeFingerTap.numberOfTouchesRequired = 3
        threeFingerTap.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
        threeFingerTap.cancelsTouchesInView = false
        threeFingerTap.delegate = self
        view.addGestureRecognizer(threeFingerTap)

        // 5. 100% Passive 240Hz Apple Pencil 2 Force-to-Drill Observer (never claims/blocks touches!)
        let forceObserver = PassivePencilForceObserver(target: nil, action: nil)
        forceObserver.delegate = self
        forceObserver.onForceSample = { [weak self] point, normForce, rawForce, phase in
            self?.handlePassivePencilForce(point: point, normForce: normForce, rawForce: rawForce, phase: phase)
        }
        view.addGestureRecognizer(forceObserver)
    }

    private func isInsideInteractiveCanvas(_ point: CGPoint) -> Bool {
        let leftExclusion: CGFloat = pencilOverlay.panelsHidden ? 48 : 278
        let rightExclusion: CGFloat = pencilOverlay.panelsHidden ? 0 : 258
        if point.x < leftExclusion || point.x > view.bounds.width - rightExclusion {
            return false
        }
        for rect in pencilOverlay.excludedRects where rect.insetBy(dx: -8, dy: -8).contains(point) {
            return false
        }
        return true
    }

    private func handlePassivePencilForce(point: CGPoint, normForce: CGFloat, rawForce: CGFloat, phase: String) {
        if phase == "ended" {
            let wasActive = isForceDrillActive
            isForceDrillActive = false
            metalRenderer?.activeForce = 0
            if wasActive {
                pencilDidForceDrill(point: point, normForce: 0, phase: "ended")
            }
            return
        }

        // Only engage Force-to-Drill in Pointer ("select") mode inside the live canvas
        guard activeTool == "select", isInsideInteractiveCanvas(point) else {
            return
        }

        let now = CACurrentMediaTime()
        if !isForceDrillActive {
            // Threshold 0.28 = firm deliberate press on Apple Pencil 2 (normal tap is 0.05..0.22)
            guard normForce >= 0.28 else {
                // Still throttle live force readout update (~20Hz) for the Feedback popover calibration gauge
                if (now - lastForceDispatchTime) > 0.05 && isWebReady && normForce > 0.02 {
                    lastForceDispatchTime = now
                    let js = String(format: "window.__paperBridge && window.__paperBridge.forceTelemetry(%.2f,%.2f);", normForce, rawForce)
                    webView.evaluateJavaScript(js, completionHandler: nil)
                }
                return
            }
            isForceDrillActive = true
            lastForceDispatchTime = now
            let mapped = max(0.0, min(1.0, (normForce - 0.28) / 0.54))
            metalRenderer?.hoverPoint = point
            metalRenderer?.activeForce = max(0.18, mapped)
            pencilDidForceDrill(point: point, normForce: mapped, phase: "began")
            return
        }

        // Active Force-to-Drill: smooth 120Hz Metal pressure ring + ~60Hz JS depth stepping
        let mapped = max(0.0, min(1.0, (normForce - 0.24) / 0.58))
        metalRenderer?.hoverPoint = point
        metalRenderer?.activeForce = max(0.16, mapped)

        if (now - lastForceDispatchTime) >= 0.016 {
            lastForceDispatchTime = now
            pencilDidForceDrill(point: point, normForce: mapped, phase: "moved")
        }
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
        return true
    }

    @objc private func handleRootHover(_ gr: UIHoverGestureRecognizer) {
        let pt = gr.location(in: view)
        lastHoverPoint = pt

        let phase: String
        switch gr.state {
        case .began: phase = "began"
        case .changed: phase = "moved"
        default: phase = "ended"
        }

        // Coalesced zero-drop hover delivery:
        // Only defer to `pendingHover` when a JS call is ACTUALLY in flight — never orphan samples on a timer gate!
        // Also guard Apple Pencil 2's upright singularity (>78°): hold the last valid azimuth so holding the
        // Pencil near-vertical never snaps u_angle to 0°.
        let zOffset = gr.zOffset
        let altitudeDeg = gr.altitudeAngle * 180.0 / .pi
        let rawAzimuthDeg = gr.azimuthAngle(in: view) * 180.0 / .pi
        let azimuthDeg: CGFloat
        if altitudeDeg <= 78.0 {
            azimuthDeg = rawAzimuthDeg
            lastValidAzimuthDeg = rawAzimuthDeg
        } else {
            azimuthDeg = lastValidAzimuthDeg
        }

        if phase == "moved" && isHoverJSInFlight {
            pendingHover = (pt, zOffset, altitudeDeg, azimuthDeg, phase)
            return
        }
        pendingHover = nil
        lastHoverDispatchTime = CACurrentMediaTime()
        pencilDidHover(point: pt, zOffset: zOffset, altitudeDeg: altitudeDeg, azimuthDeg: azimuthDeg, phase: phase)
    }

    @objc private func handleTwoFingerPan(_ gr: UIPanGestureRecognizer) {
        let center = gr.location(in: view)
        switch gr.state {
        case .began:
            lastPanTranslation = .zero
        case .changed:
            let tr = gr.translation(in: view)
            let dx = tr.x - lastPanTranslation.x
            let dy = tr.y - lastPanTranslation.y
            lastPanTranslation = tr
            canvasDidTwoFingerPanZoom(dx: dx, dy: dy, scaleFactor: 1.0, center: center)
        default:
            lastPanTranslation = .zero
        }
    }

    @objc private func handlePinch(_ gr: UIPinchGestureRecognizer) {
        guard gr.state == .changed else { return }
        let center = gr.location(in: view)
        let factor = gr.scale
        gr.scale = 1.0
        canvasDidTwoFingerPanZoom(dx: 0, dy: 0, scaleFactor: factor, center: center)
    }

    @objc private func handleTwoFingerTap() {
        canvasDidTwoFingerUndo()
    }

    @objc private func handleThreeFingerTap() {
        canvasDidThreeFingerRedo()
    }

    // MARK: - UIPencilInteractionDelegate (Root-mounted Double-Tap + iOS 17.5+ Squeeze)
    func pencilInteractionDidTap(_ interaction: UIPencilInteraction) {
        pencilDidDoubleTap(at: lastHoverPoint)
    }

    @available(iOS 17.5, *)
    func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveSqueeze squeeze: UIPencilInteraction.Squeeze) {
        if squeeze.phase == .ended {
            pencilDidDoubleTap(at: lastHoverPoint)
        }
    }

    /// Interprets the result of a `window.__paperBridge.mcp*` call: `true` on success, or a string saying why nothing changed.
    private func finishMCPWrite(result: Any?, error: Error?, sound: MicroAudioEngine.ClickKind, fallback: String, completion: (Bool, String) -> Void) {
        if let error {
            completion(false, "Canvas error: \(error.localizedDescription)")
        } else if (result as? Bool) == true {
            audioEngine.play(sound)
            completion(true, "ok")
        } else {
            completion(false, (result as? String) ?? fallback)
        }
    }

    private func startMCPServer() {
        mcpServer.onStateChanged = { [weak self] isLive, url in
            guard let self else { return }
            self.mcpEndpointURL = url
            guard self.isWebReady else { return }
            let js = "window.__paperBridge && window.__paperBridge.setNativeMetrics(120, \(self.jsString(url)), \(self.jsString(self.mcpServer.sessionToken)), \(isLive ? "true" : "false"));"
            self.webView.evaluateJavaScript(js, completionHandler: nil)
        }
        mcpServer.onWriteHTML = { [weak self] id, name, html, completion in
            guard let self, self.isWebReady else {
                completion(false, "Canvas not ready")
                return
            }
            let js = "window.__paperBridge ? window.__paperBridge.mcpUpsertHtml(\(self.jsString(id)), \(self.jsString(name)), \(self.jsString(html))) : false"
            self.webView.evaluateJavaScript(js) { result, error in
                self.finishMCPWrite(result: result, error: error, sound: .commit, fallback: "WebEngine bridge unavailable", completion: completion)
            }
        }
        mcpServer.onUpdateStyles = { [weak self] nodeId, stylesJSON, completion in
            guard let self, self.isWebReady else {
                completion(false, "Canvas not ready")
                return
            }
            let js = "window.__paperBridge ? window.__paperBridge.mcpUpdateStyles(\(self.jsString(nodeId)), \(stylesJSON)) : false"
            self.webView.evaluateJavaScript(js) { result, error in
                self.finishMCPWrite(result: result, error: error, sound: .snap, fallback: "Node not found: \(nodeId)", completion: completion)
            }
        }
        mcpServer.onApplyShader = { [weak self] nodeId, shader, angle, tilt, completion in
            guard let self, self.isWebReady else {
                completion(false, "Canvas not ready")
                return
            }
            let js = "window.__paperBridge ? window.__paperBridge.mcpApplyShader(\(self.jsString(nodeId)), \(self.jsString(shader)), \(angle), \(tilt)) : false"
            self.webView.evaluateJavaScript(js) { result, error in
                self.finishMCPWrite(result: result, error: error, sound: .commit, fallback: "Node not found: \(nodeId)", completion: completion)
            }
        }
        mcpServer.onGetTree = { [weak self] completion in
            guard let self, self.isWebReady else {
                completion(#"{"ok":false,"nodes":[]}"#)
                return
            }
            self.webView.evaluateJavaScript("window.__paperBridge ? window.__paperBridge.mcpGetTree() : '{\"ok\":false,\"nodes\":[]}'") { result, _ in
                if let str = result as? String {
                    completion(str)
                } else {
                    completion(#"{"ok":true,"nodes":[]}"#)
                }
            }
        }
        mcpServer.onGetSelection = { [weak self] completion in
            guard let self, self.isWebReady else {
                completion(#"{"ok":false,"selected":null}"#)
                return
            }
            self.webView.evaluateJavaScript("window.__paperBridge ? window.__paperBridge.mcpGetSelection() : '{\"ok\":false,\"selected\":null}'") { result, _ in
                if let str = result as? String {
                    completion(str)
                } else {
                    completion(#"{"ok":true,"selected":null}"#)
                }
            }
        }
        mcpServer.onGetServerConfig = { [weak self] completion in
            Task { @MainActor in completion(await self?.serverConfigJSON() ?? "") }
        }
        mcpServer.onCallTool = { [weak self] sessionId, name, argsJSON, completion in
            Task { @MainActor in
                guard let self else { return completion(Self.toolError("Paper for iPad is closing.")) }
                completion(await self.runTool(name, sessionId: sessionId, argsJSON: argsJSON))
            }
        }
        mcpServer.onRemoveSession = { [weak self] sessionId in
            guard let self, self.isWebReady else { return }
            let js = "window.__paperBridge && window.__paperBridge.mcpRemoveSession && window.__paperBridge.mcpRemoveSession(\(self.jsString(sessionId))); true"
            self.webView.evaluateJavaScript(js, completionHandler: nil)
        }
        // Started last, so no request can arrive before the callbacks above exist
        mcpEndpointURL = mcpServer.start()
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
        let js = "window.__paperBridge && window.__paperBridge.setNativeMetrics(120, \(jsString(mcpEndpointURL)), \(jsString(mcpServer.sessionToken)), \(mcpServer.isListening ? "true" : "false"));"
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
        case "engineReady":
            isWebReady = true
            let metricsJS = "window.__paperBridge && window.__paperBridge.setNativeMetrics(120, \(jsString(mcpEndpointURL)), \(jsString(mcpServer.sessionToken)), \(mcpServer.isListening ? "true" : "false"));"
            webView.evaluateJavaScript(metricsJS, completionHandler: nil)
            switch projectStore.loadProjectForLaunch() {
            case .loaded(let project):
                restoreInCanvas(project)
            case .unreadable:
                reportUnreadableProject()
            case .missing:
                webView.evaluateJavaScript("window.__paperBridge && window.__paperBridge.enableAutoSave();", completionHandler: nil)
            }
        case "microAudio":
            if let kindRaw = body["kind"] as? String,
               let kind = MicroAudioEngine.ClickKind(rawValue: kindRaw) {
                let step = (body["step"] as? Int) ?? 0
                audioEngine.play(kind, step: step)
            }
        case "audioSettings":
            if let enabled = body["enabled"] as? Bool {
                audioEngine.isEnabled = enabled
            }
            if let profileRaw = body["profile"] as? String,
               let profile = MicroAudioEngine.SoundProfile(rawValue: profileRaw) {
                audioEngine.profile = profile
                audioEngine.isEnabled = (profile != .off)
            }
            if let vol = body["volume"] as? Double {
                audioEngine.volume = Float(vol)
            }
            if let previewKindRaw = body["previewKind"] as? String,
               let previewKind = MicroAudioEngine.ClickKind(rawValue: previewKindRaw) {
                let step = (body["step"] as? Int) ?? 0
                audioEngine.play(previewKind, step: step)
            } else if (body["preview"] as? Bool) == true {
                audioEngine.play(.snap)
            }
        case "floatingRects":
            if let list = body["rects"] as? [[String: Double]] {
                pencilOverlay.excludedRects = list.compactMap { r in
                    guard let x = r["x"], let y = r["y"], let w = r["w"], let h = r["h"], w > 0, h > 0 else { return nil }
                    return CGRect(x: x, y: y, width: w, height: h)
                }
            }
        case "themeChanged":
            let isDark = (body["theme"] as? String) == "dark"
            view.backgroundColor = isDark
                ? UIColor(red: 0.157, green: 0.157, blue: 0.157, alpha: 1.0) // #282828
                : UIColor(red: 0.933, green: 0.933, blue: 0.933, alpha: 1.0) // #EEEEEE
            webView.backgroundColor = view.backgroundColor
        case "toolChanged":
            let tool = (body["tool"] as? String) ?? "select"
            activeTool = tool
            pencilOverlay.capturesInkStrokes = (tool == "sketch" || tool == "agent")
            if tool != "select" && isForceDrillActive {
                isForceDrillActive = false
                metalRenderer?.activeForce = 0
                pencilDidForceDrill(point: lastHoverPoint, normForce: 0, phase: "ended")
            }
        case "panelsChanged":
            pencilOverlay.panelsHidden = (body["hidden"] as? Bool) ?? false
        case "saveProject":
            if let name = (body["name"] as? String).map(currentName(for:)),
               let stateJSON = body["stateJSON"] as? String,
               let plainHTML = body["plainHTML"] as? String {
                currentProjectName = name
                if let err = projectStore.save(projectName: name, stateJSON: stateJSON, plainHTML: plainHTML) {
                    let js = "window.__paperBridge && window.__paperBridge.showToast(\(jsString(err)));"
                    webView.evaluateJavaScript(js, completionHandler: nil)
                }
                let now = CACurrentMediaTime()
                if let rectDict = body["rect"] as? [String: Double],
                   (now - lastAutoThumbTime) > 6.0 {
                    lastAutoThumbTime = now
                    captureCanvasThumbnail(projectName: name, rectDict: rectDict, completion: nil)
                }
            }
        case "renameProject":
            if let oldName = body["oldName"] as? String,
               let newName = body["newName"] as? String {
                if let err = projectStore.renameProject(from: oldName, to: newName) {
                    let js = "window.__paperBridge && window.__paperBridge.renameFailed(\(jsString(oldName)), \(jsString(err)));"
                    webView.evaluateJavaScript(js, completionHandler: nil)
                } else {
                    currentProjectName = newName
                    let js = "window.__paperBridge && window.__paperBridge.renameSucceeded(\(jsString(newName)));"
                    webView.evaluateJavaScript(js, completionHandler: nil)
                }
            }
        case "captureThumbnailAndGoHome":
            let name = currentName(for: (body["name"] as? String) ?? "")
            if let stateJSON = body["stateJSON"] as? String,
               let plainHTML = body["plainHTML"] as? String {
                if let err = projectStore.save(projectName: name, stateJSON: stateJSON, plainHTML: plainHTML) {
                    let js = "window.__paperBridge && window.__paperBridge.showToast(\(jsString(err)));"
                    webView.evaluateJavaScript(js, completionHandler: nil)
                }
            }
            let rectDict = body["rect"] as? [String: Double]
            captureCanvasThumbnail(projectName: name, rectDict: rectDict) { [weak self] in
                guard let self else { return }
                let listJSON = self.projectStore.listProjectSummariesJSON()
                let js = "window.__paperBridge && window.__paperBridge.enterProjectsHome(\(self.jsString(listJSON)));"
                self.webView.evaluateJavaScript(js, completionHandler: nil)
            }
        case "listProjects":
            let listJSON = projectStore.listProjectSummariesJSON()
            let js = "window.__paperBridge && window.__paperBridge.receiveProjectsList(\(jsString(listJSON)));"
            webView.evaluateJavaScript(js, completionHandler: nil)
        case "openProject":
            if let name = body["name"] as? String {
                switch projectStore.loadProject(named: name) {
                case .loaded(let project):
                    restoreInCanvas(project)
                case .unreadable:
                    reportUnreadableProject(name)
                case .missing:
                    currentProjectName = name
                    let js = "window.__paperBridge && window.__paperBridge.openNewProject(\(jsString(name)));"
                    webView.evaluateJavaScript(js, completionHandler: nil)
                }
            }
        case "deleteProject":
            if let name = body["name"] as? String {
                projectStore.deleteProject(named: name)
                let listJSON = projectStore.listProjectSummariesJSON()
                let js = "window.__paperBridge && window.__paperBridge.receiveProjectsList(\(jsString(listJSON)));"
                webView.evaluateJavaScript(js, completionHandler: nil)
            }
        case "shareHTML":
            if let name = body["name"] as? String,
               let stateJSON = body["stateJSON"] as? String,
               let plainHTML = body["plainHTML"] as? String {
                if let err = projectStore.save(projectName: name, stateJSON: stateJSON, plainHTML: plainHTML) {
                    let js = "window.__paperBridge && window.__paperBridge.showToast(\(jsString(err)));"
                    webView.evaluateJavaScript(js, completionHandler: nil)
                    return
                }
                let fileURL = projectStore.htmlFileURL(named: name)
                presentShareSheet(items: [fileURL])
            }
        case "shareFile":
            // Only the last path component is used, so a name can't write outside the temporary folder
            if let raw = body["name"] as? String,
               let base64 = body["base64"] as? String,
               let data = Data(base64Encoded: base64) {
                let file = (raw as NSString).lastPathComponent
                let name = file.isEmpty || file.hasPrefix(".") || file == "/" ? "Paper export" : file
                shareTemporaryFile(data, named: name)
            }
        case "shareSnapshot":
            let isJPG = (body["format"] as? String) == "jpg"
            let imageName = (body["name"] as? String) ?? "Paper"
            let rectDict = body["rect"] as? [String: Double]
            let snapConfig = WKSnapshotConfiguration()
            if let r = rectDict,
               let x = r["x"], let y = r["y"], let w = r["w"], let h = r["h"], w > 20, h > 20 {
                snapConfig.rect = CGRect(x: x, y: y, width: w, height: h)
            }
            webView.takeSnapshot(with: snapConfig) { [weak self] image, _ in
                guard let self else { return }
                self.webView.evaluateJavaScript("window.__paperBridge && window.__paperBridge.finishCapture();", completionHandler: nil)
                guard let image else { return }
                if isJPG, let data = image.jpegData(compressionQuality: 0.92) {
                    self.shareTemporaryFile(data, named: "\((imageName as NSString).lastPathComponent).jpg")
                } else {
                    self.presentShareSheet(items: [image])
                }
            }
        case "exportPDF":
            let nodeIds = (body["nodeIds"] as? [String]) ?? (body["nodeId"] as? String).map { [$0] } ?? []
            let name = (body["name"] as? String) ?? currentProjectName ?? "Paper"
            Task { @MainActor in
                do {
                    let file = try await self.exportCombinedPDF(nodeIds: nodeIds, baseName: name)
                    self.presentShareSheet(items: [file.url])
                } catch {
                    let message = "Could not export PDF: \(Self.describe(error))"
                    _ = try? await self.callJS("window.__paperBridge?.showToast(message); return true;", ["message": message])
                }
                _ = try? await self.callJS("window.__paperBridge?.finishCapture(); return true;")
            }
        case "pickPhoto":
            presentPhotoPicker()
        case "pasteClipboard":
            if let text = UIPasteboard.general.string, !text.isEmpty {
                let js = "window.__paperBridge && window.__paperBridge.pasteContent(\(jsString(text)));"
                webView.evaluateJavaScript(js, completionHandler: nil)
            } else {
                let js = "window.__paperBridge && window.__paperBridge.showToast('Clipboard is empty — copy HTML, SVG, or text first');"
                webView.evaluateJavaScript(js, completionHandler: nil)
            }
        default:
            break
        }
    }

    // MARK: - PencilOverlayDelegate (Native 120Hz/240Hz -> WebEngine)
    func pencilDidHover(point: CGPoint, zOffset: CGFloat, altitudeDeg: CGFloat, azimuthDeg: CGFloat, phase: String) {
        guard isWebReady else { return }
        if phase == "moved" {
            isHoverJSInFlight = true
        }
        let js = String(
            format: "window.__paperBridge && window.__paperBridge.hover(%.1f,%.1f,%.3f,%.1f,%.1f,'%@');",
            point.x, point.y, zOffset, altitudeDeg, azimuthDeg, phase
        )
        webView.evaluateJavaScript(js) { [weak self] _, _ in
            guard let self else { return }
            self.isHoverJSInFlight = false
            if let next = self.pendingHover {
                self.pendingHover = nil
                self.lastHoverDispatchTime = CACurrentMediaTime()
                self.pencilDidHover(point: next.point, zOffset: next.zOffset, altitudeDeg: next.altitudeDeg, azimuthDeg: next.azimuthDeg, phase: next.phase)
            }
        }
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

    func canvasDidTwoFingerPanZoom(dx: CGFloat, dy: CGFloat, scaleFactor: CGFloat, center: CGPoint) {
        guard isWebReady else { return }
        // Coalesce pan/zoom deltas whenever WebContent IPC is in flight so fast flings never build a frame backlog
        pendingPanDx += dx
        pendingPanDy += dy
        pendingZoomFactor *= scaleFactor
        pendingZoomCenter = center
        guard !isPanZoomJSInFlight else { return }
        flushPendingPanZoom()
    }

    private func flushPendingPanZoom() {
        let dx = pendingPanDx
        let dy = pendingPanDy
        let factor = pendingZoomFactor
        let center = pendingZoomCenter
        guard abs(dx) > 0.01 || abs(dy) > 0.01 || abs(factor - 1.0) > 0.0002 else { return }
        pendingPanDx = 0
        pendingPanDy = 0
        pendingZoomFactor = 1.0
        isPanZoomJSInFlight = true
        let js = String(
            format: "window.__paperBridge && window.__paperBridge.panZoom(%.2f,%.2f,%.4f,%.1f,%.1f);",
            dx, dy, factor, center.x, center.y
        )
        webView.evaluateJavaScript(js) { [weak self] _, _ in
            guard let self else { return }
            self.isPanZoomJSInFlight = false
            self.flushPendingPanZoom()
        }
    }

    func canvasDidTwoFingerUndo() {
        audioEngine.play(.snap)
        webView.evaluateJavaScript("window.__paperBridge && window.__paperBridge.undo();", completionHandler: nil)
    }

    func canvasDidThreeFingerRedo() {
        audioEngine.play(.snap)
        webView.evaluateJavaScript("window.__paperBridge && window.__paperBridge.redo();", completionHandler: nil)
    }

    private func restoreInCanvas(_ project: ProjectStore.LoadedProject) {
        currentProjectName = project.name
        let js = "window.__paperBridge && window.__paperBridge.restoreProject(\(jsString(project.stateJSON)), \(jsString(project.name)));"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    private func reportUnreadableProject(_ name: String = "your last project") {
        let message = "Could not read \(name). Its files were left unchanged."
        webView.evaluateJavaScript("window.__paperBridge && window.__paperBridge.openProjectFailed(\(jsString(message)));", completionHandler: nil)
    }

    private func captureCanvasThumbnail(projectName: String, rectDict: [String: Double]?, completion: (() -> Void)?) {
        let snapConfig = WKSnapshotConfiguration()
        if let r = rectDict,
           let x = r["x"], let y = r["y"], let w = r["w"], let h = r["h"], w > 40, h > 40 {
            snapConfig.rect = CGRect(x: x, y: y, width: w, height: h)
        }
        snapConfig.snapshotWidth = 520
        webView.takeSnapshot(with: snapConfig) { [weak self] image, _ in
            defer { completion?() }
            guard let self, let image else { return }
            let thumb = Self.downscale(image: image, maxDimension: 520)
            if let jpeg = thumb.jpegData(compressionQuality: 0.78) {
                self.projectStore.saveThumbnail(projectName: projectName, jpegData: jpeg)
            }
        }
    }

    private func shareTemporaryFile(_ data: Data, named name: String) {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(name)
        do {
            try data.write(to: url, options: .atomic)
            presentShareSheet(items: [url])
        } catch {
            let js = "window.__paperBridge && window.__paperBridge.showToast(\(jsString("Could not export \(name): \(error.localizedDescription)")));"
            webView.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    private func presentShareSheet(items: [Any]) {
        audioEngine.play(.commit)
        let vc = UIActivityViewController(activityItems: items, applicationActivities: nil)
        if let pop = vc.popoverPresentationController {
            pop.sourceView = view
            pop.sourceRect = CGRect(x: view.bounds.width - 140, y: 54, width: 1, height: 1)
            pop.permittedArrowDirections = [.up, .right]
        }
        present(vc, animated: true)
    }

    private func presentPhotoPicker() {
        var config = PHPickerConfiguration()
        config.selectionLimit = 1
        config.filter = .images
        let picker = PHPickerViewController(configuration: config)
        picker.delegate = self
        present(picker, animated: true)
    }

    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        guard let provider = results.first?.itemProvider,
              provider.canLoadObject(ofClass: UIImage.self) else {
            return
        }
        provider.loadObject(ofClass: UIImage.self) { [weak self] obj, _ in
            guard let self, let image = obj as? UIImage else { return }
            let resized = Self.downscale(image: image, maxDimension: 1200)
            guard let jpeg = resized.jpegData(compressionQuality: 0.84) else { return }
            let dataURL = "data:image/jpeg;base64,\(jpeg.base64EncodedString())"
            DispatchQueue.main.async {
                self.audioEngine.play(.commit)
                let js = "window.__paperBridge && window.__paperBridge.insertImage(\(self.jsString(dataURL)));"
                self.webView.evaluateJavaScript(js, completionHandler: nil)
            }
        }
    }

    private static func downscale(image: UIImage, maxDimension: CGFloat) -> UIImage {
        let size = image.size
        let longest = max(size.width, size.height)
        guard longest > maxDimension else { return image }
        let ratio = maxDimension / longest
        let target = CGSize(width: size.width * ratio, height: size.height * ratio)
        let renderer = UIGraphicsImageRenderer(size: target)
        return renderer.image { _ in
            image.draw(in: CGRect(origin: .zero, size: target))
        }
    }

    private func jsString(_ str: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: [str]),
              let arr = String(data: data, encoding: .utf8),
              arr.count >= 2 else {
            return "\"\""
        }
        return String(arr.dropFirst().dropLast())
    }

    // MARK: - MCP tools

    private struct ToolError: Error {
        let message: String
        init(_ message: String) { self.message = message }
    }

    private static func describe(_ error: Error) -> String {
        (error as? ToolError)?.message ?? error.localizedDescription
    }

    private static func json(_ object: Any) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys, .withoutEscapingSlashes]) else { return "{}" }
        return String(decoding: data, as: UTF8.self)
    }

    private static func object(_ json: String) -> [String: Any]? {
        (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any]
    }

    private static func toolResult(_ content: [[String: Any]], isError: Bool = false) -> String {
        json(["content": content, "isError": isError])
    }

    private static func toolError(_ message: String) -> String {
        toolResult([["type": "text", "text": message]], isError: true)
    }

    /// Wraps a `ProjectStore` result, whose `ok` says whether it worked.
    private static func storeResult(_ result: String) -> String {
        toolResult([["type": "text", "text": result]], isError: object(result)?["ok"] as? Bool != true)
    }

    /// Runs an async function body in the page. The body must return a value, never `undefined`.
    private func callJS(_ body: String, _ arguments: [String: Any] = [:]) async throws -> Any {
        try await withCheckedThrowingContinuation { continuation in
            webView.callAsyncJavaScript(body, arguments: arguments, in: nil, in: .page) { continuation.resume(with: $0) }
        }
    }

    /// A client can connect while the page is still loading, so give it a moment.
    private func waitForWebEngine() async -> Bool {
        for _ in 0..<50 where !isWebReady {
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
        return isWebReady
    }

    /// Returns "" when the WebEngine has no tool registry, which makes the server offer its built-in tools.
    private func serverConfigJSON() async -> String {
        guard await waitForWebEngine() else { return "" }
        let result = try? await callJS("""
        const b = window.__paperBridge;
        if (!b || typeof b.mcpGetServerConfig !== 'function') return '';
        const config = await b.mcpGetServerConfig();
        return typeof config === 'string' ? config : JSON.stringify(config ?? null);
        """)
        return (result as? String) ?? ""
    }

    private func runTool(_ name: String, sessionId: String, argsJSON: String) async -> String {
        let args = Self.object(argsJSON) ?? [:]
        let parentId = args["parentId"] as? String
        let resourceIds = (args["resourceIds"] as? [String]) ?? []
        do {
            switch name {
            case "list_resources":
                let list = projectStore.listResourcesJSON(
                    parentId: parentId, includeArchived: (args["includeArchived"] as? Bool) ?? false, limit: args["limit"] as? Int
                )
                return Self.storeResult(markingOpenFile(in: list))
            case "create_folder":
                return Self.storeResult(projectStore.createFolderJSON(name: args["name"] as? String, parentId: parentId))
            case "create_file":
                let cloneFileId = args["cloneFileId"] as? String
                if let cloneFileId, isOpen(fileId: cloneFileId) { await waitForAutosave() }
                let result = projectStore.createFileJSON(name: args["name"] as? String, parentId: parentId, cloneFileId: cloneFileId)
                refreshProjectsList()
                return Self.storeResult(result)
            case "rename_resource":
                return Self.storeResult(await renameResource((args["resourceId"] as? String) ?? "", to: (args["name"] as? String) ?? ""))
            case "move_resources":
                return Self.storeResult(projectStore.moveResourcesJSON(resourceIds: resourceIds, parentId: parentId))
            case "archive_resources", "unarchive_resources":
                return Self.storeResult(projectStore.setArchivedJSON(resourceIds: resourceIds, archived: name == "archive_resources"))
            case "open_file":
                return try await openFile(args)
            case "get_screenshot":
                try checkFileIsOpen(args)
                return try await screenshot(args)
            case "export_combined_pdf":
                try checkFileIsOpen(args)
                guard let nodeIds = args["nodeIds"] as? [String], !nodeIds.isEmpty else { throw ToolError("Expected nodeIds with at least one node ID.") }
                let file = try await exportCombinedPDF(nodeIds: nodeIds, baseName: currentProjectName ?? "Paper")
                return Self.exportResult([file])
            case "export":
                if let jobs = try exportJobs(args) {
                    try checkFileIsOpen(args)
                    return Self.exportResult(try await runExports(jobs))
                }
            default:
                break
            }
            return try await forwardToWebEngine(name, sessionId: sessionId, args: args, argsJSON: argsJSON)
        } catch {
            return Self.toolError(Self.describe(error))
        }
    }

    private func forwardToWebEngine(_ name: String, sessionId: String, args: [String: Any], argsJSON: String) async throws -> String {
        guard await waitForWebEngine() else { throw ToolError("Canvas not ready. Try again in a moment.") }
        let result = try await callJS("""
        if (typeof window.__paperBridge?.mcpCallTool !== 'function') return null;
        const result = await window.__paperBridge.mcpCallTool(sid, name, args);
        return typeof result === 'string' ? result : JSON.stringify(result ?? { content: [] });
        """, ["sid": sessionId, "name": name, "args": argsJSON])
        if let json = result as? String { return json }

        // This WebEngine has no tool registry yet: only the built-in paper_* tools can run
        return await withCheckedContinuation { continuation in
            if !mcpServer.callLegacyTool(name, args: args, completion: { continuation.resume(returning: $0) }) {
                continuation.resume(returning: Self.toolError("Unknown tool: \(name)"))
            }
        }
    }

    // MARK: - MCP files

    /// The name saves should go to, following a rename the canvas hasn't caught up with.
    private func currentName(for name: String) -> String {
        guard let folder = projectStore.sanitizedFolderName(name) else { return name }
        return renamedProjects[folder] ?? name
    }

    private func isOpen(fileId: String) -> Bool {
        guard let currentProjectName else { return false }
        return projectStore.fileId(forProject: currentProjectName) == fileId
    }

    /// Canvas tools only act on the open file, so refuse a call meant for another one.
    private func checkFileIsOpen(_ args: [String: Any]) throws {
        guard let fileId = args["fileId"] as? String, projectStore.folderName(forFileId: fileId) != nil, !isOpen(fileId: fileId) else { return }
        throw ToolError("\(fileId) is not open on the iPad. Call open_file first.")
    }

    /// The canvas saves 450 ms after an edit. Waiting that out puts the latest edits on disk.
    private func waitForAutosave() async {
        try? await Task.sleep(nanoseconds: 650_000_000)
    }

    private func refreshProjectsList() {
        let js = "window.__paperBridge && window.__paperBridge.receiveProjectsList(\(jsString(projectStore.listProjectSummariesJSON())));"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    private func markingOpenFile(in list: String) -> String {
        guard let currentProjectName, let openId = projectStore.fileId(forProject: currentProjectName),
              var result = Self.object(list), var rows = result["resources"] as? [[String: Any]],
              let i = rows.firstIndex(where: { $0["id"] as? String == openId }) else { return list }
        rows[i]["open"] = true
        result["resources"] = rows
        return Self.json(result)
    }

    private func renameResource(_ resourceId: String, to name: String) async -> String {
        let wasOpen = isOpen(fileId: resourceId)
        if wasOpen { await waitForAutosave() }
        let oldFolder = projectStore.folderName(forFileId: resourceId)
        let result = projectStore.renameResourceJSON(resourceId: resourceId, name: name)
        guard Self.object(result)?["ok"] as? Bool == true, let oldFolder,
              let newFolder = projectStore.folderName(forFileId: resourceId) else { return result }

        // Reload the open project so the canvas saves to the new directory. Until it has, redirect saves sent to the old one.
        if wasOpen, case .loaded(let project) = projectStore.loadProject(named: newFolder), project.name != currentProjectName {
            renamedProjects[oldFolder] = project.name
            await restoreAndWait(project)
            renamedProjects[oldFolder] = nil
        }
        refreshProjectsList()
        return result
    }

    private func restoreAndWait(_ project: ProjectStore.LoadedProject) async {
        currentProjectName = project.name
        _ = try? await callJS(
            "window.__paperBridge?.restoreProject(state, name); return true;",
            ["state": project.stateJSON, "name": project.name]
        )
        currentProjectName = project.name // A save of the previous project may have arrived meanwhile
    }

    private func openFile(_ args: [String: Any]) async throws -> String {
        guard let fileId = args["fileId"] as? String, let folder = projectStore.folderName(forFileId: fileId) else {
            throw ToolError("File not found. Use list_resources to find file IDs.")
        }
        guard await waitForWebEngine() else { throw ToolError("Canvas not ready. Try again in a moment.") }
        let alreadyOpen = isOpen(fileId: fileId)
        if !alreadyOpen {
            guard case .loaded(var project) = projectStore.loadProject(named: folder),
                  var state = Self.object(project.stateJSON), let pages = state["pages"] as? [String: Any] else {
                throw ToolError("Could not read \(folder). Its files were left unchanged.")
            }
            if let pageId = args["pageId"] as? String {
                guard pages[pageId] != nil else { throw ToolError("Page not found: \(pageId)") }
                state["activePage"] = pageId
                project = ProjectStore.LoadedProject(stateJSON: Self.json(state), name: project.name)
            }
            await restoreAndWait(project)
        }
        _ = try await callJS("""
        document.getElementById('projectsHome')?.classList.add('hidden');
        document.getElementById('paperEditor')?.classList.remove('hidden');
        return true;
        """)
        let info: [String: Any] = ["ok": true, "fileId": fileId, "name": currentProjectName ?? folder, "alreadyOpen": alreadyOpen]
        return Self.toolResult([["type": "text", "text": Self.json(info)]])
    }

    // MARK: - Node capture (PNG, JPG, PDF)

    private struct CaptureTarget {
        let nodeId: String
        /// In canvas units, so independent of the current zoom.
        var box: CGRect
    }

    private struct ExportedFile {
        let url: URL
        let nodeIds: [String]
        let format: String
        /// Pixels for images, points of the first page for PDFs.
        let size: CGSize
        let data: Data
    }

    private struct ExportJob {
        let nodeId: String
        let format: String
        let scale: String
    }

    private static let maxScreenshotSide: CGFloat = 2000
    private static let maxExportSide: CGFloat = 8192
    /// Larger results are only described, not sent inline.
    private static let maxInlineBytes = 4 * 1024 * 1024

    /// Prepares the canvas for a clean capture, runs `body`, then puts the user's view back.
    private func withCapture<T>(nodeIds: [String], _ body: @escaping ([CaptureTarget], CGSize) async throws -> T) async throws -> T {
        let previous = lastCapture
        let task = Task { @MainActor () throws -> T in
            await previous?.value
            guard await self.waitForWebEngine() else { throw ToolError("Canvas not ready. Try again in a moment.") }
            do {
                let (targets, stage) = try await self.beginCapture(nodeIds: nodeIds)
                let result = try await body(targets, stage)
                await self.endCapture()
                return result
            } catch {
                await self.endCapture()
                throw error
            }
        }
        lastCapture = Task { @MainActor in _ = try? await task.value }
        return try await task.value
    }

    private func beginCapture(nodeIds: [String]) async throws -> ([CaptureTarget], CGSize) {
        let result = try await callJS("""
        const stage = document.getElementById('canvasStage'), world = document.getElementById('canvasWorld');
        const editor = document.getElementById('paperEditor'), home = document.getElementById('projectsHome');
        const bridge = window.__paperBridge;
        if (!stage || !world || !bridge) return JSON.stringify({ error: 'Canvas not ready.' });
        const wasHome = Boolean(editor?.classList.contains('hidden'));
        if (wasHome) { editor.classList.remove('hidden'); home?.classList.add('hidden'); }
        const m = new DOMMatrixReadOnly(getComputedStyle(world).transform);
        // Modals, toasts and popovers can lie over the canvas, so hide every layer stacked beside it or its ancestors
        const hidden = [];
        for (let el = stage; el && el !== document.body; el = el.parentElement) {
          for (const other of el.parentElement?.children ?? []) {
            if (other === el || !other.style || !['fixed', 'absolute'].includes(getComputedStyle(other).position)) continue;
            hidden.push([other, ['transition', 'opacity'].map((k) => [k, other.style.getPropertyValue(k), other.style.getPropertyPriority(k)])]);
            other.style.setProperty('transition', 'none', 'important');
            other.style.setProperty('opacity', '0', 'important');
          }
        }
        window.__paperCapture = { wasHome, camera: [m.e, m.f, m.a], moved: null, hidden };
        stage.classList.add('capturing-thumb');
        const sr = stage.getBoundingClientRect();
        const ids = nodeIds.length ? nodeIds : [...world.querySelectorAll('.paper-artboard[data-node-id]')].map((el) => el.dataset.nodeId);
        const boxes = [];
        for (const id of ids) {
          const el = world.querySelector(`[data-node-id="${CSS.escape(id)}"]`);
          let r = el?.getBoundingClientRect();
          if (!r && typeof bridge.mcpGetNodeRect === 'function') {
            r = await bridge.mcpGetNodeRect(id);
            if (typeof r === 'string') r = JSON.parse(r);
            r = r?.rect ?? r;
          }
          const x = r?.left ?? r?.x, y = r?.top ?? r?.y, w = r?.width ?? r?.w, h = r?.height ?? r?.h;
          if (![x, y, w, h].every(Number.isFinite)) return JSON.stringify({ error: `Node not found on the current page: ${id}` });
          if (w <= 0 || h <= 0) return JSON.stringify({ error: `Node has no visible size: ${id}` });
          boxes.push({ id, x: (x - sr.left - m.e) / m.a, y: (y - sr.top - m.f) / m.a, w: w / m.a, h: h / m.a });
        }
        return JSON.stringify({ boxes, stageW: sr.width, stageH: sr.height });
        """, ["nodeIds": nodeIds])
        guard let info = (result as? String).flatMap(Self.object) else { throw ToolError("Canvas not ready.") }
        if let message = info["error"] as? String { throw ToolError(message) }
        let targets = ((info["boxes"] as? [[String: Any]]) ?? []).compactMap { box -> CaptureTarget? in
            guard let id = box["id"] as? String, let x = box["x"] as? Double, let y = box["y"] as? Double,
                  let w = box["w"] as? Double, let h = box["h"] as? Double else { return nil }
            return CaptureTarget(nodeId: id, box: CGRect(x: x, y: y, width: w, height: h))
        }
        guard !targets.isEmpty else { throw ToolError("There is nothing to capture on this page.") }
        let stage = CGSize(width: (info["stageW"] as? Double) ?? 0, height: (info["stageH"] as? Double) ?? 0)
        guard stage.width > 40, stage.height > 40 else { throw ToolError("The canvas is not visible.") }
        return (targets, stage)
    }

    /// Puts `box` at the top left of the stage and returns where it is in web view coordinates, once it has been drawn.
    private func aimCamera(at box: CGRect, zoom: CGFloat) async throws -> CGRect {
        let result = try await callJS("""
        const stage = document.getElementById('canvasStage'), world = document.getElementById('canvasWorld');
        window.__paperBridge.camera(-x * zoom, -y * zoom, zoom);
        if (window.__paperCapture) window.__paperCapture.moved = world.style.transform;
        await new Promise((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(resolve));
          setTimeout(resolve, 400);
        });
        const sr = stage.getBoundingClientRect();
        return JSON.stringify({ x: sr.left, y: sr.top });
        """, ["x": box.minX, "y": box.minY, "zoom": zoom])
        guard let origin = (result as? String).flatMap(Self.object), let x = origin["x"] as? Double, let y = origin["y"] as? Double else {
            throw ToolError("Canvas not ready.")
        }
        return CGRect(x: x, y: y, width: box.width * zoom, height: box.height * zoom)
    }

    private func endCapture() async {
        _ = try? await callJS("""
        const c = window.__paperCapture;
        if (!c) return true;
        delete window.__paperCapture;
        for (const [el, styles] of c.hidden) for (const [key, value, priority] of styles) {
          el.style.removeProperty(key);
          if (value) el.style.setProperty(key, value, priority);
        }
        // If the user moved the canvas meanwhile, keep their view
        if (c.moved !== null && document.getElementById('canvasWorld').style.transform === c.moved) window.__paperBridge.camera(...c.camera);
        document.getElementById('canvasStage').classList.remove('capturing-thumb');
        if (c.wasHome) {
          document.getElementById('paperEditor').classList.add('hidden');
          document.getElementById('projectsHome')?.classList.remove('hidden');
        }
        return true;
        """)
    }

    /// Renders `box` at `density` pixels per canvas unit, in several tiles when it is larger than the stage.
    private func renderImage(of box: CGRect, density: CGFloat, stage: CGSize) async throws -> UIImage {
        let displayScale = max(traitCollection.displayScale, 1)
        let zoom = density / displayScale
        // Tiles are laid out in whole pixels, so no seam shows where two of them meet
        let tile = CGSize(width: (stage.width * displayScale).rounded(.down), height: (stage.height * displayScale).rounded(.down))
        let pixels = CGSize(width: max(1, (box.width * density).rounded()), height: max(1, (box.height * density).rounded()))
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1

        var tiles: [(UIImage, CGRect)] = []
        for y in stride(from: 0, to: pixels.height, by: tile.height) {
            for x in stride(from: 0, to: pixels.width, by: tile.width) {
                let rect = CGRect(x: x, y: y, width: min(tile.width, pixels.width - x), height: min(tile.height, pixels.height - y))
                let area = CGRect(
                    x: box.minX + x / density, y: box.minY + y / density, width: rect.width / density, height: rect.height / density
                )
                let config = WKSnapshotConfiguration()
                config.rect = try await aimCamera(at: area, zoom: zoom)
                tiles.append((try await webView.takeSnapshot(configuration: config), rect))
            }
        }
        return UIGraphicsImageRenderer(size: pixels, format: format).image { _ in
            for (image, rect) in tiles { image.draw(in: rect) }
        }
    }

    /// Renders one node as a vector page at its real size, whatever zoom was needed to fit it on screen.
    private func renderPDFPage(of box: CGRect, stage: CGSize) async throws -> PDFPage {
        let zoom = min(1, stage.width / box.width, stage.height / box.height)
        let config = WKPDFConfiguration()
        config.rect = try await aimCamera(at: box, zoom: zoom)
        let data: Data = try await withCheckedThrowingContinuation { continuation in
            webView.createPDF(configuration: config) { continuation.resume(with: $0) }
        }
        guard let source = PDFDocument(data: data)?.page(at: 0) else { throw ToolError("The page could not be rendered as PDF.") }
        let bounds = source.bounds(for: .mediaBox)
        let page = CGRect(origin: .zero, size: box.size)
        let resized = UIGraphicsPDFRenderer(bounds: page).pdfData { context in
            context.beginPage()
            let cg = context.cgContext
            cg.translateBy(x: 0, y: page.height)
            cg.scaleBy(x: page.width / bounds.width, y: -page.height / bounds.height)
            cg.translateBy(x: -bounds.minX, y: -bounds.minY)
            source.draw(with: .mediaBox, to: cg)
        }
        guard let result = PDFDocument(data: resized)?.page(at: 0) else { throw ToolError("The page could not be rendered as PDF.") }
        return result
    }

    private func screenshot(_ args: [String: Any]) async throws -> String {
        guard let nodeId = args["nodeId"] as? String, !nodeId.isEmpty else { throw ToolError("Missing nodeId.") }
        let scale = min(max(CGFloat((args["scale"] as? Double) ?? 1), 0.5), 2)
        let png = try await withCapture(nodeIds: [nodeId]) { targets, stage in
            var box = targets[0].box
            if let region = args["region"] as? [String: Any],
               let x = region["x"] as? Double, let y = region["y"] as? Double,
               let w = region["width"] as? Double, let h = region["height"] as? Double {
                let clipped = CGRect(x: box.minX + x, y: box.minY + y, width: w, height: h).intersection(box)
                guard !clipped.isNull, clipped.width >= 1, clipped.height >= 1 else { throw ToolError("The region is outside the node.") }
                box = clipped
            }
            let density = min(scale, Self.maxScreenshotSide / max(box.width, box.height))
            return try await self.renderImage(of: box, density: density, stage: stage).pngData()
        }
        guard let png else { throw ToolError("The screenshot could not be encoded.") }
        return Self.toolResult([["type": "image", "data": png.base64EncodedString(), "mimeType": "image/png"]])
    }

    private func writeExport(_ data: Data, baseName: String, format: String, nodeIds: [String], size: CGSize) throws -> ExportedFile {
        guard let url = projectStore.newExportURL(baseName: baseName, fileExtension: format) else {
            throw ToolError("Could not create the exports folder.")
        }
        try data.write(to: url, options: .atomic)
        return ExportedFile(url: url, nodeIds: nodeIds, format: format, size: size, data: data)
    }

    /// One page per node, ordered top to bottom, then left to right. No IDs means every artboard on the page.
    private func exportCombinedPDF(nodeIds: [String], baseName: String) async throws -> ExportedFile {
        try await withCapture(nodeIds: nodeIds) { targets, stage in
            let ordered = targets.sorted { ($0.box.minY, $0.box.minX) < ($1.box.minY, $1.box.minX) }
            let document = PDFDocument()
            for target in ordered {
                document.insert(try await self.renderPDFPage(of: target.box, stage: stage), at: document.pageCount)
            }
            guard let data = document.dataRepresentation() else { throw ToolError("The PDF could not be written.") }
            return try self.writeExport(data, baseName: baseName, format: "pdf", nodeIds: ordered.map(\.nodeId), size: ordered[0].box.size)
        }
    }

    /// Reads `{nodes: {id: [{format, scale}]}}` or `{nodeIds, format, scale}`.
    /// Returns nil when any part needs a format only the WebEngine can produce, such as SVG.
    private func exportJobs(_ args: [String: Any]) throws -> [ExportJob]? {
        func scaleText(_ value: Any?) -> String {
            (value as? String) ?? (value as? Double).map { "\($0)x" } ?? "1x"
        }
        var jobs: [ExportJob] = []
        if let nodes = args["nodes"] as? [String: Any] {
            for (id, value) in nodes.sorted(by: { $0.key < $1.key }) {
                let settings = (value as? [[String: Any]]) ?? []
                for setting in settings.isEmpty ? [[:]] : settings {
                    jobs.append(ExportJob(nodeId: id, format: (setting["format"] as? String) ?? "png", scale: scaleText(setting["scale"])))
                }
            }
        } else if let ids = (args["nodeIds"] as? [String]) ?? (args["nodeId"] as? String).map({ [$0] }) {
            jobs = ids.map { ExportJob(nodeId: $0, format: (args["format"] as? String) ?? "png", scale: scaleText(args["scale"])) }
        } else {
            return nil
        }
        guard !jobs.isEmpty else { throw ToolError("No nodes were given to export.") }
        jobs = jobs.map { ExportJob(nodeId: $0.nodeId, format: $0.format.lowercased() == "jpeg" ? "jpg" : $0.format.lowercased(), scale: $0.scale) }
        guard jobs.allSatisfy({ ["png", "jpg", "pdf"].contains($0.format) }) else { return nil }
        return jobs
    }

    /// Pixels per canvas unit for "2x", "512w", "512h" or "720p" (shortest side).
    private func density(for scale: String, size: CGSize) throws -> CGFloat {
        guard let unit = scale.last, let number = Double(unit.isNumber ? scale : String(scale.dropLast())), number > 0 else {
            throw ToolError("Invalid scale \"\(scale)\". Use a value like 2x, 512w, 512h or 720p.")
        }
        let wanted: CGFloat
        switch unit {
        case "w": wanted = number / size.width
        case "h": wanted = number / size.height
        case "p": wanted = number / min(size.width, size.height)
        case "x", "0"..."9": wanted = number
        default: throw ToolError("Invalid scale \"\(scale)\". Use a value like 2x, 512w, 512h or 720p.")
        }
        // The bridge's own pinch zoom stops at 3.5, which keeps text and layout reliable
        return min(wanted, 3.5 * max(traitCollection.displayScale, 1), Self.maxExportSide / max(size.width, size.height))
    }

    private func runExports(_ jobs: [ExportJob]) async throws -> [ExportedFile] {
        let ids = jobs.map(\.nodeId)
        let baseName = currentProjectName ?? "Paper"
        return try await withCapture(nodeIds: ids) { targets, stage in
            var files: [ExportedFile] = []
            for (job, target) in zip(jobs, targets) {
                let name = "\(baseName) \(job.nodeId)"
                if job.format == "pdf" {
                    let document = PDFDocument()
                    document.insert(try await self.renderPDFPage(of: target.box, stage: stage), at: 0)
                    guard let data = document.dataRepresentation() else { throw ToolError("The PDF could not be written.") }
                    files.append(try self.writeExport(data, baseName: name, format: "pdf", nodeIds: [job.nodeId], size: target.box.size))
                } else {
                    let density = try self.density(for: job.scale, size: target.box.size)
                    let image = try await self.renderImage(of: target.box, density: density, stage: stage)
                    guard let data = job.format == "png" ? image.pngData() : image.jpegData(compressionQuality: 0.92) else {
                        throw ToolError("\(job.nodeId) could not be encoded as \(job.format).")
                    }
                    files.append(try self.writeExport(data, baseName: name, format: job.format, nodeIds: [job.nodeId], size: image.size))
                }
            }
            return files
        }
    }

    /// Describes every file, and includes the contents of those small enough to send.
    private static func exportResult(_ files: [ExportedFile]) -> String {
        var budget = maxInlineBytes
        var rows: [[String: Any]] = []
        var contents: [[String: Any]] = []
        for file in files {
            let mimeType = ["png": "image/png", "jpg": "image/jpeg"][file.format] ?? "application/pdf"
            let inline = file.data.count <= budget
            rows.append([
                "nodeIds": file.nodeIds, "fileName": file.url.lastPathComponent, "path": file.url.path, "format": file.format,
                "mimeType": mimeType, "width": Int(file.size.width.rounded()), "height": Int(file.size.height.rounded()),
                "bytes": file.data.count, "inline": inline
            ])
            guard inline else { continue }
            budget -= file.data.count
            let base64 = file.data.base64EncodedString()
            contents.append(file.format == "pdf"
                ? ["type": "resource", "resource": ["uri": file.url.absoluteString, "mimeType": mimeType, "blob": base64]]
                : ["type": "image", "data": base64, "mimeType": mimeType])
        }
        let summary = json(["ok": true, "savedTo": "Files app > Paper > PaperProjects > _exports", "files": rows])
        return toolResult([["type": "text", "text": summary]] + contents)
    }
}
