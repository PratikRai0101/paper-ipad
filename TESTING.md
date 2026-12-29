# Paper for iPad — Manual Testing Guide

A plain-English walkthrough for testing every feature on your **iPad Pro 12.9" (M2) + Apple Pencil 2** (no prior Paper Desktop experience needed).

---

## 1. Navigation & Viewport (Works in Every Tool Mode)
- **Two-finger drag:** Pan smoothly across the infinite canvas without switching tools.
- **Two-finger pinch:** Zoom smoothly in/out around your fingers.
- **Auto-Fit Zoom:** Tap the zoom percentage (e.g. `72%`) at the top-right of the Right Inspector to re-center and fit all artboards cleanly on screen.
- **Two-finger tap / Three-finger tap:** Undo / Redo.
- **Focus Canvas Mode:** Tap the **sidebar-split icon** at the top-right of the Left Panel to slide both sidebars away for full-screen sketching; tap the floating **Panels** pill top-right to bring them back.
- **Light Theme:** The app always runs in Paper Light (`#EEEEEE` canvas). Theme choice is not stored per project or remembered from previously opened projects.

## 2. Hover Tooltips & Clean CSS X-Ray
- Select the top **Arrow icon** on the vertical rail.
- **Tool Rail Tooltips:** Hover your Apple Pencil 2 over any icon on the vertical rail or floating bar -> crisp plain-English iPad tooltips appear (no desktop shortcut clutter).
- **3D Z-Depth CSS X-Ray:** Hover your Pencil 2 from ~10mm down toward ~2mm over any card (`Barley` or `PlantCard`) -> dashed blue outline, padding tint, `gap`, and `oklch(...)` token pills fade in before glass contact, with **no floating circle** and **no tap stutter**.
- **Selection Behavior:** Tapping an element locks a solid blue (or magenta for Components) selection box with 4 corner handles so you can edit it in the Right Inspector. Tap empty grey canvas to deselect and reveal the **Page background color** + **Connect your agent (MCP)** inspector.

## 3. Direct Manipulation, Smart Snap Guides & All Creation Tools
- **Smart Magnetic Alignment Guides:** Drag any artboard by its title or background near another artboard’s edge or center -> it magnetically snaps with a subtle micro-audio click and shows crisp magenta alignment hairlines.
- **Floating Touch Action Bar (`↑`, `↓`, `Dup`, `Delete`):** Whenever any element or artboard is selected, a compact bar appears right above the selection box so you can reorder Flexbox children (`↑` / `↓`), duplicate, or delete without needing a keyboard. You can also tap `↑` / `↓` directly on the selected row in the Left **Layers** panel.
- **Corner Resize:** Select any card or frame -> drag any of the **4 white corner handles** to resize live. Turn on **Lock** on the floating modifier bar to preserve aspect ratio while resizing.
- **Artboard Tool** *(4th icon down — dashed corners)*: Drag on empty grey canvas to draw a new Paper Artboard.
- **Frame Tool** *(5th icon down — square)*: Drag inside an artboard (or on empty canvas) to insert a nested Flexbox container.
- **Text Tool (`Aa`) & Inline Editing:** Tap anywhere with the `Aa` tool to place a text layer and type immediately—or **double-tap any existing text** (like `"Writing that feels like thinking."`) in Select mode to edit it directly on the canvas.
- **Comment Tool** *(speech bubble with `+`)*: Tap on any card to drop a numbered **Comment Pin**. Type a note (e.g., *"fluted glass and dark card"*) and tap **Apply** to execute it live on that card.
- **Import Photo Tool** *(landscape photo icon)*: Opens iPadOS’s native Photo Library picker (`PHPicker`) and drops the chosen photo directly into your selected artboard (or as a new Photo Frame).
- **Paste HTML / SVG Tool** *(clipboard icon)*: Copies any `<svg>`, HTML snippet, or text from your iPad clipboard directly onto the canvas as editable layers.
- **Duplicate (`Dup`) & Draggable Modifier Bar:** Grab the **6-dot grip** at the top of the floating `Lock / Dup / MCP / Wheel / Undo / Redo` bar to move it anywhere on screen. Tap **Dup** to clone the selected element or artboard.

## 4. Paper Shaders (32 Zero-Dep WebGL2 Shaders) + Pencil 2 Tilt & Azimuth
- **Shader Kit Gallery (Page 2):** In the Left Panel under **Pages**, tap **`Shader Kit`** to open a live gallery of all **32 zero-dependency WebGL2 shaders** (the 30 of Paper Desktop, plus `HalftoneDither` and `ParticleSystem`):
  1. `FlutedGlass` · 2. `LiquidMetal` · 3. `MeshGradient` · 4. `HalftoneDither`
  5. `GrainGradient` · 6. `HalftoneCMYK` · 7. `GodRays` · 8. `PaperTexture`
  9. `DotOrbit` · 10. `DotGrid` · 11. `Warp` · 12. `Spiral`
  13. `Water` · 14. `PerlinNoise` · 15. `Voronoi` · 16. `NeuroNoise`
  17. `Metaballs` · 18. `ImageDithering` · 19. `HalftoneDots` · 20. `LensDistortion`
  21. `Heatmap` · 22. `GemSmoke` · 23. `StaticMeshGradient` · 24. `StaticRadialGradient`
  25. `Dithering` · 26. `Swirl` · 27. `Waves` · 28. `SimplexNoise`
  29. `PulsingBorder` · 30. `ColorPanels` · 31. `SmokeRing` · 32. `ParticleSystem`
