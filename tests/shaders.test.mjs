import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FRAG_SHADERS,
  PaperShaderEngine,
  SHADER_CATALOG,
  SHADER_TYPES
} from '../WebEngine/src/shaders/gl-engine.js';

const SHADERS_DIR = fileURLToPath(new URL('../WebEngine/assets/shaders/', import.meta.url));

const ORIGINAL_IDS = [
  'fluted-glass',
  'liquid-metal',
  'mesh-gradient',
  'halftone-dither',
  'grain-gradient',
  'halftone-cmyk',
  'god-rays',
  'paper-texture'
];

const LEGACY_NEW_IDS = [
  'dot-orbit',
  'dot-grid',
  'warp',
  'spiral',
  'water',
  'perlin-noise',
  'voronoi',
  'neuro-noise',
  'metaballs'
];

const NEW_IDS = [
  'image-dithering',
  'halftone-dots',
  'lens-distortion',
  'heatmap',
  'gem-smoke',
  'static-mesh-gradient',
  'static-radial-gradient',
  'dithering',
  'swirl',
  'waves',
  'simplex-noise',
  'pulsing-border',
  'color-panels',
  'smoke-ring'
];

const ADDED_IDS = [...LEGACY_NEW_IDS, ...NEW_IDS];
const ALL_IDS = [...ORIGINAL_IDS, ...LEGACY_NEW_IDS, ...NEW_IDS];

const EXPECTED_COMPONENT_NAMES = {
  'fluted-glass': 'FlutedGlass',
  'liquid-metal': 'LiquidMetal',
  'mesh-gradient': 'MeshGradient',
  'halftone-dither': 'HalftoneDither',
  'grain-gradient': 'GrainGradient',
  'halftone-cmyk': 'HalftoneCMYK',
  'god-rays': 'GodRays',
  'paper-texture': 'PaperTexture',
  'dot-orbit': 'DotOrbit',
  'dot-grid': 'DotGrid',
  warp: 'Warp',
  spiral: 'Spiral',
  water: 'Water',
  'perlin-noise': 'PerlinNoise',
  voronoi: 'Voronoi',
  'neuro-noise': 'NeuroNoise',
  metaballs: 'Metaballs',
  'image-dithering': 'ImageDithering',
  'halftone-dots': 'HalftoneDots',
  'lens-distortion': 'LensDistortion',
  heatmap: 'Heatmap',
  'gem-smoke': 'GemSmoke',
  'static-mesh-gradient': 'StaticMeshGradient',
  'static-radial-gradient': 'StaticRadialGradient',
  dithering: 'Dithering',
  swirl: 'Swirl',
  waves: 'Waves',
  'simplex-noise': 'SimplexNoise',
  'pulsing-border': 'PulsingBorder',
  'color-panels': 'ColorPanels',
  'smoke-ring': 'SmokeRing'
};

// The 30 Paper Desktop 0.5.20 shaders; halftone-dither is the extra backward-compatible sibling.
const PAPER_DESKTOP_COMPONENTS = [
  'FlutedGlass',
  'LiquidMetal',
  'MeshGradient',
  'GrainGradient',
  'HalftoneCMYK',
  'GodRays',
  'PaperTexture',
  'DotOrbit',
  'DotGrid',
  'Warp',
  'Spiral',
  'Water',
  'PerlinNoise',
  'Voronoi',
  'NeuroNoise',
  'Metaballs',
  'ImageDithering',
  'HalftoneDots',
  'LensDistortion',
  'Heatmap',
  'GemSmoke',
  'StaticMeshGradient',
  'StaticRadialGradient',
  'Dithering',
  'Swirl',
  'Waves',
  'SimplexNoise',
  'PulsingBorder',
  'ColorPanels',
  'SmokeRing'
];

// Mirrors #compileProgram's automatic tint injection exactly.
function injectTint(rawFrag) {
  return rawFrag
    .replace(
      'uniform float u_intensity;',
      'uniform float u_intensity;\nuniform vec3 u_tint;\nuniform float u_tintMix;'
    )
    .replace(
      /outColor\s*=\s*([^;]+);/,
      'vec4 _rawCol = $1;\n  vec3 _graded = clamp(_rawCol.rgb * (0.38 + 1.24 * u_tint) + u_tint * 0.14, 0.0, 1.0);\n  outColor = vec4(mix(_rawCol.rgb, _graded, u_tintMix), _rawCol.a);'
    );
}

