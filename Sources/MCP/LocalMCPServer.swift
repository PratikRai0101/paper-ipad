import Foundation
import Network
import Security

/// Embedded local HTTP + MCP Streamable HTTP (JSON-RPC 2.0) server running directly on the iPad (port 4318).
///
/// Reliability & Security:
/// - Full HTTP/1.1 framing loop: reads arbitrarily fragmented TCP chunks until full `Content-Length` arrives (up to 4 MB).
/// - Per-session cryptographic Bearer token (`Authorization: Bearer <token>`) required on all state/mutation routes.
/// - Strict `Host` (valid loopback / RFC1918 IPv4 octets only) check, and no browser `Origin` at all outside `/health`, prevent DNS rebinding and CSRF.
/// - One session ID per MCP client (`Mcp-Session-Id`), opened by `initialize` and closed by `DELETE /mcp`.
/// - Tool schemas and behaviour come from `onGetServerConfig` / `onCallTool`. The `paper_*` tools here are only the fallback.
/// - Reports real `NWListener.State` (`.ready` vs `.failed`) and supports automatic restart after iPadOS backgrounding.
final class LocalMCPServer {
    let port: UInt16
    let sessionToken: String
    private var listener: NWListener?
    private let queue = DispatchQueue(label: "com.pratikrai.paperpad.mcp", qos: .userInitiated)
    /// Open MCP sessions. Only touched on `queue`.
    private var activeSessions: Set<String> = []
    /// Shared by clients that call without `initialize` or without sending a session ID.
    private let sharedSessionId = UUID().uuidString.lowercased()
    /// Open event streams, at most one per session. Only touched on `queue`.
    private var eventStreams: [String: NWConnection] = [:]
    /// Kept below `maxConcurrentConnections` so idle streams can never block requests.
    private let maxEventStreams = 16
    private let callbackTimeout: TimeInterval = 120
    private let maxBodyBytes = 4 * 1024 * 1024
    private let maxUnauthBodyBytes = 8 * 1024
    private let maxConcurrentConnections = 32
    private var activeConnections: Int = 0
    private var artboardSeq: Int = 0
    private(set) var isListening: Bool = false

    var onStateChanged: ((_ isLive: Bool, _ endpointURL: String) -> Void)?
    var onWriteHTML: ((_ id: String, _ name: String, _ html: String, _ completion: @escaping (Bool, String) -> Void) -> Void)?
    var onUpdateStyles: ((_ nodeId: String, _ stylesJSON: String, _ completion: @escaping (Bool, String) -> Void) -> Void)?
    var onApplyShader: ((_ nodeId: String, _ shader: String, _ angle: Double, _ tilt: Double, _ completion: @escaping (Bool, String) -> Void) -> Void)?
    var onGetTree: ((_ completion: @escaping (String) -> Void) -> Void)?
    var onGetSelection: ((_ completion: @escaping (String) -> Void) -> Void)?

    /// Asks for `{"instructions":"...","tools":[...]}`. Anything else (such as "") falls back to the built-in `paper_*` tools.
    var onGetServerConfig: ((_ completion: @escaping (String) -> Void) -> Void)?
    /// Runs a tool and expects an MCP tool result, `{"content":[...],"isError":false}`. Called on the main queue.
    var onCallTool: ((_ sessionId: String, _ name: String, _ argsJSON: String, _ completion: @escaping (String) -> Void) -> Void)?
    var onRemoveSession: ((_ sessionId: String) -> Void)?

    init(port: UInt16 = 4318) {
        self.port = port
        self.sessionToken = Self.generateToken()
    }

    private static func generateToken() -> String {
        var bytes = [UInt8](repeating: 0, count: 6)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return "paper_" + bytes.map { String(format: "%02x", $0) }.joined()
    }

    var currentEndpointURL: String {
        let ip = Self.localWiFiIPAddress() ?? "127.0.0.1"
        return "http://\(ip):\(port)/mcp"
    }

    @discardableResult
    func start() -> String {
        stop()
        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true
        let endpoint = currentEndpointURL

        guard let nwPort = NWEndpoint.Port(rawValue: port),
              let listener = try? NWListener(using: params, on: nwPort) else {
            isListening = false
            DispatchQueue.main.async { self.onStateChanged?(false, endpoint) }
            return endpoint
        }

        self.listener = listener
        listener.stateUpdateHandler = { [weak self, weak listener] state in
            guard let self, let listener, self.listener === listener else { return }
            switch state {
            case .ready:
                self.isListening = true
                let liveURL = self.currentEndpointURL
                DispatchQueue.main.async { self.onStateChanged?(true, liveURL) }
            case .waiting, .failed, .cancelled:
                self.isListening = false
                let url = self.currentEndpointURL
                DispatchQueue.main.async { self.onStateChanged?(false, url) }
            default:
                break
            }
        }
        listener.newConnectionHandler = { [weak self] conn in
            self?.handle(connection: conn)
        }
        listener.start(queue: queue)
        return endpoint
    }

