/**
 * DOM/string helpers shared by the canvas MCP adapter: font lists, token validation,
 * rich-text cleaning, shorthand-aware style maps and region cropping.
 */

import { splitTopLevel } from '../codegen.js';
import { isLayer } from '../components.js';
import { isDerivedTokenExpr, tokenSafetyProblem, validateTokenExpr } from '../tokens-expr.js';
import { INLINE_TEXT_TAGS, RICH_TEXT_TAGS, RICH_TEXT_DROP, RICH_TEXT_STYLES, filterRichTextStyle } from './markup-layers.js';
import { errorResult, wildcardMatch } from './results.js';

export { errorResult, wildcardMatch, INLINE_TEXT_TAGS, RICH_TEXT_TAGS, RICH_TEXT_DROP, RICH_TEXT_STYLES };

export const READ_ONLY = new Set([
  'get_basic_info', 'get_node_info', 'get_children', 'get_tree_summary', 'find_nodes', 'get_selection', 'get_computed_styles', 'get_fill_image',
  'get_font_family_info', 'get_jsx_component', 'export_jsx_component', 'get_jsx', 'export_jsx', 'get_tokens', 'list_comment_threads',
  'get_comment_thread', 'list_comment_thread_authors', 'get_guide', 'finish_working_on_nodes', 'paper_get_tree', 'paper_get_selection', 'list_resources'
]);
export const PAGE_TOOLS = new Set(['create_page', 'update_pages', 'arrange_pages']);
export const TOKEN_TOOLS = new Set(['create_tokens', 'set_tokens']);
/** @type {Record<string, string>} */
export const TOKEN_PROPERTY = {
  color: 'color', radius: 'border-radius', borderRadius: 'border-radius', spacing: 'padding', space: 'padding', fontSize: 'font-size', letterSpacing: 'letter-spacing',
  lineHeight: 'line-height', fontWeight: 'font-weight', fontFamily: 'font-family', shadow: 'box-shadow', boxShadow: 'box-shadow', opacity: 'opacity'
};
/** @type {Record<string, string[]>} */
export const TEXT_EXPORTS = { html: ['html', 'text/html'], jsx: ['jsx', 'text/jsx'], tailwind: ['jsx', 'text/jsx'], css: ['css', 'text/css'], svg: ['svg', 'image/svg+xml'] };
export const MAX_LISTED = 600;
export const SYSTEM_FONTS = [
  'SF Pro Text', 'SF Pro Display', 'New York', 'SF Mono', 'Helvetica Neue', 'Avenir Next',
  'Georgia', 'Menlo', 'Courier New', 'Futura', 'Didot', 'Baskerville', 'Arial', 'Times New Roman'
];
export const GOOGLE_FONTS = [
  'Inter', 'Roboto', 'Open Sans', 'Lato', 'Montserrat', 'Poppins', 'Plus Jakarta Sans', 'DM Sans',
  'DM Serif Display', 'Geist', 'Geist Mono', 'Space Grotesk', 'Space Mono', 'Playfair Display',
  'Instrument Serif', 'Instrument Sans', 'Newsreader', 'Fraunces', 'Lora', 'Merriweather',
  'Source Serif 4', 'Source Sans 3', 'IBM Plex Sans', 'IBM Plex Mono', 'IBM Plex Serif',
  'JetBrains Mono', 'Fira Code', 'Sora', 'Manrope', 'Outfit', 'Syne', 'Bricolage Grotesque',
  'Work Sans', 'Rubik', 'Nunito', 'Raleway', 'Oswald', 'Bebas Neue', 'Archivo', 'Figtree',
  'Onest', 'Urbanist', 'Cormorant Garamond', 'Libre Baskerville', 'Crimson Pro', 'Bitter',
  'PT Serif', 'Karla', 'Barlow', 'Mulish', 'Quicksand', 'Inconsolata', 'Roboto Mono'
];
export const GOOGLE_FONT_MAP = new Map(GOOGLE_FONTS.map((name) => [name.toLowerCase(), name]));
export const LOADED_GOOGLE_FONTS = new Set();

/** @param {unknown} val @returns {number} */
export function parsePxNumber(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const m = val.trim().match(/^(-?\d+(?:\.\d+)?)(?:px)?$/i);
    if (m) return Number(m[1]);
  }
  return NaN;
}

