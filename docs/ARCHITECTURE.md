# Architecture

This is an **independent, offline-first iPadOS implementation** of a Paper-style HTML/CSS design canvas. It is not a fork of Paper Desktop and does not share Paper's private source tree or runtime stack. What it does share is Paper's public **MCP contract and domain vocabulary**; see [PARITY.md](PARITY.md) for the tool-by-tool map and deliberate differences.

Use this document to find the module responsible for a behaviour before reading code. File paths are relative to the repository root.

## System layers

```text
 SwiftUI entry ── PaperPadApp.swift
        │
        ▼
 CanvasViewController.swift ──────────────── UIKit / WKWebView / WKScriptMessageHandler
   ├─ LocalMCPServer.swift  (:4318 HTTP + MCP Streamable HTTP)
   ├─ ProjectStore.swift    (Documents/PaperProjects, resources index)
   ├─ WebEngineSchemeHandler.swift (paper-app:// bundle scheme)
   ├─ PencilOverlayView.swift + OverlayMetalRenderer.swift (120 Hz Metal ink/hover)
   └─ WKWebView
        │  paper-app://local/index.html
        ▼
 WebEngine/index.html + WebEngine/styles/paper.css
        │
        ├─ main.js            PaperApp: UI wiring, camera, inspector, home, bridge, save/load
        ├─ scene.js           PaperScene: DOM artboards, sanitization, tokens, undo snapshots
        ├─ document.js        PaperDocument: pure page/token/component/comment model
        ├─ mcp-registry.js    canonical MCP schemas + schema validation + dispatcher
        ├─ mcp-adapter.js     McpAdapter: PaperApp ↔ dispatcher hooks, edits, exports
        ├─ jsx-parser.js      safe static JSX/HTML parser + component/JSX rendering
        ├─ components.js      component instances, props, slots, overrides, layer → JSX
        ├─ codegen.js         CSS/JSX/Tailwind/HTML serialization + OKLCH helpers
        ├─ exporter.js        layer → SVG + rasterize
        ├─ fills.js           solid/gradient fills + box-shadow parsing
        ├─ filters.js         CSS filter stack (brightness/contrast/hue/…) + Tailwind
        ├─ tokens-expr.js     color-mix()/calc()/clamp() validation + OKLCH ramps
        ├─ guides.js          MCP guide topics + shader guide metadata
        ├─ kits.js            offline icon pack + UI component kit JSX
        ├─ remix.js           local theme-aware Remix variants
        ├─ vector-pen.js      Bézier path math, hit-testing, SVG path conversion
        ├─ tools.js           PencilTools: selection, drag, sketch-to-DOM, pen, radial
        └─ shaders/gl-engine.js  GLSL shader catalog + PaperShaderEngine
```

The Swift side is the host; the WebEngine owns the editable document and rendering. They communicate through JSON bridge messages (`window.__paperBridge` ↔ `window.webkit.messageHandlers.paperNative`), not shared memory.

## Paper concept → this repository

