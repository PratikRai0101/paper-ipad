/**
 * Remix color-role mapping and theme value readers.
 * Maps concrete CSS colors to semantic theme roles and reads element styles
 * independently of whether they come from computed styles or mock objects.
 */

import { analyzeColor, colorDistance, extractColorToken, parseCssColor } from './color-math.js';
import { getAttr, getStyleProp } from './dom.js';

/**
 * @typedef {{ r: number, g: number, b: number, a: number }} RgbaColor
 * @typedef {{ l: number, chroma: number } & RgbaColor} ColorAnalysis
 * @typedef {{
 *   colors: Record<string, string>,
 *   fonts: Record<string, string>,
 *   mode?: string,
 *   radius?: string,
 *   radiusPill?: string
 * }} ThemeLike
 * @typedef {{
 *   rootBg?: ColorAnalysis | null,
 *   rootBgIsDark?: boolean,
 *   isRoot?: boolean,
 *   bgRole?: string | null,
 *   isSvg?: boolean
 * }} RoleContext
 * @typedef {{ role: string, color: string }} RoleMapping
 * @typedef {import('./dom.js').RemixNode} RemixNode
 */

/**
 * @param {RgbaColor} info
 * @param {ThemeLike} theme
 * @param {RoleContext} ctx
 * @returns {RoleMapping}
 */
export function mapBackground(info, theme, ctx) {
  const color = analyzeColor(info);
  if (color.chroma >= 28) {
    if (color.l > 0.76 && color.chroma < 130) {
      return { role: 'accentSoft', color: theme.colors.accentSoft };
    }
    return { role: 'accent', color: theme.colors.accent };
  }

  if (color.l >= 0.76) {
    if (ctx.isRoot) return { role: 'surface', color: theme.colors.surface };
    if (ctx.rootBg && colorDistance(color, ctx.rootBg) < 18) {
      return { role: 'surface', color: theme.colors.surface };
    }
    return { role: 'surfaceAlt', color: theme.colors.surfaceAlt };
  }

  if (color.l <= 0.28) {
    if (ctx.rootBg && ctx.rootBgIsDark) {
      if (colorDistance(color, ctx.rootBg) < 18) return { role: 'surface', color: theme.colors.surface };
      return { role: 'surfaceAlt', color: theme.colors.surfaceAlt };
    }
    return { role: 'ink', color: theme.colors.ink };
  }

  if (ctx.isRoot) return { role: 'surface', color: theme.colors.surface };
  return { role: 'surfaceAlt', color: theme.colors.surfaceAlt };
}

/**
 * @param {RgbaColor} info
 * @param {RoleContext} ctx
 * @param {ThemeLike} theme
 * @returns {RoleMapping}
 */
export function mapText(info, ctx, theme) {
  const color = analyzeColor(info);
  if (color.chroma >= 28) {
    return { role: 'accent', color: theme.colors.accent };
  }
  const bgRole = ctx.bgRole;
  if (bgRole === 'accent') return { role: 'onAccent', color: theme.colors.accentInk };
  if (bgRole === 'accentSoft') return { role: 'onAccentSoft', color: theme.colors.ink };
  if (bgRole === 'ink') return { role: 'onInk', color: theme.colors.surface };
  if (color.l >= 0.8) {
    if (!bgRole) return { role: 'lightText', color: theme.mode === 'dark' ? theme.colors.ink : theme.colors.surface };
    return { role: 'ink', color: theme.colors.ink };
  }
  if (color.l <= 0.36) return { role: 'ink', color: theme.colors.ink };
  return { role: 'muted', color: theme.colors.muted };
}

/**
 * @param {RgbaColor} info
 * @param {ThemeLike} theme
 * @returns {RoleMapping}
 */
export function mapBorder(info, theme) {
  const color = analyzeColor(info);
  if (color.chroma >= 28) return { role: 'accent', color: theme.colors.accent };
  if (color.l >= 0.72) return { role: 'border', color: theme.colors.border };
  return { role: 'borderStrong', color: theme.colors.borderStrong };
}

/**
 * @param {RgbaColor} info
 * @param {RoleContext} ctx
 * @param {ThemeLike} theme
 * @returns {RoleMapping}
 */
