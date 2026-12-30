# Contributing

This repository is an independent, **zero-runtime-dependency** iPadOS prototype: plain ES modules in `WebEngine/` inside a `WKWebView`, plus a Swift/UIKit/Metal host. There is no build step for the web engine and no runtime npm package. A single dev-only `typescript` devDependency lets `npm run typecheck` check JSDoc-annotated JS and generated MCP types; keep runtime dependencies at zero.

Read [ARCHITECTURE.md](ARCHITECTURE.md) for the module map and [PARITY.md](PARITY.md) for the Paper Desktop MCP contract before changing behaviour.

## Ground rules

- **No runtime dependencies.** Do not add npm packages or third-party scripts to `WebEngine/` or tests. Use the web platform and Node's built-in test runner (`node:test`). Dev tooling stays limited to `typescript` (dev-only) plus zero-dependency Node scripts in `scripts/`.
- **Keep the contract in one place.** MCP tool names, descriptions, schemas and annotations belong in `WebEngine/src/mcp/schemas.js`; schema validation lives in `WebEngine/src/mcp/validate.js`; dispatch lives in `WebEngine/src/mcp-registry.js`; the DOM-free fallback markup model lives in `WebEngine/src/mcp/markup-layers.js`. Canvas hooks belong in `WebEngine/src/mcp-adapter.js` (shared DOM/style helpers in `WebEngine/src/mcp/adapter-dom.js`); native-only operations belong in `Sources/App/CanvasViewController+MCP.swift` and `Sources/Storage/ProjectStore.swift`. Never hand-edit `WebEngine/src/mcp/types.d.ts`; regenerate it with `npm run types:mcp`.
- **Pure model first.** `WebEngine/src/document.js` and `WebEngine/src/document/helpers.js` are DOM-free and testable in Node. Put page/token/component/comment state logic there; keep DOM work in `scene.js`, `components.js`, `main.js`, `app/*.js` or `mcp-adapter.js`.
- **Feature modules over one big main.** `WebEngine/src/main.js` owns lifecycle, persistence and wiring; feature behaviour belongs in `WebEngine/src/app/*.js` (`bridge.js`, `canvas-pointer.js`, `chrome.js`, `comments.js`, `export.js`, `home.js`, `inspector.js`, `library.js`, `onboarding.js`, `ui.js`), with shared pure helpers in `app/shared.js`.
- **JSX layers are acyclic.** `WebEngine/src/jsx-parser.js` is the public barrel over `WebEngine/src/jsx/*.js`; keep the parser DOM-free, eval-free and free of import cycles.
- **Sanitize at every boundary.** JSX/HTML goes through `jsx-parser.js` (rendered by `jsx/render.js`), `scene.js` or `mcp/markup-layers.js`; URLs through `isSafeUrl`; rich text through `sanitizeRichTextHtml`/`cleanRichTextFragment`; token values through `tokenSafetyProblem`/`validateTokenExpr`. Never inject raw agent HTML.
- **Preserve undo semantics.** Edits should be one undo step; a failed edit must leave the canvas unchanged (`scene.revertTo(step)` in `mcp-adapter.js`).
- **Canonical tokens are `--name` CSS custom properties.** Keep legacy `--tok-*` resolution working, but create/edit tokens using the canonical form.
- **Do not rewrite unrelated large modules.** Prefer extracting focused helpers or adding tests/documentation around the subsystem you touch.
- **Source of truth for the Xcode project is `project.yml`.** `PaperPad.xcodeproj` is generated (see README); don't hand-edit it unless you know the generated project needs refreshing.
- **Formatting:** `.editorconfig` sets UTF-8, LF, final newline, and no trailing whitespace (Markdown keeps trailing spaces for hard breaks). Use 2-space indentation for JS/JSON/CSS/HTML and 4-space for Swift. Project code generally uses semicolons and single quotes in JS, explicit Swift types where helpful, and short comments explaining invariants. `npm run lint` enforces these rules across every directory recursively.

## Tests and checks