    func restartIfNeeded() {
        if !isListening || listener == nil {
            _ = start()
        }
    }

    func stop() {
        listener?.cancel()
        listener = nil
        isListening = false
        // Sessions stay valid, so clients can carry on after iPadOS suspends and resumes the app
        queue.async {
            let open = self.eventStreams.values
            self.eventStreams = [:]
            open.forEach { $0.cancel() }
        }
    }

    /// MCP versions this server follows, newest first.
    private static let protocolVersions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]
    private static let legacyToolNames = ["paper_get_tree", "paper_get_selection", "paper_write_html", "paper_update_styles", "paper_apply_shader"]

    private func sendJSON(_ connection: NWConnection, status: String = "200 OK", sessionId: String? = nil, extraHeaders: [String] = [], body: String) {
        let bodyData = Data(body.utf8)
        let headers = ([
            "HTTP/1.1 \(status)",
            "Content-Type: application/json",
            "Content-Length: \(bodyData.count)",
            "Connection: close"
        ] + (sessionId.map { ["Mcp-Session-Id: \($0)"] } ?? []) + extraHeaders).joined(separator: "\r\n") + "\r\n\r\n"
        var packet = Data(headers.utf8)
        packet.append(bodyData)
        connection.send(content: packet, completion: .contentProcessed { _ in
            connection.cancel()
        })
    }

    private func encodeJSON(_ obj: Any) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: obj, options: [.withoutEscapingSlashes]),
              let str = String(data: data, encoding: .utf8) else {
            return "{}"
        }
        return str
    }

    private func parseHeaders(from headerBlock: String) -> [String: String] {
        var map: [String: String] = [:]
        for line in headerBlock.components(separatedBy: "\r\n").dropFirst() {
            if let colon = line.firstIndex(of: ":") {
                let k = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
                let v = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
                map[k] = v
            }
        }
        return map
    }

    /// The media types in `Accept`, without those refused with `q=0`. No header means anything is accepted.
    private static func acceptedTypes(_ headers: [String: String]) -> Set<String> {
        guard let accept = headers["accept"], !accept.isEmpty else { return ["*/*"] }
        return Set(accept.lowercased().split(separator: ",").compactMap { range -> String? in
            let parts = range.split(separator: ";").map { $0.trimmingCharacters(in: .whitespaces) }
            let refused = parts.dropFirst().contains { $0.hasPrefix("q=") && Double($0.dropFirst(2)) == 0 }
            return refused ? nil : parts.first
        })
    }

    private static let needsEventStreamBody = #"{"ok":false,"error":"GET /mcp returns an event stream. Send Accept: text/event-stream"}"#

    private static func acceptsEventStream(_ headers: [String: String]) -> Bool {
        !acceptedTypes(headers).isDisjoint(with: ["text/event-stream", "text/*", "*/*"])
    }

    /// Strict loopback / RFC1918 IPv4 & bracketed IPv6 loopback host validation — rejects DNS-rebinding hostnames like `10.evil.com`.
    private static func isStrictLocalOrPrivateHost(_ rawHost: String) -> Bool {
        let trimmed = rawHost.trimmingCharacters(in: .whitespaces).lowercased()
        let bare: String
        if trimmed.hasPrefix("[") {
            if let close = trimmed.firstIndex(of: "]") {
                bare = String(trimmed[trimmed.index(after: trimmed.startIndex)..<close])
            } else {
                return false
            }
        } else {
            bare = trimmed.components(separatedBy: ":").first ?? ""
        }
        if bare == "localhost" || bare == "127.0.0.1" || bare == "::1" {
            return true
        }
        let parts = bare.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return false }
        let octets = parts.compactMap { Int($0) }
        guard octets.count == 4, octets.allSatisfy({ (0...255).contains($0) }) else { return false }
        if octets[0] == 10 { return true }
        if octets[0] == 172 && (16...31).contains(octets[1]) { return true }
        if octets[0] == 192 && octets[1] == 168 { return true }
        return false
    }

    /// Rejects loopback, LAN/RFC1918, link-local, CGNAT, and mDNS hosts so remote image fills cannot hit local services.
    static func isPublicRemoteImageURL(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let rawHost = url.host?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
              !rawHost.isEmpty else {
            return false
        }
        let host = rawHost.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        if host == "localhost" || host.hasSuffix(".localhost") || host.hasSuffix(".local") || host.hasSuffix(".internal") {
            return false
        }
        if host == "::1" || host == "::" || host == "0:0:0:0:0:0:0:1" || host == "0:0:0:0:0:0:0:0" {
            return false
        }
        if host.contains(":") {
            // Reject IPv6 ULA (fc00::/7), link-local (fe80::/10), and IPv4-mapped (::ffff:...)
            if host.hasPrefix("fc") || host.hasPrefix("fd") || host.hasPrefix("fe8") || host.hasPrefix("fe9")
                || host.hasPrefix("fea") || host.hasPrefix("feb") || host.hasPrefix("::ffff:") {
                return false
            }
            return true
        }
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        if parts.count == 4, let octets = Optional(parts.compactMap { Int($0) }),
           octets.count == 4, octets.allSatisfy({ (0...255).contains($0) }) {
            let (a, b) = (octets[0], octets[1])
            if a == 0 || a == 10 || a == 127 { return false }
            if a == 100 && (64...127).contains(b) { return false } // CGNAT
            if a == 169 && b == 254 { return false } // link-local / cloud metadata
            if a == 172 && (16...31).contains(b) { return false }
            if a == 192 && b == 168 { return false }
            if a >= 224 { return false } // multicast / reserved
            return true
        }
        return true
    }

    /// Strict Host & Origin validation — rejects `http://localhost.evil.com` and `10.evil.com`.
    private func isAllowedHostAndOrigin(headers: [String: String]) -> Bool {
        if let origin = headers["origin"], !origin.isEmpty {
            guard let url = URL(string: origin),
                  let scheme = url.scheme?.lowercased() else {
                return false
            }
            if scheme == "paper-app" {
                // Bundled WKWebView origin allowed
            } else if scheme == "http" || scheme == "https" {
                guard let host = url.host?.lowercased(),
                      host == "127.0.0.1" || host == "localhost" else {
                    return false
                }
            } else {
                return false
            }
        }
        if let host = headers["host"], !host.isEmpty {
            if !Self.isStrictLocalOrPrivateHost(host) {
                return false
            }
        }
        return true
    }

    private func isAuthorized(headers: [String: String]) -> Bool {
        guard let auth = headers["authorization"] else { return false }
        return auth == "Bearer \(sessionToken)"
    }

    /// Reads arbitrarily fragmented TCP chunks with connection cap, 15s idle timeout, and pre-auth body limits.
    private func handle(connection: NWConnection) {
        if activeConnections >= maxConcurrentConnections {
            connection.cancel()
            return
        }
        activeConnections += 1
        var released = false
        let release = { [weak self] in
            guard !released else { return }
            released = true
            self?.activeConnections = max(0, (self?.activeConnections ?? 1) - 1)
        }
        connection.stateUpdateHandler = { state in
            switch state {
            case .cancelled, .failed:
                release()
            default:
                break
            }
        }
        let timeoutItem = DispatchWorkItem { [weak connection] in
            connection?.cancel()
            release()
        }
        queue.asyncAfter(deadline: .now() + 15.0, execute: timeoutItem)
        connection.start(queue: queue)
        receiveNextChunk(connection: connection, buffer: Data(), timeoutItem: timeoutItem)
    }

    private func receiveNextChunk(connection: NWConnection, buffer: Data, timeoutItem: DispatchWorkItem) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { [weak self] data, _, isComplete, error in
            guard let self else {
                timeoutItem.cancel()
                connection.cancel()
                return
            }
            var acc = buffer
            if let data, !data.isEmpty {
                acc.append(data)
            }
            if acc.count > self.maxBodyBytes + 32_768 {
                timeoutItem.cancel()
                self.sendJSON(connection, status: "413 Payload Too Large", body: #"{"ok":false,"error":"Request exceeds 4 MB limit"}"#)
                return
            }

            let sep = Data("\r\n\r\n".utf8)
            if let sepRange = acc.range(of: sep) {
                let headerData = acc[..<sepRange.lowerBound]
                let bodyData = acc[sepRange.upperBound...]
                guard let headerStr = String(data: headerData, encoding: .utf8) else {
                    timeoutItem.cancel()
                    self.sendJSON(connection, status: "400 Bad Request", body: #"{"ok":false,"error":"Malformed HTTP headers"}"#)
                    return
                }
                let headers = self.parseHeaders(from: headerStr)
                let expectedLen = max(0, Int(headers["content-length"] ?? "0") ?? 0)
                // Enforce strict body cap before buffering unauthenticated payloads (prevents LAN memory exhaustion)
                let maxAllowed = self.isAuthorized(headers: headers) ? self.maxBodyBytes : self.maxUnauthBodyBytes
                if expectedLen > maxAllowed || bodyData.count > maxAllowed {
                    timeoutItem.cancel()
                    let status = self.isAuthorized(headers: headers) ? "413 Payload Too Large" : "401 Unauthorized"
                    self.sendJSON(connection, status: status, body: #"{"ok":false,"error":"Unauthorized or payload exceeds limit"}"#)
                    return
                }
                if bodyData.count >= expectedLen {
                    timeoutItem.cancel()
                    let exactBody = expectedLen > 0 ? Data(bodyData.prefix(expectedLen)) : Data(bodyData)
                    self.dispatchHTTPRequest(headerStr: headerStr, headers: headers, bodyData: exactBody, connection: connection)
                    return
                }
                if isComplete || error != nil {
                    timeoutItem.cancel()
                    self.sendJSON(connection, status: "400 Bad Request", body: #"{"ok":false,"error":"Truncated HTTP body"}"#)
                    return
                }
            } else if acc.count > 32_768 {
                timeoutItem.cancel()
                self.sendJSON(connection, status: "431 Request Header Fields Too Large", body: #"{"ok":false,"error":"Headers too large"}"#)
                return
            } else if isComplete || error != nil {
                timeoutItem.cancel()
                connection.cancel()
                return
            }

            self.receiveNextChunk(connection: connection, buffer: acc, timeoutItem: timeoutItem)
        }
    }

    private func dispatchHTTPRequest(headerStr: String, headers: [String: String], bodyData: Data, connection: NWConnection) {
        guard isAllowedHostAndOrigin(headers: headers) else {
            sendJSON(connection, status: "403 Forbidden", body: #"{"ok":false,"error":"Disallowed Host or Origin header"}"#)
            return
        }

        let requestLine = headerStr.components(separatedBy: "\r\n").first ?? ""
        let parts = requestLine.split(separator: " ")
        guard parts.count >= 2 else {
            sendJSON(connection, status: "400 Bad Request", body: #"{"ok":false,"error":"Malformed request line"}"#)
            return
        }
        let method = String(parts[0]).uppercased()
        let rawTarget = String(parts[1])
        let path = rawTarget.split(separator: "?", maxSplits: 1).first.map(String.init) ?? rawTarget

        // MCP clients aren't web pages. Browsers send Origin (and preflight with OPTIONS), so everything but GET /health refuses an Origin,
        // and no path answers a preflight.
        if method == "OPTIONS" || (path != "/health" && headers["origin"] != nil) {
            sendJSON(connection, status: "403 Forbidden", body: #"{"ok":false,"error":"Browser requests are not allowed"}"#)
            return
        }

        if method == "GET" && path == "/health" {
            sendJSON(connection, body: encodeJSON(withLegacyToolNames([
                "status": "ok", "app": "Paper for iPad", "mcp": "ready", "auth": "bearer", "protocol": "jsonrpc-2.0", "port": Int(port)
            ])))
            return
        }

        let isMCPPath = path == "/mcp" || path == "/mcp/"
        let sessionHeader = headers["mcp-session-id"].flatMap { $0.isEmpty ? nil : $0 }

        // GET only ever opens an event stream, and a stream belongs to a session
        if method == "GET" && isMCPPath && sessionHeader == nil {
            guard Self.acceptsEventStream(headers) else {
                sendJSON(connection, status: "406 Not Acceptable", body: Self.needsEventStreamBody)
                return
            }
            sendJSON(connection, status: "405 Method Not Allowed", extraHeaders: ["Allow: POST, DELETE"], body: #"{"ok":false,"error":"An event stream needs an Mcp-Session-Id. Send initialize with POST first"}"#)
            return
        }

        // Require Bearer token for all state-reading and mutating endpoints
        guard isAuthorized(headers: headers) else {
            sendJSON(connection, status: "401 Unauthorized", body: #"{"ok":false,"error":"Missing or invalid Authorization: Bearer <token>. Copy the session token from MCP live inside Paper for iPad."}"#)
            return
        }

        if method == "GET" && isMCPPath, let sessionHeader {
            openEventStream(sessionId: sessionHeader, headers: headers, connection: connection)
            return
        }

        if method == "DELETE" && isMCPPath {
            closeSession(sessionHeader, connection: connection)
            return
        }

        if method == "POST" && (isMCPPath || path == "/") {
            handleMCPPost(bodyData: bodyData, sessionHeader: sessionHeader, connection: connection)
            return
        }

        if method == "GET" && path == "/mcp/tree" {
            guard let onGetTree = self.onGetTree else {
                sendJSON(connection, body: #"{"ok":true,"nodes":[]}"#)
                return
            }
            DispatchQueue.main.async {
                onGetTree { treeJSON in
                    self.sendJSON(connection, body: treeJSON)
                }
            }
            return
        }

        if method == "GET" && path == "/mcp/selection" {
            guard let onGetSelection = self.onGetSelection else {
                sendJSON(connection, body: #"{"ok":true,"selected":null}"#)
                return
            }
            DispatchQueue.main.async {
                onGetSelection { selJSON in
                    self.sendJSON(connection, body: selJSON)
                }
            }
            return
        }

        guard method == "POST",
              let json = try? JSONSerialization.jsonObject(with: bodyData) as? [String: Any] else {
            sendJSON(connection, status: "400 Bad Request", body: #"{"ok":false,"error":"Invalid JSON body"}"#)
            return
        }

        if path == "/mcp/write_html" {
            guard let html = json["html"] as? String else {
                sendJSON(connection, status: "400 Bad Request", body: #"{"ok":false,"error":"Missing html"}"#)
                return
            }
            guard let onWriteHTML = self.onWriteHTML else {
                sendJSON(connection, status: "503 Service Unavailable", body: #"{"ok":false,"error":"Canvas not ready"}"#)
                return
            }
            artboardSeq += 1
            let id = (json["id"] as? String).flatMap { $0.isEmpty ? nil : $0 }
                ?? "mcp-\(Int(Date().timeIntervalSince1970))-\(artboardSeq)"
            let name = (json["name"] as? String) ?? "MCP Artboard"
            DispatchQueue.main.async {
                onWriteHTML(id, name, html) { ok, msg in
                    if ok {
                        self.sendJSON(connection, body: self.encodeJSON(["ok": true, "action": "write_html", "id": id]))
                    } else {
                        self.sendJSON(connection, status: "503 Service Unavailable", body: self.encodeJSON(["ok": false, "error": msg]))
                    }
                }
            }
            return
        }

        if path == "/mcp/update_styles" {
            guard let nodeId = json["nodeId"] as? String, !nodeId.isEmpty,
                  let styles = json["styles"] as? [String: Any],
                  let stylesData = try? JSONSerialization.data(withJSONObject: styles),
                  let stylesJSON = String(data: stylesData, encoding: .utf8) else {
                sendJSON(connection, status: "400 Bad Request", body: #"{"ok":false,"error":"Expected {nodeId, styles}"}"#)
                return
            }
            guard let onUpdateStyles = self.onUpdateStyles else {
                sendJSON(connection, status: "503 Service Unavailable", body: #"{"ok":false,"error":"Canvas not ready"}"#)
                return
            }
            DispatchQueue.main.async {
                onUpdateStyles(nodeId, stylesJSON) { ok, msg in
                    if ok {
                        self.sendJSON(connection, body: self.encodeJSON(["ok": true, "action": "update_styles", "nodeId": nodeId]))
                    } else {
                        self.sendJSON(connection, status: "404 Not Found", body: self.encodeJSON(["ok": false, "error": msg]))
                    }
                }
            }
            return
        }

        if path == "/mcp/apply_shader" {
            guard let nodeId = json["nodeId"] as? String, !nodeId.isEmpty,
                  let shader = json["shader"] as? String else {
                sendJSON(connection, status: "400 Bad Request", body: #"{"ok":false,"error":"Expected {nodeId, shader, angle?, tilt?}"}"#)
                return
            }
            let angle = (json["angle"] as? Double) ?? 132.0
            let tilt = (json["tilt"] as? Double) ?? 58.0
            guard let onApplyShader = self.onApplyShader else {
                sendJSON(connection, status: "503 Service Unavailable", body: #"{"ok":false,"error":"Canvas not ready"}"#)
                return
            }
            DispatchQueue.main.async {
                onApplyShader(nodeId, shader, angle, tilt) { ok, msg in
                    if ok {
                        self.sendJSON(connection, body: self.encodeJSON(["ok": true, "action": "apply_shader", "nodeId": nodeId, "shader": shader]))
                    } else {
                        self.sendJSON(connection, status: "404 Not Found", body: self.encodeJSON(["ok": false, "error": msg]))
                    }
                }
            }
            return
        }

        sendJSON(connection, status: "404 Not Found", body: #"{"ok":false,"endpoints":["GET /health","POST /mcp","GET /mcp","DELETE /mcp","GET /mcp/tree","GET /mcp/selection","POST /mcp/write_html","POST /mcp/update_styles","POST /mcp/apply_shader"]}"#)
    }

    /// Names are only advertised while the built-in tools are the ones served.
    private func withLegacyToolNames(_ info: [String: Any]) -> [String: Any] {
        guard onGetServerConfig == nil else { return info }
        return info.merging(["tools": Self.legacyToolNames]) { current, _ in current }
    }

    // MARK: - Sessions

    private func openEventStream(sessionId: String, headers: [String: String], connection: NWConnection) {
        guard activeSessions.contains(sessionId) else {
            sendJSON(connection, status: "404 Not Found", body: #"{"ok":false,"error":"Unknown Mcp-Session-Id. Send initialize again"}"#)
            return
        }
        guard Self.acceptsEventStream(headers) else {
            sendJSON(connection, status: "406 Not Acceptable", sessionId: sessionId, body: Self.needsEventStreamBody)
            return
        }
        let replaced = eventStreams.removeValue(forKey: sessionId)
        replaced?.cancel()
        guard eventStreams.count < maxEventStreams else {
            sendJSON(connection, status: "503 Service Unavailable", sessionId: sessionId, body: #"{"ok":false,"error":"Too many open event streams"}"#)
            return
        }
        eventStreams[sessionId] = connection
        let head = [
            "HTTP/1.1 200 OK",
            "Content-Type: text/event-stream",
            "Cache-Control: no-cache",
            "Mcp-Session-Id: \(sessionId)",
            "Connection: keep-alive"
        ].joined(separator: "\r\n") + "\r\n\r\n"
        writeToStream(head + ": connected\n\n", sessionId: sessionId, connection: connection)
        keepStreamAlive(sessionId: sessionId, connection: connection)
        watchForStreamClose(sessionId: sessionId, connection: connection)
    }

    private func writeToStream(_ text: String, sessionId: String, connection: NWConnection) {
        connection.send(content: Data(text.utf8), completion: .contentProcessed { [weak self] error in
            if error != nil { self?.endStream(sessionId: sessionId, connection: connection) }
        })
    }

    private func keepStreamAlive(sessionId: String, connection: NWConnection) {
        queue.asyncAfter(deadline: .now() + 15) { [weak self, weak connection] in
            guard let self, let connection, self.eventStreams[sessionId] === connection else { return }
            self.writeToStream(": ping\n\n", sessionId: sessionId, connection: connection)
            self.keepStreamAlive(sessionId: sessionId, connection: connection)
        }
    }

    /// Nothing more is expected from the client. Reading is how a disconnect is noticed.
    private func watchForStreamClose(sessionId: String, connection: NWConnection) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 1024) { [weak self] _, _, isComplete, error in
            guard let self, !isComplete, error == nil else {
                self?.endStream(sessionId: sessionId, connection: connection)
                connection.cancel()
                return
            }
            self.watchForStreamClose(sessionId: sessionId, connection: connection)
        }
    }

    private func endStream(sessionId: String, connection: NWConnection) {
        if eventStreams[sessionId] === connection { eventStreams[sessionId] = nil }
        connection.cancel()
    }

    private func closeSession(_ sessionId: String?, connection: NWConnection) {
        guard let sessionId else {
            sendJSON(connection, status: "400 Bad Request", body: #"{"ok":false,"error":"Missing Mcp-Session-Id header"}"#)
            return
        }
        guard activeSessions.remove(sessionId) != nil else {
            sendJSON(connection, status: "404 Not Found", body: #"{"ok":false,"error":"Unknown Mcp-Session-Id"}"#)
            return
        }
        eventStreams.removeValue(forKey: sessionId)?.cancel()
        DispatchQueue.main.async { self.onRemoveSession?(sessionId) }
        sendJSON(connection, status: "202 Accepted", body: "{}")
    }

    // MARK: - Universal MCP JSON-RPC 2.0 (Streamable HTTP)

    private func handleMCPPost(bodyData: Data, sessionHeader: String?, connection: NWConnection) {
        let parsed = try? JSONSerialization.jsonObject(with: bodyData)
        let batch = parsed as? [[String: Any]]
        guard let messages = batch ?? (parsed as? [String: Any]).map({ [$0] }), !messages.isEmpty else {
            sendJSON(connection, status: "400 Bad Request", body: #"{"ok":false,"error":"Invalid JSON body"}"#)
            return
        }

        let sessionId: String
        if messages.contains(where: { $0["method"] as? String == "initialize" }) {
            guard batch == nil else {
                sendJSON(connection, status: "400 Bad Request", body: #"{"ok":false,"error":"initialize can't be part of a batch"}"#)
                return
            }
            // IDs are always issued here: a client can keep an open session but can't choose a new ID itself
            sessionId = sessionHeader.flatMap { activeSessions.contains($0) ? $0 : nil } ?? UUID().uuidString.lowercased()
            activeSessions.insert(sessionId)
        } else if let sessionHeader {
            guard activeSessions.contains(sessionHeader) else {
                // Per the MCP spec, 404 tells the client to start over with initialize
                sendJSON(connection, status: "404 Not Found", body: #"{"ok":false,"error":"Unknown Mcp-Session-Id. Send initialize again"}"#)
                return
            }
            sessionId = sessionHeader
        } else {
            sessionId = sharedSessionId
            activeSessions.insert(sessionId)
        }

        var responses = [[String: Any]?](repeating: nil, count: messages.count)
        var remaining = messages.count
        for (i, message) in messages.enumerated() {
            handleMessage(message, sessionId: sessionId) { response in
                responses[i] = response
                remaining -= 1
                guard remaining == 0 else { return }
                let answers = responses.compactMap { $0 }
                if answers.isEmpty {
                    self.sendJSON(connection, status: "202 Accepted", sessionId: sessionId, body: "{}")
                } else {
                    self.sendJSON(connection, sessionId: sessionId, body: self.encodeJSON(batch == nil ? answers[0] : answers))
                }
            }
        }
    }

    /// Calls `reply` exactly once on `queue`, with nil when the message must not be answered.
    private func handleMessage(_ message: [String: Any], sessionId: String, reply: @escaping ([String: Any]?) -> Void) {
        let method = message["method"] as? String
        // Notifications (no `id`) and responses sent by the client never get an answer
        let isResponse = method == nil && (message["result"] != nil || message["error"] != nil)
        guard let id = message["id"], !isResponse, method?.hasPrefix("notifications/") != true else {
            reply(nil)
            return
        }
        let succeed = { (result: [String: Any]) in reply(["jsonrpc": "2.0", "id": id, "result": result]) }
        let fail = { (code: Int, text: String) in reply(["jsonrpc": "2.0", "id": id, "error": ["code": code, "message": text]]) }
        let params = (message["params"] as? [String: Any]) ?? [:]

        switch method {
        case "initialize":
            let asked = params["protocolVersion"] as? String ?? ""
            getServerConfig { config in
                var result: [String: Any] = [
                    "protocolVersion": Self.protocolVersions.contains(asked) ? asked : Self.protocolVersions[0],
                    "capabilities": ["tools": [String: Any]()],
                    "serverInfo": ["name": "paper-for-ipad", "version": "1.0.0"]
                ]
                if let instructions = config?["instructions"] as? String, !instructions.isEmpty {
                    result["instructions"] = instructions
                }
                succeed(result)
            }
        case "ping":
            succeed([:])
        case "tools/list":
            getServerConfig { config in
                succeed(["tools": config?["tools"] as? [[String: Any]] ?? Self.legacyTools])
            }
        case "tools/call":
            guard let name = params["name"] as? String, !name.isEmpty else {
                fail(-32602, "Missing tool name")
                return
            }
            let args = (params["arguments"] as? [String: Any]) ?? [:]
            if let onCallTool {
                let argsJSON = encodeJSON(args)
                awaitCallback({ done in onCallTool(sessionId, name, argsJSON, done) }, then: { json in
                    succeed(json.map(Self.toolResult) ?? Self.textResult("\(name) timed out on the iPad.", isError: true))
                })
            } else {
                awaitCallback({ done in
                    if !self.callLegacyTool(name, args: args, completion: done) { done("") }
                }, then: { json in
                    if json == "" { fail(-32601, "Unknown tool: \(name)") } else {
                        succeed(json.map(Self.toolResult) ?? Self.textResult("\(name) timed out on the iPad.", isError: true))
                    }
                })
            }
        case let method?:
            fail(-32601, "Method not found: \(method)")
        case nil:
            fail(-32600, "Invalid request: missing method")
        }
    }

    /// Runs `work` on the main queue and passes its first answer to `then` on `queue`, or nil if none comes in time.
    private func awaitCallback(_ work: @escaping (_ done: @escaping (String) -> Void) -> Void, then: @escaping (String?) -> Void) {
        var finished = false
        let finish = { (value: String?) in
            self.queue.async {
                guard !finished else { return }
                finished = true
                then(value)
            }
        }
        queue.asyncAfter(deadline: .now() + callbackTimeout) { finish(nil) }
        DispatchQueue.main.async { work { finish($0) } }
    }

    private func getServerConfig(_ completion: @escaping ([String: Any]?) -> Void) {
        guard let onGetServerConfig else {
            completion(nil)
            return
        }
        awaitCallback(onGetServerConfig) { json in
            completion(json.flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] })
        }
    }

    private static func textResult(_ text: String, isError: Bool = false) -> [String: Any] {
        let content: [[String: Any]] = [["type": "text", "text": text]]
        return isError ? ["isError": true, "content": content] : ["content": content]
    }

    /// Passes a real tool result through unchanged and wraps anything else as text.
    private static func toolResult(from json: String) -> [String: Any] {
        if let parsed = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any], parsed["content"] is [Any] {
            return parsed
        }
        return textResult(json)
    }

    // MARK: - Built-in fallback tools

    private static let legacyTools: [[String: Any]] =
        [
            [
                "name": "paper_get_tree",
                "description": "Inspect the live DOM layers, artboards, components, and shaders on Paper for iPad.",
                "inputSchema": ["type": "object", "properties": [:]]
            ],
            [
                "name": "paper_get_selection",
                "description": "Inspect the exact element currently selected, force-drilled, or hovered by Apple Pencil 2 on Paper for iPad, including computed CSS styles and live 3D Pencil telemetry.",
                "inputSchema": ["type": "object", "properties": [:]]
            ],
            [
                "name": "paper_write_html",
                "description": "Create or update a sanitized HTML/CSS Flexbox artboard live on the iPad Pro canvas.",
                "inputSchema": [
                    "type": "object",
                    "required": ["name", "html"],
                    "properties": [
                        "id": ["type": "string"],
                        "name": ["type": "string"],
                        "html": ["type": "string"]
                    ]
                ]
            ],
            [
                "name": "paper_update_styles",
                "description": "Mutate inline CSS styles (padding, gap, backgroundColor, borderRadius, etc.) on an explicit nodeId.",
                "inputSchema": [
                    "type": "object",
                    "required": ["nodeId", "styles"],
                    "properties": [
                        "nodeId": ["type": "string"],
                        "styles": ["type": "object"]
                    ]
                ]
            ],
            [
                "name": "paper_apply_shader",
                "description": "Attach a live zero-dependency WebGL2 Paper shader (fluted-glass, liquid-metal, mesh-gradient, halftone-dither, grain-gradient, halftone-cmyk, god-rays, paper-texture) to an explicit nodeId.",
                "inputSchema": [
                    "type": "object",
                    "required": ["nodeId", "shader"],
                    "properties": [
                        "nodeId": ["type": "string"],
                        "shader": ["type": "string"],
                        "angle": ["type": "number"],
                        "tilt": ["type": "number"]
                    ]
                ]
            ]
        ]

    /// Runs one of the built-in `paper_*` tools through its own callback and completes with a tool result.
    /// Returns false, without completing, when `name` isn't one of them. Call on the main queue.
    func callLegacyTool(_ name: String, args: [String: Any], completion: @escaping (String) -> Void) -> Bool {
        let finish = { (text: String, isError: Bool) in completion(self.encodeJSON(Self.textResult(text, isError: isError))) }
        let nodeId = (args["nodeId"] as? String) ?? ""

        switch name {
        case "paper_get_tree":
            guard let onGetTree else { finish(#"{"ok":true,"nodes":[]}"#, false); break }
            onGetTree { finish($0, false) }
        case "paper_get_selection":
            guard let onGetSelection else { finish(#"{"ok":true,"selected":null}"#, false); break }
            onGetSelection { finish($0, false) }
        case "paper_write_html":
            guard let onWriteHTML else { finish("Canvas not ready.", true); break }
            let artId = (args["id"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "mcp-\(UUID().uuidString.lowercased().prefix(8))"
            let title = (args["name"] as? String) ?? "MCP Artboard"
            onWriteHTML(artId, title, (args["html"] as? String) ?? "<div>Empty</div>") { ok, msg in
                finish(ok ? "Rendered sanitized artboard '\(title)' (\(artId)) live on Paper for iPad." : msg, !ok)
            }
        case "paper_update_styles":
            guard !nodeId.isEmpty, let onUpdateStyles else { finish("Missing nodeId or canvas unavailable.", true); break }
            onUpdateStyles(nodeId, encodeJSON((args["styles"] as? [String: Any]) ?? [:])) { ok, msg in
                finish(ok ? "Updated styles on \(nodeId) live on Paper for iPad." : msg, !ok)
            }
        case "paper_apply_shader":
            guard !nodeId.isEmpty, let onApplyShader else { finish("Missing nodeId or canvas unavailable.", true); break }
            let shader = (args["shader"] as? String) ?? "fluted-glass"
            onApplyShader(nodeId, shader, (args["angle"] as? Double) ?? 132.0, (args["tilt"] as? Double) ?? 58.0) { ok, msg in
                finish(ok ? "Applied live WebGL2 shader '\(shader)' to \(nodeId) on Paper for iPad." : msg, !ok)
            }
        default:
            return false
        }
        return true
    }

    private static func localWiFiIPAddress() -> String? {
        var address: String?
        var ifaddr: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&ifaddr) == 0, let firstAddr = ifaddr else { return nil }
        defer { freeifaddrs(ifaddr) }

        for ptr in sequence(first: firstAddr, next: { $0.pointee.ifa_next }) {
            let iface = ptr.pointee
            guard let addr = iface.ifa_addr else { continue }
            let addrFamily = addr.pointee.sa_family
            if addrFamily == UInt8(AF_INET) {
                let name = String(cString: iface.ifa_name)
                if name == "en0" {
                    var hostname = [CChar](repeating: 0, count: Int(NI_MAXHOST))
                    if getnameinfo(addr, socklen_t(addr.pointee.sa_len),
                                   &hostname, socklen_t(hostname.count), nil, 0, NI_NUMERICHOST) == 0 {
                        address = String(cString: hostname)
                        break
                    }
                }
            }
        }
        return address
    }
}
