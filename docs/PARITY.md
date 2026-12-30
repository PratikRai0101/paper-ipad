# Paper Desktop MCP parity

Reference contract: **Paper Desktop 0.5.20** (re-verified against the installed 0.5.21 artifacts; the 0.5.21 release was a maintenance/security update with no tool-contract changes).

This page maps every canonical Paper Desktop MCP tool and every kept legacy alias to the code that implements it, plus the intentional differences. For the repository architecture and module responsibilities, see [ARCHITECTURE.md](ARCHITECTURE.md).

## Summary

- **49 canonical tools** from Paper Desktop 0.5.20: matching names, titles, descriptions, input schemas, annotations (`readOnlyHint`, `destructiveHint`, `openWorldHint`) and result shapes.
- **5 legacy `paper_*` aliases** kept for older clients.
- **MCP protocol:** Streamable HTTP (JSON-RPC 2.0) on the iPad LAN at port 4318; accepted protocol versions `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`.
- **Transport/security:** Host/Origin validation, Bearer auth, body limits; native resource/file and capture/export tools are gated to the open local file.
- **Schema source of truth:** `WebEngine/src/mcp/schemas.js` (re-exported by `mcp-registry.js`; validation in `mcp/validate.js`); both the WebEngine adapter and native Swift server validate against it (`validateToolCall`). Generated declarations live in `WebEngine/src/mcp/types.d.ts`.
- **Module layout:** `mcp-adapter.js` coordinates `mcp/adapter-{core,dom,read,styles,write,arrange,components,export}.js`; document state lives in `document/*.js`; the native server is split across `LocalMCPServer.swift` + `+HTTP`/`+Protocol`/`+Security`, with storage tools in `ProjectStore+Resources.swift` and capture/export in `CanvasViewController+Capture.swift` / `+Export.swift`.
- **Typechecking:** `npm run typecheck` runs TypeScript over JSDoc-annotated WebEngine modules with `strict: true` and `checkJs: true` (`noImplicitAny`/`strictNullChecks` included) and zero `@ts-ignore`/`@ts-nocheck` suppressions.
- **Tool definitions and schemas** are tested in `tests/mcp-parity.test.mjs`, dispatch/result shapes in the same suite, and live canvas/MCP flows in `tests/parity-e2e.test.mjs`.

## Canonical tools (49)

### Inspection (10)

| Tool | Implementation | Notes / tests |
| --- | --- | --- |
| `get_basic_info` | `mcp-registry.js` (`buildBasicInfo`, `createMcpDispatcher`); `mcp-adapter.js` coordinator → `mcp/adapter-read.js` `getBasicInfo`; native open-file `fileId` injection in `CanvasViewController+MCP.swift` `runTool` | Returns `fileName`, `pageName`, `pageId`, `rootNodeId`, `url`, `nodeCount`, `artboardCount`, `pages` with `type`/`isActive`, `tokens.items`, `guides`, `workingNodes`; `mcp-parity.test.mjs`, `parity-e2e.test.mjs` |
| `get_node_info` | `mcp-registry.js` dispatch + `mcp/adapter-read.js` `getNodeInfo` | Node shape includes `id`, `component`, `textContent`, `artboardId`, `worldX`/`worldY`; returns `notFound` for missing ids; `mcp-parity.test.mjs`, `parity-e2e.test.mjs` |
| `get_children` | `mcp-registry.js` dispatch + `mcp/adapter-read.js` `getChildren` | Layer order preserved; parent/page targets; `notFound`; `parity-e2e.test.mjs` |
| `get_tree_summary` | `mcp-registry.js` dispatch + `mcp/adapter-read.js` `getTreeSummary` | Depth clamped 0–10 (default 3); text `summary` per node; `mcp-parity.test.mjs`, `parity-e2e.test.mjs` |
| `find_nodes` | `mcp-registry.js` dispatch + `mcp/adapter-read.js` `findNodes` | Wildcard names/text/styles + filters/component/page/node scope; returns `matched`, `total`, `location`, `byArtboard`; `parity-e2e.test.mjs` |
| `get_selection` | `mcp-registry.js` dispatch + `mcp/adapter-read.js` `getSelection` / `getPencilTelemetry`; `Sources/Rendering/OverlayMetalRenderer.swift` / `Sources/Input/PencilOverlayView.swift` for live Pencil data | Includes selection and hover telemetry when available; `parity-e2e.test.mjs`, `swift-tests.swift` |
| `get_computed_styles` | `mcp-registry.js` dispatch + `mcp/adapter-styles.js` `getComputedStyles` | Returns `{ styles: { <nodeId>: {…} | null }, nodes, notFound }`; `mcp-parity.test.mjs`, `parity-e2e.test.mjs` |
| `get_fill_image` | Native `CanvasViewController+Capture.swift` `fillImage`; URL guard in `LocalMCPServer+Security.swift` (`isPublicRemoteImageURL`); WebEngine fallback `mcp/adapter-read.js` `getFillImage` | Decodes data URLs or downloads remote http(s) fills as JPEG (16 MB cap; private/loopback hosts rejected); `swift-tests.swift`, `parity-e2e.test.mjs` |
| `get_screenshot` | Native `CanvasViewController+Capture.swift` `screenshot`; WebEngine `mcp/adapter-export.js` `runExport` | PNG/JPEG screenshot of selection/node/artboard with scale/region; native capture uses `WKWebView` tiles; `swift-tests.swift`, `parity-e2e.test.mjs` |
| `get_font_family_info` | `mcp/adapter-read.js` `getFontFamilyInfo` | System fonts checked locally; Google Fonts available only in online web preview, explicitly unavailable in offline `paper-app://` host with errors; `mcp-parity.test.mjs`, `parity-e2e.test.mjs` |

