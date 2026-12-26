import Foundation

/// Checked-in Swift test suite for PaperPad's native storage & embedded HTTP/MCP server.
/// Compiled & executed directly in CI on macOS:
///   swiftc Sources/Storage/ProjectStore.swift Sources/MCP/LocalMCPServer.swift tests/swift-tests.swift -o /tmp/paperpad-swift-tests
///   /tmp/paperpad-swift-tests

func expect(_ condition: Bool, _ message: String) {
    if !condition {
        fputs("FAIL: \(message)\n", stderr)
        exit(1)
    }
}

func runProjectStoreTests() {
    let store = ProjectStore()
    let suffix = String(UUID().uuidString.prefix(6))
    let pA = "CITestA-\(suffix)"
    let pB = "CITestB-\(suffix)"
    let pC = "CITestC-\(suffix)"
    let legacySlash = "Login / Signup \(suffix)"
    defer {
        store.deleteProject(named: pA)
        store.deleteProject(named: pB)
        store.deleteProject(named: pC)
        store.deleteProject(named: legacySlash)
    }

    // 1. Save A & B cleanly
    expect(store.save(projectName: pA, stateJSON: "{\"name\":\"A\"}", plainHTML: "<div>A</div>") == nil, "Save A should succeed")
    expect(store.save(projectName: pB, stateJSON: "{\"name\":\"B\"}", plainHTML: "<div>B</div>") == nil, "Save B should succeed")

    // 2. Rename collision MUST fail and preserve BOTH A and B
    let collisionErr = store.renameProject(from: pA, to: pB)
    expect(collisionErr != nil, "Renaming onto existing project B must fail")
    expect(store.loadProjectState(named: pB)?.contains("\"B\"") == true, "Project B must remain intact")
    expect(store.loadProjectState(named: pA)?.contains("\"A\"") == true, "Project A must remain intact")

    // 3. Reject '.', '..', '...', traversal segments, and empty strings without touching disk
    for bad in [".", "..", "...", "../escape", "foo/../bar", ""] {
        expect(store.sanitizedFolderName(bad) == nil, "Bad name '\(bad)' must return nil")
        expect(store.save(projectName: bad, stateJSON: "{}", plainHTML: "") != nil, "Save with bad name '\(bad)' must fail (never fall back to Untitled)")
        expect(store.renameProject(from: pA, to: bad) != nil, "Rename to bad name '\(bad)' must fail")
    }
    expect(store.loadProjectState(named: pA)?.contains("\"A\"") == true, "Project A must survive rejected renames")

    // 4. Legacy '/' names (e.g. "Login / Signup") must map cleanly to '-' and NEVER collide with Untitled
    expect(store.sanitizedFolderName(legacySlash) == "Login - Signup \(suffix)", "Legacy '/' name should map to '-'")
    expect(store.save(projectName: legacySlash, stateJSON: "{\"name\":\"Slash\"}", plainHTML: "<div>S</div>") == nil, "Save legacy '/' project must succeed")
    expect(store.loadProjectState(named: legacySlash)?.contains("\"Slash\"") == true, "Load legacy '/' project must succeed")

    // 5. Valid rename A -> C moves folder cleanly
    expect(store.renameProject(from: pA, to: pC) == nil, "Valid rename A -> C must succeed")
    expect(store.loadProjectState(named: pC)?.contains("\"A\"") == true, "Renamed C must contain A's state")
    expect(store.loadProjectState(named: pA) == nil, "Old folder A must be gone")

    // 6. Thumbnail save must NOT recreate a deleted project folder
    store.deleteProject(named: pC)
    store.saveThumbnail(projectName: pC, jpegData: Data([0xFF, 0xD8, 0xFF]))
    expect(store.loadProjectState(named: pC) == nil, "Deleted project must not come back via thumbnail save")

    print("✓ ProjectStore Swift tests passed (collision, traversal, legacy '/', rename, thumbnail guard)")
}