export function mapSvgColor(info, ctx, theme) {
  const color = analyzeColor(info);
  if (color.chroma >= 28) return { role: 'accent', color: theme.colors.accent };
  if (color.l <= 0.42) return { role: 'ink', color: theme.colors.ink };
  if (color.l >= 0.78) {
    const bgRole = ctx.bgRole;
    if (bgRole === 'accent') return { role: 'onAccent', color: theme.colors.accentInk };
    if (bgRole === 'ink') return { role: 'onInk', color: theme.colors.surface };
    return { role: 'surface', color: theme.mode === 'dark' ? theme.colors.ink : theme.colors.surface };
  }
  return { role: 'muted', color: theme.colors.muted };
}

/**
 * @param {RemixNode} el
 * @returns {{ raw: string, info: RgbaColor, fromShorthand: boolean } | null}
 */
export function readBackground(el) {
  const rawColor = getStyleProp(el, 'background-color');
  if (rawColor) {
    const parsed = parseCssColor(rawColor);
    if (parsed) return { raw: rawColor, info: parsed, fromShorthand: false };
  }
  const shorthand = getStyleProp(el, 'background');
  if (shorthand) {
    const found = extractColorToken(shorthand);
    if (found) return { raw: shorthand, info: found.info, fromShorthand: true };
  }
  return null;
}

/**
 * @param {RemixNode} el
 * @returns {{ raw: string, info: RgbaColor } | null}
 */
export function readTextColor(el) {
  const raw = getStyleProp(el, 'color');
  if (!raw) return null;
  const info = parseCssColor(raw);
  return info ? { raw, info } : null;
}

/**
 * @param {RemixNode} el
 * @returns {{ raw: string, info: RgbaColor } | null}
 */
export function readBorderColor(el) {
  for (const prop of ['border-color', 'border-top-color']) {
    const raw = getStyleProp(el, prop);
    if (!raw) continue;
    const found = extractColorToken(raw);
    if (found) return { raw, info: found.info };
  }
  const shorthand = getStyleProp(el, 'border');
  if (shorthand) {
    const found = extractColorToken(shorthand);
    if (found) return { raw: shorthand, info: found.info };
  }
  return null;
}

/**
 * @param {RemixNode} el
 * @param {string} tag
 * @param {string} classes
 * @returns {boolean}
 */
export function isDisplayElement(el, tag, classes) {
  if (['H1', 'H2', 'H3', 'H4', 'H5', 'H6'].includes(tag)) return true;
  if (/\b(display|heading|headline|hero|serif|title)\b/i.test(classes)) return true;
  const role = getAttr(el, 'data-remix-role') || getAttr(el, 'data-role');
  if (role && /^(display|heading|title|hero)$/i.test(role)) return true;
  const fontSize = parseFloat(getStyleProp(el, 'font-size'));
  return Number.isFinite(fontSize) && fontSize >= 28;
}

/**
 * @param {string} tag
 * @param {string} classes
 * @param {string} oldFont
 * @returns {boolean}
 */
export function isMonoElement(tag, classes, oldFont) {
  if (['CODE', 'PRE', 'KBD', 'SAMP'].includes(tag)) return true;
  if (/\b(mono|code|terminal|kbd|pre)\b/i.test(classes)) return true;
  return /mono|courier|menlo|monaco|consolas/i.test(oldFont);
}

/**
 * @param {string | null | undefined} raw
 * @param {ThemeLike} theme
 * @returns {string}
 */
export function mapRadius(raw, theme) {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  if (text.includes('50%')) return '50%';
  const first = parseFloat(text);
  if (!Number.isFinite(first)) return theme.radius || '8px';
  if (text.includes('%')) return theme.radius || '8px';
  if (first >= 100) return theme.radiusPill || '999px';
  return theme.radius || '8px';
}

export const SKIP_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'LINK',
  'META',
  'TITLE',
  'CANVAS',
  'IMG',
  'IMAGE',
  'VIDEO',
  'AUDIO',
  'IFRAME',
  'OBJECT',
  'EMBED',
  'PICTURE',
  'SOURCE',
  'TRACK',
  'TEMPLATE',
  'NOSCRIPT'
]);

export const SVG_PRESENTATION_ATTRS = ['fill', 'stroke', 'stop-color', 'flood-color', 'lighting-color', 'color'];
export const SVG_SKIP_COLOR = /^(?:none|currentcolor|inherit|initial|unset|transparent|context-[a-z-]+|url\s*\()/i;
