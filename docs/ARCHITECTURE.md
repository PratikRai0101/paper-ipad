# Architecture

This is an **independent, offline-first iPadOS implementation** of a Paper-style HTML/CSS design canvas. It is not a fork of Paper Desktop and does not share Paper's private source tree or runtime stack. What it does share is Paper's public **MCP contract and domain vocabulary**; see [PARITY.md](PARITY.md) for the tool-by-tool map and deliberate differences.

Use this document to find the module responsible for a behaviour before reading code. File paths are relative to the repository root.

## System layers

```text
 SwiftUI entry ── PaperPadApp.swift
        │
        ▼
 CanvasViewController.swift ──────────────── UIKit / WKWebView / WKScriptMessageHandler
   ├─ CanvasViewController+Bridge.swift     bridge messages, save/load/share/photo/home, paper:// links
   ├─ CanvasViewController+MCP.swift        MCP callbacks, validation, runTool, native resource/file tools
   ├─ CanvasViewController+Export.swift     screenshots, image/video/PDF exports, fill images
   ├─ CanvasViewController+Pencil.swift     hover, force, Pencil taps/squeeze, pan/zoom/undo gestures
   ├─ LocalMCPServer.swift                  :4318 HTTP + MCP Streamable HTTP
   ├─ ProjectStore.swift                    Documents/PaperProjects, resources index
   ├─ WebEngineSchemeHandler.swift          paper-app:// bundle scheme
   ├─ PencilOverlayView.swift + OverlayMetalRenderer.swift (120 Hz Metal ink/hover)
   └─ WKWebView
        │  paper-app://local/index.html
        ▼
 WebEngine/index.html + WebEngine/styles/paper.css
        │
        ├─ main.js             PaperApp lifecycle, persistence, pages, deep links, feature wiring
        ├─ app/
        │    ├─ bridge.js      window.__paperBridge native contract
        │    ├─ canvas-pointer.js  pointer selection, drag/resize, creation, marquee, pan/zoom
        │    ├─ chrome.js      draggable thumb rail + Pencil button click guarantee
        │    ├─ comments.js    comment pins, threads and card interactions
        │    ├─ export.js      export/share popover, print-to-PDF, copy JSX
        │    ├─ home.js        Projects Home cards, folders, tags, archive, search
        │    ├─ inspector.js   right inspector field sync and bindings
        │    ├─ library.js     left tabs, layers, tokens, components, kits, icons, remix
        │    ├─ onboarding.js  first-run tour overlay
        │    ├─ shared.js      shared constants and pure formatting/geometry helpers
        │    └─ ui.js          editor chrome, pages, tools, clipboard, MCP card, code drawer
        ├─ scene.js            PaperScene: DOM artboards, sanitization, tokens, undo snapshots
        ├─ document.js         PaperDocument: pure page/token/component/comment model
        │    └─ document/helpers.js  normalization, id validation, cloning, name matching
        ├─ mcp-registry.js     dispatcher, tool routing, working-node session state
        │    └─ mcp/
        │         ├─ schemas.js          canonical + legacy definitions, schemas, instructions
        │         ├─ validate.js         JSON Schema subset validation
        │         ├─ results.js          result formatting + hook helpers
        │         ├─ markup-layers.js    DOM-free markup fallback + rich-text sanitizer
        │         ├─ component-source.js component module serialization
        │         └─ adapter-dom.js      DOM/style/font helpers for McpAdapter
        ├─ mcp-adapter.js      McpAdapter: PaperApp ↔ dispatcher hooks, edits, exports
        ├─ jsx-parser.js       public barrel for the safe JSX/HTML parser + renderer
        │    └─ jsx/           constants, scan, text, eval, ast, styles, components, module-meta, render
        ├─ components.js       component instances, props, slots, overrides, layer → JSX
        ├─ codegen.js          CSS/JSX/Tailwind/HTML serialization + OKLCH helpers
        ├─ exporter.js         layer → SVG + rasterize
        ├─ fills.js            solid/gradient fills + box-shadow parsing
        ├─ filters.js          CSS filter stack + Tailwind
        ├─ tokens-expr.js      color-mix()/calc()/clamp() validation + OKLCH ramps
        ├─ guides.js           MCP guide topics + shader guide metadata
        ├─ kits.js             public barrel for icons + UI component kit
        │    └─ kits/          icons.js (72 icons), ui-components.js (8 JSX kits)
        ├─ remix.js            local theme-aware Remix variants
        ├─ vector-pen.js       Bézier path math, hit-testing, SVG path conversion
        ├─ tools.js            PencilTools: selection, drag, sketch-to-DOM, pen, radial
        └─ shaders/
             ├─ sources.js     GLSL ES 300 shader sources (VERT_SRC, FRAG_SHADERS)
             ├─ catalog.js     SHADER_CATALOG metadata + defaults
             └─ gl-engine.js   PaperShaderEngine: context pool, render loop, snapshots
```

The Swift side is the host; the WebEngine owns the editable document and rendering. They communicate through JSON bridge messages (`window.__paperBridge` ↔ `window.webkit.messageHandlers.paperNative`), not shared memory.

## Paper concept → this repository

