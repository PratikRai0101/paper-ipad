/**
 * Paper for iPad — MCP Guides Registry
 *
 * Local-first, zero-dependency guidance for agents and designers. Every topic is
 * served from this module (no network) so `get_guide` works offline inside the
 * iPad's WKWebView as well as in Node tests.
 */

import { shaderDefaults } from './shaders/gl-engine.js';

/**
 * @typedef {Object} ShaderPropMeta
 * @property {string} [type]
 * @property {string | number | null} [default]
 * @property {string} [description]
 */

/**
 * @typedef {Object} ShaderGuideEntry
 * @property {string} name
 * @property {string} id
 * @property {string} summary
 * @property {string} behavior
 * @property {Record<string, ShaderPropMeta>} [props]
 * @property {string[]} [notes]
 * @property {{ angle: number, tilt: number, speed: number, intensity: number, scale: number }} defaults
 */

/**
 * @typedef {Object} Guide
 * @property {string} topic
 * @property {string} title
 * @property {string} description
 * @property {string} content
 * @property {string} [snippet]
 * @property {{ name: string, id: string, defaults: { angle: number, tilt: number, speed: number, intensity: number, scale: number } }} [shader]
 * @property {Record<string, ShaderPropMeta>} [props]
 */

const SHADER_GUIDES = (/** @type {Array<Omit<ShaderGuideEntry, 'defaults'>>} */ ([
  {
    name: 'FlutedGlass',
    id: 'fluted-glass',
    summary: 'Ribbed optical glass with prismatic refraction guided by the Pencil angle and tilt.',
    behavior: 'Dense vertical ribs bend an underlying warm/cobalt/cream color field. Higher tilt increases rib count and refraction; angle rotates the rib direction across a full 360°.'
  },
  {
    name: 'LiquidMetal',
    id: 'liquid-metal',
    summary: 'Brushed titanium-mercury chrome with a directional specular highlight.',
    behavior: 'An angle-steered light vector sweeps across a warped metallic surface. Tilt sharpens the highlight and deepens the dark reflections.'
  },
  {
    name: 'MeshGradient',
    id: 'mesh-gradient',
    summary: 'Wide-gamut warped color mesh with soft blended color fields.',
    behavior: 'Several smoothly moving color centers blend in display-like gamut. Angle shifts the mesh orientation and tilt widens the warp.'
  },
  {
    name: 'HalftoneDither',
    id: 'halftone-dither',
    summary: 'Ordered Bayer 4×4 dither and dot matrix shading.',
    behavior: 'A 4×4 Bayer threshold matrix converts smooth gradients into crisp print-like dots. Angle rotates the dot grid; tilt changes cell density and contrast.'
  },
  {
    name: 'GrainGradient',
    id: 'grain-gradient',
    summary: 'Analog film grain wash layered over a soft gradient.',
    behavior: 'Fine procedural grain breaks up an organic gradient so surfaces feel like tinted paper or film. Angle steers the gradient; tilt controls grain presence.'
  },
  {
    name: 'HalftoneCMYK',
    id: 'halftone-cmyk',
    summary: 'Retro four-plate CMYK print dots with offset screens.',
    behavior: 'Cyan, magenta, yellow and key dots are offset at screen angles and overprint like risograph or comic print. Angle rotates the plate screens; tilt grows dot size.'
  },
  {
    name: 'GodRays',
    id: 'god-rays',
    summary: 'Volumetric light shafts radiating through haze.',
    behavior: 'Soft crepuscular beams fan out from a glowing origin, with drifting dust. Angle aims the light direction; tilt widens the shaft spread.'
  },
  {
    name: 'PaperTexture',
    id: 'paper-texture',
    summary: 'Deckled paper fiber with raking light relief.',
    behavior: 'Layered fiber noise and a subtle relief normal create warm cotton-paper texture. Angle sets the raking light direction; tilt strengthens the embossed grain.'
  },
  {
    name: 'DotOrbit',
    id: 'dot-orbit',
    summary: 'Concentric orbiting dots arranged along elliptical rings.',
    behavior: 'Dots circle and pulse along nested orbital paths, producing a kinetic halftone tapestry. Angle rotates the orbit plane; tilt changes orbital eccentricity.'
  },
  {
    name: 'DotGrid',
    id: 'dot-grid',
    summary: 'Crisp architectural dot grid with smooth wave modulation.',
    behavior: 'A regular dot lattice ripples with subtle size and brightness waves. Angle rotates the grid; tilt controls dot scale and contrast.'
  },
  {
    name: 'Warp',
    id: 'warp',
    summary: 'Liquid domain-warped color ribbons.',
    behavior: 'Nested sine and noise warps twist color bands into fluid, silky forms. Angle turns the warp field; tilt boosts turbulence and displacement.'
  },
  {
    name: 'Spiral',
    id: 'spiral',
    summary: 'Hypnotic logarithmic spiral bands.',
    behavior: 'Alternating arms of color rotate around the center with soft optical falloff. Angle spins the arms; tilt tightens the spiral pitch.'
  },
  {
    name: 'Water',
    id: 'water',
    summary: 'Rippling water caustics and specular reflections.',
    behavior: 'Layered wave normals create moving caustic highlights on a deep water surface. Angle steers the incoming light; tilt raises wave amplitude.'
  },
  {
    name: 'PerlinNoise',
    id: 'perlin-noise',
    summary: 'Classic smooth Perlin noise clouds.',
    behavior: 'Multi-octave gradient noise gives soft organic cloud bands. Angle shifts light across the noise field; tilt scales noise frequency.'
  },
  {
    name: 'Voronoi',
    id: 'voronoi',
    summary: 'Cellular Voronoi stained-glass cells.',
    behavior: 'Nearest-seed Voronoi cells with bright borders and gently shifting centers. Angle rotates lighting across cell edges; tilt changes cell density.'
  },
  {
    name: 'NeuroNoise',
    id: 'neuro-noise',
    summary: 'Electric neural filaments traced through dark noise.',
    behavior: 'Warped gradient noise is contoured into glowing axon-like filaments. Angle aims the field; tilt increases filament sharpness and activity.'
  },
  {
    name: 'Metaballs',
    id: 'metaballs',
    summary: 'Blobby merging liquid metaballs with glossy shading.',
    behavior: 'Soft-body distance fields merge and separate like liquid droplets. Angle moves the light; tilt changes metaball surface tension and glow.'
  },
  {
    name: 'ImageDithering',
    id: 'image-dithering',
    summary: 'Pixel-mapped image dithering with ordered Bayer thresholds.',
    behavior: 'A procedural image field is quantized through an ordered dither matrix into crisp pixel-level dots. Angle rotates the dither lattice; tilt changes cell size and contrast.'
  },
  {
    name: 'HalftoneDots',
    id: 'halftone-dots',
    summary: 'Variable-size halftone dots that follow tonal gradients.',
    behavior: 'Soft tonal fields break into a classic print halftone screen with larger dots in dark areas and small dots in highlights. Angle rotates the dot screen; tilt controls dot scale and contrast.'
  },
  {
    name: 'LensDistortion',
    id: 'lens-distortion',
    summary: 'Optical lens refraction with chromatic warping.',
    behavior: 'A glass-like lens bends an underlying color field with red/blue channel separation near the rim. Angle orients the lens highlights; tilt strengthens refraction and edge distortion.'
  },
  {
    name: 'Heatmap',
    id: 'heatmap',
    summary: 'Thermal heatmap fields with glowing hot spots.',
    behavior: 'Smooth moving heat sources blend through a deep blue, magenta, amber and white thermal ramp. Angle steers the heat field; tilt raises the hotspot intensity and contour contrast.'
  },
  {
    name: 'GemSmoke',
    id: 'gem-smoke',
    summary: 'Iridescent gemstone smoke with prismatic internal facets.',
    behavior: 'Refracted gem-like color bands drift through volumetric smoke, catching sharp spectral highlights. Angle turns the light direction; tilt densifies the smoke and deepens faceting.'
  },
  {
    name: 'StaticMeshGradient',
    id: 'static-mesh-gradient',
    summary: 'Static multi-point mesh gradient without animation drift.',
    behavior: 'A calm mesh of blended color anchors forms a still, wide-gamut gradient field. Angle rotates the mesh orientation; tilt widens the warp between color points.'
  },
  {
    name: 'StaticRadialGradient',
    id: 'static-radial-gradient',
    summary: 'Static radial color gradient with a soft centered glow.',
    behavior: 'Concentric color stops radiate from a focal point for calm hero and card backgrounds. Angle shifts the focal direction; tilt changes falloff spread and edge feathering.'
  },
  {
    name: 'Dithering',
    id: 'dithering',
    summary: 'Classic ordered dithering over a smooth gradient.',
    behavior: 'A smooth color ramp is quantized through a fine dither matrix for a retro 1-bit print feel. Angle rotates the dither cell pattern; tilt changes density and contrast.'
  },
  {
    name: 'Swirl',
    id: 'swirl',
    summary: 'Fluid swirl distortion spiraling around a moving center.',
    behavior: 'Color fields twist into a vortex with soft silky arms. Angle turns the swirl orientation; tilt tightens the spiral twist and displacement.'
  },
  {
    name: 'Waves',
    id: 'waves',
    summary: 'Layered liquid waves rolling across a color surface.',
    behavior: 'Multiple sine wave crests travel through a saturated gradient with glossy highlights. Angle sets wave travel direction; tilt raises wave amplitude.'
  },
  {
    name: 'SimplexNoise',
    id: 'simplex-noise',
    summary: 'Smooth simplex noise clouds with organic color flow.',
    behavior: 'Multi-octave simplex noise produces soft, flowing cloud bands without harsh contours. Angle shifts the field orientation; tilt scales noise frequency and detail.'
  },
  {
    name: 'PulsingBorder',
    id: 'pulsing-border',
    summary: 'Glowing pulsing border ring with animated light sweep.',
    behavior: 'A luminous frame pulses around a transparent or tinted center, ideal for callouts and cards. Angle drives the light sweep around the border; tilt controls border thickness and glow.'
  },
  {
    name: 'ColorPanels',
    id: 'color-panels',
    summary: 'Tilted translucent color panels stacked in depth.',
    behavior: 'Layered glass-like color slabs overlap with soft gradient edges and depth. Angle changes panel tilt and orientation; tilt adjusts spacing, depth and blend.'
  },
  {
    name: 'SmokeRing',
    id: 'smoke-ring',
    summary: 'Volumetric smoke ring with soft drifting turbulence.',
    behavior: 'A toroidal ring of illuminated smoke curls around a hollow center with wispy edges. Angle turns the ring and lighting; tilt thickens the smoke and increases turbulence.'
  },
  {
    name: 'ParticleSystem',
    id: 'particle-system',
    summary: 'Pencil-reactive multi-layer GPU particle field with hover vortex and tilt wind.',
    behavior: 'Three depth layers of glowing bokeh particles drift through a wind field driven by Pencil tilt. Hovering Apple Pencil 2 over the canvas creates a gravitational vortex attraction that swirls particles around the tip and pulls them inward.',
    props: {
      intensity: { type: 'number', default: 0.72, description: 'Particle glow and brightness strength (0–1).' },
      scale: { type: 'number', default: 1, description: 'Particle field scale multiplier; larger values enlarge and spread the field.' },
      tintHex: { type: 'string', default: null, description: 'Optional hex color tint (for example "#81ACEC") blended into the particle field (also settable as the JSX `tint` prop).' }
    },
    notes: [
      'Apple Pencil 2 hover vortex attraction: moving the Pencil tip over the canvas swirls nearby particles around the tip and draws them inward; tilt steers the wind direction and speed multiplier scales drift.',
      'Use one wrapper per shader; the live canvas is decorative and should not receive pointer events.',
      'Prefer concrete CSS sizes (for example `style={{ height: 152 }}`) rather than relying on intrinsic canvas dimensions.'
    ]
  }
])).map((guide) => ({ ...guide, defaults: shaderDefaults(guide.id) }));

