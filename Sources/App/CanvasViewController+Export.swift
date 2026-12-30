import Foundation
import ImageIO
import PDFKit
import UIKit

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

extension CanvasViewController {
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

    /// Recording runs in real time, so these keep a call well within the server's 120 second limit.
    private static let maxVideoSeconds: Double = 10
    private static let maxTotalVideoSeconds: Double = 60
    /// Larger results are only described, not sent inline.
    private static let maxInlineBytes = 4 * 1024 * 1024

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

    static func multiplier(_ scale: String, size: CGSize) throws -> CGFloat {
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
