import PhotosUI
import UIKit
import WebKit

// MARK: - WKScriptMessageHandler (WebEngine -> Native)

extension CanvasViewController {
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "paperNative",
              let body = message.body as? [String: Any],
              let type = body["type"] as? String else {
            return
        }

        switch type {
        case "engineReady":
            isWebReady = true
            pushNativeMetrics()
            switch projectStore.loadProjectForLaunch() {
            case .loaded(let project):
                restoreInCanvas(project)
            case .unreadable:
                reportUnreadableProject()
            case .missing:
                webView.evaluateJavaScript("window.__paperBridge && window.__paperBridge.enableAutoSave();", completionHandler: nil)
            }
            hasRestoredLaunchProject = true
            openPendingLink()
        case "microAudio":
            if let kindRaw = body["kind"] as? String,
               let kind = MicroAudioEngine.ClickKind(rawValue: kindRaw) {
                audioEngine.play(kind)
            }
        case "audioSettings":
            if let enabled = body["enabled"] as? Bool {
                audioEngine.isEnabled = enabled
            }
            if let profileRaw = body["profile"] as? String,
               let profile = MicroAudioEngine.SoundProfile(rawValue: profileRaw) {
                audioEngine.profile = profile
                audioEngine.isEnabled = (profile != .off)
            }
            if let previewKindRaw = body["previewKind"] as? String,
               let previewKind = MicroAudioEngine.ClickKind(rawValue: previewKindRaw) {
                audioEngine.play(previewKind)
            } else if (body["preview"] as? Bool) == true {
                audioEngine.play(.snap)
            }
        case "floatingRects":
            if let list = body["rects"] as? [[String: Double]] {
                pencilOverlay.excludedRects = list.compactMap { r in
                    guard let x = r["x"], let y = r["y"], let w = r["w"], let h = r["h"], w > 0, h > 0 else { return nil }
                    return CGRect(x: x, y: y, width: w, height: h)
                }
            }
        case "toolChanged":
            let tool = (body["tool"] as? String) ?? "select"
            activeTool = tool
            pencilOverlay.capturesInkStrokes = (tool == "sketch" || tool == "agent")
            if tool != "select" && isForceDrillActive {
                isForceDrillActive = false
                metalRenderer?.activeForce = 0
                pencilDidForceDrill(point: lastHoverPoint, normForce: 0, phase: "ended")
            }
        case "panelsChanged":
            pencilOverlay.panelsHidden = (body["hidden"] as? Bool) ?? false
        case "saveProject":
            if let name = (body["name"] as? String).map(currentName(for:)),
               let stateJSON = body["stateJSON"] as? String,
               let plainHTML = body["plainHTML"] as? String {
                currentProjectName = name
                if let err = save(name, stateJSON: stateJSON, plainHTML: plainHTML, message: body) { showToast(err) }
                let now = CACurrentMediaTime()
                if let rectDict = body["rect"] as? [String: Double],
                   (now - lastAutoThumbTime) > 6.0 {
                    lastAutoThumbTime = now
                    captureCanvasThumbnail(projectName: name, rectDict: rectDict, completion: nil)
                }
            }
        case "renameProject":
            if let oldName = body["oldName"] as? String,
               let newName = body["newName"] as? String {
                if let err = projectStore.renameProject(from: oldName, to: newName) {
                    let js = "window.__paperBridge && window.__paperBridge.renameFailed(\(jsString(oldName)), \(jsString(err)));"
                    webView.evaluateJavaScript(js, completionHandler: nil)
                } else {
                    currentProjectName = newName
                    let js = "window.__paperBridge && window.__paperBridge.renameSucceeded(\(jsString(newName)));"
                    webView.evaluateJavaScript(js, completionHandler: nil)
                    pushHomeResourcesList()
                }
            }
        case "captureThumbnailAndGoHome":
            let name = currentName(for: (body["name"] as? String) ?? "")
            if let stateJSON = body["stateJSON"] as? String,
               let plainHTML = body["plainHTML"] as? String {
                if let err = save(name, stateJSON: stateJSON, plainHTML: plainHTML, message: body) { showToast(err) }
            }
            let rectDict = body["rect"] as? [String: Double]
            captureCanvasThumbnail(projectName: name, rectDict: rectDict) { [weak self] in
                guard let self else { return }
                let listJSON = self.projectStore.listProjectSummariesJSON()
                let js = "window.__paperBridge && window.__paperBridge.enterProjectsHome(\(self.jsString(listJSON)));"
                self.webView.evaluateJavaScript(js, completionHandler: nil)
                self.pushHomeResourcesList()
            }
        case "listProjects":
            refreshProjectsList()
        case "listHomeResources":
            pushHomeResourcesList()
        case "createHomeFolder":
            if let name = body["name"] as? String {
                showStoreError(projectStore.createFolderJSON(name: name, parentId: body["parentId"] as? String))
                pushHomeResourcesList()
            }
        case "moveHomeResource":
            if let resourceId = body["resourceId"] as? String {
                showStoreError(projectStore.moveResourcesJSON(resourceIds: [resourceId], parentId: body["parentId"] as? String))
                pushHomeResourcesList()
            }
        case "archiveHomeResource":
            if let resourceId = body["resourceId"] as? String, let archived = body["archived"] as? Bool {
                showStoreError(projectStore.setArchivedJSON(resourceIds: [resourceId], archived: archived))
                refreshProjectsList()
            }
        case "setResourceTags":
            if let resourceId = body["resourceId"] as? String, let tags = body["tags"] as? [String] {
                showStoreError(projectStore.setResourceTagsJSON(resourceId: resourceId, tags: tags))
                pushHomeResourcesList()
            }
        case "openProject":
            if let name = body["name"] as? String {
                switch projectStore.loadProject(named: name) {
                case .loaded(let project):
                    restoreInCanvas(project)
                case .unreadable:
                    reportUnreadableProject(name)
                case .missing:
                    currentProjectName = name
                    let js = "window.__paperBridge && window.__paperBridge.openNewProject(\(jsString(name)));"
                    webView.evaluateJavaScript(js, completionHandler: nil)
                }
            }
        case "deleteProject":
            if let name = body["name"] as? String {
                projectStore.deleteProject(named: name)
                refreshProjectsList()
            }
        case "shareHTML":
            if let name = (body["name"] as? String).map(currentName(for:)),
               let stateJSON = body["stateJSON"] as? String,
               let plainHTML = body["plainHTML"] as? String {
                if let err = save(name, stateJSON: stateJSON, plainHTML: plainHTML, message: body) {
                    showToast(err)
                    return
                }
                let fileURL = projectStore.htmlFileURL(named: name)
                presentShareSheet(items: [fileURL])
            }
        case "shareFile":
            // Only the last path component is used, so a name can't write outside the temporary folder
            guard let base64 = body["base64"] as? String, let data = Data(base64Encoded: base64) else {
                showToast("Could not export the file: its data could not be read")
                return
            }
            let file = ((body["name"] as? String ?? "") as NSString).lastPathComponent
            shareTemporaryFile(data, named: file.isEmpty || file.hasPrefix(".") || file == "/" ? "Paper export" : file)
        case "shareSnapshot":
            let isJPG = (body["format"] as? String) == "jpg"
            let imageName = (body["name"] as? String) ?? "Paper"
            let rectDict = body["rect"] as? [String: Double]
            let snapConfig = WKSnapshotConfiguration()
            if let r = rectDict,
               let x = r["x"], let y = r["y"], let w = r["w"], let h = r["h"], w > 20, h > 20 {
                snapConfig.rect = CGRect(x: x, y: y, width: w, height: h)
            }
            webView.takeSnapshot(with: snapConfig) { [weak self] image, error in
                guard let self else { return }
                self.webView.evaluateJavaScript("window.__paperBridge && window.__paperBridge.finishCapture();", completionHandler: nil)
                guard let image else {
                    self.showToast("Could not capture the canvas: \(error?.localizedDescription ?? "no image was returned")")
                    return
                }
                if isJPG {
                    guard let data = image.jpegData(compressionQuality: 0.92) else {
                        self.showToast("Could not export the image as JPG")
                        return
                    }
                    self.shareTemporaryFile(data, named: "\((imageName as NSString).lastPathComponent).jpg")
                } else {
                    self.presentShareSheet(items: [image])
                }
            }
        case "exportPDF":
            let nodeIds = (body["nodeIds"] as? [String]) ?? (body["nodeId"] as? String).map { [$0] } ?? []
            let name = (body["name"] as? String) ?? currentProjectName ?? "Paper"
            Task { @MainActor in
                do {
                    let pdf = try await self.renderCombinedPDF(nodeIds: nodeIds, pageIds: [nil])
                    self.shareTemporaryFile(pdf.data, named: "\(self.projectStore.sanitizedFolderName(name) ?? "Paper").pdf")
                } catch {
                    self.showToast("Could not export PDF: \(Self.describe(error))")
                }
                _ = try? await self.callJS("window.__paperBridge?.finishCapture(); return true;")
            }
        case "pickPhoto":
            presentPhotoPicker()
        case "pasteClipboard":
            if let text = UIPasteboard.general.string, !text.isEmpty {
                let js = "window.__paperBridge && window.__paperBridge.pasteContent(\(jsString(text)));"
                webView.evaluateJavaScript(js, completionHandler: nil)
            } else {
                let js = "window.__paperBridge && window.__paperBridge.showToast('Clipboard is empty — copy HTML, SVG, or text first');"
                webView.evaluateJavaScript(js, completionHandler: nil)
            }
        default:
            break
        }
    }
}

