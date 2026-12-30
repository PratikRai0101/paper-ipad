/**
 * Shader metadata and defaults. Every shader here has its GLSL source in sources.js.
 *
 * SHADER_CATALOG is the single source of truth for the inspector, JSX shader tags,
 * guides, and PaperShaderEngine defaults.
 */

import { FRAG_SHADERS } from './sources.js';

/** Unified catalog of all 32 Paper-style WebGL2 shaders with component names and safe defaults. */
export const SHADER_CATALOG = [
  {
    id: 'fluted-glass',
    componentName: 'FlutedGlass',
    label: 'Fluted Glass',
    desc: 'Ribbed optical refraction',
    defaults: { angle: 132, tilt: 0.58, speed: 1, intensity: 0.58, scale: 1, tintHex: null }
  },
  {
    id: 'liquid-metal',
    componentName: 'LiquidMetal',
    label: 'Liquid Metal',
    desc: 'Brushed titanium specular',
    defaults: { angle: 42, tilt: 0.64, speed: 1, intensity: 0.55, scale: 1, tintHex: null }
  },
  {
    id: 'mesh-gradient',
    componentName: 'MeshGradient',
    label: 'Mesh Gradient',
    desc: 'Wide-gamut warped mesh',
    defaults: { angle: 110, tilt: 0.48, speed: 1, intensity: 0.6, scale: 1, tintHex: null }
  },
  {
    id: 'halftone-dither',
    componentName: 'HalftoneDither',
    label: 'Halftone Dither',
    desc: 'Bayer 4×4 ordered matrix',
    defaults: { angle: 90, tilt: 0.52, speed: 1, intensity: 0.6, scale: 1, tintHex: null }
  },
  {
    id: 'grain-gradient',
    componentName: 'GrainGradient',
    label: 'Grain Gradient',
    desc: 'Analog film grain wash',
    defaults: { angle: 35, tilt: 0.5, speed: 1, intensity: 0.6, scale: 1, tintHex: null }
  },
  {
    id: 'halftone-cmyk',
    componentName: 'HalftoneCMYK',
    label: 'Halftone CMYK',
    desc: 'Retro 4-plate print dots',
    defaults: { angle: 24, tilt: 0.42, speed: 1, intensity: 0.6, scale: 1, tintHex: null }
  },
  {
    id: 'god-rays',
    componentName: 'GodRays',
    label: 'God Rays',
    desc: 'Volumetric light shafts',
    defaults: { angle: 125, tilt: 0.55, speed: 1, intensity: 0.6, scale: 1, tintHex: null }
  },
  {
    id: 'paper-texture',
    componentName: 'PaperTexture',
    label: 'Paper Texture',
    desc: 'Deckled fiber raking light',
    defaults: { angle: 140, tilt: 0.6, speed: 1, intensity: 0.6, scale: 1, tintHex: null }
  },
  {
    id: 'dot-orbit',
    componentName: 'DotOrbit',
    label: 'Dot Orbit',
    desc: 'Animated orbital dot clusters',
    defaults: { angle: 132, tilt: 0.52, speed: 1, intensity: 0.62, scale: 1, tintHex: null }
  },
  {
    id: 'dot-grid',
    componentName: 'DotGrid',
    label: 'Dot Grid',
    desc: 'Architectural precision dot grid',
    defaults: { angle: 118, tilt: 0.48, speed: 1, intensity: 0.58, scale: 1, tintHex: null }
  },
  {
    id: 'warp',
    componentName: 'Warp',
    label: 'Warp',
    desc: 'Domain-warped fluid ribbons',
    defaults: { angle: 210, tilt: 0.55, speed: 1, intensity: 0.64, scale: 1, tintHex: null }
  },
  {
    id: 'spiral',
    componentName: 'Spiral',
    label: 'Spiral',
    desc: 'Logarithmic optical spiral',
    defaults: { angle: 132, tilt: 0.48, speed: 1, intensity: 0.6, scale: 1, tintHex: null }
  },
  {
    id: 'water',
    componentName: 'Water',
    label: 'Water',
    desc: 'Refractive caustic ripples',
    defaults: { angle: 96, tilt: 0.52, speed: 1, intensity: 0.6, scale: 1, tintHex: null }
  },
  {
    id: 'perlin-noise',
    componentName: 'PerlinNoise',
    label: 'Perlin Noise',
    desc: 'Layered FBM topographic contours',
    defaults: { angle: 225, tilt: 0.45, speed: 1, intensity: 0.58, scale: 1, tintHex: null }
  },
  {
    id: 'voronoi',
    componentName: 'Voronoi',
    label: 'Voronoi',
    desc: 'Lit cellular Voronoi facets',
    defaults: { angle: 45, tilt: 0.55, speed: 1, intensity: 0.62, scale: 1, tintHex: null }
  },
  {
    id: 'neuro-noise',
    componentName: 'NeuroNoise',
    label: 'Neuro Noise',
    desc: 'Glowing neural interference filaments',
    defaults: { angle: 300, tilt: 0.5, speed: 1, intensity: 0.64, scale: 1, tintHex: null }
  },
  {
    id: 'metaballs',
    componentName: 'Metaballs',
    label: 'Metaballs',
    desc: 'Smooth-min glowing liquid metaballs',
    defaults: { angle: 150, tilt: 0.52, speed: 1, intensity: 0.62, scale: 1, tintHex: null }
  },
  {
    id: 'image-dithering',
    componentName: 'ImageDithering',
    label: 'Image Dithering',
    desc: 'Ordered Bayer tonal color dithering',
    defaults: { angle: 118, tilt: 0.55, speed: 1, intensity: 0.62, scale: 1, tintHex: null }
  },
  {
    id: 'halftone-dots',
    componentName: 'HalftoneDots',
    label: 'Halftone Dots',
    desc: 'Geometric dot-screen halftone grid',
    defaults: { angle: 42, tilt: 0.5, speed: 1, intensity: 0.6, scale: 1, tintHex: null }
  },
  {
    id: 'lens-distortion',
    componentName: 'LensDistortion',
    label: 'Lens Distortion',
    desc: 'Chromatic barrel and pincushion refraction',
    defaults: { angle: 132, tilt: 0.52, speed: 1, intensity: 0.64, scale: 1, tintHex: null }
  },
  {
    id: 'heatmap',
    componentName: 'Heatmap',
    label: 'Heatmap',
    desc: 'Thermal infrared contour palette',
    defaults: { angle: 215, tilt: 0.55, speed: 1, intensity: 0.62, scale: 1, tintHex: null }
  },
  {
    id: 'gem-smoke',
    componentName: 'GemSmoke',
    label: 'Gem Smoke',
    desc: 'Iridescent facets veiled in curled smoke',
    defaults: { angle: 60, tilt: 0.52, speed: 1, intensity: 0.62, scale: 1, tintHex: null }
  },
  {
    id: 'static-mesh-gradient',
    componentName: 'StaticMeshGradient',
    label: 'Static Mesh Gradient',
    desc: 'Stationary organic multi-stop mesh',
    defaults: { angle: 110, tilt: 0.48, speed: 0, intensity: 0.6, scale: 1, tintHex: null }
  },
  {
    id: 'static-radial-gradient',
    componentName: 'StaticRadialGradient',
    label: 'Static Radial Gradient',
    desc: 'Luminous multi-ring radial glow',
    defaults: { angle: 135, tilt: 0.46, speed: 0, intensity: 0.62, scale: 1, tintHex: null }
  },
  {
    id: 'dithering',
    componentName: 'Dithering',
    label: 'Dithering',
    desc: 'Two-tone Bayer stipple over simplex waves',
    defaults: { angle: 200, tilt: 0.45, speed: 1, intensity: 0.6, scale: 1, tintHex: null }
  },
  {
    id: 'swirl',
    componentName: 'Swirl',
    label: 'Swirl',
    desc: 'Spiral vortex chroma bands',
    defaults: { angle: 132, tilt: 0.5, speed: 1, intensity: 0.62, scale: 1, tintHex: null }
  },
  {
    id: 'waves',
    componentName: 'Waves',
    label: 'Waves',
    desc: 'Layered interference wave ribbons',
    defaults: { angle: 96, tilt: 0.52, speed: 1, intensity: 0.62, scale: 1, tintHex: null }
  },
  {
    id: 'simplex-noise',
    componentName: 'SimplexNoise',
    label: 'Simplex Noise',
    desc: 'Multi-octave simplex contours',
    defaults: { angle: 225, tilt: 0.48, speed: 1, intensity: 0.58, scale: 1, tintHex: null }
  },
  {
    id: 'pulsing-border',
    componentName: 'PulsingBorder',
    label: 'Pulsing Border',
    desc: 'Luminous neon plasma frame border',
    defaults: { angle: 300, tilt: 0.52, speed: 1, intensity: 0.64, scale: 1, tintHex: null }
  },
  {
    id: 'color-panels',
    componentName: 'ColorPanels',
    label: 'Color Panels',
    desc: 'Rotating translucent glass panels',
    defaults: { angle: 45, tilt: 0.55, speed: 1, intensity: 0.62, scale: 1, tintHex: null }
  },
  {
    id: 'smoke-ring',
    componentName: 'SmokeRing',
    label: 'Smoke Ring',
    desc: 'Glowing torus smoke ring wisps',
    defaults: { angle: 150, tilt: 0.52, speed: 1, intensity: 0.64, scale: 1, tintHex: null }
  },
  {
    id: 'particle-system',
    componentName: 'ParticleSystem',
    label: 'Particle System',
    desc: 'Pencil-reactive multi-layer GPU particle field with hover vortex & tilt wind',
    defaults: { angle: 120, tilt: 0.54, speed: 1.0, intensity: 0.72, scale: 1.0, tintHex: null }
  }
];

/**
 * A shader's default settings, with tilt from 0 to 100, as JSX and `data-shader-*` attributes write them
 * @param {string} id
 * @returns {{ angle: number, tilt: number, speed: number, intensity: number, scale: number }}
 */
export function shaderDefaults(id) {
  const { angle, tilt, speed, intensity, scale } = (SHADER_CATALOG.find((sh) => sh.id === id) || SHADER_CATALOG[0]).defaults;
  return { angle, tilt: Math.round(tilt * 100), speed, intensity, scale };
}


export const SHADER_TYPES = Object.keys(FRAG_SHADERS);
