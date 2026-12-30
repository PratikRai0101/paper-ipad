import Foundation
import Network

extension LocalMCPServer {
    func sendJSON(_ connection: NWConnection, status: String = "200 OK", sessionId: String? = nil, extraHeaders: [String] = [], body: String) {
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

    func encodeJSON(_ obj: Any) -> String {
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

    static let needsEventStreamBody = #"{"ok":false,"error":"GET /mcp returns an event stream. Send Accept: text/event-stream"}"#

    static func acceptsEventStream(_ headers: [String: String]) -> Bool {
        !acceptedTypes(headers).isDisjoint(with: ["text/event-stream", "text/*", "*/*"])
    }

    func receiveNextChunk(connection: NWConnection, buffer: Data, timeoutItem: DispatchWorkItem) {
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

        // Only the three legacy POST routes take a JSON body; every other method/path is a 404.
        guard method == "POST",
              path == "/mcp/write_html" || path == "/mcp/update_styles" || path == "/mcp/apply_shader" else {
            sendJSON(connection, status: "404 Not Found", body: #"{"ok":false,"endpoints":["GET /health","POST /mcp","GET /mcp","DELETE /mcp","GET /mcp/tree","GET /mcp/selection","POST /mcp/write_html","POST /mcp/update_styles","POST /mcp/apply_shader"]}"#)
            return
        }
        guard let json = try? JSONSerialization.jsonObject(with: bodyData) as? [String: Any] else {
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
    }
}
