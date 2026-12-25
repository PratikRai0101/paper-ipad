import UIKit

protocol PencilOverlayDelegate: AnyObject {
    func pencilDidHover(point: CGPoint, zOffset: CGFloat, altitudeDeg: CGFloat, azimuthDeg: CGFloat, phase: String)
    func pencilDidDoubleTap(at point: CGPoint)
    func pencilDidForceDrill(point: CGPoint, normForce: CGFloat, phase: String)
    func pencilDidCommitStroke(points: [CGPoint])
    func canvasDidTwoFingerPanZoom(dx: CGFloat, dy: CGFloat, scaleFactor: CGFloat, center: CGPoint)
    func canvasDidTwoFingerUndo()
    func canvasDidThreeFingerRedo()
}

/// Captures 240Hz Apple Pencil 2 ink strokes directly onto the 120Hz Metal layer when Sketch/Agent
/// is active, while letting root-level hover, Pencil Double-Tap, and 2-finger pan/pinch work everywhere.
final class PencilOverlayView: UIView {
    weak var delegate: PencilOverlayDelegate?
    weak var metalRenderer: OverlayMetalRenderer?

    /// When true, Apple Pencil contact captures 240Hz ink directly onto Metal;
    /// otherwise Pencil taps pass through to WKWebView.
    var capturesInkStrokes: Bool = false
    var panelsHidden: Bool = false
    /// Screen-coordinate rects of floating canvas controls (thumb rail, selection bar, radial wheel, drawers)
    /// so Pencil taps on them ALWAYS pass straight through to WKWebView even in Sketch/Agent mode.
    var excludedRects: [CGRect] = []

    private var isDrilling: Bool = false

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        isMultipleTouchEnabled = true
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    /// Pass all touches straight to WKWebView unless Sketch/Agent ink mode is active inside the canvas area
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard capturesInkStrokes else { return nil }
        let leftExclusion: CGFloat = panelsHidden ? 48 : 278
        let rightExclusion: CGFloat = panelsHidden ? 0 : 258
        if point.x < leftExclusion || point.x > bounds.width - rightExclusion {
            return nil
        }
        // Never intercept taps over floating controls (Thumb Rail / Wheel, Selection Bar, Popovers, Pills)
        for rect in excludedRects where rect.insetBy(dx: -6, dy: -6).contains(point) {
            return nil
        }
        return self
    }

    // MARK: - 240Hz Coalesced & Predicted Pencil Touches
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let touch = touches.first else { return }
        // Palm-reject non-pencil touches in ink mode
        guard touch.type == .pencil || touch.type == .indirectPointer else { return }
        let pt = touch.preciseLocation(in: self)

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
        guard let touch = touches.first else { return }
        guard touch.type == .pencil || touch.type == .indirectPointer else { return }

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
        guard let touch = touches.first else { return }
        guard touch.type == .pencil || touch.type == .indirectPointer else { return }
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
}

/// Simultaneous root-mounted Apple Pencil 2 pressure recognizer that powers Force-to-Drill
/// directly in Pointer mode without ever blocking normal Pencil taps, hover, or dragging.
final class ForceDrillGestureRecognizer: UIGestureRecognizer {
    var onForceChange: ((_ point: CGPoint, _ normForce: CGFloat, _ phase: String) -> Void)?
    var isAllowedAtPoint: ((_ point: CGPoint) -> Bool)?

    private var activeDrill = false
    private var startPoint: CGPoint = .zero
    private let activationThreshold: CGFloat = 0.42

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
        let pt = touch.preciseLocation(in: v)
        startPoint = pt
        activeDrill = false
        guard isAllowedAtPoint?(pt) ?? true else { return }
        let norm = touch.maximumPossibleForce > 0 ? (touch.force / touch.maximumPossibleForce) : 0
        if norm >= activationThreshold {
            activeDrill = true
            state = .began
            onForceChange?(pt, min(1.0, norm), "began")
        }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesMoved(touches, with: event)
        guard let touch = touches.first, touch.type == .pencil, let v = view else { return }
        let pt = touch.preciseLocation(in: v)
        // If the user started dragging across the canvas, don't trigger Force-to-Drill
        if !activeDrill && hypot(pt.x - startPoint.x, pt.y - startPoint.y) > 16 {
            return
        }
        guard isAllowedAtPoint?(pt) ?? true else { return }
        let norm = touch.maximumPossibleForce > 0 ? (touch.force / touch.maximumPossibleForce) : 0
        if !activeDrill && norm >= activationThreshold {
            activeDrill = true
            state = .began
            onForceChange?(pt, min(1.0, norm), "began")
        } else if activeDrill {
            state = .changed
            onForceChange?(pt, min(1.0, norm), "moved")
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesEnded(touches, with: event)
        if activeDrill, let touch = touches.first, let v = view {
            let pt = touch.preciseLocation(in: v)
            activeDrill = false
            state = .ended
            onForceChange?(pt, 0, "ended")
        }
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesCancelled(touches, with: event)
        if activeDrill {
            activeDrill = false
            state = .cancelled
            onForceChange?(startPoint, 0, "ended")
        }
    }
}