| Paper concept | Repository representation | Source |
| --- | --- | --- |
| File / project | Folder under `Documents/PaperProjects/<Project>/` with `project.paper.json`, `index.html`, `thumbnail.jpg` | `Sources/Storage/ProjectStore.swift` |
| Resource / folder / tags / archive | `Resources` index in `ProjectStore` + Home resource JSON | `Sources/Storage/ProjectStore.swift`, `WebEngine/src/app/home.js` |
| Page | `PaperDocument.pages[]` entry (`id`, `title`, `icon`, `divider`, `background`, HTML in page snapshot) | `WebEngine/src/document.js`, `WebEngine/src/main.js` |
| Artboard / layer | Real DOM inside `.canvas-world`, keyed by `data-node-id`, `.paper-artboard`, `.ab-label` | `WebEngine/src/scene.js`, `WebEngine/index.html` |
| Component & props / slots / overrides | `PaperDocument.components` map of JSX modules + DOM `[data-component-ref]` / `[data-props]` + `overrides` map | `WebEngine/src/components.js`, `WebEngine/src/document.js` |
| Token / theme | CSS custom properties on `:root`; `PaperDocument.tokens` stores canonical `--name` tokens; derived expressions via `tokens-expr.js` | `WebEngine/src/document.js`, `WebEngine/src/document/helpers.js`, `WebEngine/src/scene.js`, `WebEngine/src/tokens-expr.js` |
| Comment thread | `PaperDocument.commentThreads` + rendered `.comment-pin` markers | `WebEngine/src/document.js`, `WebEngine/src/scene.js`, `WebEngine/src/app/comments.js` |
| Shader | `[data-shader]` wrapper with `canvas.paper-gl-canvas`; metadata/defaults in `catalog.js`, GLSL in `sources.js`, engine in `gl-engine.js`; 32 shaders total (30 Paper names + `HalftoneDither` + `ParticleSystem`) | `WebEngine/src/shaders/catalog.js`, `WebEngine/src/shaders/sources.js`, `WebEngine/src/shaders/gl-engine.js`, `WebEngine/src/scene.js`, `WebEngine/src/jsx-parser.js` |
| MCP tool contract | `CANONICAL_TOOLS` / `LEGACY_TOOLS` in `mcp/schemas.js`, validation in `mcp/validate.js`, `createMcpDispatcher` in `mcp-registry.js`, `McpAdapter`, native resource/export handlers | `WebEngine/src/mcp/schemas.js`, `WebEngine/src/mcp/validate.js`, `WebEngine/src/mcp-registry.js`, `WebEngine/src/mcp-adapter.js`, `Sources/App/CanvasViewController+MCP.swift` |
| Guide | Local `GUIDE_TOPICS` markdown served by `get_guide`; `MCP_INSTRUCTIONS` is the `paper-mcp-instructions` entry | `WebEngine/src/guides.js`, `WebEngine/src/mcp/schemas.js` |
| Deep link (`paper://`) | `paper://open/<project>?page=…&node=…` registered in `Resources/Info.plist`; routed via `onOpenURL` → `CanvasViewController.open` → `openDeepLink` | `Sources/App/PaperPadApp.swift`, `Sources/App/CanvasViewController.swift`, `Sources/App/CanvasViewController+Bridge.swift`, `WebEngine/src/main.js` |

## Source map

### Native Swift and Metal (`Sources/`)

| File | Responsibility | Key entry points |
| --- | --- | --- |
| `Sources/App/PaperPadApp.swift` | SwiftUI app entry and `UIViewControllerRepresentable` host; registers `.onOpenURL` for `paper://` links | `PaperPadApp`, `PaperCanvasHostView` |
| `Sources/App/CanvasViewController.swift` | Root view controller: owns the `WKWebView`, Metal overlay, audio engine, MCP server and `ProjectStore`; sets up the web view and loads the bundled engine; navigation policy | `CanvasViewController`, `setupWebView`, `setupMetalAndPencilOverlay`, `loadWebEngine` |
| `Sources/App/CanvasViewController+Bridge.swift` | `WKScriptMessageHandler` bridge: engineReady restore, save/load, thumbnails, share sheet, photo picker, home resource pushes, toast, native metrics, `paper://` pending link handling | `userContentController(_:didReceive:)`, `save`, `presentPhotoPicker`, `refreshProjectsList`, `pushHomeResourcesList`, `static open`, `openPendingLink` |
| `Sources/App/CanvasViewController+MCP.swift` | Wires `LocalMCPServer` callbacks, forwards tool calls to the WebEngine, validates native tool arguments through the JS registry, implements native resource/file tools, merges native and Web JSON-RPC results | `startMCPServer`, `runTool`, `forwardToWebEngine`, `validateNativeTool`, `openFile`, `renameResource` |
| `Sources/App/CanvasViewController+Export.swift` | Native fill-image decode/download, screenshot capture, image/video export jobs, combined PDF rendering (caller order preserved when `nodeIds` is given), PDF JPEG compression, export result merging | `PDFImageCompressor`, `fillImage`, `screenshot`, `withCapture`, `exportJobs`, `runExports`, `renderCombinedPDF`, `exportCombinedPDF` |
| `Sources/App/CanvasViewController+Pencil.swift` | Passive 240 Hz force observer, root hardware gestures, Pencil hover/squeeze/double-tap/drill/stroke callbacks, two-finger pan/zoom, two/three-finger undo/redo, interactive-canvas hit testing | `PassivePencilForceObserver`, `setupRootHardwareGestures`, `handlePassivePencilForce`, `pencilInteractionDidTap`, `pencilDidHover`, `pencilDidCommitStroke` |
| `Sources/MCP/LocalMCPServer.swift` | `NWListener` HTTP/1.1 server on port 4318; Host/Origin checks, Bearer auth, MCP sessions, JSON-RPC, Streamable HTTP/SSE, protocol negotiation (`2025-11-25`…), legacy fallback bridge | `LocalMCPServer`, `handleMessage`, `callLegacyTool` |
| `Sources/Storage/ProjectStore.swift` | Safe project folders, atomic save/load/rename/delete, thumbnails, resource index (folders, tags, archive), Home list JSON, deep-link/file-target parsing | `ProjectStore`, `save`, `loadProject`, `listResourcesJSON` |
| `Sources/Bridge/WebEngineSchemeHandler.swift` | Serves bundled `WebEngine/` over `paper-app://local/…` with path-traversal protection and MIME types | `WebEngineSchemeHandler` |
| `Sources/Input/PencilOverlayView.swift` | Transparent touch/hover view above WKWebView; captures 240 Hz Pencil strokes in Sketch/Agent mode, passes other touches through | `PencilOverlayView`, `PencilOverlayDelegate` |
| `Sources/Rendering/OverlayMetalRenderer.swift` | 120 Hz Metal `MTKView` renderer for ink ribbons, hover ring, force-drill halo, display-link Hz measurement | `OverlayMetalRenderer` |
| `Sources/Rendering/OverlayShaders.metal` | Metal vertex/fragment shaders for the overlay | `OverlayShaders` |
| `Sources/Audio/MicroAudioEngine.swift` | Optional native feedback clicks/haptics (`UICanvasFeedbackGenerator` when available) | `MicroAudioEngine` |

