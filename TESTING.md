# Paper for iPad - Manual Testing Guide

Walkthrough for testing Paper for iPad on an iPad Pro 12.9" (M2) with Apple Pencil 2.

## 1. Navigation and viewport
- **Two-finger drag:** Pan across the canvas in any tool mode.
- **Two-finger pinch:** Zoom around your fingers.
- **Auto-fit zoom:** Tap the zoom percentage (for example `72%`) in the top-right of the right inspector to fit all artboards on screen.
- **Two-finger tap / three-finger tap:** Undo / redo.
- **Focus mode:** Tap the sidebar-split icon at the top-right of the left panel to hide both sidebars. Tap **Panels** in the top-right to restore them.
- **Light theme:** The app stays in Paper Light (`#EEEEEE` canvas) regardless of older saved projects.

## 2. Hover tooltips and CSS X-Ray
- Select the **Arrow** tool on the vertical rail.
- **Tooltips:** Hover Apple Pencil 2 over any rail or floating-bar button to see its label.
- **3D Z-depth X-Ray:** Hover Pencil 2 from 10mm down to 2mm over any card (`Barley` or `PlantCard`). Dashed outlines, padding tint, `gap`, and `oklch(...)` pills fade in before glass contact.
- **Selection:** Tap an element to lock a blue (or magenta for components) selection box with corner resize handles. Tap empty canvas to deselect and show Page background color and **Connect your agent**.

## 3. Direct manipulation, snap guides, and creation tools
- **Snap guides:** Drag an artboard near another artboard's edge or center. It snaps with a tick and magenta alignment lines.
- **Selection bar (`↑`, `↓`, `Dup`, `Remix`, `Delete`):** Appears above the selected layer to reorder Flexbox children, duplicate, remix, or delete without a keyboard. You can also tap `↑` / `↓` on the selected row in the Layers panel.
- **Corner resize:** Drag any corner handle to resize. Turn on **Lock** on the floating modifier bar to keep aspect ratio.
- **Artboard tool** (4th icon down): Drag on empty canvas to draw a new artboard.
- **Frame tool** (5th icon down): Drag inside an artboard or on empty canvas to add a nested Flexbox container.
- **Text tool (`Aa`) and inline editing:** Tap with `Aa` to place text and type, or double-tap any existing text in Select mode to edit in place.
- **Comment tool** (speech bubble with `+`): Tap any card to drop a numbered pin. Type a note (for example `fluted glass and dark card`) and tap **Apply**.
- **Import photo** (landscape icon): Opens the system photo picker (`PHPicker`) and inserts the photo into the selected artboard or a new frame.
- **Paste HTML / SVG** (clipboard icon): Pastes `<svg>`, HTML, or text from the clipboard as editable layers.
- **Duplicate and movable modifier bar:** Drag the 6-dot grip at the top of the `Lock / Dup / MCP / Wheel / Undo / Redo` bar to reposition it. Tap **Dup** to clone the selection.

## 4. Paper shaders (32 WebGL2 shaders) and Pencil 2 tilt
- **Shader Kit gallery (Page 2):** Under **Pages** in the left panel, tap **Shader Kit** to open all 32 WebGL2 shaders (the 30 Paper Desktop shaders, plus `HalftoneDither` and `ParticleSystem`):
  1. `FlutedGlass` · 2. `LiquidMetal` · 3. `MeshGradient` · 4. `HalftoneDither`
  5. `GrainGradient` · 6. `HalftoneCMYK` · 7. `GodRays` · 8. `PaperTexture`
  9. `DotOrbit` · 10. `DotGrid` · 11. `Warp` · 12. `Spiral`
  13. `Water` · 14. `PerlinNoise` · 15. `Voronoi` · 16. `NeuroNoise`
  17. `Metaballs` · 18. `ImageDithering` · 19. `HalftoneDots` · 20. `LensDistortion`
  21. `Heatmap` · 22. `GemSmoke` · 23. `StaticMeshGradient` · 24. `StaticRadialGradient`
  25. `Dithering` · 26. `Swirl` · 27. `Waves` · 28. `SimplexNoise`
  29. `PulsingBorder` · 30. `ColorPanels` · 31. `SmokeRing` · 32. `ParticleSystem`
