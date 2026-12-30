import AVFoundation
import Foundation
import ImageIO
import PDFKit
import UIKit
import WebKit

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
    private struct CaptureTarget {
        let nodeId: String
        /// In canvas units, so independent of the current zoom.
        var box: CGRect
    }

    struct ExportedFile {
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

    struct ExportJob {
        let nodeId: String
        let format: String
        /// Nil when none was asked for.
        let scale: String?
        /// Nil keeps the images in a PDF as they are.
        var pdfImages: (quality: CGFloat, detailed: Bool)?
        var seconds: Double = 10

        var isVideo: Bool { ["mp4", "webm"].contains(format) }
        var isNative: Bool { isVideo || ["png", "jpg", "avif", "pdf"].contains(format) }
        /// What the WebEngine's export needs to know. Scale defaults to `2x`, matching the WebEngine's own default.
        var settings: [String: Any] { ["format": format, "scale": scale ?? "2x"] }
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
    /// No `nodeIds` means every artboard.
    /// `pageId` captures a page other than the one on screen, without switching to it.
    private func withCapture<T>(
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

    private func writeExport(_ data: Data, baseName: String, format: String, nodeIds: [String], size: CGSize) throws -> ExportedFile {
        guard let url = projectStore.newExportURL(baseName: baseName, fileExtension: format) else {
            throw ToolError("Could not create the exports folder.")
        }
        try data.write(to: url, options: .atomic)
        return ExportedFile(url: url, nodeIds: nodeIds, format: format, size: size, data: data)
    }

    /// One PDF page per node, in the caller's order when `nodeIds` is non-empty; with no node IDs, every artboard sorted top to bottom, then left to right.
    /// Goes through `pageIds` in order, where nil is the page on screen.
    func renderCombinedPDF(nodeIds: [String], pageIds: [String?]) async throws -> (data: Data, nodeIds: [String], size: CGSize) {
        let document = PDFDocument()
        var exported: [CaptureTarget] = []
        for pageId in pageIds {
            exported += try await withCapture(nodeIds: nodeIds, pageId: pageId) { targets, stage in
                let ordered = nodeIds.isEmpty ? targets.sorted { ($0.box.minY, $0.box.minX) < ($1.box.minY, $1.box.minX) } : targets
                for target in ordered {
                    document.insert(try await self.renderPDFPage(of: target.box, stage: stage), at: document.pageCount)
                }
                return ordered
            }
        }
        guard let first = exported.first, let data = document.dataRepresentation() else { throw ToolError("The PDF could not be written.") }
        return (data, exported.map(\.nodeId), first.box.size)
    }

    func exportCombinedPDF(nodeIds: [String], pageIds: [String?], name: String?) async throws -> ExportedFile {
        let baseName = name ?? currentProjectName ?? "Paper"
        let pdf = try await renderCombinedPDF(nodeIds: nodeIds, pageIds: pageIds)
        return try writeExport(pdf.data, baseName: baseName, format: "pdf", nodeIds: pdf.nodeIds, size: pdf.size)
    }

    /// Reads Paper Desktop's `{nodes}`, where `nodes` is `{id: [{format, scale}]}` or "nodes-with-exports-only".
    /// Defaults match the WebEngine's: PNG for an entry of `nodes`, and 2x. Videos are MP4 at 1x.
    func exportJobs(_ args: [String: Any], pageId: String?) async throws -> [ExportJob] {
        let type = Self.string(args, "type")?.lowercased()
        guard type == nil || type == "image" || type == "video" else { throw ToolError("Unknown export type \"\(type ?? "")\". Use \"image\" or \"video\".") }
        let defaultFormat = type == "video" ? "mp4" : "png"
        func jobs(_ nodes: [String: Any]) -> [ExportJob] {
            nodes.sorted { $0.key < $1.key }.flatMap { id, value -> [ExportJob] in
                let settings = (value as? [[String: Any]]) ?? []
                return (settings.isEmpty ? [[:]] : settings).map { Self.exportJob(id, $0, defaultFormat: defaultFormat) }
            }
        }

        let found: [ExportJob]
        if let nodes = args["nodes"] as? [String: Any] {
            found = jobs(nodes)
        } else {
            // "nodes-with-exports-only": only the nodes whose settings match the requested type
            found = jobs(try await nodesWithExports(pageId: pageId)).filter { $0.isVideo == (type == "video") }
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
        let format = (Self.string(settings, "format") ?? defaultFormat).lowercased()
        var job = ExportJob(
            nodeId: nodeId, format: format == "jpeg" ? "jpg" : format,
            scale: (settings["scale"] as? String) ?? (settings["scale"] as? Double).map { "\($0)x" }
        )
        let (quality, resampling) = (Self.string(settings, "pdfQuality"), Self.string(settings, "pdfResampling"))
        if quality != nil || resampling != nil {
            job.pdfImages = (["low": 0.45, "medium": 0.72][quality ?? ""] ?? 0.92, resampling != "basic")
        }
        if let seconds = settings["durationSeconds"] as? Double { job.seconds = max(seconds, 1) }
        return job
    }

    /// Node IDs on a page with their export settings, or every artboard with none when no node has any.
    /// Like the WebEngine's own export, reads `data-export` layers with their `data-export-format` and `data-export-scale`.
    private func nodesWithExports(pageId: String?) async throws -> [String: Any] {
        guard await waitForWebEngine() else { throw ToolError("Canvas not ready. Try again in a moment.") }
        let result = try await callJS("""
        const app = window.__paperApp;
        if (!app) return JSON.stringify({ error: 'Canvas not ready. Try again in a moment.' });
        const id = pageId || app.activePage;
        const page = app.document.getPage(id);
        if (!page || page.divider) return JSON.stringify({ error: `Page not found: ${id}` });
        const copy = document.createElement('template');
        copy.innerHTML = app.pageHtml(id);
        const marked = [...copy.content.querySelectorAll('[data-export][data-node-id]')];
        const found = marked.length ? marked : [...copy.content.querySelectorAll('.paper-artboard[data-node-id]')];
        const settings = ({ dataset: { exportFormat: format, exportScale: scale } }) => (format || scale ? [{ ...(format && { format }), ...(scale && { scale }) }] : []);
        return JSON.stringify({ nodes: Object.fromEntries(found.map((el) => [el.dataset.nodeId, marked.length ? settings(el) : []])) });
        """, ["pageId": pageId ?? ""])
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

    func runExports(_ jobs: [ExportJob], pageId: String?, name: String?) async throws -> [ExportedFile] {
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
    static func merging(_ first: String, _ second: String) -> String {
        let results = [first, second].compactMap(object)
        return toolResult(
            results.flatMap { ($0["content"] as? [[String: Any]]) ?? [] }, isError: results.contains { $0["isError"] as? Bool == true }
        )
    }

    /// Describes every file, and includes the contents of those small enough to send. Videos are only described.
    static func exportResult(_ files: [ExportedFile]) -> String {
        var budget = maxInlineBytes
        var rows: [[String: Any]] = []
        var exports: [[String: Any]] = []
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
            exports.append([
                "nodeId": file.nodeIds.first ?? "",
                "nodeIds": file.nodeIds,
                "filePath": file.url.path,
                "fileName": file.url.lastPathComponent,
                "format": file.format,
                "mimeType": mimeType,
                "width": Int(file.size.width.rounded()),
                "height": Int(file.size.height.rounded()),
                "bytes": file.data.count
            ])
            guard inline else { continue }
            budget -= file.data.count
            let base64 = file.data.base64EncodedString()
            // Few clients can show AVIF as an image, and an unsupported one can fail the whole reply
            contents.append(["pdf", "avif"].contains(file.format)
                ? ["type": "resource", "resource": ["uri": file.url.absoluteString, "mimeType": mimeType, "blob": base64]]
                : ["type": "image", "data": base64, "mimeType": mimeType])
        }
        let summary = json(["ok": true, "savedTo": "Files app > Paper > PaperProjects > _exports", "files": rows, "exports": exports])
        return toolResult([["type": "text", "text": summary]] + contents)
    }
}