export const BOX_SIDES = ['top', 'right', 'bottom', 'left'];
export const BOX_CORNERS = ['top-left', 'top-right', 'bottom-right', 'bottom-left'];
export const SHORTHAND_EXPANSIONS = new Map(/** @type {Array<[string, string[]]>} */ ([
  ['border', ['border', 'border-color', 'border-width', 'border-style', ...BOX_SIDES.flatMap((side) => [
    `border-${side}`, `border-${side}-color`, `border-${side}-width`, `border-${side}-style`
  ])]],
  ...BOX_SIDES.map((side) => [`border-${side}`, [`border-${side}`, `border-${side}-color`, `border-${side}-width`, `border-${side}-style`]]),
  ['border-color', ['border-color', ...BOX_SIDES.map((side) => `border-${side}-color`)]],
  ['border-width', ['border-width', ...BOX_SIDES.map((side) => `border-${side}-width`)]],
  ['border-style', ['border-style', ...BOX_SIDES.map((side) => `border-${side}-style`)]],
  ['border-radius', ['border-radius', ...BOX_CORNERS.map((corner) => `border-${corner}-radius`)]],
  ['background', ['background', 'background-color', 'background-image', 'background-position', 'background-size', 'background-repeat', 'background-attachment', 'background-origin', 'background-clip']],
  ['margin', ['margin', ...BOX_SIDES.map((side) => `margin-${side}`)]],
  ['padding', ['padding', ...BOX_SIDES.map((side) => `padding-${side}`)]],
  ['inset', ['inset', ...BOX_SIDES]],
  ['gap', ['gap', 'row-gap', 'column-gap']],
  ['outline', ['outline', 'outline-color', 'outline-width', 'outline-style', 'outline-offset']],
  ['font', ['font', 'font-family', 'font-size', 'font-weight', 'font-style', 'font-variant', 'font-stretch', 'line-height']],
  ['flex', ['flex', 'flex-grow', 'flex-shrink', 'flex-basis']],
  ['text-decoration', ['text-decoration', 'text-decoration-color', 'text-decoration-line', 'text-decoration-style', 'text-decoration-thickness']],
  ['list-style', ['list-style', 'list-style-type', 'list-style-position', 'list-style-image']],
  ['transition', ['transition', 'transition-property', 'transition-duration', 'transition-timing-function', 'transition-delay']],
  ['animation', ['animation', 'animation-name', 'animation-duration', 'animation-timing-function', 'animation-delay', 'animation-iteration-count', 'animation-direction', 'animation-fill-mode', 'animation-play-state']],
  ['grid-column', ['grid-column', 'grid-column-start', 'grid-column-end']],
  ['grid-row', ['grid-row', 'grid-row-start', 'grid-row-end']],
  ['place-items', ['place-items', 'align-items', 'justify-items']],
  ['place-content', ['place-content', 'align-content', 'justify-content']]
]));

/** @param {unknown} prop @returns {string[]} */
export function expandShorthandProperties(prop) {
  const raw = String(prop ?? '').trim();
  if (!raw) return [];
  if (raw.startsWith('--')) return [raw];
  const lower = raw.toLowerCase();
  return SHORTHAND_EXPANSIONS.get(lower) || [lower];
}

/** @param {unknown} rawProp @param {unknown} candidate @returns {boolean} */
export function shorthandCovers(rawProp, candidate) {
  const raw = String(rawProp ?? '');
  const cand = String(candidate ?? '');
  if (!raw || !cand) return false;
  if (raw === cand) return true;
  if (!raw.startsWith('--')) {
    const rawLower = raw.toLowerCase();
    const candLower = cand.startsWith('--') ? cand : cand.toLowerCase();
    if (candLower.startsWith(`${rawLower}-`)) return true;
    return Boolean(SHORTHAND_EXPANSIONS.get(rawLower)?.includes(candLower));
  }
  return false;
}

/**
 * @param {HTMLElement} el
 * @returns {Record<string, string>}
 */
export function authoredStyleMap(el) {
  /** @type {Record<string, string>} */
  const map = {};
  const raw = (typeof el.getAttribute === 'function' ? el.getAttribute('style') : '') || el.style?.cssText || '';
  for (const decl of splitTopLevel(raw, ';')) {
    const colon = decl.indexOf(':');
    if (colon <= 0) continue;
    const rawProp = decl.slice(0, colon).trim();
    const value = decl.slice(colon + 1).trim();
    if (!rawProp || !value) continue;
    map[rawProp.startsWith('--') ? rawProp : rawProp.toLowerCase()] = value;
  }
  return map;
}