### WebEngine (`WebEngine/`)

Shell and styles:

| File | Responsibility | Key public surface |
| --- | --- | --- |
| `WebEngine/index.html` | Four-column workspace shell, home views, inspector controls, code drawer, export popover, onboarding | DOM IDs used by `app/*.js` |
| `WebEngine/styles/paper.css` | Layout, dark/light-safe app chrome (app is forced light), inspector/grid/filter/kit styles, responsive rules | CSS custom properties, `.home-*`, `.insp-*` |

#### Core modules (`WebEngine/src/`)

| File | Responsibility | Key public surface |
| --- | --- | --- |
| `WebEngine/src/main.js` | `PaperApp` lifecycle: startup, project load/save/autosave, page switching, home/editor routing, deep links, document sync, render loop, and wiring the `app/` feature controllers | `PaperApp`, `openDeepLink`, `switchPage`, `syncDocument`, `restoreProjectState` |
| `WebEngine/src/scene.js` | `PaperScene`: DOM artboard mutation, HTML sanitization, default tokens, undo/redo snapshots, page seeding, comment pins, image insertion, paste | `PaperScene`, `DEFAULT_TOKENS`, `applyStyles`, `detachToken`, `nextId` |
| `WebEngine/src/document.js` | Pure `PaperDocument` model: pages, token CRUD/aliases, components, overrides, comment threads, serialization/`fromJSON` | `PaperDocument`, `toJSON`, `fromJSON` |
| `WebEngine/src/mcp-registry.js` | MCP dispatcher: resolves the current document, routes each tool to an adapter hook or DOM-free fallback, enforces working nodes and rollback; re-exports schemas/config | `createMcpDispatcher`, `validateToolCall`, `getServerConfig`, `CANONICAL_TOOLS`, `LEGACY_TOOLS`, `MCP_INSTRUCTIONS` |
| `WebEngine/src/mcp-adapter.js` | `McpAdapter`: adapts `PaperApp` to dispatcher hooks, sanitizes writes, wraps edits in undo steps, applies tokens/pages, manages exports, working marks, hidden page hosts and component overrides | `McpAdapter`, `callTool`, `getBasicInfo`, `writeHtml`, `#runExport` |
| `WebEngine/src/jsx-parser.js` | Public barrel for the no-eval JSX parser and sanitizer; keeps the complete stable API over the `jsx/` modules | `parseJsxToAst`, `jsxToSafeHtml`, `parseJsxComponentModule`, `SHADER_TAGS`, `SHADER_IDS`, `JsxParseError` |
| `WebEngine/src/components.js` | Component instance rendering, prop diffing, slot content preservation, overrides recording/reset, `layerToJsx` | `drawInstance`, `redrawInstance`, `recordOverrides`, `layerToJsx`, `nodeSelector` |
| `WebEngine/src/codegen.js` | Inline CSS extraction, JSX + Tailwind + HTML serialization, CSS-safe helpers, OKLCH color labels, selection color extraction | `serializeCode`, `styleDeclarations`, `escapeHtml`, `rgbToOklch` |
| `WebEngine/src/exporter.js` | Layer → SVG wrapper and rasterization to PNG/JPG/WebP via image/SVG data URL | `layerToSvg`, `rasterize`, `exportScale` |
| `WebEngine/src/fills.js` | Parse/recolor background fill layers and box-shadow values | `fillLayers`, `describeFill`, `parseShadow`, `formatShadow` |
| `WebEngine/src/filters.js` | Non-destructive filter stack parse/serialize, presets, CSS/backdrop filtering, Tailwind filter encoding | `parseFilterCss`, `buildFilterCss`, `FILTER_PRESETS`, `applyFiltersToElement` |
| `WebEngine/src/tokens-expr.js` | Token safety validation, `color-mix()`/`calc()`/`clamp()` expression checking, OKLCH conversion, 50–950 shade ramps | `tokenSafetyProblem`, `validateTokenExpr`, `generateOklchScale`, `buildDerivedScaleTokens` |
| `WebEngine/src/guides.js` | Local guide topics (Figma/image/components/shaders/mobile status bar) and shader guide metadata | `GUIDE_TOPICS`, `getGuide`, `SHADER_GUIDES` |
| `WebEngine/src/kits.js` | Public barrel for the offline icon pack and UI component kit | `ICON_PACK`, `searchIcons`, `renderIconSvg`, `UI_KIT_COMPONENTS` |
| `WebEngine/src/remix.js` | Deterministic local Remix theme generation + recolor/duplicate artboards | `REMIX_THEMES`, `remixElement` helpers |
| `WebEngine/src/vector-pen.js` | Bézier anchor/handle model, SVG path parse/serialize, hit testing, RDP simplification, smoothing | `createAnchor`, `moveAnchor`, `moveHandle`, `pointsToSvgPath`, `parseSvgPathToPoints`, `hitTestVector` |
| `WebEngine/src/tools.js` | Pointer/Pencil tools: select, drag/resize, hover telemetry, force drill, radial menu, sketch-to-DOM (including grid snap), vector pen tool, shader steering | `PencilTools`, `RADIAL_ACTIONS`, `canRemix` |

