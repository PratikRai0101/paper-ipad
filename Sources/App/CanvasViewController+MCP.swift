import Foundation
import WebKit

// MARK: - MCP server

extension CanvasViewController {
    /// Wires the on-device MCP server callbacks and starts it last, so no request arrives before they exist.
    func startMCPServer() {
        mcpServer.onStateChanged = { [weak self] isLive, url in
            guard let self else { return }
            self.mcpEndpointURL = url
            self.pushNativeMetrics(isLive: isLive)
        }
        mcpServer.onWriteHTML = { [weak self] id, name, html, completion in
            guard let self, self.isWebReady else {
                completion(false, "Canvas not ready")
                return
            }
            let js = "window.__paperBridge ? window.__paperBridge.mcpUpsertHtml(\(self.jsString(id)), \(self.jsString(name)), \(self.jsString(html))) : false"
            self.webView.evaluateJavaScript(js) { result, error in
                self.finishMCPWrite(result: result, error: error, sound: .commit, fallback: "WebEngine bridge unavailable", completion: completion)
            }
        }
        mcpServer.onUpdateStyles = { [weak self] nodeId, stylesJSON, completion in
            guard let self, self.isWebReady else {
                completion(false, "Canvas not ready")
                return
            }
            let js = "window.__paperBridge ? window.__paperBridge.mcpUpdateStyles(\(self.jsString(nodeId)), \(stylesJSON)) : false"
            self.webView.evaluateJavaScript(js) { result, error in
                self.finishMCPWrite(result: result, error: error, sound: .snap, fallback: "Node not found: \(nodeId)", completion: completion)
            }
        }
        mcpServer.onApplyShader = { [weak self] nodeId, shader, angle, tilt, completion in
            guard let self, self.isWebReady else {
                completion(false, "Canvas not ready")
                return
            }
            let js = "window.__paperBridge ? window.__paperBridge.mcpApplyShader(\(self.jsString(nodeId)), \(self.jsString(shader)), \(angle), \(tilt)) : false"
            self.webView.evaluateJavaScript(js) { result, error in
                self.finishMCPWrite(result: result, error: error, sound: .commit, fallback: "Node not found: \(nodeId)", completion: completion)
            }
        }
        mcpServer.onGetTree = { [weak self] completion in
            guard let self, self.isWebReady else {
                completion(#"{"ok":false,"nodes":[]}"#)
                return
            }
            self.webView.evaluateJavaScript("window.__paperBridge ? window.__paperBridge.mcpGetTree() : '{\"ok\":false,\"nodes\":[]}'") { result, error in
                if error == nil, let str = result as? String {
                    completion(str)
                } else {
                    completion(#"{"ok":false,"nodes":[]}"#)
                }
            }
        }
        mcpServer.onGetSelection = { [weak self] completion in
            guard let self, self.isWebReady else {
                completion(#"{"ok":false,"selected":null}"#)
                return
            }
            self.webView.evaluateJavaScript("window.__paperBridge ? window.__paperBridge.mcpGetSelection() : '{\"ok\":false,\"selected\":null}'") { result, error in
                if error == nil, let str = result as? String {
                    completion(str)
                } else {
                    completion(#"{"ok":false,"selected":null}"#)
                }
            }
        }
        mcpServer.onGetServerConfig = { [weak self] completion in
            Task { @MainActor in completion(await self?.serverConfigJSON() ?? "") }
        }
        mcpServer.onCallTool = { [weak self] sessionId, name, argsJSON, completion in
            Task { @MainActor in
                guard let self else { return completion(Self.toolError("Paper for iPad is closing.")) }
                completion(await self.runTool(name, sessionId: sessionId, argsJSON: argsJSON))
            }
        }
        mcpServer.onRemoveSession = { [weak self] sessionId in
            guard let self, self.isWebReady else { return }
            let js = "window.__paperBridge && window.__paperBridge.mcpRemoveSession && window.__paperBridge.mcpRemoveSession(\(self.jsString(sessionId))); true"
            self.webView.evaluateJavaScript(js, completionHandler: nil)
        }
        // Started last, so no request can arrive before the callbacks above exist
        mcpEndpointURL = mcpServer.start()
    }

    /// Interprets the result of a `window.__paperBridge.mcp*` call: `true` on success, or a string saying why nothing changed.
    private func finishMCPWrite(result: Any?, error: Error?, sound: MicroAudioEngine.ClickKind, fallback: String, completion: (Bool, String) -> Void) {
        if let error {
            completion(false, "Canvas error: \(error.localizedDescription)")
        } else if (result as? Bool) == true {
            audioEngine.play(sound)
            completion(true, "ok")
        } else {
            completion(false, (result as? String) ?? fallback)
        }
    }
}

// MARK: - MCP tool infrastructure

extension CanvasViewController {
    struct ToolError: Error {
        let message: String
        init(_ message: String) { self.message = message }
    }

    static func describe(_ error: Error) -> String {
        (error as? ToolError)?.message ?? error.localizedDescription
    }

    static func json(_ object: Any) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys, .withoutEscapingSlashes]) else { return "{}" }
        return String(decoding: data, as: UTF8.self)
    }

    static func object(_ json: String) -> [String: Any]? {
        (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any]
    }

    static func toolResult(_ content: [[String: Any]], isError: Bool = false) -> String {
        json(["content": content, "isError": isError])
    }

    private static func toolError(_ message: String) -> String {
        toolResult([["type": "text", "text": message]], isError: true)
    }

    /// A non-empty string argument, or nil when it is missing, empty, or another type.
    static func string(_ args: [String: Any], _ key: String) -> String? {
        guard let value = args[key] as? String, !value.isEmpty else { return nil }
        return value
    }

    /// An optional list of strings. Anything else is refused, because ignoring it would silently widen the request.
    private static func strings(_ args: [String: Any], _ key: String) throws -> [String] {
        guard let value = args[key], !(value is NSNull) else { return [] }
        guard let list = value as? [String] else { throw ToolError("\(key) must be a list of strings.") }
        return list
    }

    /// Where `move_resources` should move to. Nil is the top level, which has to be asked for with an explicit null.
    private static func moveTarget(_ args: [String: Any]) throws -> String? {
        let given = ProjectStore.parentKeys.compactMap { args[$0] }
        guard !given.isEmpty else { throw ToolError("Missing parentId. Pass a folder ID, or null for the top level. Nothing was moved.") }
        guard let value = given.first(where: { !($0 is NSNull) }) else { return nil }
        guard let id = value as? String, !id.isEmpty else {
            throw ToolError("parentId must be a folder ID, or null for the top level. Nothing was moved.")
        }
        return id
    }

    /// Wraps a `ProjectStore` result, whose `ok` says whether it worked.
    private static func storeResult(_ result: String) -> String {
        toolResult([["type": "text", "text": result]], isError: object(result)?["ok"] as? Bool != true)
    }

    /// Runs an async function body in the page. The body must return a value, never `undefined`.
    func callJS(_ body: String, _ arguments: [String: Any] = [:]) async throws -> Any {
        try await withCheckedThrowingContinuation { continuation in
            webView.callAsyncJavaScript(body, arguments: arguments, in: nil, in: .page) { continuation.resume(with: $0) }
        }
    }

    /// A client can connect while the page is still loading, so give it a moment.
    func waitForWebEngine() async -> Bool {
        for _ in 0..<50 where !isWebReady {
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
        return isWebReady
    }

    /// Returns "" when the WebEngine has no tool registry, which makes the server offer its built-in tools.
    private func serverConfigJSON() async -> String {
        guard await waitForWebEngine() else { return "" }
        let result = try? await callJS("""
        const b = window.__paperBridge;
        if (!b || typeof b.mcpGetServerConfig !== 'function') return '';
        const config = await b.mcpGetServerConfig();
        return typeof config === 'string' ? config : JSON.stringify(config ?? null);
        """)
        return (result as? String) ?? ""
    }

    /// Tools handled in `runTool`. The WebEngine checks the arguments of all others itself.
    private static let nativeTools: Set<String> = [
        "list_resources", "create_folder", "create_file", "rename_resource", "move_resources", "archive_resources",
        "unarchive_resources", "open_file", "get_screenshot", "export_combined_pdf", "export"
    ]

    /// Checks the arguments against the tool's schema in the WebEngine, if it is loaded and can.
    private func validateNativeTool(_ name: String, argsJSON: String) async throws {
        guard isWebReady, Self.nativeTools.contains(name) else { return }
        let problem = try await callJS(
            "return (await window.__paperBridge?.mcpValidateTool?.(name, args)) ?? null;", ["name": name, "args": argsJSON]
        )
        if let problem = problem as? String, !problem.isEmpty { throw ToolError(problem) }
    }

    private func runTool(_ name: String, sessionId: String, argsJSON: String) async -> String {
        let args = Self.object(argsJSON) ?? [:]
        let parentId = ProjectStore.parentId(in: args)
        let resourceIds = (args["resourceIds"] as? [String]) ?? []
        do {
            try await validateNativeTool(name, argsJSON: argsJSON)
            switch name {
            case "list_resources":
                let list = projectStore.listResourcesJSON(
                    parentId: parentId, includeArchived: (args["includeArchived"] as? Bool) ?? false, limit: args["limit"] as? Int
                )
                return Self.storeResult(markingOpenFile(in: list))
            case "create_folder":
                let result = projectStore.createFolderJSON(name: args["name"] as? String, parentId: parentId)
                pushHomeResourcesList()
                return Self.storeResult(result)
            case "create_file":
                if let given = args["name"], !(given is NSNull), !(given is String) {
                    throw ToolError("name must be a string. Nothing was created.")
                }
                let cloneFileId = args["cloneFileId"] as? String
                if let cloneFileId, isOpen(fileId: cloneFileId) { await waitForAutosave() }
                let result = projectStore.createFileJSON(name: args["name"] as? String, parentId: parentId, cloneFileId: cloneFileId)
                refreshProjectsList()
                return Self.storeResult(result)
            case "rename_resource":
                return Self.storeResult(await renameResource(
                    Self.string(args, "resourceId") ?? "", to: Self.string(args, "name") ?? ""
                ))
            case "move_resources":
                let result = projectStore.moveResourcesJSON(resourceIds: resourceIds, parentId: try Self.moveTarget(args))
                pushHomeResourcesList()
                return Self.storeResult(result)
            case "archive_resources", "unarchive_resources":
                let result = projectStore.setArchivedJSON(resourceIds: resourceIds, archived: name == "archive_resources")
                refreshProjectsList()
                return Self.storeResult(result)
            case "open_file":
                return try await openFile(args, sessionId: sessionId)
            case "get_fill_image":
                try checkFileIsOpen(args)
                return try await fillImage(args, sessionId: sessionId)
            case "get_screenshot":
                try checkFileIsOpen(args)
                return try await screenshot(args)
            case "export_combined_pdf":
                try checkFileIsOpen(args)
                let nodeIds = try Self.strings(args, "nodeIds")
                return Self.exportResult([try await exportCombinedPDF(nodeIds: nodeIds, pageIds: [nil], name: nil)])
            case "export":
                try checkFileIsOpen(args)
                let pageId = Self.string(args, "pageId")
                let jobs = try await exportJobs(args, pageId: pageId)
                let (native, web) = (jobs.filter(\.isNative), jobs.filter { !$0.isNative })
                let files = native.isEmpty ? [] : try await runExports(native, pageId: pageId, name: nil)
                guard !web.isEmpty else { return Self.exportResult(files) }
                // The canvas makes the rest, such as SVG
                var webArgs = args
                webArgs["nodes"] = Dictionary(grouping: web, by: \.nodeId).mapValues { $0.map(\.settings) }
                let rest = try await forwardToWebEngine("export", sessionId: sessionId, args: webArgs, argsJSON: Self.json(webArgs))
                return files.isEmpty ? rest : Self.merging(Self.exportResult(files), rest)
            default:
                break
            }
            try checkFileIsOpen(args)
            var forwardedArgs = args
            var forwardedJSON = argsJSON
            if name == "get_basic_info", forwardedArgs["fileId"] == nil,
               let currentProjectName, let openId = projectStore.fileId(forProject: currentProjectName) {
                forwardedArgs["fileId"] = openId
                forwardedJSON = Self.json(forwardedArgs)
            }
            return try await forwardToWebEngine(name, sessionId: sessionId, args: forwardedArgs, argsJSON: forwardedJSON)
        } catch {
            return Self.toolError(Self.describe(error))
        }
    }

    /// Runs a tool in the WebEngine, falling back to the server's built-in `paper_*` tools if it has no registry yet.
    func forwardToWebEngine(_ name: String, sessionId: String, args: [String: Any], argsJSON: String) async throws -> String {
        guard await waitForWebEngine() else { throw ToolError("Canvas not ready. Try again in a moment.") }
        let result = try await callJS("""
        if (typeof window.__paperBridge?.mcpCallTool !== 'function') return null;
        const result = await window.__paperBridge.mcpCallTool(sid, name, args);
        return typeof result === 'string' ? result : JSON.stringify(result ?? { content: [] });
        """, ["sid": sessionId, "name": name, "args": argsJSON])
        if let json = result as? String { return json }

        // This WebEngine has no tool registry yet: only the built-in paper_* tools can run
        return await withCheckedContinuation { continuation in
            if !mcpServer.callLegacyTool(name, args: args, completion: { continuation.resume(returning: $0) }) {
                continuation.resume(returning: Self.toolError("Unknown tool: \(name)"))
            }
        }
    }
}

// MARK: - MCP files

extension CanvasViewController {
    private func isOpen(fileId: String) -> Bool {
        guard let currentProjectName else { return false }
        return projectStore.fileId(forProject: currentProjectName) == fileId
    }

    /// Canvas tools only act on the open file, so refuse a call meant for another one.
    private func checkFileIsOpen(_ args: [String: Any]) throws {
        guard let fileId = args["fileId"] as? String else { return }
        guard projectStore.folderName(forFileId: fileId) != nil else { throw ToolError("File not found: \(fileId)") }
        guard !isOpen(fileId: fileId) else { return }
        throw ToolError("\(fileId) is not open on the iPad. Call open_file first.")
    }

    /// The canvas saves 450 ms after an edit. Waiting that out puts the latest edits on disk.
    private func waitForAutosave() async {
        try? await Task.sleep(nanoseconds: 650_000_000)
    }

    private func markingOpenFile(in list: String) -> String {
        guard let currentProjectName, let openId = projectStore.fileId(forProject: currentProjectName),
              var result = Self.object(list), var rows = result["resources"] as? [[String: Any]],
              let i = rows.firstIndex(where: { $0["id"] as? String == openId }) else { return list }
        rows[i]["open"] = true
        result["resources"] = rows
        return Self.json(result)
    }

    private func renameResource(_ resourceId: String, to name: String) async -> String {
        let wasOpen = isOpen(fileId: resourceId)
        if wasOpen { await waitForAutosave() }
        let oldFolder = projectStore.folderName(forFileId: resourceId)
        let result = projectStore.renameResourceJSON(resourceId: resourceId, name: name)
        guard Self.object(result)?["ok"] as? Bool == true, let oldFolder,
              let newFolder = projectStore.folderName(forFileId: resourceId) else {
            pushHomeResourcesList() // A renamed folder, or a refused rename the home screen has to undo
            return result
        }

        // Reload the open project so the canvas saves to the new directory. Until it has, redirect saves sent to the old one.
        if wasOpen, case .loaded(let project) = projectStore.loadProject(named: newFolder), project.name != currentProjectName {
            renamedProjects[oldFolder] = project.name
            await restoreAndWait(project)
            renamedProjects[oldFolder] = nil
        }
        refreshProjectsList()
        return result
    }

    private func openFile(_ args: [String: Any], sessionId: String) async throws -> String {
        let target = Self.string(args, "fileId").map(ProjectStore.parseOpenFileTarget)
        guard let fileId = target?.fileId, let folder = projectStore.folderName(forFileId: fileId) else {
            throw ToolError("File not found. Use list_resources to find file IDs.")
        }
        guard await waitForWebEngine() else { throw ToolError("Canvas not ready. Try again in a moment.") }
        await lastCapture?.value // Changing the canvas would spoil a capture that is still running
        let pageId = Self.string(args, "pageId") ?? target?.pageId
        let alreadyOpen = isOpen(fileId: fileId)
        // With the file already open, `pageId` is ignored so the user isn't pulled away from the page they are on
        if !alreadyOpen {
            guard case .loaded(var project) = projectStore.loadProject(named: folder),
                  var state = Self.object(project.stateJSON), let pages = state["pages"] as? [String: Any] else {
                throw ToolError("Could not read \(folder). Its files were left unchanged.")
            }
            if let pageId {
                guard pages[pageId] != nil else { throw ToolError("Page not found: \(pageId)") }
                state["activePage"] = pageId
                project = ProjectStore.LoadedProject(stateJSON: Self.json(state), name: project.name)
            }
            await restoreAndWait(project)
        }
        let activePage = try await callJS("""
        document.getElementById('projectsHome')?.classList.add('hidden');
        document.getElementById('paperEditor')?.classList.remove('hidden');
        return window.__paperApp?.activePage ?? null;
        """)
        let openedPage = (activePage as? String) ?? ""
        var basicArgs: [String: Any] = ["fileId": fileId]
        if !openedPage.isEmpty { basicArgs["pageId"] = openedPage }
        let basic = try await forwardToWebEngine("get_basic_info", sessionId: sessionId, args: basicArgs, argsJSON: Self.json(basicArgs))
        if let obj = Self.object(basic), (obj["isError"] as? Bool) != true {
            return basic
        }
        var info: [String: Any] = ["ok": true, "fileId": fileId, "name": currentProjectName ?? folder, "alreadyOpen": alreadyOpen]
        info["pageId"] = activePage as? String
        return Self.toolResult([["type": "text", "text": Self.json(info)]])
    }
}
