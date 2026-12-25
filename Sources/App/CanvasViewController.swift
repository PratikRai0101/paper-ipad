import MetalKit
import PhotosUI
import UIKit
import WebKit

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
    private var lastPanTranslation: CGPoint = .zero

    override var prefersStatusBarHidden: Bool { true }
    override var prefersHomeIndicatorAutoHidden: Bool { true }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0.933, green: 0.933, blue: 0.933, alpha: 1.0) // #EEEEEE Paper Light

        setupWebView()
        setupMetalAndPencilOverlay()
        setupRootHardwareGestures()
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

        // 5. Force-to-Drill directly in Pointer mode (Apple Pencil 2 pressure peels nested DOM tree)
        let forceDrill = ForceDrillGestureRecognizer(target: nil, action: nil)
        forceDrill.delegate = self
        forceDrill.isAllowedAtPoint = { [weak self] pt in
            guard let self, !self.pencilOverlay.capturesInkStrokes else { return false }
            let leftEx: CGFloat = self.pencilOverlay.panelsHidden ? 48 : 278
            let rightEx: CGFloat = self.pencilOverlay.panelsHidden ? 0 : 258
            if pt.x < leftEx || pt.x > self.view.bounds.width - rightEx { return false }
            return !self.pencilOverlay.excludedRects.contains(where: { $0.insetBy(dx: -6, dy: -6).contains(pt) })
        }
        forceDrill.onForceChange = { [weak self] pt, normForce, phase in
            guard let self else { return }
            self.metalRenderer?.activeForce = normForce
            self.metalRenderer?.hoverPoint = pt
            self.pencilDidForceDrill(point: pt, normForce: normForce, phase: phase)
        }
        view.addGestureRecognizer(forceDrill)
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

        // Coalesce hover IPC to 120Hz (8ms) for fluid, zero-lag Pencil hover & shader tilt,
        // while always delivering .began and .ended immediately so nothing ever sticks.
        let now = CACurrentMediaTime()
        if phase == "moved" && (now - lastHoverDispatchTime) < 0.008 {
            return
        }
        lastHoverDispatchTime = now

        let zOffset = gr.zOffset
        let altitudeDeg = gr.altitudeAngle * 180.0 / .pi
        let azimuthRad = gr.azimuthAngle(in: view)
        let azimuthDeg = azimuthRad * 180.0 / .pi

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

    private func startMCPServer() {
        mcpEndpointURL = mcpServer.start()
        mcpServer.onWriteHTML = { [weak self] id, name, html in
            guard let self else { return }
            self.audioEngine.play(.commit)
            let js = "window.__paperBridge && window.__paperBridge.mcpUpsertHtml(\(self.jsString(id)), \(self.jsString(name)), \(self.jsString(html)));"
            self.webView.evaluateJavaScript(js, completionHandler: nil)
        }
        mcpServer.onUpdateStyles = { [weak self] nodeId, stylesJSON in
            guard let self else { return }
            self.audioEngine.play(.snap)
            let js = "window.__paperBridge && window.__paperBridge.mcpUpdateStyles(\(self.jsString(nodeId)), \(stylesJSON));"
            self.webView.evaluateJavaScript(js, completionHandler: nil)
        }
        mcpServer.onApplyShader = { [weak self] nodeId, shader, angle, tilt in
            guard let self else { return }
            self.audioEngine.play(.commit)
            let js = "window.__paperBridge && window.__paperBridge.mcpApplyShader(\(self.jsString(nodeId)), \(self.jsString(shader)), \(angle), \(tilt));"
            self.webView.evaluateJavaScript(js, completionHandler: nil)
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
        case "engineReady":
            isWebReady = true
            let metricsJS = "window.__paperBridge && window.__paperBridge.setNativeMetrics(120, \(jsString(mcpEndpointURL)));"
            webView.evaluateJavaScript(metricsJS, completionHandler: nil)
            if let savedJSON = projectStore.loadLastProjectState() {
                let restoreJS = "window.__paperBridge && window.__paperBridge.restoreProject(\(jsString(savedJSON)));"
                webView.evaluateJavaScript(restoreJS, completionHandler: nil)
            } else {
                webView.evaluateJavaScript("window.__paperBridge && window.__paperBridge.enableAutoSave();", completionHandler: nil)
            }
        case "microAudio":
            if let kindRaw = body["kind"] as? String,
               let kind = MicroAudioEngine.ClickKind(rawValue: kindRaw) {
                audioEngine.play(kind)
            }
        case "audioSettings":
            if let enabled = body["enabled"] as? Bool {
                audioEngine.isEnabled = enabled
            }
            if let vol = body["volume"] as? Double {
                audioEngine.volume = Float(vol)
            }
            if (body["preview"] as? Bool) == true {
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
            pencilOverlay.capturesInkStrokes = (tool == "sketch" || tool == "agent")
        case "panelsChanged":
            pencilOverlay.panelsHidden = (body["hidden"] as? Bool) ?? false
        case "saveProject":
            if let name = body["name"] as? String,
               let stateJSON = body["stateJSON"] as? String,
               let plainHTML = body["plainHTML"] as? String {
                projectStore.save(projectName: name, stateJSON: stateJSON, plainHTML: plainHTML)
            }
        case "listProjects":
            let listJSON = projectStore.listProjectSummariesJSON()
            let js = "window.__paperBridge && window.__paperBridge.receiveProjectsList(\(jsString(listJSON)));"
            webView.evaluateJavaScript(js, completionHandler: nil)
        case "openProject":
            if let name = body["name"] as? String {
                if let saved = projectStore.loadProjectState(named: name) {
                    let js = "window.__paperBridge && window.__paperBridge.restoreProject(\(jsString(saved)));"
                    webView.evaluateJavaScript(js, completionHandler: nil)
                } else {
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
                projectStore.save(projectName: name, stateJSON: stateJSON, plainHTML: plainHTML)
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
                guard let self, let image else { return }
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

    func canvasDidTwoFingerPanZoom(dx: CGFloat, dy: CGFloat, scaleFactor: CGFloat, center: CGPoint) {
        guard isWebReady else { return }
        let js = String(
            format: "window.__paperBridge && window.__paperBridge.panZoom(%.2f,%.2f,%.4f,%.1f,%.1f);",
            dx, dy, scaleFactor, center.x, center.y
        )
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