`typescript` is a **dev-only** dependency (the app runtime remains zero-dependency). Install it once locally before running the type checks; CI runs `npm ci --ignore-scripts` first.

```bash
npm ci --ignore-scripts

npm run lint              # recursive JS/MJS syntax, bash -n, .editorconfig hygiene, MCP type drift
npm run typecheck         # dev-only tsc over JSDoc-checked WebEngine JS + generated types (no emit)
npm run types:mcp:check   # verify WebEngine/src/mcp/types.d.ts matches the schemas
npm run types:mcp         # regenerate WebEngine/src/mcp/types.d.ts after schema changes
npm run test:unit         # Node unit suites + docs guard
npm run test:docs         # docs guard only
```

Full suites (also run in CI):

- Chrome end-to-end: `node --test tests/project-flow.test.mjs`, `tests/editor-flow.test.mjs`, `tests/parity-e2e.test.mjs`, `tests/roadmap-e2e.test.mjs`
- Swift: `tests/swift-tests.swift` compiled with `ProjectStore.swift` + `LocalMCPServer.swift` (see [README.md](../README.md#tests))
- Syntax/lint: `node scripts/lint.mjs` runs `node --check` on every JS/MJS file under `WebEngine/src/`, `scripts/` and `tests/` recursively (including `app/`, `document/`, `jsx/`, `kits/`, `mcp/`, `shaders/`), `bash -n` on `scripts/*.sh`, formatting hygiene, and `scripts/generate-mcp-types.mjs --check` when present.

When changing the MCP surface, update `docs/PARITY.md` and regenerate the types. `tests/docs.test.mjs` enforces that every canonical/legacy tool is listed in `PARITY.md`, every Swift/JS source file is listed in `ARCHITECTURE.md`, and contributor docs mention the dev workflow.

## Adding features

- **New MCP tool:** add the definition to `WebEngine/src/mcp/schemas.js`, validation/dispatch to `mcp-registry.js`/`mcp/validate.js`, canvas/DOM behaviour to `mcp-adapter.js` (or pure document behaviour to `document.js`), and native-only handling to `CanvasViewController+MCP.swift` / `ProjectStore.swift`. Then run `npm run types:mcp`, update `PARITY.md`, and add tests to `mcp-parity.test.mjs` and (if canvas-facing) `parity-e2e.test.mjs`.
- **New shader:** add GLSL to `WebEngine/src/shaders/sources.js`, metadata/defaults to `shaders/catalog.js`, tag/render handling to `WebEngine/src/jsx/constants.js` + `jsx/render.js`, and guide metadata to `guides.js`; keep `SHADER_CATALOG`, `SHADER_GUIDES` and `SHADER_TAGS` in sync.
- **New inspector control:** add markup in `WebEngine/index.html` and styles in `WebEngine/styles/paper.css`; bind events and selection sync in `WebEngine/src/app/inspector.js` (or `app/ui.js` for chrome), wired from `main.js`. Round-trip the property through codegen/export/JSX/MCP and test in `editor-flow.test.mjs` or `parity-e2e.test.mjs`.
- **Native bridge message:** add the JS postMessage, the `CanvasViewController+Bridge.swift` switch case, and the `window.__paperBridge` receiver in `WebEngine/src/app/bridge.js`; keep payloads JSON-serializable.

## Pull request checklist

- [ ] Scope is focused and matches the existing architecture boundaries.
- [ ] No runtime dependencies added; offline `paper-app://` behaviour preserved.
- [ ] Security/sanitization considered for any new HTML/JSX/URL/network/token input.
- [ ] `npm run lint` and `npm run typecheck` pass; `npm run types:mcp:check` passes if MCP schemas changed.
- [ ] Relevant Node/Chrome/Swift tests added or updated and passing (`npm run test:unit` plus the affected suites).
- [ ] `docs/ARCHITECTURE.md` / `docs/PARITY.md` updated if sources or the MCP surface changed.
- [ ] README/TESTING updated if user-facing behaviour or test commands changed.
- [ ] Apple Pencil/device-only behaviour called out explicitly in the PR description (simulator cannot verify hover/force fidelity).
