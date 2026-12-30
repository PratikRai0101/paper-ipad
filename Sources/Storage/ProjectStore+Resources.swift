import Foundation

extension ProjectStore {
    // MARK: - File & folder resources

    /// The file and page meant by an `open_file` ID: a bare ID, `/file/<id>`, `/file/<id>/<pageId>`, or a full URL with such a path.
    /// Anything else is returned unchanged, so looking it up fails with a normal "not found".
    static func parseOpenFileTarget(_ raw: String) -> (fileId: String, pageId: String?) {
        let target = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard target.contains("/"), let path = URLComponents(string: target)?.percentEncodedPath else { return (target, nil) }
        let segments = path.split(separator: "/").map { $0.removingPercentEncoding ?? String($0) }
        guard segments.count >= 2, segments[0] == "file" else { return (target, nil) }
        return (segments[1], segments.count > 2 ? segments[2] : nil)
    }

    /// The parts of a link made by "Copy link": `paper://open/<project name>?page=<id>&node=<id>`. Nil for any other URL.
    static func parseDeepLink(_ url: URL) -> (project: String, pageId: String?, nodeId: String?)? {
        guard var link = URLComponents(url: url, resolvingAgainstBaseURL: false),
              link.scheme?.lowercased() == "paper", link.host?.lowercased() == "open",
              // Decoded only after the leading "/" is gone, because a project name can hold an encoded "/"
              let project = String(link.percentEncodedPath.dropFirst()).removingPercentEncoding, !project.isEmpty else { return nil }
        // URLSearchParams writes spaces as "+"
        link.percentEncodedQuery = link.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%20")
        func value(_ name: String) -> String? {
            link.queryItems?.first { $0.name == name }?.value.flatMap { $0.isEmpty ? nil : $0 }
        }
        return (project, value("page"), value("node"))
    }

    /// One entry of `.paper-resources.json`. Folders exist only in this index; files point at a real project directory.
    private struct Resource: Codable, Equatable {
        var id: String
        var type: String
        var name: String
        var parentId: String?
        var archived: Bool
        var updatedAt: Int
        var folderName: String?
        /// Nil when there are none, including in every index written before tags existed.
        var tags: [String]?

        var isFolder: Bool { type == "folder" }
    }

    private struct ResourceIndex: Codable {
        var version = 1
        var resources: [Resource]
    }

    private struct ResourceError: Error {
        let message: String
        init(_ message: String) { self.message = message }
    }

    private static let defaultListLimit = 50
    private static let maxListLimit = 200
    private static let maxFolderNameLength = 120
    private static let maxTags = 12
    private static let maxTagLength = 32
    private static let maxSearchTextLength = 2000

    private var resourceIndexURL: URL { rootDir.appendingPathComponent(".paper-resources.json") }

    private static func milliseconds(_ date: Date = Date()) -> Int {
        Int(date.timeIntervalSince1970 * 1000)
    }

    private func stateURL(inFolder folder: String) -> URL {
        rootDir.appendingPathComponent(folder, isDirectory: true).appendingPathComponent("project.paper.json")
    }

    /// Returns nil when an index exists but can't be read right now, so callers never replace it with an empty one.
    private func readResourceIndex() -> [Resource]? {
        guard fm.fileExists(atPath: resourceIndexURL.path) else { return [] }
        guard let data = try? Data(contentsOf: resourceIndexURL) else { return nil }
        if let index = try? JSONDecoder().decode(ResourceIndex.self, from: data) { return index.resources }
        // Damaged index: keep a copy for recovery and rebuild from the folders on disk
        let backup = rootDir.appendingPathComponent(".paper-resources.damaged-\(Self.milliseconds()).json")
        do { try fm.moveItem(at: resourceIndexURL, to: backup) } catch { return nil }
        return []
    }

    private func writeResourceIndex(_ resources: [Resource]) -> Bool {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        guard let data = try? encoder.encode(ResourceIndex(resources: resources)) else { return false }
        return (try? data.write(to: resourceIndexURL, options: .atomic)) != nil
    }

    private func newResourceID(_ prefix: String, in resources: [Resource]) -> String {
        while true {
            let id = "\(prefix)_" + String(format: "%08x", UInt32.random(in: .min ... .max))
            if !resources.contains(where: { $0.id == id }) { return id }
        }
    }