#### App feature modules (`WebEngine/src/app/`)

| File | Responsibility | Key public surface |
| --- | --- | --- |
| `WebEngine/src/app/bridge.js` | Native Swift + Metal bridge contract (`window.__paperBridge`): project lifecycle replies, camera/pointer telemetry, MCP writes and MCP inspection queries | `createBridge`, `exposeNativeBridge` |
| `WebEngine/src/app/canvas-pointer.js` | Canvas pointer gestures: selection, inline text editing, artboard/frame creation, resize handles, sticky child drag, marquee selection, shader scrub, force-to-drill, pan/zoom wheel, cancel/blur cleanup | `createCanvasPointer`, `bindCanvasPointer` |
| `WebEngine/src/app/chrome.js` | Draggable/flippable thumb modifier rail and Apple Pencil button click guarantee | `createChrome`, `bindDraggableThumbRail`, `bindPencilButtonGuarantee` |
| `WebEngine/src/app/comments.js` | Comment pins and threads: legacy pin adoption, DOM/document sync, delegated pointer/click interactions for the comment card | `createComments`, `syncCommentPins`, `adoptPins`, `bindCommentDelegation` |
| `WebEngine/src/app/export.js` | Export & Share popover: PNG/JPG/SVG/PDF/HTML export, browser print-to-PDF, copy JSX + Tailwind | `createExport`, `bindExport` |
| `WebEngine/src/app/home.js` | Projects Home: saved-project cards, folders, tags, archive, search, browser localStorage store and Home navigation shell | `createHome` |
| `WebEngine/src/app/inspector.js` | Right-hand Inspector: field sync from the selected layer, component props/fill stack rendering, inspector input bindings | `createInspector`, `syncInspectorValues`, `redrawSelected`, `bindInspectorBindings` |
| `WebEngine/src/app/library.js` | Left-panel library and creation: tabs, layers tree, theme tokens, components, UI kits, icons, instances and Remix | `createLibrary`, `setLeftTab`, `renderLayersTree`, `renderThemeTokens`, `renderComponentsList`, `insertInstance`, `insertIcon`, `bindLibrary`, `remixSelection` |
| `WebEngine/src/app/onboarding.js` | First-run onboarding overlay: four-step tour with live WebGL2 shader preview, keyboard navigation and reminder hooks | `bindOnboarding` |
| `WebEngine/src/app/shared.js` | Shared constants and pure helpers for `PaperApp` modules: folder keys, timeouts, theme/page defaults, filter/shadow/grid helpers, MCP snippet markup | `projectKey`, `RENAME_TIMEOUT_MS`, `DEFAULT_PAGES`, `parseHex`, `renderMcpSnippet` |
| `WebEngine/src/app/ui.js` | Editor chrome bindings outside Inspector/canvas: Home/Editor navigation, rename, focus mode, pages, page color, tools, clipboard, MCP card, feedback, radial wheel, agent prompt and code drawer | `createUI`, `bindUI` |

#### Document helpers (`WebEngine/src/document/`)

| File | Responsibility | Key public surface |
| --- | --- | --- |
| `WebEngine/src/document/helpers.js` | Pure helpers for `PaperDocument`: token type groups, id validation/reserved names, token value checks, cloning, component/comment normalization, slot extraction, name matching | `isReservedId`, `checkId`, `tokenCssVarFromName`, `cloneComponent`, `cloneThread`, `normalizeComponentProps`, `normalizeSlotsInput`, `buildNameMatcher` |

#### JSX parser modules (`WebEngine/src/jsx/`)

