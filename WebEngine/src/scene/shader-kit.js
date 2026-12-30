/**
 * Shader Kit page tiles and previews.
 */

import { SHADER_CATALOG } from '../shaders/gl-engine.js';

/**
 * @typedef {import('./nodes.js').BuildArtboard} BuildArtboard
 */

/**
 * @param {BuildArtboard} buildArtboard
 * @param {(typeof SHADER_CATALOG)[number]} sh
 * @param {number} idx
 * @returns {HTMLElement}
 */
export function buildShaderTile(buildArtboard, sh, idx) {
  const { angle, tilt } = sh.defaults;
  const pct = Math.round(tilt * 100);
  const name = sh.componentName;
  return buildArtboard({
    id: `kit-${sh.id}`,
    name,
    x: 42 + (idx % 4) * 246,
    y: 52 + Math.floor(idx / 4) * 244,
    w: 222,
    bg: '#161618',
    radius: 16,
    padX: 10,
    padY: 10,
    gap: 8,
    innerHTML: `
          <div data-node-id="kit-sh-${sh.id}" data-label="${name}" data-shader="${sh.id}" data-shader-angle="${angle}" data-shader-tilt="${pct}" style="position:relative;height:148px;border-radius:10px;overflow:hidden;background:#111;">
            <canvas class="paper-gl-canvas" style="width:100%;height:100%;display:block;"></canvas>
            <span data-shader-chip="true" style="position:absolute;top:7px;left:7px;padding:2.5px 6px;border-radius:5px;background:rgba(16,16,18,0.72);color:#EFEFE4;font-family:var(--font-mono);font-size:9px;pointer-events:none;">${sh.id} · ${angle}°</span>
          </div>
          <div data-node-id="kit-meta-${sh.id}" data-label="Caption" style="display:flex;justify-content:space-between;align-items:center;color:#EFEFE4;font-size:10.5px;">
            <strong>${name}</strong>
            <span style="color:#9A9AA0;font-size:9.5px;">${sh.desc}</span>
          </div>
        `
  });
}

/**
 * @param {BuildArtboard} buildArtboard
 * @returns {HTMLElement[]}
 */
export function buildShaderKitTiles(buildArtboard) {
  return SHADER_CATALOG.map((sh, idx) => buildShaderTile(buildArtboard, sh, idx));
}

/**
 * The Shader Kit page as HTML, for reading or editing it before anyone has opened it
 *
 * @param {BuildArtboard} buildArtboard
 * @returns {string}
 */
export function shaderKitHtml(buildArtboard) {
  const tmp = document.createElement('div');
  tmp.append(...buildShaderKitTiles(buildArtboard));
  return tmp.innerHTML;
}