/** @type {Map<string, ShaderGuideEntry>} */
const SHADER_BY_LOWER = new Map();
for (const s of SHADER_GUIDES) {
  SHADER_BY_LOWER.set(s.name.toLowerCase(), s);
  SHADER_BY_LOWER.set(s.id, s);
}

const COMMON_SHADER_PROPS = {
  angle: { type: 'number', description: 'Direction in degrees (0–360). Steers ribs, light vectors, grids or orbit planes.' },
  tilt: { type: 'number', description: 'Tilt strength (0–100). Controls density, refraction, dot size, relief or turbulence.' },
  speed: { type: 'number', default: 1, description: 'Animation speed multiplier. 0 freezes the shader; 1 is normal live motion.' },
  tint: { type: 'string', default: null, description: 'Optional hex color tint (for example "#81ACEC") blended into the shader.' }
};

/**
 * @param {ShaderGuideEntry} shader
 * @returns {Guide}
 */
function shaderGuide(shader) {
  /** @type {Record<string, ShaderPropMeta>} */
  const props = {};
  for (const [key, meta] of Object.entries(COMMON_SHADER_PROPS)) {
    props[key] = { ...meta };
  }
  for (const [key, meta] of Object.entries(shader.props || {})) {
    props[key] = { ...meta };
  }
  props.angle.default = shader.defaults.angle;
  props.tilt.default = shader.defaults.tilt;
  props.speed.default = shader.defaults.speed ?? 1;
  const extraPropLines = Object.entries(shader.props || {}).map(([key, meta]) => {
    const typeLabel = meta.type || 'string';
    const defaultLabel = meta.default == null ? 'optional' : `default ${meta.default}`;
    return `- \`${key}\` (${typeLabel}, ${defaultLabel}) — ${meta.description || ''}`.trimEnd();
  });
  const noteLines = (shader.notes || [
    'Apple Pencil 2 hover/tilt/azimuth telemetry continuously steers live shaders on the canvas.',
    'Use one wrapper per shader; the live canvas is decorative and should not receive pointer events.',
    'Prefer concrete CSS sizes (for example `style={{ height: 152 }}`) rather than relying on intrinsic canvas dimensions.'
  ]).map((note) => `- ${note}`);

  const content = `# ${shader.name}

${shader.summary}

${shader.behavior}

## JSX

\`\`\`jsx
<${shader.name} angle={${shader.defaults.angle}} tilt={${shader.defaults.tilt}} />
\`\`\`

The tag expands to a \`div[data-shader="${shader.id}"]\` with a \`canvas.paper-gl-canvas\` child that the WebGL2 engine hydrates live. Give the wrapper a width and height through \`style\` or its parent artboard.

## Props

- \`angle\` (number, default ${shader.defaults.angle}) — direction in degrees (0–360). Steers ribs, light vectors, grids or orbit planes.
- \`tilt\` (number, default ${shader.defaults.tilt}) — tilt strength (0–100). Controls density, refraction, dot size, relief or turbulence.
- \`speed\` (number, default ${props.speed.default}) — animation speed multiplier; \`0\` freezes the shader.
- \`tint\` (string hex, optional) — optional color tint blended into the shader.
${extraPropLines.length ? `${extraPropLines.join('\n')}\n` : ''}
## Notes

${noteLines.join('\n')}`;

  return {
    topic: `components/shaders/${shader.name}`,
    title: `${shader.name} shader`,
    description: shader.summary,
    content,
    shader: { name: shader.name, id: shader.id, defaults: { ...shader.defaults } },
    props
  };
}