- **Steer with Apple Pencil 2:**
  1. Tap the 3D cube icon (**Shaders**) on the vertical rail.
  2. Hover Pencil 2 about 5mm above a shader card. Rotating the Pencil barrel (azimuth) turns glass ribs, rays, and halftone angles; tilting it flatter or upright (altitude) scrubs refraction, grain, and dot size.
  3. You can also drag across any shader card in Shader mode, or switch shader types under **Fill → Shader**.

## 5. Right inspector (typography, props, shadow, blur, tokens)
- **Typography:** Tap any text layer (such as the `Barley` heading) to show font family (SF Pro, New York Serif, SF Mono), weight, size, tracking, color, and alignment.
- **Component props:** Tap `PlantCard` (`Tomato`, magenta outline) and edit **Name**, **Latin name**, or **Compact** (`Off / On`).
- **Theme tokens and fill dropdown:** Open **Theme** in the left panel and tap `+` to add color, radius, or spacing tokens. On any selected box, tap `⊞` in **Fill** to apply a color token.
- **Shadow and blur:** Change **Shadow** (`None / Soft / Deep`) and the **Blur** slider under Shadow.
- **Code drawer:** Tap `</>` at the bottom of the tool rail to inspect or copy JSX + Tailwind, source `.html`, raw CSS, or Paper MCP JSON.
- **Copy link:** Copies `paper://open/<project>?page=<id>&node=<id>`. Opening it on iPad restores that project, switches to the page, selects the layer, and centers it. In the web preview the same target loads from the URL query string.
- **Token names:** Default and new tokens use CSS custom property names (`--color-primary`, `--radius-card`). Legacy `--tok-*` tokens from older projects still load and resolve.

## 6. Sketch-to-DOM and radial tool wheel
- Tap the **Sketch** tool (`K`) on the vertical rail:
  - Box on empty canvas turns into a white Flexbox artboard.
  - Box inside an existing card nests a Flex card inside it.
  - Vertical or horizontal slash inside a card splits it into 2 Flexbox columns or rows.
  - Crossing a split with a perpendicular slash converts it into a CSS Grid (keep crossing to add tracks, up to 4 each way).
  - Small horizontal oval inside a card inserts a `Continue →` button.
  - Small circle inside a card inserts an avatar badge.
  - Wavy horizontal line inside a card inserts a text paragraph.
- Tap **Wheel** on the floating bar (or double-tap Apple Pencil 2 once enabled in iPadOS Settings → Apple Pencil → Double Tap) to open the 6-slot radial wheel.

## 7. Layout, pen, adjustments, and libraries
- **CSS Grid:** Select a frame, open **Layout → Children → Grid**, and set columns, rows (`auto` or 1–12), and gaps. Select a child layer to set its column and row span.
- **Pen (`P`):** Tap to place anchors, drag to pull curve handles. Tap the first anchor to close the path, **Done** (`Enter`) to leave it open, or **Cancel** (`Escape`) to discard it. Tap an existing path to drag anchors and handles or click a segment to insert an anchor. Select the finished path with the Arrow tool to edit stroke, width, fill, and closed state.
- **Particles:** Apply `ParticleSystem` to a layer and hover Pencil 2 or drag a finger across it. Particles gather around the tip and drift back when you leave.
- **Adjustments:** Under **Shadow**, pick a preset or drag a slider. Each drag is one undo step; **None** resets all adjustments.
- **Derived tokens:** In **Theme**, enter `color-mix(in srgb, var(--color-primary) 40%, white)` as a color value to preview the computed swatch. Tap **Ramp** on a color token to generate shades 50–950 without overwriting existing shades.
- **UI Kit and Icons:** In **Components**, switch from **Local** to **UI Kit** or **Icons**. Clicking an icon drops it into the selected frame or a new frame.
- **Remix:** Select an artboard or frame and tap **Remix** on the floating bar to place three restyled copies to its right in one undo step.
- **Projects Home:** Create folders with **+ Folder**, then move, tag, or archive projects from each card. Search matches project names, tags, and text inside designs. Restore archived projects from **Archive**.

