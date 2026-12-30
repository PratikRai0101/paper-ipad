# Paper Desktop MCP parity

Reference contract: **Paper Desktop 0.5.20** (re-verified against the installed 0.5.21 artifacts; the 0.5.21 release was a maintenance/security update with no tool-contract changes).

This page maps every canonical Paper Desktop MCP tool and every kept legacy alias to the code that implements it, plus the intentional differences. For the repository architecture and module responsibilities, see [ARCHITECTURE.md](ARCHITECTURE.md).

## Summary

- **49 canonical tools** from Paper Desktop 0.5.20: matching names, titles, descriptions, input schemas, annotations (`readOnlyHint`, `destructiveHint`, `openWorldHint`) and result shapes.
- **5 legacy `paper_*` aliases** kept for older clients.
- **MCP protocol:** Streamable HTTP (JSON-RPC 2.0) on the iPad LAN at port 4318; accepted protocol versions `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`.
- **Transport/security:** Host/Origin validation, Bearer auth, body limits; native resource/file and capture/export tools are gated to the open local file.
- **Schema source of truth:** `WebEngine/src/mcp/schemas.js` (re-exported by `mcp-registry.js`; validation in `mcp/validate.js`); both the WebEngine adapter and native Swift server validate against it (`validateToolCall`).
- **Tool definitions and schemas** are tested in `tests/mcp-parity.test.mjs`, dispatch/result shapes in the same suite, and live canvas/MCP flows in `tests/parity-e2e.test.mjs`.

## Canonical tools (49)

### Inspection (10)

| Tool | Implementation | Notes / tests |
| --- | --- | --- |
| `get_basic_info` | `mcp-registry.js` (`buildBasicInfo`, `createMcpDispatcher`); `mcp-adapter.js` `getBasicInfo`; native open-file `fileId` injection in `CanvasViewController+MCP.swift` `runTool` | Returns `fileName`, `pageName`, `pageId`, `rootNodeId`, `url`, `nodeCount`, `artboardCount`, `pages` with `type`/`isActive`, `tokens.items`, `guides`, `workingNodes`; `mcp-parity.test.mjs`, `parity-e2e.test.mjs` |
| `get_node_info` | `mcp-registry.js` dispatch + `mcp-adapter.js` `getNodeInfo` | Node shape includes `id`, `component`, `textContent`, `artboardId`, `worldX`/`worldY`; returns `notFound` for missing ids; `mcp-parity.test.mjs`, `parity-e2e.test.mjs` |
| `get_children` | `mcp-registry.js` dispatch + `mcp-adapter.js` `getChildren` | Layer order preserved; parent/page targets; `notFound`; `parity-e2e.test.mjs` |
| `get_tree_summary` | `mcp-registry.js` dispatch + `mcp-adapter.js` `getTreeSummary` | Depth clamped 0–10 (default 3); text `summary` per node; `mcp-parity.test.mjs`, `parity-e2e.test.mjs` |
| `find_nodes` | `mcp-registry.js` dispatch + `mcp-adapter.js` `findNodes` | Wildcard names/text/styles + filters/component/page/node scope; returns `matched`, `total`, `location`, `byArtboard`; `parity-e2e.test.mjs` |
| `get_selection` | `mcp-registry.js` dispatch + `mcp-adapter.js` `getSelection` / `getPencilTelemetry`; `Sources/Rendering/OverlayMetalRenderer.swift` / `Sources/Input/PencilOverlayView.swift` for live Pencil data | Includes selection and hover telemetry when available; `parity-e2e.test.mjs`, `swift-tests.swift` |
| `get_computed_styles` | `mcp-registry.js` dispatch + `mcp-adapter.js` `getComputedStyles` | Returns `{ styles: { <nodeId>: {…} | null }, nodes, notFound }`; `mcp-parity.test.mjs`, `parity-e2e.test.mjs` |
| `get_fill_image` | Native `CanvasViewController+Export.swift` `fillImage`; URL guard in `LocalMCPServer.isPublicRemoteImageURL`; WebEngine fallback `McpAdapter.getFillImage` | Decodes data URLs or downloads remote http(s) fills as JPEG (16 MB cap; private/loopback hosts rejected); `swift-tests.swift`, `parity-e2e.test.mjs` |
| `get_screenshot` | Native `CanvasViewController+Export.swift` `screenshot`; WebEngine `McpAdapter.#runExport` | PNG/JPEG screenshot of selection/node/artboard with scale/region; native capture uses `WKWebView` tiles; `swift-tests.swift`, `parity-e2e.test.mjs` |
| `get_font_family_info` | `mcp-adapter.js` `getFontFamilyInfo` | System fonts checked locally; Google Fonts available only in online web preview, explicitly unavailable in offline `paper-app://` host with errors; `mcp-parity.test.mjs`, `parity-e2e.test.mjs` |