// MARK: - Bridge metrics and JavaScript helpers

extension CanvasViewController {
    /// Sends the native frame rate and MCP endpoint, token and live status to the canvas bridge.
    func pushNativeMetrics(hz: Double = 120, isLive: Bool? = nil) {
        guard isWebReady else { return }
        let live = isLive ?? mcpServer.isListening
        let js = "window.__paperBridge && window.__paperBridge.setNativeMetrics(\(String(format: "%.1f", hz)), \(jsString(mcpEndpointURL)), \(jsString(mcpServer.sessionToken)), \(live ? "true" : "false"));"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    func jsString(_ str: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: [str]),
              let arr = String(data: data, encoding: .utf8),
              arr.count >= 2 else {
            return "\"\""
        }
        return String(arr.dropFirst().dropLast())
    }
}

// MARK: - Save, load, share and home resource helpers

extension CanvasViewController {
    /// `message` may also carry the page's `tokensCSS`, `theme` and `pageBg` for the standalone index.html.
    private func save(_ name: String, stateJSON: String, plainHTML: String, message: [String: Any]) -> String? {
        projectStore.save(
            projectName: name, stateJSON: stateJSON, plainHTML: plainHTML,
            tokensCSS: message["tokensCSS"] as? String, theme: message["theme"] as? String, pageBg: message["pageBg"] as? String
        )
    }