| File | Responsibility | Key public surface |
| --- | --- | --- |
| `WebEngine/src/jsx/constants.js` | Shared sets, error type, unresolved marker, shader tag catalog derived from `SHADER_CATALOG` | `JsxParseError`, `UNRESOLVED`, `SHADER_TAGS`, `SHADER_IDS` |
| `WebEngine/src/jsx/scan.js` | Lexical scanning: quote/template skipping, balanced delimiter matching, top-level splitting, JSX range scanning and return extraction | `skipWs`, `findMatchingDelimiter`, `splitTopLevel`, `readName` |
| `WebEngine/src/jsx/text.js` | Entity decoding, JSX text cleanup, leading Paper component import stripping, slugify | `decodeEntities`, `cleanJsxText`, `stripPaperComponentImports`, `slugify` |
| `WebEngine/src/jsx/eval.js` | Safe static expression evaluator: literals, templates, objects/arrays, math/string/array methods, lambdas and short-circuit operators; never uses `eval` | `evaluateStatic`, `JsxLambdaValue`, `parseLambdaParams` |
| `WebEngine/src/jsx/ast.js` | JSX/HTML subset parser producing a plain-object AST; evaluates static attributes/expressions and delegates nested JSX | `parseJsxToAst` |
| `WebEngine/src/jsx/styles.js` | CSS sanitizing for JSX `style` props: vendor/key normalization, unsafe value filtering, deterministic attribute CSS | `styleToCss` helpers |
| `WebEngine/src/jsx/components.js` | Component definition normalization, template caching, import aliases and module-local declaration evaluation | `applyPaperComponentImports`, component lookup helpers |
| `WebEngine/src/jsx/module-meta.js` | Static component-module extraction: function/arrow components, defaults, local declarations, TS/JSDoc prop metadata and used slots | `parseJsxComponentModule` |
| `WebEngine/src/jsx/render.js` | Sanitized HTML renderer: attribute safety filtering, style output, shader elements, slot resolution and registered custom component instances | `jsxToSafeHtml` |

#### Kits (`WebEngine/src/kits/`)

| File | Responsibility | Key public surface |
| --- | --- | --- |
| `WebEngine/src/kits/icons.js` | Offline 72-icon SVG pack (24×24, 2px stroke, `currentColor`) with categories/tags/search | `ICON_PACK`, `searchIcons`, `renderIconSvg` |
| `WebEngine/src/kits/ui-components.js` | Eight editable Base UI / shadcn-style JSX component kits with `@param`/`@control` metadata | `UI_KIT_COMPONENTS` |

#### MCP contract modules (`WebEngine/src/mcp/`)

| File | Responsibility | Key public surface |
| --- | --- | --- |
| `WebEngine/src/mcp/schemas.js` | Canonical 49 tool definitions, titles, descriptions, input schemas, annotations, legacy aliases, `MCP_INSTRUCTIONS`, server config | `CANONICAL_TOOLS`, `LEGACY_TOOLS`, `TOOL_BY_NAME`, `LEGACY_NAMES`, `MCP_INSTRUCTIONS`, `getServerConfig` |
| `WebEngine/src/mcp/validate.js` | JSON Schema subset validation for tool arguments, including `$ref`, unions, enums and reserved ids | `validateArgs`, `validateToolCall`, `isPlainObject`, `has` |
| `WebEngine/src/mcp/results.js` | MCP result formatting and hook helpers: text/image results, failures, unique ids, wildcard matching, page summaries | `okResult`, `errorResult`, `formatHookOutput`, `imageResult`, `invokeHook`, `wildcardMatch` |
| `WebEngine/src/mcp/markup-layers.js` | DOM-free page markup model used when no canvas adapter is attached, plus the rich-text sanitizer and layer queries | `MarkupLayers`, `plainText`, `cleanStyles`, `sanitizeRichTextHtml`, `nodeIdOf`, `layersOf` |
| `WebEngine/src/mcp/component-source.js` | Component serialization and metadata helpers: prop declarations, module export source, component summaries | `componentModule`, `componentInfo`, `componentPropsError`, `isModuleSource` |
| `WebEngine/src/mcp/adapter-dom.js` | DOM/string helpers shared by `McpAdapter`: read-only and page/token tool sets, system/Google font lists, rich-text style maps, shorthand-aware style utilities, region cropping | `SYSTEM_FONTS`, `GOOGLE_FONTS`, `errorResult`, `wildcardMatch`, `cleanRichTextFragment`, `tokenProblem`, `cropSvg` |

#### Shader modules (`WebEngine/src/shaders/`)

| File | Responsibility | Key public surface |
| --- | --- | --- |
| `WebEngine/src/shaders/sources.js` | GLSL ES 300 sources: full-screen vertex shader and all 32 fragment shaders | `VERT_SRC`, `FRAG_SHADERS` |
| `WebEngine/src/shaders/catalog.js` | Shader metadata and defaults (single source of truth for inspector, JSX tags, guides and engine defaults) | `SHADER_CATALOG`, `SHADER_TYPES`, `shaderDefaults` |
| `WebEngine/src/shaders/gl-engine.js` | `PaperShaderEngine`: bounded WebGL2 context pool (4 own contexts + shared offscreen fallback), render loop, visibility culling, snapshots, context-loss recovery and Pencil-reactive uniforms | `PaperShaderEngine` |

#### Generated MCP types

| File | Responsibility | Notes |
| --- | --- | --- |
| `WebEngine/src/mcp/types.d.ts` | Generated TypeScript declarations for the 49 canonical + 5 legacy tool names, typed argument interfaces, tool argument map, result content blocks, tool descriptors and dispatcher/adapter shapes | Generated by `scripts/generate-mcp-types.mjs`; checked in; never edit by hand |

