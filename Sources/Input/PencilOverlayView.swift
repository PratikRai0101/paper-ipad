import UIKit

protocol PencilOverlayDelegate: AnyObject {
    func pencilDidHover(point: CGPoint, zOffset: CGFloat, altitudeDeg: CGFloat, azimuthDeg: CGFloat, phase: String)
    func pencilDidDoubleTap(at point: CGPoint)
    func pencilDidForceDrill(point: CGPoint, normForce: CGFloat, phase: String)
    func pencilDidCommitStroke(points: [CGPoint])
    func canvasDidTwoFingerUndo()
    func canvasDidThreeFingerRedo()
}

/// Captures M2 iPad Pro Apple Pencil 2 hardware telemetry (3D Hover zOffset, altitude, azimuth,
/// 240Hz coalesced+predicted strokes, Force-to-Drill, Double-Tap + conditional iOS 17.5+ Squeeze)
/// while passing standard panel/button interactions seamlessly through to the WKWebView.
final class PencilOverlayView: UIView, UIPencilInteractionDelegate {
    weak var delegate: PencilOverlayDelegate?
    weak var metalRenderer: OverlayMetalRenderer?

    /// When true, Apple Pencil contact captures 240Hz ink directly onto Metal;
    /// otherwise Pencil taps pass through to WKWebView (and firm pressure triggers Force-to-Drill).
    var capturesInkStrokes: Bool = false

    private var lastHoverPoint: CGPoint = CGPoint(x: 512, y: 384)
    private var isDrilling: Bool = false

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        isMultipleTouchEnabled = true
        setupInteractions()
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    private func setupInteractions() {
        // 1. M2 iPad Pro 3D Electromagnetic Pencil Hover (zOffset 0..12mm + altitude + azimuth)
        let hover = UIHoverGestureRecognizer(target: self, action: #selector(handleHover(_:)))
        hover.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.pencil.rawValue)]
        addGestureRecognizer(hover)

        // 2. Apple Pencil 2 Double-Tap (+ iOS 17.5+ Pencil Pro Squeeze fallback)
        let pencilInteraction = UIPencilInteraction()
        pencilInteraction.delegate = self
        addInteraction(pencilInteraction)

        // 3. Palm-rejected Two-Finger Tap = Undo, Three-Finger Tap = Redo
        let twoFingerTap = UITapGestureRecognizer(target: self, action: #selector(handleTwoFingerTap))
        twoFingerTap.numberOfTouchesRequired = 2
        twoFingerTap.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
        twoFingerTap.cancelsTouchesInView = false
        addGestureRecognizer(twoFingerTap)

        let threeFingerTap = UITapGestureRecognizer(target: self, action: #selector(handleThreeFingerTap))
        threeFingerTap.numberOfTouchesRequired = 3
        threeFingerTap.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
        threeFingerTap.cancelsTouchesInView = false
        addGestureRecognizer(threeFingerTap)
    }

    /// Pass all normal UI touches straight to WKWebView unless actively sketching with Pencil
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        if capturesInkStrokes {
            // Keep left sidebar (276pt) and right inspector (256pt) interactive even in Sketch mode
            if point.x < 276 || point.x > bounds.width - 256 {
                return nil
            }
            return self
        }
        return nil
    }

    @objc private func handleHover(_ gr: UIHoverGestureRecognizer) {
        let pt = gr.location(in: self)
        lastHoverPoint = pt

        let zOffset = gr.zOffset
        let altitudeDeg = gr.altitudeAngle * 180.0 / .pi
        let azimuthRad = gr.azimuthAngle(in: self)
        let azimuthDeg = azimuthRad * 180.0 / .pi

        let phase: String
        switch gr.state {
        case .began: phase = "began"
        case .changed: phase = "moved"
        default: phase = "ended"
        }

        metalRenderer?.hoverActive = (phase != "ended")
        metalRenderer?.hoverPoint = pt
        metalRenderer?.hoverZOffset = zOffset
        metalRenderer?.hoverAzimuth = azimuthRad

        delegate?.pencilDidHover(point: pt, zOffset: zOffset, altitudeDeg: altitudeDeg, azimuthDeg: azimuthDeg, phase: phase)
    }

    @objc private func handleTwoFingerTap() {
        delegate?.canvasDidTwoFingerUndo()
    }

    @objc private func handleThreeFingerTap() {
        delegate?.canvasDidThreeFingerRedo()
    }

    // MARK: - 240Hz Coalesced & Predicted Pencil Touches
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let touch = touches.first, touch.type == .pencil else { return }
        let pt = touch.preciseLocation(in: self)
        lastHoverPoint = pt

        if capturesInkStrokes {
            metalRenderer?.strokePoints = [pt]
            metalRenderer?.predictedPoints = []
        } else {
            let normForce = touch.maximumPossibleForce > 0 ? (touch.force / touch.maximumPossibleForce) : 0
            if normForce > 0.35 {
                isDrilling = true
                metalRenderer?.activeForce = normForce
                metalRenderer?.hoverPoint = pt
                delegate?.pencilDidForceDrill(point: pt, normForce: normForce, phase: "began")
            }
        }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let touch = touches.first, touch.type == .pencil else { return }

        if capturesInkStrokes {
            let coalesced = event?.coalescedTouches(for: touch) ?? [touch]
            for c in coalesced {
                metalRenderer?.strokePoints.append(c.preciseLocation(in: self))
            }
            let predicted = event?.predictedTouches(for: touch) ?? []
            metalRenderer?.predictedPoints = predicted.map { $0.preciseLocation(in: self) }
        } else {
            let pt = touch.preciseLocation(in: self)
            let normForce = touch.maximumPossibleForce > 0 ? (touch.force / touch.maximumPossibleForce) : 0
            if isDrilling || normForce > 0.35 {
                isDrilling = true
                metalRenderer?.activeForce = normForce
                metalRenderer?.hoverPoint = pt
                delegate?.pencilDidForceDrill(point: pt, normForce: normForce, phase: "moved")
            }
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let touch = touches.first, touch.type == .pencil else { return }
        if capturesInkStrokes {
            let pts = metalRenderer?.strokePoints ?? []
            metalRenderer?.strokePoints.removeAll(keepingCapacity: true)
            metalRenderer?.predictedPoints.removeAll(keepingCapacity: true)
            metalRenderer?.forceClear()
            delegate?.pencilDidCommitStroke(points: pts)
        } else if isDrilling {
            isDrilling = false
            let pt = touch.preciseLocation(in: self)
            metalRenderer?.activeForce = 0
            delegate?.pencilDidForceDrill(point: pt, normForce: 0, phase: "ended")
        }
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        isDrilling = false
        metalRenderer?.forceClear()
    }

    // MARK: - UIPencilInteractionDelegate (Pencil 2 Double-Tap + Conditional Pencil Pro Squeeze)
    func pencilInteractionDidTap(_ interaction: UIPencilInteraction) {
        delegate?.pencilDidDoubleTap(at: lastHoverPoint)
    }

    @available(iOS 17.5, *)
    func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveSqueeze squeeze: UIPencilInteraction.Squeeze) {
        if squeeze.phase == .ended {
            delegate?.pencilDidDoubleTap(at: lastHoverPoint)
        }
    }
}
