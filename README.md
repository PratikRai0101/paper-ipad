<div align="center">
  <img src="Resources/Assets.xcassets/AppIcon.appiconset/AppIcon-1024.png" width="112" alt="Paper for iPad app icon" />

  <h1>Paper for iPad</h1>

  <p><strong>Design in real HTML, CSS, and WebGL2 with an Apple Pencil.</strong></p>
  <p>
    An unofficial iPadOS prototype inspired by <a href="https://paper.design">Paper</a>.<br />
    Zero-dependency web canvas, 120 Hz Metal ink overlay, and an on-device MCP server.
  </p>

  <p>
    <a href="https://pratikrai0101.github.io/paper-ipad/">Live preview</a> ·
    <a href="#highlights">Highlights</a> ·
    <a href="#quick-start">Quick start</a> ·
    <a href="#connect-an-agent-mcp">MCP</a> ·
    <a href="#docs">Docs</a>
  </p>

  <p>
    <a href="#quick-start"><img src="https://img.shields.io/badge/iPadOS-17%2B-1C1C1E?logo=apple&amp;logoColor=white" alt="iPadOS 17+" /></a>
    <a href="#docs"><img src="https://img.shields.io/badge/Swift-5.9-4C8EEF?logo=swift&amp;logoColor=white" alt="Swift 5.9" /></a>
    <a href="#highlights"><img src="https://img.shields.io/badge/Shaders-32_WebGL2-2B3A55" alt="32 WebGL2 shaders" /></a>
    <a href="#docs"><img src="https://img.shields.io/badge/JS_deps-0-2E6F40" alt="Zero runtime JS dependencies" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-1C1C1E" alt="MIT License" /></a>
  </p>
</div>