func runLocalMCPServerTests() {
    let testPort: UInt16 = 4399
    let server = LocalMCPServer(port: testPort)
    let readySem = DispatchSemaphore(value: 0)
    var becameLive = false

    server.onStateChanged = { isLive, _ in
        if isLive && !becameLive {
            becameLive = true
            readySem.signal()
        }
    }
    server.onGetTree = { completion in
        completion(#"{"ok":true,"nodes":[{"id":"test-1","label":"Barley"}]}"#)
    }
    server.onWriteHTML = { id, name, _, completion in
        completion(true, "ok:\(id):\(name)")
    }

    _ = server.start()
    defer { server.stop() }
    expect(readySem.wait(timeout: .now() + 5.0) == .success, "LocalMCPServer failed to start on port \(testPort)")

    func httpRequest(path: String, method: String = "GET", headers: [String: String] = [:], body: Data? = nil) -> (Int, Data) {
        let sem = DispatchSemaphore(value: 0)
        var status = -1
        var outData = Data()
        var req = URLRequest(url: URL(string: "http://127.0.0.1:\(testPort)\(path)")!)
        req.httpMethod = method
        req.httpBody = body
        for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }
        let task = URLSession.shared.dataTask(with: req) { data, resp, err in
            if let err {
                fputs("URLSession error on \(path): \(err)\n", stderr)
            }
            status = (resp as? HTTPURLResponse)?.statusCode ?? -1
            outData = data ?? Data()
            sem.signal()
        }
        task.resume()
        expect(sem.wait(timeout: .now() + 5.0) == .success, "HTTP request timed out: \(path)")
        return (status, outData)
    }

    // 1. /health returns valid RFC HTTP/1.1 200 JSON (would fail if \r\n\r\n framing were broken)
    let (sHealth, dHealth) = httpRequest(path: "/health")
    expect(sHealth == 200, "/health expected 200, got \(sHealth)")
    let jHealth = (try? JSONSerialization.jsonObject(with: dHealth) as? [String: Any]) ?? [:]
    expect((jHealth["status"] as? String) == "ok", "/health JSON missing status=ok")

    // 2. Unauthenticated /mcp/tree returns 401 (not shadowed by /mcp discovery)
    let (sUnauth, _) = httpRequest(path: "/mcp/tree")
    expect(sUnauth == 401, "Unauthenticated /mcp/tree expected 401, got \(sUnauth)")

    // 3. Disallowed Origin returns 403
    let (sOrigin, _) = httpRequest(path: "/health", headers: ["Origin": "http://localhost.evil.com"])
    expect(sOrigin == 403, "Evil Origin expected 403, got \(sOrigin)")

    // 4. Authenticated /mcp/tree returns 200 + live nodes
    let authHeaders = ["Authorization": "Bearer \(server.sessionToken)", "Content-Type": "application/json"]
    let (sTree, dTree) = httpRequest(path: "/mcp/tree", headers: authHeaders)
    expect(sTree == 200, "Authenticated /mcp/tree expected 200, got \(sTree)")
    expect(String(data: dTree, encoding: .utf8)?.contains("Barley") == true, "/mcp/tree missing expected node")

    // 5. JSON-RPC 2.0 ping returns 200 + result:{}
    let pingBody = Data(#"{"jsonrpc":"2.0","id":7,"method":"ping"}"#.utf8)
    let (sPing, dPing) = httpRequest(path: "/mcp", method: "POST", headers: authHeaders, body: pingBody)
    expect(sPing == 200, "JSON-RPC ping expected 200, got \(sPing)")
    let jPing = (try? JSONSerialization.jsonObject(with: dPing) as? [String: Any]) ?? [:]
    expect((jPing["id"] as? Int) == 7 && jPing["result"] != nil, "JSON-RPC ping response malformed")

    // 6. Two same-second write_html calls without explicit ID get distinct IDs
    let writeBody = Data(#"{"name":"Card","html":"<div>Hi</div>"}"#.utf8)
    let (sW1, dW1) = httpRequest(path: "/mcp/write_html", method: "POST", headers: authHeaders, body: writeBody)
    let (sW2, dW2) = httpRequest(path: "/mcp/write_html", method: "POST", headers: authHeaders, body: writeBody)
    expect(sW1 == 200 && sW2 == 200, "write_html expected 200")
    let id1 = ((try? JSONSerialization.jsonObject(with: dW1) as? [String: Any])?["id"] as? String) ?? ""
    let id2 = ((try? JSONSerialization.jsonObject(with: dW2) as? [String: Any])?["id"] as? String) ?? ""
    expect(!id1.isEmpty && !id2.isEmpty && id1 != id2, "Same-second artboards must get unique IDs (\(id1) vs \(id2))")

    print("✓ LocalMCPServer Swift HTTP tests passed (/health, 401 /mcp/tree, 403 Origin, auth tree, ping, unique IDs)")
}

@main
enum PaperPadSwiftTests {
    static func main() {
        DispatchQueue.global(qos: .userInitiated).async {
            runProjectStoreTests()
            runLocalMCPServerTests()
            exit(0)
        }
        dispatchMain()
    }
}