## 8. Auto-save and Apple Files
- Edits auto-save after ~450ms to `Documents/PaperProjects/<ProjectName>/` as `index.html` (visible in Apple Files under On My iPad → Paper) and `project.paper.json`.
- Rename a project and tap **Home** right away: one project should appear under the new name with your edits.
- Agent edits made while on Projects Home save to the last open project. With no project open, the agent gets an error instead of dropping the edit.
- A project copied in Apple Files opens and saves under its own folder name. A damaged project shows an error and leaves its files untouched.
- Force-quit and reopen Paper. Your artboards, edits, and pages restore where you left off.

## 9. Mac-to-iPad Paper MCP
1. Tap **MCP live** in the bottom-left footer on iPad to view the LAN endpoint (`http://<YOUR_IPAD_IP>:4318/mcp`) and per-session Bearer token (`paper_...`).
2. Run the smoke test from your Mac:
   ```bash
   ./scripts/test-mcp-push.sh <YOUR_IPAD_IP> <SESSION_TOKEN>
   ```
3. For Claude Code, Cursor, T3 Code, Pi, Windsurf, or Codex, tap **Copy Config** in the MCP popover (includes the `Authorization: Bearer <SESSION_TOKEN>` header).
4. For stdio-only MCP clients:
   ```bash
   PAPER_MCP_TOKEN=<SESSION_TOKEN> claude mcp add paper-ipad -- node "$(pwd)/scripts/paper-ipad-mcp.mjs" <YOUR_IPAD_IP> <SESSION_TOKEN>
   ```
5. Test the 49 Paper Desktop `0.5.20` tools (MCP protocol `2025-11-25`) by asking your agent to:
   - call `get_basic_info`, then `create_artboard` with `{ "name": "Hero", "styles": { "width": "400px", "height": "300px" } }`
   - fill it with `write_jsx`, passing the new id as `targetNodeId` and `"mode": "insert-children"`
   - call `update_styles` with `{ "updates": [{ "nodeId": "x" }] }`, which must fail and name the bad argument
   - tap **Undo** after each edit to verify one call is one undo step

## 10. Automated tests (run in CI on every push)

CI runs 137 Node tests across six suites, 135 headless Chrome flows across four suites and 9 Swift test groups.

```bash
# Install dev-only tooling (TypeScript for typecheck; the app runtime stays zero-dependency)
npm ci --ignore-scripts

# Static checks
npm run lint              # recursive JS/MJS + shell syntax, .editorconfig hygiene, MCP type drift
npm run typecheck         # strict dev-only tsc over JSDoc-checked WebEngine JS + generated types
npm run types:mcp:check   # verify generated WebEngine/src/mcp/types.d.ts is current
npm run types:mcp         # regenerate WebEngine/src/mcp/types.d.ts after MCP schema changes

# Unit + docs guard suites (137 tests total)
npm run test:unit         # engine (15), shaders (13), mcp-parity (55), roadmap-core (20), roadmap-effects (27), docs (7)
npm run test:docs         # docs guard only (7 tests)

# Headless Chrome end-to-end (135 flows total)
node --test tests/project-flow.test.mjs    # 39 flows: save, rename, Home, agent edits, shaders, SVG paste
node --test tests/editor-flow.test.mjs     # 26 flows: inspector, tokens, paste, shortcuts, gestures, export
node --test tests/parity-e2e.test.mjs      # 48 flows: MCP tools, components, comments, exports
node --test tests/roadmap-e2e.test.mjs     # 22 flows: grid, pen, particles, adjustments, tokens, kits, Remix, Home

# Native Swift (macOS, 9 test groups)
swiftc -parse-as-library Sources/Storage/*.swift Sources/MCP/*.swift tests/swift-tests.swift -o /tmp/paperpad-swift-tests && /tmp/paperpad-swift-tests
```

`tsconfig.json` runs `strict: true` + `checkJs` with zero `@ts-ignore`/`@ts-nocheck` suppressions in `WebEngine/src/`. Chrome tests require Node 22+ and Google Chrome (or `CHROME_PATH`). `typescript` is a devDependency only; the app and tests remain zero-runtime-dependency. Real Pencil hover and tilt still need a check on hardware.