> [!NOTE]
> Independent engineering study inspired by [Paper](https://paper.design) (not affiliated with Paper). Try the canvas in any browser at [pratikrai0101.github.io/paper-ipad](https://pratikrai0101.github.io/paper-ipad/).

<p align="center">
  <a href="https://pratikrai0101.github.io/paper-ipad/">
    <img src="docs/screenshots/editor-light.png" width="1000" alt="Paper for iPad in Light Mode" />
  </a>
</p>

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/shader-kit-dark.png" alt="Dark Mode Shader Kit with live WebGL2 shaders" /></td>
    <td width="50%"><img src="docs/screenshots/universal-mcp.png" alt="Connect MCP popover with LAN URL and Bearer token" /></td>
  </tr>
  <tr>
    <td align="center"><strong>32 live WebGL2 shaders</strong><br /><sub>Steered with Apple Pencil 2 tilt and twist</sub></td>
    <td align="center"><strong>On-device MCP over LAN</strong><br /><sub>Authenticated HTTP server on port 4318</sub></td>
  </tr>
</table>

## Why native + web?

Paper makes the canvas real HTML, CSS, and WebGL, but ships only on web and macOS. Running a design tool directly in iPadOS Safari hits `WKWebView` limits: 60 Hz `requestAnimationFrame` and no clean access to 240 Hz coalesced Pencil ink, 3D hover height (`zOffset`), or stationary tip force (`UITouch.force`).

Paper for iPad splits the work into three layers:

- **WebEngine (`paper-app://`)**: Offline `WKWebView` running vanilla HTML, CSS, and 32 raw GLSL 300 es shaders with zero runtime npm packages.
- **120 Hz Metal overlay (`Sources/Rendering`, `Sources/Input`)**: `MTKView` + `CADisplayLink` rendering 240 Hz coalesced ink ribbons and the Force-to-Drill halo.
- **Native Swift host (`Sources/App`, `Sources/MCP`, `Sources/Storage`)**: Pencil gestures, `PHPickerViewController`, local project files, and the `NWListener` MCP server.

## Highlights

- **HTML & CSS canvas**: Flexbox and CSS Grid artboards, `@container` responsive breakpoints, component props and slots, CSS token expressions (`color-mix()`, `calc()`, `clamp()`, 50-950 shade ramps), OKLCH color inspector, Bézier pen tool (inline SVG), non-destructive CSS filters, 8 UI components, 72 icons, and Remix.
- **Apple Pencil 2 & Pro**: Hover layout guides (2 to 12 mm), tilt and twist shader steering, customizable 6-slot double-tap radial wheel, passive 240 Hz Force-to-Drill layer peeling, Sketch-to-DOM gestures, and Pencil Pro squeeze + alignment haptics.
- **32 WebGL2 shaders**: 30 matching Paper Desktop names (`FlutedGlass`, `LiquidMetal`, `MeshGradient`, `HalftoneCMYK`, `GodRays`, and more) plus `HalftoneDither` and Pencil-tracking `ParticleSystem`, with off-screen culling and context-loss recovery.
- **Local-first & export**: Saves plain `index.html`, `project.paper.json`, and `thumbnail.jpg` in `Documents/PaperProjects/` (Apple Files), with folders, tags, archive, search, and JSX + Tailwind / HTML / CSS / PNG export.

## Quick start

Requires macOS with Xcode 16+, [XcodeGen](https://github.com/yonaskolb/XcodeGen), and iPadOS 17+.

```bash
git clone https://github.com/PratikRai0101/paper-ipad.git
cd paper-ipad
xcodegen generate
open PaperPad.xcodeproj
```

Select the **PaperPad** scheme, choose an iPad Simulator or connected iPad, and press `⌘R`.

Or run just the web engine in a desktop browser:

```bash
python3 -m http.server 8080 --directory WebEngine
```

## Connect an agent (MCP)

Tap **MCP live** in the bottom-left footer to get your iPad's LAN URL and per-session Bearer token, then add it to Claude Code, Cursor, Windsurf, Pi, or T3 Code:

```json
{
  "mcpServers": {
    "paper-ipad": {
      "type": "http",
      "url": "http://<YOUR_IPAD_LAN_IP>:4318/mcp",
      "headers": {
        "Authorization": "Bearer <SESSION_TOKEN>"
      }
    }
  }
}
```

- Exposes all **49 Paper Desktop `0.5.20` tools** (`get_guide`, `get_basic_info`, `write_jsx`, `update_styles`, `export`, etc.) plus **5 legacy `paper_*` aliases**. See [docs/PARITY.md](docs/PARITY.md).
- For stdio-only clients, use [scripts/paper-ipad-mcp.mjs](scripts/paper-ipad-mcp.mjs). For OpenCode, put `url` and `headers` under `"mcp"` with `"type": "remote"`.
- Protected against DNS rebinding (`Host`/`Origin` checks), Bearer-authenticated, and HTML-sanitized before touching the canvas.
- Smoke test from your Mac: `./scripts/test-mcp-push.sh <IP> <TOKEN>`.

## Development & tests

The app runtime has zero dependencies; `typescript` is dev-only for strict JSDoc checking (`strict: true` + `checkJs`, zero suppressions).

```bash
npm ci --ignore-scripts     # install dev-only TypeScript
npm run lint                # syntax, .editorconfig, and MCP type drift
npm run typecheck           # strict checkJs across WebEngine/src/
npm run types:mcp           # regenerate WebEngine/src/mcp/types.d.ts from schemas
npm run test:unit           # 137 Node unit tests + docs guard

# Headless Chrome E2E suites (137 flows across 4 files)
node --test tests/project-flow.test.mjs tests/editor-flow.test.mjs tests/parity-e2e.test.mjs tests/roadmap-e2e.test.mjs

# Native Swift tests (macOS, 9 groups)
swiftc -parse-as-library Sources/Storage/*.swift Sources/MCP/*.swift tests/swift-tests.swift -o /tmp/paperpad-swift-tests && /tmp/paperpad-swift-tests
```

## Docs

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): Layer diagram, source map, data flows, and recipes like [adding an MCP tool](docs/ARCHITECTURE.md#add-or-change-an-mcp-tool).
- [docs/PARITY.md](docs/PARITY.md): Complete 49 canonical + 5 legacy MCP tool matrix and platform differences.
- [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md): Zero-dependency rules, invariants, and PR checklist.
- [TESTING.md](TESTING.md): Physical iPad and Apple Pencil 2 walkthrough.

## Credits & license

Inspired by [Paper](https://paper.design) by Stephen Haney, Vlad Moroz, and the Paper team. Built by [Pratik Rai](https://github.com/PratikRai0101) under the [MIT License](LICENSE).