const MOBILE_STATUS_BAR_SNIPPET = `<div
  className="ios-status-bar"
  style={{
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    width: '100%',
    height: 44,
    padding: '0 24px',
    boxSizing: 'border-box',
    fontFamily: '-apple-system, "SF Pro Text", sans-serif',
    fontSize: 15,
    fontWeight: 600,
    color: '#111111'
  }}
>
  <span>9:41</span>
  <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
    <span aria-hidden="true">▂▄▆</span>
    <span aria-hidden="true">Wi-Fi</span>
    <span aria-hidden="true">100%</span>
  </span>
</div>`;

const MCP_INSTRUCTIONS = `# Paper for iPad — MCP instructions

Paper for iPad is a local-first canvas where the DOM is the source of truth: artboards are real HTML + CSS Flexbox, components are tagged with \`data-component-ref\` and \`data-props\`, tokens are CSS custom properties, and live shaders are WebGL2 canvases inside \`[data-shader]\` wrappers.

This MCP server follows the Paper Desktop 0.5.20 tool surface: canonical tools accept \`fileId\` for parity and target the open local project when it is omitted.

## Working loop
1. Inspect first with \`get_basic_info\`, \`get_tree_summary\`, \`get_node_info\`, \`get_children\`, \`find_nodes\`, or \`get_selection\`.
2. Mutate with the canonical tools: \`create_artboard\`, \`write_jsx\`, \`write_html\`, \`update_styles\`, \`set_text_content\`, \`rename_nodes\`, \`delete_nodes\`, \`duplicate_nodes\`, and \`move_nodes\`. Every mutation requires explicit, valid arguments and an existing nodeId where applicable.
3. Work on components with \`write_jsx_component\`, \`get_jsx_component\`, \`export_jsx_component\`, \`update_props\`, \`reset_overrides\`, and \`set_component_link\`. Instances are tagged with \`data-component-ref\` and \`data-props\`.
4. Organize pages with \`create_page\`, \`update_pages\`, and \`arrange_pages\`. New pages are inserted after the page the user is viewing; \`arrange_pages\` takes the complete page order, supports \`{ "type": "divider" }\` entries for new dividers, and rejects missing/unknown/repeated IDs without changing anything. Manage design tokens with \`get_tokens\`, \`create_tokens\`, and \`set_tokens\`.
5. Read and resolve review comments with \`list_comment_threads\`, \`get_comment_thread\`, \`list_comment_thread_authors\`, and \`set_comment_thread_status\`. List defaults to open threads; filters cover page, node, status, thread author, participant, search scope, sorting and pagination. User ID filters accept \`"current-user"\`.
6. Export with \`get_jsx\`, \`export_jsx\`, \`export\`, or \`export_combined_pdf\`, and call \`finish_working_on_nodes\` when a batch of edits is complete.

## Key rules
- Token names are real CSS custom properties, not prefixed with \`--tok-\`: create color tokens with \`name: "--color-primary"\` and use them as \`var(--color-primary)\`. Bare names such as \`"Brand Blue"\` are slugified to \`--brand-blue\`; legacy projects that stored \`--tok-*\` CSS variables keep working.
- Never fabricate nodeIds. Read the tree or selection first, and pass the exact nodeId.
- JSX is parsed by a safe, static parser (no eval). \`<script>\`, \`<style>\`, \`<iframe>\`, \`<form>\`, SMIL animation, \`on*\` handlers, \`srcdoc\`, and unsafe URLs are stripped or rejected.
- Style objects use camelCase properties and numeric pixel values: \`style={{ display: 'flex', gap: 12, backgroundColor: '#fff' }}\`. \`opacity\`, \`fontWeight\`, \`lineHeight\`, \`zIndex\`, \`flex\`, \`flexGrow\`, and \`flexShrink\` stay unitless.
- Shader tags such as \`<FlutedGlass angle={132} tilt={58} />\` expand to \`[data-shader]\` wrappers with a \`canvas.paper-gl-canvas\`.
- The canvas runs locally on the iPad and works offline. Figma import and image generation are local-first workflows (no cloud credentials or hosted models are bundled).
- Call \`get_guide\` for topic-specific guidance: mobile status bars, components, shaders, Figma import, and image generation.

## Apple Pencil 2 telemetry
- Hover height is reported in millimetres (2–12 mm) and fades in 3D Z-depth outlines before contact.
- Altitude/tilt and azimuth are provided in degrees; azimuth wraps 0–360° and steers shader angle.
- Normalized tip force (0–100%) drives layer peeling/drilling through nested DOM layers.
- Shader wrappers can expose \`data-shader-angle\`, \`data-shader-tilt\`, \`data-shader-speed\`, and \`data-shader-tint\`; Pencil steering updates angle and tilt live.`;