    /// The name saves should go to, following a rename the canvas hasn't caught up with.
    private func currentName(for name: String) -> String {
        guard let folder = projectStore.sanitizedFolderName(name) else { return name }
        return renamedProjects[folder] ?? name
    }

    private func restoreInCanvas(_ project: ProjectStore.LoadedProject) {
        currentProjectName = project.name
        let js = "window.__paperBridge && window.__paperBridge.restoreProject(\(jsString(project.stateJSON)), \(jsString(project.name)));"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    private func reportUnreadableProject(_ name: String = "your last project") {
        let message = "Could not read \(name). Its files were left unchanged."
        webView.evaluateJavaScript("window.__paperBridge && window.__paperBridge.openProjectFailed(\(jsString(message)));", completionHandler: nil)
    }

    private func captureCanvasThumbnail(projectName: String, rectDict: [String: Double]?, completion: (() -> Void)?) {
        let snapConfig = WKSnapshotConfiguration()
        if let r = rectDict,
           let x = r["x"], let y = r["y"], let w = r["w"], let h = r["h"], w > 40, h > 40 {
            snapConfig.rect = CGRect(x: x, y: y, width: w, height: h)
        }
        snapConfig.snapshotWidth = 520
        webView.takeSnapshot(with: snapConfig) { [weak self] image, _ in
            defer { completion?() }
            guard let self, let image else { return }
            let thumb = Self.downscale(image: image, maxDimension: 520)
            if let jpeg = thumb.jpegData(compressionQuality: 0.78) {
                self.projectStore.saveThumbnail(projectName: projectName, jpegData: jpeg)
            }
        }
    }

    private func showToast(_ message: String) {
        webView.evaluateJavaScript("window.__paperBridge && window.__paperBridge.showToast(\(jsString(message)));", completionHandler: nil)
    }

    /// Shares `data` from a folder of its own, so the file keeps its plain name, and deletes it once sharing is over.
    private func shareTemporaryFile(_ data: Data, named name: String) {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("share-\(UUID().uuidString)", isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let url = folder.appendingPathComponent(name)
            try data.write(to: url, options: .atomic)
            presentShareSheet(items: [url], deletingAfterwards: folder)
        } catch {
            try? FileManager.default.removeItem(at: folder)
            showToast("Could not export \(name): \(error.localizedDescription)")
        }
    }

    private func presentShareSheet(items: [Any], deletingAfterwards temporary: URL? = nil) {
        guard presentedViewController == nil else {
            if let temporary { try? FileManager.default.removeItem(at: temporary) }
            showToast("Close the open sheet, then share again")
            return
        }
        audioEngine.play(.commit)
        let vc = UIActivityViewController(activityItems: items, applicationActivities: nil)
        if let temporary {
            vc.completionWithItemsHandler = { activity, completed, _, _ in
                // Backing out of one activity returns to the sheet, where the file is still needed
                guard completed || activity == nil else { return }
                try? FileManager.default.removeItem(at: temporary)
            }
        }
        if let pop = vc.popoverPresentationController {
            pop.sourceView = view
            pop.sourceRect = CGRect(x: view.bounds.width - 140, y: 54, width: 1, height: 1)
            pop.permittedArrowDirections = [.up, .right]
        }
        present(vc, animated: true)
    }

    private func presentPhotoPicker() {
        var config = PHPickerConfiguration()
        config.selectionLimit = 1
        config.filter = .images
        let picker = PHPickerViewController(configuration: config)
        picker.delegate = self
        present(picker, animated: true)
    }

    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        guard let provider = results.first?.itemProvider,
              provider.canLoadObject(ofClass: UIImage.self) else {
            return
        }
        provider.loadObject(ofClass: UIImage.self) { [weak self] obj, _ in
            guard let self, let image = obj as? UIImage else { return }
            let resized = Self.downscale(image: image, maxDimension: 1200)
            guard let jpeg = resized.jpegData(compressionQuality: 0.84) else { return }
            let dataURL = "data:image/jpeg;base64,\(jpeg.base64EncodedString())"
            DispatchQueue.main.async {
                self.audioEngine.play(.commit)
                let js = "window.__paperBridge && window.__paperBridge.insertImage(\(self.jsString(dataURL)));"
                self.webView.evaluateJavaScript(js, completionHandler: nil)
            }
        }
    }

