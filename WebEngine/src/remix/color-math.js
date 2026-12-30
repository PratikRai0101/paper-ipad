/**
 * CSS color parsing, analysis and formatting for the Remix engine.
 * Supports named colors, hex, rgb/rgba, hsl/hsla and oklch.
 */

import { hexToRgb, oklchToHex } from '../tokens-expr.js';
import { parseAngleDeg } from '../filters.js';

/**
 * @typedef {{ r: number, g: number, b: number, a: number }} RgbaColor
 * @typedef {{ r: number, g: number, b: number }} RgbColor
 * @typedef {{ l: number, chroma: number } & RgbaColor} ColorAnalysis
 * @typedef {{ info: RgbaColor, fromShorthand: boolean }} ExtractedColor
 */

/** @type {Record<string, [number, number, number, number]>} */
const NAMED_COLORS = {
  transparent: [0, 0, 0, 0],
  white: [255, 255, 255, 1],
  black: [0, 0, 0, 1],
  red: [255, 0, 0, 1],
  green: [0, 128, 0, 1],
  lime: [0, 255, 0, 1],
  blue: [0, 0, 255, 1],
  yellow: [255, 255, 0, 1],
  cyan: [0, 255, 255, 1],
  aqua: [0, 255, 255, 1],
  magenta: [255, 0, 255, 1],
  fuchsia: [255, 0, 255, 1],
  gray: [128, 128, 128, 1],
  grey: [128, 128, 128, 1],
  silver: [192, 192, 192, 1],
  maroon: [128, 0, 0, 1],
  olive: [128, 128, 0, 1],
  teal: [0, 128, 128, 1],
  navy: [0, 0, 128, 1],
  purple: [128, 0, 128, 1],
  orange: [255, 165, 0, 1],
  ivory: [255, 255, 240, 1],
  beige: [245, 245, 220, 1]
};

/**
 * @param {number} n
 * @returns {number}
 */
const clampByte = (n) => Math.max(0, Math.min(255, Math.round(n)));

/**
 * @param {number} n
 * @returns {number}
 */
const clampAlpha = (n) => Math.max(0, Math.min(1, Number.isFinite(n) ? n : 1));

/**
 * @param {unknown} token
 * @returns {number}
 */
function parseAlphaToken(token) {
  const text = String(token ?? '').trim();
  if (!text) return 1;
  if (text.endsWith('%')) {
    const n = parseFloat(text.slice(0, -1));
    return Number.isFinite(n) ? clampAlpha(n / 100) : 1;
  }
  const n = parseFloat(text);
  return Number.isFinite(n) ? clampAlpha(n) : 1;
}

/**
 * @param {unknown} token
 * @returns {number | null}
 */
function parseChannel(token) {
  const text = String(token ?? '').trim();
  if (text.endsWith('%')) {
    const n = parseFloat(text.slice(0, -1));
    return Number.isFinite(n) ? clampByte((n / 100) * 255) : null;
  }
  const n = parseFloat(text);
  return Number.isFinite(n) ? clampByte(n) : null;
}

/**
 * @param {number} h
 * @param {number} s
 * @param {number} l
 * @returns {RgbColor}
 */
