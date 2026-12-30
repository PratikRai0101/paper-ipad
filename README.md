<div align="center">
  <img src="Resources/Assets.xcassets/AppIcon.appiconset/AppIcon-1024.png" width="128" alt="Paper for iPad app icon: two overlapping cream sheets on a soft blue square" />

  <h1>Paper for iPad</h1>

  <p><strong>Design in real HTML, CSS, and WebGL2 with an Apple Pencil.</strong></p>
  <p>
    An unofficial iPadOS prototype inspired by <a href="https://paper.design">Paper</a>.<br />
    Built for iPad Pro (M2) and Apple Pencil 2, with a 120 Hz Metal overlay and an on-device MCP server.
  </p>

  <p>
    <a href="https://pratikrai0101.github.io/paper-ipad/">Live preview</a> ·
    <a href="#see-it-in-action">Screenshots</a> ·
    <a href="#connect-a-coding-agent-mcp">MCP</a> ·
    <a href="#architecture">Architecture</a> ·
    <a href="#build-and-run">Build</a>
  </p>

  <p>
    <a href="#requirements"><img src="https://img.shields.io/badge/iPadOS-17%2B-1C1C1E?logo=apple&amp;logoColor=white" alt="iPadOS 17 or later" /></a>
    <a href="#architecture"><img src="https://img.shields.io/badge/Swift-5.9-4C8EEF?logo=swift&amp;logoColor=white" alt="Swift 5.9" /></a>
    <a href="#architecture"><img src="https://img.shields.io/badge/Shaders-WebGL2-2B3A55" alt="WebGL2 shaders" /></a>
    <a href="#architecture"><img src="https://img.shields.io/badge/JS_deps-0-2E6F40" alt="Zero JavaScript runtime dependencies" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-1C1C1E" alt="MIT License" /></a>
  </p>
</div>

