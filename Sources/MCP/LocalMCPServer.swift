import Foundation
import Network
import Security

/// Embedded local HTTP + MCP Streamable HTTP (JSON-RPC 2.0) server running directly on the iPad (port 4318).
///
/// Security:
/// - Per-session random Bearer token (`Authorization: Bearer <token>`) required on all POST endpoints.
/// - Host & Origin header validation prevents browser DNS-rebinding attacks from external pages.
///
/// MCP Tools:
/// - `paper_get_tree`       — Full live DOM hierarchy, bounds, components, and shaders
/// - `paper_get_selection`  — Current selected/force-drilled node + computed styles + live M2 Pencil hover state
/// - `paper_write_html`     — Create or update a sanitized HTML/CSS Flexbox artboard on the canvas
/// - `paper_update_styles`  — Mutate inline CSS styles on any node
/// - `paper_apply_shader`   — Attach any of the 8 live WebGL2 Paper shaders with angle & tilt
final class LocalMCPServer {
    let port: UInt16
    let sessionToken: String
    private var listener: NWListener?
    private let queue = DispatchQueue(label: "com.pratikrai.paperpad.mcp", qos: .userInitiated)
    private let mcpSessionId = UUID().uuidString.lowercased()

    var onWriteHTML: ((_ id: String, _ name: String, _ html: String) -> Void)?
    var onUpdateStyles: ((_ nodeId: String, _ stylesJSON: String) -> Void)?
    var onApplyShader: ((_ nodeId: String, _ shader: String, _ angle: Double, _ tilt: Double) -> Void)?
    var onGetTree: ((_ completion: @escaping (String) -> Void) -> Void)?
    var onGetSelection: ((_ completion: @escaping (String) -> Void) -> Void)?

    init(port: UInt16 = 4318) {
        self.port = port
        self.sessionToken = Self.generateToken()
    }

    private static func generateToken() -> String {
        var bytes = [UInt8](repeating: 0, count: 6)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        let hex = bytes.map { String(format: "%02x", $0) }.joined()
        return "paper_\(hex)"
    }

    func start() -> String {
        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true
        guard let nwPort = NWEndpoint.Port(rawValue: port),
              let listener = try? NWListener(using: params, on: nwPort) else {
            return "http://127.0.0.1:\(port)/mcp"
        }

        self.listener = listener
        listener.newConnectionHandler = { [weak self] conn in
            self?.handle(connection: conn)
        }
        listener.start(queue: queue)
        let ip = Self.localWiFiIPAddress() ?? "127.0.0.1"
        return "http://\(ip):\(port)/mcp"
    }

    func stop() {
        listener?.cancel()
        listener = nil
    }

