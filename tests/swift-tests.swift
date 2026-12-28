import Foundation

/// Checked-in Swift test suite for PaperPad's native storage & embedded HTTP/MCP server.
/// Compiled & executed directly in CI on macOS:
///   swiftc -parse-as-library Sources/Storage/ProjectStore.swift Sources/MCP/LocalMCPServer.swift tests/swift-tests.swift -o /tmp/paperpad-swift-tests
///   /tmp/paperpad-swift-tests

func expect(_ condition: Bool, _ message: String) {
    if !condition {
        fputs("FAIL: \(message)\n", stderr)
        exit(1)
    }
}

/// Preferences that live only in memory, so tests leave nothing behind.
final class MemoryDefaults: UserDefaults {
    private var values: [String: Any] = [:]
    override func set(_ value: Any?, forKey key: String) { values[key] = value }
    override func string(forKey key: String) -> String? { values[key] as? String }
}

/// Runs `body` with a store in its own temporary folder with its own preferences, never the real Documents/PaperProjects.
func withTemporaryStore(_ body: (ProjectStore, URL, UserDefaults) -> Void) {
    let id = "paperpad-tests-\(UUID().uuidString)"
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(id, isDirectory: true)
    let defaults = MemoryDefaults()
    defer { try? FileManager.default.removeItem(at: root) }
    body(ProjectStore(rootDir: root, defaults: defaults), root, defaults)
}

func runProjectStoreTests(_ store: ProjectStore) {
    let suffix = String(UUID().uuidString.prefix(6))
    let pA = "CITestA-\(suffix)"
    let pB = "CITestB-\(suffix)"
    let pC = "CITestC-\(suffix)"
    let legacySlash = "Login / Signup \(suffix)"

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

func describe(_ result: ProjectStore.LoadResult) -> String {
    switch result {
    case .loaded(let project): return "loaded \(project.name)"
    case .missing: return "missing"
    case .unreadable: return "unreadable"
    }
}

func runProjectLoadTests() {
    let fm = FileManager.default
    func write(_ text: String, _ root: URL, _ folder: String, age: TimeInterval = 0) {
        let dir = root.appendingPathComponent(folder, isDirectory: true)
        let file = dir.appendingPathComponent("project.paper.json")
        try! fm.createDirectory(at: dir, withIntermediateDirectories: true)
        try! Data(text.utf8).write(to: file)
        try! fm.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -age)], ofItemAtPath: file.path)
    }

    // 1. A project is saved back under a name that maps to the folder it was read from
    withTemporaryStore { store, root, _ in
        expect(describe(store.loadProjectForLaunch()) == "missing", "No projects at all must be 'missing'")
        expect(describe(store.loadProject(named: "Nope")) == "missing", "An unknown project must be 'missing'")

        _ = store.save(projectName: "Login / Signup", stateJSON: #"{"name":"Login / Signup"}"#, plainHTML: "")
        expect(describe(store.loadProject(named: "Login - Signup")) == "loaded Login / Signup", "The title with '/' must be kept")

        write(#"{"name":"Login / Signup"}"#, root, "Login - Signup 2")
        expect(describe(store.loadProject(named: "Login - Signup 2")) == "loaded Login - Signup 2", "A folder copied in Files must use its own name")
        write("not json", root, "Broken")
        expect(describe(store.loadProject(named: "Broken")) == "loaded Broken", "Invalid JSON is passed on for the canvas to refuse")
    }

    // 2. A file that exists but can't be read must never look like a new project
    withTemporaryStore { store, root, _ in
        let dir = root.appendingPathComponent("Barley", isDirectory: true)
        try! fm.createDirectory(at: dir, withIntermediateDirectories: true)
        try! Data([0xFF, 0xFE, 0x00, 0xD8]).write(to: dir.appendingPathComponent("project.paper.json"))
        expect(describe(store.loadProject(named: "Barley")) == "unreadable", "Non-UTF-8 state must be 'unreadable'")
        expect(describe(store.loadProjectForLaunch()) == "unreadable", "Launch must not treat an unreadable project as 'missing'")
    }

    // 3. Launch opens the last project, or the newest one left if that is gone
    withTemporaryStore { store, root, defaults in
        write(#"{"name":"Old"}"#, root, "Old", age: 500)
        write(#"{"name":"New"}"#, root, "New", age: 100)
        expect(describe(store.loadProjectForLaunch()) == "loaded New", "Without a last project, launch must open the newest")
        defaults.set("Old", forKey: "paper.lastProject")
        expect(describe(store.loadProjectForLaunch()) == "loaded Old", "Launch must open the last project")
        defaults.set("Deleted in Files", forKey: "paper.lastProject")
        expect(describe(store.loadProjectForLaunch()) == "loaded New", "A stale last project must fall back to the newest")
    }

    print("✓ ProjectStore load tests passed (copied folders, unreadable files, launch fallback)")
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

    // 5b. Streamable HTTP clients open GET /mcp for an event stream and must be told there isn't one, not handed JSON
    let (sStream, _) = httpRequest(path: "/mcp", headers: ["Accept": "text/event-stream"])
    expect(sStream == 405, "GET /mcp for an event stream expected 405, got \(sStream)")
    let (sInfo, dInfo) = httpRequest(path: "/mcp")
    expect(sInfo == 200 && String(data: dInfo, encoding: .utf8)?.contains("paper-for-ipad") == true, "GET /mcp discovery must keep working")

    // 5c. initialize answers with the client's protocol version when supported, otherwise the newest one here
    func negotiated(_ version: String) -> String? {
        let body = Data(#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"\#(version)"}}"#.utf8)
        let (_, data) = httpRequest(path: "/mcp", method: "POST", headers: authHeaders, body: body)
        let json = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
        return (json["result"] as? [String: Any])?["protocolVersion"] as? String
    }
    for (asked, expected) in [("2025-06-18", "2025-06-18"), ("2024-11-05", "2024-11-05"), ("2099-01-01", "2025-06-18")] {
        let got = negotiated(asked)
        expect(got == expected, "initialize for \(asked) expected \(expected), got \(got ?? "nothing")")
    }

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
            withTemporaryStore { store, _, _ in runProjectStoreTests(store) }
            runProjectLoadTests()
            runLocalMCPServerTests()
            exit(0)
        }
        dispatchMain()
    }
}