> [!NOTE]
> **Unofficial prototype.** This is an independent engineering study inspired by [Paper](https://paper.design) and is not affiliated with or endorsed by Paper. Try the canvas in any browser at [pratikrai0101.github.io/paper-ipad](https://pratikrai0101.github.io/paper-ipad/) using the built-in Pencil 2 simulator.

## Why Paper for iPad?

Paper skips the handoff between vector artboards and production code by making the canvas real HTML, CSS Flexbox, and WebGL shaders. Paper ships on the web and macOS, not as a native iPad app.

Running a web design tool directly in iPadOS Safari hits platform limits. `WKWebView` caps `requestAnimationFrame` at 60 Hz and does not cleanly expose Apple Pencil's 240 Hz coalesced ink, 3D hover height (`zOffset`), or stationary tip force (`UITouch.force`) to JavaScript.

This app splits the work into three layers. Real HTML, CSS, and WebGL2 stay inside an offline `WKWebView` served over a custom `paper-app://` scheme, while a 120 Hz Metal overlay and a thin Swift hardware layer handle Pencil input, local file storage, and the on-device MCP server.

## See it in action

<p align="center">
  <a href="https://pratikrai0101.github.io/paper-ipad/">
    <img src="docs/screenshots/editor-light.png" width="1000" alt="Paper for iPad in Light Mode showing the four-column Paper layout, Barley artboard, PlantCard component, live FlutedGlass shader, and OKLCH color inspector" />
  </a>
  <br />
  <sub><strong>Real HTML and CSS on an iPad canvas.</strong> Four-column layout, Flexbox artboards, component props and slots, OKLCH selection colors, and responsive breakpoints. Click to open the live preview.</sub>
</p>

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/shader-kit-dark.png" alt="Dark Mode Shader Kit showing live WebGL2 shaders including FlutedGlass, LiquidMetal, MeshGradient, and HalftoneCMYK" /></td>
    <td width="50%"><img src="docs/screenshots/universal-mcp.png" alt="Connect MCP popover showing the iPad LAN endpoint, per-session Bearer token, and JSON configuration for coding agents" /></td>
  </tr>
  <tr>
    <td align="center"><strong>32 zero-dependency WebGL2 shaders</strong><br /><sub>Steered live with Apple Pencil 2 tilt and rotation in Dark Mode</sub></td>
    <td align="center"><strong>On-device Paper MCP over local Wi-Fi</strong><br /><sub>Authenticated Streamable HTTP server running on port 4318</sub></td>
  </tr>
</table>

<p align="center"><sub>Captured on iPadOS. Open the <a href="https://pratikrai0101.github.io/paper-ipad/">live browser preview</a> to test the canvas and shaders without Xcode.</sub></p>

## What it does

### Canvas and layout

- Edits live DOM artboards with Flexbox and CSS Grid layout, alignment, gaps, padding, radius, opacity, shadow, blur, and typography controls.
- Supports component props and slots (`PlantCard`), editable theme tokens (`color-mix()`, `calc()`, `clamp()`, and 50 to 950 shade ramps), and CSS `@container` Desktop, Tablet, and Mobile breakpoints.
- Draws and edits Bézier paths with the pen tool (`P`) as inline SVG, adjusts images with non-destructive CSS filters, and inserts 8 UI components and 72 icons as editable layers.
- Remixes a selected artboard or frame into three restyled copies beside it, and displays CSS Color 4 OKLCH values for selection colors.
- Exports JSX + Tailwind, standalone `.html`, raw CSS, and MCP JSON from the code drawer.
- Saves projects locally under `Documents/PaperProjects/` as plain `index.html`, `project.paper.json`, and `thumbnail.jpg` (visible in the Apple Files app), with folders, tags, archive, and full-text search on Projects Home.

### Apple Pencil 2 and Pro

- Hovering 2 to 12 mm above the glass fades in element outlines, padding bands, and Flexbox gaps before contact.
- Tilting and twisting the Pencil steers shader rib density, refraction, and light angles across 360°.
- Double-tapping opens a 6-slot radial wheel (customizable across 13 tools and actions) that confirms on tap or a second mid-air double-tap.
- Pressing firmer peels through nested DOM layers (`Artboard`, `Container`, `Row`, `Leaf`) via a passive 240 Hz force observer without blocking normal taps.
- Sketching boxes, vertical or horizontal slashes, crossed grid slashes, circles, pills, and wavy lines converts ink strokes into Flexbox containers, column splits, CSS grids, avatars, buttons, and text blocks.
- Supports Apple Pencil Pro squeeze and `UICanvasFeedbackGenerator` alignment haptics on iPadOS 17.5+ hardware, with optional click feedback on M2 iPad Pro.

### Shaders and media

- Ships 32 raw GLSL 300 es WebGL2 shaders: 30 matching Paper Desktop names plus `HalftoneDither` and `ParticleSystem` (whose particles follow the hovering Pencil).
- Controls animation speed and color tint live, culls off-screen canvases with `IntersectionObserver`, and recovers from WebGL context loss.
- Imports photos via `PHPickerViewController`, pastes sanitized HTML and SVG from the clipboard (preserving SVG IDs for gradients, clips, and masks), and shares frameless PNG snapshots or `.html` files through the system Share Sheet.

<details>
<summary>All 32 built-in WebGL2 shaders</summary>

`FlutedGlass`, `LiquidMetal`, `MeshGradient`, `GrainGradient`, `HalftoneCMYK`, `GodRays`, `PaperTexture`, `DotOrbit`, `DotGrid`, `Warp`, `Spiral`, `Water`, `PerlinNoise`, `Voronoi`, `NeuroNoise`, `Metaballs`, `ImageDithering`, `HalftoneDots`, `LensDistortion`, `Heatmap`, `GemSmoke`, `StaticMeshGradient`, `StaticRadialGradient`, `Dithering`, `Swirl`, `Waves`, `SimplexNoise`, `PulsingBorder`, `ColorPanels`, `SmokeRing`, `HalftoneDither`, `ParticleSystem`.

</details>

## Connect a coding agent (MCP)

While Paper for iPad is running on your iPad or Simulator, tap **MCP live** in the bottom-left footer to copy the LAN URL and per-session Bearer token:

```text
Endpoint:  http://<YOUR_IPAD_LAN_IP>:4318/mcp
Header:    Authorization: Bearer <SESSION_TOKEN>
```

Add the server to Claude Code, Cursor, Windsurf, Pi, or T3 Code:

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

For OpenCode, place the same `url` and `headers` block under a top-level `"mcp"` key with `"type": "remote"`. For stdio-only clients, use the bundled bridge at [scripts/paper-ipad-mcp.mjs](scripts/paper-ipad-mcp.mjs).

The server exposes all **49 canonical Paper Desktop `0.5.20` tools** (`get_guide`, `get_basic_info`, `write_jsx`, `update_styles`, `export`, token/comment/component/page tools, and more) plus **5 legacy `paper_*` aliases** (`paper_get_tree`, `paper_get_selection`, `paper_write_html`, `paper_update_styles`, `paper_apply_shader`). See [docs/PARITY.md](docs/PARITY.md) for the full tool matrix and platform differences.

```json
{ "name": "update_styles", "arguments": { "updates": [{ "nodeIds": ["card"], "styles": { "gap": 12 } }] } }
```

Key behavior:

- Agents should call `get_guide` first to inspect the tool contract.
- `fileId` is optional because the iPad operates on the open project (only `open_file` requires it).
- Invalid or unknown arguments fail fast with the offending field path, and each edit on the open page is a single atomic undo step.
- `Copy link` creates a `paper://open/<project>?page=...&node=...` deep link handled by the iPad app (and `?project=...&page=...&node=...` in the web preview).
- The HTTP server validates `Host` and `Origin` headers against DNS rebinding, enforces Bearer authentication and body limits before buffering, and strips `<script>`, `<style>`, inline event handlers, and unsafe URLs before HTML reaches the canvas.

Run a smoke test from your Mac against a live iPad session:

```bash
./scripts/test-mcp-push.sh <YOUR_IPAD_LAN_IP> <SESSION_TOKEN>
```

## Architecture

```text
Apple Pencil 2 / Touch / Wi-Fi LAN
  │
  ├─ Plane 3: Native Swift (Sources/App, Sources/MCP, Sources/Storage)
  │    UIHoverGestureRecognizer, PassivePencilForceObserver, UIPencilInteraction
  │    NWListener MCP server (:4318), ProjectStore (plain .html + thumbnails)
  │
  ├─ Plane 2: 120 Hz Metal Overlay (Sources/Rendering, Sources/Input)
  │    MTKView + CADisplayLink (80-120 Hz), dynamic MTLBuffer
  │    240 Hz coalesced/predicted ink ribbons, Force-to-Drill halo
  │
  └─ Plane 1: Zero-Dependency WebEngine (WebEngine/ via paper-app://)
       HTML/CSS Flexbox and Grid DOM, CSS @container breakpoints
       32 raw GLSL 300 es WebGL2 shaders, Sketch-to-DOM, code serializer
```

| Layer | Frameworks and role |
| --- | --- |
| Native shell | UIKit, `UIHoverGestureRecognizer`, `UIPencilInteraction`, `PHPickerViewController`, `UICanvasFeedbackGenerator` |
| 120 Hz ink overlay | MetalKit (`MTKView`), `CADisplayLink`, custom shaders in `OverlayShaders.metal` |
| Local MCP server | `Network.framework` (`NWListener`) speaking HTTP/1.1 + MCP Streamable HTTP (JSON-RPC 2.0, protocol `2025-11-25`) |
| Offline canvas engine | `WKWebView` + `WKURLSchemeHandler` (`paper-app://`), vanilla ES modules, zero runtime npm packages |
| Storage | Local files in `Documents/PaperProjects/<Project>/` (`index.html`, `project.paper.json`, `thumbnail.jpg`) |

The web engine is organized into focused ES modules under `WebEngine/src/{app,document,jsx,kits,mcp,scene,remix,tools,shaders}/`, and the native host is split into Swift extensions under `Sources/App`, `Sources/MCP`, and `Sources/Storage`.

## Documentation

| Guide | Contents |
| --- | --- |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Layer diagram, complete source-file map, data flows, module boundaries, and extension recipes (including [adding an MCP tool](docs/ARCHITECTURE.md#add-or-change-an-mcp-tool)) |
| [docs/PARITY.md](docs/PARITY.md) | All 49 canonical MCP tools and 5 legacy aliases mapped to their implementation, with deliberate platform differences |
| [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md) | Zero-dependency rules, formatting, security and undo invariants, test matrix, and PR checklist |
| [TESTING.md](TESTING.md) | Physical iPad and Apple Pencil 2 walkthrough |

`tests/docs.test.mjs` runs in CI and fails if a source file is missing from the architecture map, an MCP tool is missing from the parity matrix, `tsconfig.json` loses `strict: true` or `checkJs: true`, or `WebEngine/src/` gains a `@ts-ignore` or `@ts-nocheck` suppression.

## Build and run

### Requirements

- macOS with Xcode 16 or later
- [XcodeGen](https://github.com/yonaskolb/XcodeGen) (`PaperPad.xcodeproj` is generated from [project.yml](project.yml) and gitignored)
- iPadOS 17 or later (iPad Simulator or physical iPad)

```bash
git clone https://github.com/PratikRai0101/paper-ipad.git
cd paper-ipad
xcodegen generate
open PaperPad.xcodeproj
```

Select the **PaperPad** scheme in Xcode, pick an iPad Simulator or connected iPad, and press `⌘R`.

To run only the web engine in a desktop browser:

```bash
python3 -m http.server 8080 --directory WebEngine
# open http://localhost:8080
```

## Tests

CI runs lint, strict type checks, unit tests, headless Chrome suites, and Swift tests on every push and pull request. The app runtime has zero dependencies; `typescript` is a dev-only dependency used for strict JSDoc type checking (`strict: true` + `checkJs`, zero `@ts-ignore`/`@ts-nocheck` suppressions) and never ships with the app. The suite covers 137 Node tests across 6 suites, 137 headless Chrome flows across 4 suites, and 9 Swift test groups.

```bash
# Install dev-only TypeScript (used by typecheck, never bundled into the app)
npm ci --ignore-scripts

# Lint and format checks (recursive JS/MJS syntax, shell syntax, .editorconfig, MCP type drift)
npm run lint

# Strict dev-only typecheck of JSDoc-annotated JS and generated MCP types
npm run typecheck
npm run types:mcp:check
npm run types:mcp          # regenerate WebEngine/src/mcp/types.d.ts after schema changes

# Node unit suites and docs guard (137 tests)
npm run test:unit
npm run test:docs          # docs guard only (7 tests)

# Headless Chrome E2E suites (137 flows total)
node --test tests/project-flow.test.mjs   # 39 flows: save, rename, agent edits, shaders, SVG
node --test tests/editor-flow.test.mjs    # 26 flows: inspector, tokens, paste, shortcuts, export
node --test tests/parity-e2e.test.mjs     # 48 flows: MCP tool families and parity inspector
node --test tests/roadmap-e2e.test.mjs    # 24 flows: grid, pen, particles, adjustments, kits, Remix, Home

# Native ProjectStore and live LocalMCPServer HTTP/1.1 tests (macOS, 9 test groups)
swiftc -parse-as-library Sources/Storage/*.swift Sources/MCP/*.swift tests/swift-tests.swift -o /tmp/paperpad-swift-tests
/tmp/paperpad-swift-tests
```

## Credits

- **Inspiration:** [Paper](https://paper.design) by Stephen Haney, Vlad Moroz, and the Paper team.
- **Author:** Built by [Pratik Rai](https://github.com/PratikRai0101) as an independent iPadOS engineering study.

## License

Available under the [MIT License](LICENSE).
