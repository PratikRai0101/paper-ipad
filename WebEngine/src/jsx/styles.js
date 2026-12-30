/**
 * CSS sanitizing for JSX `style` props (string declarations and object keys).
 * Normalizes React/vendor-prefixed keys, blocks unsafe values, and emits
 * deterministic attribute CSS.
 */

import { isSafeUrl } from '../codegen.js';
import { UNITLESS_CSS } from './constants.js';

const CSS_PROPERTY_RE = /^(--[A-Za-z0-9_-]+|-?[A-Za-z][A-Za-z0-9-]*)$/;

/**
 * @param {string} value
 * @returns {string}
 */
function decodeCssEscapes(value) {
  return String(value)
    .replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_m, hex) => {
      const cp = parseInt(hex, 16);
      try { return String.fromCodePoint(cp); } catch { return ''; }
    })
    .replace(/\\(.)/g, '$1');
}

/**
 * @param {string} value
 * @returns {boolean}
 */
function isUnsafeCssValue(value) {
  const decoded = decodeCssEscapes(String(value));
  const compact = decoded.replace(/[\u0000-\u0020\u007f]+/g, '').toLowerCase();
  if (!compact) return false;
  if (/expression\(|javascript:|vbscript:|@import|-moz-binding|behavior:/.test(compact)) return true;
  const urlRe = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;
  let match;
  while ((match = urlRe.exec(decoded))) {
    if (!isSafeUrl(match[2])) return true;
  }
  return false;
}

/**
 * @param {string} key
 * @returns {string}
 */
function cssPropertyName(key) {
  const raw = String(key).trim();
  if (!raw) return '';
  if (raw.startsWith('--')) return raw;
  if (raw === 'cssFloat') return 'float';
  let kebab = raw.replace(/([A-Z])/g, '-$1').toLowerCase();
  if (kebab.startsWith('-')) kebab = kebab.replace(/^-+/, '-');
  if (/^ms-/.test(kebab)) kebab = `-${kebab}`;
  return kebab;
}

/**
 * @param {string} prop
 * @param {unknown} value
 * @returns {string}
 */
function cssPropertyValue(prop, value) {
  if (value == null || value === false) return '';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '';
    if (UNITLESS_CSS.has(prop)) return String(value);
    return `${value}px`;
  }
  const str = String(value).trim();
  if (!str) return '';
  return str;
}

/**
 * @param {string} input
 * @returns {string[]}
 */
function splitCssDeclarations(input) {
  const src = String(input);
  /** @type {string[]} */
  const parts = [];
  let start = 0;
  let depth = 0;
  /** @type {string | null} */
  let quote = null;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quote) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '(') { depth += 1; continue; }
    if (ch === ')') { depth = Math.max(0, depth - 1); continue; }
    if (ch === ';' && depth === 0) {
      parts.push(src.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(src.slice(start));
  return parts;
}

/**
 * @param {unknown} styleValue
 * @returns {Array<[string, string]>}
 */
export function resolveStyleEntries(styleValue) {
  /** @type {Array<[string, string]>} */
  const entries = [];
  if (styleValue == null || styleValue === false) return entries;
  if (typeof styleValue === 'string') {
    for (const decl of splitCssDeclarations(styleValue)) {
      const idx = decl.indexOf(':');
      if (idx === -1) continue;
      const rawProp = decl.slice(0, idx).trim();
      const rawVal = decl.slice(idx + 1).trim();
      if (!rawProp || !rawVal) continue;
      const prop = cssPropertyName(rawProp);
      if (!CSS_PROPERTY_RE.test(prop)) continue;
      if (prop === 'behavior' || prop === '-moz-binding') continue;
      if (isUnsafeCssValue(rawVal)) continue;
      entries.push([prop, rawVal]);
    }
    return entries;
  }
  if (typeof styleValue !== 'object' || Array.isArray(styleValue)) return entries;
  for (const [rawKey, rawVal] of Object.entries(styleValue)) {
    if (rawVal == null || rawVal === false) continue;
    const prop = cssPropertyName(rawKey);
    if (!prop || !CSS_PROPERTY_RE.test(prop)) continue;
    if (prop === 'behavior' || prop === '-moz-binding') continue;
    const value = cssPropertyValue(prop, rawVal);
    if (!value || isUnsafeCssValue(value)) continue;
    entries.push([prop, value]);
  }
  return entries;
}

/**
 * @param {Array<[string, string]>} entries
 * @returns {string}
 */
export function styleEntriesToCss(entries) {
  if (!entries.length) return '';
  return `${entries.map(([prop, value]) => `${prop}: ${value}`).join('; ')};`;
}

/**
 * @param {unknown} styleValue
 * @returns {string}
 */
export function styleEntriesForShader(styleValue) {
  const map = new Map([
    ['position', 'relative'],
    ['width', '100%'],
    ['height', '100%'],
    ['overflow', 'hidden']
  ]);
  for (const [prop, val] of resolveStyleEntries(styleValue)) map.set(prop, val);
  return styleEntriesToCss([...map.entries()]);
}
