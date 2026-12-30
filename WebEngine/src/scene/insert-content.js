/**
 * Clipboard paste and image data URL insertion into the canvas scene.
 * These helpers orchestrate scene history/selection through a small host
 * interface to keep `PaperScene` a thin coordinator.
 */

import { nextId, spotInView, buildArtboard } from './nodes.js';
import { buildImageWrap, buildSvgWrap } from './insertions.js';
import { isSafeUrl } from '../codegen.js';

/**
 * @typedef {{
 *   worldEl: HTMLElement,
 *   selectedEl: HTMLElement | null,
 *   snapshot: () => void,
 *   select: (el: Element | null) => void,
 *   onChange: (kind: string) => void,
 *   sanitizeHtml: (raw: string) => string,
 *   upsertHtmlArtboard: (id: string, name: string, html: string) => HTMLElement,
 *   createTextAt: (x: number, y: number, parentEl: Element | null) => HTMLElement,
 *   viewCenter?: (() => { x: number, y: number } | null) | null
 * }} SceneInsertHost
 */

/**
 * @param {{ x: number, y: number }} spot
 * @param {string} name
 * @returns {HTMLElement}
 */
function buildSvgHostArtboard(spot, name) {
  return buildArtboard({ name, ...spot, w: 240, bg: '#FFFFFF', radius: 14, padX: 16, padY: 16, gap: 8 });
}

/**
 * @param {SceneInsertHost} scene
 * @param {string} rawText
 * @returns {HTMLElement | null}
 */
export function pasteClipboardInto(scene, rawText) {
  const text = (rawText || '').trim();
  if (!text) return null;
  if (/^(<\?xml[\s\S]*?\?>\s*|<!--[\s\S]*?-->\s*|<!doctype svg[^>]*>\s*)*<svg[\s>][\s\S]*<\/svg>$/i.test(text)) {
    scene.snapshot();
    const wrap = buildSvgWrap(scene.sanitizeHtml(text));
    const host = scene.selectedEl?.closest('.paper-artboard');
    if (host) host.appendChild(wrap);
    else {
      const center = scene.viewCenter?.() || null;
      const ab = buildSvgHostArtboard(spotInView(scene.worldEl, center, 240, 160), 'SVG Artboard');
      ab.appendChild(wrap);
      scene.worldEl.appendChild(ab);
    }
    scene.select(wrap);
    scene.onChange('paste-svg');
    return wrap;
  }
  if (/<[a-z][\s\S]*>/i.test(text)) {
    return scene.upsertHtmlArtboard(nextId('pasted'), 'Pasted HTML', text);
  }
  const center = scene.viewCenter?.() || null;
  const spot = spotInView(scene.worldEl, center, 240, 60);
  const created = scene.createTextAt(spot.x, spot.y, scene.selectedEl);
  created.textContent = text;
  if (text.includes('\n')) created.style.whiteSpace = 'pre-wrap';
  scene.onChange('paste-text');
  return created;
}

/**
 * @param {SceneInsertHost} scene
 * @param {string} dataURL
 * @returns {HTMLElement | null}
 */
export function insertImageDataURLInto(scene, dataURL) {
  if (!isSafeUrl(dataURL)) return null;
  scene.snapshot();
  const hostAb = scene.selectedEl?.closest('.paper-artboard');
  const imgWrap = buildImageWrap(dataURL);

  if (hostAb) {
    hostAb.appendChild(imgWrap);
    scene.select(imgWrap);
  } else {
    const center = scene.viewCenter?.() || null;
    const ab = buildArtboard({
      name: 'Photo Frame', ...spotInView(scene.worldEl, center, 280, 200), w: 280, bg: '#FFFFFF', radius: 14, padX: 10, padY: 10, gap: 8
    });
    ab.appendChild(imgWrap);
    scene.worldEl.appendChild(ab);
    scene.select(ab);
  }
  scene.onChange('insert-image');
  return imgWrap;
}
