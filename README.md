# Paper for iPad (`PaperPad`)

An independent, unofficial iPadOS prototype exploring what **Paper** ([paper.design](https://paper.design)) could feel like natively on **iPad Pro 12.9" (M2) + Apple Pencil 2** (with conditional iPadOS 17.5+ Apple Pencil Pro Squeeze & `UICanvasFeedbackGenerator` support).

**Live Browser Preview (zero-dependency `WebEngine/` + Desktop Pencil 2 Simulator):**
👉 **[https://pratikrai0101.github.io/paper-ipad/](https://pratikrai0101.github.io/paper-ipad/)**

---

## Screenshots

### 1:1 Paper Desktop 4-Column Layout on iPadOS (Light Mode)
Real HTML/CSS Flexbox artboards, Component Props & Slots (`PlantCard`), OKLCH Selection Colors, Responsive Breakpoint Reflow (`Desktop | Tablet | Mobile`), and live WebGL2 shaders running offline via `paper-app://`.

![Paper for iPad — Light Mode Editor](docs/screenshots/editor-light.png)

### 8 Live Zero-Dependency WebGL2 Shaders (Dark Mode — Shader Kit)
`FlutedGlass`, `LiquidMetal`, `MeshGradient`, `HalftoneDither`, `GrainGradient`, `HalftoneCMYK`, `GodRays`, and `PaperTexture` written in raw GLSL 300 es — steered live by Apple Pencil 2 altitude tilt & azimuth rotation with custom speed, color tint controls, and offscreen viewport culling.

![Paper for iPad — Dark Mode 8-Shader Kit](docs/screenshots/shader-kit-dark.png)

### Authenticated On-Device Paper MCP (Streamable HTTP · JSON-RPC 2.0)
An embedded Swift `Network.framework` (`NWListener`) server runs directly on port `4318` on the iPad with per-session Bearer token authentication, Host/Origin DNS-rebinding checks, and DOM HTML sanitization. Coding agents (**Claude Code, Cursor, T3 Code, Codex, OpenCode, Pi, Windsurf, Zed**) connect over local Wi-Fi to inspect what your Pencil is selecting/hovering (`paper_get_selection`) and stream live HTML, styles, or shaders directly onto the canvas.

![Paper for iPad — Universal MCP Streamable HTTP](docs/screenshots/universal-mcp.png)

---

## Why Three-Plane Architecture?

On iPadOS, `WKWebView` caps `requestAnimationFrame` at 60Hz and does not expose full 240Hz coalesced/predicted Apple Pencil ink, 3D electromagnetic hover depth (`zOffset`), or stationary `UITouch.force` updates cleanly to JavaScript.

`PaperPad` separates responsibilities across **three planes** so the canvas stays **100% real HTML/CSS + WebGL2** while Pencil feedback runs at **locked 120Hz ProMotion**:

```
┌──────────────────────────────────────────────────────────────────────┐
│  Plane 3 — Native iPadOS Hardware & Local MCP (Swift)                │
│  • UIHoverGestureRecognizer (zOffset 0–12mm, altitude, azimuth)      │
│  • PassivePencilForceObserver (240Hz UITouch.force, zero blocking)   │
│  • UIPencilInteraction (Pencil 2 Double-Tap + iPadOS 17.5+ Squeeze)  │
│  • Coalesced 2-finger Pan/Pinch & palm-rejected 2/3-finger Undo/Redo │
│  • Conditional iPadOS 17.5+ UICanvasFeedbackGenerator (Pencil Pro /  │
│    M4 Magic Keyboard haptics) + optional native iOS picker detents   │
│  • Embedded NWListener MCP Server (:4318, Bearer auth + Host guard)  │
│  • Plain .html persistence + WKWebView canvas thumbnails on disk     │
├──────────────────────────────────────────────────────────────────────┤
│  Plane 2 — 120Hz ProMotion Metal Overlay (MTKView + CADisplayLink)   │
│  • preferredFramesPerSecond = 120 & CAFrameRateRange(80..120Hz)      │
│  • Dynamic MTLBuffer (zero 4KB cap) for 240Hz coalesced + predicted  │
│    Pencil ink ribbons & 120Hz Force-to-Drill pressure halo           │
├──────────────────────────────────────────────────────────────────────┤
│  Plane 1 — Zero-Dependency WebEngine (WKWebView via paper-app://)    │
│  • Pure HTML/CSS Flexbox DOM + CSS @container responsive reflow      │
│  • 8 raw GLSL 300 es WebGL2 shaders (circular lerp + viewport cull)  │
│  • Geometric Sketch-to-DOM classifier (boxes, flex splits, circles,  │
│    pills, text squiggles, cell-nested drops)                         │
│  • Live JSX + Tailwind / Source .html / Raw CSS / MCP code drawer    │
└──────────────────────────────────────────────────────────────────────┘
```

---

## Apple Pencil 2 & Bimanual iPad Interactions

- **3D Z-Depth Hover ("CSS X-Ray"):** Hovering Apple Pencil 2 between 2–12mm smoothly reveals element outlines, Flexbox padding/gap bands, and OKLCH color readouts before glass contact.
- **Azimuth + Tilt Shader Steering:** Select the Shader tool and tilt/twist Apple Pencil 2 above any WebGL2 shader for continuous 360° optical refraction and rib-density control (with optional 45° magnetic notches when **Lock** is toggled on the thumb rail).
- **Mid-Air Double-Tap Radial Wheel:** Double-tap Pencil 2 to open a modal customizable 6-slot Radial Wheel (`Select`, `Sketch`, `Shader`, `Undo`, `Redo`, `MCP` — customizable across 11 actions). Sweep over a slice to highlight the wedge and either tap glass or double-tap mid-air to switch without touching the screen.
- **Force-to-Drill & Modal Layer Stack:** Press firmer with Apple Pencil 2 (240Hz passive `UITouch.force` observer) or hold still (~460ms) on any nested stack to peel through `Artboard → Container → Row → Leaf`; selected inner layers stay sticky inside their bounding box and include a floating **`✥ Move`** grip.
- **Geometric Sketch-to-DOM:** Draw boxes (Flex artboards/cards), vertical/horizontal slashes (2→3→4-column/row Flexbox splits), circles (avatars), wavy squiggles (text), or wide closed pills (buttons) directly into artboards or flex columns.
- **Native iPadOS Integrations:** `PHPickerViewController` photo import, sanitized `UIPasteboard` HTML/SVG/text paste, frameless selected-artboard PNG & `.html` Share Sheet (`UIActivityViewController`), and multi-project persistence in Apple Files (`Documents/PaperProjects/`).

---

## Connect Coding Agents (Authenticated Local Paper MCP)

Once running on your iPad (or Simulator), tap **`MCP live`** (bottom-left) to view your LAN endpoint and per-session Bearer token:

```
URL:   http://<YOUR_IPAD_LAN_IP>:4318/mcp
Auth:  Authorization: Bearer <SESSION_TOKEN>
```

**Claude Code / Cursor / Windsurf / Pi (`mcpServers` schema):**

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

*(For clients with a different config schema such as OpenCode, place the same `type`, `url`, and `headers` block under the client's top-level `"mcp"` key.)*

Exposed MCP JSON-RPC 2.0 tools:
- `paper_get_tree` — returns the live DOM hierarchy, tags, dimensions, component flags, and active shaders.
- `paper_get_selection` — returns the exact node currently selected, force-drilled, or hovered by Apple Pencil 2, including computed CSS styles and live 3D hover telemetry (`zMm`, `tiltDeg`, `azimuthDeg`).
- `paper_write_html` — streams a sanitized HTML/CSS artboard directly onto the iPad canvas (`<script>`, embeds, inline `on*` handlers, and `javascript:` URLs are stripped before insertion).
- `paper_update_styles` — mutates live CSS properties on any node by `nodeId`.
- `paper_apply_shader` — attaches any of the 8 WebGL2 shaders with custom angle/tilt live on the iPad.

Or test from any terminal with the bundled script:

```bash
./scripts/test-mcp-push.sh http://<YOUR_IPAD_LAN_IP>:4318/mcp <SESSION_TOKEN>
```

---

## Build & Run Locally

Requires Xcode 16+ and [XcodeGen](https://github.com/yonaskolb/XcodeGen) (`PaperPad.xcodeproj` is generated from `project.yml` and intentionally excluded via `.gitignore`):

```bash
xcodegen generate
open PaperPad.xcodeproj
```

Or run the standalone zero-dependency web engine directly in any browser:

```bash
python3 -m http.server 8080 --directory WebEngine
# open http://localhost:8080
```

---

## Credits & Disclaimer

- **Design & Product Inspiration:** [Paper](https://paper.design) by Stephen Haney, Vlad Moroz, and the Paper team — the 4-column layout, HTML/CSS-native canvas philosophy, Paper Shaders aesthetic, and Paper MCP workflow are directly inspired by their work.
- **Unofficial Prototype:** This repository is an independent engineering exploration built by [Pratik Rai](https://github.com/PratikRai0101) to study 120Hz ProMotion Metal overlays, Apple Pencil 2 hover/tilt ergonomics, and on-device MCP on iPadOS. It is not affiliated with, endorsed by, or an official product of Paper.
- **License:** [MIT](LICENSE)
