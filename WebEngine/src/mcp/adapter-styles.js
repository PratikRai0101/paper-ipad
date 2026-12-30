/**
 * Style reads, style search filters and style writes for the canvas MCP adapter.
 * Also owns Google Fonts loading for web builds.
 */

import { camel, styleDeclarations } from '../codegen.js';
import { applyStyles, cssProperty, invalidStyles } from '../scene.js';
import {
  GOOGLE_FONT_MAP, LOADED_GOOGLE_FONTS, authoredStyleMap, expandShorthandProperties, isArtboard,
  shorthandCovers, wildcardMatch
} from './adapter-dom.js';
import { find, lookup, rect, touch } from './adapter-core.js';

/** @typedef {import('./adapter-core.js').AdapterContext} AdapterContext */

/**
 * Resolves any CSS color to the browser's computed `rgb()` form.
 * @param {AdapterContext} adapter
 * @param {string} value
 * @returns {string}
 */
export function computedColor(adapter, value) {
  const probe = document.createElement('i');
  probe.style.color = value;
  adapter.app.stageEl.appendChild(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();
  return color;
}

/**
 * @param {AdapterContext} adapter
 * @param {unknown} val
 * @returns {string | null}
 */
export function normalizeColor(adapter, val) {
  const s = String(val ?? '').trim();
  if (!s || !CSS.supports('color', s)) return null;
  return computedColor(adapter, s);
}

/**
 * Whether a layer's authored or computed style matches one `find_nodes` style filter.
 * @param {AdapterContext} adapter
 * @param {HTMLElement} el
 * @param {{ styleName?: string, styleValue?: string }} filter
 * @returns {boolean}
 */
export function matchesStyleFilter(adapter, el, filter) {
  const { styleName, styleValue } = filter;
  const cs = getComputedStyle(el);
  /** @type {Record<string, string>} */
  const authored = {};
  for (const prop of el.style) authored[prop] = el.style.getPropertyValue(prop).trim();
  /** @type {Array<[string, string]>} */
  const rawDecls = [];
  for (const [prop, value] of Object.entries(authoredStyleMap(el))) rawDecls.push([prop, value]);
  for (const [prop, value] of rawDecls) if (!(prop in authored)) authored[prop] = value;
  const candidates = new Set([...Object.keys(authored)]);
  for (const prop of Object.keys(authored)) {
    for (const expanded of expandShorthandProperties(prop)) candidates.add(expanded);
  }
  if (styleName && !styleName.includes('*')) {
    candidates.add(cssProperty(styleName));
  } else {
    for (const [p] of styleDeclarations(el, true)) candidates.add(p);
    ['color', 'background-color', 'border-color', 'fill', 'stroke', 'font-family', 'font-size', 'font-weight', 'padding', 'gap', 'display', 'border-radius', 'opacity'].forEach((p) => candidates.add(p));
  }
  const wantedColor = styleValue && !styleValue.includes('*') && !/^var\(|^--/.test(styleValue.trim()) ? normalizeColor(adapter, styleValue) : null;
  const tokenNeedle = styleValue ? styleValue.trim().replace(/^var\(\s*(--[\w-]+)\s*\)$/, '$1') : null;
  const isTokenQuery = Boolean(tokenNeedle && tokenNeedle.startsWith('--'));
  for (const prop of candidates) {
    const normalizedProp = prop.startsWith('--') ? prop : prop.toLowerCase();
    if (styleName) {
      const camelName = camel(normalizedProp);
      if (!wildcardMatch(styleName, normalizedProp) && !wildcardMatch(styleName, camelName)) continue;
    }
    /** @type {string[]} */
    const rawValues = [];
    if (authored[normalizedProp]) rawValues.push(authored[normalizedProp]);
    for (const [rawProp, rawValue] of rawDecls) if (shorthandCovers(rawProp, normalizedProp)) rawValues.push(rawValue);
    const rawAuthored = rawValues.join(' ');
    const computed = cs.getPropertyValue(normalizedProp).trim() || el.getAttribute(normalizedProp) || '';
    if (!styleValue) {
      if (rawAuthored || computed) return true;
      continue;
    }
    if (isTokenQuery) {
      const needle = tokenNeedle ?? '';
      if (rawValues.some((value) => value.includes(`var(${needle})`) || value.includes(needle))) return true;
      continue;
    }
    if (wildcardMatch(styleValue, computed) || rawValues.some((value) => value && wildcardMatch(styleValue, value))) return true;
    if (wantedColor && computed && normalizeColor(adapter, computed) === wantedColor) return true;
  }
  return false;
}

/**
 * Camel-cased style declarations authored on an element.
 * @param {HTMLElement} el
 * @returns {Record<string, string>}
 */
export function stylesOf(el) {
  return Object.fromEntries(styleDeclarations(el, true).map(([prop, value]) => [camel(prop), value]));
}

/**
 * The style payload for one node in `get_computed_styles`, including linked token values.
 * @param {HTMLElement} el
 * @returns {Record<string, any>}
 */
export function stylesForEl(el) {
  const linked = [...el.style].filter((prop) => el.style.getPropertyValue(prop).includes('var('));
  return {
    nodeId: el.dataset.nodeId,
    styles: stylesOf(el),
    ...(linked.length && { tokens: Object.fromEntries(linked.map((prop) => [camel(prop), el.style.getPropertyValue(prop)])) })
  };
}

/**
 * Reads computed styles for the requested nodes, reporting unknown ids separately.
 * @param {AdapterContext} adapter
 * @param {Record<string, any>} [args]
 * @returns {Record<string, any>}
 */
export function getComputedStyles(adapter, args = {}) {
  /** @type {Array<Record<string, any>>} */
  const nodes = [];
  /** @type {any[]} */
  const notFound = [];
  /** @type {Record<string, any>} */
  const styles = {};
  for (const id of args.nodeIds) {
    const key = String(id ?? '').trim();
    const found = lookup(adapter, key);
    if (!found) { notFound.push(id); styles[key] = null; continue; }
    const entry = stylesForEl(found.el);
    nodes.push(entry);
    styles[key] = entry.styles;
  }
  return { ok: true, nodes, notFound, styles };
}

/**
 * Adds Google Fonts stylesheet links for a font-family value when the crawler runs on the web.
 * @param {AdapterContext} adapter
 * @param {string} [fontFamilyValue]
 */
export function ensureGoogleFont(adapter, fontFamilyValue) {
  if (!fontFamilyValue) return;
  const protocol = typeof window !== 'undefined' && window.location ? window.location.protocol : '';
  if (adapter.app?.isNativeHost || protocol === 'paper-app:' || protocol === 'file:') return;
  const parts = String(fontFamilyValue).split(',').map((s) => s.trim().replace(/^["']|["']$/g, ''));
  for (const part of parts) {
    const canonical = GOOGLE_FONT_MAP.get(part.toLowerCase());
    if (!canonical || LOADED_GOOGLE_FONTS.has(canonical)) continue;
    LOADED_GOOGLE_FONTS.add(canonical);
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(canonical).replace(/%20/g, '+')}:ital,wght@0,300;0,400;0,500;0,600;0,700;1,400&display=swap`;
    document.head.appendChild(link);
  }
}

/**
 * Applies a style object with numeric-to-px normalisation and CSS validation.
 * @param {AdapterContext} adapter
 * @param {HTMLElement} el
 * @param {Record<string, any>} styles
 * @param {Record<string, any>} [defaults]
 * @returns {Record<string, any>}
 */
export function applyElementStyles(adapter, el, styles, defaults = {}) {
  const wanted = Object.fromEntries(Object.entries(styles).map(([key, value]) => (
    typeof value === 'number' && !CSS.supports(cssProperty(key), String(value)) ? [key, `${value}px`] : [key, value])));
  const normalized = { ...defaults, ...wanted };
  const invalid = invalidStyles(normalized);
  if (invalid.length) throw new Error(`Nothing was changed. Not valid CSS here: ${invalid.join('; ')}`);
  applyStyles(el, normalized);
  if (normalized.fontFamily || normalized['font-family']) ensureGoogleFont(adapter, normalized.fontFamily || normalized['font-family']);
  if (isArtboard(el) && 'height' in normalized && !('minHeight' in normalized) && !('min-height' in normalized)) el.style.removeProperty('min-height');
  return normalized;
}

/**
 * Applies styles to one node and returns its new geometry.
 * @param {AdapterContext} adapter
 * @param {string} nodeId
 * @param {Record<string, any>} styles
 * @returns {Record<string, any>}
 */
export function applyStylesOne(adapter, nodeId, styles) {
  const { el } = find(adapter, nodeId);
  const wanted = applyElementStyles(adapter, el, styles);
  touch(adapter, el);
  return { nodeId, styles: wanted, ...rect(adapter, el) };
}

/**
 * Applies batch or single-node style updates.
 * @param {AdapterContext} adapter
 * @param {Record<string, any>} [args]
 * @returns {Record<string, any>}
 */
export function updateStyles(adapter, args = {}) {
  if (Array.isArray(args.updates)) {
    /** @type {Array<Record<string, any>>} */
    const updated = [];
    for (const item of args.updates) {
      const ids = Array.isArray(item.nodeIds) ? item.nodeIds : [item.nodeId].filter(Boolean);
      for (const id of ids) updated.push({ nodeId: id, ...applyStylesOne(adapter, id, item.styles || {}) });
    }
    return { ok: true, updated, updates: updated };
  }
  return { ok: true, ...applyStylesOne(adapter, args.nodeId, args.styles || {}) };
}
