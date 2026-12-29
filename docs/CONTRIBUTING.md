# Contributing

This repository is an independent, **zero-runtime-dependency** iPadOS prototype: plain ES modules in `WebEngine/` inside a `WKWebView`, plus a Swift/UIKit/Metal host. It intentionally has no npm packages, no build step for the web engine, and no TypeScript compiler. Keep it that way unless the project explicitly decides to change that constraint.

Read [ARCHITECTURE.md](ARCHITECTURE.md) for the module map and [PARITY.md](PARITY.md) for the Paper Desktop MCP contract before changing behaviour.

## Ground rules

- **No runtime dependencies.** Do not add npm packages or third-party scripts to `WebEngine/` or tests. Use the web platform and Node's built-in test runner (`node:test`).
- **Keep the contract in one place.** MCP tool names, descriptions, schemas and annotations belong in `WebEngine/src/mcp-registry.js`. Canvas hooks belong in `mcp-adapter.js`; native-only operations belong in `CanvasViewController.swift` / `ProjectStore.swift`.
- **Pure model first.** `WebEngine/src/document.js` is DOM-free and testable in Node. Put page/token/component/comment state logic there; keep DOM work in `scene.js`, `components.js`, `main.js` or `mcp-adapter.js`.
- **Sanitize at every boundary.** JSX/HTML goes through `jsx-parser.js`/`scene.js`; URLs through `isSafeUrl`; token values through `tokenSafetyProblem`/`validateTokenExpr`. Never inject raw agent HTML.
- **Preserve undo semantics.** Edits should be one undo step; a failed edit must leave the canvas unchanged (`scene.revertTo(step)` in `mcp-adapter.js`).
- **Canonical tokens are `--name` CSS custom properties.** Keep legacy `--tok-*` resolution working, but create/edit tokens using the canonical form.
- **Do not rewrite unrelated large modules.** Prefer extracting focused helpers or adding tests/documentation around the subsystem you touch.
- **Source of truth for the Xcode project is `project.yml`.** `PaperPad.xcodeproj` is generated (see README); don't hand-edit it unless you know the generated project needs refreshing.
- **Formatting:** `.editorconfig` sets UTF-8, LF, final newline, 2-space indentation for JS/JSON/CSS/HTML and 4-space for Swift. Match surrounding file style; project code generally uses semicolons and single quotes in JS, explicit Swift types where helpful, and short comments explaining invariants.

## Tests and checks

CI runs these on every push/PR; run the relevant ones locally before pushing. Full commands are in [README.md](../README.md#tests).

- Unit (Node): `tests/engine.test.mjs`, `tests/shaders.test.mjs`, `tests/mcp-parity.test.mjs`, `tests/roadmap-core.test.mjs`, `tests/roadmap-effects.test.mjs`, `tests/docs.test.mjs`
- Chrome end-to-end: `tests/project-flow.test.mjs`, `tests/editor-flow.test.mjs`, `tests/parity-e2e.test.mjs`, `tests/roadmap-e2e.test.mjs`
- Swift: `tests/swift-tests.swift` compiled with `ProjectStore.swift` + `LocalMCPServer.swift`
- Syntax check: CI runs `node --check` on every JS/MJS file and `bash -n` on shell scripts.

When changing the MCP surface, update `docs/PARITY.md`. `tests/docs.test.mjs` enforces that every canonical/legacy tool is listed there and every Swift/JS source file is listed in `docs/ARCHITECTURE.md`.

## Adding features

- **New MCP tool:** follow the recipe in [ARCHITECTURE.md](ARCHITECTURE.md#add-or-change-an-mcp-tool); update `PARITY.md`; add tests to `mcp-parity.test.mjs` and (if canvas-facing) `parity-e2e.test.mjs`.
- **New shader:** follow the shader recipe in [ARCHITECTURE.md](ARCHITECTURE.md#add-a-shader-or-shader-property); keep defaults in `SHADER_CATALOG` and `SHADER_GUIDES`/`SHADER_TAGS` in sync.
- **New inspector control:** bind in `main.js`, round-trip through codegen/export/JSX/MCP, test in `editor-flow.test.mjs` or `parity-e2e.test.mjs`.
- **Native bridge message:** add the JS postMessage, the `CanvasViewController` switch case, and the `window.__paperBridge` receiver; keep payloads JSON-serializable.

## Pull request checklist

- [ ] Scope is focused and matches the existing architecture boundaries.
- [ ] No runtime dependencies added; offline `paper-app://` behaviour preserved.
- [ ] Security/sanitization considered for any new HTML/JSX/URL/network/token input.
- [ ] Relevant Node/Chrome/Swift tests added or updated and passing.
- [ ] `docs/ARCHITECTURE.md` / `docs/PARITY.md` updated if sources or the MCP surface changed.
- [ ] README/TESTING updated if user-facing behaviour or test commands changed.
- [ ] Apple Pencil/device-only behaviour called out explicitly in the PR description (simulator cannot verify hover/force fidelity).