## Development tooling (dev-only)

The app runtime is still **plain ES modules with zero npm dependencies and no build step**. These tools exist only for contributor checks and CI; none are loaded by `WebEngine/` or shipped in the app bundle.

| File | Role |
| --- | --- |
| `tsconfig.json` | Dev-only TypeScript config (`noEmit`, `allowJs`, `checkJs`) covering `WebEngine/src/**/*.js` and generated `.d.ts` files; produces no build output |
| `scripts/generate-mcp-types.mjs` | Reads `CANONICAL_TOOLS` / `LEGACY_TOOLS` from `WebEngine/src/mcp-registry.js` and deterministically writes `WebEngine/src/mcp/types.d.ts`; `--check` compares the file without writing |
| `scripts/lint.mjs` | Zero-dependency lint/format script: recursive `node --check` on JS/MJS, `bash -n` on shell scripts, `.editorconfig` hygiene (UTF-8, LF, final newline, no trailing whitespace in code/config), and `generate-mcp-types.mjs --check` when present |
| `package.json` | Dev scripts: `lint`, `typecheck`, `types:mcp`, `types:mcp:check`, `test:unit`, `test:docs`; `typescript` is a devDependency only and there are no runtime `dependencies` |
| `.editorconfig` | Shared formatting rules enforced by `scripts/lint.mjs` (4-space Swift, 2-space everything else, LF, final newline, Markdown trailing-whitespace exception) |
| `.github/workflows/deploy-pages.yml` | CI: lint, `npm ci --ignore-scripts` + `typecheck` + `types:mcp:check`, unit/docs tests, headless Chrome suites, Swift tests, then Pages deploy with deploy-only concurrency |

## Data flows

### 1. Launch, restore, save

1. `PaperPadApp` hosts `CanvasViewController`; `CanvasViewController` creates `WKWebView`, registers `paperNative`, serves `paper-app://local/index.html` through `WebEngineSchemeHandler`, and starts `LocalMCPServer`.
2. `PaperApp` constructs `PaperDocument`, `PaperShaderEngine`, `PaperScene`, `PencilTools`, and `McpAdapter`, then posts `{ type: "engineReady" }`.
3. Native `engineReady` in `CanvasViewController+Bridge.swift` calls `ProjectStore.loadProjectForLaunch()`; a loaded project is sent back as `restoreProject(stateJSON, diskName)`.
4. `PaperApp.restoreProjectState` rebuilds pages/tokens/components/comments/overrides and artboard HTML; `paper://` deep links wait for the open project, then focus page/node.
5. Edits trigger `onSceneMutated()` → debounced autosave (450 ms) → `saveProject` bridge. `ProjectStore.save` writes `project.paper.json`, standalone `index.html` (tokens CSS included), and thumbnail metadata under `Documents/PaperProjects/<folder>/`.

### 2. Editing and undo

- User interactions and MCP edits converge on the same DOM/scene operations.
- Before a mutation, `PaperScene` creates a step via `makeStep()` / `snapshot()`. `McpAdapter.callTool` records a step for edit tools, reverts on error with `revertTo(step)`, and pushes one step on success.
- `PaperScene.captureState` / `restoreState` preserve page HTML snapshots, tokens, components, comments and active page across undo/redo.
- Page/token tools run against `PaperDocument` (`WebEngine/src/document.js` + `document/helpers.js`); after the call, `McpAdapter.#applyPages` / `#applyTokens` synchronize the canvas and CSS variables.

### 3. MCP request path

```text
HTTP POST /mcp (Bearer token, Host/Origin checks)
  └─ LocalMCPServer.swift
       ├─ initialize / ping / tools/list : registry config comes from mcp-registry.js via mcpGetServerConfig
       └─ tools/call
            ├─ native tools in CanvasViewController+MCP.swift runTool
            │    resources / files / open_file / get_screenshot / export / export_combined_pdf
            │    → ProjectStore + CanvasViewController+Export.swift pipelines
            └─ everything else → WKWebView callAsyncJavaScript("mcpCallTool(...)")
                 └─ McpAdapter.callTool (WebEngine/src/mcp-adapter.js)
                      ├─ argument validation (mcp-registry.js → mcp/validate.js)
                      ├─ createMcpDispatcher.runTool (validation + hooks + markup-layers fallback)
                      ├─ adapter hooks (DOM/canvas reads & edits) or PaperDocument methods
                      └─ undo step, autosave, result JSON
```

Key invariants:

- Only the currently open local file is editable; `fileId` is checked natively and by `resolveDocument`/`open_file`.
- Tool schemas live once in `WebEngine/src/mcp/schemas.js`; validation lives in `WebEngine/src/mcp/validate.js`; the dispatcher and `McpAdapter` and the native server all call `validateToolCall`.
- An edit that fails changes nothing and returns `isError: true`.
- Tool names, result shapes and deliberate deviations are enumerated in [PARITY.md](PARITY.md).

### 4. Pencil / metal overlay