const MOBILE_GUIDE = `# Mobile status bar

A clean, self-contained iOS status bar for iPhone-sized artboards. It uses a 44 px row, 24 px horizontal padding, SF Pro text fallbacks, and no external assets so it renders identically offline on iPad.

\`\`\`jsx
${MOBILE_STATUS_BAR_SNIPPET}
\`\`\`

## Tips
- Wrap it at the top of a 390 px wide mobile artboard with \`style={{ display: 'flex', flexDirection: 'column' }}\`.
- Use \`color: '#FFFFFF'\` for dark backgrounds and \`color: '#111111'\` for light backgrounds.
- Keep glyphs in \`aria-hidden="true"\` spans when they are decorative substitutes for system icons.`;

const FIGMA_GUIDE = `# Figma import

Paper for iPad is offline and local-first: there is no Figma account sign-in, OAuth token, or cloud sync built into the app. Importing from Figma is therefore an export-and-paste workflow rather than a live API connection.

## Recommended local workflow
1. In Figma, select the frame or component you want.
2. Export it as **SVG** (for vector artwork) or use **Copy as HTML** / Dev Mode CSS (for layout and typography).
3. On iPad, copy the clipboard content or share the file to Paper via Files, then paste onto the canvas or use the \`write_html\` / \`write_jsx\` MCP tools.
4. SVG pastes are sanitized: scripts, event handlers, and unsafe URLs are removed while gradients, masks, and symbols keep working.
5. Rebuild interactive layout with real Flexbox containers and tokens; Figma auto-layout does not translate automatically.

## Honest limitations
- No Figma REST API, plugin runtime, or live variable sync.
- Figma images with remote URLs may fail offline; export raster images locally (PNG/JPEG) so they are available on device.
- Fonts must exist on iPadOS or be replaced with system fonts (\`-apple-system\`, New York, SF Mono).`;

