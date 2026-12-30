import Foundation
import Network

extension LocalMCPServer {
    /// MCP versions this server follows, newest first.
    private static let protocolVersions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]
    private static let legacyToolNames = ["paper_get_tree", "paper_get_selection", "paper_write_html", "paper_update_styles", "paper_apply_shader"]

    /// Names are only advertised while the built-in tools are the ones served.
    func withLegacyToolNames(_ info: [String: Any]) -> [String: Any] {
        guard onGetServerConfig == nil else { return info }
        return info.merging(["tools": Self.legacyToolNames]) { current, _ in current }
    }

    // MARK: - Sessions

    func openEventStream(sessionId: String, headers: [String: String], connection: NWConnection) {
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

    func closeSession(_ sessionId: String?, connection: NWConnection) {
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

    func handleMCPPost(bodyData: Data, sessionHeader: String?, connection: NWConnection) {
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
}
