import Foundation
import Network

/// Embedded local HTTP / Paper MCP bridge running directly on the iPad Pro (port 4318).
/// Exposes:
/// - GET  /health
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
        Access-Control-Allow-Headers: Content-Type\r
        Content-Length: \(body.utf8.count)\r
        Connection: close\r
        \r
        \(body)
        """
        connection.send(content: http.data(using: .utf8), completion: .contentProcessed { _ in
            connection.cancel()
        })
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
                self.sendJSON(connection, body: #"{"status":"ok","app":"Paper for iPad","mcp":"ready","port":4318,"tools":["write_html","update_styles","apply_shader","tree"]}"#)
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

            self.sendJSON(connection, status: "404 Not Found", body: #"{"ok":false,"endpoints":["GET /health","GET /mcp/tree","POST /mcp/write_html","POST /mcp/update_styles","POST /mcp/apply_shader"]}"#)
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
