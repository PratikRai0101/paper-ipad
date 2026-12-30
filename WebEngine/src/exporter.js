/** Draws a layer as a standalone SVG (HTML inside foreignObject), and as JPG, PNG or WebP from that SVG. */
import { styleDeclarations } from './codegen.js';

const XHTML = 'http://www.w3.org/1999/xhtml';
const RESET = '*{box-sizing:border-box;margin:0;padding:0}button,input,textarea,select{font:inherit;color:inherit;border:0;background:none}ul,ol{list-style:none}a{color:inherit;text-decoration:none}';
const UI_ONLY = '.ab-label, .comment-pin, script, style';
/** @type {Record<string, string>} */
const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

/**
 * @typedef {Element & ElementCSSInlineStyle & HTMLOrSVGElement & {
 *   offsetWidth: number,
 *   offsetHeight: number
 * }} ExportElement
 */

/**
 * Copies a layer with its look written into style attributes, so it needs none of the app's CSS
 * @param {Element} el
 * @param {{ captureCanvas(canvas: Element): HTMLCanvasElement | null } | null | undefined} engine
 * @param {boolean} isRoot
 * @returns {Node | null}
 */
function inlineCopy(el, engine, isRoot) {
  if (el.matches(UI_ONLY)) return null;
  if (el.tagName === 'CANVAS') {
    const frame = engine?.captureCanvas(el) || el;
    const img = document.createElement('img');
    try { img.src = /** @type {HTMLCanvasElement} */ (frame).toDataURL('image/png'); } catch { return null; }
    img.style.cssText = `${/** @type {ExportElement} */ (el).style.cssText};object-fit:fill;`;
    return img;
  }
  const copy = /** @type {ExportElement} */ (el.cloneNode(false));
  for (const { name } of [...copy.attributes]) {
    if (name === 'class' || name.startsWith('data-') || name.startsWith('on')) copy.removeAttribute(name);
  }
  if (el.namespaceURI === XHTML) {
    const cs = getComputedStyle(el);
    copy.removeAttribute('style');
    for (const [prop, value] of styleDeclarations(/** @type {ExportElement} */ (el), isRoot)) copy.style.setProperty(prop, value);
    if (/grid/.test(cs.display)) copy.style.gridTemplateColumns = cs.gridTemplateColumns;
    if (cs.display === 'block' && el.tagName === 'SPAN') copy.style.display = 'block';
    if (el.tagName === 'IMG') copy.style.objectFit = cs.objectFit;
    if (isRoot) {
      copy.style.position = 'relative';
      copy.style.width = `${/** @type {HTMLElement} */ (el).offsetWidth}px`;
      copy.style.height = `${/** @type {HTMLElement} */ (el).offsetHeight}px`;
    }
  }
  for (const child of el.childNodes) {
    if (child.nodeType === 3) copy.append(child.cloneNode());
    else if (child.nodeType === 1) {
      const inner = inlineCopy(/** @type {Element} */ (child), engine, false);
      if (inner) copy.append(inner);
    }
  }
  return copy;
}

/**
 * { svg, width, height }. The page's own <style> blocks and design tokens go along.
 * @param {Element} el
 * @param {{
 *   engine?: { captureCanvas(canvas: Element): HTMLCanvasElement | null } | null,
 *   tokens?: Array<{ cssVar: string, value: unknown }>,
 *   styles?: string
 * }} [options]
 */
export function layerToSvg(el, { engine, tokens = [], styles = '' } = {}) {
  const box = /** @type {HTMLElement} */ (el);
  const width = Math.max(1, box.offsetWidth);
  const height = Math.max(1, box.offsetHeight);
  const copy = inlineCopy(el, engine, true);
  const vars = tokens.map((t) => `${t.cssVar}:${String(t.value).replace(/[<>{};]/g, '')};`).join('');
  const root = getComputedStyle(document.documentElement);
  const fonts = ['--font-sans', '--font-display', '--font-serif', '--font-mono'].map((name) => `${name}:${root.getPropertyValue(name).trim()};`).join('');
  const css = `:root{${fonts}${vars}}${RESET}${styles}`.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  // The serializer writes control characters XML can't hold
  const body = new XMLSerializer().serializeToString(/** @type {Node} */ (copy)).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  return {
    width,
    height,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><style>${css}</style><foreignObject width="100%" height="100%">${body}</foreignObject></svg>`
  };
}

/**
 * "2x", 2, "512w", "512h" or "720p" (short side) as a multiplier, kept within what a canvas can hold
 * @param {unknown} scale
 * @param {number} width
 * @param {number} height
 * @returns {number}
 */
export function exportScale(scale, width, height) {
  const m = String(scale ?? '2x').trim().match(/^(\d*\.?\d+)\s*([xwhp])?$/i);
  if (!m || !(Number(m[1]) > 0)) throw new Error(`Can't read scale "${scale}". Use "2x", "512w", "512h" or "720p".`);
  const n = Number(m[1]);
  const wanted = /** @type {Record<string, number>} */ ({ w: n / width, h: n / height, p: n / Math.min(width, height) })[m[2]?.toLowerCase() ?? ''] ?? n;
  return Math.min(wanted, 8192 / Math.max(width, height));
}

/**
 * { data (base64), mimeType, width, height }
 * @param {{ svg: string, width: number, height: number }} source
 * @param {string} format
 * @param {unknown} scale
 * @returns {Promise<{ data: string, mimeType: string, width: number, height: number }>}
 */
export async function rasterize({ svg, width, height }, format, scale) {
  const mimeType = MIME[format];
  if (!mimeType) throw new Error(`Can't export "${format}" here.`);
  const factor = exportScale(scale, width, height);
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  try { await img.decode(); } catch { throw new Error('This layer could not be drawn as an image.'); }
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * factor));
  canvas.height = Math.max(1, Math.round(height * factor));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser cannot draw on a 2D canvas.');
  if (format === 'jpg') { ctx.fillStyle = '#FFFFFF'; ctx.fillRect(0, 0, canvas.width, canvas.height); }
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  /** @type {string} */
  let url;
  try { url = canvas.toDataURL(mimeType, 0.92); } catch { throw new Error('The browser blocked reading this layer back as an image.'); }
  if (!url.startsWith(`data:${mimeType}`)) throw new Error(`This browser can't write ${format.toUpperCase()} images. Use PNG or JPG.`);
  return { data: url.slice(url.indexOf(',') + 1), mimeType, width: canvas.width, height: canvas.height };
}
