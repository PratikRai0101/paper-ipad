import Foundation
import Network

/// Embedded local HTTP + universal MCP JSON-RPC 2.0 server running directly on the iPad Pro (port 4318).
/// Works with ANY MCP-compatible agent (Claude Code, Cursor, Windsurf, Codex, VS Code, Zed, Antigravity)
/// either directly over Streamable HTTP (`POST /mcp`) or via the stdio bridge (`scripts/paper-ipad-mcp.mjs`).
///
/// Endpoints:
/// - GET  /health
/// - POST /mcp                 (Universal MCP JSON-RPC 2.0: initialize, tools/list, tools/call)
/// - GET  /mcp/tree
/// - POST /mcp/write_html      { id, name, html }
/// - POST /mcp/update_styles   { nodeId, styles }
/// - POST /mcp/apply_shader    { nodeId, shader, angle, tilt }
final class LocalMCPServer {
    let port: UInt16
    private var listener: NWListener?
    private let queue = DispatchQueue(label: "com.pratikrai.paperpad.mcp", qos: .userInitiated)

    var onWriteHTML: ((_ id: String, _ name: String, _ html: String) -> Void)?
    var onUpdateStyles: ((_ nodeId: String, _ stylesJSON: String) -> Void)?
    var onApplyShader: ((_ nodeId: String, _ shader: String, _ angle: Double, _ tilt: Double) -> Void)?
    var onGetTree: ((_ completion: @escaping (String) -> Void) -> Void)?

    init(port: UInt16 = 4318) {
        self.port = port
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
        Access-Control-Allow-Origin: *\r
        Access-Control-Allow-Methods: GET, POST, OPTIONS\r
        Access-Control-Allow-Headers: Content-Type, Accept, Mcp-Session-Id\r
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

    private func handle(connection: NWConnection) {
        connection.start(queue: queue)
        connection.receive(minimumIncompleteLength: 1, maximumLength: 262_144) { [weak self] data, _, _, _ in
            guard let self, let data, let raw = String(data: data, encoding: .utf8) else {
                connection.cancel()
                return
            }

            if raw.hasPrefix("OPTIONS ") {
                self.sendJSON(connection, body: "{}")
                return
            }

            if raw.hasPrefix("GET /health") {
                self.sendJSON(connection, body: #"{"status":"ok","app":"Paper for iPad","mcp":"ready","protocol":"jsonrpc-2.0","port":4318,"tools":["paper_get_tree","paper_write_html","paper_update_styles","paper_apply_shader"]}"#)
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

            if raw.hasPrefix("GET /mcp ") || raw.hasPrefix("GET /mcp/") || raw.hasPrefix("GET /mcp?") {
                self.sendJSON(connection, body: #"{"name":"paper-for-ipad","protocol":"mcp-streamable-http","jsonrpc":"2.0","endpoint":"/mcp","tools":["paper_get_tree","paper_write_html","paper_update_styles","paper_apply_shader"]}"#)
                return
            }

            guard let split = raw.range(of: "\r\n\r\n") else {
                self.sendJSON(connection, status: "400 Bad Request", body: #"{"ok":false,"error":"Missing HTTP body"}"#)
                return
            }
            let bodyStr = String(raw[split.upperBound...])
            guard let bodyData = bodyStr.data(using: .utf8),
                  let json = try? JSONSerialization.jsonObject(with: bodyData) as? [String: Any] else {
                self.sendJSON(connection, status: "400 Bad Request", body: #"{"ok":false,"error":"Invalid JSON body"}"#)
                return
            }

            // Universal MCP JSON-RPC 2.0 endpoint: POST /mcp (or /mcp/ or /) — works with Claude Code, T3 Code, Codex, OpenCode, Pi, Cursor, etc.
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

            self.sendJSON(connection, status: "404 Not Found", body: #"{"ok":false,"endpoints":["GET /health","POST /mcp","GET /mcp/tree","POST /mcp/write_html","POST /mcp/update_styles","POST /mcp/apply_shader"]}"#)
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
                    "name": "paper_write_html",
                    "description": "Create or update a real HTML/CSS Flexbox artboard live on the iPad Pro canvas.",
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
            case "paper_write_html":
                let artId = (args["id"] as? String) ?? "mcp-\(Int(Date().timeIntervalSince1970))"
                let name = (args["name"] as? String) ?? "MCP Artboard"
                let html = (args["html"] as? String) ?? "<div>Empty</div>"
                DispatchQueue.main.async { self.onWriteHTML?(artId, name, html) }
                sendJSON(connection, body: encodeJSON(["jsonrpc": "2.0", "id": id, "result": ["content": [["type": "text", "text": "Rendered artboard '\(name)' (\(artId)) live on Paper for iPad."]]]]))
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