### Creation, editing and working set (10)

| Tool | Implementation | Notes / tests |
| --- | --- | --- |
| `create_artboard` | `mcp-registry.js` dispatch + `mcp/adapter-write.js` `createArtboard` | Accepts styles + page; returns created node; `mcp-parity.test.mjs`, `parity-e2e.test.mjs` |
| `write_jsx` | `mcp-registry.js` sanitize (`jsxToSafeHtml`) → `mcp/adapter-write.js` `writeHtml` (`writeJsx` alias) | Strict static parser; supports `targetNodeId`, `mode` (`insert-children`/`replace`), `slot`; `mcp-parity.test.mjs`, `parity-e2e.test.mjs` |
| `write_html` | `mcp-registry.js` sanitize → `mcp/adapter-write.js` `writeHtml` | Sanitized HTML insertion/replacement; `parity-e2e.test.mjs` |
| `update_styles` | `mcp-registry.js` dispatch + `mcp/adapter-styles.js` `updateStyles` | Multiple update groups; invalid CSS rejected before mutation; one undo step; `mcp-parity.test.mjs`, `parity-e2e.test.mjs` |
| `set_text_content` | `mcp-registry.js` dispatch + `mcp/adapter-write.js` `setTextContent` | Supports `textContent`/`text` and sanitized rich `html` (inline text styles only); `parity-e2e.test.mjs` |
| `rename_nodes` | `mcp-registry.js` dispatch + `mcp/adapter-write.js` `renameNodes` | Updates labels, returns `updates`; `parity-e2e.test.mjs` |
| `delete_nodes` | `mcp-registry.js` dispatch + `mcp/adapter-write.js` `deleteNodes` | Removes layers and fixes references; `parity-e2e.test.mjs` |
| `duplicate_nodes` | `mcp-registry.js` dispatch + `mcp/adapter-arrange.js` `duplicateNodes` | Returns `createdNodes`, remapped ids and overrides; `parity-e2e.test.mjs` |
| `move_nodes` | `mcp-registry.js` dispatch + `mcp/adapter-arrange.js` `moveNodes` | Reparent/reorder with `moves`, geometry and `affectedParents`; `parity-e2e.test.mjs` |
| `finish_working_on_nodes` | `mcp-registry.js` session `workingNodes` set | Clears working markers; optional `nodeIds` subset; returns `finished`/`count`; `parity-e2e.test.mjs` |

### Components (6)

