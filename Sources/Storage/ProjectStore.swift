import Foundation

/// Persists Paper for iPad documents as plain `.html` files + real canvas JPEG thumbnails
/// inside the app's Documents directory (exposed to Apple Files via UIFileSharingEnabled).
final class ProjectStore {
    private let fm = FileManager.default
    private let rootDir: URL

    init() {
        let docs = fm.urls(for: .documentDirectory, in: .userDomainMask).first!
        self.rootDir = docs.appendingPathComponent("PaperProjects", isDirectory: true)
        try? fm.createDirectory(at: rootDir, withIntermediateDirectories: true)
    }

    func projectDir(named rawName: String) -> URL {
        let safe = rawName
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "[^A-Za-z0-9._ -]", with: "-", options: .regularExpression)
        let folder = safe.isEmpty ? "Untitled" : safe
        let dir = rootDir.appendingPathComponent(folder, isDirectory: true)
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    func htmlFileURL(named rawName: String) -> URL {
        return projectDir(named: rawName).appendingPathComponent("index.html")
    }

    func thumbnailFileURL(named rawName: String) -> URL {
        return projectDir(named: rawName).appendingPathComponent("thumbnail.jpg")
    }

    /// Saves a crisp JPEG snapshot of the live canvas for the Projects Home preview card.
    func saveThumbnail(projectName: String, jpegData: Data) {
        let url = thumbnailFileURL(named: projectName)
        try? jpegData.write(to: url, options: .atomic)
    }

    /// Saves a project snapshot (plain .html for Apple Files inspection + JSON state for lossless restore).
    /// Returns nil on success or a human-readable error message on disk failure.
    @discardableResult
    func save(projectName: String, stateJSON: String, plainHTML: String) -> String? {
        let dir = projectDir(named: projectName)
        let stateURL = dir.appendingPathComponent("project.paper.json")
        let htmlURL = dir.appendingPathComponent("index.html")
        let fullHTML = """
        <!DOCTYPE html>
        <html lang="en">
        <head>
          <meta charset="UTF-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1.0" />
          <title>\(projectName) — Exported from Paper for iPad</title>
          <style>
            *{box-sizing:border-box;margin:0;padding:0;}
            body{margin:0;padding:32px;background:#EEEEEE;font-family:-apple-system,BlinkMacSystemFont,sans-serif;position:relative;min-height:100vh;}
            .paper-artboard{position:absolute;box-shadow:0 12px 32px rgba(0,0,0,0.08);}
          </style>
        </head>
        <body>
        \(plainHTML)
        </body>
        </html>
        """
        do {
            try Data(stateJSON.utf8).write(to: stateURL, options: .atomic)
            try Data(fullHTML.utf8).write(to: htmlURL, options: .atomic)
            UserDefaults.standard.set(projectName, forKey: "paper.lastProject")
            return nil
        } catch {
            return "Could not save \"\(projectName)\": \(error.localizedDescription)"
        }
    }

    /// Renames a project folder on disk so renaming in the header doesn't leave an orphaned duplicate.
    @discardableResult
    func renameProject(from oldName: String, to newName: String) -> String? {
        let safeOld = oldName.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "[^A-Za-z0-9._ -]", with: "-", options: .regularExpression)
        let safeNew = newName.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "[^A-Za-z0-9._ -]", with: "-", options: .regularExpression)
        guard !safeOld.isEmpty, !safeNew.isEmpty, safeOld != safeNew else { return nil }
        let oldDir = rootDir.appendingPathComponent(safeOld, isDirectory: true)
        let newDir = rootDir.appendingPathComponent(safeNew, isDirectory: true)
        guard fm.fileExists(atPath: oldDir.path) else { return nil }
        do {
            if fm.fileExists(atPath: newDir.path) {
                try fm.removeItem(at: newDir)
            }
            try fm.moveItem(at: oldDir, to: newDir)
            UserDefaults.standard.set(newName, forKey: "paper.lastProject")
            return nil
        } catch {
            return "Could not rename project: \(error.localizedDescription)"
        }
    }

    func loadProjectState(named projectName: String) -> String? {
        let url = projectDir(named: projectName).appendingPathComponent("project.paper.json")
        guard let data = try? Data(contentsOf: url),
              let str = String(data: data, encoding: .utf8) else {
            return nil
        }
        UserDefaults.standard.set(projectName, forKey: "paper.lastProject")
        return str
    }

    func loadLastProjectState() -> String? {
        guard let last = UserDefaults.standard.string(forKey: "paper.lastProject") else { return nil }
        return loadProjectState(named: last)
    }

    func deleteProject(named projectName: String) {
        let dir = projectDir(named: projectName)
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