| Paper concept | Repository representation | Source |
| --- | --- | --- |
| File / project | Folder under `Documents/PaperProjects/<Project>/` with `project.paper.json`, `index.html`, `thumbnail.jpg` | `Sources/Storage/ProjectStore.swift` |
| Resource / folder / tags / archive | `Resources` index in `ProjectStore` + Home resource JSON | `Sources/Storage/ProjectStore.swift`, `WebEngine/src/main.js` |
| Page | `PaperDocument.pages[]` entry (`id`, `title`, `icon`, `divider`, `background`, HTML in page snapshot) | `WebEngine/src/document.js`, `WebEngine/src/main.js` |
| Artboard / layer | Real DOM inside `.canvas-world`, keyed by `data-node-id`, `.paper-artboard`, `.ab-label` | `WebEngine/src/scene.js`, `WebEngine/index.html` |
| Component & props / slots / overrides | `PaperDocument.components` map of JSX modules + DOM `[data-component-ref]` / `[data-props]` + `overrides` map | `WebEngine/src/components.js`, `WebEngine/src/document.js` |
| Token / theme | CSS custom properties on `:root`; `PaperDocument.tokens` stores canonical `--name` tokens; derived expressions via `tokens-expr.js` | `WebEngine/src/document.js`, `WebEngine/src/scene.js`, `WebEngine/src/tokens-expr.js` |
| Comment thread | `PaperDocument.commentThreads` + rendered `.comment-pin` markers | `WebEngine/src/document.js`, `WebEngine/src/scene.js`, `WebEngine/src/main.js` |
| Shader | `[data-shader]` wrapper with `canvas.paper-gl-canvas`; catalog defaults + GLSL in `gl-engine.js`; 32 shaders total (30 Paper names + `HalftoneDither` + `ParticleSystem`) | `WebEngine/src/shaders/gl-engine.js`, `WebEngine/src/scene.js`, `WebEngine/src/jsx-parser.js` |
| MCP tool contract | `CANONICAL_TOOLS` / `LEGACY_TOOLS`, schema validation, `createMcpDispatcher`, `McpAdapter`, native resource/export handlers | `WebEngine/src/mcp-registry.js`, `WebEngine/src/mcp-adapter.js`, `Sources/App/CanvasViewController.swift` |
| Guide | Local `GUIDE_TOPICS` markdown served by `get_guide`; `MCP_INSTRUCTIONS` is the `paper-mcp-instructions` entry | `WebEngine/src/guides.js`, `WebEngine/src/mcp-registry.js` |
| Deep link (`paper://`) | `paper://open/<project>?page=…&node=…` registered in `Resources/Info.plist`; routed via `onOpenURL` → `CanvasViewController.open` → `openDeepLink` | `Sources/App/PaperPadApp.swift`, `Sources/App/CanvasViewController.swift`, `WebEngine/src/main.js` |

## Source map

### Native Swift (`Sources/`)

| File | Responsibility | Key entry points |
| --- | --- | --- |
| `Sources/App/PaperPadApp.swift` | SwiftUI app entry and `UIViewControllerRepresentable` host; registers `.onOpenURL` for `paper://` links | `PaperPadApp`, `PaperCanvasHostView` |
| `Sources/App/CanvasViewController.swift` | Owns `WKWebView` + Metal overlay, starts MCP server, handles bridge messages (save/load/export/photo/share/home resources), native MCP tools (`list_resources`, `open_file`, `get_screenshot`, `export`, PDF), capture/PDF/fill-image pipelines, Pencil delegate | `CanvasViewController`, `runTool`, `forwardToWebEngine`, `startMCPServer` |
| `Sources/MCP/LocalMCPServer.swift` | `NWListener` HTTP/1.1 server on port 4318; Host/Origin checks, Bearer auth, MCP sessions, JSON-RPC, Streamable HTTP/SSE, protocol negotiation (`2025-11-25`…), legacy fallback bridge | `LocalMCPServer`, `handleMessage`, `callLegacyTool` |
| `Sources/Storage/ProjectStore.swift` | Safe project folders, atomic save/load/rename/delete, thumbnails, resource index (folders, tags, archive), Home list JSON, deep-link/file-target parsing | `ProjectStore`, `save`, `loadProject`, `listResourcesJSON` |
| `Sources/Bridge/WebEngineSchemeHandler.swift` | Serves bundled `WebEngine/` over `paper-app://local/…` with path-traversal protection and MIME types | `WebEngineSchemeHandler` |
| `Sources/Input/PencilOverlayView.swift` | Transparent touch/hover view above WKWebView; captures 240 Hz Pencil strokes in Sketch/Agent mode, passes other touches through | `PencilOverlayView`, `PencilOverlayDelegate` |
| `Sources/Rendering/OverlayMetalRenderer.swift` | 120 Hz Metal `MTKView` renderer for ink ribbons, hover ring, force-drill halo, display-link Hz measurement | `OverlayMetalRenderer` |
| `Sources/Rendering/OverlayShaders.metal` | Metal vertex/fragment shaders for the overlay | `OverlayShaders` |
| `Sources/Audio/MicroAudioEngine.swift` | Optional native feedback clicks/haptics (`UICanvasFeedbackGenerator` when available) | `MicroAudioEngine` |

### WebEngine (`WebEngine/`)

