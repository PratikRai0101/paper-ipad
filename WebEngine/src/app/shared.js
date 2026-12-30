/**
 * Shared constants and pure helpers for the PaperApp application modules.
 * Boundary: no PaperApp instance state; formatting, geometry, filter and small DOM helpers
 * that are reused by main.js and the feature modules under WebEngine/src/app/.
 */
import { splitTopLevel } from '../codegen.js';
import { applyFiltersToElement, effectiveFilters, parseFilterCss } from '../filters.js';

/**
 * Folder a project name maps to on disk. Mirrors ProjectStore.sanitizedFolderName() so names can be compared like files.
 * @param {unknown} name
 * @returns {string}
 */
export function projectKey(name) {
  return String(name ?? '').trim().replace(/[^A-Za-z0-9._ -]/gu, '-').trim().toLowerCase();
}

export const RENAME_TIMEOUT_MS = 10000;
export const OPEN_TIMEOUT_MS = 8000;
/** Canvas color of the always-light editor theme, as set in paper.css */
export const THEME_PAGE_HEX = { light: 'EEEEEE' };
export const SHADOW_PRESETS = {
  none: 'none',
  soft: '0 8px 24px rgba(0, 0, 0, 0.10)',
  deep: '0 20px 48px rgba(0, 0, 0, 0.28)'
};

export const DEFAULT_PAGES = [{ id: 'page1', title: 'Page 1' }, { id: 'page2', title: 'Shader Kit' }];
export const CORNERS = { inpRadTL: 'borderTopLeftRadius', inpRadTR: 'borderTopRightRadius', inpRadBR: 'borderBottomRightRadius', inpRadBL: 'borderBottomLeftRadius' };
export const SHADOW_FIELDS = { inpShadowX: 'x', inpShadowY: 'y', inpShadowBlur: 'blur', inpShadowSpread: 'spread' };

/**
 * Accepts RGB, RRGGBB and RRGGBBAA with or without "#". Null when it isn't a hex color.
 * @param {unknown} text
 * @returns {string | null}
 */