    private func sendJSON(_ connection: NWConnection, status: String = "200 OK", body: String) {
        let http = """
        HTTP/1.1 \(status)\r
        Content-Type: application/json\r
        Mcp-Session-Id: \(mcpSessionId)\r
        Access-Control-Allow-Methods: GET, POST, OPTIONS\r
        Access-Control-Allow-Headers: Content-Type, Accept, Authorization, Mcp-Session-Id\r
        Content-Length: \(body.utf8.count)\r
        Connection: close\r
        \r
        \(body)
        """
        connection.send(content: http.data(using: .utf8), completion: .contentProcessed { _ in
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

    /// Validates Host (loopback or RFC1918 LAN IP) and rejects cross-origin browser requests (DNS rebinding guard).
    private func isAllowedHostAndOrigin(headers: [String: String]) -> Bool {
        if let origin = headers["origin"], !origin.isEmpty {
            let lowered = origin.lowercased()
            let allowedOrigin = lowered.hasPrefix("http://127.0.0.1") ||
                lowered.hasPrefix("http://localhost") ||
                lowered.hasPrefix("paper-app://")
            if !allowedOrigin {
                return false
            }
        }
        if let host = headers["host"], !host.isEmpty {
            let bare = host.components(separatedBy: ":").first?.lowercased() ?? ""
            let isLocal = bare == "127.0.0.1" || bare == "localhost" ||
                bare.hasPrefix("10.") || bare.hasPrefix("192.168.") ||
                Self.isRFC1918ClassB(bare)
            if !isLocal {
                return false
            }
        }
        return true
    }

    private static func isRFC1918ClassB(_ ip: String) -> Bool {
        let parts = ip.split(separator: ".")
        guard parts.count == 4, parts[0] == "172", let second = Int(parts[1]) else { return false }
        return (16...31).contains(second)
    }

    private func isAuthorized(headers: [String: String]) -> Bool {
        guard let auth = headers["authorization"] else { return false }
        return auth == "Bearer \(sessionToken)"
    }

    private func handle(connection: NWConnection) {
        connection.start(queue: queue)
        connection.receive(minimumIncompleteLength: 1, maximumLength: 262_144) { [weak self] data, _, _, _ in
            guard let self, let data, let raw = String(data: data, encoding: .utf8) else {
                connection.cancel()
                return
            }

            let headerBlock: String
            let bodyStr: String
            if let split = raw.range(of: "\r\n\r\n") {
                headerBlock = String(raw[..<split.lowerBound])
                bodyStr = String(raw[split.upperBound...])
            } else {
                headerBlock = raw
                bodyStr = ""
            }
            let headers = self.parseHeaders(from: headerBlock)

            guard self.isAllowedHostAndOrigin(headers: headers) else {
                self.sendJSON(connection, status: "403 Forbidden", body: #"{"ok":false,"error":"Disallowed Host or Origin header"}"#)
                return
            }

            if raw.hasPrefix("OPTIONS ") {
                self.sendJSON(connection, body: "{}")
                return
            }

            if raw.hasPrefix("GET /health") {
                self.sendJSON(connection, body: #"{"status":"ok","app":"Paper for iPad","mcp":"ready","auth":"bearer","protocol":"jsonrpc-2.0","port":4318,"tools":["paper_get_tree","paper_get_selection","paper_write_html","paper_update_styles","paper_apply_shader"]}"#)
                return
            }

            if raw.hasPrefix("GET /mcp ") || raw.hasPrefix("GET /mcp/") || raw.hasPrefix("GET /mcp?") {
                self.sendJSON(connection, body: #"{"name":"paper-for-ipad","protocol":"mcp-streamable-http","jsonrpc":"2.0","auth":"bearer","endpoint":"/mcp","tools":["paper_get_tree","paper_get_selection","paper_write_html","paper_update_styles","paper_apply_shader"]}"#)
                return
            }

            // Require Bearer session token for all state-reading/mutating endpoints
            guard self.isAuthorized(headers: headers) else {
                self.sendJSON(connection, status: "401 Unauthorized", body: #"{"ok":false,"error":"Missing or invalid Authorization: Bearer <token>. Copy the session token from MCP live inside Paper for iPad."}"#)
                return
            }

            if raw.hasPrefix("GET /mcp/tree") {
                guard let onGetTree = self.onGetTree else {
                    self.sendJSON(connection, body: #"{"ok":true,"nodes":[]}"#)
                    return
                }
                DispatchQueue.main.async {
                    onGetTree { treeJSON in
                        self.sendJSON(connection, body: treeJSON)
                    }
                }
                return
            }

            if raw.hasPrefix("GET /mcp/selection") {
                guard let onGetSelection = self.onGetSelection else {
                    self.sendJSON(connection, body: #"{"ok":true,"selected":null}"#)
                    return
                }
                DispatchQueue.main.async {
                    onGetSelection { selJSON in
                        self.sendJSON(connection, body: selJSON)
                    }
                }
                return
            }

            guard let bodyData = bodyStr.data(using: .utf8),
                  let json = try? JSONSerialization.jsonObject(with: bodyData) as? [String: Any] else {
                self.sendJSON(connection, status: "400 Bad Request", body: #"{"ok":false,"error":"Invalid JSON body"}"#)
                return
            }

            // Universal MCP JSON-RPC 2.0 endpoint (Streamable HTTP)
            if raw.hasPrefix("POST /mcp ") || raw.hasPrefix("POST /mcp/ ") || raw.hasPrefix("POST /mcp?") || raw.hasPrefix("POST / ") {
                self.handleMCPJsonRPC(json: json, connection: connection)
                return
            }

            if raw.hasPrefix("POST /mcp/write_html") {
                guard let html = json["html"] as? String else {
                    self.sendJSON(connection, status: "400 Bad Request", body: #"{"ok":false,"error":"Missing html"}"#)
                    return
                }
                let id = (json["id"] as? String) ?? "mcp-\(Int(Date().timeIntervalSince1970))"
                let name = (json["name"] as? String) ?? "MCP Artboard"
                DispatchQueue.main.async { self.onWriteHTML?(id, name, html) }
                self.sendJSON(connection, body: #"{"ok":true,"action":"write_html","id":"\#(id)"}"#)
                return
            }

            if raw.hasPrefix("POST /mcp/update_styles") {
                guard let nodeId = json["nodeId"] as? String,
                      let styles = json["styles"] as? [String: Any],
                      let stylesData = try? JSONSerialization.data(withJSONObject: styles),
                      let stylesJSON = String(data: stylesData, encoding: .utf8) else {
                    self.sendJSON(connection, status: "400 Bad Request", body: #"{"ok":false,"error":"Expected {nodeId, styles}"}"#)
                    return
                }
                DispatchQueue.main.async { self.onUpdateStyles?(nodeId, stylesJSON) }
                self.sendJSON(connection, body: #"{"ok":true,"action":"update_styles","nodeId":"\#(nodeId)"}"#)
                return
            }

            if raw.hasPrefix("POST /mcp/apply_shader") {
                guard let nodeId = json["nodeId"] as? String,
                      let shader = json["shader"] as? String else {
                    self.sendJSON(connection, status: "400 Bad Request", body: #"{"ok":false,"error":"Expected {nodeId, shader, angle?, tilt?}"}"#)
                    return
                }
                let angle = (json["angle"] as? Double) ?? 132.0
                let tilt = (json["tilt"] as? Double) ?? 58.0
                DispatchQueue.main.async { self.onApplyShader?(nodeId, shader, angle, tilt) }
                self.sendJSON(connection, body: #"{"ok":true,"action":"apply_shader","nodeId":"\#(nodeId)","shader":"\#(shader)"}"#)
                return
            }

            self.sendJSON(connection, status: "404 Not Found", body: #"{"ok":false,"endpoints":["GET /health","POST /mcp","GET /mcp/tree","GET /mcp/selection","POST /mcp/write_html","POST /mcp/update_styles","POST /mcp/apply_shader"]}"#)
        }
    }

    // MARK: - Universal MCP JSON-RPC 2.0 (Streamable HTTP)
    private func handleMCPJsonRPC(json: [String: Any], connection: NWConnection) {
        let method = (json["method"] as? String) ?? ""
        let id = json["id"] ?? NSNull()
        let params = (json["params"] as? [String: Any]) ?? [:]

        switch method {
        case "initialize":
            let res: [String: Any] = [
                "jsonrpc": "2.0",
                "id": id,
                "result": [
                    "protocolVersion": "2024-11-05",
                    "capabilities": ["tools": [:]],
                    "serverInfo": ["name": "paper-for-ipad", "version": "1.0.0"]
                ]
            ]
            sendJSON(connection, body: encodeJSON(res))

        case "notifications/initialized":
            sendJSON(connection, status: "202 Accepted", body: "{}")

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
                    "description": "Mutate inline CSS styles (padding, gap, backgroundColor, borderRadius, etc.) on a layer.",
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
                    "description": "Attach a live zero-dependency WebGL2 Paper shader (fluted-glass, liquid-metal, mesh-gradient, halftone-dither, grain-gradient, halftone-cmyk, god-rays, paper-texture) to any layer.",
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
                let artId = (args["id"] as? String) ?? "mcp-\(Int(Date().timeIntervalSince1970))"
                let name = (args["name"] as? String) ?? "MCP Artboard"
                let html = (args["html"] as? String) ?? "<div>Empty</div>"
                DispatchQueue.main.async { self.onWriteHTML?(artId, name, html) }
                sendJSON(connection, body: encodeJSON(["jsonrpc": "2.0", "id": id, "result": ["content": [["type": "text", "text": "Rendered sanitized artboard '\(name)' (\(artId)) live on Paper for iPad."]]]]))
            case "paper_update_styles":
                let nodeId = (args["nodeId"] as? String) ?? ""
                let styles = (args["styles"] as? [String: Any]) ?? [:]
                let stylesJSON = encodeJSON(styles)
                DispatchQueue.main.async { self.onUpdateStyles?(nodeId, stylesJSON) }
                sendJSON(connection, body: encodeJSON(["jsonrpc": "2.0", "id": id, "result": ["content": [["type": "text", "text": "Updated styles on \(nodeId) live on Paper for iPad."]]]]))
            case "paper_apply_shader":
                let nodeId = (args["nodeId"] as? String) ?? ""
                let shader = (args["shader"] as? String) ?? "fluted-glass"
                let angle = (args["angle"] as? Double) ?? 132.0
                let tilt = (args["tilt"] as? Double) ?? 58.0
                DispatchQueue.main.async { self.onApplyShader?(nodeId, shader, angle, tilt) }
                sendJSON(connection, body: encodeJSON(["jsonrpc": "2.0", "id": id, "result": ["content": [["type": "text", "text": "Applied live WebGL2 shader '\(shader)' to \(nodeId) on Paper for iPad."]]]]))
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
            let addrFamily = iface.ifa_addr.pointee.sa_family
            if addrFamily == UInt8(AF_INET) {
                let name = String(cString: iface.ifa_name)
                if name == "en0" {
                    var hostname = [CChar](repeating: 0, count: Int(NI_MAXHOST))
                    getnameinfo(iface.ifa_addr, socklen_t(iface.ifa_addr.pointee.sa_len),
                                &hostname, socklen_t(hostname.count), nil, 0, NI_NUMERICHOST)
                    address = String(cString: hostname)
                    break
                }
            }
        }
        return address
    }
}