| File | Responsibility | Key public surface |
| --- | --- | --- |
| `WebEngine/index.html` | Four-column workspace shell, home views, inspector controls, code drawer, export popover, onboarding | DOM IDs used by `main.js` |
| `WebEngine/styles/paper.css` | Layout, dark/light-safe app chrome (app is forced light), inspector/grid/filter/kit styles, responsive rules | CSS custom properties, `.home-*`, `.insp-*` |
| `WebEngine/src/main.js` | `PaperApp` controller: startup, project load/save/autosave, page switching, home views/search/folders, inspector bindings, camera/zoom, keyboard/paste, comment pins, onboarding, `window.__paperBridge` | `PaperApp`, `openDeepLink`, `switchPage`, `syncDocument`, `#bindUI` |
| `WebEngine/src/scene.js` | `PaperScene`: DOM artboard mutation, HTML sanitization, default tokens, undo/redo snapshots, page seeding, comment pins, image insertion, paste | `PaperScene`, `DEFAULT_TOKENS`, `applyStyles`, `detachToken` |
| `WebEngine/src/document.js` | Pure `PaperDocument` model: pages, token CRUD/aliases, components, overrides, comment threads, serialization/`fromJSON` | `PaperDocument`, `toJSON`, `fromJSON` |
| `WebEngine/src/mcp-registry.js` | Exact canonical tool definitions/titles/descriptions/schemas/annotations, legacy aliases, argument validation, `createMcpDispatcher`, session working-node state | `CANONICAL_TOOLS`, `LEGACY_TOOLS`, `validateToolCall`, `createMcpDispatcher`, `getServerConfig`, `MCP_INSTRUCTIONS` |
| `WebEngine/src/mcp-adapter.js` | `McpAdapter`: adapts `PaperApp` to dispatcher hooks, sanitizes writes, wraps edits in undo steps, applies tokens/pages, manages exports, working marks, component overrides | `McpAdapter`, `callTool`, `getBasicInfo`, `writeHtml`, `#runExport` |
| `WebEngine/src/jsx-parser.js` | No-eval JSX parser, safe HTML conversion, shader/component tag expansion, prop/slot/default parsing, unsafe CSS/URL filtering | `parseJsxToAst`, `jsxToSafeHtml`, `parseJsxComponentModule`, `SHADER_TAGS` |
| `WebEngine/src/components.js` | Component instance rendering, prop diffing, slot content preservation, overrides recording/reset, `layerToJsx` | `drawInstance`, `redrawInstance`, `recordOverrides`, `layerToJsx` |
| `WebEngine/src/codegen.js` | Inline CSS extraction, JSX + Tailwind + HTML serialization, CSS-safe helpers, OKLCH color labels, selection color extraction | `serializeCode`, `styleDeclarations`, `layerToSvg` helpers, `rgbToOklch` |
| `WebEngine/src/exporter.js` | Layer → SVG wrapper and rasterization to PNG/JPG/WebP via image/SVG data URL | `layerToSvg`, `rasterize`, `exportScale` |
| `WebEngine/src/fills.js` | Parse/recolor background fill layers and box-shadow values | `fillLayers`, `describeFill`, `parseShadow`, `formatShadow` |
| `WebEngine/src/filters.js` | Non-destructive filter stack parse/serialize, presets, CSS/backdrop filtering, Tailwind filter encoding | `parseFilterCss`, `buildFilterCss`, `FILTER_PRESETS`, `applyFiltersToElement` |
| `WebEngine/src/tokens-expr.js` | Token safety validation, `color-mix()`/`calc()`/`clamp()` expression checking, OKLCH conversion, 50–950 shade ramps | `tokenSafetyProblem`, `validateTokenExpr`, `generateOklchScale`, `buildDerivedScaleTokens` |
| `WebEngine/src/guides.js` | Local guide topics (Figma/image/components/shaders/mobile status bar) and shader guide metadata | `GUIDE_TOPICS`, `getGuide`, `SHADER_GUIDES`, `SHADER_NAMES` |
| `WebEngine/src/kits.js` | 72 offline icons + 8 editable Base UI-style JSX component kits | `ICON_PACK`, `searchIcons`, `renderIconSvg`, `UI_KIT_COMPONENTS` |
| `WebEngine/src/remix.js` | Deterministic local Remix theme generation + recolor/duplicate artboards | `REMIX_THEMES`, `remixElement` helpers |
| `WebEngine/src/vector-pen.js` | Bézier anchor/handle model, SVG path parse/serialize, hit testing, RDP simplification, smoothing | `createAnchor`, `moveAnchor`, `moveHandle`, `pointsToSvgPath`, `parseSvgPathToPoints`, `hitTestVector` |
| `WebEngine/src/tools.js` | Pointer/Pencil tools: select, drag/resize, hover telemetry, force drill, radial menu, sketch-to-DOM (including grid snap), vector pen tool, shader steering | `PencilTools`, `RADIAL_ACTIONS`, `canRemix` |
| `WebEngine/src/shaders/gl-engine.js` | 32 GLSL ES 300 shader sources, shader catalog/defaults, context-pooled WebGL2 renderer, fallback/shared contexts, snapshot/recovery | `FRAG_SHADERS`, `SHADER_CATALOG`, `SHADER_TYPES`, `shaderDefaults`, `PaperShaderEngine` |

