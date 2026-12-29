import AVFoundation
import ImageIO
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

/// Shrinks the images inside a PDF written by PDFKit by storing them as JPEG. Text and shapes stay sharp vectors.
enum PDFImageCompressor {
    /// Images longer than `maxSide` pixels are scaled down, with `detailed` for the sharper of two resampling methods.
    /// Returns nil when the file isn't laid out the way PDFKit writes it.
    static func compress(_ pdf: Data, quality: CGFloat, detailed: Bool, maxSide: CGFloat) -> Data? {
        let pdf = Data(pdf) // Indices start at 0
        guard let marker = pdf.range(of: Data("startxref".utf8), options: .backwards),
              let xref = integers(in: text(pdf[marker.upperBound...])).first, xref < marker.lowerBound,
              let trailer = pdf.range(of: Data("trailer".utf8), in: xref..<marker.lowerBound) else { return nil }
        // One section: "xref", "0 <count>", then an offset, a generation and n/f for every object
        let table = text(pdf[xref..<trailer.lowerBound]).split(whereSeparator: \.isWhitespace).map(String.init)
        guard table.count >= 3, table[0] == "xref", table[1] == "0", let count = Int(table[2]), table.count == 3 + count * 3 else { return nil }
        let offsets = (0..<count).map { table[5 + $0 * 3] == "n" ? Int(table[3 + $0 * 3]) : nil }
        let starts = offsets.compactMap { $0 }.sorted()
        guard let first = starts.first, starts.allSatisfy({ $0 < xref }) else { return nil }

        var objects: [Int: Data] = [:]
        var masks = Set<Int>()
        for (id, offset) in offsets.enumerated() {
            guard let offset else { continue }
            let object = pdf[offset..<(starts.first { $0 > offset } ?? xref)]
            objects[id] = object
            if let head = head(of: object), let mask = value(of: "SMask", in: head.dictionary) { masks.insert(mask) }
        }
        var output = Data(pdf[..<first])
        var table2 = "xref\n0 \(count)\n"
        for id in 0..<count {
            guard let object = objects[id] else {
                table2 += "0000000000 65535 f \n"
                continue
            }
            table2 += String(format: "%010d 00000 n \n", output.count)
            let smaller = masks.contains(id) ? nil : autoreleasepool { recompressed(object, quality: quality, detailed: detailed, maxSide: maxSide) }
            output.append(smaller ?? object)
        }
        let newXref = output.count
        output.append(Data(table2.utf8))
        output.append(pdf[trailer.lowerBound..<marker.lowerBound])
        output.append(Data("startxref\n\(newXref)\n%%EOF\n".utf8))
        return output
    }

    private static func text(_ data: Data) -> String { String(decoding: data, as: UTF8.self) }

    private static func integers(in text: String) -> [Int] { text.split(whereSeparator: \.isWhitespace).compactMap { Int($0) } }

    private static func head(of object: Data) -> (dictionary: String, streamStart: Int)? {
        guard let keyword = object.range(of: Data("stream".utf8)) else { return nil }
        var start = keyword.upperBound
        if start < object.endIndex, object[start] == 0x0D { start += 1 }
        if start < object.endIndex, object[start] == 0x0A { start += 1 }
        return (text(object[..<keyword.lowerBound]).split(whereSeparator: \.isWhitespace).joined(separator: " "), start)
    }

    private static func value(of key: String, in dictionary: String) -> Int? {
        guard let range = dictionary.range(of: "/\(key) ") else { return nil }
        return Int(dictionary[range.upperBound...].prefix { $0.isNumber })
    }

    private static func recompressed(_ object: Data, quality: CGFloat, detailed: Bool, maxSide: CGFloat) -> Data? {
        guard let (dictionary, start) = head(of: object), dictionary.contains("/Subtype /Image"),
              !dictionary.contains("/Decode"), !dictionary.contains("/ImageMask"), // Unusual sample layouts
              value(of: "BitsPerComponent", in: dictionary) == 8,
              let width = value(of: "Width", in: dictionary), let height = value(of: "Height", in: dictionary),
              let length = value(of: "Length", in: dictionary), !dictionary.contains("/Length \(length) 0 R"),
              width > 0, height > 0, start + length <= object.endIndex else { return nil }
        let stream = Data(object[start..<(start + length)])
        let filter: String
        let source: CGImage
        if dictionary.contains("/Filter /FlateDecode"), length > 2,
           let samples = try? (stream.dropFirst(2) as NSData).decompressed(using: .zlib) as Data { // Without the zlib header
            filter = "FlateDecode"
            let components = samples.count / (width * height)
            guard [1, 3].contains(components), samples.count == width * height * components,
                  let provider = CGDataProvider(data: samples as CFData),
                  let image = CGImage(
                    width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 8 * components, bytesPerRow: width * components,
                    space: components == 1 ? CGColorSpaceCreateDeviceGray() : CGColorSpaceCreateDeviceRGB(),
                    bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.none.rawValue), provider: provider, decode: nil,
                    shouldInterpolate: false, intent: .defaultIntent
                  ) else { return nil }
            source = image
        } else if dictionary.contains("/Filter /DCTDecode"), let reader = CGImageSourceCreateWithData(stream as CFData, nil),
                  let image = CGImageSourceCreateImageAtIndex(reader, 0, nil),
                  let model = image.colorSpace?.model, [.rgb, .monochrome].contains(model) {
            filter = "DCTDecode"
            source = image
        } else {
            return nil
        }