/**
 * @param {Element} el
 * @returns {void}
 */
export function cleanRichTextStyle(el) {
  const raw = el.getAttribute('style');
  if (raw == null) return;
  const style = filterRichTextStyle(raw);
  if (style) el.setAttribute('style', style);
  else el.removeAttribute('style');
}

/**
 * @param {DocumentFragment} fragment
 * @returns {void}
 */
export function cleanRichTextFragment(fragment) {
  /** @param {Node} parent @returns {void} */
  const cleanChildren = (parent) => {
    for (const child of [...parent.childNodes]) {
      if (child.nodeType === 8) { child.remove(); continue; }
      if (child.nodeType !== 1) continue;
      const el = /** @type {Element} */ (child);
      const tag = el.tagName.toLowerCase();
      if (!RICH_TEXT_TAGS.has(tag)) {
        if (RICH_TEXT_DROP.has(tag)) { el.remove(); continue; }
        cleanChildren(el);
        el.replaceWith(...[...el.childNodes]);
        continue;
      }
      cleanRichTextStyle(el);
      cleanChildren(el);
    }
  };
  cleanChildren(fragment);
}

/**
 * CSS variables the app draws itself with. A project's tokens may not replace them.
 * @param {string} cssVar
 * @returns {boolean}
 */
export const isAppVariable = (cssVar) => /^--(?:(?:c|paper)-|font-(?:sans|display|serif|mono)$)/.test(cssVar);

/**
 * @param {{ name: string, cssVar: string, type: string, value: unknown }} token
 * @returns {string | null}
 */
export function tokenProblem({ name, cssVar, type, value }) {
  if (isAppVariable(cssVar)) return `"${cssVar}" is a variable the app itself uses. Choose another cssVar.`;
  const text = typeof value === 'string' ? value : value == null ? '' : String(value);
  const property = TOKEN_PROPERTY[type];
  const invalid = () => `"${value}" isn't a valid ${type} value for "${name}".`;
  if (text.trim() && tokenSafetyProblem(text)) {
    return invalid();
  }
  if (/^(?:color-mix|calc|min|max|clamp)\s*\(/i.test(text) || isDerivedTokenExpr(text)) {
    return validateTokenExpr(type, text) === null ? null : invalid();
  }
  if (property && typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && !CSS.supports(property, text)) return invalid();
  return null;
}

/** @param {unknown} value @returns {boolean} */
export const finite = (value) => value != null && value !== '' && Number.isFinite(Number(value));
/** @param {unknown} value @returns {string} */
export const px = (value) => `${Math.round(Number(value) * 100) / 100}px`;
/** @param {Element} el @returns {boolean} */
export const isArtboard = (el) => el.classList.contains('paper-artboard');
/** @param {Element} el @returns {HTMLElement[]} */
export const layers = (el) => /** @type {HTMLElement[]} */ ([...el.children].filter(isLayer));
/** @param {unknown} text @returns {string} */
export const fileName = (text) => String(text || 'layer').replace(/[^\w .-]+/g, '-').trim().slice(0, 60) || 'layer';

/**
 * The part of a region that lies on a layer of this size
 * @param {{ x: number, y: number, width: number, height: number }} region
 * @param {{ width: number, height: number }} layer
 * @returns {{ x: number, y: number, width: number, height: number }}
 */
export function regionInside({ x, y, width, height }, layer) {
  const inside = { x, y, width: Math.min(width, layer.width - x), height: Math.min(height, layer.height - y) };
  if (inside.width <= 0 || inside.height <= 0) throw new Error(`That region is outside the node, which is ${layer.width} × ${layer.height} px.`);
  return inside;
}

/**
 * @param {{ svg: string, width: number, height: number }} drawing
 * @param {{ x: number, y: number, width: number, height: number } | null | undefined} region
 * @returns {{ svg: string, width: number, height: number }}
 */
export function cropSvg(drawing, region) {
  if (!region) return drawing;
  const { x, y, width, height } = region;
  const size = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${x} ${y} ${width} ${height}">`;
  const svg = drawing.svg.replace(/^<svg[^>]*>/, size).replace('<foreignObject width="100%" height="100%">', `<foreignObject width="${drawing.width}" height="${drawing.height}">`);
  return { svg, width, height };
}