## Data flows

### 1. Launch, restore, save

1. `PaperPadApp` hosts `CanvasViewController`; `CanvasViewController` creates `WKWebView`, registers `paperNative`, serves `paper-app://local/index.html` through `WebEngineSchemeHandler`, and starts `LocalMCPServer`.
2. `PaperApp` constructs `PaperDocument`, `PaperShaderEngine`, `PaperScene`, `PencilTools`, and `McpAdapter`, then posts `{ type: "engineReady" }`.
3. Native `engineReady` calls `ProjectStore.loadProjectForLaunch()`; a loaded project is sent back as `restoreProject(stateJSON, diskName)`.
4. `PaperApp.restoreProjectState` rebuilds pages/tokens/components/comments/overrides and artboard HTML; `paper://` deep links wait for the open project, then focus page/node.
5. Edits trigger `onSceneMutated()` → debounced autosave (450 ms) → `saveProject` bridge. `ProjectStore.save` writes `project.paper.json`, standalone `index.html` (tokens CSS included), and thumbnail metadata under `Documents/PaperProjects/<folder>/`.

### 2. Editing and undo

- User interactions and MCP edits converge on the same DOM/scene operations.
- Before a mutation, `PaperScene` creates a step via `makeStep()` / `snapshot()`. `McpAdapter.callTool` records a step for edit tools, reverts on error with `revertTo(step)`, and pushes one step on success.
- `PaperScene.captureState` / `restoreState` preserve page HTML snapshots, tokens, components, comments and active page across undo/redo.
- Page/token tools run against `PaperDocument`; after the call, `McpAdapter.#applyPages` / `#applyTokens` synchronize the canvas and CSS variables.

### 3. MCP request path

```text
HTTP POST /mcp (Bearer token, Host/Origin checks)
  └─ LocalMCPServer.swift
       ├─ initialize / ping / tools/list : registry config comes from mcp-registry.js via mcpGetServerConfig
       └─ tools/call
            ├─ native tools in CanvasViewController.runTool
            │    resources / files / open_file / get_screenshot / export / export_combined_pdf
            │    → ProjectStore + capture/render/export pipelines
            └─ everything else → WKWebView callAsyncJavaScript("mcpCallTool(...)")
                 └─ McpAdapter.callTool
                      ├─ argument validation (mcp-registry.js)
                      ├─ createMcpDispatcher.runTool (validation + hooks + document fallback)
                      ├─ adapter hooks (DOM/canvas reads & edits) or PaperDocument methods
                      └─ undo step, autosave, result JSON
```

Key invariants:

- Only the currently open local file is editable; `fileId` is checked natively and by `resolveDocument`/`open_file`.
- Tool schemas live once in `mcp-registry.js`; `McpAdapter` and the native server both call `validateToolCall`.
- An edit that fails changes nothing and returns `isError: true`.
- Tool names, result shapes and deliberate deviations are enumerated in [PARITY.md](PARITY.md).

