import Foundation

/// Persists Paper for iPad documents as plain `.html` files + real canvas JPEG thumbnails
/// inside the app's Documents directory (exposed to Apple Files via UIFileSharingEnabled).
final class ProjectStore {
    private let fm = FileManager.default
    private let rootDir: URL
    private let defaults: UserDefaults
    /// Search text by directory name, reused until the project's state file changes. Parsing every project on each refresh is slow.
    private var searchTextCache: [String: (modified: Date, text: String)] = [:]

    /// `rootDir` and `defaults` are only passed by tests, so they never touch the user's real documents.
    init(rootDir: URL? = nil, defaults: UserDefaults = .standard) {
        self.rootDir = rootDir ?? FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first!
            .appendingPathComponent("PaperProjects", isDirectory: true)
        self.defaults = defaults
        try? fm.createDirectory(at: self.rootDir, withIntermediateDirectories: true)
        _ = syncedResources()
    }

    /// Validates and sanitizes a project folder name.
    /// Maps legacy separators like `/` (e.g. "Login / Signup" -> "Login - Signup") while strictly rejecting
    /// empty names, names starting with "." (hidden folders never show up in the project list), or any path escaping `rootDir`.
    func sanitizedFolderName(_ rawName: String) -> String? {
        let trimmed = rawName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        // Reject explicit traversal segments like "../foo" or "foo/../bar"
        let segments = trimmed.split(whereSeparator: { $0 == "/" || $0 == "\\" })
        if segments.contains(where: { $0 == "." || $0 == ".." }) {
            return nil
        }
        let safe = trimmed
            .replacingOccurrences(of: "[^A-Za-z0-9._ -]", with: "-", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !safe.isEmpty, !safe.hasPrefix(".") else {
            return nil
        }
        let candidate = rootDir.appendingPathComponent(safe, isDirectory: true).standardizedFileURL
        guard candidate.deletingLastPathComponent() == rootDir.standardizedFileURL else {
            return nil
        }
        return safe
    }

    private func existingProjectDir(named rawName: String) -> URL? {
        guard let folder = sanitizedFolderName(rawName) else { return nil }
        let dir = rootDir.appendingPathComponent(folder, isDirectory: true).standardizedFileURL
        guard dir.deletingLastPathComponent() == rootDir.standardizedFileURL else { return nil }
        return dir
    }

    func projectDir(named rawName: String) -> URL {
        let folder = sanitizedFolderName(rawName) ?? "Untitled"
        let dir = rootDir.appendingPathComponent(folder, isDirectory: true)
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    func htmlFileURL(named rawName: String) -> URL {
        return projectDir(named: rawName).appendingPathComponent("index.html")
    }

    func thumbnailFileURL(named rawName: String) -> URL? {
        return existingProjectDir(named: rawName)?.appendingPathComponent("thumbnail.jpg")
    }

    /// Saves a crisp JPEG snapshot only if the project folder still exists (never recreates deleted/renamed folders).
    func saveThumbnail(projectName: String, jpegData: Data) {
        guard let dir = existingProjectDir(named: projectName),
              fm.fileExists(atPath: dir.path) else {
            return
        }
        let url = dir.appendingPathComponent("thumbnail.jpg")
        try? jpegData.write(to: url, options: .atomic)
    }

    private static func escapeHTML(_ text: String) -> String {
        return text
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
            .replacingOccurrences(of: "\"", with: "&quot;")
            .replacingOccurrences(of: "'", with: "&#39;")
    }

    /// Saves a project snapshot (plain .html for Apple Files inspection + JSON state for lossless restore).
    /// Returns nil on success or a human-readable error message on invalid name / disk failure (never falls back to "Untitled").
    @discardableResult
    func save(
        projectName: String, stateJSON: String, plainHTML: String,
        tokensCSS: String? = nil, theme: String? = nil, pageBg: String? = nil
    ) -> String? {
        let look = Self.pageLook(stateJSON: stateJSON, tokensCSS: tokensCSS, theme: theme, pageBg: pageBg)
        let error = writeProject(projectName: projectName, stateJSON: stateJSON, plainHTML: plainHTML, look: look)
        if error == nil, let safeFolder = sanitizedFolderName(projectName) {
            defaults.set(safeFolder, forKey: "paper.lastProject")
        }
        return error
    }

    /// What `index.html` needs besides the page's own HTML to look as it does on the canvas.
    private struct PageLook {
        var tokensCSS = ""
        var isDark = false
        var background = "#EEEEEE"
    }

    /// Anything the canvas didn't send is taken from the project state, which holds the same tokens, theme and page color.
    private static func pageLook(stateJSON: String, tokensCSS: String?, theme: String?, pageBg: String?) -> PageLook {
        let state = (try? JSONSerialization.jsonObject(with: Data(stateJSON.utf8))) as? [String: Any] ?? [:]
        var look = PageLook()
        look.isDark = (theme ?? state["theme"] as? String) == "dark"

        let ownColor = (state["activePage"] as? String).flatMap { (state["pageColors"] as? [String: Any])?[$0] as? String }
        let color = (pageBg ?? ownColor ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let isSafe = !color.isEmpty && color.rangeOfCharacter(from: CharacterSet(charactersIn: ";{}<>\"\\")) == nil
        look.background = isSafe ? color : look.isDark ? "#282828" : "#EEEEEE"

        if let given = tokensCSS?.trimmingCharacters(in: .whitespacesAndNewlines) {
            look.tokensCSS = given.isEmpty || given.contains("{") ? given : ":root { \(given) }"
        } else {
            let declarations = ((state["tokens"] as? [Any]) ?? []).compactMap { item -> String? in
                guard let token = item as? [String: Any], let cssVar = token["cssVar"] as? String, let value = token["value"] as? String,
                      cssVar.range(of: "^--[A-Za-z0-9_-]+$", options: .regularExpression) != nil else { return nil }
                return "\(cssVar): \(value.components(separatedBy: CharacterSet(charactersIn: ";{}<>")).joined());"
            }
            if !declarations.isEmpty { look.tokensCSS = ":root { \(declarations.joined(separator: " ")) }" }
        }
        // "<\/" means the same as "</" in CSS but can't end the <style> element
        look.tokensCSS = look.tokensCSS.replacingOccurrences(of: "</", with: "<\\/")
        return look
    }

    /// Writes a project to disk without making it the one opened at launch.
    private func writeProject(projectName: String, stateJSON: String, plainHTML: String, look: PageLook = PageLook()) -> String? {
        guard let safeFolder = sanitizedFolderName(projectName) else {
            return "Invalid project name \"\(projectName)\"."
        }
        let dir = rootDir.appendingPathComponent(safeFolder, isDirectory: true).standardizedFileURL
        guard dir.deletingLastPathComponent() == rootDir.standardizedFileURL else {
            return "Invalid project path."
        }
        let stateURL = dir.appendingPathComponent("project.paper.json")
        let htmlURL = dir.appendingPathComponent("index.html")
        let safeTitle = Self.escapeHTML(projectName)
        let fullHTML = """
        <!DOCTYPE html>
        <html lang="en" data-theme="\(look.isDark ? "dark" : "light")">
        <head>
          <meta charset="UTF-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1.0" />
          <title>\(safeTitle) — Exported from Paper for iPad</title>
          <style>
            :root{--font-sans:-apple-system,BlinkMacSystemFont,"SF Pro Text","Inter",sans-serif;--font-display:-apple-system,BlinkMacSystemFont,"SF Pro Display","Inter",sans-serif;--font-serif:"New York","Georgia","Times New Roman",serif;--font-mono:"SF Mono",ui-monospace,Menlo,monospace;}
            *{box-sizing:border-box;margin:0;padding:0;}
            body{margin:0;padding:32px;background:\(look.background);color:\(look.isDark ? "#EFEFE4" : "#1C1C1C");color-scheme:\(look.isDark ? "dark" : "light");font-family:var(--font-sans);position:relative;min-height:100vh;}
            .paper-artboard{position:absolute;box-shadow:0 12px 32px rgba(0,0,0,0.08);}
            .ab-label{display:none;}
            [data-shader]{background:linear-gradient(135deg,#243b6b 0%,#81ACEC 48%,#e6a17a 100%) !important;}
            [data-shader] canvas.paper-gl-canvas{display:none;}
          </style>
          <style id="paper-tokens">\(look.tokensCSS)</style>
        </head>
        <body>
        \(plainHTML)
        </body>
        </html>
        """
        do {
            try fm.createDirectory(at: dir, withIntermediateDirectories: true)
            try Data(stateJSON.utf8).write(to: stateURL, options: .atomic)
            try Data(fullHTML.utf8).write(to: htmlURL, options: .atomic)
            return nil
        } catch {
            return "Could not save \"\(projectName)\": \(error.localizedDescription)"
        }
    }

    /// Renames a project folder on disk safely: rejects ".", "..", invalid names, and NEVER overwrites an existing project.
    @discardableResult
    func renameProject(from oldName: String, to newName: String) -> String? {
        guard let safeOld = sanitizedFolderName(oldName) else {
            return "Invalid source project name."
        }
        guard let safeNew = sanitizedFolderName(newName) else {
            return "Invalid project name \"\(newName)\"."
        }
        guard safeOld != safeNew else { return nil }
        let oldDir = rootDir.appendingPathComponent(safeOld, isDirectory: true).standardizedFileURL
        let newDir = rootDir.appendingPathComponent(safeNew, isDirectory: true).standardizedFileURL
        guard oldDir.deletingLastPathComponent() == rootDir.standardizedFileURL,
              newDir.deletingLastPathComponent() == rootDir.standardizedFileURL else {
            return "Invalid project path."
        }
        if fm.fileExists(atPath: newDir.path) {
            return "A project named \"\(safeNew)\" already exists."
        }
        guard fm.fileExists(atPath: oldDir.path) else { return nil }
        do {
            try fm.moveItem(at: oldDir, to: newDir)
            defaults.set(safeNew, forKey: "paper.lastProject")
            relinkResource(fromFolder: safeOld, toFolder: safeNew, name: newName)
            return nil
        } catch {
            return "Could not rename project: \(error.localizedDescription)"
        }
    }

    func loadProjectState(named projectName: String) -> String? {
        guard let dir = existingProjectDir(named: projectName),
              let safeFolder = sanitizedFolderName(projectName) else {
            return nil
        }
        let url = dir.appendingPathComponent("project.paper.json")
        guard let data = try? Data(contentsOf: url),
              let str = String(data: data, encoding: .utf8) else {
            return nil
        }
        defaults.set(safeFolder, forKey: "paper.lastProject")
        return str
    }

    struct LoadedProject {
        let stateJSON: String
        /// The name edits must be saved under so they land in the folder this state was read from.
        let name: String
    }

    enum LoadResult {
        case loaded(LoadedProject)
        case missing
        /// A project file exists but can't be read. Callers must not create a new project over it.
        case unreadable
    }

    func loadProject(named projectName: String) -> LoadResult {
        guard let folder = sanitizedFolderName(projectName),
              let dir = existingProjectDir(named: projectName) else {
            return .missing
        }
        guard fm.fileExists(atPath: dir.appendingPathComponent("project.paper.json").path) else { return .missing }
        guard let state = loadProjectState(named: projectName) else { return .unreadable }
        return .loaded(LoadedProject(stateJSON: state, name: displayName(inState: state, folder: folder)))
    }

    /// The project to show at launch: the last one used or, if it was deleted or renamed in Files, the most recent one left.
    /// Returns `.missing` only when there are no projects at all.
    func loadProjectForLaunch() -> LoadResult {
        if let last = defaults.string(forKey: "paper.lastProject") {
            let result = loadProject(named: last)
            if case .missing = result {} else { return result }
        }
        let folders = (try? fm.contentsOfDirectory(at: rootDir, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles])) ?? []
        let newest = folders
            .compactMap { dir -> (name: String, date: Date)? in
                let file = dir.appendingPathComponent("project.paper.json")
                guard let date = (try? fm.attributesOfItem(atPath: file.path))?[.modificationDate] as? Date else { return nil }
                return (dir.lastPathComponent, date)
            }
            .max { $0.date < $1.date }
        guard let newest else { return .missing }
        // A folder whose name we can't address (e.g. renamed in Files to use an emoji) still counts as an existing project
        if case .loaded(let project) = loadProject(named: newest.name) { return .loaded(project) }
        return .unreadable
    }

    /// Keeps a richer title such as "Login / Signup" when it maps to this folder. Otherwise the folder name wins:
    /// a folder copied or renamed in Files still carries the original's name inside its JSON.
    private func displayName(inState stateJSON: String, folder: String) -> String {
        let parsed = (try? JSONSerialization.jsonObject(with: Data(stateJSON.utf8))) as? [String: Any]
        guard let stored = parsed?["name"] as? String, sanitizedFolderName(stored) == folder else { return folder }
        return stored
    }

    func deleteProject(named projectName: String) {
        guard let safe = sanitizedFolderName(projectName) else { return }
        let dir = rootDir.appendingPathComponent(safe, isDirectory: true).standardizedFileURL
        guard dir.deletingLastPathComponent() == rootDir.standardizedFileURL else { return }
        try? fm.removeItem(at: dir)
        // Drops the deleted project's ID now, so a new project with the same name never inherits it
        _ = syncedResources()
    }

    func listProjectSummariesJSON() -> String {
        guard let items = try? fm.contentsOfDirectory(
            at: rootDir,
            includingPropertiesForKeys: [.contentModificationDateKey, .isDirectoryKey],
            options: [.skipsHiddenFiles]
        ) else {
            return "[]"
        }
        var rows: [[String: Any]] = []
        for url in items {
            let vals = try? url.resourceValues(forKeys: [.contentModificationDateKey, .isDirectoryKey])
            guard vals?.isDirectory == true else { continue }
            let stateURL = url.appendingPathComponent("project.paper.json")
            guard fm.fileExists(atPath: stateURL.path) else { continue }
            let modDate = (try? stateURL.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? vals?.contentModificationDate ?? Date()

            var row: [String: Any] = [
                "name": url.lastPathComponent,
                "updatedAt": Int(modDate.timeIntervalSince1970 * 1000)
            ]

            // Tier 1: Real native WKWebView snapshot (includes live WebGL2 shaders, photos, real CSS)
            let thumbURL = url.appendingPathComponent("thumbnail.jpg")
            if let thumbData = try? Data(contentsOf: thumbURL), !thumbData.isEmpty {
                row["thumbnail"] = "data:image/jpeg;base64,\(thumbData.base64EncodedString())"
            } else if let stateData = try? Data(contentsOf: stateURL),
                      let parsed = try? JSONSerialization.jsonObject(with: stateData) as? [String: Any] {
                // Tier 2: Instant live miniature DOM preview fallback for projects saved before thumbnail capture
                let theme = (parsed["theme"] as? String) ?? "light"
                let activePage = (parsed["activePage"] as? String) ?? "page1"
                if let pages = parsed["pages"] as? [String: String],
                   let html = pages[activePage], !html.isEmpty {
                    row["theme"] = theme
                    row["previewHtml"] = html
                }
            }

            rows.append(row)
        }
        rows.sort { (($0["updatedAt"] as? Int) ?? 0) > (($1["updatedAt"] as? Int) ?? 0) }
        guard let data = try? JSONSerialization.data(withJSONObject: rows),
              let json = String(data: data, encoding: .utf8) else {
            return "[]"
        }
        return json
    }

    // MARK: - File & folder resources

    /// Names a tool call may use for the folder to list, create in or move to. Paper Desktop's `parentId` comes first.
    static let parentKeys = ["parentId", "folderId", "targetFolderId"]

    static func parentId(in args: [String: Any]) -> String? {
        parentKeys.lazy.compactMap { args[$0] as? String }.first { !$0.isEmpty }
    }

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
    /// Leaves room for a " 2" suffix within the 255-byte limit of a directory name.
    private static let maxFileNameLength = 200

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

    private func titleOnDisk(folder: String) -> String {
        guard let state = try? String(contentsOf: stateURL(inFolder: folder), encoding: .utf8) else { return folder }
        return displayName(inState: state, folder: folder)
    }

    /// Keeps a project's ID when its directory is renamed.
    private func relinkResource(fromFolder old: String, toFolder new: String, name: String) {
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

    private static func cleanName(_ name: String?, limit: Int) -> String {
        let trimmed = (name ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return String(trimmed.prefix(limit)).trimmingCharacters(in: .whitespacesAndNewlines)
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

    /// Replaces the title stored inside a project's JSON, leaving everything else as it was.
    private func state(_ stateJSON: Data, renamedTo name: String) -> Data? {
        guard var parsed = (try? JSONSerialization.jsonObject(with: stateJSON)) as? [String: Any] else { return nil }
        parsed["name"] = name
        return try? JSONSerialization.data(withJSONObject: parsed, options: [.withoutEscapingSlashes])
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

    /// A new, unused file URL in `_exports/`, or nil when the folder can't be created.
    func newExportURL(baseName: String, fileExtension: String) -> URL? {
        let dir = rootDir.appendingPathComponent("_exports", isDirectory: true)
        guard (try? fm.createDirectory(at: dir, withIntermediateDirectories: true)) != nil else { return nil }
        let base = String((sanitizedFolderName(baseName) ?? "Export").prefix(Self.maxFileNameLength))
        var url = dir.appendingPathComponent("\(base).\(fileExtension)")
        var n = 2
        while fm.fileExists(atPath: url.path) {
            url = dir.appendingPathComponent("\(base) \(n).\(fileExtension)")
            n += 1
        }
        return url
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

    /// The text in some HTML, without tags, comments, scripts or styles, and with whitespace collapsed.
    /// Scans bytes and stops early because pages can hold megabytes of embedded images. Attribute values may contain ">".
    private static func plainText(ofPages pages: [String], limit: Int) -> String {
        let space = UInt8(ascii: " ")
        let maxBytes = limit * 12 // Enough for `limit` characters even if each one is an entity or multi-byte
        var out: [UInt8] = []
        func isLetter(_ byte: UInt8) -> Bool { (65...90).contains(byte) || (97...122).contains(byte) }

        for page in pages where out.count < maxBytes {
            let html = Array(page.utf8)
            /// Whether `text`, which must be lowercase, is at `index` in any case.
            func has(_ text: String, at index: Int) -> Bool {
                let wanted = text.utf8
                guard index + wanted.count <= html.count else { return false }
                return zip(html[index...], wanted).allSatisfy { ((65...90).contains($0) ? $0 + 32 : $0) == $1 }
            }
            out.append(space)
            var i = 0
            while i < html.count, out.count < maxBytes {
                let next = i + 1 < html.count ? html[i + 1] : 0
                guard html[i] == UInt8(ascii: "<"),
                      isLetter(next) || [UInt8(ascii: "/"), UInt8(ascii: "!"), UInt8(ascii: "?")].contains(next) else {
                    let isSpace = html[i] <= space
                    if !isSpace || out.last != space { out.append(isSpace ? space : html[i]) }
                    i += 1
                    continue
                }
                if out.last != space { out.append(space) }
                if has("<!--", at: i) {
                    i += 4
                    while i < html.count, !has("-->", at: i) { i += 1 }
                    i += 3
                    continue
                }
                let hidden = ["script", "style"].first { name in
                    let end = i + 1 + name.utf8.count
                    return has("<\(name)", at: i) && end < html.count && !isLetter(html[end]) && html[end] != UInt8(ascii: "-")
                }
                var quote: UInt8?
                while i < html.count {
                    let byte = html[i]
                    i += 1
                    if let open = quote {
                        if byte == open { quote = nil }
                    } else if byte == UInt8(ascii: "\"") || byte == UInt8(ascii: "'") {
                        quote = byte
                    } else if byte == UInt8(ascii: ">") {
                        break
                    }
                }
                if let hidden {
                    // The closing tag itself is skipped by the next pass
                    while i < html.count, !has("</\(hidden)", at: i) { i += 1 }
                }
            }
        }

        var text = String(decoding: out, as: UTF8.self)
        // "&amp;" goes last, so "&amp;lt;" becomes "&lt;" and not "<"
        for (entity, character) in [("&nbsp;", " "), ("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&#39;", "'"), ("&apos;", "'"), ("&amp;", "&")] {
            text = text.replacingOccurrences(of: entity, with: character)
        }
        return String(text.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(limit))
    }
}