    /// Loads the index and brings it in line with the project folders on disk, including changes made in Apple Files.
    private func syncedResources() -> [Resource]? {
        guard let stored = readResourceIndex(),
              let items = try? fm.contentsOfDirectory(at: rootDir, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles]) else {
            return nil
        }
        var onDisk: [String: Int] = [:]
        for url in items {
            let folder = url.lastPathComponent
            guard let date = (try? fm.attributesOfItem(atPath: stateURL(inFolder: folder).path))?[.modificationDate] as? Date else { continue }
            onDisk[folder] = Self.milliseconds(date)
        }

        var seenFolders = Set<String>()
        var seenIDs = Set<String>()
        var resources: [Resource] = []
        for var item in stored where seenIDs.insert(item.id).inserted {
            if !item.isFolder {
                // Only names found in the directory listing are kept, so an edited index can't point outside `rootDir`
                guard let folder = item.folderName, let modified = onDisk[folder], seenFolders.insert(folder).inserted else { continue }
                if modified > item.updatedAt {
                    item.updatedAt = modified
                    item.name = titleOnDisk(folder: folder)
                }
            }
            resources.append(item)
        }
        for (folder, modified) in onDisk.sorted(by: { $0.key < $1.key }) where !seenFolders.contains(folder) {
            resources.append(Resource(
                id: newResourceID("file", in: resources), type: "file", name: titleOnDisk(folder: folder),
                parentId: nil, archived: false, updatedAt: modified, folderName: folder
            ))
        }
        let folderIDs = Set(resources.filter(\.isFolder).map(\.id))
        for i in resources.indices {
            if let parent = resources[i].parentId, !folderIDs.contains(parent) { resources[i].parentId = nil }
        }
        if resources != stored { _ = writeResourceIndex(resources) }
        return resources
    }

    /// Brings the index in line with disk for callers that only need the side effect.
    func syncResources() { _ = syncedResources() }

    private func titleOnDisk(folder: String) -> String {
        guard let state = try? String(contentsOf: stateURL(inFolder: folder), encoding: .utf8) else { return folder }
        return displayName(inState: state, folder: folder)
    }

    /// Keeps a project's ID when its directory is renamed.
    func relinkResource(fromFolder old: String, toFolder new: String, name: String) {
        guard var resources = readResourceIndex() else { return }
        resources.removeAll { $0.folderName == new }
        guard let i = resources.firstIndex(where: { $0.folderName == old }) else { return }
        resources[i].folderName = new
        resources[i].name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        resources[i].updatedAt = Self.milliseconds()
        _ = writeResourceIndex(resources)
    }

    /// Runs one change against a fresh index. The index is written only if `change` doesn't throw.
    private func updateResources(_ change: (inout [Resource]) throws -> [String: Any]) -> String {
        do {
            guard var resources = syncedResources() else { throw ResourceError("Could not read the project list. Nothing was changed.") }
            let before = resources
            var result = try change(&resources)
            if resources != before, !writeResourceIndex(resources) {
                throw ResourceError("Could not save the project list.")
            }
            result["ok"] = true
            return Self.encode(result)
        } catch {
            let message = (error as? ResourceError)?.message ?? error.localizedDescription
            return Self.encode(["ok": false, "error": message])
        }
    }

    private static func encode(_ object: [String: Any]) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys, .withoutEscapingSlashes]) else {
            return #"{"ok":false,"error":"Could not encode the result"}"#
        }
        return String(decoding: data, as: UTF8.self)
    }

    private func describe(_ item: Resource) -> [String: Any] {
        var row: [String: Any] = [
            "id": item.id, "type": item.type, "name": item.name,
            "parentId": item.parentId ?? NSNull(), "archived": item.archived, "updatedAt": item.updatedAt
        ]
        if let folder = item.folderName { row["folderName"] = folder }
        if let tags = item.tags { row["tags"] = tags }
        return row
    }

    private func checkedParent(_ parentId: String?, in resources: [Resource]) throws -> String? {
        guard let parentId, !parentId.isEmpty else { return nil }
        guard let parent = resources.first(where: { $0.id == parentId }) else { throw ResourceError("Folder not found: \(parentId)") }
        guard parent.isFolder else { throw ResourceError("\(parentId) is a file, not a folder.") }
        return parentId
    }

    private func checkedIndices(_ ids: [String], in resources: [Resource]) throws -> [Int] {
        guard !ids.isEmpty else { throw ResourceError("No resource IDs were given.") }
        var seen = Set<String>()
        return try ids.filter { seen.insert($0).inserted }.map { id in
            guard let i = resources.firstIndex(where: { $0.id == id }) else {
                throw ResourceError("Resource not found: \(id). Nothing was changed.")
            }
            return i
        }
    }

    /// The given IDs plus everything nested inside them.
    private func withDescendants(_ ids: Set<String>, in resources: [Resource]) -> Set<String> {
        var found = ids
        var grew = true
        while grew {
            grew = false
            for item in resources {
                if let parent = item.parentId, found.contains(parent), found.insert(item.id).inserted { grew = true }
            }
        }
        return found
    }

    /// Adds " 2", " 3"... until the name maps to a directory that doesn't exist yet.
    private func unusedFileName(_ base: String) throws -> String {
        guard sanitizedFolderName(base) != nil else { throw ResourceError("Invalid project name \"\(base)\".") }
        var candidate = base
        var n = 2
        while let folder = sanitizedFolderName(candidate), fm.fileExists(atPath: rootDir.appendingPathComponent(folder).path) {
            candidate = "\(base) \(n)"
            n += 1
        }
        return candidate
    }

    /// The directory name to pass to `loadProject(named:)` for a file resource.
    func folderName(forFileId fileId: String) -> String? {
        syncedResources()?.first { $0.id == fileId && !$0.isFolder }?.folderName
    }

    /// The file resource ID for a project name, if that project has been saved.
    func fileId(forProject name: String) -> String? {
        guard let folder = sanitizedFolderName(name) else { return nil }
        return syncedResources()?.first { $0.folderName == folder }?.id
    }

    /// Lists resources, most recently updated first. Without `parentId`, items from every folder are included.
    /// `types` keeps only "file" or "folder" items; an empty list keeps both.
    func listResourcesJSON(parentId: String?, includeArchived: Bool, limit: Int?, types: [String] = []) -> String {
        updateResources { resources in
            let parent = try checkedParent(parentId, in: resources)
            let wanted = Set(types.map { $0.lowercased() })
            if let unknown = wanted.subtracting(["file", "folder"]).sorted().first {
                throw ResourceError("Unknown resource type \"\(unknown)\". Use \"file\" or \"folder\".")
            }
            let matches = resources
                .filter { (includeArchived || !$0.archived) && (parent == nil || $0.parentId == parent) && (wanted.isEmpty || wanted.contains($0.type)) }
                .sorted { ($0.updatedAt, $0.id) > ($1.updatedAt, $1.id) }
            let count = min(max(limit ?? Self.defaultListLimit, 1), Self.maxListLimit)
            var result: [String: Any] = ["resources": matches.prefix(count).map(describe)]
            if matches.count > count { result["truncated"] = true }
            return result
        }
    }

    func createFolderJSON(name: String?, parentId: String?) -> String {
        updateResources { resources in
            let parent = try checkedParent(parentId, in: resources)
            let clean = Self.cleanName(name, limit: Self.maxFolderNameLength)
            let folder = Resource(
                id: newResourceID("folder", in: resources), type: "folder", name: clean.isEmpty ? "Untitled project" : clean,
                parentId: parent, archived: false, updatedAt: Self.milliseconds(), folderName: nil
            )
            resources.append(folder)
            return describe(folder)
        }
    }

    /// Creates a blank project, or a copy of `cloneFileId`. A name that is already taken gets a number added.
    func createFileJSON(name: String?, parentId: String?, cloneFileId: String?) -> String {
        updateResources { resources in
            let parent = try checkedParent(parentId, in: resources)
            var source: Resource?
            if let cloneFileId, !cloneFileId.isEmpty {
                source = resources.first { $0.id == cloneFileId && !$0.isFolder }
                if source == nil { throw ResourceError("File to clone not found: \(cloneFileId)") }
            }
            let asked = Self.cleanName(name, limit: Self.maxFileNameLength)
            let fallback = source.map { Self.cleanName("\($0.name) Copy", limit: Self.maxFileNameLength) } ?? "Untitled"
            let title = try unusedFileName(asked.isEmpty ? fallback : asked)
            guard let folder = sanitizedFolderName(title) else { throw ResourceError("Invalid project name \"\(title)\".") }

            if let source, let sourceFolder = source.folderName {
                guard let original = try? Data(contentsOf: stateURL(inFolder: sourceFolder)),
                      let copy = state(original, renamedTo: title) else {
                    throw ResourceError("Could not read \"\(source.name)\", so it was not cloned.")
                }
                let from = rootDir.appendingPathComponent(sourceFolder, isDirectory: true)
                let to = rootDir.appendingPathComponent(folder, isDirectory: true)
                do {
                    try fm.copyItem(at: from, to: to)
                    try copy.write(to: stateURL(inFolder: folder), options: .atomic)
                    let htmlURL = to.appendingPathComponent("index.html")
                    if var html = try? String(contentsOf: htmlURL, encoding: .utf8),
                       let open = html.range(of: "<title>"),
                       let close = html.range(of: "</title>", range: open.upperBound..<html.endIndex) {
                        html.replaceSubrange(open.upperBound..<close.lowerBound, with: "\(Self.escapeHTML(title)) — Exported from Paper for iPad")
                        try Data(html.utf8).write(to: htmlURL, options: .atomic)
                    }
                } catch {
                    try? fm.removeItem(at: to) // `folder` was unused before this call
                    throw ResourceError("Could not clone \"\(source.name)\": \(error.localizedDescription)")
                }
            } else {
                let blank = Self.encode([
                    "version": 1, "name": title, "theme": "light", "activePage": "page1",
                    "pageMeta": [["id": "page1", "title": "Page 1"]], "pages": ["page1": ""]
                ])
                if let error = writeProject(projectName: title, stateJSON: blank, plainHTML: "") { throw ResourceError(error) }
            }
            let file = Resource(
                id: newResourceID("file", in: resources), type: "file", name: title,
                parentId: parent, archived: false, updatedAt: Self.milliseconds(), folderName: folder
            )
            resources.append(file)
            return describe(file)
        }
    }

    /// Renames a file (and its directory) or a folder. Like `renameProject`, never overwrites another project.
    func renameResourceJSON(resourceId: String, name: String) -> String {
        updateResources { resources in
            let i = try checkedIndices([resourceId], in: resources)[0]
            let isFolder = resources[i].isFolder
            let clean = Self.cleanName(name, limit: isFolder ? Self.maxFolderNameLength : Self.maxFileNameLength)
            guard !clean.isEmpty else { throw ResourceError("The new name is empty. Nothing was renamed.") }
            guard clean != resources[i].name else { return describe(resources[i]) }

            if !isFolder, let old = resources[i].folderName {
                guard let new = sanitizedFolderName(clean) else { throw ResourceError("Invalid project name \"\(clean)\".") }
                let oldDir = rootDir.appendingPathComponent(old, isDirectory: true)
                let newDir = rootDir.appendingPathComponent(new, isDirectory: true)
                if new != old {
                    guard !fm.fileExists(atPath: newDir.path) else { throw ResourceError("A project named \"\(new)\" already exists.") }
                    do { try fm.moveItem(at: oldDir, to: newDir) } catch {
                        throw ResourceError("Could not rename project: \(error.localizedDescription)")
                    }
                    if defaults.string(forKey: "paper.lastProject") == old { defaults.set(new, forKey: "paper.lastProject") }
                }
                // An unreadable state file is left alone: the directory name is then used as the title
                if let data = try? Data(contentsOf: stateURL(inFolder: new)), let renamed = state(data, renamedTo: clean) {
                    try? renamed.write(to: stateURL(inFolder: new), options: .atomic)
                }
                resources[i].folderName = new
            }
            resources[i].name = clean
            resources[i].updatedAt = Self.milliseconds()
            return describe(resources[i])
        }
    }

    /// Moves items into a folder, or to the top level when `parentId` is nil. Moves everything or nothing.
    func moveResourcesJSON(resourceIds: [String], parentId: String?) -> String {
        updateResources { resources in
            let parent = try checkedParent(parentId, in: resources)
            let indices = try checkedIndices(resourceIds, in: resources)
            if let parent, withDescendants(Set(resourceIds), in: resources).contains(parent) {
                throw ResourceError("A folder can't be moved into itself or a folder inside it. Nothing was moved.")
            }
            let (already, moving) = (indices.filter { resources[$0].parentId == parent }, indices.filter { resources[$0].parentId != parent })
            for i in moving {
                resources[i].parentId = parent
                resources[i].updatedAt = Self.milliseconds()
            }
            return [
                "parentId": parent ?? NSNull(),
                "moved": moving.map { describe(resources[$0]) },
                "alreadyInFolder": already.map { describe(resources[$0]) }
            ]
        }
    }

    /// Archives or restores items together with everything inside them. Nothing is removed from disk.
    /// A restored item whose folder stays archived moves to the top level, or it would remain out of sight.
    func setArchivedJSON(resourceIds: [String], archived: Bool) -> String {
        updateResources { resources in
            _ = try checkedIndices(resourceIds, in: resources)
            let ids = withDescendants(Set(resourceIds), in: resources)
            let stillArchived = archived ? [] : Set(resources.filter { $0.archived && !ids.contains($0.id) }.map(\.id))
            var changed: [[String: Any]] = []
            for i in resources.indices where ids.contains(resources[i].id) {
                let lift = resources[i].parentId.map(stillArchived.contains) ?? false
                if resources[i].archived != archived || lift {
                    resources[i].archived = archived
                    if lift { resources[i].parentId = nil }
                    resources[i].updatedAt = Self.milliseconds()
                }
                changed.append(describe(resources[i]))
            }
            return ["archived": archived, "resources": changed]
        }
    }

    // MARK: - Projects home

    /// Replaces a resource's tags. Tagging isn't an edit, so `updatedAt` and the order of recent projects stay as they are.
    func setResourceTagsJSON(resourceId: String, tags: [String]) -> String {
        updateResources { resources in
            let i = try checkedIndices([resourceId], in: resources)[0]
            var seen = Set<String>()
            let clean = tags
                .map { Self.cleanName($0.lowercased(), limit: Self.maxTagLength) }
                .filter { !$0.isEmpty && seen.insert($0).inserted }
                .prefix(Self.maxTags)
            resources[i].tags = clean.isEmpty ? nil : Array(clean)
            var row = describe(resources[i])
            row["tags"] = Array(clean)
            return ["resource": row]
        }
    }

    /// Every folder and file, archived ones included, most recently updated first, with what the home screen needs to show and search them.
    func listHomeResourcesJSON() -> String {
        updateResources { resources in
            let rows = resources
                .sorted { ($0.updatedAt, $0.id) > ($1.updatedAt, $1.id) }
                .map { item -> [String: Any] in
                    var row = describe(item)
                    row["tags"] = item.tags ?? []
                    if !item.isFolder, let folder = item.folderName {
                        row.merge(homeDetails(folder: folder)) { _, new in new }
                    }
                    return row
                }
            let folders = Set(resources.compactMap(\.folderName))
            searchTextCache = searchTextCache.filter { folders.contains($0.key) }
            return ["resources": rows]
        }
    }

    /// `searchText`, plus `thumbnail` or, without one, `previewHtml` and its `theme`.
    private func homeDetails(folder: String) -> [String: Any] {
        let stateFile = stateURL(inFolder: folder)
        var row: [String: Any] = [:]
        let thumbnailURL = rootDir.appendingPathComponent(folder, isDirectory: true).appendingPathComponent("thumbnail.jpg")
        if let data = try? Data(contentsOf: thumbnailURL), !data.isEmpty {
            row["thumbnail"] = "data:image/jpeg;base64,\(data.base64EncodedString())"
        }
        let modified = (try? fm.attributesOfItem(atPath: stateFile.path))?[.modificationDate] as? Date
        if let cached = searchTextCache[folder], cached.modified == modified {
            row["searchText"] = cached.text
            if row["thumbnail"] != nil { return row }
        }

        guard let data = try? Data(contentsOf: stateFile),
              let state = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            row["searchText"] = row["searchText"] ?? ""
            return row
        }
        let pages = (state["pages"] as? [String: Any] ?? [:]).compactMapValues { $0 as? String }
        if row["thumbnail"] == nil, let html = pages[(state["activePage"] as? String) ?? "page1"], !html.isEmpty {
            row["previewHtml"] = html
            row["theme"] = (state["theme"] as? String) ?? "light"
        }
        if row["searchText"] == nil {
            let text = Self.plainText(ofPages: pages.sorted { $0.key < $1.key }.map(\.value), limit: Self.maxSearchTextLength)
            row["searchText"] = text
            if let modified { searchTextCache[folder] = (modified, text) }
        }
        return row
    }
}
