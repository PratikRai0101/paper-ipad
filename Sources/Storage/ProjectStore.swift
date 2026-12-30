import Foundation

/// Persists Paper for iPad documents as plain `.html` files + real canvas JPEG thumbnails
/// inside the app's Documents directory (exposed to Apple Files via UIFileSharingEnabled).
final class ProjectStore {
    let fm = FileManager.default
    let rootDir: URL
    let defaults: UserDefaults
    /// Search text by directory name, reused until the project's state file changes. Parsing every project on each refresh is slow.
    var searchTextCache: [String: (modified: Date, text: String)] = [:]

    /// `rootDir` and `defaults` are only passed by tests, so they never touch the user's real documents.
    init(rootDir: URL? = nil, defaults: UserDefaults = .standard) {
        self.rootDir = rootDir ?? FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first!
            .appendingPathComponent("PaperProjects", isDirectory: true)
        self.defaults = defaults
        try? fm.createDirectory(at: self.rootDir, withIntermediateDirectories: true)
        syncResources()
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
        return rootDir.appendingPathComponent(folder, isDirectory: true).standardizedFileURL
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

    /// Saves a crisp JPEG snapshot only if the project folder still exists (never recreates deleted/renamed folders).
    func saveThumbnail(projectName: String, jpegData: Data) {
        guard let dir = existingProjectDir(named: projectName),
              fm.fileExists(atPath: dir.path) else {
            return
        }
        let url = dir.appendingPathComponent("thumbnail.jpg")
        try? jpegData.write(to: url, options: .atomic)
    }

    static func escapeHTML(_ text: String) -> String {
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
    struct PageLook {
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
    func writeProject(projectName: String, stateJSON: String, plainHTML: String, look: PageLook = PageLook()) -> String? {
        guard let safeFolder = sanitizedFolderName(projectName) else {
            return "Invalid project name \"\(projectName)\"."
        }
        let dir = rootDir.appendingPathComponent(safeFolder, isDirectory: true).standardizedFileURL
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
        guard let dir = existingProjectDir(named: projectName) else { return nil }
        let url = dir.appendingPathComponent("project.paper.json")
        guard let data = try? Data(contentsOf: url),
              let str = String(data: data, encoding: .utf8) else {
            return nil
        }
        defaults.set(dir.lastPathComponent, forKey: "paper.lastProject")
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
    func displayName(inState stateJSON: String, folder: String) -> String {
        let parsed = (try? JSONSerialization.jsonObject(with: Data(stateJSON.utf8))) as? [String: Any]
        guard let stored = parsed?["name"] as? String, sanitizedFolderName(stored) == folder else { return folder }
        return stored
    }

    func deleteProject(named projectName: String) {
        guard let safe = sanitizedFolderName(projectName) else { return }
        let dir = rootDir.appendingPathComponent(safe, isDirectory: true).standardizedFileURL
        try? fm.removeItem(at: dir)
        // Drops the deleted project's ID now, so a new project with the same name never inherits it
        syncResources()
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

    // MARK: - Names, links & exports

    /// Names a tool call may use for the folder to list, create in or move to. Paper Desktop's `parentId` comes first.
    static let parentKeys = ["parentId", "folderId", "targetFolderId"]

    static func parentId(in args: [String: Any]) -> String? {
        parentKeys.lazy.compactMap { args[$0] as? String }.first { !$0.isEmpty }
    }

    /// Leaves room for a " 2" suffix within the 255-byte limit of a directory name.
    static let maxFileNameLength = 200

    static func cleanName(_ name: String?, limit: Int) -> String {
        let trimmed = (name ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return String(trimmed.prefix(limit)).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Replaces the title stored inside a project's JSON, leaving everything else as it was.
    func state(_ stateJSON: Data, renamedTo name: String) -> Data? {
        guard var parsed = (try? JSONSerialization.jsonObject(with: stateJSON)) as? [String: Any] else { return nil }
        parsed["name"] = name
        return try? JSONSerialization.data(withJSONObject: parsed, options: [.withoutEscapingSlashes])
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

    /// The text in some HTML, without tags, comments, scripts or styles, and with whitespace collapsed.
    /// Scans bytes and stops early because pages can hold megabytes of embedded images. Attribute values may contain ">".
    static func plainText(ofPages pages: [String], limit: Int) -> String {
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
