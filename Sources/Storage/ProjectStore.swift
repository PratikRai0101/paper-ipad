import Foundation

/// Persists Paper for iPad documents as plain `.html` files inside the app's Documents directory
/// (exposed to the Apple Files app via UIFileSharingEnabled + LSSupportsOpeningDocumentsInPlace).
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

    /// Saves a project snapshot (plain .html for Apple Files inspection + JSON state for lossless restore)
    func save(projectName: String, stateJSON: String, plainHTML: String) {
        let dir = projectDir(named: projectName)
        let stateURL = dir.appendingPathComponent("project.paper.json")
        let htmlURL = dir.appendingPathComponent("index.html")
        try? stateJSON.data(using: .utf8)?.write(to: stateURL, options: .atomic)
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
        try? fullHTML.data(using: .utf8)?.write(to: htmlURL, options: .atomic)
        UserDefaults.standard.set(projectName, forKey: "paper.lastProject")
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
            rows.append([
                "name": url.lastPathComponent,
                "updatedAt": Int(modDate.timeIntervalSince1970 * 1000)
            ])
        }
        rows.sort { (($0["updatedAt"] as? Int) ?? 0) > (($1["updatedAt"] as? Int) ?? 0) }
        guard let data = try? JSONSerialization.data(withJSONObject: rows),
              let json = String(data: data, encoding: .utf8) else {
            return "[]"
        }
        return json
    }
}
