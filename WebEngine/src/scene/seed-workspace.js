/**
 * First-run workspace artboards: Barley editorial landing, PlantCard
 * component, and the Shader preview card.
 */

/**
 * @typedef {import('./nodes.js').BuildArtboard} BuildArtboard
 */

/**
 * @param {BuildArtboard} buildArtboard
 * @returns {{ barley: HTMLElement, plant: HTMLElement, shaders: HTMLElement }}
 */
export function buildSeedArtboards(buildArtboard) {
  // 1. Barley Editorial Landing Artboard (Exact homage to barley-layout.png)
  const barley = buildArtboard({
    id: 'ab-barley',
    name: 'Barley',
    x: 46,
    y: 54,
    w: 440,
    bg: '#EAE8E1',
    radius: 0,
    padX: 20,
    padY: 18,
    gap: 14,
    innerHTML: `
        <nav class="barley-nav" data-node-id="barley-nav" data-label="Nav Row" style="display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:11px;color:#44423C;">
          <div data-node-id="barley-links" data-label="Links" style="display:flex;gap:14px;">
            <span data-node-id="nav-pricing" data-label="Pricing">Pricing</span>
            <span data-node-id="nav-about" data-label="About">About</span>
            <span data-node-id="nav-docs" data-label="Docs">Docs</span>
          </div>
          <strong data-node-id="barley-logo" data-label="Barley" style="font-family:var(--font-serif);font-size:14px;color:#181816;">Barley</strong>
          <div data-node-id="barley-auth" data-label="Actions" style="display:flex;align-items:center;gap:10px;">
            <span data-node-id="nav-login" data-label="Log in">Log in</span>
            <span data-node-id="nav-cta" data-label="Get started" style="padding:5px 12px;border-radius:999px;background:#1C1C1A;color:#F4F3EE;font-weight:600;font-size:10.5px;">Get started</span>
          </div>
        </nav>

        <section data-node-id="barley-hero" data-label="Hero" style="display:flex;flex-direction:column;align-items:center;text-align:center;gap:10px;padding:18px 16px;border-radius:10px;">
          <span data-node-id="hero-eyebrow" data-label="Announcement" style="font-size:10.5px;padding:3px 10px;border-radius:999px;border:1px solid rgba(0,0,0,0.12);background:rgba(255,255,255,0.55);color:#363530;">Introducing Barley Agents · Learn more ›</span>
          <h1 class="barley-h1" data-node-id="hero-title" data-label="Heading" style="font-family:var(--font-serif);font-size:32px;font-weight:400;letter-spacing:-0.025em;line-height:1.06;color:#161614;">Writing that feels like thinking.</h1>
          <p data-node-id="hero-sub" data-label="Subtitle" style="font-size:12px;color:#525049;max-width:320px;line-height:1.45;">A non-linear writing tool where AI is your personal editor. Explore ideas with branches and refine prose.</p>
          <div class="barley-cta-row" data-node-id="hero-cta-row" data-label="CTA Row" style="display:flex;align-items:center;gap:10px;margin-top:4px;">
            <button data-node-id="hero-primary-btn" data-label="Start free trial" style="border:none;padding:8px 16px;border-radius:999px;background:#1C1C1A;color:#F4F3EE;font-size:11.5px;font-weight:600;cursor:pointer;">Start free trial</button>
            <button data-node-id="hero-sec-btn" data-label="See how it works" style="border:1px solid rgba(0,0,0,0.18);padding:8px 14px;border-radius:999px;background:transparent;color:#1C1C1A;font-size:11.5px;font-weight:500;cursor:pointer;">See how it works →</button>
          </div>
        </section>

        <div class="barley-cols" data-node-id="barley-sheet" data-label="Editor Preview" style="display:grid;grid-template-columns:1fr 1.2fr 0.85fr;gap:12px;padding:14px 16px;border-radius:10px;background:linear-gradient(180deg,#FBFBF8 0%,#F2F0E8 100%);border:1px solid rgba(0,0,0,0.08);font-size:10px;color:#5E5C54;line-height:1.45;">
          <div data-node-id="sheet-col-1" data-label="Essay" style="display:flex;flex-direction:column;gap:4px;">
            <strong style="color:#1C1C1A;font-size:10.5px;">Keep your identity small</strong>
            <span>Real HTML, CSS Flexbox &amp; typography rendered natively on the canvas with zero translation loss.</span>
          </div>
          <div data-node-id="sheet-col-2" data-label="Draft" style="display:flex;flex-direction:column;gap:4px;">
            <strong style="color:#1C1C1A;font-size:10.5px;">Draft</strong>
            <span>Hover Apple Pencil 2 between 2–12mm to fade in Flexbox gaps and padding before glass contact.</span>
          </div>
          <div data-node-id="sheet-col-3" data-label="Outline" style="display:flex;flex-direction:column;gap:3px;">
            <strong style="color:#1C1C1A;font-size:10.5px;">Outline</strong>
            <span>• DOM Parity<br/>• 120Hz Metal<br/>• Paper MCP</span>
          </div>
        </div>
      `
  });

  // 2. PlantCard Component (1:1 homage to paper-ui-props.png & components-slots.png!)
  const plant = buildArtboard({
    id: 'ab-plant-card',
    name: 'PlantCard',
    isComponent: true,
    x: 522,
    y: 54,
    w: 224,
    bg: '#FFFFFF',
    radius: 20,
    padX: 14,
    padY: 14,
    gap: 10,
    innerHTML: `
        <div data-node-id="plant-media" data-label="Image" style="height:122px;border-radius:12px;overflow:hidden;background:#F4F2E9;position:relative;">
          <canvas data-botanical="true" width="280" height="170" style="width:100%;height:100%;display:block;"></canvas>
        </div>
        <h2 data-node-id="plant-title" data-label="Tomato" data-prop-bind="name" style="font-size:22px;font-weight:700;letter-spacing:-0.03em;line-height:1.05;color:#1A1C16;">Tomato</h2>
        <span data-node-id="plant-latin" data-label="Latin Pill" data-prop-bind="latin" style="align-self:flex-start;padding:4px 10px;border-radius:999px;background:#E8EFE6;color:#253625;font-size:11px;font-weight:500;">Solanum lycopersicum</span>
        <div data-node-id="plant-footer" data-label="footer" data-slot="true" style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:4px;">
          <span data-node-id="plant-loc" data-label="Location" style="font-size:11.5px;color:#42443E;display:inline-flex;align-items:center;gap:4px;">⌖ London</span>
          <button data-node-id="plant-more" data-label="More Button" style="border:none;padding:6px 13px;border-radius:999px;background:#1D2E22;color:#F4F4EE;font-size:11px;font-weight:600;cursor:pointer;">More ›</button>
        </div>
      `
  });

  // 3. Paper Shaders · WebGL2 Artboard (Fluted Glass + Liquid Metal + Mesh + Dither)
  const shaders = buildArtboard({
    id: 'ab-shaders',
    name: 'Shaders · WebGL2',
    x: 782,
    y: 54,
    w: 256,
    bg: '#161618',
    radius: 18,
    padX: 12,
    padY: 12,
    gap: 10,
    innerHTML: `
        <div data-node-id="shader-fluted-wrap" data-label="FlutedGlass" data-shader="fluted-glass" data-shader-angle="132" data-shader-tilt="58" style="position:relative;height:152px;border-radius:11px;overflow:hidden;background:#111;">
          <canvas class="paper-gl-canvas" style="width:100%;height:100%;display:block;"></canvas>
          <span data-shader-chip="true" style="position:absolute;top:8px;left:8px;padding:3px 7px;border-radius:5px;background:rgba(16,16,18,0.72);color:#EFEFE4;font-family:var(--font-mono);font-size:9.5px;pointer-events:none;">fluted-glass · 132°</span>
        </div>
        <div data-node-id="shader-meta" data-label="Shader Row" style="display:flex;align-items:center;justify-content:space-between;gap:8px;color:#EFEFE4;font-size:11.5px;">
          <strong>Optical Ribs</strong>
          <span style="font-family:var(--font-mono);font-size:10px;color:#9A9AA0;">WebGL2 · 0 deps</span>
        </div>
        <div data-node-id="shader-pair" data-label="Mini Shaders" style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          <div data-node-id="shader-metal-wrap" data-label="LiquidMetal" data-shader="liquid-metal" data-shader-angle="42" data-shader-tilt="64" style="position:relative;height:78px;border-radius:9px;overflow:hidden;">
            <canvas class="paper-gl-canvas" style="width:100%;height:100%;display:block;"></canvas>
            <span data-shader-chip="true" style="position:absolute;bottom:5px;left:6px;padding:2px 5px;border-radius:4px;background:rgba(16,16,18,0.72);color:#EFEFE4;font-family:var(--font-mono);font-size:8.5px;pointer-events:none;">liquid-metal</span>
          </div>
          <div data-node-id="shader-mesh-wrap" data-label="MeshGradient" data-shader="mesh-gradient" data-shader-angle="110" data-shader-tilt="48" style="position:relative;height:78px;border-radius:9px;overflow:hidden;">
            <canvas class="paper-gl-canvas" style="width:100%;height:100%;display:block;"></canvas>
            <span data-shader-chip="true" style="position:absolute;bottom:5px;left:6px;padding:2px 5px;border-radius:4px;background:rgba(16,16,18,0.72);color:#EFEFE4;font-family:var(--font-mono);font-size:8.5px;pointer-events:none;">mesh-p3</span>
          </div>
        </div>
      `
  });

  return { barley, plant, shaders };
}