| Tool | Implementation | Notes / tests |
| --- | --- | --- |
| `write_jsx_component` | `mcp-registry.js` dispatch + `mcp/adapter-components.js` `writeJsxComponent` + `document/components.js` `upsertComponent` | Parses function/module JSX; stores props/slots/prop metadata; redraws instances; `mcp-parity.test.mjs`, `parity-e2e.test.mjs` |
| `get_jsx_component` | `mcp-registry.js` dispatch + `document/components.js` `getComponent` | Returns component metadata, props, slots, source; `parity-e2e.test.mjs` |
| `export_jsx_component` | `mcp-registry.js` dispatch + `document/components.js` `getComponent` / `mcp/component-source.js` fallback | Returns exportable JSX module; `parity-e2e.test.mjs` |
| `update_props` | `mcp-registry.js` dispatch + `mcp/adapter-components.js` `updateProps` + `components.js` redraw | Per-instance props and `resetProps`; shader props included; one undo step; `parity-e2e.test.mjs`, `roadmap-e2e.test.mjs` |
| `reset_overrides` | `mcp-registry.js` dispatch + `mcp/adapter-components.js` `resetOverrides` + `components.js` `recordOverrides` + `document/components.js` `resetOverrides` | Records then clears instance overrides and redraws; `parity-e2e.test.mjs` |
| `set_component_link` | `mcp-registry.js` dispatch + `document/components.js` `setComponentLink` | Stores codebase link metadata; rolls back on hook failure; `mcp-parity.test.mjs` |

### Code and export (4)