    private static func downscale(image: UIImage, maxDimension: CGFloat) -> UIImage {
        let size = image.size
        let longest = max(size.width, size.height)
        guard longest > maxDimension else { return image }
        let ratio = maxDimension / longest
        let target = CGSize(width: size.width * ratio, height: size.height * ratio)
        let renderer = UIGraphicsImageRenderer(size: target)
        return renderer.image { _ in
            image.draw(in: CGRect(origin: .zero, size: target))
        }
    }

    func refreshProjectsList() {
        let js = "window.__paperBridge && window.__paperBridge.receiveProjectsList(\(jsString(projectStore.listProjectSummariesJSON())));"
        webView.evaluateJavaScript(js, completionHandler: nil)
        pushHomeResourcesList()
    }

    /// Sends every folder and file to the home screen, as a JSON string like `receiveProjectsList`.
    func pushHomeResourcesList() {
        let js = "window.__paperBridge?.homeResourcesList?.(\(jsString(projectStore.listHomeResourcesJSON())));"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    private func showStoreError(_ result: String) {
        let parsed = Self.object(result)
        if parsed?["ok"] as? Bool != true { showToast(parsed?["error"] as? String ?? "Something went wrong.") }
    }

    /// Reloads the open project and waits for the canvas to take it. Until then, saves can still name the previous project.
    func restoreAndWait(_ project: ProjectStore.LoadedProject) async {
        currentProjectName = project.name
        _ = try? await callJS(
            "window.__paperBridge?.restoreProject(state, name); return true;",
            ["state": project.stateJSON, "name": project.name]
        )
        currentProjectName = project.name // A save of the previous project may have arrived meanwhile
    }
}

// MARK: - paper:// links

extension CanvasViewController {
    /// Opens a `paper://open/<project>?page=<id>&node=<id>` link, once the canvas is ready.
    static func open(_ url: URL) {
        pendingLink = url
        current?.openPendingLink()
    }

    private func openPendingLink() {
        guard hasRestoredLaunchProject, let url = Self.pendingLink else { return }
        Self.pendingLink = nil
        Task { @MainActor in
            do { try await openLink(url) } catch { showToast(Self.describe(error)) }
        }
    }

    private func openLink(_ url: URL) async throws {
        guard let link = ProjectStore.parseDeepLink(url) else { throw ToolError("This link can't be opened") }
        await lastCapture?.value // Changing the canvas would spoil a capture that is still running
        let folder = projectStore.sanitizedFolderName(link.project)
        if folder == nil || folder != currentProjectName.flatMap(projectStore.sanitizedFolderName) {
            switch projectStore.loadProject(named: link.project) {
            case .loaded(let project): await restoreAndWait(project)
            case .missing: throw ToolError("\"\(link.project)\" is not on this iPad")
            case .unreadable: throw ToolError("Could not read \"\(link.project)\". Its files were left unchanged.")
            }
        }
        let problem = try await callJS("""
        const app = window.__paperApp;
        if (!app) return 'Canvas not ready';
        if (pageId) {
          const page = app.document.getPage(pageId);
          if (!page || page.divider) return 'The linked page no longer exists';
        }
        const result = app.openDeepLink(null, pageId || null, nodeId || null);
        if (pageId && result.page !== pageId) return 'The linked page no longer exists';
        if (nodeId && !result.selected) return 'The linked layer no longer exists';
        return null;
        """, ["pageId": link.pageId ?? "", "nodeId": link.nodeId ?? ""])
        if let problem = problem as? String { throw ToolError(problem) }
    }
}