        let image = scaled(source, by: min(1, maxSide / CGFloat(max(width, height))), detailed: detailed)
        let jpeg = NSMutableData()
        guard let writer = CGImageDestinationCreateWithData(jpeg, "public.jpeg" as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(writer, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        guard CGImageDestinationFinalize(writer), jpeg.length < length else { return nil }
        let changed = dictionary
            .replacingOccurrences(of: "/Width \(width)", with: "/Width \(image.width)")
            .replacingOccurrences(of: "/Height \(height)", with: "/Height \(image.height)")
            .replacingOccurrences(of: "/Length \(length)", with: "/Length \(jpeg.length)")
            .replacingOccurrences(of: "/Filter /\(filter)", with: "/Filter /DCTDecode")
        return Data("\(changed)\nstream\n".utf8) + (jpeg as Data) + Data("\nendstream\nendobj\n".utf8)
    }

    private static func scaled(_ image: CGImage, by factor: CGFloat, detailed: Bool) -> CGImage {
        guard factor < 1, let space = image.colorSpace else { return image }
        let size = CGSize(width: max(1, (CGFloat(image.width) * factor).rounded()), height: max(1, (CGFloat(image.height) * factor).rounded()))
        guard let context = CGContext(
            data: nil, width: Int(size.width), height: Int(size.height), bitsPerComponent: 8, bytesPerRow: 0, space: space,
            bitmapInfo: (space.model == .monochrome ? CGImageAlphaInfo.none : .noneSkipLast).rawValue
        ) else { return image }
        context.interpolationQuality = detailed ? .high : .low
        context.draw(image, in: CGRect(origin: .zero, size: size))
        return context.makeImage() ?? image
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
    /// Whether the launch project was handed to the canvas. Links wait for it, or it would replace what they opened.
    private var hasRestoredLaunchProject = false
    private static weak var current: CanvasViewController?
    /// A `paper://` link that hasn't been opened yet. It can arrive before the canvas exists.
    private static var pendingLink: URL?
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
            hasRestoredLaunchProject = true
            openPendingLink()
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
            // The app is always light mode; legacy projects that stored a dark theme are ignored.
            view.backgroundColor = UIColor(red: 0.933, green: 0.933, blue: 0.933, alpha: 1.0) // #EEEEEE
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
                if let err = save(name, stateJSON: stateJSON, plainHTML: plainHTML, message: body) { showToast(err) }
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
                    pushHomeResourcesList()
                }
            }
        case "captureThumbnailAndGoHome":
            let name = currentName(for: (body["name"] as? String) ?? "")
            if let stateJSON = body["stateJSON"] as? String,
               let plainHTML = body["plainHTML"] as? String {
                if let err = save(name, stateJSON: stateJSON, plainHTML: plainHTML, message: body) { showToast(err) }
            }
            let rectDict = body["rect"] as? [String: Double]
            captureCanvasThumbnail(projectName: name, rectDict: rectDict) { [weak self] in
                guard let self else { return }
                let listJSON = self.projectStore.listProjectSummariesJSON()
                let js = "window.__paperBridge && window.__paperBridge.enterProjectsHome(\(self.jsString(listJSON)));"
                self.webView.evaluateJavaScript(js, completionHandler: nil)
                self.pushHomeResourcesList()
            }
        case "listProjects":
            refreshProjectsList()
        case "listHomeResources":
            pushHomeResourcesList()
        case "createHomeFolder":
            if let name = body["name"] as? String {
                showStoreError(projectStore.createFolderJSON(name: name, parentId: body["parentId"] as? String))
                pushHomeResourcesList()
            }
        case "moveHomeResource":
            if let resourceId = body["resourceId"] as? String {
                showStoreError(projectStore.moveResourcesJSON(resourceIds: [resourceId], parentId: body["parentId"] as? String))
                pushHomeResourcesList()
            }
        case "archiveHomeResource":
            if let resourceId = body["resourceId"] as? String, let archived = body["archived"] as? Bool {
                showStoreError(projectStore.setArchivedJSON(resourceIds: [resourceId], archived: archived))
                refreshProjectsList()
            }
        case "renameHomeResource":
            if let resourceId = body["resourceId"] as? String, let name = body["name"] as? String {
                // `renameResource` refreshes the lists itself
                Task { @MainActor in showStoreError(await renameResource(resourceId, to: name)) }
            }
        case "setResourceTags":
            if let resourceId = body["resourceId"] as? String, let tags = body["tags"] as? [String] {
                showStoreError(projectStore.setResourceTagsJSON(resourceId: resourceId, tags: tags))
                pushHomeResourcesList()
            }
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
                refreshProjectsList()
            }
        case "shareHTML":
            if let name = body["name"] as? String,
               let stateJSON = body["stateJSON"] as? String,
               let plainHTML = body["plainHTML"] as? String {
                if let err = save(name, stateJSON: stateJSON, plainHTML: plainHTML, message: body) {
                    showToast(err)
                    return
                }
                let fileURL = projectStore.htmlFileURL(named: name)
                presentShareSheet(items: [fileURL])
            }
        case "shareFile":
            // Only the last path component is used, so a name can't write outside the temporary folder
            guard let base64 = body["base64"] as? String, let data = Data(base64Encoded: base64) else {
                showToast("Could not export the file: its data could not be read")
                return
            }
            let file = ((body["name"] as? String ?? "") as NSString).lastPathComponent
            shareTemporaryFile(data, named: file.isEmpty || file.hasPrefix(".") || file == "/" ? "Paper export" : file)
        case "shareSnapshot":
            let isJPG = (body["format"] as? String) == "jpg"
            let imageName = (body["name"] as? String) ?? "Paper"
            let rectDict = body["rect"] as? [String: Double]
            let snapConfig = WKSnapshotConfiguration()
            if let r = rectDict,
               let x = r["x"], let y = r["y"], let w = r["w"], let h = r["h"], w > 20, h > 20 {
                snapConfig.rect = CGRect(x: x, y: y, width: w, height: h)
            }
            webView.takeSnapshot(with: snapConfig) { [weak self] image, error in
                guard let self else { return }
                self.webView.evaluateJavaScript("window.__paperBridge && window.__paperBridge.finishCapture();", completionHandler: nil)
                guard let image else {
                    self.showToast("Could not capture the canvas: \(error?.localizedDescription ?? "no image was returned")")
                    return
                }
                if isJPG {
                    guard let data = image.jpegData(compressionQuality: 0.92) else {
                        self.showToast("Could not export the image as JPG")
                        return
                    }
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
                    let pdf = try await self.renderCombinedPDF(nodeIds: nodeIds, pageIds: [nil])
                    self.shareTemporaryFile(pdf.data, named: "\(self.projectStore.sanitizedFolderName(name) ?? "Paper").pdf")
                } catch {
                    self.showToast("Could not export PDF: \(Self.describe(error))")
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

    /// `message` may also carry the page's `tokensCSS`, `theme` and `pageBg` for the standalone index.html.
    private func save(_ name: String, stateJSON: String, plainHTML: String, message: [String: Any]) -> String? {
        projectStore.save(
            projectName: name, stateJSON: stateJSON, plainHTML: plainHTML,
            tokensCSS: message["tokensCSS"] as? String, theme: message["theme"] as? String, pageBg: message["pageBg"] as? String
        )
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

    private func showToast(_ message: String) {
        webView.evaluateJavaScript("window.__paperBridge && window.__paperBridge.showToast(\(jsString(message)));", completionHandler: nil)
    }

    /// Shares `data` from a folder of its own, so the file keeps its plain name, and deletes it once sharing is over.
    private func shareTemporaryFile(_ data: Data, named name: String) {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("share-\(UUID().uuidString)", isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let url = folder.appendingPathComponent(name)
            try data.write(to: url, options: .atomic)
            presentShareSheet(items: [url], deletingAfterwards: folder)
        } catch {
            try? FileManager.default.removeItem(at: folder)
            showToast("Could not export \(name): \(error.localizedDescription)")
        }
    }

    private func presentShareSheet(items: [Any], deletingAfterwards temporary: URL? = nil) {
        guard presentedViewController == nil else {
            if let temporary { try? FileManager.default.removeItem(at: temporary) }
            showToast("Close the open sheet, then share again")
            return
        }
        audioEngine.play(.commit)
        let vc = UIActivityViewController(activityItems: items, applicationActivities: nil)
        if let temporary {
            vc.completionWithItemsHandler = { activity, completed, _, _ in
                // Backing out of one activity returns to the sheet, where the file is still needed
                guard completed || activity == nil else { return }
                try? FileManager.default.removeItem(at: temporary)
            }
        }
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

    /// The first of `keys` that holds a non-empty string.
    private static func string(_ args: [String: Any], _ keys: String...) -> String? {
        keys.lazy.compactMap { args[$0] as? String }.first { !$0.isEmpty }
    }

    /// An optional list of strings. Anything else is refused, because ignoring it would silently widen the request.
    private static func strings(_ args: [String: Any], _ key: String) throws -> [String] {
        guard let value = args[key], !(value is NSNull) else { return [] }
        guard let list = value as? [String] else { throw ToolError("\(key) must be a list of strings.") }
        return list
    }

    /// Where `move_resources` should move to. Nil is the top level, which has to be asked for with an explicit null.
    private static func moveTarget(_ args: [String: Any]) throws -> String? {
        let given = ProjectStore.parentKeys.compactMap { args[$0] }
        guard !given.isEmpty else { throw ToolError("Missing parentId. Pass a folder ID, or null for the top level. Nothing was moved.") }
        guard let value = given.first(where: { !($0 is NSNull) }) else { return nil }
        guard let id = value as? String, !id.isEmpty else {
            throw ToolError("parentId must be a folder ID, or null for the top level. Nothing was moved.")
        }
        return id
    }

    /// The file name asked for with `filename` or `path`, without its extension. Exports always go to `_exports`, so folders are dropped.
    private func exportName(_ args: [String: Any]) throws -> String? {
        guard let asked = Self.string(args, "filename", "path") else { return nil }
        let file = (asked as NSString).lastPathComponent
        let isExport = ["pdf", "png", "jpg", "jpeg", "avif", "mp4"].contains((file as NSString).pathExtension.lowercased())
        let name = isExport ? (file as NSString).deletingPathExtension : file
        guard projectStore.sanitizedFolderName(name) != nil else { throw ToolError("Invalid file name \"\(asked)\".") }
        return name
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

    /// Tools handled in `runTool`. The WebEngine checks the arguments of all others itself.
    private static let nativeTools: Set<String> = [
        "list_resources", "create_folder", "create_file", "rename_resource", "move_resources", "archive_resources",
        "unarchive_resources", "open_file", "get_screenshot", "export_combined_pdf", "export"
    ]

    /// Checks the arguments against the tool's schema in the WebEngine, if it is loaded and can.
    private func validateNativeTool(_ name: String, argsJSON: String) async throws {
        guard isWebReady, Self.nativeTools.contains(name) else { return }
        let problem = try await callJS(
            "return (await window.__paperBridge?.mcpValidateTool?.(name, args)) ?? null;", ["name": name, "args": argsJSON]
        )
        if let problem = problem as? String, !problem.isEmpty { throw ToolError(problem) }
    }

    private func runTool(_ name: String, sessionId: String, argsJSON: String) async -> String {
        let args = Self.object(argsJSON) ?? [:]
        let parentId = ProjectStore.parentId(in: args)
        let resourceIds = (args["resourceIds"] as? [String]) ?? (args["ids"] as? [String]) ?? []
        do {
            try await validateNativeTool(name, argsJSON: argsJSON)
            switch name {
            case "list_resources":
                let list = projectStore.listResourcesJSON(
                    parentId: parentId, includeArchived: (args["includeArchived"] as? Bool) ?? false, limit: args["limit"] as? Int,
                    types: try Self.strings(args, "types")
                )
                return Self.storeResult(markingOpenFile(in: list))
            case "create_folder":
                let result = projectStore.createFolderJSON(name: args["name"] as? String, parentId: parentId)
                pushHomeResourcesList()
                return Self.storeResult(result)
            case "create_file":
                if let given = args["name"], !(given is NSNull), !(given is String) {
                    throw ToolError("name must be a string. Nothing was created.")
                }
                let cloneFileId = args["cloneFileId"] as? String
                if let cloneFileId, isOpen(fileId: cloneFileId) { await waitForAutosave() }
                let result = projectStore.createFileJSON(name: args["name"] as? String, parentId: parentId, cloneFileId: cloneFileId)
                refreshProjectsList()
                return Self.storeResult(result)
            case "rename_resource":
                return Self.storeResult(await renameResource(
                    Self.string(args, "resourceId", "fileId", "id") ?? "", to: Self.string(args, "newName", "name") ?? ""
                ))
            case "move_resources":
                let result = projectStore.moveResourcesJSON(resourceIds: resourceIds, parentId: try Self.moveTarget(args))
                pushHomeResourcesList()
                return Self.storeResult(result)
            case "archive_resources", "unarchive_resources":
                let result = projectStore.setArchivedJSON(resourceIds: resourceIds, archived: name == "archive_resources")
                refreshProjectsList()
                return Self.storeResult(result)
            case "open_file":
                return try await openFile(args, sessionId: sessionId)
            case "get_fill_image":
                try checkFileIsOpen(args)
                return try await fillImage(args, sessionId: sessionId)
            case "get_screenshot":
                try checkFileIsOpen(args)
                return try await screenshot(args)
            case "export_combined_pdf":
                try checkFileIsOpen(args)
                let name = try exportName(args)
                let pageIds = try Self.strings(args, "pageIds")
                let nodeIds = pageIds.isEmpty ? try Self.strings(args, "nodeIds") : []
                let pages: [String?] = nodeIds.isEmpty ? try await pagesWithArtboards(pageIds) : [nil]
                return Self.exportResult([try await exportCombinedPDF(nodeIds: nodeIds, pageIds: pages, name: name)])
            case "export":
                try checkFileIsOpen(args)
                let pageId = Self.string(args, "pageId")
                let name = try exportName(args)
                if let jobs = try await exportJobs(args, pageId: pageId) {
                    let (native, web) = (jobs.filter(\.isNative), jobs.filter { !$0.isNative })
                    let files = native.isEmpty ? [] : try await runExports(native, pageId: pageId, name: name)
                    guard !web.isEmpty else { return Self.exportResult(files) }
                    // The canvas makes the rest, such as SVG
                    var webArgs = args
                    webArgs["nodes"] = Dictionary(grouping: web, by: \.nodeId).mapValues { $0.map(\.settings) }
                    let rest = try await forwardToWebEngine("export", sessionId: sessionId, args: webArgs, argsJSON: Self.json(webArgs))
                    return files.isEmpty ? rest : Self.merging(Self.exportResult(files), rest)
                }
                // Only native can make PDFs, so one without node IDs holds the whole page
                if (args["format"] as? String)?.lowercased() == "pdf" {
                    return Self.exportResult([try await exportCombinedPDF(nodeIds: [], pageIds: [pageId], name: name)])
                }
            default:
                break
            }
            try checkFileIsOpen(args)
            var forwardedArgs = args
            var forwardedJSON = argsJSON
            if name == "get_basic_info", forwardedArgs["fileId"] == nil,
               let currentProjectName, let openId = projectStore.fileId(forProject: currentProjectName) {
                forwardedArgs["fileId"] = openId
                forwardedJSON = Self.json(forwardedArgs)
            }
            return try await forwardToWebEngine(name, sessionId: sessionId, args: forwardedArgs, argsJSON: forwardedJSON)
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
        guard let fileId = args["fileId"] as? String else { return }
        guard projectStore.folderName(forFileId: fileId) != nil else { throw ToolError("File not found: \(fileId)") }
        guard !isOpen(fileId: fileId) else { return }
        throw ToolError("\(fileId) is not open on the iPad. Call open_file first.")
    }

    /// The canvas saves 450 ms after an edit. Waiting that out puts the latest edits on disk.
    private func waitForAutosave() async {
        try? await Task.sleep(nanoseconds: 650_000_000)
    }

    private func refreshProjectsList() {
        let js = "window.__paperBridge && window.__paperBridge.receiveProjectsList(\(jsString(projectStore.listProjectSummariesJSON())));"
        webView.evaluateJavaScript(js, completionHandler: nil)
        pushHomeResourcesList()
    }

    /// Sends every folder and file to the home screen, as a JSON string like `receiveProjectsList`.
    private func pushHomeResourcesList() {
        let js = "window.__paperBridge?.homeResourcesList?.(\(jsString(projectStore.listHomeResourcesJSON())));"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    private func showStoreError(_ result: String) {
        let parsed = Self.object(result)
        if parsed?["ok"] as? Bool != true { showToast(parsed?["error"] as? String ?? "Something went wrong.") }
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
              let newFolder = projectStore.folderName(forFileId: resourceId) else {
            pushHomeResourcesList() // A renamed folder, or a refused rename the home screen has to undo
            return result
        }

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

    private func openFile(_ args: [String: Any], sessionId: String) async throws -> String {
        let target = Self.string(args, "fileId", "resourceId", "id").map(ProjectStore.parseOpenFileTarget)
        guard let fileId = target?.fileId, let folder = projectStore.folderName(forFileId: fileId) else {
            throw ToolError("File not found. Use list_resources to find file IDs.")
        }
        guard await waitForWebEngine() else { throw ToolError("Canvas not ready. Try again in a moment.") }
        await lastCapture?.value // Changing the canvas would spoil a capture that is still running
        let pageId = Self.string(args, "pageId") ?? target?.pageId
        let alreadyOpen = isOpen(fileId: fileId)
        // With the file already open, `pageId` is ignored so the user isn't pulled away from the page they are on
        if !alreadyOpen {
            guard case .loaded(var project) = projectStore.loadProject(named: folder),
                  var state = Self.object(project.stateJSON), let pages = state["pages"] as? [String: Any] else {
                throw ToolError("Could not read \(folder). Its files were left unchanged.")
            }
            if let pageId {
                guard pages[pageId] != nil else { throw ToolError("Page not found: \(pageId)") }
                state["activePage"] = pageId
                project = ProjectStore.LoadedProject(stateJSON: Self.json(state), name: project.name)
            }
            await restoreAndWait(project)
        }
        let activePage = try await callJS("""
        document.getElementById('projectsHome')?.classList.add('hidden');
        document.getElementById('paperEditor')?.classList.remove('hidden');
        return window.__paperApp?.activePage ?? null;
        """)
        let openedPage = (activePage as? String) ?? ""
        var basicArgs: [String: Any] = ["fileId": fileId]
        if !openedPage.isEmpty { basicArgs["pageId"] = openedPage }
        let basic = try await forwardToWebEngine("get_basic_info", sessionId: sessionId, args: basicArgs, argsJSON: Self.json(basicArgs))
        if let obj = Self.object(basic), (obj["isError"] as? Bool) != true {
            return basic
        }
        var info: [String: Any] = ["ok": true, "fileId": fileId, "name": currentProjectName ?? folder, "alreadyOpen": alreadyOpen]
        info["pageId"] = activePage as? String
        return Self.toolResult([["type": "text", "text": Self.json(info)]])
    }

    // MARK: - paper:// links

    /// Opens a `paper://open/<project>?page=<id>&node=<id>` link, once the canvas is ready.
    static func open(_ url: URL) {
        pendingLink = url
        current?.openPendingLink()
    }

    private func openPendingLink() {
        guard hasRestoredLaunchProject, let url = Self.pendingLink else { return }
        Self.pendingLink = nil
        Task { @MainActor in
            do { try await openLink(url) } catch { showToast(Self.describe(error)) }
        }
    }

    private func openLink(_ url: URL) async throws {
        guard let link = ProjectStore.parseDeepLink(url) else { throw ToolError("This link can't be opened") }
        await lastCapture?.value // Changing the canvas would spoil a capture that is still running
        let folder = projectStore.sanitizedFolderName(link.project)
        if folder == nil || folder != currentProjectName.flatMap(projectStore.sanitizedFolderName) {
            switch projectStore.loadProject(named: link.project) {
            case .loaded(let project): await restoreAndWait(project)
            case .missing: throw ToolError("\"\(link.project)\" is not on this iPad")
            case .unreadable: throw ToolError("Could not read \"\(link.project)\". Its files were left unchanged.")
            }
        }
        let problem = try await callJS("""
        const app = window.__paperApp;
        if (!app) return 'Canvas not ready';
        if (pageId) {
          const page = app.document.getPage(pageId);
          if (!page || page.divider) return 'The linked page no longer exists';
        }
        const result = app.openDeepLink(null, pageId || null, nodeId || null);
        if (pageId && result.page !== pageId) return 'The linked page no longer exists';
        if (nodeId && !result.selected) return 'The linked layer no longer exists';
        return null;
        """, ["pageId": link.pageId ?? "", "nodeId": link.nodeId ?? ""])
        if let problem = problem as? String { throw ToolError(problem) }
    }

    /// Reads an embedded data URL or downloads a remote image fill so the answer is an image block, as Paper Desktop returns.
    private func fillImage(_ args: [String: Any], sessionId: String) async throws -> String {
        let raw = try await forwardToWebEngine("get_fill_image", sessionId: sessionId, args: args, argsJSON: Self.json(args))
        guard let obj = Self.object(raw), (obj["isError"] as? Bool) != true,
              let content = obj["content"] as? [[String: Any]] else { return raw }
        if content.contains(where: { ($0["type"] as? String) == "image" || ($0["type"] as? String) == "resource" }) { return raw }
        guard let text = content.compactMap({ $0["text"] as? String }).first,
              let parsed = Self.object(text),
              let image = parsed["image"] as? [String: Any],
              let src = image["src"] as? String, !src.isEmpty else { return raw }
        let nodeId = (parsed["nodeId"] as? String) ?? (args["nodeId"] as? String) ?? ""
        var data: Data
        var sourceMimeType = image["mimeType"] as? String ?? "image/png"
        if src.lowercased().hasPrefix("data:") {
            guard let comma = src.firstIndex(of: ",") else { throw ToolError("The embedded image could not be read.") }
            let header = String(src[..<comma])
            sourceMimeType = header.dropFirst(5).split(separator: ";").first.map(String.init) ?? "image/png"
            guard let decoded = Data(base64Encoded: String(src[src.index(after: comma)...])) else {
                throw ToolError("The embedded image is not valid base64.")
            }
            data = decoded
        } else {
            guard let url = URL(string: src), let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme) else {
                return raw
            }
            guard LocalMCPServer.isPublicRemoteImageURL(url) else {
                throw ToolError("Refused to fetch private or local image URL: \(src)")
            }
            final class PublicRedirectGuard: NSObject, URLSessionTaskDelegate {
                func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
                    if let target = request.url, LocalMCPServer.isPublicRemoteImageURL(target) {
                        completionHandler(request)
                    } else {
                        completionHandler(nil)
                    }
                }
            }
            let session = URLSession(configuration: .ephemeral, delegate: PublicRedirectGuard(), delegateQueue: nil)
            defer { session.finishTasksAndInvalidate() }
            var request = URLRequest(url: url)
            request.timeoutInterval = 15
            let (downloaded, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
                  let finalURL = http.url, LocalMCPServer.isPublicRemoteImageURL(finalURL) else {
                throw ToolError("Could not fetch the image at \(src).")
            }
            guard downloaded.count <= 16 * 1024 * 1024 else { throw ToolError("The image at \(src) is too large.") }
            data = downloaded
            sourceMimeType = http.value(forHTTPHeaderField: "Content-Type")?.split(separator: ";").first.map(String.init) ?? "image/png"
        }
        guard let imageData = UIImage(data: data) else { throw ToolError("The image at \(src) could not be read.") }
        let jpeg = imageData.jpegData(compressionQuality: 0.9) ?? data
        var info: [String: Any] = parsed
        info["ok"] = true
        info["nodeId"] = nodeId
        info["image"] = ["mimeType": "image/jpeg", "sourceMimeType": sourceMimeType, "src": src, "bytes": jpeg.count, "width": Int(imageData.size.width), "height": Int(imageData.size.height)]
        return Self.toolResult([
            ["type": "image", "data": jpeg.base64EncodedString(), "mimeType": "image/jpeg"],
            ["type": "text", "text": Self.json(info)]
        ])
    }

    // MARK: - Node capture (PNG, JPG, AVIF, PDF, MP4)

    private struct CaptureTarget {
        let nodeId: String
        /// In canvas units, so independent of the current zoom.
        var box: CGRect
    }

    private struct ExportedFile {
        let url: URL
        let nodeIds: [String]
        let format: String
        /// Pixels for images and videos, points of the first page for PDFs.
        let size: CGSize
        let data: Data
        /// Only for videos.
        var seconds: Double?
        /// Only for PDFs whose quality was asked for: whether their images could be compressed.
        var isCompressed: Bool?
    }

    private struct ExportJob {
        let nodeId: String
        let format: String
        /// Nil when none was asked for.
        let scale: String?
        /// Nil keeps the images in a PDF as they are.
        var pdfImages: (quality: CGFloat, detailed: Bool)?
        var seconds: Double = 10

        var isVideo: Bool { ["mp4", "webm"].contains(format) }
        var isNative: Bool { isVideo || ["png", "jpg", "avif", "pdf"].contains(format) }
        /// What the WebEngine's export needs to know.
        var settings: [String: Any] { ["format": format].merging(scale.map { ["scale": $0] } ?? [:]) { $1 } }
    }

    private static let maxScreenshotSide: CGFloat = 2000
    /// At most 4096 x 4096, or 16 megapixels: 64 MB while drawing. Much more could get the app killed for using too much memory.
    private static let maxExportSide: CGFloat = 4096
    private static let videoFrameRate: Double = 15
    private static let maxVideoSide: CGFloat = 1920
    /// Recording runs in real time, so these keep a call well within the server's 120 second limit.
    private static let maxVideoSeconds: Double = 10
    private static let maxTotalVideoSeconds: Double = 60
    /// Larger results are only described, not sent inline.
    private static let maxInlineBytes = 4 * 1024 * 1024

    /// Prepares the canvas for a clean capture, runs `body`, then puts the user's view back.
    /// No `nodeIds` means every artboard, or with `defaultToSelection` just the selected node or else the first artboard.
    /// `pageId` captures a page other than the one on screen, without switching to it.
    private func withCapture<T>(
        nodeIds: [String], pageId: String? = nil, defaultToSelection: Bool = false,
        _ body: @escaping ([CaptureTarget], CGSize) async throws -> T
    ) async throws -> T {
        let previous = lastCapture
        let task = Task { @MainActor () throws -> T in
            await previous?.value
            guard await self.waitForWebEngine() else { throw ToolError("Canvas not ready. Try again in a moment.") }
            do {
                let (targets, stage) = try await self.beginCapture(nodeIds: nodeIds, pageId: pageId, defaultToSelection: defaultToSelection)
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

    private func beginCapture(nodeIds: [String], pageId: String?, defaultToSelection: Bool) async throws -> ([CaptureTarget], CGSize) {
        let result = try await callJS("""
        const stage = document.getElementById('canvasStage'), live = document.getElementById('canvasWorld');
        const app = window.__paperApp;
        const editor = document.getElementById('paperEditor'), home = document.getElementById('projectsHome');
        const bridge = window.__paperBridge;
        if (!stage || !live || !bridge) return JSON.stringify({ error: 'Canvas not ready.' });
        const otherPage = pageId && pageId !== app?.activePage ? pageId : null;
        if (otherPage) {
          const page = app?.document.getPage(otherPage);
          if (!page || page.divider) return JSON.stringify({ error: `Page not found: ${otherPage}` });
        }
        const wasHome = Boolean(editor?.classList.contains('hidden'));
        if (wasHome) { editor.classList.remove('hidden'); home?.classList.add('hidden'); }
        const camera = new DOMMatrixReadOnly(getComputedStyle(live).transform);
        // Modals, toasts and popovers can lie over the canvas, so hide every layer stacked beside it or its ancestors
        const hidden = [];
        const hide = (el) => {
          hidden.push([el, ['transition', 'opacity'].map((k) => [k, el.style.getPropertyValue(k), el.style.getPropertyPriority(k)])]);
          el.style.setProperty('transition', 'none', 'important');
          el.style.setProperty('opacity', '0', 'important');
        };
        for (let el = stage; el && el !== document.body; el = el.parentElement) {
          for (const other of el.parentElement?.children ?? []) {
            if (other === el || !other.style || !['fixed', 'absolute'].includes(getComputedStyle(other).position)) continue;
            hide(other);
          }
        }
        // Drawers, bars, palettes and popovers on the stage itself: all its children except the canvas
        for (const child of stage.children) if (child !== live && !child.classList.contains('canvas-world')) hide(child);
        const capture = window.__paperCapture = { wasHome, camera: [camera.e, camera.f, camera.a], moved: null, hidden, page: null };
        stage.classList.add('capturing-thumb');
        let world = live;
        if (otherPage) {
          // Drawn in a temporary copy, so the user's page, selection and undo history stay as they are
          world = capture.page = document.createElement('div');
          world.className = 'canvas-world';
          world.innerHTML = app.pageHtml(otherPage);
          hide(live);
          stage.appendChild(world);
          app.scene.paintStills(world);
          await Promise.race([
            Promise.all([...world.querySelectorAll('img')].map((img) => img.decode().catch(() => {}))),
            new Promise((resolve) => setTimeout(resolve, 3000))
          ]);
        }
        const m = new DOMMatrixReadOnly(getComputedStyle(world).transform);
        const sr = stage.getBoundingClientRect();
        let found = nodeIds.map((id) => [id, world.querySelector(`[data-node-id="${CSS.escape(id)}"]`)]);
        if (!found.length) {
          found = [...world.querySelectorAll('.paper-artboard')].map((el) => [el.dataset.nodeId || '', el]);
          if (defaultToSelection) {
            const selected = app?.scene?.selectedEl?.closest('[data-node-id]');
            found = selected && world.contains(selected) ? [[selected.dataset.nodeId, selected]] : found.slice(0, 1);
          }
        }
        const boxes = [];
        for (const [id, el] of found) {
          let r = el?.getBoundingClientRect();
          if (!r && !otherPage && typeof bridge.mcpGetNodeRect === 'function') {
            r = await bridge.mcpGetNodeRect(id);
            if (typeof r === 'string') r = JSON.parse(r);
            r = r?.rect ?? r;
          }
          const x = r?.left ?? r?.x, y = r?.top ?? r?.y, w = r?.width ?? r?.w, h = r?.height ?? r?.h;
          if (![x, y, w, h].every(Number.isFinite)) return JSON.stringify({ error: `Node not found on ${otherPage ? `page ${otherPage}` : 'the current page'}: ${id}` });
          if (w <= 0 || h <= 0) return JSON.stringify({ error: `Node has no visible size: ${id}` });
          boxes.push({ id, x: (x - sr.left - m.e) / m.a, y: (y - sr.top - m.f) / m.a, w: w / m.a, h: h / m.a });
        }
        return JSON.stringify({ boxes, stageW: sr.width, stageH: sr.height });
        """, ["nodeIds": nodeIds, "pageId": pageId ?? "", "defaultToSelection": defaultToSelection])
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
        const c = window.__paperCapture;
        if (c?.page) {
          c.page.style.transform = `matrix(${zoom}, 0, 0, ${zoom}, ${-x * zoom}, ${-y * zoom})`;
        } else {
          window.__paperBridge.camera(-x * zoom, -y * zoom, zoom);
          if (c) c.moved = world.style.transform;
        }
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
        c.page?.remove();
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
        guard max(pixels.width, pixels.height) <= Self.maxExportSide else { throw Self.tooLarge(pixels) }
        guard let context = CGContext(
            data: nil, width: Int(pixels.width), height: Int(pixels.height), bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
        ) else { throw ToolError("There is not enough memory for an image of this size. Use a smaller scale.") }
        // UIKit draws from the top left, Core Graphics from the bottom left
        context.translateBy(x: 0, y: pixels.height)
        context.scaleBy(x: 1, y: -1)

        for y in stride(from: 0, to: pixels.height, by: tile.height) {
            for x in stride(from: 0, to: pixels.width, by: tile.width) {
                let rect = CGRect(x: x, y: y, width: min(tile.width, pixels.width - x), height: min(tile.height, pixels.height - y))
                let area = CGRect(
                    x: box.minX + x / density, y: box.minY + y / density, width: rect.width / density, height: rect.height / density
                )
                let config = WKSnapshotConfiguration()
                config.rect = try await aimCamera(at: area, zoom: zoom)
                // Drawn straight away, so only one tile is in memory at a time
                let snapshot = try await webView.takeSnapshot(configuration: config)
                autoreleasepool {
                    UIGraphicsPushContext(context)
                    snapshot.draw(in: rect)
                    UIGraphicsPopContext()
                }
            }
        }
        guard let image = context.makeImage() else { throw ToolError("The image could not be drawn.") }
        return UIImage(cgImage: image)
    }

    private static func tooLarge(_ pixels: CGSize) -> ToolError {
        let side = Int(maxExportSide)
        return ToolError("The image would be \(String(format: "%.0f x %.0f", pixels.width, pixels.height)) pixels. The limit is \(side) x \(side). Use a smaller scale, or export a PDF.")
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

    /// The part of a node to capture, relative to its top left corner. Nil when none was asked for.
    private static func region(_ args: [String: Any]) throws -> CGRect? {
        guard let value = args["region"], !(value is NSNull) else { return nil }
        guard let region = value as? [String: Any],
              let x = region["x"] as? Double, let y = region["y"] as? Double,
              let width = region["width"] as? Double, let height = region["height"] as? Double else {
            throw ToolError("region must have numbers for x, y, width and height.")
        }
        guard x >= 0, y >= 0, width > 0, height > 0 else {
            throw ToolError("region needs x and y of at least 0, and a width and height above 0.")
        }
        return CGRect(x: x, y: y, width: width, height: height)
    }

    private func screenshot(_ args: [String: Any]) async throws -> String {
        let nodeId = Self.string(args, "nodeId")
        let format = (Self.string(args, "format") ?? "png").lowercased()
        guard ["png", "jpg", "jpeg"].contains(format) else { throw ToolError("Unknown format \"\(format)\". Use png or jpeg.") }
        let isPNG = format == "png"
        let region = try Self.region(args)
        let scale = min(max(CGFloat((args["scale"] as? Double) ?? 1), 0.5), 2)
        let (node, image) = try await withCapture(nodeIds: nodeId.map { [$0] } ?? [], pageId: Self.string(args, "pageId"), defaultToSelection: true) { targets, stage in
            var box = targets[0].box
            if let region {
                let clipped = region.offsetBy(dx: box.minX, dy: box.minY).intersection(box)
                guard !clipped.isNull, clipped.width >= 1, clipped.height >= 1 else { throw ToolError("The region is outside the node.") }
                box = clipped
            }
            let density = min(scale, Self.maxScreenshotSide / max(box.width, box.height))
            return (targets[0].nodeId, try await self.renderImage(of: box, density: density, stage: stage))
        }
        guard let data = isPNG ? image.pngData() : image.jpegData(compressionQuality: 0.9) else { throw ToolError("The screenshot could not be encoded.") }
        let mimeType = isPNG ? "image/png" : "image/jpeg"
        let info: [String: Any] = [
            "ok": true, "nodeId": node, "format": isPNG ? "png" : "jpeg", "mimeType": mimeType,
            "width": Int(image.size.width), "height": Int(image.size.height), "bytes": data.count
        ]
        var content: [[String: Any]] = [["type": "text", "text": Self.json(info)]]
        if (args["includeImage"] as? Bool) ?? true {
            content.append(["type": "image", "data": data.base64EncodedString(), "mimeType": mimeType])
        }
        return Self.toolResult(content)
    }

    private func writeExport(_ data: Data, baseName: String, format: String, nodeIds: [String], size: CGSize) throws -> ExportedFile {
        guard let url = projectStore.newExportURL(baseName: baseName, fileExtension: format) else {
            throw ToolError("Could not create the exports folder.")
        }
        try data.write(to: url, options: .atomic)
        return ExportedFile(url: url, nodeIds: nodeIds, format: format, size: size, data: data)
    }

    /// The given pages, or all of them, in order and without the empty ones.
    private func pagesWithArtboards(_ pageIds: [String]) async throws -> [String] {
        guard await waitForWebEngine() else { throw ToolError("Canvas not ready. Try again in a moment.") }
        let result = try await callJS("""
        const app = window.__paperApp;
        if (!app) return 'Canvas not ready. Try again in a moment.';
        const pages = pageIds.length ? pageIds.map((id) => app.document.getPage(id)) : app.document.pages.filter((p) => !p.divider);
        const missing = pages.findIndex((p) => !p || p.divider);
        if (missing >= 0) return `Page not found: ${pageIds[missing]}`;
        const hasArtboards = ({ id }) => {
          const page = document.createElement('template');
          page.innerHTML = app.pageHtml(id);
          return page.content.querySelector('.paper-artboard') !== null;
        };
        return pages.filter(hasArtboards).map((p) => p.id);
        """, ["pageIds": pageIds])
        if let message = result as? String { throw ToolError(message) }
        guard let pages = result as? [String], !pages.isEmpty else { throw ToolError("There are no artboards to export.") }
        return pages
    }

    /// One PDF page per node, ordered top to bottom, then left to right. No node IDs means every artboard.
    /// Goes through `pageIds` in order, where nil is the page on screen.
    private func renderCombinedPDF(nodeIds: [String], pageIds: [String?]) async throws -> (data: Data, nodeIds: [String], size: CGSize) {
        let document = PDFDocument()
        var exported: [CaptureTarget] = []
        for pageId in pageIds {
            exported += try await withCapture(nodeIds: nodeIds, pageId: pageId) { targets, stage in
                let ordered = targets.sorted { ($0.box.minY, $0.box.minX) < ($1.box.minY, $1.box.minX) }
                for target in ordered {
                    document.insert(try await self.renderPDFPage(of: target.box, stage: stage), at: document.pageCount)
                }
                return ordered
            }
        }
        guard let first = exported.first, let data = document.dataRepresentation() else { throw ToolError("The PDF could not be written.") }
        return (data, exported.map(\.nodeId), first.box.size)
    }

    private func exportCombinedPDF(nodeIds: [String], pageIds: [String?], name: String?) async throws -> ExportedFile {
        let baseName = name ?? currentProjectName ?? "Paper"
        let pdf = try await renderCombinedPDF(nodeIds: nodeIds, pageIds: pageIds)
        return try writeExport(pdf.data, baseName: baseName, format: "pdf", nodeIds: pdf.nodeIds, size: pdf.size)
    }

    /// Reads Paper Desktop's `{type, nodes}`, where `nodes` is `{id: [{format, scale}]}` or "nodes-with-exports-only",
    /// and the flat `{nodeIds, format, scale}`. Returns nil when the arguments should be passed on as they are:
    /// no nodes were given, or the flat form asks for something only the WebEngine can produce, such as HTML.
    /// Defaults match the WebEngine's: HTML for `nodeIds`, PNG for an entry of `nodes`, and 2x. Videos are MP4 at 1x.
    private func exportJobs(_ args: [String: Any], pageId: String?) async throws -> [ExportJob]? {
        let type = Self.string(args, "type")?.lowercased()
        guard type == nil || type == "image" || type == "video" else { throw ToolError("Unknown export type \"\(type ?? "")\". Use \"image\" or \"video\".") }
        let defaultFormat = type == "video" ? "mp4" : "png"
        func jobs(_ nodes: [String: Any]) -> [ExportJob] {
            nodes.sorted { $0.key < $1.key }.flatMap { id, value -> [ExportJob] in
                let settings = (value as? [[String: Any]]) ?? []
                return (settings.isEmpty ? [[:]] : settings).map { Self.exportJob(id, $0, defaultFormat: defaultFormat) }
            }
        }

        var found: [ExportJob]
        if let nodes = args["nodes"] as? [String: Any] {
            found = jobs(nodes)
        } else if let nodes = args["nodes"], !(nodes is NSNull) {
            guard nodes as? String == "nodes-with-exports-only" else {
                throw ToolError("nodes must be \"nodes-with-exports-only\" or an object of node IDs, each with a list of export settings.")
            }
            // A node can have settings of both kinds, so only those of the kind asked for count
            found = jobs(try await nodesWithExports(pageId: pageId)).filter { $0.isVideo == (type == "video") }
        } else {
            let format = Self.string(args, "format")?.lowercased()
            var ids = try Self.strings(args, "nodeIds")
            if ids.isEmpty, let id = Self.string(args, "nodeId") { ids = [id] }
            if ids.isEmpty {
                guard type == "video" || ["avif", "mp4", "webm"].contains(format) else { return nil }
                ids = try await nodesWithExports(pageId: pageId, artboardsOnly: true).keys.sorted()
            }
            found = ids.map { Self.exportJob($0, args, defaultFormat: type == "video" ? "mp4" : "html") }
            if !found.contains(where: \.isNative), type != "video" { return nil }
        }
        guard !found.isEmpty else { throw ToolError("There are no nodes to export.") }

        // Everything that can be refused is refused here, before any file is written
        if found.contains(where: { $0.format == "webm" }) {
            throw ToolError("WebM can't be made on iPad: iPadOS only encodes MP4 (H.264). Use format \"mp4\", which has an opaque background.")
        }
        if let type, let wrong = found.first(where: { $0.isVideo != (type == "video") }) {
            throw ToolError("\"\(wrong.format)\" is not \(type == "video" ? "a video" : "an image") format. Set type to \"\(wrong.isVideo ? "video" : "image")\" or choose another format.")
        }
        if found.contains(where: { $0.format == "avif" }), !Self.canEncodeAVIF {
            throw ToolError("This version of iPadOS can't write AVIF images. Use png or jpg.")
        }
        let videoSeconds = found.filter(\.isVideo).map(\.seconds)
        if let longest = videoSeconds.max(), longest > Self.maxVideoSeconds {
            throw ToolError("durationSeconds \(longest.formatted()) is too long: iPadOS on-device video capture supports up to 10 seconds per clip (60 seconds per call). Nothing was exported.")
        }
        let total = videoSeconds.reduce(0, +)
        if total > Self.maxTotalVideoSeconds {
            throw ToolError("These \(videoSeconds.count) videos add up to \(total.formatted()) seconds: iPadOS on-device video capture supports up to 60 seconds per call (10 seconds per clip, which is also the default). Use a shorter durationSeconds or fewer nodes. Nothing was exported.")
        }
        return found
    }

    private static func exportJob(_ nodeId: String, _ settings: [String: Any], defaultFormat: String) -> ExportJob {
        let format = (string(settings, "format") ?? defaultFormat).lowercased()
        var job = ExportJob(
            nodeId: nodeId, format: format == "jpeg" ? "jpg" : format,
            scale: (settings["scale"] as? String) ?? (settings["scale"] as? Double).map { "\($0)x" }
        )
        let (quality, resampling) = (string(settings, "pdfQuality"), string(settings, "pdfResampling"))
        if quality != nil || resampling != nil {
            job.pdfImages = (["low": 0.45, "medium": 0.72][quality ?? ""] ?? 0.92, resampling != "basic")
        }
        if let seconds = settings["durationSeconds"] as? Double { job.seconds = max(seconds, 1) }
        return job
    }

    /// Node IDs on a page with their export settings, or every artboard with none when no node has any.
    /// Like the WebEngine's own export, reads `data-export` layers with their `data-export-format` and `data-export-scale`.
    private func nodesWithExports(pageId: String?, artboardsOnly: Bool = false) async throws -> [String: Any] {
        guard await waitForWebEngine() else { throw ToolError("Canvas not ready. Try again in a moment.") }
        let result = try await callJS("""
        const app = window.__paperApp;
        if (!app) return JSON.stringify({ error: 'Canvas not ready. Try again in a moment.' });
        const id = pageId || app.activePage;
        const page = app.document.getPage(id);
        if (!page || page.divider) return JSON.stringify({ error: `Page not found: ${id}` });
        const copy = document.createElement('template');
        copy.innerHTML = app.pageHtml(id);
        const marked = artboardsOnly ? [] : [...copy.content.querySelectorAll('[data-export][data-node-id]')];
        const found = marked.length ? marked : [...copy.content.querySelectorAll('.paper-artboard[data-node-id]')];
        const settings = ({ dataset: { exportFormat: format, exportScale: scale } }) => (format || scale ? [{ ...(format && { format }), ...(scale && { scale }) }] : []);
        return JSON.stringify({ nodes: Object.fromEntries(found.map((el) => [el.dataset.nodeId, marked.length ? settings(el) : []])) });
        """, ["pageId": pageId ?? "", "artboardsOnly": artboardsOnly])
        guard let info = (result as? String).flatMap(Self.object) else { throw ToolError("Canvas not ready.") }
        if let message = info["error"] as? String { throw ToolError(message) }
        return (info["nodes"] as? [String: Any]) ?? [:]
    }

    /// Pixels per canvas unit for "2x", "512w", "512h" or "720p" (shortest side).
    /// Without a scale it is 2x, or whatever still fits. A scale that was asked for but doesn't fit is an error.
    private func density(for asked: String?, size: CGSize) throws -> CGFloat {
        let wanted = try Self.multiplier(asked ?? "2x", size: size)
        if asked != nil, (max(size.width, size.height) * wanted).rounded() > Self.maxExportSide {
            throw Self.tooLarge(CGSize(width: size.width * wanted, height: size.height * wanted))
        }
        // The bridge's own pinch zoom stops at 3.5, which keeps text and layout reliable
        return min(wanted, 3.5 * max(traitCollection.displayScale, 1), Self.maxExportSide / max(size.width, size.height))
    }

    private static func multiplier(_ scale: String, size: CGSize) throws -> CGFloat {
        guard let unit = scale.last, let number = Double(unit.isNumber ? scale : String(scale.dropLast())), number > 0 else {
            throw ToolError("Invalid scale \"\(scale)\". Use a value like 2x, 512w, 512h or 720p.")
        }
        switch unit {
        case "w": return number / size.width
        case "h": return number / size.height
        case "p": return number / min(size.width, size.height)
        case "x", "0"..."9": return number
        default: throw ToolError("Invalid scale \"\(scale)\". Use a value like 2x, 512w, 512h or 720p.")
        }
    }

    private static let canEncodeAVIF = ((CGImageDestinationCopyTypeIdentifiers() as? [String]) ?? []).contains("public.avif")

    private static func encode(_ image: UIImage, as format: String) -> Data? {
        switch format {
        case "png": return image.pngData()
        case "jpg": return image.jpegData(compressionQuality: 0.92)
        case "avif":
            let data = NSMutableData()
            guard let cgImage = image.cgImage,
                  let writer = CGImageDestinationCreateWithData(data, "public.avif" as CFString, 1, nil) else { return nil }
            CGImageDestinationAddImage(writer, cgImage, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
            return CGImageDestinationFinalize(writer) ? data as Data : nil
        default: return nil
        }
    }

    /// Records a node in real time as H.264, so shaders and animations play as they do on the canvas.
    /// Kept to what fits on screen, since moving the camera between tiles would tear every frame.
    private func recordVideo(of box: CGRect, seconds: Double, scale: String?, stage: CGSize, to url: URL) async throws -> CGSize {
        let displayScale = max(traitCollection.displayScale, 1)
        let density = min(
            try Self.multiplier(scale ?? "1x", size: box.size), 3.5 * displayScale, Self.maxVideoSide / max(box.width, box.height),
            displayScale * min(stage.width / box.width, stage.height / box.height)
        )
        // H.264 needs even sides, and the encoder refuses tiny ones
        func side(_ length: CGFloat) -> Int { max(16, Int((length * density / 2).rounded(.down)) * 2) }
        let (width, height) = (side(box.width), side(box.height))

        let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: width, AVVideoHeightKey: height
        ])
        input.expectsMediaDataInRealTime = true
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey as String: width, kCVPixelBufferHeightKey as String: height
        ])
        writer.add(input)
        do {
            let config = WKSnapshotConfiguration()
            config.rect = try await aimCamera(at: box, zoom: density / displayScale)
            guard writer.startWriting() else { throw writer.error ?? ToolError("The video could not be started.") }
            writer.startSession(atSourceTime: .zero)

            let start = CACurrentMediaTime()
            var frame = 0
            while Double(frame) / Self.videoFrameRate < seconds {
                let early = start + Double(frame) / Self.videoFrameRate - CACurrentMediaTime()
                if early > 0 { try await Task.sleep(nanoseconds: UInt64(early * 1_000_000_000)) }
                let snapshot = try await webView.takeSnapshot(configuration: config)
                while !input.isReadyForMoreMediaData, writer.status == .writing { try await Task.sleep(nanoseconds: 5_000_000) }
                let time = CMTime(value: CMTimeValue(frame), timescale: CMTimeScale(Self.videoFrameRate))
                let added = autoreleasepool { () -> Bool in
                    guard writer.status == .writing, let pool = adaptor.pixelBufferPool,
                          let buffer = Self.pixelBuffer(with: snapshot, width: width, height: height, pool: pool) else { return false }
                    return adaptor.append(buffer, withPresentationTime: time)
                }
                guard added else { throw writer.error ?? ToolError("A video frame could not be written.") }
                // Frames the iPad was too slow for are left out, so the video keeps its real speed
                frame = max(frame + 1, Int((CACurrentMediaTime() - start) * Self.videoFrameRate))
            }
            input.markAsFinished()
            writer.endSession(atSourceTime: CMTime(seconds: seconds, preferredTimescale: 600))
            await writer.finishWriting()
            guard writer.status == .completed else { throw writer.error ?? ToolError("The video could not be written.") }
        } catch {
            if writer.status == .writing { writer.cancelWriting() }
            try? FileManager.default.removeItem(at: url)
            throw error
        }
        return CGSize(width: width, height: height)
    }

    private static func pixelBuffer(with image: UIImage, width: Int, height: Int, pool: CVPixelBufferPool) -> CVPixelBuffer? {
        var created: CVPixelBuffer?
        guard CVPixelBufferPoolCreatePixelBuffer(nil, pool, &created) == kCVReturnSuccess, let buffer = created, let cgImage = image.cgImage else { return nil }
        CVPixelBufferLockBaseAddress(buffer, [])
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
        guard let context = CGContext(
            data: CVPixelBufferGetBaseAddress(buffer), width: width, height: height, bitsPerComponent: 8,
            bytesPerRow: CVPixelBufferGetBytesPerRow(buffer), space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
        ) else { return nil }
        context.draw(cgImage, in: CGRect(x: 0, y: 0, width: width, height: height))
        return buffer
    }

    private func runExports(_ jobs: [ExportJob], pageId: String?, name: String?) async throws -> [ExportedFile] {
        let ids = jobs.map(\.nodeId)
        let baseName = currentProjectName ?? "Paper"
        return try await withCapture(nodeIds: ids, pageId: pageId) { targets, stage in
            var files: [ExportedFile] = []
            for (job, target) in zip(jobs, targets) {
                let name = name ?? "\(baseName) \(job.nodeId)"
                if job.format == "pdf" {
                    let document = PDFDocument()
                    document.insert(try await self.renderPDFPage(of: target.box, stage: stage), at: 0)
                    guard let data = document.dataRepresentation() else { throw ToolError("The PDF could not be written.") }
                    let compressed = job.pdfImages.flatMap {
                        // Two pixels per point is as much as the page can show on a Retina display
                        PDFImageCompressor.compress(data, quality: $0.quality, detailed: $0.detailed, maxSide: 2 * max(target.box.width, target.box.height))
                    }
                    var file = try self.writeExport(compressed ?? data, baseName: name, format: "pdf", nodeIds: [job.nodeId], size: target.box.size)
                    if job.pdfImages != nil { file.isCompressed = compressed != nil }
                    files.append(file)
                } else if job.isVideo {
                    guard let url = self.projectStore.newExportURL(baseName: name, fileExtension: job.format) else {
                        throw ToolError("Could not create the exports folder.")
                    }
                    let size = try await self.recordVideo(of: target.box, seconds: job.seconds, scale: job.scale, stage: stage, to: url)
                    let data = try Data(contentsOf: url, options: .mappedIfSafe)
                    files.append(ExportedFile(url: url, nodeIds: [job.nodeId], format: job.format, size: size, data: data, seconds: job.seconds))
                } else {
                    let density = try self.density(for: job.scale, size: target.box.size)
                    let image = try await self.renderImage(of: target.box, density: density, stage: stage)
                    guard let data = Self.encode(image, as: job.format) else {
                        throw ToolError("\(job.nodeId) could not be encoded as \(job.format).")
                    }
                    files.append(try self.writeExport(data, baseName: name, format: job.format, nodeIds: [job.nodeId], size: image.size))
                }
            }
            return files
        }
    }

    /// One tool result with the contents of both.
    private static func merging(_ first: String, _ second: String) -> String {
        let results = [first, second].compactMap(object)
        return toolResult(
            results.flatMap { ($0["content"] as? [[String: Any]]) ?? [] }, isError: results.contains { $0["isError"] as? Bool == true }
        )
    }

    /// Describes every file, and includes the contents of those small enough to send. Videos are only described.
    private static func exportResult(_ files: [ExportedFile]) -> String {
        var budget = maxInlineBytes
        var rows: [[String: Any]] = []
        var contents: [[String: Any]] = []
        for file in files {
            let mimeType = ["png": "image/png", "jpg": "image/jpeg", "avif": "image/avif", "mp4": "video/mp4"][file.format] ?? "application/pdf"
            let inline = file.format != "mp4" && file.data.count <= budget
            var row: [String: Any] = [
                "nodeIds": file.nodeIds, "fileName": file.url.lastPathComponent, "path": file.url.path, "format": file.format,
                "mimeType": mimeType, "width": Int(file.size.width.rounded()), "height": Int(file.size.height.rounded()),
                "bytes": file.data.count, "inline": inline
            ]
            row["durationSeconds"] = file.seconds
            row["imagesCompressed"] = file.isCompressed
            rows.append(row)
            guard inline else { continue }
            budget -= file.data.count
            let base64 = file.data.base64EncodedString()
            // Few clients can show AVIF as an image, and an unsupported one can fail the whole reply
            contents.append(["pdf", "avif"].contains(file.format)
                ? ["type": "resource", "resource": ["uri": file.url.absoluteString, "mimeType": mimeType, "blob": base64]]
                : ["type": "image", "data": base64, "mimeType": mimeType])
        }
        let exports: [[String: Any]] = rows.map { row in
            let ids = row["nodeIds"] as? [String] ?? []
            return [
                "nodeId": ids.first ?? "",
                "nodeIds": ids,
                "filePath": row["path"] ?? row["fileName"] ?? "",
                "fileName": row["fileName"] ?? "",
                "format": row["format"] ?? "",
                "mimeType": row["mimeType"] ?? "application/octet-stream",
                "width": row["width"] ?? 0,
                "height": row["height"] ?? 0,
                "bytes": row["bytes"] ?? 0
            ]
        }
        let summary = json(["ok": true, "savedTo": "Files app > Paper > PaperProjects > _exports", "files": rows, "exports": exports])
        return toolResult([["type": "text", "text": summary]] + contents)
    }
}
