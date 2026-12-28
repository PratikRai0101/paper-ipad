import Foundation
import Network
import Security

/// Embedded local HTTP + MCP Streamable HTTP (JSON-RPC 2.0) server running directly on the iPad (port 4318).
///
/// Reliability & Security:
/// - Full HTTP/1.1 framing loop: reads arbitrarily fragmented TCP chunks until full `Content-Length` arrives (up to 4 MB).
/// - Per-session cryptographic Bearer token (`Authorization: Bearer <token>`) required on all state/mutation routes.
/// - Strict `Host` (valid loopback / RFC1918 IPv4 octets only) & `Origin` (`URL.host` exact match) checks prevent DNS rebinding.
/// - Reports real `NWListener.State` (`.ready` vs `.failed`) and supports automatic restart after iPadOS backgrounding.
final class LocalMCPServer {
    let port: UInt16
    let sessionToken: String
    private var listener: NWListener?
    private let queue = DispatchQueue(label: "com.pratikrai.paperpad.mcp", qos: .userInitiated)
    private let mcpSessionId = UUID().uuidString.lowercased()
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
    }

    /// MCP versions this server follows, newest first. 2025-03-26 is left out because it requires request batches.
    private static let protocolVersions = ["2025-06-18", "2024-11-05"]

    private func sendJSON(_ connection: NWConnection, status: String = "200 OK", extraHeaders: [String] = [], body: String) {
        let bodyData = Data(body.utf8)
        let headers = ([
            "HTTP/1.1 \(status)",
            "Content-Type: application/json",
            "Mcp-Session-Id: \(mcpSessionId)",
            "Access-Control-Allow-Methods: GET, POST, OPTIONS",
            "Access-Control-Allow-Headers: Content-Type, Accept, Authorization, Mcp-Session-Id",
            "Content-Length: \(bodyData.count)",
            "Connection: close"
        ] + extraHeaders).joined(separator: "\r\n") + "\r\n\r\n"
        var packet = Data(headers.utf8)
        packet.append(bodyData)
        connection.send(content: packet, completion: .contentProcessed { _ in
            connection.cancel()
        })
    }

    private func encodeJSON(_ obj: Any) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: obj),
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

        if method == "OPTIONS" {
            sendJSON(connection, body: "{}")
            return
        }

        if method == "GET" && path == "/health" {
            sendJSON(connection, body: #"{"status":"ok","app":"Paper for iPad","mcp":"ready","auth":"bearer","protocol":"jsonrpc-2.0","port":4318,"tools":["paper_get_tree","paper_get_selection","paper_write_html","paper_update_styles","paper_apply_shader"]}"#)
            return
        }

        // Exact discovery match ONLY (never shadows /mcp/tree or /mcp/selection!)
        if method == "GET" && (path == "/mcp" || path == "/mcp/") {
            // MCP clients ask here for a server event stream. There isn't one, and the spec's answer for that is 405.
            if headers["accept"]?.lowercased().contains("text/event-stream") == true {
                sendJSON(connection, status: "405 Method Not Allowed", extraHeaders: ["Allow: POST, OPTIONS"], body: #"{"ok":false,"error":"No event stream here. Send JSON-RPC with POST"}"#)
                return
            }
            sendJSON(connection, body: #"{"name":"paper-for-ipad","protocol":"mcp-streamable-http","jsonrpc":"2.0","auth":"bearer","endpoint":"/mcp","tools":["paper_get_tree","paper_get_selection","paper_write_html","paper_update_styles","paper_apply_shader"]}"#)
            return
        }

        // Require Bearer token for all state-reading and mutating endpoints
        guard isAuthorized(headers: headers) else {
            sendJSON(connection, status: "401 Unauthorized", body: #"{"ok":false,"error":"Missing or invalid Authorization: Bearer <token>. Copy the session token from MCP live inside Paper for iPad."}"#)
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

        if path == "/mcp" || path == "/mcp/" || path == "/" {
            handleMCPJsonRPC(json: json, connection: connection)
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

        sendJSON(connection, status: "404 Not Found", body: #"{"ok":false,"endpoints":["GET /health","POST /mcp","GET /mcp/tree","GET /mcp/selection","POST /mcp/write_html","POST /mcp/update_styles","POST /mcp/apply_shader"]}"#)
    }

    // MARK: - Universal MCP JSON-RPC 2.0 (Streamable HTTP)
    private func handleMCPJsonRPC(json: [String: Any], connection: NWConnection) {
        let method = (json["method"] as? String) ?? ""
        let rawId = json["id"]
        let id = rawId ?? NSNull()
        let params = (json["params"] as? [String: Any]) ?? [:]

        // JSON-RPC 2.0 notifications (no `id`) must never receive error responses
        if rawId == nil || method.hasPrefix("notifications/") {
            sendJSON(connection, status: "202 Accepted", body: "{}")
            return
        }

        switch method {
        case "initialize":
            let asked = params["protocolVersion"] as? String ?? ""
            let version = Self.protocolVersions.contains(asked) ? asked : Self.protocolVersions[0]
            let res: [String: Any] = [
                "jsonrpc": "2.0",
                "id": id,
                "result": [
                    "protocolVersion": version,
                    "capabilities": ["tools": [:]],
                    "serverInfo": ["name": "paper-for-ipad", "version": "1.0.0"]
                ]
            ]
            sendJSON(connection, body: encodeJSON(res))

        case "notifications/initialized":
            sendJSON(connection, status: "202 Accepted", body: "{}")

        case "ping":
            sendJSON(connection, body: encodeJSON(["jsonrpc": "2.0", "id": id, "result": [:]]))

        case "tools/list":
            let tools: [[String: Any]] = [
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
            sendJSON(connection, body: encodeJSON(["jsonrpc": "2.0", "id": id, "result": ["tools": tools]]))

        case "tools/call":
            let toolName = (params["name"] as? String) ?? ""
            let args = (params["arguments"] as? [String: Any]) ?? [:]

            switch toolName {
            case "paper_get_tree":
                guard let onGetTree = self.onGetTree else {
                    sendJSON(connection, body: encodeJSON(["jsonrpc": "2.0", "id": id, "result": ["content": [["type": "text", "text": #"{"ok":true,"nodes":[]}"#]]]]))
                    return
                }
                DispatchQueue.main.async {
                    onGetTree { treeJSON in
                        self.sendJSON(connection, body: self.encodeJSON(["jsonrpc": "2.0", "id": id, "result": ["content": [["type": "text", "text": treeJSON]]]]))
                    }
                }
            case "paper_get_selection":
                guard let onGetSelection = self.onGetSelection else {
                    sendJSON(connection, body: encodeJSON(["jsonrpc": "2.0", "id": id, "result": ["content": [["type": "text", "text": #"{"ok":true,"selected":null}"#]]]]))
                    return
                }
                DispatchQueue.main.async {
                    onGetSelection { selJSON in
                        self.sendJSON(connection, body: self.encodeJSON(["jsonrpc": "2.0", "id": id, "result": ["content": [["type": "text", "text": selJSON]]]]))
                    }
                }
            case "paper_write_html":
                guard let onWriteHTML = self.onWriteHTML else {
                    sendJSON(connection, body: encodeJSON(["jsonrpc": "2.0", "id": id, "result": ["isError": true, "content": [["type": "text", "text": "Canvas not ready."]]]]))
                    return
                }
                artboardSeq += 1
                let artId = (args["id"] as? String).flatMap { $0.isEmpty ? nil : $0 }
                    ?? "mcp-\(Int(Date().timeIntervalSince1970))-\(artboardSeq)"
                let name = (args["name"] as? String) ?? "MCP Artboard"
                let html = (args["html"] as? String) ?? "<div>Empty</div>"
                DispatchQueue.main.async {
                    onWriteHTML(artId, name, html) { ok, msg in
                        let payload: [String: Any] = ok
                            ? ["content": [["type": "text", "text": "Rendered sanitized artboard '\(name)' (\(artId)) live on Paper for iPad."]]]
                            : ["isError": true, "content": [["type": "text", "text": msg]]]
                        self.sendJSON(connection, body: self.encodeJSON(["jsonrpc": "2.0", "id": id, "result": payload]))
                    }
                }
            case "paper_update_styles":
                let nodeId = (args["nodeId"] as? String) ?? ""
                let styles = (args["styles"] as? [String: Any]) ?? [:]
                let stylesJSON = encodeJSON(styles)
                guard !nodeId.isEmpty, let onUpdateStyles = self.onUpdateStyles else {
                    sendJSON(connection, body: encodeJSON(["jsonrpc": "2.0", "id": id, "result": ["isError": true, "content": [["type": "text", "text": "Missing nodeId or canvas unavailable."]]]]))
                    return
                }
                DispatchQueue.main.async {
                    onUpdateStyles(nodeId, stylesJSON) { ok, msg in
                        let payload: [String: Any] = ok
                            ? ["content": [["type": "text", "text": "Updated styles on \(nodeId) live on Paper for iPad."]]]
                            : ["isError": true, "content": [["type": "text", "text": msg]]]
                        self.sendJSON(connection, body: self.encodeJSON(["jsonrpc": "2.0", "id": id, "result": payload]))
                    }
                }
            case "paper_apply_shader":
                let nodeId = (args["nodeId"] as? String) ?? ""
                let shader = (args["shader"] as? String) ?? "fluted-glass"
                let angle = (args["angle"] as? Double) ?? 132.0
                let tilt = (args["tilt"] as? Double) ?? 58.0
                guard !nodeId.isEmpty, let onApplyShader = self.onApplyShader else {
                    sendJSON(connection, body: encodeJSON(["jsonrpc": "2.0", "id": id, "result": ["isError": true, "content": [["type": "text", "text": "Missing nodeId or canvas unavailable."]]]]))
                    return
                }
                DispatchQueue.main.async {
                    onApplyShader(nodeId, shader, angle, tilt) { ok, msg in
                        let payload: [String: Any] = ok
                            ? ["content": [["type": "text", "text": "Applied live WebGL2 shader '\(shader)' to \(nodeId) on Paper for iPad."]]]
                            : ["isError": true, "content": [["type": "text", "text": msg]]]
                        self.sendJSON(connection, body: self.encodeJSON(["jsonrpc": "2.0", "id": id, "result": payload]))
                    }
                }
            default:
                sendJSON(connection, body: encodeJSON(["jsonrpc": "2.0", "id": id, "error": ["code": -32601, "message": "Unknown tool: \(toolName)"]]))
            }

        default:
            sendJSON(connection, body: encodeJSON(["jsonrpc": "2.0", "id": id, "error": ["code": -32601, "message": "Method not found: \(method)"]]))
        }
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