### Creation, editing and working set (10)

| Tool | Implementation | Notes / tests |
| --- | --- | --- |
| `create_artboard` | `mcp-registry.js` dispatch + `mcp-adapter.js` `createArtboard` | Accepts styles + page; returns created node; `mcp-parity.test.mjs`, `parity-e2e.test.mjs` |
| `write_jsx` | `mcp-registry.js` sanitize (`jsxToSafeHtml`) → `mcp-adapter.js` `writeHtml` (`writeJsx` alias) | Strict static parser; supports `targetNodeId`, `mode` (`insert-children`/`replace`), `slot`; `mcp-parity.test.mjs`, `parity-e2e.test.mjs` |
| `write_html` | `mcp-registry.js` sanitize → `mcp-adapter.js` `writeHtml` | Sanitized HTML insertion/replacement; `parity-e2e.test.mjs` |
| `update_styles` | `mcp-registry.js` dispatch + `mcp-adapter.js` `updateStyles` | Multiple update groups; invalid CSS rejected before mutation; one undo step; `mcp-parity.test.mjs`, `parity-e2e.test.mjs` |
| `set_text_content` | `mcp-registry.js` dispatch + `mcp-adapter.js` `setTextContent` | Supports `textContent`/`text` and sanitized rich `html` (inline text styles only); `parity-e2e.test.mjs` |
| `rename_nodes` | `mcp-registry.js` dispatch + `mcp-adapter.js` `renameNodes` | Updates labels, returns `updates`; `parity-e2e.test.mjs` |
| `delete_nodes` | `mcp-registry.js` dispatch + `mcp-adapter.js` `deleteNodes` | Removes layers and fixes references; `parity-e2e.test.mjs` |
| `duplicate_nodes` | `mcp-registry.js` dispatch + `mcp-adapter.js` `duplicateNodes` | Returns `createdNodes`, remapped ids and overrides; `parity-e2e.test.mjs` |
| `move_nodes` | `mcp-registry.js` dispatch + `mcp-adapter.js` `moveNodes` | Reparent/reorder with `moves`, geometry and `affectedParents`; `parity-e2e.test.mjs` |
| `finish_working_on_nodes` | `mcp-registry.js` session `workingNodes` set | Clears working markers; optional `nodeIds` subset; returns `finished`/`count`; `parity-e2e.test.mjs` |

### Components (6)

| Tool | Implementation | Notes / tests |
| --- | --- | --- |
| `write_jsx_component` | `mcp-registry.js` dispatch + `mcp-adapter.js` `writeJsxComponent` + `PaperDocument.upsertComponent` (`document.js`) | Parses function/module JSX; stores props/slots/prop metadata; redraws instances; `mcp-parity.test.mjs`, `parity-e2e.test.mjs` |
| `get_jsx_component` | `mcp-registry.js` dispatch + `PaperDocument.getComponent` (`document.js`) | Returns component metadata, props, slots, source; `parity-e2e.test.mjs` |
| `export_jsx_component` | `mcp-registry.js` dispatch + `PaperDocument.getComponent` / component module fallback | Returns exportable JSX module; `parity-e2e.test.mjs` |
| `update_props` | `mcp-registry.js` dispatch + `mcp-adapter.js` `updateProps` + `components.js` redraw | Per-instance props and `resetProps`; shader props included; one undo step; `parity-e2e.test.mjs`, `roadmap-e2e.test.mjs` |
| `reset_overrides` | `mcp-registry.js` dispatch + `mcp-adapter.js` `resetOverrides` + `components.js` `recordOverrides` + `PaperDocument.resetOverrides` | Records then clears instance overrides and redraws; `parity-e2e.test.mjs` |
| `set_component_link` | `mcp-registry.js` dispatch + `PaperDocument.setComponentLink` (`document.js`) | Stores codebase link metadata; rolls back on hook failure; `mcp-parity.test.mjs` |

### Code and export (4)

