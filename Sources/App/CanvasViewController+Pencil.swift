import QuartzCore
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

// MARK: - Root hardware gestures: hover, Pencil double-tap/squeeze, pan/pinch, undo/redo, passive force

extension CanvasViewController {
    /// Mounts M2 Hover, Pencil 2 Double-Tap, 2-finger pan/pinch, and 2/3-finger Undo/Redo
    /// directly on the root view so they work reliably in EVERY tool mode (not blocked by hitTest).
    func setupRootHardwareGestures() {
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
}

// MARK: - UIPencilInteractionDelegate (Root-mounted Double-Tap + iOS 17.5+ Squeeze)

extension CanvasViewController {
    func pencilInteractionDidTap(_ interaction: UIPencilInteraction) {
        pencilDidDoubleTap(at: lastHoverPoint)
    }

    @available(iOS 17.5, *)
    func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveSqueeze squeeze: UIPencilInteraction.Squeeze) {
        if squeeze.phase == .ended {
            pencilDidDoubleTap(at: lastHoverPoint)
        }
    }
}

// MARK: - PencilOverlayDelegate (Native 120Hz/240Hz -> WebEngine)

extension CanvasViewController {
    private func pencilDidHover(point: CGPoint, zOffset: CGFloat, altitudeDeg: CGFloat, azimuthDeg: CGFloat, phase: String) {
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
                self.pencilDidHover(point: next.point, zOffset: next.zOffset, altitudeDeg: next.altitudeDeg, azimuthDeg: next.azimuthDeg, phase: next.phase)
            }
        }
    }

    private func pencilDidDoubleTap(at point: CGPoint) {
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

    private func canvasDidTwoFingerPanZoom(dx: CGFloat, dy: CGFloat, scaleFactor: CGFloat, center: CGPoint) {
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

    private func canvasDidTwoFingerUndo() {
        audioEngine.play(.snap)
        webView.evaluateJavaScript("window.__paperBridge && window.__paperBridge.undo();", completionHandler: nil)
    }

    private func canvasDidThreeFingerRedo() {
        audioEngine.play(.snap)
        webView.evaluateJavaScript("window.__paperBridge && window.__paperBridge.redo();", completionHandler: nil)
    }
}