- **Steer with Apple Pencil 2:**
  1. Tap the **3D Cube icon** (*Paper Shaders — Hover & Tilt Pencil*) on the vertical tool rail.
  2. Hold your Apple Pencil 2 tip ~5mm above any shader card (hovering):
     - **Rotate the back end of the Pencil like a compass dial (Azimuth):** rotates glass ribs, light rays, and CMYK halftone screens live.
     - **Tilt the Pencil flatter vs. upright (Altitude):** scrubs optical refraction, grain intensity, and dot size live.
  3. You can also **drag directly across any shader card** in Shader mode, or switch shader types in the Right Inspector under **Fill → Shader**.

## 5. Right Inspector Parity (Typography, Component Props, Shadow, Blur, Tokens)
- **Typography:** Tap any text layer (e.g., `Barley` heading) -> the **Typography** section automatically appears in the Right Inspector (SF Pro / New York Serif / SF Mono, Weight, Size, Tracking, Text Color, Left/Center/Right alignment).
- **Component Props:** Tap **`PlantCard`** (`Tomato`, magenta outline) -> edit **Name**, **Latin name**, or **Compact (`Off / On`)** in the Right Inspector and watch the live component update instantly.
- **Theme Tokens & Fill Token Dropdown:** Switch the Left Panel to **Theme** -> tap **`+`** to add new Color/Radius/Spacing tokens. On any selected box, tap the **`⊞`** icon in **Fill** to apply a color token from the dropdown.
- **Shadow & Blur:** Adjust **Shadow (`None / Soft / Deep`)** and the **Blur** slider under the Shadow/Filters section.
- **Code Drawer:** Tap the **`</>`** icon at the bottom of the vertical tool rail to inspect and copy live **JSX + Tailwind**, **Source `.html`**, **Raw CSS**, or **Paper MCP JSON**.
- **Copy link:** Copies a `paper://open/<project>?page=<id>&node=<id>` link. Opening it on the iPad restores that project, switches to the page, selects the layer, and centers it. In the browser preview the same target is read from the URL query string.
- **Token names:** Default and user-created tokens use real CSS custom property names (`--color-primary`, `--radius-card`), and legacy `--tok-*` tokens from older projects still load and resolve.

## 6. Smarter Sketch-to-DOM & Quick Tool Wheel
- Tap the **Pen Nib icon** (*Sketch — Draw Boxes & Splits*) on the vertical rail:
  - **Box on empty canvas** -> snaps into a real white Flexbox Artboard.
  - **Box drawn inside an existing card** -> auto-nests a crisp **Nested Flex Card** inside that artboard.
  - **Straight vertical/horizontal slash** inside a card -> splits into 2 Flexbox columns or rows.
  - **Small flat horizontal oval** inside a card -> inserts a crisp `Continue →` Button pill.
  - **Small closed circle** inside a card -> drops in a circular **Avatar** badge.
  - **Wavy horizontal squiggle** inside a card -> drops in a real **Text Paragraph** block.
- Tap **Wheel** on the floating bar (or **Double-Tap** the flat side of Apple Pencil 2 once enabled in *iPadOS Settings → Apple Pencil → Double Tap*) to pop the spring Radial Tool Wheel.

- **Second slash across a split** -> turns the 2 columns or rows into a CSS Grid. Keep crossing it to add tracks, up to 4 each way.

## 7. Layout, Pen, Adjustments & Libraries
- **CSS Grid:** Select a frame -> **Layout → Children → Grid**. Set columns, rows (`auto` or 1–12) and both gaps. Select a layer inside it to set how many columns and rows it spans.
- **Pen:** Tap the **Pen icon** on the tool rail (or press `P`).
  - Tap to place anchors, drag to pull out curve handles. Tap the first anchor to close the path, or tap **Done** (`Enter`) to leave it open. **Cancel** (`Escape`) drops it.
  - Tap an existing path with the Pen to edit it: drag anchors and handles, tap a segment to add an anchor.
  - Select a drawn path with the Arrow to change its stroke, width, fill and whether it is closed.
