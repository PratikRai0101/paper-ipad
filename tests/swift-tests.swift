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

    // 4b. A leading dot would make a hidden folder that never shows up in the project list
    for hidden in [".secret", "  .secret ", ".", "..", "..."] {
        expect(store.sanitizedFolderName(hidden) == nil, "\"\(hidden)\" must be rejected")
        expect(store.save(projectName: hidden, stateJSON: "{}", plainHTML: "") != nil, "Saving \"\(hidden)\" must fail")
        expect(store.renameProject(from: pA, to: hidden) != nil, "Renaming to \"\(hidden)\" must fail")
    }
    expect(store.loadProjectState(named: pA) != nil, "A refused rename must leave A in place")
    expect(store.sanitizedFolderName("v1.2 notes") == "v1.2 notes", "Dots inside a name must stay allowed")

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

func parseJSON(_ text: String) -> [String: Any] {
    (try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any]) ?? [:]
}

func ok(_ json: String, _ message: String) -> [String: Any] {
    let result = parseJSON(json)
    expect(result["ok"] as? Bool == true, "\(message): \(json)")
    return result
}

func runResourceTests() {
    let fm = FileManager.default
    func fails(_ json: String, _ message: String) {
        let result = parseJSON(json)
        expect(result["ok"] as? Bool == false && (result["error"] as? String)?.isEmpty == false, "\(message): \(json)")
    }
    func list(_ store: ProjectStore, parentId: String? = nil, archived: Bool = false, limit: Int? = nil) -> [[String: Any]] {
        ok(store.listResourcesJSON(parentId: parentId, includeArchived: archived, limit: limit), "list must succeed")["resources"] as? [[String: Any]] ?? []
    }
    func ids(_ rows: [[String: Any]]) -> Set<String> { Set(rows.compactMap { $0["id"] as? String }) }
    func matches(_ id: String, _ pattern: String) -> Bool { id.range(of: pattern, options: .regularExpression) != nil }

    // 1. Existing project folders are indexed with IDs that survive a relaunch
    withTemporaryStore { store, root, defaults in
        expect(store.save(projectName: "Login / Signup", stateJSON: #"{"name":"Login / Signup"}"#, plainHTML: "") == nil, "Save must succeed")
        try! fm.createDirectory(at: root.appendingPathComponent("_exports"), withIntermediateDirectories: true)
        let rows = list(store)
        expect(rows.count == 1, "Only real projects are indexed, got \(rows)")
        let id = rows[0]["id"] as! String
        expect(matches(id, "^file_[0-9a-f]{8}$"), "Unexpected file ID \(id)")
        expect(rows[0]["name"] as? String == "Login / Signup" && rows[0]["folderName"] as? String == "Login - Signup", "Title and directory must both be kept")
        expect(rows[0]["parentId"] is NSNull && rows[0]["archived"] as? Bool == false && rows[0]["updatedAt"] is Int, "Missing resource fields")
        expect(ids(list(ProjectStore(rootDir: root, defaults: defaults))) == [id], "IDs must be stable across launches")

        expect(store.renameProject(from: "Login / Signup", to: "Auth") == nil, "Rename must succeed")
        expect(store.folderName(forFileId: id) == "Auth", "renameProject must keep the ID")
        store.deleteProject(named: "Auth")
        expect(list(store).isEmpty, "A deleted project must leave the list")
        _ = store.save(projectName: "Auth", stateJSON: #"{"name":"Auth"}"#, plainHTML: "")
        expect(!ids(list(store)).contains(id), "A new project must not inherit a deleted one's ID")
    }

    // 2. Create folders and files, clone, and never overwrite
    withTemporaryStore { store, root, defaults in
        let folder = ok(store.createFolderJSON(name: "  Clients ", parentId: nil), "createFolder")
        let folderId = folder["id"] as! String
        expect(matches(folderId, "^folder_[0-9a-f]{8}$") && folder["name"] as? String == "Clients", "Unexpected folder \(folder)")
        fails(store.createFolderJSON(name: "X", parentId: "folder_missing"), "Unknown parent must fail")

        defaults.set("Current", forKey: "paper.lastProject")
        let file = ok(store.createFileJSON(name: "Home", parentId: folderId, cloneFileId: nil), "createFile")
        let fileId = file["id"] as! String
        expect(file["parentId"] as? String == folderId, "File must be created inside the folder")
        expect(parseJSON(store.loadProjectState(named: "Home") ?? "")["pages"] is [String: Any], "A blank file must be loadable by the canvas")
        fails(store.createFolderJSON(name: "X", parentId: fileId), "A file can't be a parent")
        fails(store.createFileJSON(name: "../escape", parentId: nil, cloneFileId: nil), "Traversal names must fail")

        defaults.set("Current", forKey: "paper.lastProject")
        _ = store.createFileJSON(name: "Other", parentId: nil, cloneFileId: nil)
        expect(defaults.string(forKey: "paper.lastProject") == "Current", "Creating a file must not change what opens at launch")
        let second = ok(store.createFileJSON(name: "Home", parentId: nil, cloneFileId: nil), "createFile with a taken name")
        expect(second["name"] as? String == "Home 2", "A taken name must get a number, got \(second)")

        _ = store.save(projectName: "Home", stateJSON: #"{"name":"Home","pages":{"page1":"<b>hi</b>"},"tokens":[1]}"#, plainHTML: "<b>hi</b>")
        let clone = ok(store.createFileJSON(name: "Home v2", parentId: nil, cloneFileId: fileId), "clone")
        expect(clone["id"] as? String != fileId, "A clone needs its own ID")
        let cloned = parseJSON(store.loadProjectState(named: "Home v2") ?? "")
        expect(cloned["name"] as? String == "Home v2" && (cloned["pages"] as? [String: String])?["page1"] == "<b>hi</b>" && cloned["tokens"] != nil, "Clone must copy content under its own name")
        let html = try! String(contentsOf: root.appendingPathComponent("Home v2/index.html"), encoding: .utf8)
        expect(html.contains("<title>Home v2 ") && html.contains("<b>hi</b>"), "Cloned HTML must have its own title")
        fails(store.createFileJSON(name: "Y", parentId: nil, cloneFileId: "file_missing"), "Cloning an unknown file must fail")
        for expected in ["Home Copy", "Home Copy 2"] {
            let unnamed = ok(store.createFileJSON(name: nil, parentId: nil, cloneFileId: fileId), "clone without a name")
            expect(unnamed["name"] as? String == expected, "An unnamed clone must be called \(expected), got \(unnamed)")
        }
        expect(parseJSON(store.loadProjectState(named: "Home Copy") ?? "")["name"] as? String == "Home Copy", "An unnamed clone must store its own title")
        let untitled = ok(store.createFileJSON(name: nil, parentId: nil, cloneFileId: nil), "createFile without a name")
        expect(untitled["name"] as? String == "Untitled", "A file without a name must be called Untitled, got \(untitled)")

        expect(ids(list(store, parentId: folderId)) == [fileId], "parentId must list only that folder's items")
        let truncated = ok(store.listResourcesJSON(parentId: nil, includeArchived: false, limit: 2), "limited list")
        expect((truncated["resources"] as? [Any])?.count == 2 && truncated["truncated"] as? Bool == true, "limit must truncate")
    }

    // 2b. `types` filters before `limit` is applied, and combines with a folder
    withTemporaryStore { store, _, _ in
        let folder = ok(store.createFolderJSON(name: "Work", parentId: nil), "createFolder")["id"] as! String
        let nested = ok(store.createFolderJSON(name: "Nested", parentId: folder), "createFolder")["id"] as! String
        let inside = ok(store.createFileJSON(name: "Inside", parentId: folder, cloneFileId: nil), "createFile")["id"] as! String
        let outside = ok(store.createFileJSON(name: "Outside", parentId: nil, cloneFileId: nil), "createFile")["id"] as! String
        func listed(_ types: [String], parentId: String? = nil, limit: Int? = nil) -> [String: Any] {
            ok(store.listResourcesJSON(parentId: parentId, includeArchived: false, limit: limit, types: types), "list \(types)")
        }
        func found(_ result: [String: Any]) -> Set<String> { ids(result["resources"] as? [[String: Any]] ?? []) }
        expect(found(listed(["file"])) == [inside, outside], "types [file] must list only files")
        expect(found(listed(["Folder"])) == [folder, nested], "types [folder] must list only folders")
        expect(found(listed(["file", "folder"])).count == 4 && found(listed([])).count == 4, "Both types, or none, must list everything")
        expect(found(listed(["file"], parentId: folder)) == [inside], "types must combine with a folder")
        let limited = listed(["folder"], limit: 2)
        expect(found(limited).count == 2 && limited["truncated"] == nil, "limit must count only matching items")
        fails(store.listResourcesJSON(parentId: nil, includeArchived: false, limit: nil, types: ["image"]), "An unknown type must fail")
    }

    // 3. Rename keeps the ID, moves the directory and refuses collisions
    withTemporaryStore { store, _, _ in
        let a = ok(store.createFileJSON(name: "A", parentId: nil, cloneFileId: nil), "create A")["id"] as! String
        _ = ok(store.createFileJSON(name: "B", parentId: nil, cloneFileId: nil), "create B")
        fails(store.renameResourceJSON(resourceId: a, name: "B"), "Renaming onto another project must fail")
        fails(store.renameResourceJSON(resourceId: a, name: ".."), "Renaming to a bad name must fail")
        fails(store.renameResourceJSON(resourceId: "file_missing", name: "C"), "Renaming an unknown ID must fail")
        expect(store.loadProjectState(named: "A") != nil && store.loadProjectState(named: "B") != nil, "Refused renames must leave both projects")
        let renamed = ok(store.renameResourceJSON(resourceId: a, name: "Cart / Checkout"), "rename")
        expect(renamed["id"] as? String == a && renamed["folderName"] as? String == "Cart - Checkout", "Unexpected rename \(renamed)")
        expect(describe(store.loadProject(named: "Cart - Checkout")) == "loaded Cart / Checkout", "The new title must be stored in the project")
        expect(store.loadProjectState(named: "A") == nil, "The old directory must be gone")
        let folder = ok(store.createFolderJSON(name: nil, parentId: nil), "unnamed folder")["id"] as! String
        expect(ok(store.renameResourceJSON(resourceId: folder, name: "Work"), "rename folder")["name"] as? String == "Work", "Folders must be renamable")
        for empty in ["", " \n"] {
            fails(store.renameResourceJSON(resourceId: folder, name: empty), "An empty folder name must fail")
            fails(store.renameResourceJSON(resourceId: a, name: empty), "An empty file name must fail")
        }
        fails(store.renameResourceJSON(resourceId: a, name: ".secret"), "A hidden file name must fail")
        fails(store.createFileJSON(name: ".secret", parentId: nil, cloneFileId: nil), "Creating a hidden file must fail")
        expect(Set(list(store).compactMap { $0["name"] as? String }) == ["Cart / Checkout", "B", "Work"], "Refused renames must change nothing")
    }

    // 4. Move is all or nothing and can't create a loop. Archiving covers everything nested.
    withTemporaryStore { store, _, _ in
        func folder(_ name: String, in parent: String? = nil) -> String { ok(store.createFolderJSON(name: name, parentId: parent), name)["id"] as! String }
        let outer = folder("Outer")
        let inner = folder("Inner", in: outer)
        let file = ok(store.createFileJSON(name: "Deep", parentId: nil, cloneFileId: nil), "create")["id"] as! String
        let other = ok(store.createFileJSON(name: "Other", parentId: nil, cloneFileId: nil), "create")["id"] as! String

        fails(store.moveResourcesJSON(resourceIds: [file, "file_missing"], parentId: inner), "One bad ID must fail the whole move")
        expect(list(store, parentId: inner).isEmpty, "Nothing may move when one ID is bad")
        fails(store.moveResourcesJSON(resourceIds: [outer], parentId: inner), "A folder can't go inside its own child")
        fails(store.moveResourcesJSON(resourceIds: [], parentId: inner), "An empty move must fail")
        let moved = ok(store.moveResourcesJSON(resourceIds: [file], parentId: inner), "move")
        expect((moved["moved"] as? [Any])?.count == 1 && ids(list(store, parentId: inner)) == [file], "File must be in the folder")
        let again = ok(store.moveResourcesJSON(resourceIds: [file], parentId: inner), "repeat move")
        expect((again["alreadyInFolder"] as? [Any])?.count == 1, "Items already there must be reported")

        _ = ok(store.setArchivedJSON(resourceIds: [outer], archived: true), "archive")
        expect(ids(list(store)) == [other], "Archiving a folder must hide everything inside it")
        expect(ids(list(store, archived: true)) == [outer, inner, file, other], "includeArchived must list everything")
        expect(store.loadProjectState(named: "Deep") != nil, "Archiving must not delete files")
        _ = ok(store.setArchivedJSON(resourceIds: [outer], archived: false), "unarchive")
        expect(ids(list(store)) == [outer, inner, file, other], "Unarchiving a folder must restore everything inside it")
        _ = ok(store.moveResourcesJSON(resourceIds: [file], parentId: nil), "move to top level")
        expect(list(store, parentId: inner).isEmpty, "A nil parent must move to the top level")

        // `parentId` is Paper Desktop's name for the folder. The other two are aliases.
        for key in ["parentId", "folderId", "targetFolderId"] {
            let args: [String: Any] = ["resourceIds": [file], key: inner]
            _ = ok(store.moveResourcesJSON(resourceIds: [file], parentId: ProjectStore.parentId(in: args)), "move with \(key)")
            expect(ids(list(store, parentId: inner)) == [file], "\(key) must name the folder to move into")
            _ = ok(store.moveResourcesJSON(resourceIds: [file], parentId: nil), "move back")
        }
        expect(ProjectStore.parentId(in: ["targetFolderId": outer, "folderId": outer, "parentId": inner]) == inner, "parentId must win over its aliases")
    }

    // 4b. An item restored out of a folder that stays archived moves to the top level
    withTemporaryStore { store, _, _ in
        let outer = ok(store.createFolderJSON(name: "Outer", parentId: nil), "createFolder")["id"] as! String
        let inner = ok(store.createFolderJSON(name: "Inner", parentId: outer), "createFolder")["id"] as! String
        let file = ok(store.createFileJSON(name: "Deep", parentId: inner, cloneFileId: nil), "createFile")["id"] as! String
        func parent(_ id: String) -> Any? { list(store, archived: true).first { $0["id"] as? String == id }?["parentId"] }

        _ = ok(store.setArchivedJSON(resourceIds: [outer], archived: true), "archive")
        let restored = ok(store.setArchivedJSON(resourceIds: [file], archived: false), "unarchive a nested file")
        expect((restored["resources"] as? [[String: Any]])?.first?["parentId"] is NSNull, "The result must report the new parentId, got \(restored)")
        expect(parent(file) is NSNull && ids(list(store)) == [file], "The file must be at the top level and nothing else restored")

        _ = ok(store.moveResourcesJSON(resourceIds: [file], parentId: inner), "move back")
        _ = ok(store.setArchivedJSON(resourceIds: [outer], archived: true), "archive again")
        _ = ok(store.setArchivedJSON(resourceIds: [inner], archived: false), "unarchive a nested folder")
        expect(parent(inner) is NSNull && parent(file) as? String == inner, "Only the restored folder moves; its contents stay inside it")

        _ = ok(store.moveResourcesJSON(resourceIds: [inner], parentId: outer), "move back")
        _ = ok(store.setArchivedJSON(resourceIds: [outer], archived: true), "archive again")
        _ = ok(store.setArchivedJSON(resourceIds: [file, inner, outer], archived: false), "unarchive all")
        expect(parent(inner) as? String == outer && parent(file) as? String == inner, "Folders restored in the same call must keep their items")
    }

    // 5. A damaged or tampered index never loses projects or reaches outside the projects folder
    withTemporaryStore { store, root, _ in
        _ = store.createFileJSON(name: "Safe", parentId: nil, cloneFileId: nil)
        let index = root.appendingPathComponent(".paper-resources.json")
        try! Data("{broken".utf8).write(to: index)
        expect(list(store).first?["name"] as? String == "Safe", "A damaged index must be rebuilt")
        let backups = try! fm.contentsOfDirectory(atPath: root.path).filter { $0.hasPrefix(".paper-resources.damaged-") }
        expect(backups.count == 1, "A damaged index must be kept for recovery")
        try! Data(#"{"version":1,"resources":[{"id":"file_00000001","type":"file","name":"x","archived":false,"updatedAt":0,"folderName":"../Outside"}]}"#.utf8).write(to: index)
        expect(store.folderName(forFileId: "file_00000001") == nil, "An index entry must not point outside the projects folder")
    }

    print("✓ ProjectStore resource tests passed (IDs, create, clone, rename, move, recursive archive, damaged index)")
}

func runHomeResourceTests() {
    func home(_ store: ProjectStore) -> [String: [String: Any]] {
        let rows = ok(store.listHomeResourcesJSON(), "home list")["resources"] as? [[String: Any]] ?? []
        return Dictionary(uniqueKeysWithValues: rows.map { ($0["id"] as! String, $0) })
    }
    func tags(_ row: [String: Any]?) -> [String]? { row?["tags"] as? [String] }

    // 1. Tags are normalized, limited, persisted and kept through a rename
    withTemporaryStore { store, root, defaults in
        let id = ok(store.createFileJSON(name: "Tagged", parentId: nil, cloneFileId: nil), "createFile")["id"] as! String
        func listed(_ store: ProjectStore) -> [String: Any]? {
            (parseJSON(store.listResourcesJSON(parentId: nil, includeArchived: true, limit: nil))["resources"] as? [[String: Any]])?.first
        }
        let index = root.appendingPathComponent(".paper-resources.json")
        expect(!(try! String(contentsOf: index, encoding: .utf8)).contains("\"tags\""), "An untagged index must look as it did before tags existed")
        expect(tags(home(store)[id]) == [] && listed(store)?["tags"] == nil, "Without tags, home lists [] and list_resources omits them")

        let updatedAt = home(store)[id]?["updatedAt"] as? Int
        let set = ok(store.setResourceTagsJSON(resourceId: id, tags: ["  iOS ", "ios", "", " \n", "Client Work", "IOS"]), "set tags")
        expect(tags(set["resource"] as? [String: Any]) == ["ios", "client work"], "Tags must be trimmed, lowercased and unique, got \(set)")
        expect(home(store)[id]?["updatedAt"] as? Int == updatedAt, "Tagging must not reorder recent projects")
        let reloaded = ProjectStore(rootDir: root, defaults: defaults)
        expect(tags(home(reloaded)[id]) == ["ios", "client work"] && tags(listed(reloaded)) == ["ios", "client work"], "Tags must survive a relaunch")
        expect(store.renameProject(from: "Tagged", to: "Renamed") == nil && tags(home(store)[id]) == ["ios", "client work"], "Tags must survive a rename")

        let unknown = parseJSON(store.setResourceTagsJSON(resourceId: "file_missing", tags: ["x"]))
        expect(unknown["ok"] as? Bool == false && unknown["error"] is String, "Tagging an unknown resource must fail")

        let long = String(repeating: "a", count: 40)
        _ = ok(store.setResourceTagsJSON(resourceId: id, tags: [long, long + "b"] + (1...20).map { "t\($0)" }), "many tags")
        let limited = tags(home(store)[id]) ?? []
        expect(limited.count == 12 && limited[0].count == 32 && limited[1] == "t1", "At most 12 tags of 32 characters, got \(limited)")
        let cleared = ok(store.setResourceTagsJSON(resourceId: id, tags: []), "clear tags")
        expect(tags(cleared["resource"] as? [String: Any]) == [] && tags(home(store)[id]) == [], "Tags must be clearable")
    }

    // 2. Folders, files and archived items are all listed, with previews and clean search text
    withTemporaryStore { store, _, _ in
        func save(_ pages: [String: String]) {
            let state: [String: Any] = ["name": "Shop", "activePage": "page2", "theme": "dark", "pages": pages]
            let json = String(decoding: try! JSONSerialization.data(withJSONObject: state), as: UTF8.self)
            expect(store.save(projectName: "Shop", stateJSON: json, plainHTML: "") == nil, "Save must succeed")
        }
        let outer = ok(store.createFolderJSON(name: "Outer", parentId: nil), "createFolder")["id"] as! String
        let inner = ok(store.createFolderJSON(name: "Inner", parentId: outer), "createFolder")["id"] as! String
        let file = ok(store.createFileJSON(name: "Shop", parentId: inner, cloneFileId: nil), "createFile")["id"] as! String
        let old = ok(store.createFileJSON(name: "Old", parentId: nil, cloneFileId: nil), "createFile")["id"] as! String
        _ = ok(store.setArchivedJSON(resourceIds: [old], archived: true), "archive")
        _ = ok(store.setResourceTagsJSON(resourceId: outer, tags: ["Clients"]), "tag a folder")
        let second = "<p>Total</p>"
        save([
            "page1": """
            <STYLE type="text/css">.hidden{color:red}</STYLE><script>if (a < b) { track("<p>secret</p>") }</script><!-- a > note -->
            <div class="ab-label">Cart</div><div data-rule="x > y" title='leak'><h1>Checkout\n  now</h1><span>Tom &amp; Jerry&nbsp;&lt;3 &amp;lt; 5 < 6 café</span></div>
            """,
            "page2": second
        ])

        let rows = home(store)
        expect(Set(rows.keys) == [outer, inner, file, old], "Everything must be listed, got \(rows.keys)")
        expect(rows[old]?["archived"] as? Bool == true && rows[file]?["archived"] as? Bool == false, "Archived state must be listed")
        expect(rows[outer]?["type"] as? String == "folder" && rows[outer]?["parentId"] is NSNull && rows[inner]?["parentId"] as? String == outer, "The folder tree must be listed")
        expect(tags(rows[outer]) == ["clients"] && tags(rows[inner]) == [], "tags must always be an array")
        expect(rows[outer]?["searchText"] == nil && rows[outer]?["folderName"] == nil, "Folders have no file fields")
        expect(rows[file]?["parentId"] as? String == inner && rows[file]?["folderName"] as? String == "Shop", "File fields are missing")
        expect(rows[file]?["previewHtml"] as? String == second && rows[file]?["thumbnail"] == nil, "The active page must be the preview")
        let text = rows[file]?["searchText"] as? String
        expect(text == "Cart Checkout now Tom & Jerry <3 &lt; 5 < 6 café Total", "Unexpected searchText: \(text ?? "nil")")
        expect(rows[old]?["searchText"] as? String == "", "A blank file has empty searchText")

        store.saveThumbnail(projectName: "Shop", jpegData: Data([1, 2, 3]))
        let withThumbnail = home(store)[file]
        expect(withThumbnail?["thumbnail"] as? String == "data:image/jpeg;base64,AQID" && withThumbnail?["previewHtml"] == nil, "A thumbnail replaces the preview")
        expect(withThumbnail?["searchText"] as? String == text, "Search text must not depend on the thumbnail")

        save(["page1": String(repeating: "<b>é&amp;</b>", count: 3000)])
        let long = home(store)[file]?["searchText"] as? String ?? ""
        expect(long.count == 2000 && long.hasPrefix("é& é&"), "An edit must update searchText, capped at 2000, got \(long.count)")
    }

    // 3. Folder names are cut at 120 characters, as Home does
    withTemporaryStore { store, _, _ in
        let long = String(repeating: "n", count: 300)
        let folder = ok(store.createFolderJSON(name: long, parentId: nil), "long folder name")
        expect((folder["name"] as? String)?.count == 120, "A new folder name must be cut at 120")
        let id = folder["id"] as! String
        _ = ok(store.renameResourceJSON(resourceId: id, name: "Short"), "rename folder")
        let renamed = ok(store.renameResourceJSON(resourceId: id, name: long), "rename folder")
        expect((renamed["name"] as? String)?.count == 120, "A renamed folder must be cut at 120")
    }

    print("✓ ProjectStore home tests passed (tags, folders, archive, previews, search text)")
}

func runStandaloneHTMLTests() {
    withTemporaryStore { store, root, _ in
        func html(_ name: String) -> String { try! String(contentsOf: root.appendingPathComponent("\(name)/index.html"), encoding: .utf8) }

        // 1. Tokens and the dark theme sent by the canvas
        let css = ":root { --color-primary: #ff0000; }"
        expect(store.save(projectName: "Dark", stateJSON: "{}", plainHTML: "<b>hi</b>", tokensCSS: css, theme: "dark") == nil, "Save must succeed")
        let dark = html("Dark")
        expect(dark.contains(#"<style id="paper-tokens">\#(css)</style>"#), "Tokens must be in index.html")
        expect(dark.contains("background:#282828") && !dark.contains("background:#EEEEEE"), "Dark theme must have the dark background")
        expect(dark.contains(#"data-theme="dark""#) && dark.contains("<b>hi</b>"), "Theme and content must be in index.html")

        // 2. A page color wins over the theme, but can't add CSS of its own
        _ = store.save(projectName: "Bg", stateJSON: "{}", plainHTML: "", theme: "dark", pageBg: "#123456")
        expect(html("Bg").contains("background:#123456"), "pageBg must be used")
        _ = store.save(projectName: "Bg", stateJSON: "{}", plainHTML: "", pageBg: "red;}</style><script>")
        expect(html("Bg").contains("background:#EEEEEE") && !html("Bg").contains("<script>"), "An unsafe pageBg must be ignored")
        _ = store.save(projectName: "Bg", stateJSON: "{}", plainHTML: "", tokensCSS: "--a: 1</style><script>")
        expect(html("Bg").components(separatedBy: "</style>").count == 3, "Tokens must not be able to close their <style>")

        // 3. Without them, the saved state has the same information
        let state = ##"{"theme":"dark","activePage":"p","pageColors":{"p":"#101112"},"tokens":[1,{"cssVar":"--gap","value":"8px"}]}"##
        _ = store.save(projectName: "State", stateJSON: state, plainHTML: "")
        expect(html("State").contains("--gap: 8px;") && html("State").contains("background:#101112"), "Tokens and page color must come from the state")
        _ = store.save(projectName: "Plain", stateJSON: "{}", plainHTML: "")
        expect(html("Plain").contains("background:#EEEEEE"), "Light must stay the default")
    }
    print("✓ Standalone index.html tests passed (tokens, theme, page color, fallback to state)")
}

/// Records when an event stream answers and when it ends.
final class StreamProbe: NSObject, URLSessionDataDelegate {
    let opened = DispatchSemaphore(value: 0)
    let closed = DispatchSemaphore(value: 0)
    var response: HTTPURLResponse?

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        self.response = response as? HTTPURLResponse
        opened.signal()
        completionHandler(.allow)
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) { closed.signal() }
}

func runMCPTransportTests() {
    let port: UInt16 = 4398
    let server = LocalMCPServer(port: port)
    let ready = DispatchSemaphore(value: 0)
    let removed = DispatchSemaphore(value: 0)
    var isReady = false
    var removedSession: String?
    var config = #"{"instructions":"Use the tools.","tools":[{"name":"get_basic_info","title":"Get basic info","annotations":{"readOnlyHint":true},"inputSchema":{"type":"object"}}]}"#

    server.onStateChanged = { live, _ in
        if live && !isReady { isReady = true; ready.signal() }
    }
    server.onGetServerConfig = { $0(config) }
    server.onCallTool = { sessionId, name, argsJSON, completion in
        if name == "plain" { return completion("just text") }
        let echo = "\(sessionId)|\(name)|\((parseJSON(argsJSON)["nodeId"] as? String) ?? "")"
        let result: [String: Any] = ["content": [["type": "text", "text": echo]], "isError": name == "broken"]
        completion(String(decoding: try! JSONSerialization.data(withJSONObject: result), as: UTF8.self))
        completion("a second answer must be ignored")
    }
    server.onRemoveSession = { removedSession = $0; removed.signal() }
    _ = server.start()
    defer { server.stop() }
    expect(ready.wait(timeout: .now() + 5) == .success, "MCP server failed to start on port \(port)")

    func request(_ method: String, session: String? = nil, body: String? = nil, accept: String = "application/json, text/event-stream", authorized: Bool = true) -> URLRequest {
        var req = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/mcp")!)
        req.httpMethod = method
        req.httpBody = body.map { Data($0.utf8) }
        req.setValue(accept, forHTTPHeaderField: "Accept")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if authorized { req.setValue("Bearer \(server.sessionToken)", forHTTPHeaderField: "Authorization") }
        if let session { req.setValue(session, forHTTPHeaderField: "Mcp-Session-Id") }
        return req
    }
    func send(_ req: URLRequest) -> (status: Int, session: String?, text: String) {
        let sem = DispatchSemaphore(value: 0)
        var out: (Int, String?, String) = (-1, nil, "")
        URLSession.shared.dataTask(with: req) { data, resp, _ in
            let http = resp as? HTTPURLResponse
            out = (http?.statusCode ?? -1, http?.value(forHTTPHeaderField: "Mcp-Session-Id"), String(decoding: data ?? Data(), as: UTF8.self))
            sem.signal()
        }.resume()
        expect(sem.wait(timeout: .now() + 5) == .success, "MCP request timed out")
        return out
    }
    func rpc(_ method: String, params: String = "{}", session: String? = nil) -> (status: Int, session: String?, text: String) {
        send(request("POST", session: session, body: #"{"jsonrpc":"2.0","id":1,"method":"\#(method)","params":\#(params)}"#))
    }
    func result(_ text: String) -> [String: Any] { parseJSON(text)["result"] as? [String: Any] ?? [:] }
    func firstText(_ text: String) -> String? { (result(text)["content"] as? [[String: Any]])?.first?["text"] as? String }

    // 1. Every initialize opens its own session and passes on the WebEngine's instructions
    let first = rpc("initialize", params: #"{"protocolVersion":"2025-03-26"}"#)
    let second = rpc("initialize")
    expect(first.session.flatMap(UUID.init(uuidString:)) != nil && first.session != second.session, "Each client needs its own session ID")
    expect(result(first.text)["protocolVersion"] as? String == "2025-03-26", "2025-03-26 must be supported")
    expect(result(first.text)["instructions"] as? String == "Use the tools.", "Instructions must reach the client")
    let invented = rpc("initialize", session: "made-up")
    expect(invented.session != "made-up", "Clients must not be able to choose a session ID")
    let session = first.session!

    // 2. Tools come from the callbacks, not from this server
    let tools = result(rpc("tools/list", session: session).text)["tools"] as? [[String: Any]] ?? []
    expect(tools.compactMap { $0["name"] as? String } == ["get_basic_info"], "tools/list must return the configured tools, got \(tools)")
    expect(tools.first?["title"] as? String == "Get basic info" && (tools.first?["annotations"] as? [String: Any])?["readOnlyHint"] as? Bool == true,
           "tools/list must keep title and annotations, got \(tools)")
    let call = rpc("tools/call", params: #"{"name":"get_node_info","arguments":{"nodeId":"n1"}}"#, session: session)
    expect(firstText(call.text) == "\(session)|get_node_info|n1", "tools/call must pass session, name and arguments, got \(call.text)")
    expect(call.session == session, "Responses must repeat the session ID")
    expect(result(rpc("tools/call", params: #"{"name":"broken"}"#, session: session).text)["isError"] as? Bool == true, "isError must reach the client")
    expect(firstText(rpc("tools/call", params: #"{"name":"plain"}"#, session: session).text) == "just text", "Plain text must be wrapped as content")

    // 3. Notifications, sessionless clients and batches
    expect(send(request("POST", session: session, body: #"{"jsonrpc":"2.0","method":"notifications/initialized"}"#)).status == 202, "Notifications expected 202")
    let sessionless = rpc("ping")
    expect(sessionless.status == 200 && sessionless.session != nil && rpc("ping", session: sessionless.session).status == 200, "Clients without a session must keep working")
    let batch = send(request("POST", session: session, body: #"[{"jsonrpc":"2.0","id":1,"method":"ping"},{"jsonrpc":"2.0","method":"notifications/x"},{"jsonrpc":"2.0","id":2,"method":"nope"}]"#))
    let answers = (try? JSONSerialization.jsonObject(with: Data(batch.text.utf8)) as? [[String: Any]]) ?? []
    expect(answers.compactMap { $0["id"] as? Int } == [1, 2] && answers.last?["error"] != nil, "Batch must answer each request, got \(batch.text)")

    // 4. Unknown sessions get 404, so clients know to initialize again
    let unknown = UUID().uuidString.lowercased()
    expect(send(request("GET", session: unknown, accept: "text/event-stream")).status == 404, "GET with an unknown session expected 404")
    expect(rpc("ping", session: unknown).status == 404, "POST with an unknown session expected 404")
    expect(send(request("DELETE", session: unknown)).status == 404, "DELETE with an unknown session expected 404")
    expect(send(request("DELETE", session: session, authorized: false)).status == 401, "DELETE without a token expected 401")
    expect(send(request("GET", session: session, authorized: false)).status == 401, "Event stream without a token expected 401")

    // 4b. An event stream needs a matching Accept. Without a session, it is 405.
    for accept in ["application/json", "text/html, application/json;q=0.9", "text/event-stream;q=0, application/json"] {
        expect(send(request("GET", session: session, accept: accept)).status == 406, "GET with a session and Accept \(accept) expected 406")
        let refused = send(request("GET", accept: accept))
        expect(refused.status == 406 && !refused.text.contains("paper-for-ipad"), "GET without a session and Accept \(accept) expected 406, not a discovery document")
    }
    for accept in ["*/*", "text/event-stream", "application/json, text/event-stream", "Text/Event-Stream; q=0.5"] {
        expect(send(request("GET", accept: accept)).status == 405, "GET without a session and Accept \(accept) expected 405")
    }
    for accept in ["*/*", "application/json, text/event-stream"] {
        let wide = StreamProbe()
        let wideStreams = URLSession(configuration: .ephemeral, delegate: wide, delegateQueue: nil)
        wideStreams.dataTask(with: request("GET", session: session, accept: accept)).resume()
        expect(wide.opened.wait(timeout: .now() + 5) == .success && wide.response?.statusCode == 200, "Accept \(accept) must open the stream")
        wideStreams.invalidateAndCancel()
    }

    // 5. A session has an event stream, and DELETE ends both
    let probe = StreamProbe()
    let streams = URLSession(configuration: .ephemeral, delegate: probe, delegateQueue: nil)
    streams.dataTask(with: request("GET", session: session, accept: "text/event-stream")).resume()
    expect(probe.opened.wait(timeout: .now() + 5) == .success, "Event stream must open")
    expect(probe.response?.statusCode == 200 && probe.response?.value(forHTTPHeaderField: "Content-Type") == "text/event-stream", "Event stream expected 200 text/event-stream")
    expect(probe.closed.wait(timeout: .now() + 0.3) == .timedOut, "Event stream must stay open")
    expect(send(request("DELETE", session: session)).status == 202, "DELETE expected 202")
    expect(removed.wait(timeout: .now() + 5) == .success && removedSession == session, "onRemoveSession must receive the session")
    expect(probe.closed.wait(timeout: .now() + 5) == .success, "DELETE must end the event stream")
    streams.invalidateAndCancel()
    expect(rpc("ping", session: session).status == 404, "A deleted session must be gone")
    expect(rpc("ping", session: second.session).status == 200, "Other sessions must stay open")

    // 6. Without a usable config the built-in tools are offered
    config = ""
    expect(rpc("tools/list").text.contains("paper_get_tree"), "An empty config must fall back to the built-in tools")

    print("✓ MCP transport tests passed (sessions, event stream, DELETE, batch, generic tools/list and tools/call)")
}

func runLinkTests() {
    for (raw, file, page) in [
        ("file_1", "file_1", nil),
        (" file_1 ", "file_1", nil),
        ("/file/file_1", "file_1", nil),
        ("/file/file_1/", "file_1", nil),
        ("/file/file_1/page2", "file_1", "page2"),
        ("https://app.paper.design/file/file_1", "file_1", nil),
        ("https://app.paper.design/file/file_1/page2?x=1#y", "file_1", "page2"),
        ("https://app.paper.design/other/file_1", "https://app.paper.design/other/file_1", nil),
        ("/file/", "/file/", nil)
    ] as [(String, String, String?)] {
        let got = ProjectStore.parseOpenFileTarget(raw)
        expect(got.fileId == file && got.pageId == page, "parseOpenFileTarget(\(raw)) got \(got)")
    }

    let link = ProjectStore.parseDeepLink(URL(string: "paper://open/Login%20%2F%20Signup?page=page2&node=a+b%2B1")!)
    expect(link?.project == "Login / Signup" && link?.pageId == "page2" && link?.nodeId == "a b+1", "parseDeepLink got \(String(describing: link))")
    let bare = ProjectStore.parseDeepLink(URL(string: "paper://open/Barley?page=")!)
    expect(bare?.project == "Barley" && bare?.pageId == nil && bare?.nodeId == nil, "parseDeepLink without IDs got \(String(describing: bare))")
    for other in ["paper://open", "paper://open/", "paper://delete/Barley", "https://open/Barley"] {
        expect(ProjectStore.parseDeepLink(URL(string: other)!) == nil, "parseDeepLink should refuse \(other)")
    }
    print("✓ open_file targets and paper:// links are parsed")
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

    var lastHeaders: [String] = []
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
            lastHeaders = (resp as? HTTPURLResponse)?.allHeaderFields.keys.compactMap { $0 as? String } ?? []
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

    // 3b. No browser may reach MCP: any Origin, even a local one, and every preflight gets 403 without CORS headers
    let token = "Bearer \(server.sessionToken)"
    for origin in ["http://localhost:3000", "http://127.0.0.1:\(testPort)", "https://paper.design", "paper-app://local", "null"] {
        for (method, path) in [("POST", "/mcp"), ("GET", "/mcp"), ("DELETE", "/mcp"), ("OPTIONS", "/mcp"), ("GET", "/mcp/tree"), ("POST", "/")] {
            let (status, _) = httpRequest(path: path, method: method, headers: ["Origin": origin, "Authorization": token])
            expect(status == 403, "\(method) \(path) from \(origin) expected 403, got \(status)")
        }
    }
    let (sPreflight, _) = httpRequest(path: "/mcp", method: "OPTIONS")
    expect(sPreflight == 403 && !lastHeaders.contains { $0.lowercased().hasPrefix("access-control-") }, "OPTIONS /mcp expected 403 without CORS headers, got \(sPreflight)")

    let (sHealthPreflight, _) = httpRequest(path: "/health", method: "OPTIONS")
    expect(sHealthPreflight == 403, "OPTIONS /health expected 403, got \(sHealthPreflight)")
    let (sHealthAgain, _) = httpRequest(path: "/health")
    expect(sHealthAgain == 200, "GET /health expected 200 without an Origin, got \(sHealthAgain)")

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

    // 5b. GET /mcp without an Mcp-Session-Id is refused with 405 so clients initialize first (with a session it opens an event stream)
    let (sStream, _) = httpRequest(path: "/mcp", headers: ["Accept": "text/event-stream"])
    expect(sStream == 405, "GET /mcp for an event stream expected 405, got \(sStream)")
    let (sInfo, dInfo) = httpRequest(path: "/mcp")
    expect(sInfo == 405 && !String(decoding: dInfo, as: UTF8.self).contains("paper-for-ipad"), "GET /mcp expected 405 without a discovery document, got \(sInfo)")

    // 5b2. Unmatched non-POST methods/paths reach the 404 handler instead of failing JSON parsing first
    for (method, path) in [("GET", "/unknown"), ("GET", "/mcp/write_html"), ("PUT", "/mcp/tree"), ("POST", "/unknown")] {
        let (status, body) = httpRequest(path: path, method: method, headers: authHeaders, body: method == "POST" ? Data() : nil)
        expect(status == 404, "\(method) \(path) expected 404, got \(status)")
        expect(!String(decoding: body, as: UTF8.self).contains("Invalid JSON body"), "\(method) \(path) must not report Invalid JSON body")
    }

    // 5c. initialize answers with the client's protocol version when supported, otherwise the newest one here
    func negotiated(_ version: String) -> String? {
        let body = Data(#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"\#(version)"}}"#.utf8)
        let (_, data) = httpRequest(path: "/mcp", method: "POST", headers: authHeaders, body: body)
        let json = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
        return (json["result"] as? [String: Any])?["protocolVersion"] as? String
    }
    for (asked, expected) in [("2025-11-25", "2025-11-25"), ("2025-06-18", "2025-06-18"), ("2025-03-26", "2025-03-26"), ("2024-11-05", "2024-11-05"), ("2099-01-01", "2025-11-25")] {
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

    // 7. Remote image URL guard blocks loopback, private LAN, link-local, mDNS, and non-http schemes
    for allowed in [
        "https://images.example.com/photo.png", "http://93.184.216.34/a.jpg",
        "https://[2606:4700:4700::1111]/a.png", "http://[::ffff:8.8.8.8]/a.png"
    ] {
        expect(LocalMCPServer.isPublicRemoteImageURL(URL(string: allowed)!), "Expected public image URL allowed: \(allowed)")
    }
    for blocked in [
        "http://127.0.0.1:4318/health", "http://localhost/a.png", "http://sub.localhost/a.png",
        "http://localhost./a.png", "http://127.1/a.png", "http://0x7f000001/a.png",
        "http://2130706433/a.png", "http://0177.0.0.1/a.png",
        "http://10.0.0.1/a.png", "http://172.16.5.4/a.png", "http://192.168.1.1/a.png",
        "http://169.254.169.254/latest/meta-data/", "http://100.64.0.1/a.png",
        "http://[::1]:4318/health", "http://[fe80::1]/a.png", "http://[fd00::1]/a.png",
        "http://[0:0:0:0:0:ffff:127.0.0.1]/a.png", "http://[ff02::1]/a.png", "http://[::0:1]/a.png",
        "http://myipad.local/a.png", "file:///etc/passwd"
    ] {
        expect(!LocalMCPServer.isPublicRemoteImageURL(URL(string: blocked)!), "Expected private/local URL blocked: \(blocked)")
    }

    print("✓ LocalMCPServer Swift HTTP tests passed (/health, 401 /mcp/tree, 403 Origin and preflight, protocol versions, auth tree, ping, unique IDs, 404 fallthrough, image URL guard)")
}

func runLocalMCPServerLifecycleTests() {
    let port: UInt16 = 4401
    let server = LocalMCPServer(port: port)
    let ready = DispatchSemaphore(value: 0)
    server.onStateChanged = { live, _ in
        if live { ready.signal() }
    }

    // restartIfNeeded() while a listener is still starting must leave it in flight to finish becoming ready.
    _ = server.start()
    server.restartIfNeeded()
    server.restartIfNeeded()
    expect(ready.wait(timeout: .now() + 5) == .success, "Server failed to become ready after restartIfNeeded during start")
    expect(server.isListening, "Server must report listening once ready")

    // stop() clears listening immediately and a cancelled listener must not flip it back afterwards.
    server.stop()
    expect(!server.isListening, "stop() must clear isListening immediately")
    Thread.sleep(forTimeInterval: 0.2)
    expect(!server.isListening, "A cancelled listener must not flip isListening back")

    // restartIfNeeded() from idle starts again.
    server.restartIfNeeded()
    expect(ready.wait(timeout: .now() + 5) == .success, "restartIfNeeded() from idle must restart the server")
    expect(server.isListening, "Restarted server must report listening")

    // Repeated stop/start cycles keep listener and isListening coherent.
    for _ in 0..<3 {
        server.stop()
        expect(!server.isListening, "stop() must always clear isListening")
        // Give the cancelled listener time to release the port before binding it again.
        Thread.sleep(forTimeInterval: 0.2)
        _ = server.start()
        expect(ready.wait(timeout: .now() + 5) == .success, "Server failed to restart after stop")
        expect(server.isListening, "Server must report listening after each start")
    }

    // Stopping before ready must not leave a stale ready callback marking it live.
    server.stop()
    Thread.sleep(forTimeInterval: 0.2)
    _ = server.start()
    server.stop()
    Thread.sleep(forTimeInterval: 0.2)
    expect(!server.isListening, "Stopping a starting listener must leave it not listening")

    print("✓ LocalMCPServer lifecycle tests passed (start/stop/restart state safety)")
}

@main
enum PaperPadSwiftTests {
    static func main() {
        DispatchQueue.global(qos: .userInitiated).async {
            withTemporaryStore { store, _, _ in runProjectStoreTests(store) }
            runProjectLoadTests()
            runResourceTests()
            runHomeResourceTests()
            runStandaloneHTMLTests()
            runLinkTests()
            runLocalMCPServerTests()
            runMCPTransportTests()
            runLocalMCPServerLifecycleTests()
            exit(0)
        }
        dispatchMain()
    }
}