function hslToRgb(h, s, l) {
  const hue = ((h % 360) + 360) % 360;
  const sat = Math.max(0, Math.min(1, s));
  const light = Math.max(0, Math.min(1, l));
  const c = (1 - Math.abs(2 * light - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = light - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) [r, g, b] = [c, x, 0];
  else if (hue < 120) [r, g, b] = [x, c, 0];
  else if (hue < 180) [r, g, b] = [0, c, x];
  else if (hue < 240) [r, g, b] = [0, x, c];
  else if (hue < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return {
    r: clampByte((r + m) * 255),
    g: clampByte((g + m) * 255),
    b: clampByte((b + m) * 255)
  };
}

/**
 * @param {string} inner
 * @returns {{ parts: string[], alpha: number } | null}
 */
function splitColorArgs(inner) {
  let alpha = 1;
  let parts;
  if (inner.includes('/')) {
    const [colorPart, alphaPart] = inner.split('/');
    alpha = parseAlphaToken(alphaPart);
    parts = colorPart.trim().split(/[\s,]+/).filter(Boolean);
  } else if (inner.includes(',')) {
    const arr = inner.split(',').map((part) => part.trim()).filter(Boolean);
    if (arr.length >= 4) alpha = parseAlphaToken(arr[3]);
    parts = arr.slice(0, 3);
  } else {
    const arr = inner.trim().split(/\s+/).filter(Boolean);
    if (arr.length >= 4) alpha = parseAlphaToken(arr[3]);
    parts = arr.slice(0, 3);
  }
  return parts.length < 3 ? null : { parts, alpha };
}

/**
 * @param {string} inner
 * @returns {RgbaColor | null}
 */
function parseRgbBody(inner) {
  const parsed = splitColorArgs(inner);
  if (!parsed) return null;
  const { parts, alpha } = parsed;
  const r = parseChannel(parts[0]);
  const g = parseChannel(parts[1]);
  const b = parseChannel(parts[2]);
  if (r == null || g == null || b == null) return null;
  return { r, g, b, a: clampAlpha(alpha) };
}

/**
 * @param {string} inner
 * @returns {RgbaColor | null}
 */
function parseHslBody(inner) {
  const parsed = splitColorArgs(inner);
  if (!parsed) return null;
  const { parts, alpha } = parsed;
  const h = parseAngleDeg(parts[0]);
  const s = parseFloat(parts[1]);
  const l = parseFloat(parts[2]);
  if (h == null || !Number.isFinite(s) || !Number.isFinite(l)) return null;
  const rgb = hslToRgb(h, s / 100, l / 100);
  return { ...rgb, a: clampAlpha(alpha) };
}

/**
 * @param {string} inner
 * @returns {RgbaColor | null}
 */
function parseOklchBody(inner) {
  let alpha = 1;
  const [colorPart, alphaPart] = inner.split('/');
  if (alphaPart != null) alpha = parseAlphaToken(alphaPart);
  const parts = colorPart.trim().split(/[\s,]+/).filter(Boolean);
  if (parts.length < 3) return null;
  const lRaw = parts[0];
  const L = lRaw.endsWith('%') ? parseFloat(lRaw) / 100 : parseFloat(lRaw);
  const cRaw = parts[1];
  const C = cRaw.endsWith('%') ? (parseFloat(cRaw) / 100) * 0.4 : parseFloat(cRaw);
  const H = parseAngleDeg(parts[2]);
  if (!Number.isFinite(L) || !Number.isFinite(C) || H == null) return null;
  const rgb = hexToRgb(oklchToHex(L, C, H));
  if (!rgb) return null;
  return { ...rgb, a: clampAlpha(alpha) };
}

/**
 * Parses common CSS color syntaxes into { r, g, b, a }.
 *
 * @param {unknown} raw
 * @returns {RgbaColor | null}
 */
export function parseCssColor(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.replace(/!important/gi, '').trim();
  if (!text) return null;
  const lower = text.toLowerCase();
  if (NAMED_COLORS[lower]) {
    const [r, g, b, a] = NAMED_COLORS[lower];
    return { r, g, b, a };
  }
  if (text.startsWith('#')) {
    const rgb = hexToRgb(text);
    if (!rgb) return null;
    let alpha = 1;
    const digits = text.replace(/^#/, '');
    if (digits.length === 4) {
      alpha = parseInt(digits[3] + digits[3], 16) / 255;
    } else if (digits.length === 8) {
      alpha = parseInt(digits.slice(6, 8), 16) / 255;
    }
    return { ...rgb, a: clampAlpha(alpha) };
  }

  const fn = /^(rgba?|hsla?)\(([\s\S]*)\)$/i.exec(text);
  if (fn) {
    const name = fn[1].toLowerCase();
    if (name === 'rgb' || name === 'rgba') return parseRgbBody(fn[2]);
    return parseHslBody(fn[2]);
  }
  if (/^oklch\(([\s\S]*)\)$/i.test(text)) {
    const inner = text.slice(text.indexOf('(') + 1, -1);
    return parseOklchBody(inner);
  }
  return null;
}

/**
 * @param {RgbaColor} info
 * @returns {ColorAnalysis}
 */
export function analyzeColor(info) {
  const rn = info.r / 255;
  const gn = info.g / 255;
  const bn = info.b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  return {
    ...info,
    l,
    chroma: (max - min) * 255
  };
}

/**
 * @param {{ r: number, g: number, b: number }} a
 * @param {{ r: number, g: number, b: number }} b
 * @returns {number}
 */
export function colorDistance(a, b) {
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

/**
 * @param {string} color
 * @param {number | null | undefined} [alpha]
 * @returns {string}
 */
export function formatColorValue(color, alpha) {
  const a = alpha == null ? 1 : clampAlpha(alpha);
  if (a >= 0.995) return color;
  const rgb = parseCssColor(color);
  if (!rgb) return color;
  const alphaText = Number(a.toFixed(3));
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alphaText})`;
}

/**
 * @param {unknown} value
 * @param {string} fallback
 * @returns {string}
 */
export function normalizeThemeColor(value, fallback) {
  const parsed = parseCssColor(value);
  if (!parsed) return fallback;
  // Keep the caller's format (e.g. #fff or rgb(...)); downstream mapping parses it.
  return String(value).replace(/!important/gi, '').trim();
}

/**
 * @param {string | null | undefined} raw
 * @returns {ExtractedColor | null}
 */
export function extractColorToken(raw) {
  if (!raw) return null;
  const direct = parseCssColor(raw);
  if (direct) return { info: direct, fromShorthand: false };
  const text = String(raw).replace(/!important/gi, '').trim();
  if (/^(?:linear|radial|conic|repeating-linear|repeating-radial)-gradient\s*\(/i.test(text)) return null;
  if (/^url\s*\(/i.test(text)) return null;
  const fnMatch = text.match(/(?:rgba?|hsla?|oklch)\([^()]*\)|#[0-9a-fA-F]{3,8}\b/i);
  if (fnMatch) {
    const info = parseCssColor(fnMatch[0]);
    if (info) return { info, fromShorthand: true };
  }
  for (const token of text.split(/\s+/)) {
    const lower = token.toLowerCase();
    if (NAMED_COLORS[lower] && lower !== 'transparent') {
      const info = parseCssColor(lower);
      if (info) return { info, fromShorthand: true };
    }
  }
  return null;
}
