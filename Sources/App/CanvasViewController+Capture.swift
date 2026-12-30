import AVFoundation
import Foundation
import PDFKit
import UIKit
import WebKit

// MARK: - get_fill_image

extension CanvasViewController {
    /// Reads an embedded data URL or downloads a remote image fill so the answer is an image block, as Paper Desktop returns.
    func fillImage(_ args: [String: Any], sessionId: String) async throws -> String {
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
}

// MARK: - Node capture (PNG, JPG, AVIF, PDF, MP4)

extension CanvasViewController {
    struct CaptureTarget {
        let nodeId: String
        /// In canvas units, so independent of the current zoom.
        var box: CGRect
    }
    private static let maxScreenshotSide: CGFloat = 2000
    /// At most 4096 x 4096, or 16 megapixels: 64 MB while drawing. Much more could get the app killed for using too much memory.
    static let maxExportSide: CGFloat = 4096
    private static let videoFrameRate: Double = 15
    private static let maxVideoSide: CGFloat = 1920

    /// Prepares the canvas for a clean capture, runs `body`, then puts the user's view back.
    /// No `nodeIds` means every artboard.
    /// `pageId` captures a page other than the one on screen, without switching to it.
    func withCapture<T>(
        nodeIds: [String], pageId: String? = nil,
        _ body: @escaping ([CaptureTarget], CGSize) async throws -> T
    ) async throws -> T {
        let previous = lastCapture
        let task = Task { @MainActor () throws -> T in
            await previous?.value
            guard await self.waitForWebEngine() else { throw ToolError("Canvas not ready. Try again in a moment.") }
            do {
                let (targets, stage) = try await self.beginCapture(nodeIds: nodeIds, pageId: pageId)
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

    private func beginCapture(nodeIds: [String], pageId: String?) async throws -> ([CaptureTarget], CGSize) {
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
        }
        const boxes = [];
        for (const [id, el] of found) {
          const r = el?.getBoundingClientRect();
          const x = r?.left ?? r?.x, y = r?.top ?? r?.y, w = r?.width ?? r?.w, h = r?.height ?? r?.h;
          if (![x, y, w, h].every(Number.isFinite)) return JSON.stringify({ error: `Node not found on ${otherPage ? `page ${otherPage}` : 'the current page'}: ${id}` });
          if (w <= 0 || h <= 0) return JSON.stringify({ error: `Node has no visible size: ${id}` });
          boxes.push({ id, x: (x - sr.left - m.e) / m.a, y: (y - sr.top - m.f) / m.a, w: w / m.a, h: h / m.a });
        }
        return JSON.stringify({ boxes, stageW: sr.width, stageH: sr.height });
        """, ["nodeIds": nodeIds, "pageId": pageId ?? ""])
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
    func renderImage(of box: CGRect, density: CGFloat, stage: CGSize) async throws -> UIImage {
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

    static func tooLarge(_ pixels: CGSize) -> ToolError {
        let side = Int(maxExportSide)
        return ToolError("The image would be \(String(format: "%.0f x %.0f", pixels.width, pixels.height)) pixels. The limit is \(side) x \(side). Use a smaller scale, or export a PDF.")
    }

    /// Renders one node as a vector page at its real size, whatever zoom was needed to fit it on screen.
    func renderPDFPage(of box: CGRect, stage: CGSize) async throws -> PDFPage {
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

    /// Captures one node as a PNG, optionally cropped to `region` and scaled up to 2x.
    func screenshot(_ args: [String: Any]) async throws -> String {
        guard let nodeId = Self.string(args, "nodeId") else { throw ToolError("Missing nodeId. Nothing was captured.") }
        let region = try Self.region(args)
        let scale = min(max(CGFloat((args["scale"] as? Double) ?? 1), 0.5), 2)
        let (node, image) = try await withCapture(nodeIds: [nodeId]) { targets, stage in
            var box = targets[0].box
            if let region {
                let clipped = region.offsetBy(dx: box.minX, dy: box.minY).intersection(box)
                guard !clipped.isNull, clipped.width >= 1, clipped.height >= 1 else { throw ToolError("The region is outside the node.") }
                box = clipped
            }
            let density = min(scale, Self.maxScreenshotSide / max(box.width, box.height))
            return (targets[0].nodeId, try await self.renderImage(of: box, density: density, stage: stage))
        }
        guard let data = image.pngData() else { throw ToolError("The screenshot could not be encoded.") }
        let mimeType = "image/png"
        let info: [String: Any] = [
            "ok": true, "nodeId": node, "format": "png", "mimeType": mimeType,
            "width": Int(image.size.width), "height": Int(image.size.height), "bytes": data.count
        ]
        var content: [[String: Any]] = [["type": "text", "text": Self.json(info)]]
        content.append(["type": "image", "data": data.base64EncodedString(), "mimeType": mimeType])
        return Self.toolResult(content)
    }

    /// Records a node in real time as H.264, so shaders and animations play as they do on the canvas.
    /// Kept to what fits on screen, since moving the camera between tiles would tear every frame.
    func recordVideo(of box: CGRect, seconds: Double, scale: String?, stage: CGSize, to url: URL) async throws -> CGSize {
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
}