export function parseHex(text) {
  const hex = String(text).trim().replace(/^#/, '');
  return /^([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(hex) ? `#${hex.toUpperCase()}` : null;
}

/**
 * How see-through a computed color is, for the "%" next to color fields
 * @param {unknown} color
 * @returns {string}
 */
export function alphaLabel(color) {
  const alpha = String(color).match(/^rgba\(.*,\s*([\d.]+)\)$/);
  return `${Math.round((alpha ? Number(alpha[1]) : 1) * 100)}%`;
}

/**
 * A kit component as the document stores it. HTML has no self-closing <span />, it would swallow whatever follows.
 * @param {{ id: string, name: string, desc: string, jsx: string }} kit
 * @returns {{ id: string, name: string, description: string, jsx: string }}
 */
export const kitComponent = (kit) => ({
  id: kit.id, name: kit.name, description: kit.desc,
  jsx: kit.jsx.replace(/<(span|div)\b((?:=>|[^<>])*?)\s*\/>/g, '<$1$2></$1>')
});

/**
 * The words on a page, for search. Artboard names count, as they do in ProjectStore.swift.
 * @param {string} html
 * @returns {string}
 */
export function layerText(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script, style').forEach((el) => el.remove());
  const words = document.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const out = [];
  while (words.nextNode()) {
    const node = words.currentNode;
    if (node instanceof Text && node.data.trim()) out.push(node.data.trim());
  }
  return out.join(' ').replace(/\s+/g, ' ');
}

/** Adjustment sliders: field id, filter key, label, range and unit @type {Array<[string, string, string, number, number, string]>} */
export const FILTER_SLIDERS = [
  ['inpFilterBrightness', 'brightness', 'Brightness', 50, 150, '%'],
  ['inpFilterContrast', 'contrast', 'Contrast', 50, 175, '%'],
  ['inpFilterSaturate', 'saturate', 'Saturation', 0, 200, '%'],
  ['inpFilterHue', 'hue', 'Hue', -180, 180, '°'],
  ['inpFilterWarmth', 'warmth', 'Warmth', -100, 100, ''],
  ['inpBackdropBlur', 'backdropBlur', 'Backdrop blur', 0, 32, 'px']
];
export const WARMTH_HUE = 0.12; // Degrees of hue-rotate() per unit of warmth, as filters.js writes it

/**
 * A layer's adjustments. Cool tones alone are saved as a plain hue-rotate(), so the warmth it came from is kept on the layer.
 * @param {HTMLElement} el
 * @returns {import('../filters.js').FilterState}
 */
export function readFilters(el) {
  const filterEl = /** @type {import('../filters.js').FilterElement} */ (/** @type {unknown} */ (el));
  const { filter, backdropFilter } = effectiveFilters(filterEl);
  const state = parseFilterCss(filter, backdropFilter, /** @type {number} */ (/** @type {unknown} */ (el.dataset.filterSharpen)));
  const cool = Number(el.dataset.filterWarmth);
  if (cool < 0 && !state.warmth && Math.abs(state.hue + cool * WARMTH_HUE) < 0.011) Object.assign(state, { hue: 0, warmth: cool });
  return state;
}

/**
 * @param {HTMLElement} el
 * @param {import('../filters.js').FilterState} state
 * @returns {void}
 */
export function writeFilters(el, state) {
  applyFiltersToElement(/** @type {import('../filters.js').FilterElement} */ (/** @type {unknown} */ (el)), state);
  if (state.warmth < 0) el.dataset.filterWarmth = String(state.warmth); else delete el.dataset.filterWarmth;
  if (!Number(el.dataset.filterSharpen)) delete el.dataset.filterSharpen;
}

/**
 * Number of tracks in a grid template, or null when the browser makes them as needed
 * @param {string | null | undefined} template
 * @returns {number | null}
 */
export function gridTracks(template) {
  const repeat = template?.match(/^repeat\((\d+)/);
  if (repeat) return Number(repeat[1]);
  return !template || template === 'none' || template === 'auto' ? null : splitTopLevel(template, ' ').filter((t) => t.trim()).length;
}

/**
 * How many tracks a grid item covers, from its computed start and end lines. Negative lines count back from the end of the grid.
 * @param {string} start
 * @param {string} end
 * @param {string | null | undefined} [template]
 * @returns {number}
 */
export function gridSpan(start, end, template) {
  const named = `${start} ${end}`.match(/span (\d+)/);
  const tracks = gridTracks(template?.replace(/\[[^\]]*\]/g, '')) || 1;
  /** @param {string} v @returns {number} */
  const line = (v) => (Number(v) < 0 ? tracks + 2 + Number(v) : Number(v));
  const span = named ? Number(named[1]) : Math.abs(line(end) - line(start));
  return clampInt(span || 1, 1, 12);
}

/** @param {number} n @returns {string} */
export const equalTracks = (n) => `repeat(${n}, minmax(0, 1fr))`;
/** @param {number} v @param {number} min @param {number} max @returns {number} */
export const clampInt = (v, min, max) => Math.min(max, Math.max(min, Math.round(v)));

/**
 * Paints the MCP endpoint URL/token pills from the app's current server settings.
 * @param {{ mcpEndpointUrl?: string | null, mcpSessionToken?: string | null }} app
 * @returns {void}
 */
export function renderMcpSnippet(app) {
  const url = app.mcpEndpointUrl || 'http://127.0.0.1:4318/mcp';
  const tok = app.mcpSessionToken || 'paper_local';
  const pill = document.getElementById('mcpEndpointPill');
  const tokPill = document.getElementById('mcpTokenPill');
  if (pill) pill.textContent = url;
  if (tokPill) tokPill.textContent = `Authorization: Bearer ${tok}`;
}