| Tool | Implementation | Notes / tests |
| --- | --- | --- |
| `get_jsx` | `mcp-registry.js` dispatch + `mcp/adapter-export.js` `getJsx` + `codegen.js` / `components.js` | Inline or Tailwind JSX; `parity-e2e.test.mjs`, `editor-flow.test.mjs` |
| `export_jsx` | `mcp-registry.js` dispatch + `mcp/adapter-export.js` `exportJsx` | Inline/Tailwind export; `parity-e2e.test.mjs` |
| `export` | Native `CanvasViewController+Export.swift` `exportJobs` / `runExports` (native formats, capture via `CanvasViewController+Capture.swift`); WebEngine `mcp/adapter-export.js` `runExport` (web formats); native + web result merging | Returns `exports` list; native writes to `_exports` or shares; format limits in [Deliberate differences](#deliberate-differences); `swift-tests.swift`, `parity-e2e.test.mjs`, `roadmap-e2e.test.mjs` |
| `export_combined_pdf` | Native `CanvasViewController+Export.swift` `exportCombinedPDF` / `renderCombinedPDF` (PDFKit + WKWebView PDF pages) | One PDF page per node; explicit `nodeIds` order is preserved, and top-to-bottom / left-to-right sorting applies only when `nodeIds` is omitted; `swift-tests.swift` |

### Pages, tokens and comments (11)

| Tool | Implementation | Notes / tests |
| --- | --- | --- |
| `create_page` | `mcp-registry.js` dispatch + `document/pages.js` `createPage` + `mcp-adapter.js` `#applyPages` | Inserts after current page; supports icon/divider/background; `mcp-parity.test.mjs`, `parity-e2e.test.mjs` |
| `update_pages` | `mcp-registry.js` dispatch + `document/pages.js` `updatePages` + `#applyPages` | Renames/re-icons pages; validates unknown/blank; `parity-e2e.test.mjs` |
| `arrange_pages` | `mcp-registry.js` dispatch + `document/pages.js` `arrangePages` + `#applyPages` | Complete order, divider support/removal; atomic validation; `mcp-parity.test.mjs` |
| `get_tokens` | `mcp-registry.js` dispatch + `document/tokens.js` `getTokens` | `json`/`css`/`tailwind` formats; type/name filters; `mcp-parity.test.mjs`, `parity-e2e.test.mjs` |
| `create_tokens` | `mcp-registry.js` dispatch + `document/tokens.js` `createTokens` + `mcp-adapter.js` `#applyTokens` | Canonical `--name` CSS variables; validates token safety; `parity-e2e.test.mjs`, `roadmap-e2e.test.mjs` |
| `set_tokens` | `mcp-registry.js` dispatch + `document/tokens.js` `setTokens` + `#applyTokens` | Update/rename/delete; aliases and derived expressions validated; `parity-e2e.test.mjs`, `roadmap-effects.test.mjs` |
| `list_comment_threads` | `mcp-registry.js` dispatch + `document/comment-queries.js` `listCommentThreadsPage` | Filters/search/sort/pagination; returns `commentThreads`, `count`, `offset`, `truncated`; `mcp-parity.test.mjs`, `parity-e2e.test.mjs` |
| `get_comment_thread` | `mcp-registry.js` dispatch + `document/comments.js` `getCommentThread` / `document/comment-queries.js` `commentThreadDetail` | Full thread with messages/replies; `parity-e2e.test.mjs` |
| `list_comment_thread_authors` | `mcp-registry.js` dispatch + `document/comment-queries.js` `listCommentThreadAuthors` | Author summaries and counts; `parity-e2e.test.mjs` |
| `set_comment_thread_status` | `mcp-registry.js` dispatch + `document/comments.js` `setCommentThreadStatus` | Open/resolved status; local document only; `parity-e2e.test.mjs` |
| `get_guide` | `guides.js` `getGuide` + `GUIDE_TOPICS` | Serves local Markdown guides offline; `mcp-parity.test.mjs` |

*(Pages/tokens/comments count above includes 3 pages + 3 tokens + 4 comment tools + 1 guide = 11 total.)*

### Resources and files (8)

These are deliberately native: the iPad has no cloud workspace, so files/folders are real local folders managed by `ProjectStore` and `ProjectStore+Resources`.

| Tool | Implementation | Notes / tests |
| --- | --- | --- |
| `list_resources` | `CanvasViewController+MCP.swift` `runTool` + `ProjectStore+Resources.swift` `listResourcesJSON` | Nested folders, tags, archive, limit/type filters; marks the open file; `swift-tests.swift` |
| `open_file` | `CanvasViewController+MCP.swift` `openFile` + `ProjectStore+Resources.swift` `parseOpenFileTarget` / `ProjectStore.swift` `loadProject` | Loads project into canvas; returns `get_basic_info`-shaped result; `open_file` needs `fileId`; ignores `pageId` if already open; `swift-tests.swift` |
| `create_file` | `CanvasViewController+MCP.swift` `runTool` + `ProjectStore+Resources.swift` `createFileJSON` | Creates blank or cloned file in folder; refreshes Home; `swift-tests.swift` |
| `create_folder` | `CanvasViewController+MCP.swift` `runTool` + `ProjectStore+Resources.swift` `createFolderJSON` | Nested folders; refreshes Home; `swift-tests.swift` |
| `rename_resource` | `CanvasViewController+MCP.swift` `renameResource` + `ProjectStore+Resources.swift` `renameResourceJSON` | Renames file/folder on disk and updates open document name; `swift-tests.swift` |
| `move_resources` | `CanvasViewController+MCP.swift` `runTool` + `ProjectStore+Resources.swift` `moveResourcesJSON` | Atomically moves files/folders; rejects moving a folder into itself; accepts `parentId: null` for top level; `swift-tests.swift` |
| `archive_resources` | `CanvasViewController+MCP.swift` `runTool` + `ProjectStore+Resources.swift` `setArchivedJSON` | Archives resources and descendants; lifts children? See `swift-tests.swift` for exact tree semantics; `swift-tests.swift` |
| `unarchive_resources` | `CanvasViewController+MCP.swift` `runTool` + `ProjectStore+Resources.swift` `setArchivedJSON` | Restores archived resources; `swift-tests.swift` |

## Legacy aliases (5)

Kept for compatibility with older Paper for iPad clients; not part of Paper Desktop's canonical 49-tool surface.

| Tool | Implementation | Notes / tests |
| --- | --- | --- |
| `paper_get_tree` | `mcp-registry.js` legacy branch → `mcp/adapter-read.js` `mcpGetTree` / `app/bridge.js` bridge | Returns live DOM tree, tags, dimensions, components, shaders; `mcp-parity.test.mjs`, `parity-e2e.test.mjs` |
| `paper_get_selection` | `mcp-registry.js` legacy branch → `mcp/adapter-read.js` `getSelection` / `app/bridge.js` `mcpGetSelection` | Selection + computed styles + Pencil hover telemetry; `mcp-parity.test.mjs` |
| `paper_write_html` | `mcp-registry.js` legacy branch + `app/bridge.js` `mcpUpsertHtml` / `scene/artboard-html.js` `fillHtmlArtboard` | Legacy id/name/html artboard upsert; `mcp-parity.test.mjs` |
| `paper_update_styles` | `mcp-registry.js` legacy branch + `mcp/adapter-styles.js` / `app/bridge.js` `mcpUpdateStyles` | Legacy nodeId + styles mutation; `mcp-parity.test.mjs` |
| `paper_apply_shader` | `mcp-registry.js` legacy branch + `mcp/adapter-components.js` `applyShader` + `scene/shader.js` | Attaches one of the 32 WebGL2 shaders with angle/tilt; `mcp-parity.test.mjs` |

## Deliberate differences

These are product boundaries or intentional compatibility relaxations, not missing mappings. Do not “fix” them to imitate unavailable cloud/platform behaviour without deciding to change the product scope.

1. **`fileId` is optional** on file-scoped tools and defaults to the open file. Only `open_file` requires it. If a `fileId` names a file that exists but is not open, native handlers return an error telling the client to call `open_file` first.
2. **`move_resources` accepts `parentId: null`** for the top level (Desktop's schema uses a string parent id).
3. **Offline host and fonts:** the app runs from `paper-app://` with no network dependency. System fonts are checked locally; Google-only families are reported unavailable in `get_font_family_info` with `errors`/`offline` metadata. The online web preview can use them.
4. **Exports are platform-dependent:**
   - Native iPad: `pdf`, `png`, `jpg`/`jpeg`, `avif`, `mp4`; PDFs via `export_combined_pdf` or `export` (PDFKit/WKWebView).
   - WebEngine formats: `html`, `jsx`, `tailwind`, `css`, `svg`, `png`, `jpg`, `webp`.
   - Unsupported formats return a clear error; WebM is not supported.
5. **Resources are local files:** `list_resources`/file/folder tools operate on `Documents/PaperProjects/` via `ProjectStore` and `ProjectStore+Resources.swift`; there is no Paper cloud workspace, permissions model, remote MCP, authentication, or collaboration backend. Comments exist locally in the document model without syncing.
6. **Guides are local:** `get_guide` serves bundled Markdown from `guides.js`; Figma import and image generation are guided local workflows, not Figma/AI API integrations.
7. **Shaders are independent implementations:** 32 total = Paper Desktop's 30 shader names + `HalftoneDither` + `ParticleSystem`. Same catalog names/defaults and parameter conventions, but not pixel-identical renders of Paper's internal WebGL implementation.
8. **Native host capture:** screenshots/PDFs are produced by Swift `WKWebView`/PDFKit capture in `CanvasViewController+Capture.swift` and `+Export.swift`; WebEngine rasterizers in `mcp/adapter-export.js` handle browser-preview SVG/PNG/JPG/WebP output. Result JSON shapes and export filenames stay aligned with Desktop's `exports` shape.

## Verification checklist

For every change to the MCP surface:

```bash
npm run lint
npm run typecheck                # strict checkJs JSDoc typecheck
npm run types:mcp:check
npm run test:unit                # 137 Node tests incl. tests/mcp-parity.test.mjs and tests/docs.test.mjs
node --test tests/parity-e2e.test.mjs
```

`tests/docs.test.mjs` checks this file lists all 49 canonical tools and 5 legacy aliases, and that `tsconfig.json` keeps `strict: true`/`checkJs: true` with no `@ts-ignore`/`@ts-nocheck` suppressions in `WebEngine/src/`.

Native resource/capture/protocol changes also require (9 Swift test groups):

```bash
swiftc -parse-as-library Sources/Storage/*.swift Sources/MCP/*.swift tests/swift-tests.swift -o /tmp/paperpad-swift-tests
/tmp/paperpad-swift-tests
```
