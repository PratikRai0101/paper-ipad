import Foundation

/// Persists Paper for iPad documents as plain `.html` files + real canvas JPEG thumbnails
/// inside the app's Documents directory (exposed to Apple Files via UIFileSharingEnabled).
final class ProjectStore {
    private let fm = FileManager.default
    private let rootDir: URL
    private let defaults: UserDefaults

    /// `rootDir` and `defaults` are only passed by tests, so they never touch the user's real documents.
    init(rootDir: URL? = nil, defaults: UserDefaults = .standard) {
        self.rootDir = rootDir ?? FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first!
            .appendingPathComponent("PaperProjects", isDirectory: true)
        self.defaults = defaults
        try? fm.createDirectory(at: self.rootDir, withIntermediateDirectories: true)
    }

    /// Validates and sanitizes a project folder name.
    /// Maps legacy separators like `/` (e.g. "Login / Signup" -> "Login - Signup") while strictly rejecting
    /// empty names, ".", "..", dot-only names, or any path escaping `rootDir`.
    func sanitizedFolderName(_ rawName: String) -> String? {
        let trimmed = rawName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if trimmed == "." || trimmed == ".." || trimmed.allSatisfy({ $0 == "." }) {
            return nil
        }
        // Reject explicit traversal segments like "../foo" or "foo/../bar"
        let segments = trimmed.split(whereSeparator: { $0 == "/" || $0 == "\\" })
        if segments.contains(where: { $0 == "." || $0 == ".." }) {
            return nil
        }
        let safe = trimmed
            .replacingOccurrences(of: "[^A-Za-z0-9._ -]", with: "-", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !safe.isEmpty, safe != ".", safe != "..", !safe.allSatisfy({ $0 == "." }) else {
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
    func save(projectName: String, stateJSON: String, plainHTML: String) -> String? {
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
        <html lang="en">
        <head>
          <meta charset="UTF-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1.0" />
          <title>\(safeTitle) — Exported from Paper for iPad</title>
          <style>
            :root{--font-sans:-apple-system,BlinkMacSystemFont,"SF Pro Text","Inter",sans-serif;--font-serif:"New York","Georgia","Times New Roman",serif;--font-mono:"SF Mono",ui-monospace,Menlo,monospace;}
            *{box-sizing:border-box;margin:0;padding:0;}
            body{margin:0;padding:32px;background:#EEEEEE;font-family:var(--font-sans);position:relative;min-height:100vh;}
            .paper-artboard{position:absolute;box-shadow:0 12px 32px rgba(0,0,0,0.08);}
            .ab-label{display:none;}
            [data-shader]{background:linear-gradient(135deg,#243b6b 0%,#81ACEC 48%,#e6a17a 100%) !important;}
            [data-shader] canvas.paper-gl-canvas{display:none;}
          </style>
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
            defaults.set(safeFolder, forKey: "paper.lastProject")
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
}