### 4. Pencil / metal overlay

1. `UIPencilInteraction`, `UIHoverGestureRecognizer`, and `PencilOverlayView` capture Pencil double-tap, hover geometry, tilt/azimuth, force and 240 Hz coalesced stroke points.
2. Native overlay feedback is rendered in Metal (`OverlayMetalRenderer` + `OverlayShaders.metal`) and optionally played through `MicroAudioEngine`.
3. JSON bridge messages (`hover`, `forceDrill`, `forceTelemetry`, `doubleTap`, `commitStroke`, `camera`, `panZoom`, `undo`, `redo`) drive `PencilTools` in `WebEngine/src/tools.js`.
4. `PencilTools` updates selection outlines, shader steering (`angle`/`tilt`), sketch-to-DOM conversion, and in the `Sketch`/`Agent` tool sets `PencilOverlayView.capturesInkStrokes = true` for direct Metal ink until commit.

### 5. Shaders

- `PaperShaderEngine` owns the WebGL2 rendering loop. To respect WebKit's 8-context page limit, at most 4 canvases get their own context; the rest are drawn through one shared offscreen context and copied to their 2D canvas. Lost/created contexts fall back to the shared path.
- `[data-shader]` attributes (`data-shader-angle`, `-tilt`, `-speed`, `-intensity`, `-scale`, `-tint`) are the persisted state; `scene.js` / `jsx-parser.js` / `components.js` read and write them, and `SHADER_CATALOG` supplies defaults and inspector metadata.
- `gl-engine.js` also handles offscreen shader stills for SVG/PNG/PDF imports and `IntersectionObserver` visibility culling.

## Module boundaries and conventions

- **Pure model vs DOM:** `document.js` has no DOM dependency and is safe to use from Node tests. DOM behaviour belongs in `scene.js`, `components.js`, `main.js`, or `mcp-adapter.js`. Keep new document logic pure where possible.
- **Contract vs implementation:** tool names/schemas/validation live in `mcp-registry.js`; PaperApp integration lives in `mcp-adapter.js`; native-only operations live in `CanvasViewController.swift` + `ProjectStore.swift`. Follow this split when adding tools.
- **Sanitization at boundaries:** JSX/HTML is sanitized by `jsx-parser.js`/`scene.js` before entering the canvas; URLs pass `isSafeUrl`; rich text uses `cleanRichTextFragment`; token values pass `tokenSafetyProblem`/`validateTokenExpr`.
- **Tokens are real CSS properties:** canonical names start with `--` (`--color-primary`), legacy `--tok-*` remains resolvable; tokens apply to `:root` via `PaperScene.applyTokenVars`.
- **Canvas DOM IDs:** every editable element gets a stable `data-node-id`; components add `data-component-ref`/`data-props`; shader wrappers use `data-shader` + `canvas.paper-gl-canvas`. Do not invent synthetic IDs for existing nodes.
- **Zero runtime dependencies:** `WebEngine/` is plain ES modules with no bundler/npm packages; Swift uses Apple frameworks only. Tests use Node's built-in test runner + headless Chrome over CDP (`tests/support/browser.mjs`), no npm packages.
- **Bridge JSON:** Swift and JS exchange JSON-serializable dictionaries; JS returns strings from `callAsyncJavaScript` and Swift parses with `JSONSerialization`. Keep messages small and explicit.

## Extending the app

### Add or change an MCP tool

1. Add/update its definition in `WebEngine/src/mcp-registry.js` (`CANONICAL_TOOLS` or `LEGACY_TOOLS`): name, title, annotations, description, strict input schema.
2. Add validation/dispatch behavior in `createMcpDispatcher` (and `validateToolCall` if it has special validation rules).
3. Implement DOM/canvas behaviour in `WebEngine/src/mcp-adapter.js` (hook) or pure document behaviour in `WebEngine/src/document.js`.
4. If it needs filesystem/network/native capture, add it to `CanvasViewController.nativeTools` and the `runTool` switch; add storage logic in `ProjectStore.swift`.
5. Add tests in `tests/mcp-parity.test.mjs` and relevant Chrome suites; update [PARITY.md](PARITY.md) (CI guard `tests/docs.test.mjs` checks all canonical/legacy names are listed).

