import Foundation
import Network

/// Embedded local HTTP / Paper MCP bridge running directly on the iPad Pro (port 4318).
/// Lets Claude Code or Cursor on your Mac stream live `.html` artboards straight onto
/// the iPad Paper canvas over local Wi-Fi or USB.
final class LocalMCPServer {
    let port: UInt16
    private var listener: NWListener?
    private let queue = DispatchQueue(label: "com.pratikrai.paperpad.mcp", qos: .userInitiated)
    var onWriteHTML: ((_ id: String, _ name: String, _ html: String) -> Void)?

    init(port: UInt16 = 4318) {
        self.port = port
    }

    func start() -> String {
        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true
        guard let nwPort = NWEndpoint.Port(rawValue: port),
              let listener = try? NWListener(using: params, on: nwPort) else {
            return "http://127.0.0.1:\(port)/mcp/write_html"
        }

        self.listener = listener
        listener.newConnectionHandler = { [weak self] conn in
            self?.handle(connection: conn)
        }
        listener.start(queue: queue)
        let ip = Self.localWiFiIPAddress() ?? "127.0.0.1"
        return "http://\(ip):\(port)/mcp/write_html"
    }

    func stop() {
        listener?.cancel()
        listener = nil
    }

    private func handle(connection: NWConnection) {
        connection.start(queue: queue)
        connection.receive(minimumIncompleteLength: 1, maximumLength: 262_144) { [weak self] data, _, _, _ in
            guard let self, let data, let raw = String(data: data, encoding: .utf8) else {
                connection.cancel()
                return
            }

            let responseBody: String
            var status = "200 OK"

            if raw.hasPrefix("GET /health") {
                responseBody = #"{"status":"ok","app":"Paper for iPad","mcp":"ready","port":4318}"#
            } else if raw.hasPrefix("POST /mcp/write_html"),
                      let split = raw.range(of: "\r\n\r\n") {
                let bodyStr = String(raw[split.upperBound...])
                if let bodyData = bodyStr.data(using: .utf8),
                   let json = try? JSONSerialization.jsonObject(with: bodyData) as? [String: Any],
                   let html = json["html"] as? String {
                    let id = (json["id"] as? String) ?? "mcp-\(Int(Date().timeIntervalSince1970))"
                    let name = (json["name"] as? String) ?? "MCP Artboard"
                    DispatchQueue.main.async {
                        self.onWriteHTML?(id, name, html)
                    }
                    responseBody = #"{"ok":true,"action":"write_html","id":"\#(id)"}"#
                } else {
                    status = "400 Bad Request"
                    responseBody = #"{"ok":false,"error":"Expected JSON {id, name, html}"}"#
                }
            } else {
                status = "404 Not Found"
                responseBody = #"{"ok":false,"endpoints":["GET /health","POST /mcp/write_html"]}"#
            }

            let http = """
            HTTP/1.1 \(status)\r
            Content-Type: application/json\r
            Access-Control-Allow-Origin: *\r
            Content-Length: \(responseBody.utf8.count)\r
            Connection: close\r
            \r
            \(responseBody)
            """
            connection.send(content: http.data(using: .utf8), completion: .contentProcessed { _ in
                connection.cancel()
            })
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