| Tool | Implementation | Notes / tests |
| --- | --- | --- |
| `get_jsx` | `mcp-registry.js` dispatch + `mcp-adapter.js` `getJsx` + `codegen.js` / `components.js` | Inline or Tailwind JSX; `parity-e2e.test.mjs`, `editor-flow.test.mjs` |
| `export_jsx` | `mcp-registry.js` dispatch + `mcp-adapter.js` `exportJsx` | Inline/Tailwind export; `parity-e2e.test.mjs` |
| `export` | Native `CanvasViewController+Export.swift` `exportJobs` / `runExports` (native formats); WebEngine `McpAdapter.#runExport` (web formats); native + web result merging | Returns `exports` list; native writes to `_exports` or shares; format limits in [Deliberate differences](#deliberate-differences); `swift-tests.swift`, `parity-e2e.test.mjs`, `roadmap-e2e.test.mjs` |
| `export_combined_pdf` | Native `CanvasViewController+Export.swift` `exportCombinedPDF` / `renderCombinedPDF` (PDFKit + WKWebView PDF pages) | One PDF page per node; explicit `nodeIds` order is preserved, and top-to-bottom / left-to-right sorting applies only when `nodeIds` is omitted; `swift-tests.swift` |

### Pages, tokens and comments (11)

| Tool | Implementation | Notes / tests |
| --- | --- | --- |
| `create_page` | `mcp-registry.js` dispatch + `PaperDocument.createPage` + `mcp-adapter.js` `#applyPages` | Inserts after current page; supports icon/divider/background; `mcp-parity.test.mjs`, `parity-e2e.test.mjs` |
| `update_pages` | `mcp-registry.js` dispatch + `PaperDocument.updatePages` + `#applyPages` | Renames/re-icons pages; validates unknown/blank; `parity-e2e.test.mjs` |
| `arrange_pages` | `mcp-registry.js` dispatch + `PaperDocument.arrangePages` + `#applyPages` | Complete order, divider support/removal; atomic validation; `mcp-parity.test.mjs` |
| `get_tokens` | `mcp-registry.js` dispatch + `PaperDocument.getTokens` | `json`/`css`/`tailwind` formats; type/name filters; `mcp-parity.test.mjs`, `parity-e2e.test.mjs` |
| `create_tokens` | `mcp-registry.js` dispatch + `PaperDocument.createTokens` + `mcp-adapter.js` `#applyTokens` | Canonical `--name` CSS variables; validates token safety; `parity-e2e.test.mjs`, `roadmap-e2e.test.mjs` |
| `set_tokens` | `mcp-registry.js` dispatch + `PaperDocument.setTokens` + `#applyTokens` | Update/rename/delete; aliases and derived expressions validated; `parity-e2e.test.mjs`, `roadmap-effects.test.mjs` |
| `list_comment_threads` | `mcp-registry.js` dispatch + `PaperDocument.listCommentThreadsPage` | Filters/search/sort/pagination; returns `commentThreads`, `count`, `offset`, `truncated`; `mcp-parity.test.mjs`, `parity-e2e.test.mjs` |
| `get_comment_thread` | `mcp-registry.js` dispatch + `PaperDocument.getCommentThread` / `commentThreadDetail` | Full thread with messages/replies; `parity-e2e.test.mjs` |
| `list_comment_thread_authors` | `mcp-registry.js` dispatch + `PaperDocument.listCommentThreadAuthors` | Author summaries and counts; `parity-e2e.test.mjs` |
| `set_comment_thread_status` | `mcp-registry.js` dispatch + `PaperDocument.setCommentThreadStatus` | Open/resolved status; local document only; `parity-e2e.test.mjs` |
| `get_guide` | `guides.js` `getGuide` + `GUIDE_TOPICS` | Serves local Markdown guides offline; `mcp-parity.test.mjs` |

*(Pages/tokens/comments count above includes 3 pages + 3 tokens + 4 comment tools + 1 guide = 11 total.)*

### Resources and files (8)

These are deliberately native: the iPad has no cloud workspace, so files/folders are real local folders managed by `ProjectStore`.

| Tool | Implementation | Notes / tests |
| --- | --- | --- |
| `list_resources` | `CanvasViewController+MCP.swift` `runTool` + `ProjectStore.listResourcesJSON` | Nested folders, tags, archive, limit/type filters; marks the open file; `swift-tests.swift` |
| `open_file` | `CanvasViewController+MCP.swift` `openFile` + `ProjectStore.parseOpenFileTarget` / `loadProject` | Loads project into canvas; returns `get_basic_info`-shaped result; `open_file` needs `fileId`; ignores `pageId` if already open; `swift-tests.swift` |
| `create_file` | `CanvasViewController+MCP.swift` `runTool` + `ProjectStore.createFileJSON` | Creates blank or cloned file in folder; refreshes Home; `swift-tests.swift` |
| `create_folder` | `CanvasViewController+MCP.swift` `runTool` + `ProjectStore.createFolderJSON` | Nested folders; refreshes Home; `swift-tests.swift` |
| `rename_resource` | `CanvasViewController+MCP.swift` `renameResource` + `ProjectStore.renameResourceJSON` | Renames file/folder on disk and updates open document name; `swift-tests.swift` |
| `move_resources` | `CanvasViewController+MCP.swift` `runTool` + `ProjectStore.moveResourcesJSON` | Atomically moves files/folders; rejects moving a folder into itself; accepts `parentId: null` for top level; `swift-tests.swift` |
| `archive_resources` | `CanvasViewController+MCP.swift` `runTool` + `ProjectStore.setArchivedJSON` | Archives resources and descendants; lifts children? See `swift-tests.swift` for exact tree semantics; `swift-tests.swift` |
| `unarchive_resources` | `CanvasViewController+MCP.swift` `runTool` + `ProjectStore.setArchivedJSON` | Restores archived resources; `swift-tests.swift` |

## Legacy aliases (5)

Kept for compatibility with older Paper for iPad clients; not part of Paper Desktop's canonical 49-tool surface.

| Tool | Implementation | Notes / tests |
| --- | --- | --- |
| `paper_get_tree` | `mcp-registry.js` legacy branch → `mcp-adapter.js` `mcpGetTree` / `app/bridge.js` bridge | Returns live DOM tree, tags, dimensions, components, shaders; `mcp-parity.test.mjs`, `parity-e2e.test.mjs` |
| `paper_get_selection` | `mcp-registry.js` legacy branch → `mcp-adapter.js` `getSelection` / `app/bridge.js` `mcpGetSelection` | Selection + computed styles + Pencil hover telemetry; `mcp-parity.test.mjs` |
| `paper_write_html` | `mcp-registry.js` legacy branch + `app/bridge.js` `mcpUpsertHtml` / `scene.js` `upsertHtmlArtboard` | Legacy id/name/html artboard upsert; `mcp-parity.test.mjs` |
| `paper_update_styles` | `mcp-registry.js` legacy branch + `mcp-adapter.js` / `app/bridge.js` `mcpUpdateStyles` | Legacy nodeId + styles mutation; `mcp-parity.test.mjs` |
| `paper_apply_shader` | `mcp-registry.js` legacy branch + `mcp-adapter.js` `applyShader` + `scene.js` | Attaches one of the 32 WebGL2 shaders with angle/tilt; `mcp-parity.test.mjs` |

## Deliberate differences

These are product boundaries or intentional compatibility relaxations, not missing mappings. Do not “fix” them to imitate unavailable cloud/platform behaviour without deciding to change the product scope.

1. **`fileId` is optional** on file-scoped tools and defaults to the open file. Only `open_file` requires it. If a `fileId` names a file that exists but is not open, native handlers return an error telling the client to call `open_file` first.
2. **`move_resources` accepts `parentId: null`** for the top level (Desktop's schema uses a string parent id).
3. **Offline host and fonts:** the app runs from `paper-app://` with no network dependency. System fonts are checked locally; Google-only families are reported unavailable in `get_font_family_info` with `errors`/`offline` metadata. The online web preview can use them.
4. **Exports are platform-dependent:**
   - Native iPad: `pdf`, `png`, `jpg`/`jpeg`, `avif`, `mp4`; PDFs via `export_combined_pdf` or `export` (PDFKit/WKWebView).
   - WebEngine formats: `html`, `jsx`, `tailwind`, `css`, `svg`, `png`, `jpg`, `webp`.
   - Unsupported formats return a clear error; WebM is not supported.
5. **Resources are local files:** `list_resources`/file/folder tools operate on `Documents/PaperProjects/` via `ProjectStore`; there is no Paper cloud workspace, permissions model, remote MCP, authentication, or collaboration backend. Comments exist locally in the document model without syncing.
6. **Guides are local:** `get_guide` serves bundled Markdown from `guides.js`; Figma import and image generation are guided local workflows, not Figma/AI API integrations.
7. **Shaders are independent implementations:** 32 total = Paper Desktop's 30 shader names + `HalftoneDither` + `ParticleSystem`. Same catalog names/defaults and parameter conventions, but not pixel-identical renders of Paper's internal WebGL implementation.
8. **Native host capture:** screenshots/PDFs are produced by Swift `WKWebView`/PDFKit capture; WebEngine rasterizers handle browser-preview SVG/PNG/JPG/WebP output. Result JSON shapes and export filenames stay aligned with Desktop's `exports` shape.

## Verification checklist

For every change to the MCP surface:

```bash
npm run lint
npm run types:mcp:check
npm run test:unit                # includes tests/mcp-parity.test.mjs and tests/docs.test.mjs
node --test tests/parity-e2e.test.mjs
```

`tests/docs.test.mjs` checks this file lists all 49 canonical tools and 5 legacy aliases.

Native resource/capture/protocol changes also require:

```bash
swiftc -parse-as-library Sources/Storage/ProjectStore.swift Sources/MCP/LocalMCPServer.swift tests/swift-tests.swift -o /tmp/paperpad-swift-tests
/tmp/paperpad-swift-tests
```
