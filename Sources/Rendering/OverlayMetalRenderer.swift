import Metal
import MetalKit
import QuartzCore
import UIKit

struct OverlayVertex {
    var position: SIMD2<Float>
    var color: SIMD4<Float>
}

/// Weak indirection between `CADisplayLink` and `OverlayMetalRenderer`. `CADisplayLink` strongly retains its
/// target, so a direct `self` target would form a retain cycle `deinit` could never break. The link holds this
/// proxy strongly and the proxy holds the renderer weakly, so the renderer can deallocate; when it does, the
/// proxy invalidates the link on the next tick and both release.
private final class DisplayLinkProxy: NSObject {
    private weak var owner: OverlayMetalRenderer?

    init(owner: OverlayMetalRenderer) {
        self.owner = owner
    }

    @objc func onTick(_ link: CADisplayLink) {
        guard let owner else {
            link.invalidate()
            return
        }
        owner.onTick(link)
    }
}

/// True 120Hz ProMotion Metal overlay sitting transparently above WKWebView.
/// Uses a dynamically grown MTLBuffer (never the 4KB-capped setVertexBytes) so 240Hz
/// Apple Pencil 2 strokes of any length render at locked 8.3ms without crashing.
final class OverlayMetalRenderer: NSObject, MTKViewDelegate {
    private let device: MTLDevice
    private let commandQueue: MTLCommandQueue
    private var pipelineState: MTLRenderPipelineState?
    private var vertexBuffer: MTLBuffer?
    private var vertexBufferCapacity: Int = 0
    private weak var mtkView: MTKView?
    private var displayLink: CADisplayLink?

    // Live native Pencil telemetry (updated at up to 240Hz)
    var hoverPoint: CGPoint = .zero
    var activeForce: CGFloat = 0

    var strokePoints: [CGPoint] = []
    var predictedPoints: [CGPoint] = []

    // Clear one extra frame after hover/stroke ends so no ghost ring remains
    private var needsClearPass: Bool = false

    // Honest native display-link Hz measurement
    private var lastLinkTimestamp: CFTimeInterval = 0
    private var smoothedHz: Double = 120.0
    var onMeasuredHz: ((Double) -> Void)?
    private var frameCounter: Int = 0

    init?(mtkView: MTKView) {
        guard let dev = MTLCreateSystemDefaultDevice(),
              let queue = dev.makeCommandQueue() else {
            return nil
        }
        self.device = dev
        self.commandQueue = queue
        self.mtkView = mtkView
        super.init()

        mtkView.device = dev
        mtkView.isOpaque = false
        mtkView.backgroundColor = .clear
        mtkView.clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
        mtkView.framebufferOnly = true
        mtkView.preferredFramesPerSecond = 120
        mtkView.isPaused = true
        mtkView.enableSetNeedsDisplay = false
        mtkView.isUserInteractionEnabled = false
        mtkView.delegate = self

        ensureVertexBuffer(byteCount: 256 * 1024)
        buildPipeline(mtkView: mtkView)
        startDisplayLink()
    }

    deinit {
        invalidate()
    }

    private func ensureVertexBuffer(byteCount: Int) {
        let needed = max(byteCount, 64 * 1024)
        guard needed > vertexBufferCapacity else { return }
        let allocSize = max(needed * 2, 256 * 1024)
        vertexBuffer = device.makeBuffer(length: allocSize, options: .storageModeShared)
        vertexBufferCapacity = allocSize
    }

    private func buildPipeline(mtkView: MTKView) {
        guard let library = device.makeDefaultLibrary(),
              let vs = library.makeFunction(name: "overlay_vertex"),
              let fs = library.makeFunction(name: "overlay_fragment") else {
            return
        }

        let desc = MTLRenderPipelineDescriptor()
        desc.vertexFunction = vs
        desc.fragmentFunction = fs
        desc.colorAttachments[0].pixelFormat = mtkView.colorPixelFormat
        desc.colorAttachments[0].isBlendingEnabled = true
        desc.colorAttachments[0].sourceRGBBlendFactor = .sourceAlpha
        desc.colorAttachments[0].destinationRGBBlendFactor = .oneMinusSourceAlpha
        desc.colorAttachments[0].sourceAlphaBlendFactor = .one
        desc.colorAttachments[0].destinationAlphaBlendFactor = .oneMinusSourceAlpha

        pipelineState = try? device.makeRenderPipelineState(descriptor: desc)
    }