const IMAGE_GUIDE = `# Image generation

Paper for iPad does not bundle a hosted text-to-image model and does not send your canvas to the cloud by default. Image generation is a local-first handoff.

## What works offline
- Import photos from the Photos picker or paste images from the clipboard; raster images are embedded as data URLs.
- Use procedural WebGL2 shaders (\`components/shaders\`) for living gradients, grain, halftone, glass, metal, water, and cellular textures without any image files.
- Draw SVG or sketch shapes with Apple Pencil 2 and convert ink into DOM elements.
- Bring generated images onto the canvas as PNG/JPEG files via Files or paste; use \`write_html\` or \`write_jsx\` with an \`<img src="data:image/png;base64,...">\` source.

## Honest limitations
- No built-in diffusion model, prompt box, or API key storage.
- \`data:image/svg+xml\` URLs are intentionally blocked for security; use inline sanitized \`<svg>\` markup or a raster image.
- Remote image URLs only render while online and still pass the URL allowlist (http/https).`;

const COMPONENTS_USING = `# Using components

Components are reusable JSX modules registered in the document. Every rendered instance is tagged with \`data-component-ref="<componentId>"\` and \`data-props='<json>'\`.

## Instance anatomy
\`\`\`jsx
<PlantCard name="Tomato" latin="Solanum lycopersicum">
  <span slot="footer">London · More ›</span>
</PlantCard>
\`\`\`

- Props are passed as JSX attributes (\`name="Tomato"\`, \`compact={true}\`, \`angle={132}\`).
- Children without \`slot\` fill the default slot.
- Children with \`slot="footer"\` fill the named \`footer\` slot in the component template.
- Prop slots (a JSX or string prop matching a slot name) are also supported.

## Editing instances
- Use \`update_props\` with \`updates: [{ nodeIds: [...], props: {...}, resetProps?: [...] }]\` to change or reset props without rewriting the template.
- Use \`reset_overrides\` with \`nodeIds: [...]\` to clear per-instance overrides and return to component defaults.
- Use \`get_jsx_component\` / \`export_jsx_component\` to inspect the template source.
- Use \`set_component_link\` to associate a component with a linked resource/node.`;

