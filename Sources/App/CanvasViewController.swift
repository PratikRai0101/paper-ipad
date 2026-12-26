import MetalKit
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
        mcpEndpointURL = mcpServer.start()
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
            if let name = body["name"] as? String,
               let stateJSON = body["stateJSON"] as? String,
               let plainHTML = body["plainHTML"] as? String {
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
                    let js = "window.__paperBridge && window.__paperBridge.renameSucceeded(\(jsString(newName)));"
                    webView.evaluateJavaScript(js, completionHandler: nil)
                }
            }
        case "captureThumbnailAndGoHome":
            let name = (body["name"] as? String) ?? ""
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
        case "shareSnapshot":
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
                self.presentShareSheet(items: [image])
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
}