- **Particles:** Apply `ParticleSystem` to a layer, then hover the Pencil or drag a finger over it -> the particles gather around the tip and drift back when you leave.
- **Adjustments:** Under **Shadow**, tap a preset or move a slider. One drag is one undo step. **None** resets everything.
- **Derived tokens:** In **Theme**, type `color-mix(in srgb, var(--color-primary) 40%, white)` as a color value -> the swatch shows the result. **Ramp** adds shades 50–950 and keeps any that already exist.
- **UI Kit and Icons:** In **Components**, switch from **Local** to insert a component or an icon. An icon goes into the selected frame, or into a new one.
- **Remix:** Select an artboard or frame -> tap **Remix** on the floating bar -> three restyled copies appear to its right. One undo removes all three.
- **Projects Home:** Make a folder with **+ Folder**, then use the row under each project to move, tag or archive it. Search finds project names, tags and words inside the designs. Restore archived projects from **Archive**.

## 8. Auto-Save & Apple Files Persistence
- Every edit auto-saves after ~450ms to `Documents/PaperProjects/<ProjectName>/` as both `index.html` (plain HTML you can inspect in the **Apple Files** app under *On My iPad → Paper*) and `project.paper.json`.
- Rename a project and tap **Home** straight away: there must be one project, under the new name, with your edits.
- Agent edits made while you are on **Projects Home** are saved to the project you last had open. If no project is open, the agent is told so instead of losing the edit.
- A project copied in Apple Files opens and saves under its own folder name. A damaged project shows a message and its files are left unchanged.
- Force-quit and reopen Paper — your artboards, edits, pages, and theme automatically restore where you left off.

## 9. Live Mac-to-iPad Paper MCP Streaming (Any MCP Agent)
1. Tap **`MCP live`** in the bottom-left footer of Paper on your iPad to view your iPad’s LAN Streamable HTTP endpoint (`http://<YOUR_IPAD_IP>:4318/mcp`) and per-session **Bearer token** (`paper_...`).
2. **Quick terminal smoke test from your Mac:**
   ```bash
   ./scripts/test-mcp-push.sh <YOUR_IPAD_IP> <SESSION_TOKEN>
   ```
3. **Connect directly via Streamable HTTP (Claude Code, Cursor, T3 Code, Pi, Windsurf, Codex):**
   Tap **`Copy JSON`** in the `MCP live` popover (includes the `Authorization: Bearer <SESSION_TOKEN>` header).
4. **Optional stdio bridge (for stdio-only MCP clients):**
   ```bash
   PAPER_MCP_TOKEN=<SESSION_TOKEN> claude mcp add paper-ipad -- node "$(pwd)/scripts/paper-ipad-mcp.mjs" <YOUR_IPAD_IP> <SESSION_TOKEN>
   ```
   Your agent can then call `paper_get_tree`, `paper_get_selection`, `paper_write_html`, `paper_update_styles`, and `paper_apply_shader` live against your iPad canvas over Wi-Fi.
5. **Try the Paper Desktop tools:** the 49 tools of Paper Desktop `0.5.20` take the same arguments here (MCP protocol `2025-11-25`). Ask your agent to:
   - call `get_basic_info`, then `create_artboard` with `{ "name": "Hero", "styles": { "width": "400px", "height": "300px" } }`
   - fill it with `write_jsx`, passing the new id as `targetNodeId` and `"mode": "insert-children"`
   - call `update_styles` with `{ "updates": [{ "nodeId": "x" }] }`, which must be refused with an error that names the wrong argument
   - tap **Undo** after each edit: one tap takes back one call

## 10. Automated Tests (also run in CI on every push)
```bash
# Unit tests
node --test tests/engine.test.mjs         # 9 tests: Export and sanitizing helpers
node --test tests/shaders.test.mjs        # 14 tests: Shader catalog and engine
node --test tests/mcp-parity.test.mjs     # 47 tests: JSX parser, document model, guides and MCP tool registry
node --test tests/roadmap-core.test.mjs   # 20 tests: Bézier paths, icons and UI kit
node --test tests/roadmap-effects.test.mjs # 20 tests: Particles, filters, Remix themes and derived tokens

# Headless Chrome
node --test tests/project-flow.test.mjs   # 39 tests: Save, rename, Home, agent edits, shader steering and SVG pasting
node --test tests/editor-flow.test.mjs    # 26 tests: Inspector, tokens, paste, shortcuts, gestures and code export
node --test tests/parity-e2e.test.mjs     # 48 tests: MCP tools on the live canvas, components, comments and exports
node --test tests/roadmap-e2e.test.mjs    # 13 tests: Grid, pen, particles, adjustments, tokens, UI kit, icons, Remix and Home

# Native code (macOS)
swiftc -parse-as-library Sources/Storage/ProjectStore.swift Sources/MCP/LocalMCPServer.swift tests/swift-tests.swift -o /tmp/paperpad-swift-tests && /tmp/paperpad-swift-tests
```
The Chrome tests need Node 22+ and Google Chrome (or `CHROME_PATH`), and nothing from npm. Real Pencil hover and tilt still need a check on the iPad.
