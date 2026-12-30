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
    <a href="#see-it-in-action">See it in action</a> ·
    <a href="#connect-a-coding-agent-mcp">Connect an agent</a> ·
    <a href="#architecture">Architecture</a> ·
    <a href="#build-and-run">Build</a>
  </p>

  <p>
    <a href="#requirements"><img src="https://img.shields.io/badge/iPadOS-17%2B-1C1C1E?logo=apple&amp;logoColor=white" alt="iPadOS 17 or later" /></a>
    <a href="#architecture"><img src="https://img.shields.io/badge/Swift-5.9-4C8EEF?logo=swift&amp;logoColor=white" alt="Swift 5.9" /></a>
    <a href="#architecture"><img src="https://img.shields.io/badge/Shaders-WebGL2-2B3A55" alt="WebGL2 shaders" /></a>
    <a href="#architecture"><img src="https://img.shields.io/badge/JS_deps-0-2E6F40" alt="Zero JavaScript dependencies" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-1C1C1E" alt="MIT License" /></a>
  </p>
</div>

> [!NOTE]
> **Unofficial prototype.** This is an independent engineering exploration inspired by [Paper](https://paper.design) and is not affiliated with or endorsed by Paper. You can try the zero-dependency canvas in any browser at [pratikrai0101.github.io/paper-ipad](https://pratikrai0101.github.io/paper-ipad/) using the built-in Pencil 2 simulator.

## Why Paper for iPad?

Paper skips the usual handoff between vector artboards and production code by making the canvas real HTML, CSS Flexbox, and WebGL shaders. Paper runs on the web and macOS, not as a native iPad app.

Running a web design tool directly in iPadOS Safari hits real platform limits. `WKWebView` caps `requestAnimationFrame` at 60 Hz and does not cleanly expose Apple Pencil's 240 Hz coalesced ink, 3D electromagnetic hover height (`zOffset`), or stationary tip force (`UITouch.force`) to JavaScript.

This prototype splits the work into three layers. Real HTML, CSS, and WebGL2 stay inside an offline `WKWebView` served over a custom `paper-app://` scheme, while a 120 Hz ProMotion Metal overlay and a thin Swift hardware layer handle Pencil input, file storage, and a local MCP server.

## See it in action

<p align="center">
  <a href="https://pratikrai0101.github.io/paper-ipad/">
    <img src="docs/screenshots/editor-light.png" width="1000" alt="Paper for iPad in Light Mode showing the four-column Paper layout, Barley artboard, PlantCard component, live FlutedGlass shader, and OKLCH color inspector" />
  </a>
  <br />
  <sub><strong>Real HTML and CSS on an iPad canvas.</strong> Four-column Paper layout, Flexbox artboards, component props and slots, OKLCH selection colors, and responsive breakpoints. Click to open the live preview.</sub>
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

### Real HTML and CSS on the canvas

- Edits live DOM artboards with Flexbox or CSS Grid layout, alignment, gaps, padding, radius, opacity, shadow, blur, and typography controls
- Supports component props and slots (`PlantCard`) plus editable theme tokens for color, radius, and spacing
- Switches artboards between Desktop, Tablet, and Mobile widths using CSS `@container` queries
- Draws and edits Bézier paths with a pen tool (`P`), saved as inline SVG
- Adjusts brightness, contrast, saturation, hue, warmth and backdrop blur with plain CSS filters, so the original image is never changed
- Accepts `color-mix()`, `calc()` and `clamp()` as token values, and builds a 50 to 950 shade ramp from any color token
- Includes 8 UI components and 72 icons that insert as editable layers
- Remixes a selected artboard or frame into three restyled copies beside it
- Displays accurate CSS Color 4 OKLCH values for selection colors
- Exports full JSX + Tailwind, standalone `.html`, raw CSS, and MCP JSON from the code drawer
- Saves every project locally under `Documents/PaperProjects/` as plain `index.html` and `project.paper.json`, visible in the Apple Files app
- Organizes Projects Home with folders, tags and an archive, and searches project names, tags and the text inside designs

### Built for Apple Pencil 2

- Hovering 2 to 12 mm above the glass fades in element outlines, padding bands, and Flexbox gaps before contact
- Tilting and twisting the Pencil steers shader rib density, refraction, and light angles across a continuous 360° range
- Double-tapping the Pencil opens a modal 6-slot radial wheel (customizable across 13 tools and actions) that confirms on tap or a second mid-air double-tap
- Pressing firmer peels through nested DOM layers (`Artboard → Container → Row → Leaf`) via a passive 240 Hz force observer without blocking normal taps
- Sketching boxes, vertical or horizontal slashes, circles, pills, and wavy lines turns ink strokes into Flexbox containers, column splits, CSS grids (cross one slash with another), avatars, buttons, and text blocks
- Supports Apple Pencil Pro squeeze and `UICanvasFeedbackGenerator` alignment haptics on iPadOS 17.5+ hardware, with optional native iOS click feedback on M2 iPad Pro

### Live shaders and local-first files

- Ships 32 raw GLSL 300 es shaders. 30 have the names Paper Desktop uses: `FlutedGlass`, `LiquidMetal`, `MeshGradient`, `GrainGradient`, `HalftoneCMYK`, `GodRays`, `PaperTexture`, `DotOrbit`, `DotGrid`, `Warp`, `Spiral`, `Water`, `PerlinNoise`, `Voronoi`, `NeuroNoise`, `Metaballs`, `ImageDithering`, `HalftoneDots`, `LensDistortion`, `Heatmap`, `GemSmoke`, `StaticMeshGradient`, `StaticRadialGradient`, `Dithering`, `Swirl`, `Waves`, `SimplexNoise`, `PulsingBorder`, `ColorPanels`, and `SmokeRing`. `HalftoneDither` and `ParticleSystem`, whose particles follow the hovering Pencil, are extras
- Controls shader animation speed and color tint live, culls off-screen canvases with `IntersectionObserver`, and recovers from WebGL context loss
- Imports photos through `PHPickerViewController`, pastes sanitized HTML and SVG from the clipboard (preserving SVG IDs for gradients, clips, and masks), and shares frameless PNG snapshots or `.html` files through the system Share Sheet
- Captures real `WKWebView` canvas thumbnails for saved projects on Projects Home

## Connect a coding agent (MCP)

When Paper for iPad is running on your iPad or Simulator, tap **MCP live** in the bottom-left footer to view the LAN URL and per-session Bearer token:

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

| Tool | What it does |
| --- | --- |
| `paper_get_tree` | Returns the live DOM hierarchy, tags, dimensions, components, and active shaders |
| `paper_get_selection` | Returns the currently selected, force-drilled, or hovered node, computed styles, and live Pencil hover telemetry |
| `paper_write_html` | Inserts or updates a sanitized HTML/CSS artboard on the canvas |
| `paper_update_styles` | Applies inline CSS property updates to an explicit `nodeId` |
| `paper_apply_shader` | Attaches any of the 32 WebGL2 shaders with custom angle and tilt to an explicit `nodeId` |

The server also offers the 49 tools of Paper Desktop `0.5.20`, such as `get_basic_info`, `write_jsx`, `update_styles`, and `export`. They have the same names and take the same arguments, so a call can be written the same way. Each also lists a title and read-only, destructive, and open-world hints:

```json
{ "name": "update_styles", "arguments": { "updates": [{ "nodeIds": ["card"], "styles": { "gap": 12 } }] } }
```

- `fileId` is optional, because the iPad works on the file that is open. Only `open_file` needs it.
- `export` takes every format Desktop lists, but the iPad can't write all of them. It answers with an error for those.
- Wrong or unknown arguments are refused, and the error names the one at fault, such as `updates[0].styles`.
- Results follow Paper Desktop's shapes: `get_basic_info` includes pages with `isActive`, node counts, token items and guides; node tools return `id`, `component`, `textContent`, `worldX/worldY` and `artboardId`; token and comment tools return their Desktop summaries and counts; exports include an `exports` list.
- Each edit on the open page is one undo step. A call that fails changes nothing.
- `Copy link` makes a `paper://open/<project>?page=…&node=…` link. The iPad app registers the `paper` URL scheme and opens the project, page and layer; the web preview reads the same target from `?project=…&page=…&node=…`.
- Font lookups are honest about the host: system fonts are checked locally, while Google Fonts are only reported available in the online web preview, not in the offline `paper-app://` iPad host.

Agents should call `get_guide` first to learn how the tools fit together.

The embedded server validates `Host` and `Origin` headers to block DNS rebinding, enforces Bearer authentication and body limits before buffering payloads, and strips `<script>` and `<style>` tags, inline event handlers, and unsafe URLs before HTML reaches the canvas, while keeping inline CSS on the artboard.

To run a quick smoke test from your Mac:

```bash
./scripts/test-mcp-push.sh <YOUR_IPAD_LAN_IP> <SESSION_TOKEN>
```

## Architecture

```text
Apple Pencil 2 / Touch / Wi-Fi LAN
  │
  ├─ Plane 3 · Native Swift (Sources/App, Sources/MCP, Sources/Storage)
  │    UIHoverGestureRecognizer · PassivePencilForceObserver · UIPencilInteraction
  │    NWListener MCP server (:4318) · ProjectStore (plain .html + thumbnails)
  │
  ├─ Plane 2 · 120 Hz Metal Overlay (Sources/Rendering, Sources/Input)
  │    MTKView + CADisplayLink (80–120 Hz) · dynamic MTLBuffer
  │    240 Hz coalesced/predicted ink ribbons · Force-to-Drill halo
  │
  └─ Plane 1 · Zero-Dependency WebEngine (WebEngine/ via paper-app://)
       HTML/CSS Flexbox and Grid DOM · CSS @container breakpoints
       32 raw GLSL 300 es WebGL2 shaders · Sketch-to-DOM · Code serializer
```

| Layer | Frameworks and role |
| --- | --- |
| Native shell | UIKit, `UIHoverGestureRecognizer`, `UIPencilInteraction`, `PHPickerViewController`, `UICanvasFeedbackGenerator` |
| 120 Hz ink overlay | MetalKit (`MTKView`), `CADisplayLink`, custom vertex and fragment shaders in `OverlayShaders.metal` |
| Local MCP server | `Network.framework` (`NWListener`) speaking HTTP/1.1 + MCP Streamable HTTP (JSON-RPC 2.0, protocol `2025-11-25`) |
| Offline canvas engine | `WKWebView` + `WKURLSchemeHandler` (`paper-app://`), vanilla ES modules, zero npm packages |
| Storage | Local files in `Documents/PaperProjects/<Project>/` (`index.html`, `project.paper.json`, `thumbnail.jpg`) |

The web engine is split into focused ES modules under `WebEngine/src/{app,document,jsx,kits,mcp,scene,remix,tools,shaders}/`; the native host is split into Swift extensions under `Sources/App`, `Sources/MCP` and `Sources/Storage`. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full source map.

## Documentation

This is an independent, zero-dependency implementation. It matches Paper Desktop's public MCP contract and domain concepts, not Paper's private source tree or runtime stack.

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — layer diagram, source-file map, data flows, module boundaries, and recipes for extending the app (for example, [adding an MCP tool](docs/ARCHITECTURE.md#add-or-change-an-mcp-tool))
- [docs/PARITY.md](docs/PARITY.md) — all 49 canonical MCP tools + 5 legacy aliases mapped to their implementation, with deliberate platform differences
- [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md) — zero-dependency rules, formatting, security/undo invariants, test matrix and PR checklist
- [TESTING.md](TESTING.md) — physical iPad and Apple Pencil 2 walkthrough

`tests/docs.test.mjs` runs in CI and fails if a source file is missing from the architecture map, a canonical/legacy tool is missing from the parity matrix, `tsconfig.json` loses `strict: true`/`checkJs: true`, or `WebEngine/src/` gains a `@ts-ignore`/`@ts-nocheck` suppression.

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

Select the **PaperPad** scheme in Xcode, pick an iPad Simulator or your connected iPad, and press `⌘R`.

To run only the zero-dependency web engine in a desktop browser:

```bash
python3 -m http.server 8080 --directory WebEngine
# open http://localhost:8080
```

## Tests

CI runs lint, strict type checks, unit tests, browser suites and Swift tests on every push and pull request (Node 22 on Ubuntu and Swift on `macos-26`). The app runtime stays zero-dependency; `typescript` is a dev-only dependency used for strict JSDoc/type checking (`strict: true` + `checkJs`, zero `@ts-ignore`/`@ts-nocheck` suppressions) and never ships with the app. The suite covers 137 Node tests across six suites, 135 headless Chrome flows across four suites and 9 Swift test groups.

```bash
# Install the dev-only TypeScript compiler (used by typecheck, not by the app)
npm ci --ignore-scripts

# Lint/format: recursive JS/MJS syntax, shell syntax, .editorconfig hygiene and MCP type drift
npm run lint

# Strict dev-only typecheck of JSDoc-annotated JS and generated MCP types
npm run typecheck
npm run types:mcp:check
npm run types:mcp          # regenerate WebEngine/src/mcp/types.d.ts after schema changes

# Node unit suites + docs guard (137 tests: engine, shaders, mcp-parity, roadmap-core, roadmap-effects, docs)
npm run test:unit
npm run test:docs          # docs guard only (7 tests)

# End-to-end save, rename, agent-edit, shader, and SVG flows in headless Chrome (39 flows)
node --test tests/project-flow.test.mjs

# Inspector, tokens, paste, shortcuts, gestures, and code export in headless Chrome (26 flows)
node --test tests/editor-flow.test.mjs

# Every MCP tool family and the parity inspector controls in headless Chrome (48 flows)
node --test tests/parity-e2e.test.mjs

# Grid, pen, particles, adjustments, tokens, UI kit, icons, Remix, and Projects Home in headless Chrome (22 flows)
node --test tests/roadmap-e2e.test.mjs

# Native ProjectStore and live LocalMCPServer HTTP/1.1 tests (macOS, 9 test groups)
swiftc -parse-as-library Sources/Storage/*.swift Sources/MCP/*.swift tests/swift-tests.swift -o /tmp/paperpad-swift-tests
/tmp/paperpad-swift-tests
```

For a step-by-step physical iPad and Apple Pencil 2 walkthrough, see [TESTING.md](TESTING.md).

## Credits

- **Inspiration:** [Paper](https://paper.design) by Stephen Haney, Vlad Moroz, and the Paper team. The four-column workspace, HTML/CSS-native canvas, shader aesthetic, and MCP workflow are inspired by their product.
- **Author:** Built by [Pratik Rai](https://github.com/PratikRai0101) as an independent iPadOS engineering study.

## License

Available under the [MIT License](LICENSE).