const COMPONENTS_CREATING = `# Creating components

Register a component with \`write_jsx_component\` (or \`PaperDocument.upsertComponent\`). The source is a single safe JSX module with destructured props and static defaults.

\`\`\`jsx
export function PlantCard({ name = 'Tomato', latin = 'Solanum lycopersicum', compact = false }) {
  return (
    <article
      className="plant-card"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: compact ? 6 : 10,
        padding: 14,
        borderRadius: 20,
        backgroundColor: '#FFFFFF'
      }}
    >
      <h2 style={{ fontSize: 22, fontWeight: 700, margin: 0 }}>{name}</h2>
      <span style={{ fontSize: 11, color: '#253625' }}>{latin}</span>
      <footer data-slot="footer" style={{ display: 'flex', justifyContent: 'space-between' }} />
    </article>
  );
}
\`\`\`

## Rules
- Exactly one component function per module; props may be destructured with static defaults.
- Local \`const\` bindings and simple pure helper functions declared before \`return (...)\` are evaluated safely (no \`eval\`). JSX expressions support ternaries, logical operators, comparisons, arithmetic, template literals, safe \`Math.*\`, \`Number\`/\`String\`/\`Boolean\`, and array \`.map()\` / \`.filter()\` / \`.slice()\` / \`.join()\`.
- JSDoc on props or the component function documents types and editor controls: \`@param {number} [props.size=16] Size\`, \`@control slider|color|select|toggle|text\`, \`@option\`, \`@min\`, \`@max\`, \`@step\`. Inline TypeScript prop types such as \`variant?: "primary" | "secondary"\` are also read.
- No \`eval\`, \`new Function\`, hooks, side effects, \`<script>\`, \`<style>\`, \`on*\` handlers, or unsafe URLs.
- Use \`style={{ ... }}\` objects or Tailwind-like className strings; camelCase becomes kebab-case CSS.
- Mark replaceable regions with \`<slot name="footer">fallback</slot>\` or \`data-slot="footer"\`.
- Props can be bound in text (\`{name}\`), attributes (\`title={name}\`), or with \`data-prop-bind="name"\` on an element.`;