function assertIntegerMultiplier(matchText, numberText, id) {
  assert.ok(
    Number.isInteger(Number(numberText)),
    `${id}: non-integer azimuth multiplier creates a 360° seam -> "${matchText}"`
  );
}

test('SHADER_CATALOG and FRAG_SHADERS expose all 31 shaders with the original 8 intact', () => {
  assert.deepEqual(SHADER_TYPES, ALL_IDS);
  assert.deepEqual(Object.keys(FRAG_SHADERS), ALL_IDS);
  assert.deepEqual(SHADER_CATALOG.map((entry) => entry.id), ALL_IDS);
  assert.equal(SHADER_CATALOG.length, 31);
  assert.equal(Object.keys(FRAG_SHADERS).length, 31);
  assert.equal(ALL_IDS.length, 31);
});

test('all 30 Paper Desktop component names have full parity', () => {
  assert.equal(PAPER_DESKTOP_COMPONENTS.length, 30);
  const catalogComponents = SHADER_CATALOG.map((entry) => entry.componentName);
  assert.equal(new Set(catalogComponents).size, 31);
  for (const name of PAPER_DESKTOP_COMPONENTS) {
    assert.ok(catalogComponents.includes(name), `missing Paper Desktop component ${name}`);
  }
  const parityEntries = SHADER_CATALOG.filter((entry) => entry.componentName !== 'HalftoneDither');
  assert.equal(parityEntries.length, 30);
  assert.deepEqual(
    PAPER_DESKTOP_COMPONENTS.slice().sort(),
    parityEntries.map((entry) => entry.componentName).sort()
  );
});

test('static gradient shaders default to speed 0', () => {
  for (const id of ['static-mesh-gradient', 'static-radial-gradient']) {
    const entry = SHADER_CATALOG.find((item) => item.id === id);
    assert.ok(entry, `${id} exists`);
    assert.equal(entry.defaults.speed, 0, `${id} speed default`);
  }
});

test('SHADER_CATALOG entries carry component names, descriptions and valid defaults', () => {
  for (const entry of SHADER_CATALOG) {
    const id = entry.id;
    assert.equal(entry.componentName, EXPECTED_COMPONENT_NAMES[id], `${id} componentName`);
    assert.match(entry.componentName, /^[A-Z][A-Za-z0-9]*$/, `${id} PascalCase componentName`);
    assert.equal(typeof entry.label, 'string');
    assert.ok(entry.label.length > 0, `${id} label`);
    assert.equal(typeof entry.desc, 'string');
    assert.ok(entry.desc.length > 0, `${id} desc`);

    const defaults = entry.defaults;
    assert.ok(defaults && typeof defaults === 'object', `${id} defaults`);
    assert.deepEqual(
      Object.keys(defaults).sort(),
      ['angle', 'intensity', 'scale', 'speed', 'tilt', 'tintHex'],
      `${id} defaults keys`
    );
    assert.equal(typeof defaults.angle, 'number');
    assert.ok(Number.isFinite(defaults.angle), `${id} angle finite`);
    assert.equal(typeof defaults.tilt, 'number');
    assert.ok(defaults.tilt >= 0 && defaults.tilt <= 1, `${id} tilt in 0..1`);
    assert.equal(typeof defaults.speed, 'number');
    assert.ok(defaults.speed >= 0, `${id} speed non-negative`);
    assert.equal(typeof defaults.intensity, 'number');
    assert.ok(defaults.intensity >= 0 && defaults.intensity <= 1, `${id} intensity in 0..1`);
    assert.equal(typeof defaults.scale, 'number');
    assert.ok(defaults.scale > 0, `${id} scale positive`);
    assert.ok(
      defaults.tintHex === null || /^#[0-9A-F]{6}$/.test(defaults.tintHex),
      `${id} tintHex is null or uppercase 6-digit hex`
    );
  }
});

