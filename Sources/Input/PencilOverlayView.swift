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
    var capturesInkStrokes: Bool = false {
        didSet {
            if !capturesInkStrokes && isStrokeActive {
                isStrokeActive = false
                metalRenderer?.strokePoints.removeAll(keepingCapacity: true)
                metalRenderer?.predictedPoints.removeAll(keepingCapacity: true)
                metalRenderer?.forceClear()
            }
        }
    }
    var panelsHidden: Bool = false
    /// Screen-coordinate rects of floating canvas controls (thumb rail, selection bar, radial wheel, drawers)
    /// so Pencil taps on them ALWAYS pass straight through to WKWebView even in Sketch/Agent mode.
    var excludedRects: [CGRect] = []

    private var isStrokeActive: Bool = false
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
            isStrokeActive = true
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
        if isStrokeActive || capturesInkStrokes {
            let shouldCommit = isStrokeActive && capturesInkStrokes
            isStrokeActive = false
            let pts = metalRenderer?.strokePoints ?? []
            metalRenderer?.strokePoints.removeAll(keepingCapacity: true)
            metalRenderer?.predictedPoints.removeAll(keepingCapacity: true)
            metalRenderer?.forceClear()
            if shouldCommit {
                delegate?.pencilDidCommitStroke(points: pts)
            }
        } else if isDrilling {
            isDrilling = false
            let pt = touch.preciseLocation(in: self)
            metalRenderer?.activeForce = 0
            delegate?.pencilDidForceDrill(point: pt, normForce: 0, phase: "ended")
        }
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        isStrokeActive = false
        isDrilling = false
        metalRenderer?.strokePoints.removeAll(keepingCapacity: true)
        metalRenderer?.predictedPoints.removeAll(keepingCapacity: true)
        metalRenderer?.forceClear()
    }
}