const COMPONENTS_EXTRACTING = `# Extracting components

Turn an existing canvas subtree into a reusable component without breaking its look.

1. Inspect the node with \`get_node_info\` / \`get_jsx\` (or the code drawer's JSX view) to capture its structure and styles.
2. Choose a PascalCase component name and identify repeated content as props (for example \`title\`, \`subtitle\`) and replaceable regions as named slots.
3. Write the template with \`write_jsx_component({ name, jsx })\` (\`name\` is required unless \`jsx\` is a whole component function), using \`style={{ ... }}\` and JSX-safe markup only.
4. Replace the original node with an instance via \`write_jsx\` (for example \`<MyCard title="Hi" />\`), or update the component template in place with \`update_props\`.
5. Verify with \`get_jsx_component\` and \`get_node_info\`, then call \`finish_working_on_nodes\`.

## Checklist
- Move colors and spacing to tokens when they repeat.
- Keep default props meaningful so a bare \`<MyCard />\` renders cleanly.
- Use slots for child content instead of long text props when content contains markup.`;

const COMPONENTS_BREAKING = `# Component breaking changes

Changing a component template can affect every instance on every page. Treat these as breaking changes:

- Renaming or removing a prop that instances or \`data-prop-bind\` rely on.
- Removing/renaming a named slot (for example \`footer\` → \`actions\`).
- Changing a component's root layout/display in a way that breaks parent Flexbox sizing.
- Changing the component id (\`data-component-ref\`) or deleting the component while instances remain.
- Replacing \`data-slot\` regions or changing prop defaults drastically.

## Safe migration
1. Read current template and instances (\`get_jsx_component\`, \`find_nodes\`).
2. Add the new prop/slot alongside the old one and keep old defaults as fallbacks.
3. Update instances with \`update_props\`, then migrate templates.
4. Reset per-instance overrides with \`reset_overrides\` only when intended.
5. Re-export with \`export_jsx_component\` / \`get_jsx\` and validate on every page.`;

const COMPONENTS_SHADERS = `# Shaders as components

Paper's live shaders are WebGL2 components rendered into \`[data-shader]\` wrappers with a \`canvas.paper-gl-canvas\`. Use them as decorative fills or hero backgrounds.

\`\`\`jsx
<FlutedGlass angle={132} tilt={58} />
\`\`\`

The 32 canonical shader tags (all 31 Paper Desktop shaders plus \`HalftoneDither\`) are:

${SHADER_GUIDES.map((s) => `- \`<${s.name} />\` — ${s.summary}`).join('\n')}

## Common props
- \`angle\` (number, 0–360): direction/rotation.
- \`tilt\` (number, 0–100): intensity/density.
- \`speed\` (number, default 1): animation speed; 0 freezes.
- \`intensity\` (number, 0–1, optional): contrast/glow strength.
- \`scale\` (number, default 1, optional): pattern scale for shaders that support it.
- \`tint\` (string hex, optional): color tint.
- \`style\` / \`className\`: size and position the wrapper (give it explicit width/height).

Use \`get_guide({ topic: "components/shaders/<ShaderName>" })\` for prop details on each shader. Use \`get_guide({ topic: "components/shaders" })\` for this overview.`;

