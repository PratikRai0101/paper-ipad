# Paper for iPad (`PaperPad`)

A native iPadOS 120Hz hybrid prototype of **Paper** (`paper.design`) engineered for **iPad Pro 12.9" (M2) + Apple Pencil 2** (with conditional iOS 17.5+ Apple Pencil Pro Squeeze support).

## Architecture

- **Plane 1 — Zero-Dependency `WebEngine/` (`WKWebView` via `paper-app://` custom scheme):**
  - 1:1 4-column Paper Desktop layout (Light `#EEEEEE` / Dark `#282828`), real HTML/CSS Flexbox DOM artboards, Component Props & Slots, Theme CSS tokens, and live JSX / Tailwind / `.html` / CSS export.
  - Zero-dependency **WebGL2 (GLSL 300 es)** Paper shaders (`fluted-glass`, `liquid-metal`, `mesh-gradient`, `halftone-dither`) steered live by Pencil 2 azimuth & tilt.
- **Plane 2 — Native 120Hz Metal Overlay (`CADisplayLink` locked 80–120Hz):**
  - Bypasses iPadOS `WKWebView`’s 60Hz `requestAnimationFrame` cap for latency-critical visuals: 240Hz coalesced + predicted Pencil ink, M2 3D `zOffset` Hover reticle, Azimuth light ray, and Force-to-Drill pressure ring.
- **Plane 3 — Native Hardware Bridge & On-Device MCP Server:**
  - `UIHoverGestureRecognizer` (`zOffset` 0–12mm, altitude, azimuth), `UIPencilInteraction` Double-Tap (+ iOS 17.5+ Squeeze), palm-rejected 2/3-finger Undo/Redo, ~8ms procedural `AVAudioEngine` micro-clicks, and embedded `NWListener` local MCP endpoint on port `4318`.

## Generate & Run

```bash
xcodegen generate
open PaperPad.xcodeproj
```

Stream a live HTML artboard from your Mac directly onto your iPad over local Wi-Fi:

```bash
./scripts/test-mcp-push.sh <IPAD_LAN_IP>
```
