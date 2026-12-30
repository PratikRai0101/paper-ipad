/**
 * Offline Selection -> Remix Engine.
 * Applies a curated design direction (palette, type pairing, radii) to a
 * cloned DOM subtree without touching layout, shaders, images or SVG structure.
 *
 * Implementation lives in cycle-free modules under `./remix/`:
 * - `remix/themes.js`      theme catalog and deterministic selection
 * - `remix/color-math.js`  CSS color parsing, analysis and formatting
 * - `remix/dom.js`         DOM/mock node helpers
 * - `remix/mapping.js`     semantic color-role mapping and value readers
 * - `remix/apply.js`       theme resolution and subtree recolor
 */

/** @typedef {import('./remix/themes.js').RemixTheme} RemixTheme */

export { REMIX_THEMES, pickRemixThemes } from './remix/themes.js';
export { applyRemixThemeToClone } from './remix/apply.js';