export const GUIDE_TOPICS = Object.freeze([
  'paper-mcp-instructions',
  'mobile-status-bar',
  'figma-import',
  'image-generation',
  'components/using',
  'components/creating',
  'components/extracting',
  'components/breaking-changes',
  'components/shaders',
  ...SHADER_GUIDES.map((s) => `components/shaders/${s.name}`)
]);

/** @type {Map<string, Guide>} */
const GUIDE_MAP = new Map();
GUIDE_MAP.set('paper-mcp-instructions', {
  topic: 'paper-mcp-instructions',
  title: 'Paper MCP instructions',
  description: 'How to inspect, edit, componentize, tokenize, export and collaborate on Paper for iPad with the canonical MCP tools.',
  content: MCP_INSTRUCTIONS
});
GUIDE_MAP.set('mobile-status-bar', {
  topic: 'mobile-status-bar',
  title: 'Mobile status bar',
  description: 'Clean iOS status bar JSX snippet for mobile artboards.',
  content: MOBILE_GUIDE,
  snippet: MOBILE_STATUS_BAR_SNIPPET
});
GUIDE_MAP.set('figma-import', {
  topic: 'figma-import',
  title: 'Figma import',
  description: 'Honest local-first guidance for bringing Figma exports onto Paper for iPad.',
  content: FIGMA_GUIDE
});
GUIDE_MAP.set('image-generation', {
  topic: 'image-generation',
  title: 'Image generation',
  description: 'Honest local-first guidance for images and procedural shaders on iPad.',
  content: IMAGE_GUIDE
});
GUIDE_MAP.set('components/using', {
  topic: 'components/using',
  title: 'Using components',
  description: 'Props, slots, instance tags, overrides and links for Paper components.',
  content: COMPONENTS_USING
});
GUIDE_MAP.set('components/creating', {
  topic: 'components/creating',
  title: 'Creating components',
  description: 'How to write safe JSX component modules with props, defaults and slots.',
  content: COMPONENTS_CREATING
});
GUIDE_MAP.set('components/extracting', {
  topic: 'components/extracting',
  title: 'Extracting components',
  description: 'How to turn existing canvas markup into a reusable component.',
  content: COMPONENTS_EXTRACTING
});
GUIDE_MAP.set('components/breaking-changes', {
  topic: 'components/breaking-changes',
  title: 'Component breaking changes',
  description: 'What counts as a breaking component change and how to migrate safely.',
  content: COMPONENTS_BREAKING
});
GUIDE_MAP.set('components/shaders', {
  topic: 'components/shaders',
  title: 'Shaders as components',
  description: 'Using Paper WebGL2 shader tags and the 32 canonical shader components.',
  content: COMPONENTS_SHADERS
});
for (const shader of SHADER_GUIDES) {
  const guide = shaderGuide(shader);
  GUIDE_MAP.set(guide.topic, guide);
}

/**
 * Returns the guide for a canonical topic, or null when unknown.
 * Shader topics accept exact PascalCase names as well as their kebab-case ids.
 * @param {unknown} topic
 * @returns {Guide | null}
 */
export function getGuide(topic) {
  if (typeof topic !== 'string') return null;
  const raw = topic.trim();
  if (!raw) return null;
  if (GUIDE_MAP.has(raw)) return GUIDE_MAP.get(raw) ?? null;

  // Tolerate a leading slash and common shader path variants.
  const cleaned = raw.replace(/^\/+|\/+$/g, '');
  if (GUIDE_MAP.has(cleaned)) return GUIDE_MAP.get(cleaned) ?? null;

  if (cleaned.startsWith('components/shaders/')) {
    const shaderKey = cleaned.slice('components/shaders/'.length).trim();
    const shader = SHADER_BY_LOWER.get(shaderKey.toLowerCase());
    if (shader) return GUIDE_MAP.get(`components/shaders/${shader.name}`) ?? null;
  }

  // Case-insensitive canonical topic lookup.
  const lower = cleaned.toLowerCase();
  for (const [key, guide] of GUIDE_MAP) {
    if (key.toLowerCase() === lower) return guide;
  }
  return null;
}

/** Internal list used by tests/tooling; frozen to prevent accidental mutation. */
export const SHADER_NAMES = Object.freeze(SHADER_GUIDES.map((s) => s.name));