1. `UIPencilInteraction`, `UIHoverGestureRecognizer`, `PassivePencilForceObserver` and `PencilOverlayView` capture Pencil double-tap, squeeze, hover geometry, tilt/azimuth, force and 240 Hz coalesced stroke points (see `CanvasViewController+Pencil.swift`).
2. Native overlay feedback is rendered in Metal (`OverlayMetalRenderer` + `OverlayShaders.metal`) and optionally played through `MicroAudioEngine`.
3. JSON bridge messages (`hover`, `forceDrill`, `forceTelemetry`, `doubleTap`, `commitStroke`, `camera`, `panZoom`, `undo`, `redo`) reach `window.__paperBridge` (`WebEngine/src/app/bridge.js`) and drive `PencilTools` in `WebEngine/src/tools.js`.
4. `PencilTools` updates selection outlines, shader steering (`angle`/`tilt`), sketch-to-DOM conversion, and in the `Sketch`/`Agent` tool sets `PencilOverlayView.capturesInkStrokes = true` for direct Metal ink until commit.

### 5. Shaders

- `PaperShaderEngine` (`WebEngine/src/shaders/gl-engine.js`) owns the WebGL2 rendering loop. To respect WebKit's 8-context page limit, at most 4 canvases get their own context; the rest are drawn through one shared offscreen context and copied to their 2D canvas. Lost/created contexts fall back to the shared path.
- `[data-shader]` attributes (`data-shader-angle`, `-tilt`, `-speed`, `-intensity`, `-scale`, `-tint`) are the persisted state; `scene.js` / `jsx/render.js` / `components.js` read and write them, and `SHADER_CATALOG` (`shaders/catalog.js`) supplies defaults and inspector metadata.
- `gl-engine.js` also handles offscreen shader stills for SVG/PNG/PDF imports and `IntersectionObserver` visibility culling.

## Module boundaries and conventions

- **Pure model vs DOM:** `document.js` and `document/helpers.js` have no DOM dependency and are safe to use from Node tests. DOM behaviour belongs in `scene.js`, `components.js`, `main.js`, `app/*.js`, or `mcp-adapter.js`. Keep new document logic pure where possible.
- **Contract vs implementation:** tool names/schemas/instructions live in `mcp/schemas.js`; schema validation lives in `mcp/validate.js`; dispatch lives in `mcp-registry.js`; DOM-free fallback markup lives in `mcp/markup-layers.js`; PaperApp integration lives in `mcp-adapter.js` and `mcp/adapter-dom.js`; native-only operations live in `CanvasViewController+MCP.swift` + `ProjectStore.swift`. Follow this split when adding tools.
- **Feature modules over one big main:** `main.js` owns app lifecycle and wiring; feature behaviour belongs in `WebEngine/src/app/*.js`. Shared pure helpers go in `app/shared.js`.
- **JSX layers are acyclic:** `jsx-parser.js` is the only public entry point; `jsx/` modules depend downwards (`constants` → `scan`/`text` → `eval` → `ast`/`components`/`module-meta`/`render`). Keep the parser DOM-free and eval-free.
- **Sanitization at boundaries:** JSX/HTML is sanitized by `jsx-parser.js` (via `jsx/render.js`)/`scene.js`/`mcp/markup-layers.js` before entering the canvas; URLs pass `isSafeUrl`; rich text uses `sanitizeRichTextFragment`/`cleanRichTextFragment`; token values pass `tokenSafetyProblem`/`validateTokenExpr`.
- **Tokens are real CSS properties:** canonical names start with `--` (`--color-primary`), legacy `--tok-*` remains resolvable; tokens apply to `:root` via `PaperScene.applyTokenVars`.
- **Canvas DOM IDs:** every editable element gets a stable `data-node-id`; components add `data-component-ref`/`data-props`; shader wrappers use `data-shader` + `canvas.paper-gl-canvas`. Do not invent synthetic IDs for existing nodes.
- **Zero runtime dependencies:** `WebEngine/` is plain ES modules with no bundler/npm packages; Swift uses Apple frameworks only. Tests use Node's built-in test runner + headless Chrome over CDP (`tests/support/browser.mjs`), no npm packages. `typescript` in `devDependencies` is only for `npm run typecheck` and never ships.
- **Bridge JSON:** Swift and JS exchange JSON-serializable dictionaries; JS returns strings from `callAsyncJavaScript` and Swift parses with `JSONSerialization`. Keep messages small and explicit.

## Extending the app

### Add or change an MCP tool

1. Add/update its definition in `WebEngine/src/mcp/schemas.js` (`CANONICAL_TOOLS` or `LEGACY_TOOLS`): name, title, annotations, description, strict input schema.
2. Add validation/dispatch behavior in `WebEngine/src/mcp-registry.js` (`createMcpDispatcher`, and `WebEngine/src/mcp/validate.js` if it has special validation rules).
3. Implement DOM/canvas behaviour in `WebEngine/src/mcp-adapter.js` (hook; shared helpers go in `mcp/adapter-dom.js`) or pure document behaviour in `WebEngine/src/document.js` / `document/helpers.js`. Update the DOM-free fallback in `mcp/markup-layers.js` when the tool works without a canvas.
4. If it needs filesystem/network/native capture, add it to `CanvasViewController+MCP.swift` (`nativeTools` and the `runTool` switch); add storage logic in `ProjectStore.swift`, and capture/export helpers in `CanvasViewController+Export.swift`.
5. Run `npm run types:mcp` to regenerate `WebEngine/src/mcp/types.d.ts`, add tests in `tests/mcp-parity.test.mjs` and relevant Chrome suites, and update [PARITY.md](PARITY.md) (CI guard `tests/docs.test.mjs` checks all canonical/legacy names are listed).