test('every shader is valid GLSL 300 es with the required uniforms and a single outColor assignment', () => {
  for (const id of ALL_IDS) {
    const src = FRAG_SHADERS[id];
    assert.equal(typeof src, 'string', `${id} source is a string`);
    assert.ok(src.trimStart().startsWith('#version 300 es\n'), `${id} starts with #version 300 es`);
    assert.match(src, /precision highp float;/, `${id} precision`);
    assert.match(src, /in vec2 v_uv;/, `${id} v_uv input`);
    assert.match(src, /out vec4 outColor;/, `${id} outColor output`);

    for (const uniform of ['u_res', 'u_time', 'u_angle', 'u_tilt', 'u_intensity']) {
      const re = new RegExp(`uniform\\s+(?:float|vec2)\\s+${uniform};`);
      assert.match(src, re, `${id} declares ${uniform}`);
    }

    // The tint injector relies on a single clean outColor assignment at the end of main().
    const outMatches = src.match(/outColor\s*=/g) || [];
    assert.equal(outMatches.length, 1, `${id} assigns outColor exactly once`);
    assert.ok(src.includes('uniform float u_intensity;'), `${id} has exact intensity anchor`);
    assert.equal(src.split('uniform float u_intensity;').length - 1, 1, `${id} single intensity anchor`);

    const assignment = src.match(/outColor\s*=\s*([^;]+);/);
    assert.ok(assignment, `${id} has a valid outColor assignment`);
    assert.ok(assignment[1].includes('vec4('), `${id} outColor assignment returns vec4`);
    assert.ok(!assignment[1].includes(';'), `${id} outColor expression has no stray semicolon`);

    // Balanced braces (comments contain no braces).
    const opens = (src.match(/\{/g) || []).length;
    const closes = (src.match(/\}/g) || []).length;
    assert.equal(opens, closes, `${id} balanced braces`);
  }
});

test('every shader passes the automatic tint-injection transform cleanly', () => {
  for (const id of ALL_IDS) {
    const raw = FRAG_SHADERS[id];
    const injected = injectTint(raw);
    assert.notEqual(injected, raw, `${id} was transformed`);
    assert.equal(injected.includes('$1'), false, `${id} no unresolved capture group`);
    assert.ok(injected.includes('uniform vec3 u_tint;'), `${id} injects u_tint`);
    assert.ok(injected.includes('uniform float u_tintMix;'), `${id} injects u_tintMix`);
    assert.ok(injected.includes('vec4 _rawCol = '), `${id} captures raw color`);
    assert.ok(
      injected.includes('outColor = vec4(mix(_rawCol.rgb, _graded, u_tintMix), _rawCol.a);'),
      `${id} replaces outColor with tinted grade`
    );
    // Only the injected extra uniforms were added, and main() still closes cleanly.
    assert.equal(
      injected.split('uniform vec3 u_tint;').length - 1,
      1,
      `${id} single injected u_tint`
    );
    assert.equal(
      (injected.match(/\{/g) || []).length,
      (injected.match(/\}/g) || []).length,
      `${id} balanced braces after injection`
    );

    // The injected code must live inside main(), not after its closing brace.
    const mainIndex = injected.indexOf('void main()');
    const injectedIndex = injected.indexOf('vec4 _rawCol = ');
    assert.ok(mainIndex >= 0 && injectedIndex > mainIndex, `${id} tint code inside main()`);
  }
});

test('all shaders are 2pi-periodic in azimuth (zero non-integer rad multipliers)', () => {
  for (const id of ALL_IDS) {
    const src = FRAG_SHADERS[id];
    const radDecl = /float\s+rad\s*=\s*radians\s*\(\s*u_angle\s*\)\s*;/.test(src);

    // All shaders added after the original 8 must explicitly derive rad from radians(u_angle).
    if (ADDED_IDS.includes(id)) {
      assert.ok(radDecl, `${id} declares float rad = radians(u_angle);`);
    }

    const radVarRefs = src.match(/\brad\b/g) || [];
    if (!radDecl) {
      // Existing halftone-cmyk uses u_angle through radians(deg) in dotPattern; no bare rad.
      assert.equal(radVarRefs.length, 0, `${id} uses rad only after declaring radians(u_angle)`);
    }

    // Any explicit rad * number must be an integer harmonic (or use sin/cos).
    for (const match of src.matchAll(/\brad\s*\*\s*([0-9]*\.?[0-9]+)/g)) {
      assertIntegerMultiplier(match[0], match[1], id);
    }
    for (const match of src.matchAll(/\b([0-9]*\.?[0-9]+)\s*\*\s*rad\b/g)) {
      assertIntegerMultiplier(match[0], match[1], id);
    }
    for (const match of src.matchAll(/\brad\s*\/\s*([0-9]*\.?[0-9]+)/g)) {
      // Division is only safe when it cancels a 2pi wrap inside an integer-frequency term;
      // forbid it outright to keep the seam guarantee simple and auditable.
      assert.fail(`${id}: avoid dividing rad (${match[0]})`);
    }

    // Direct u_angle arithmetic outside radians() would also break 360° wrapping.
    for (const match of src.matchAll(/\bu_angle\s*\*\s*([0-9]*\.?[0-9]+)/g)) {
      assertIntegerMultiplier(match[0], match[1], id);
    }
  }
});