    private func startDisplayLink() {
        let proxy = DisplayLinkProxy(owner: self)
        let link = CADisplayLink(target: proxy, selector: #selector(DisplayLinkProxy.onTick(_:)))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
        link.add(to: .main, forMode: .common)
        self.displayLink = link
    }

    /// Tears the display link down from `deinit` or any caller. Without this, the strong
    /// `CADisplayLink -> target` reference would keep the renderer (and its Metal pipeline + buffer) alive forever.
    func invalidate() {
        displayLink?.invalidate()
        displayLink = nil
    }

    @objc fileprivate func onTick(_ link: CADisplayLink) {
        if lastLinkTimestamp > 0 {
            let dt = link.timestamp - lastLinkTimestamp
            if dt > 0.002 && dt < 0.25 {
                let instHz = 1.0 / dt
                smoothedHz = smoothedHz * 0.9 + instHz * 0.1
            }
        }
        lastLinkTimestamp = link.timestamp
        frameCounter += 1
        if frameCounter % 30 == 0 {
            onMeasuredHz?(smoothedHz)
        }

        let hasContent = !strokePoints.isEmpty || activeForce > 0.02
        if hasContent {
            needsClearPass = true
            mtkView?.draw()
        } else if needsClearPass {
            needsClearPass = false
            mtkView?.draw()
        }
    }

    func forceClear() {
        strokePoints.removeAll(keepingCapacity: true)
        predictedPoints.removeAll(keepingCapacity: true)
        activeForce = 0
        needsClearPass = false
        mtkView?.draw()
    }

    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {}

    func draw(in view: MTKView) {
        guard let pipelineState,
              let rpd = view.currentRenderPassDescriptor,
              let drawable = view.currentDrawable,
              let cmdBuf = commandQueue.makeCommandBuffer(),
              let enc = cmdBuf.makeRenderCommandEncoder(descriptor: rpd) else {
            return
        }

        let scale = Float(view.contentScaleFactor)
        var vpSize = SIMD2<Float>(Float(view.drawableSize.width), Float(view.drawableSize.height))
        var verts: [OverlayVertex] = []
        verts.reserveCapacity(1024)

        let paperBlue = SIMD4<Float>(0.298, 0.557, 0.937, 0.92)
        let predictedBlue = SIMD4<Float>(0.506, 0.675, 0.925, 0.50)

        // 1. 240Hz Coalesced Pencil Ink Ribbon
        appendRibbon(points: strokePoints, scale: scale, halfWidth: 2.2 * scale, color: paperBlue, into: &verts)
        if let last = strokePoints.last, !predictedPoints.isEmpty {
            appendRibbon(points: [last] + predictedPoints, scale: scale, halfWidth: 1.8 * scale, color: predictedBlue, into: &verts)
        }

        // 2. Force-to-Drill Dual-Ring 120Hz Pressure Halo (crisp Paper Blue inner ring + translucent outer glow)
        if activeForce > 0.05 {
            let cx = Float(hoverPoint.x) * scale
            let cy = Float(hoverPoint.y) * scale
            let outerHalo = SIMD4<Float>(0.298, 0.557, 0.937, 0.22)
            let forceR = Float(16.0 + activeForce * 24.0) * scale
            appendRing(cx: cx, cy: cy, radius: forceR + 3.5 * scale, thickness: 6.0 * scale, color: outerHalo, into: &verts)
            appendRing(cx: cx, cy: cy, radius: forceR, thickness: 2.2 * scale, color: paperBlue, into: &verts)
        }

        if !verts.isEmpty {
            let byteCount = MemoryLayout<OverlayVertex>.stride * verts.count
            ensureVertexBuffer(byteCount: byteCount)
            if let vbuf = vertexBuffer {
                verts.withUnsafeBytes { raw in
                    if let base = raw.baseAddress {
                        vbuf.contents().copyMemory(from: base, byteCount: byteCount)
                    }
                }
                enc.setRenderPipelineState(pipelineState)
                enc.setVertexBuffer(vbuf, offset: 0, index: 0)
                enc.setVertexBytes(&vpSize, length: MemoryLayout<SIMD2<Float>>.stride, index: 1)
                enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: verts.count)
            }
        }

        enc.endEncoding()
        cmdBuf.present(drawable)
        cmdBuf.commit()
    }

    private func appendRibbon(points: [CGPoint], scale: Float, halfWidth: Float, color: SIMD4<Float>, into verts: inout [OverlayVertex]) {
        guard points.count > 1 else { return }
        for i in 0..<(points.count - 1) {
            let p0 = SIMD2<Float>(Float(points[i].x) * scale, Float(points[i].y) * scale)
            let p1 = SIMD2<Float>(Float(points[i + 1].x) * scale, Float(points[i + 1].y) * scale)
            appendSegment(p0: p0, p1: p1, halfWidth: halfWidth, color: color, into: &verts)
        }
    }

    private func appendSegment(p0: SIMD2<Float>, p1: SIMD2<Float>, halfWidth: Float, color: SIMD4<Float>, into verts: inout [OverlayVertex]) {
        let diff = p1 - p0
        let len = simd_length(diff)
        guard len > 0.001 else { return }
        let n = SIMD2<Float>(-diff.y / len, diff.x / len) * halfWidth

        let v0 = OverlayVertex(position: p0 + n, color: color)
        let v1 = OverlayVertex(position: p0 - n, color: color)
        let v2 = OverlayVertex(position: p1 + n, color: color)
        let v3 = OverlayVertex(position: p1 - n, color: color)
        verts.append(contentsOf: [v0, v1, v2, v2, v1, v3])
    }

    private func appendRing(cx: Float, cy: Float, radius: Float, thickness: Float, color: SIMD4<Float>, into verts: inout [OverlayVertex]) {
        let segs = 32
        let rIn = max(0.5, radius - thickness * 0.5)
        let rOut = radius + thickness * 0.5
        for i in 0..<segs {
            let a0 = Float(i) / Float(segs) * Float.pi * 2.0
            let a1 = Float(i + 1) / Float(segs) * Float.pi * 2.0
            let c0 = cos(a0), s0 = sin(a0)
            let c1 = cos(a1), s1 = sin(a1)
            let p0In  = OverlayVertex(position: SIMD2(cx + c0 * rIn,  cy + s0 * rIn),  color: color)
            let p0Out = OverlayVertex(position: SIMD2(cx + c0 * rOut, cy + s0 * rOut), color: color)
            let p1In  = OverlayVertex(position: SIMD2(cx + c1 * rIn,  cy + s1 * rIn),  color: color)
            let p1Out = OverlayVertex(position: SIMD2(cx + c1 * rOut, cy + s1 * rOut), color: color)
            verts.append(contentsOf: [p0In, p0Out, p1Out, p0In, p1Out, p1In])
        }
    }
}