### Add a shader or shader property

1. Add GLSL source and catalog defaults/metadata in `WebEngine/src/shaders/gl-engine.js`.
2. Add the tag map entry in `WebEngine/src/jsx-parser.js` (`SHADER_TAGS`) and guide metadata in `WebEngine/src/guides.js` (`SHADER_GUIDES`).
3. Update `WebEngine/src/scene.js`/`mcp-adapter.js` if new persisted data attributes are needed.
4. Add shader tests (`tests/shaders.test.mjs`, `tests/parity-e2e.test.mjs`, `tests/roadmap-effects.test.mjs`) and the Shader Kit thumbnail if needed.

### Add an inspector control

1. Add markup in `WebEngine/index.html`, styles in `WebEngine/styles/paper.css`.
2. Bind events and selected-element sync in `WebEngine/src/main.js` (`#bindUI`, `#renderInspector`/selection sync).
3. Make the property round-trip through `codegen.js`, `exporter.js`, `jsx-parser.js`, and MCP adapter if agents should edit it.
4. Add tests in `tests/editor-flow.test.mjs` / `tests/parity-e2e.test.mjs`.

### Add a native bridge message

1. Post `{ type: "...", ... }` from WebEngine (`window.webkit.messageHandlers.paperNative.postMessage`).
2. Handle the case in `CanvasViewController.userContentController(_:didReceive:)` and reply via `webView.evaluateJavaScript("window.__paperBridge?.…")`.
3. Expose the JS receiver on `window.__paperBridge` in `WebEngine/src/main.js`; update `PencilOverlayView` only when the message affects touch/hover capture.

## Testing map

| Suite | Scope |
| --- | --- |
| `tests/engine.test.mjs` | Codegen, sanitizer, JSX/component/token/filter/vector unit behaviour |
| `tests/shaders.test.mjs` | Shader catalog, JSX shader tags, engine context pool, visual distinctness |
| `tests/mcp-parity.test.mjs` | Tool registry/schemas/annotations/result shapes, document model, guides, comments, exports |
| `tests/roadmap-core.test.mjs`, `tests/roadmap-effects.test.mjs` | Vector pen, filters, token expressions, kits, remix, shader/roadmap unit logic |
| `tests/project-flow.test.mjs` | Chrome: save/load/rename, agent edits, shader, SVG flows |
| `tests/editor-flow.test.mjs` | Chrome: inspector, tokens, paste, shortcuts, gestures, code export |
| `tests/parity-e2e.test.mjs` | Chrome: MCP tool families, components, comments, fills, corners, shadow, deep links |
| `tests/roadmap-e2e.test.mjs` | Chrome: Grid, pen, particles, adjustments, tokens, kits, Remix, Home folders/search |
| `tests/docs.test.mjs` | Documentation guard: every source file is in this map and every tool is in `PARITY.md` |
| `tests/swift-tests.swift` | ProjectStore, LocalMCPServer HTTP/auth/protocol, resource/home index, deep links |

Run all suites as documented in [README.md](../README.md#tests) and [TESTING.md](../TESTING.md).

## Known constraints and technical debt

- **No TypeScript build:** the app intentionally has zero JS dependencies and no bundler; types are documented in code comments/JSDoc and verified by tests, not a compiler.
- **Large modules:** `main.js`, `jsx-parser.js`, `gl-engine.js`, `mcp-registry.js`, `mcp-adapter.js` and `CanvasViewController.swift` are large; extract focused modules when touching a subsystem repeatedly rather than moving everything at once.
- **Custom runtime:** JSX parsing, rich-text editing, token expressions, shaders and component rendering are independent implementations; they mirror Paper's public semantics but not Paper Desktop's internal React/Lexical code.
- **Platform limits:** offline `paper-app://` host has no Google Fonts network access; WebKit has context/frame constraints handled by the shader context pool; iOS captures/PDFs are native.
- **Deliberate scope:** no cloud account, collaboration, remote MCP, Figma API, hosted image generation, WebM, or third-party embeds. See [PARITY.md](PARITY.md) for the complete difference list.