function makeStubCanvas() {
  return {
    clientWidth: 256,
    clientHeight: 192,
    width: 0,
    height: 0,
    isConnected: true,
    getContext() {
      return null;
    },
    addEventListener() {},
    removeEventListener() {}
  };
}

test('PaperShaderEngine register + getProps reflects every catalog default', () => {
  const engine = new PaperShaderEngine();
  for (const entry of SHADER_CATALOG) {
    const canvas = makeStubCanvas();
    const inst = engine.register(canvas, { ...entry.defaults, type: entry.id });
    assert.ok(inst, `${entry.id} registers`);
    const props = engine.getProps(canvas);
    assert.equal(props.type, entry.id, `${entry.id} type`);
    assert.equal(props.componentName, entry.componentName, `${entry.id} componentName`);
    assert.equal(props.label, entry.label, `${entry.id} label`);
    assert.equal(props.angle, entry.defaults.angle, `${entry.id} angle`);
    assert.equal(props.tilt, entry.defaults.tilt, `${entry.id} tilt`);
    assert.equal(props.speed, entry.defaults.speed, `${entry.id} speed`);
    assert.equal(props.intensity, entry.defaults.intensity, `${entry.id} intensity`);
    assert.equal(props.tintHex, entry.defaults.tintHex, `${entry.id} tintHex`);
    assert.equal(props.scale, entry.defaults.scale, `${entry.id} scale`);
    engine.unregister(canvas);
    assert.equal(engine.getProps(canvas), null, `${entry.id} unregistered`);
  }
  assert.equal(engine.instances.size, 0);
});

