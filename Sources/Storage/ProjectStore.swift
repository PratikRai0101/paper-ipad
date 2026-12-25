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
          <title>\(projectName) — Exported from Paper for iPad</title>
          <style>body{margin:0;background:#EEEEEE;font-family:-apple-system,BlinkMacSystemFont,sans-serif;}</style>
        </head>
        <body>
        \(plainHTML)
        </body>
        </html>
        """
        try? fullHTML.data(using: .utf8)?.write(to: htmlURL, options: .atomic)
        UserDefaults.standard.set(projectName, forKey: "paper.lastProject")
    }

    func loadLastProjectState() -> String? {
        guard let last = UserDefaults.standard.string(forKey: "paper.lastProject") else { return nil }
        let url = projectDir(named: last).appendingPathComponent("project.paper.json")
        guard let data = try? Data(contentsOf: url),
              let str = String(data: data, encoding: .utf8) else {
            return nil
        }
        return str
    }

    func listSavedProjects() -> [String] {
        guard let items = try? fm.contentsOfDirectory(at: rootDir, includingPropertiesForKeys: [.contentModificationDateKey], options: [.skipsHiddenFiles]) else {
            return []
        }
        return items
            .filter { $0.hasDirectoryPath }
            .map { $0.lastPathComponent }
            .sorted()
    }
}
