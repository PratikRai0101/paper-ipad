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

    /// Serializes every access to `listener` and `listenerPhase`. `start()`, `stop()` and `restartIfNeeded()`
    /// run on the caller (main) thread while `NWListener.stateUpdateHandler` runs on `queue`; the lock keeps the
    /// `isListening` property (read on main by `CanvasViewController`) coherent with the listener it describes.
    private let stateLock = NSRecursiveLock()
    private var listener: NWListener?
    private var listenerPhase: ListenerPhase = .idle

    let queue = DispatchQueue(label: "com.pratikrai.paperpad.mcp", qos: .userInitiated)
    /// Open MCP sessions. Only touched on `queue`.
    var activeSessions: Set<String> = []
    /// Shared by clients that call without `initialize` or without sending a session ID.
    let sharedSessionId = UUID().uuidString.lowercased()
    /// Open event streams, at most one per session. Only touched on `queue`.
    var eventStreams: [String: NWConnection] = [:]
    /// Kept below `maxConcurrentConnections` so idle streams can never block requests.
    let maxEventStreams = 16
    let callbackTimeout: TimeInterval = 120
    let maxBodyBytes = 4 * 1024 * 1024
    let maxUnauthBodyBytes = 8 * 1024
    private let maxConcurrentConnections = 32
    private var activeConnections: Int = 0
    var artboardSeq: Int = 0

    /// Where the current `NWListener` is in its lifecycle. `.starting` and `.waiting` mean a listener is in
    /// flight and must not be torn down; only `.idle` and `.failed` allow `restartIfNeeded()` to begin again.
    private enum ListenerPhase {
        case idle, starting, listening, waiting, failed
    }

    /// Thread-safe mirror of the live `NWListener` state (`.ready` only).
    var isListening: Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return listenerPhase == .listening
    }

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
        // A fresh start supersedes whatever listener is already bound.
        stop()
        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true
        let endpoint = currentEndpointURL

        guard let nwPort = NWEndpoint.Port(rawValue: port),
              let newListener = try? NWListener(using: params, on: nwPort) else {
            stateLock.lock()
            self.listener = nil
            self.listenerPhase = .idle
            stateLock.unlock()
            DispatchQueue.main.async { self.onStateChanged?(false, endpoint) }
            return endpoint
        }

        newListener.stateUpdateHandler = { [weak self, weak newListener] state in
            guard let self, let newListener else { return }
            self.applyState(state, from: newListener)
        }
        newListener.newConnectionHandler = { [weak self] conn in
            self?.handle(connection: conn)
        }

        // Assign and start under the lock, so a concurrent `stop()` can never slip between them and leave
        // a listener that is cancelled before it starts (or starts after `stop()` already cleared state).
        stateLock.lock()
        self.listener = newListener
        self.listenerPhase = .starting
        newListener.start(queue: queue)
        stateLock.unlock()
        return endpoint
    }

    /// Applies a listener state transition only if `candidate` is still the active listener. Runs on `queue`
    /// (from `stateUpdateHandler`) but takes `stateLock` for every mutation, so a concurrent `stop()` that nils
    /// `listener` makes this a no-op instead of racing it.
    private func applyState(_ state: NWListener.State, from candidate: NWListener) {
        stateLock.lock()
        guard self.listener === candidate else {
            stateLock.unlock()
            return
        }
        var live: Bool?
        switch state {
        case .ready:
            listenerPhase = .listening
            live = true
        case .waiting:
            listenerPhase = .waiting
            live = false
        case .failed:
            listenerPhase = .failed
            live = false
        case .cancelled:
            listenerPhase = .idle
            live = false
        default:
            break // .setup and other transitional states leave the phase untouched
        }
        stateLock.unlock()

        if let live {
            let url = currentEndpointURL
            DispatchQueue.main.async { self.onStateChanged?(live, url) }
        }
    }

    func restartIfNeeded() {
        stateLock.lock()
        let phase = listenerPhase
        stateLock.unlock()
        switch phase {
        case .idle, .failed:
            _ = start()
        case .starting, .waiting, .listening:
            break // a listener is already bound or in flight; don't cancel it
        }
    }

    func stop() {
        stateLock.lock()
        let current = listener
        self.listener = nil
        self.listenerPhase = .idle
        stateLock.unlock()

        // Any `.ready`/`.failed`/`.cancelled` the old listener still reports is ignored: it no longer matches
        // `self.listener`, so it can never flip `isListening` back.
        current?.cancel()

        // Sessions stay valid, so clients can carry on after iPadOS suspends and resumes the app
        queue.async {
            let open = self.eventStreams.values
            self.eventStreams = [:]
            open.forEach { $0.cancel() }
        }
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
