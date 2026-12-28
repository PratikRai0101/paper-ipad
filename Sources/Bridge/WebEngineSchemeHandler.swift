import Foundation
import WebKit

/// Serves the bundled zero-dependency WebEngine/ folder over `paper-app://local/...`
/// so ES Modules (<script type="module">) and WebGL2 work offline with zero CORS blocks on iPadOS.
final class WebEngineSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "paper-app"

    private let webRootURL: URL

    override init() {
        if let bundled = Bundle.main.url(forResource: "WebEngine", withExtension: nil) {
            self.webRootURL = bundled
        } else {
            self.webRootURL = Bundle.main.bundleURL
        }
        super.init()
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url else {
            urlSchemeTask.didFailWithError(URLError(.badURL))
            return
        }

        var relPath = url.path
        if relPath.isEmpty || relPath == "/" {
            relPath = "/index.html"
        }
        if relPath.hasPrefix("/") {
            relPath.removeFirst()
        }

        // Symlinks are resolved on both sides, and the "/" keeps a sibling like "WebEngine-old" from passing as "WebEngine"
        let rootPath = webRootURL.standardizedFileURL.resolvingSymlinksInPath().path
        let fileURL = webRootURL.appendingPathComponent(relPath).standardizedFileURL.resolvingSymlinksInPath()
        let resolvedPath = fileURL.path
        guard resolvedPath == rootPath || resolvedPath.hasPrefix(rootPath + "/"),
              let data = try? Data(contentsOf: fileURL) else {
            let response = HTTPURLResponse(url: url, statusCode: 404, httpVersion: "HTTP/1.1", headerFields: nil)!
            urlSchemeTask.didReceive(response)
            urlSchemeTask.didFinish()
            return
        }

        let mime = Self.mimeType(for: fileURL.pathExtension.lowercased())
        let headers: [String: String] = [
            "Content-Type": mime,
            "Content-Length": "\(data.count)",
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "no-cache"
        ]
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!
        urlSchemeTask.didReceive(response)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}

    private static func mimeType(for ext: String) -> String {
        switch ext {
        case "html": return "text/html; charset=utf-8"
        case "css":  return "text/css; charset=utf-8"
        case "js", "mjs": return "application/javascript; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "svg":  return "image/svg+xml"
        case "png":  return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "webp": return "image/webp"
        case "woff2": return "font/woff2"
        default: return "application/octet-stream"
        }
    }
}