test('PaperShaderEngine.updateProps accepts type/componentName plus angle, tilt, speed, intensity, color and scale', () => {
  const engine = new PaperShaderEngine();
  const canvas = makeStubCanvas();
  engine.register(canvas, { type: 'fluted-glass' });

  const updated = engine.updateProps(canvas, {
    type: 'Metaballs',
    angle: 215,
    tilt: 0.82,
    speed: 1.65,
    intensity: 0.91,
    color: '#4c8eef',
    scale: 1.5
  });
  assert.equal(updated.type, 'metaballs');
  assert.equal(updated.componentName, 'Metaballs');
  assert.equal(updated.angle, 215);
  assert.equal(updated.tilt, 0.82);
  assert.equal(updated.speed, 1.65);
  assert.equal(updated.intensity, 0.91);
  assert.equal(updated.tintHex, '#4C8EEF');
  assert.equal(updated.scale, 1.5);

  const inst = engine.instances.get(canvas);
  assert.equal(inst.type, 'metaballs');
  assert.equal(inst.angle, 215);
  assert.equal(inst.targetAngle, 215);
  assert.equal(inst.tilt, 0.82);
  assert.equal(inst.targetTilt, 0.82);
  assert.equal(inst.tintHex, '#4C8EEF');
  assert.deepEqual(inst.tintRgb.map((v) => Math.round(v * 255)), [0x4c, 0x8e, 0xef]);
  assert.equal(inst.tintMix, 0.62);

  // tintHex wins over color when both are provided.
  engine.updateProps(canvas, { tintHex: '#f25d3d', color: '#000000' });
  assert.equal(engine.getProps(canvas).tintHex, '#F25D3D');

  // type accepts catalog ids too, and clamping guards props from UI extremes.
  engine.updateProps(canvas, { type: 'dot-orbit', tilt: 4, speed: 99, scale: 0.01, intensity: -2 });
  const p = engine.getProps(canvas);
  assert.equal(p.type, 'dot-orbit');
  assert.equal(p.componentName, 'DotOrbit');
  assert.equal(p.tilt, 1);
  assert.equal(p.speed, 3);
  assert.equal(p.scale, 0.25);
  assert.equal(p.intensity, 0);

  // Resetting tint via default clears the grade; unknown types are ignored.
  engine.updateProps(canvas, { tintHex: 'default', type: 'not-a-shader' });
  const reset = engine.getProps(canvas);
  assert.equal(reset.tintHex, null);
  assert.equal(reset.type, 'dot-orbit');
  assert.equal(inst.tintMix, 0);

  // updateProps returns null for an unregistered canvas.
  assert.equal(engine.updateProps(makeStubCanvas(), { angle: 10 }), null);

  // register with componentName resolves to the catalog id as well.
  const second = makeStubCanvas();
  engine.register(second, { type: 'NeuroNoise' });
  assert.equal(engine.getProps(second).type, 'neuro-noise');

  // Newly added shaders resolve through componentName, update and expose props cleanly.
  const third = makeStubCanvas();
  engine.register(third, { type: 'StaticMeshGradient' });
  assert.equal(engine.getProps(third).type, 'static-mesh-gradient');
  assert.equal(engine.getProps(third).label, 'Static Mesh Gradient');
  const thirdUpdated = engine.updateProps(third, {
    componentName: 'PulsingBorder',
    angle: 12,
    tilt: 0.2,
    speed: 2,
    intensity: 0.4,
    scale: 2,
    color: '#e052b4'
  });
  assert.equal(thirdUpdated.type, 'pulsing-border');
  assert.equal(thirdUpdated.componentName, 'PulsingBorder');
  assert.equal(thirdUpdated.angle, 12);
  assert.equal(thirdUpdated.tilt, 0.2);
  assert.equal(thirdUpdated.speed, 2);
  assert.equal(thirdUpdated.intensity, 0.4);
  assert.equal(thirdUpdated.scale, 2);
  assert.equal(thirdUpdated.tintHex, '#E052B4');

  engine.unregister(canvas);
  engine.unregister(second);
  engine.unregister(third);
  assert.equal(engine.instances.size, 0);
});

test('every shader has a real JPEG thumbnail on disk', () => {
  for (const entry of SHADER_CATALOG) {
    const file = path.join(SHADERS_DIR, `${entry.id}.jpg`);
    assert.ok(existsSync(file), `${entry.id} thumbnail exists at assets/shaders/${entry.id}.jpg`);
    const bytes = readFileSync(file);
    assert.ok(bytes.length > 800, `${entry.id} thumbnail has real image content`);
    assert.equal(bytes[0], 0xff, `${entry.id} JPEG SOI byte 0`);
    assert.equal(bytes[1], 0xd8, `${entry.id} JPEG SOI byte 1`);
    assert.equal(bytes[bytes.length - 2], 0xff, `${entry.id} JPEG EOI byte 0`);
    assert.equal(bytes[bytes.length - 1], 0xd9, `${entry.id} JPEG EOI byte 1`);
  }
});

test('PaperShaderEngine keeps the single rAF render loop, observers and context-loss recovery hooks', () => {
  const engine = new PaperShaderEngine();
  assert.equal(typeof engine.register, 'function');
  assert.equal(typeof engine.unregister, 'function');
  assert.equal(typeof engine.pruneDisconnected, 'function');
  assert.equal(typeof engine.update, 'function');
  assert.equal(typeof engine.updateProps, 'function');
  assert.equal(typeof engine.getProps, 'function');
  assert.equal(typeof engine.renderAll, 'function');

  // renderAll on an empty engine is safe and reports smoothed draw timing.
  const ms = engine.renderAll(performance.now());
  assert.equal(typeof ms, 'number');
  assert.ok(Number.isFinite(ms));

  // update() with a componentName switches type, and pruneDisconnected cleans up dropped canvases.
  const canvas = makeStubCanvas();
  engine.register(canvas, { type: 'fluted-glass' });
  engine.update(canvas, { type: 'DotGrid', angle: 200, tilt: 0.7, instant: true });
  assert.equal(engine.getProps(canvas).type, 'dot-grid');
  assert.equal(engine.getProps(canvas).angle, 200);
  canvas.isConnected = false;
  engine.pruneDisconnected();
  assert.equal(engine.instances.size, 0);
});
