/**
 * Shader attributes, canvas wiring and `data-shader-*` prop extraction.
 */

import { shaderDefaults } from '../shaders/gl-engine.js';

/**
 * @typedef {{
 *   type: string | undefined,
 *   angle: number,
 *   tilt: number,
 *   speed: number,
 *   intensity: number,
 *   scale: number,
 *   tintHex: string | null
 * }} ShaderProps
 */

/**
 * A layer's shader settings, with the shader's own defaults for whatever its attributes leave out
 *
 * @param {HTMLElement} el
 * @returns {ShaderProps}
 */
export function shaderPropsOf(el) {
  const d = el.dataset;
  const { speed, intensity, scale } = shaderDefaults(d.shader || '');
  return {
    type: d.shader, angle: Number(d.shaderAngle || 132), tilt: Number(d.shaderTilt || 58) / 100, speed: Number(d.shaderSpeed ?? speed),
    intensity: Number(d.shaderIntensity ?? intensity), scale: Number(d.shaderScale ?? scale), tintHex: d.shaderTint || null
  };
}

/**
 * Wires or removes a shader canvas on `el` without snapshotting or notifying.
 *
 * @param {HTMLElement} el
 * @param {{ unregister: (canvas: HTMLCanvasElement) => void, register: (canvas: HTMLCanvasElement, config: Record<string, unknown>) => unknown }} shaderEngine
 * @param {string} shaderType
 * @param {number} angle
 * @param {number} tilt
 * @returns {void}
 */
export function applyShaderToElement(el, shaderEngine, shaderType, angle, tilt) {
  /** @type {HTMLCanvasElement | null} */
  let canvas = /** @type {HTMLCanvasElement | null} */ (el.querySelector(':scope > canvas.paper-gl-canvas'));
  if (shaderType === 'none') {
    if (canvas) {
      shaderEngine.unregister(canvas);
      canvas.remove();
    }
    delete el.dataset.shader;
    delete el.dataset.shaderAngle;
    delete el.dataset.shaderTilt;
    return;
  }
  el.dataset.shader = shaderType;
  el.dataset.shaderAngle = String(Math.round(angle));
  el.dataset.shaderTilt = String(Math.round(tilt));
  if (!canvas) {
    if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
    el.style.overflow = 'hidden';
    const created = document.createElement('canvas');
    created.className = 'paper-gl-canvas';
    created.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;z-index:0;pointer-events:none;';
    el.prepend(created);
    canvas = created;
    for (const ch of el.children) {
      if (ch !== canvas && !ch.classList.contains('ab-label')) {
        const child = /** @type {HTMLElement} */ (ch);
        if (getComputedStyle(ch).position === 'static') child.style.position = 'relative';
        child.style.zIndex = '1';
      }
    }
  }
  shaderEngine.register(canvas, {
    type: shaderType,
    angle,
    tilt: tilt / 100,
    intensity: el.dataset.shaderIntensity != null ? Number(el.dataset.shaderIntensity) : shaderDefaults(shaderType).intensity
  });
}