### Add a shader or shader property

1. Add the GLSL source to `WebEngine/src/shaders/sources.js` (`FRAG_SHADERS`).
2. Add catalog metadata/defaults in `WebEngine/src/shaders/catalog.js` (`SHADER_CATALOG`).
3. Add the tag map entry in `WebEngine/src/jsx/constants.js` / `WebEngine/src/jsx/render.js` (`SHADER_TAGS`, shader element rendering) and guide metadata in `WebEngine/src/guides.js` (`SHADER_GUIDES`).
4. Update `WebEngine/src/scene.js`/`mcp-adapter.js` if new persisted data attributes are needed.
5. Add shader tests (`tests/shaders.test.mjs`, `tests/parity-e2e.test.mjs`, `tests/roadmap-effects.test.mjs`) and the Shader Kit thumbnail if needed.

### Add an inspector control

1. Add markup in `WebEngine/index.html` and styles in `WebEngine/styles/paper.css`.
2. Bind events and selected-element sync in `WebEngine/src/app/inspector.js` (or `WebEngine/src/app/ui.js` for chrome controls); wire callbacks through `WebEngine/src/main.js`.
3. Make the property round-trip through `codegen.js`, `exporter.js`, `jsx/render.js`, and MCP adapter if agents should edit it.
4. Add tests in `tests/editor-flow.test.mjs` / `tests/parity-e2e.test.mjs`.

### Add a native bridge message

1. Post `{ type: "...", ... }` from WebEngine (`window.webkit.messageHandlers.paperNative.postMessage`).
2. Handle the case in `CanvasViewController+Bridge.swift` (`userContentController(_:didReceive:)`) and reply via `webView.evaluateJavaScript("window.__paperBridge?.…")`.
3. Expose the JS receiver on `window.__paperBridge` in `WebEngine/src/app/bridge.js`; update `PencilOverlayView` only when the message affects touch/hover capture.

## Testing map

| Suite | Scope |
| --- | --- |
| `scripts/lint.mjs` | Recursive JS/MJS syntax check, shell syntax, `.editorconfig` hygiene and generated MCP type drift |
| `tests/engine.test.mjs` | Codegen, sanitizer, JSX/component/token/filter/vector unit behaviour |
| `tests/shaders.test.mjs` | Shader catalog, JSX shader tags, engine context pool, visual distinctness |
| `tests/mcp-parity.test.mjs` | Tool registry/schemas/annotations/result shapes, document model, guides, comments, exports |
| `tests/roadmap-core.test.mjs`, `tests/roadmap-effects.test.mjs` | Vector pen, filters, token expressions, kits, remix, shader/roadmap unit logic |
| `tests/project-flow.test.mjs` | Chrome: save/load/rename, agent edits, shader, SVG flows |
| `tests/editor-flow.test.mjs` | Chrome: inspector, tokens, paste, shortcuts, gestures, code export |
| `tests/parity-e2e.test.mjs` | Chrome: MCP tool families, components, comments, fills, corners, shadow, deep links |
| `tests/roadmap-e2e.test.mjs` | Chrome: Grid, pen, particles, adjustments, tokens, kits, Remix, Home folders/search |
| `tests/docs.test.mjs` | Documentation guard: every source file is in this map, every tool is in `PARITY.md`, and contributor docs cover the dev checks |
| `tests/swift-tests.swift` | ProjectStore, LocalMCPServer HTTP/auth/protocol, resource/home index, deep links |

Run all suites as documented in [README.md](../README.md#tests) and [TESTING.md](../TESTING.md). Dev-only checks: `npm run lint`, `npm run typecheck`, `npm run types:mcp:check`, `npm run test:unit`.

## Known constraints and technical debt

- **No runtime build or dependencies:** `WebEngine/` remains plain ES modules with no bundler, transpiler or runtime npm packages. `typescript` is a devDependency used only by `npm run typecheck` over JSDoc-checked JS and generated `WebEngine/src/mcp/types.d.ts`; the app does not import those types at runtime.
- **Dev checks only catch what is checked:** `scripts/lint.mjs` verifies syntax and formatting across every directory recursively, and `npm run typecheck` checks JSDoc/JS types without emitting files. Neither replaces browser tests for DOM, WebGL or Pencil behaviour; keep the Chrome and Swift suites passing.
- **Remaining large modules:** after splitting `document/`, `jsx/`, `kits/`, `mcp/`, `shaders/`, `app/` and the Swift `CanvasViewController` extensions, `scene.js`, `mcp-adapter.js`, `tools.js`, `main.js`, `jsx/eval.js`, `jsx/module-meta.js`, `mcp/markup-layers.js` and `CanvasViewController+Export.swift` are still large. Extract focused modules when touching a subsystem repeatedly rather than moving everything at once.
- **Custom runtime:** JSX parsing, rich-text editing, token expressions, shaders and component rendering are independent implementations; they mirror Paper's public semantics but not Paper Desktop's internal React/Lexical code.
- **Platform limits:** offline `paper-app://` host has no Google Fonts network access; WebKit has context/frame constraints handled by the shader context pool; iOS captures/PDFs are native.
- **Deliberate scope:** no cloud account, collaboration, remote MCP, Figma API, hosted image generation, WebM, or third-party embeds. See [PARITY.md](PARITY.md) for the complete difference list.
