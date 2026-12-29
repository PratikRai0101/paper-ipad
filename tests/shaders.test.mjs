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
import { launchBrowser } from './support/browser.mjs';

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
  'smoke-ring',
  'particle-system'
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
  'smoke-ring': 'SmokeRing',
  'particle-system': 'ParticleSystem'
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

test('SHADER_CATALOG and FRAG_SHADERS expose all 32 shaders with the original 8 intact', () => {
  assert.deepEqual(SHADER_TYPES, ALL_IDS);
  assert.deepEqual(Object.keys(FRAG_SHADERS), ALL_IDS);
  assert.deepEqual(SHADER_CATALOG.map((entry) => entry.id), ALL_IDS);
  assert.equal(SHADER_CATALOG.length, 32);
  assert.equal(Object.keys(FRAG_SHADERS).length, 32);
  assert.equal(ALL_IDS.length, 32);
});

test('all 30 Paper Desktop component names have full parity', () => {
  assert.equal(PAPER_DESKTOP_COMPONENTS.length, 30);
  const catalogComponents = SHADER_CATALOG.map((entry) => entry.componentName);
  assert.equal(new Set(catalogComponents).size, 32);
  for (const name of PAPER_DESKTOP_COMPONENTS) {
    assert.ok(catalogComponents.includes(name), `missing Paper Desktop component ${name}`);
  }
  const parityEntries = SHADER_CATALOG.filter((entry) =>
    entry.componentName !== 'HalftoneDither' && entry.componentName !== 'ParticleSystem'
  );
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

test('particle-system is cataloged as ParticleSystem with Pencil hover & tilt defaults', () => {
  const entry = SHADER_CATALOG.find((item) => item.id === 'particle-system');
  assert.ok(entry, 'particle-system exists');
  assert.equal(entry.componentName, 'ParticleSystem');
  assert.equal(entry.label, 'Particle System');
  assert.equal(entry.desc, 'Pencil-reactive multi-layer GPU particle field with hover vortex & tilt wind');
  assert.deepEqual(entry.defaults, {
    angle: 120,
    tilt: 0.54,
    speed: 1,
    intensity: 0.72,
    scale: 1,
    tintHex: null
  });
  // Tilt is stored normalized 0..1 like every other catalog entry (54% tilt).
  assert.equal(Math.round(entry.defaults.tilt * 100), 54);
  const src = FRAG_SHADERS['particle-system'];
  assert.match(src, /uniform vec3 u_pointer;/);
  assert.match(src, /uniform float u_speed;/);
  assert.match(src, /uniform float u_scale;/);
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

test('PaperShaderEngine.setPointer safely eases pointer state in Node', () => {
  const engine = new PaperShaderEngine();
  assert.equal(engine.setPointer(makeStubCanvas(), 0.2, 0.3, 1), null, 'unregistered canvas is safe');

  const canvas = makeStubCanvas();
  engine.register(canvas, { type: 'particle-system' });
  assert.equal(engine.getProps(canvas).componentName, 'ParticleSystem');
  const inst = engine.instances.get(canvas);
  assert.deepEqual(inst.pointer, [0.5, 0.5, 0]);
  assert.deepEqual(inst.targetPointer, [0.5, 0.5, 0]);

  const returned = engine.setPointer(canvas, 0.25, 0.75, 0.8);
  assert.ok(Array.isArray(returned), 'returns the smoothed pointer');
  assert.ok(inst.pointer[0] < 0.5 && inst.pointer[0] > 0.25, 'x eases toward target');
  assert.ok(inst.pointer[1] > 0.5 && inst.pointer[1] < 0.75, 'y eases toward target');
  assert.ok(inst.pointer[2] > 0 && inst.pointer[2] < 0.8, 'strength eases toward target');
  assert.deepEqual(inst.targetPointer, [0.25, 0.75, 0.8]);

  for (let i = 0; i < 30; i++) engine.setPointer(canvas, 0.25, 0.75, 0.8);
  assert.ok(Math.abs(inst.pointer[0] - 0.25) < 0.01);
  assert.ok(Math.abs(inst.pointer[1] - 0.75) < 0.01);
  assert.ok(Math.abs(inst.pointer[2] - 0.8) < 0.01);

  // Out-of-range and invalid values clamp or fall back without producing NaN.
  for (let i = 0; i < 60; i++) engine.setPointer(canvas, 9, -4, 10);
  assert.ok(Math.abs(inst.pointer[0] - 1) < 0.01);
  assert.ok(Math.abs(inst.pointer[1] - 0) < 0.01);
  assert.ok(Math.abs(inst.pointer[2] - 1) < 0.01);
  engine.setPointer(canvas, Number.NaN, undefined, Number.POSITIVE_INFINITY);
  assert.ok(inst.pointer.every(Number.isFinite), 'pointer stays finite');

  for (let i = 0; i < 60; i++) engine.setPointer(canvas, 0.4, 0.6, 0);
  assert.ok(inst.pointer[2] < 0.01, 'hover strength fades out');
  assert.doesNotThrow(() => engine.renderAll(performance.now()));

  // Component name resolves to the same shader.
  const second = makeStubCanvas();
  engine.register(second, { type: 'ParticleSystem' });
  assert.equal(engine.getProps(second).type, 'particle-system');
  engine.unregister(second);
  engine.unregister(canvas);
  assert.equal(engine.instances.size, 0);
});

test('every shader has a real JPEG thumbnail on disk', () => {
  const jpegDimensions = (bytes) => {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) { i++; continue; }
      const marker = bytes[i + 1];
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      const len = bytes.readUInt16BE(i + 2);
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
        return { height: bytes.readUInt16BE(i + 5), width: bytes.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
    return null;
  };
  for (const entry of SHADER_CATALOG) {
    const file = path.join(SHADERS_DIR, `${entry.id}.jpg`);
    assert.ok(existsSync(file), `${entry.id} thumbnail exists at assets/shaders/${entry.id}.jpg`);
    const bytes = readFileSync(file);
    assert.ok(bytes.length > 800, `${entry.id} thumbnail has real image content`);
    assert.equal(bytes[0], 0xff, `${entry.id} JPEG SOI byte 0`);
    assert.equal(bytes[1], 0xd8, `${entry.id} JPEG SOI byte 1`);
    assert.equal(bytes[bytes.length - 2], 0xff, `${entry.id} JPEG EOI byte 0`);
    assert.equal(bytes[bytes.length - 1], 0xd9, `${entry.id} JPEG EOI byte 1`);
    assert.deepEqual(jpegDimensions(bytes), { width: 251, height: 115 }, `${entry.id} thumbnail is 251x115`);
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
  assert.equal(typeof engine.setPointer, 'function');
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

test('all 32 shaders compile/link in real WebGL2 and particle-system reacts to setPointer', async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.open({ native: false });
    const report = await page.run(async () => {
      const mod = await import('/src/shaders/gl-engine.js');
      const engine = new mod.PaperShaderEngine();
      const ids = mod.SHADER_TYPES;
      const size = 64;
      const entries = [];
      for (const id of ids) {
        const canvas = document.createElement('canvas');
        canvas.style.width = `${size}px`;
        canvas.style.height = `${size}px`;
        document.body.appendChild(canvas);
        entries.push({ id, canvas, entry: mod.SHADER_CATALOG.find((item) => item.id === id) });
      }

      const registerFailures = [];
      for (const { id, canvas, entry } of entries) {
        const inst = engine.register(canvas, { ...entry.defaults, type: id });
        if (!inst) { registerFailures.push(id); continue; }
        inst.cssW = inst.cssH = size;
        inst.isVisible = true;
        inst.lastFrameMs = performance.now();
        inst.phaseSec = 2;
        inst.angle = entry.defaults.angle;
        inst.targetAngle = inst.angle;
        inst.tilt = entry.defaults.tilt;
        inst.targetTilt = inst.tilt;
        inst.speed = 0;
      }
      engine.renderAll(performance.now());

      const renderFailures = [];
      const frames = {};
      const stds = {};
      let own = 0;
      let shared = 0;
      let missingGl = 0;
      for (const { id, canvas } of entries) {
        const inst = engine.instances.get(canvas);
        if (!inst?.gl) { missingGl += 1; renderFailures.push(`${id}: no WebGL2 context`); continue; }
        if (inst.shared) shared += 1; else own += 1;
        const rec = inst.programs[id];
        if (!rec?.prog || !inst.gl.getProgramParameter(rec.prog, inst.gl.LINK_STATUS)) {
          renderFailures.push(`${id}: program not linked`);
        }
        const w = canvas.width;
        const h = canvas.height;
        const rgba = new Uint8Array(w * h * 4);
        if (inst.shared) rgba.set(canvas.getContext('2d').getImageData(0, 0, w, h).data);
        else inst.gl.readPixels(0, 0, w, h, inst.gl.RGBA, inst.gl.UNSIGNED_BYTE, rgba);
        const N = 16;
        const grid = [];
        for (let y = 0; y < N; y++) {
          for (let x = 0; x < N; x++) {
            let r = 0, g = 0, b = 0, n = 0;
            const x0 = Math.floor(x * w / N), x1 = Math.floor((x + 1) * w / N);
            const y0 = Math.floor(y * h / N), y1 = Math.floor((y + 1) * h / N);
            for (let yy = y0; yy < y1; yy++) {
              for (let xx = x0; xx < x1; xx++) {
                const sy = inst.shared ? yy : (h - 1 - yy);
                const i = (sy * w + xx) * 4;
                r += rgba[i]; g += rgba[i + 1]; b += rgba[i + 2]; n += 1;
              }
            }
            grid.push([r / n, g / n, b / n]);
          }
        }
        const lum = grid.map((c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]);
        const mean = lum.reduce((a, b) => a + b, 0) / lum.length;
        stds[id] = Math.sqrt(lum.reduce((a, b) => a + (b - mean) ** 2, 0) / lum.length) / 255;
        frames[id] = grid;
      }
      let minStd = Infinity;
      let minStdId = '';
      for (const id of ids) {
        if (stds[id] < minStd) { minStd = stds[id]; minStdId = id; }
      }
      let minDiff = Infinity;
      let closest = '';
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          const a = frames[ids[i]];
          const b = frames[ids[j]];
          if (!a || !b) continue;
          let d = 0;
          for (let k = 0; k < a.length; k++) {
            for (let c = 0; c < 3; c++) d += Math.abs(a[k][c] - b[k][c]);
          }
          d /= a.length * 3 * 255;
          if (d < minDiff) { minDiff = d; closest = `${ids[i]} vs ${ids[j]}`; }
        }
      }

      const particleEntry = entries.find((item) => item.id === 'particle-system');
      const particleInst = engine.instances.get(particleEntry.canvas);
      const particleRec = particleInst.programs['particle-system'];
      const otherInst = engine.instances.get(entries[0].canvas);
      const otherRec = otherInst.programs[entries[0].id];
      const readParticle = () => {
        const w = particleEntry.canvas.width;
        const h = particleEntry.canvas.height;
        if (particleInst.shared) {
          return new Uint8Array(particleEntry.canvas.getContext('2d').getImageData(0, 0, w, h).data);
        }
        const px = new Uint8Array(w * h * 4);
        particleInst.gl.readPixels(0, 0, w, h, particleInst.gl.RGBA, particleInst.gl.UNSIGNED_BYTE, px);
        return px;
      };
      const meanDiff = (a, b) => {
        let d = 0;
        for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]);
        return d / (a.length * 255);
      };

      const baseFrame = readParticle();
      const unregistered = engine.setPointer(document.createElement('canvas'), 0.5, 0.5, 1);
      const firstReturn = engine.setPointer(particleEntry.canvas, 0.35, 0.45, 1);
      const afterOneCall = readParticle();
      for (let i = 0; i < 10; i++) engine.setPointer(particleEntry.canvas, 0.35, 0.45, 1);
      const hoverFrame = readParticle();
      const pointer = particleInst.pointer.slice();
      const pointerTarget = particleInst.targetPointer.slice();
      for (let i = 0; i < 40; i++) engine.setPointer(particleEntry.canvas, 0.35, 0.45, 0);
      const clearedFrame = readParticle();
      const clearedPointer = particleInst.pointer.slice();

      const result = {
        count: ids.length,
        missingGl,
        own,
        shared,
        registerFailures,
        renderFailures,
        minStd,
        minStdId,
        minDiff,
        closest,
        particleStd: stds['particle-system'],
        pointerUniformOnParticle: Boolean(particleRec?.u_pointer),
        pointerUniformOnOther: Boolean(otherRec?.u_pointer),
        unregisteredIsNull: unregistered === null,
        firstReturnIsArray: Array.isArray(firstReturn),
        diffOneCall: meanDiff(baseFrame, afterOneCall),
        diffHover: meanDiff(baseFrame, hoverFrame),
        diffCleared: meanDiff(baseFrame, clearedFrame),
        pointer,
        pointerTarget,
        clearedStrength: clearedPointer[2]
      };
      for (const { canvas } of entries) {
        engine.unregister(canvas);
        canvas.remove();
      }
      return result;
    });

    assert.deepEqual(report.registerFailures, []);
    assert.deepEqual(report.renderFailures, []);
    assert.equal(report.count, 32);
    assert.equal(report.missingGl, 0);
    assert.ok(report.own <= 4, `expected bounded own WebGL contexts, got ${report.own}`);
    assert.ok(report.shared >= 28, `expected shared contexts for the rest, got ${report.shared}`);
    assert.ok(report.minStd >= 0.015, `${report.minStdId} is too flat (${report.minStd})`);
    assert.ok(report.minDiff >= 0.08, `${report.closest} look too similar (${report.minDiff})`);
    assert.ok(report.particleStd >= 0.02, `particle-system is too flat (${report.particleStd})`);

    // u_pointer reaches particle-system and is cleanly ignored by the other 31 shaders.
    assert.equal(report.pointerUniformOnParticle, true);
    assert.equal(report.pointerUniformOnOther, false);
    assert.equal(report.unregisteredIsNull, true);
    assert.equal(report.firstReturnIsArray, true);
    assert.deepEqual(report.pointerTarget, [0.35, 0.45, 1]);
    assert.ok(Math.abs(report.pointer[0] - 0.35) < 0.01);
    assert.ok(Math.abs(report.pointer[1] - 0.45) < 0.01);
    assert.ok(report.pointer[2] > 0.99, `hover strength did not converge (${report.pointer[2]})`);

    // setPointer renders a frame immediately (one call already changes pixels), and full hover is unmistakable.
    assert.ok(report.diffOneCall >= 0.003, `single setPointer call barely changed pixels (${report.diffOneCall})`);
    assert.ok(report.diffHover >= 0.02, `hover vortex did not visibly change frame (${report.diffHover})`);
    assert.ok(report.clearedStrength < 0.05, `pointer strength did not fade out (${report.clearedStrength})`);
    assert.ok(report.diffCleared < 0.01, `cleared pointer did not return near base frame (${report.diffCleared})`);
  } finally {
    await browser.close();
  }
});
