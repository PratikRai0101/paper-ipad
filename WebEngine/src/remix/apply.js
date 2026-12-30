/**
 * Applies a resolved Remix theme to a cloned element subtree: colors, font
 * families and corner radii only, leaving layout, shaders, images and SVG
 * structure intact.
 */

import { REMIX_THEMES } from './themes.js';
import { analyzeColor, formatColorValue, normalizeThemeColor, parseCssColor } from './color-math.js';
import { childElements, getAttr, getClassName, getStyleProp, isShaderNode, setAttr, setStyleProp } from './dom.js';
import {
  SKIP_TAGS,
  SVG_PRESENTATION_ATTRS,
  SVG_SKIP_COLOR,
  isDisplayElement,
  isMonoElement,
  mapBackground,
  mapBorder,
  mapRadius,
  mapSvgColor,
  mapText,
  readBackground,
  readBorderColor,
  readTextColor
} from './mapping.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** @typedef {import('./themes.js').RemixTheme} RemixTheme */
/** @typedef {import('./dom.js').RemixNode} RemixNode */
/** @typedef {import('./mapping.js').ColorAnalysis} ColorAnalysis */
/** @typedef {import('./mapping.js').RoleContext} RoleContext */
/** @typedef {import('./mapping.js').ThemeLike} ThemeLike */
/** @typedef {{ role: string, color: string }} RoleMapping */
/** @typedef {{ info: { r: number, g: number, b: number, a: number }, raw?: string, fromShorthand?: boolean }} ColorEntry */
/** @typedef {{ seen: Set<RemixNode>, rootBg: ColorAnalysis | null, rootBgIsDark: boolean }} WalkState */

/**
 * @param {string} raw
 * @param {RoleContext} rootCtx
 * @param {ThemeLike} theme
 * @param {(info: { r: number, g: number, b: number, a: number }, ctx: RoleContext, theme: ThemeLike) => RoleMapping} mapFn
 * @returns {string | null}
 */
function remapSvgPaint(raw, rootCtx, theme, mapFn) {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || SVG_SKIP_COLOR.test(trimmed) || trimmed.includes('var(')) return null;
  const info = parseCssColor(trimmed);
  if (!info || info.a <= 0.001) return null;
  const mapped = mapFn(info, rootCtx, theme);
  return formatColorValue(mapped.color, info.a);
}

/**
 * @param {RemixNode | null | undefined} el
 * @param {RoleContext} parentCtx
 * @param {boolean} isRoot
 * @param {ThemeLike & { id: string }} theme
 * @param {WalkState} state
 * @returns {void}
 */
function walkElement(el, parentCtx, isRoot, theme, state) {
  if (!el || typeof el !== 'object' || state.seen.has(el)) return;
  state.seen.add(el);

  const tag = String(el.tagName || el.localName || '').toUpperCase();
  const classes = getClassName(el);
  if (SKIP_TAGS.has(tag)) return;
  if (/\bab-label\b/.test(classes)) return;
  if (isShaderNode(el)) return;

  const isSvg = el.namespaceURI === SVG_NS || tag === 'SVG' || Boolean(parentCtx.isSvg);
  /** @type {RoleContext} */
  const rootCtx = {
    rootBg: state.rootBg,
    rootBgIsDark: state.rootBgIsDark,
    isRoot,
    bgRole: parentCtx.bgRole || null,
    isSvg
  };

  // --- Capture original values before any mutation --------------------
  const oldBg = isSvg ? null : readBackground(el);
  const oldText = readTextColor(el);
  const oldBorder = isSvg ? null : readBorderColor(el);
  const oldFontFamily = getStyleProp(el, 'font-family');
  const oldRadius = isSvg ? '' : getStyleProp(el, 'border-radius');
  const cornerProps = ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'];
  const oldCorners = isSvg ? [] : cornerProps.map((prop) => ({ prop, value: getStyleProp(el, prop) })).filter((item) => item.value);
  const oldFill = isSvg ? getStyleProp(el, 'fill') : '';
  const oldStroke = isSvg ? getStyleProp(el, 'stroke') : '';

  // --- Background -----------------------------------------------------
  /** @type {RoleMapping | null} */
  let mappedBg = null;
  if (oldBg && oldBg.info.a > 0.001) {
    mappedBg = mapBackground(oldBg.info, theme, rootCtx);
  } else if (isRoot && !isSvg) {
    mappedBg = { role: 'surface', color: theme.colors.surface };
  }
  if (mappedBg && !isSvg) {
    const alpha = oldBg && oldBg.info.a > 0.001 ? oldBg.info.a : 1;
    setStyleProp(el, 'background-color', formatColorValue(mappedBg.color, alpha));
  }
  const bgRole = mappedBg ? mappedBg.role : parentCtx.bgRole || null;
  rootCtx.bgRole = bgRole;

  // --- Text color -----------------------------------------------------
  if (oldText && oldText.info.a > 0.001) {
    const mapped = mapText(oldText.info, rootCtx, theme);
    setStyleProp(el, 'color', formatColorValue(mapped.color, oldText.info.a));
  } else if (isRoot && !isSvg) {
    setStyleProp(el, 'color', theme.colors.ink);
  }

  // --- Border / outline colors ---------------------------------------
  if (oldBorder && oldBorder.info.a > 0.001) {
    const mapped = mapBorder(oldBorder.info, theme);
    setStyleProp(el, 'border-color', formatColorValue(mapped.color, oldBorder.info.a));
  }
  const oldOutline = !isSvg ? getStyleProp(el, 'outline-color') : '';
  if (oldOutline) {
    const info = parseCssColor(oldOutline);
    if (info && info.a > 0.001) {
      const mapped = mapBorder(info, theme);
      setStyleProp(el, 'outline-color', formatColorValue(mapped.color, info.a));
    }
  }

  // --- Fonts ----------------------------------------------------------
  if (!isSvg) {
    const iconFont = /(awesome|material|icon|symbol|glyph|fontello)/i.test(oldFontFamily);
    if (!iconFont) {
      const display = isDisplayElement(el, tag, classes);
      const mono = isMonoElement(tag, classes, oldFontFamily);
      let font = theme.fonts.body;
      if (mono) font = theme.fonts.mono || theme.fonts.body;
      else if (display) font = theme.fonts.display || theme.fonts.body;
      if (font) setStyleProp(el, 'font-family', font);
    }
  }

  // --- Corner radii ---------------------------------------------------
  if (!isSvg && oldRadius) {
    const mapped = mapRadius(oldRadius, theme);
    if (mapped) setStyleProp(el, 'border-radius', mapped);
  } else if (!isSvg && oldCorners.length) {
    for (const corner of oldCorners) {
      const mapped = mapRadius(corner.value, theme);
      if (mapped) setStyleProp(el, corner.prop, mapped);
    }
  }
  // --- SVG paint attributes & styles (structure untouched) ------------
  if (isSvg) {
    for (const attr of SVG_PRESENTATION_ATTRS) {
      const raw = getAttr(el, attr);
      if (typeof raw !== 'string') continue;
      const value = remapSvgPaint(raw, rootCtx, theme, attr === 'color' ? mapText : mapSvgColor);
      if (value != null && value !== raw) setAttr(el, attr, value);
    }
    for (const [prop, raw] of [
      ['fill', oldFill],
      ['stroke', oldStroke]
    ]) {
      const value = remapSvgPaint(raw, rootCtx, theme, mapSvgColor);
      if (value != null) setStyleProp(el, prop, value);
    }
  }

  // --- Shader / metadata dataset marker on the root -------------------
  if (isRoot && el.dataset) {
    try {
      el.dataset.remixTheme = theme.id;
    } catch {
      // Ignore read-only datasets.
    }
  }

  for (const child of childElements(el)) {
    walkElement(child, rootCtx, false, theme, state);
  }
}

/**
 * @param {string | RemixTheme | null | undefined} theme
 * @returns {(RemixTheme & { colors: Record<string, string>, fonts: Record<string, string>, id: string, label: string, mode: string, radius: string, radiusPill: string }) | null}
 */
function resolveTheme(theme) {
  const input = typeof theme === 'string' ? REMIX_THEMES.find((entry) => entry.id === theme) : theme;
  if (!input || typeof input !== 'object') return null;
  /** @type {RemixTheme} */
  const base = REMIX_THEMES.find((entry) => entry.id === input.id) || {};
  const rawColors = {
    ...(base.colors || {}),
    ...(input.colors || {})
  };
  const surface = normalizeThemeColor(rawColors.surface, '#FFFFFF');
  const surfaceAlt = normalizeThemeColor(rawColors.surfaceAlt, surface);
  const ink = normalizeThemeColor(rawColors.ink, '#111111');
  const accent = normalizeThemeColor(rawColors.accent, '#2563EB');
  const colors = {
    surface,
    surfaceAlt,
    ink,
    muted: normalizeThemeColor(rawColors.muted, ink),
    accent,
    accentInk: normalizeThemeColor(rawColors.accentInk, '#FFFFFF'),
    accentSoft: normalizeThemeColor(rawColors.accentSoft, surfaceAlt),
    border: normalizeThemeColor(rawColors.border, surfaceAlt),
    borderStrong: normalizeThemeColor(rawColors.borderStrong, ink)
  };
  const rawFonts = { ...(base.fonts || {}), ...(input.fonts || {}) };
  const fallbackFont = "'Inter', -apple-system, BlinkMacSystemFont, sans-serif";
  const fonts = {
    display: rawFonts.display || fallbackFont,
    body: rawFonts.body || fallbackFont,
    mono: rawFonts.mono || "'JetBrains Mono', 'SF Mono', ui-monospace, monospace"
  };
  return {
    ...base,
    ...input,
    id: input.id || base.id || 'custom',
    label: input.label || base.label || 'Custom',
    mode: input.mode || base.mode || 'light',
    colors,
    fonts,
    radius: input.radius || base.radius || '8px',
    radiusPill: input.radiusPill || base.radiusPill || '999px'
  };
}

/**
 * Applies a remix theme to a cloned element subtree. Only colors, font
 * families and corner radii are overridden; layout, shader nodes, images and
 * SVG structure are left intact.
 *
 * @param {RemixNode | null | undefined} cloneEl
 * @param {string | RemixTheme | null | undefined} theme
 * @returns {RemixNode | null | undefined}
 */
export function applyRemixThemeToClone(cloneEl, theme) {
  if (!cloneEl) return cloneEl;
  const resolved = resolveTheme(theme);
  if (!resolved) return cloneEl;

  const rootBgEntry = cloneEl.nodeType === 1 || cloneEl.tagName ? readBackground(cloneEl) : null;
  const rootBg = rootBgEntry && rootBgEntry.info.a > 0.001 ? analyzeColor(rootBgEntry.info) : null;
  /** @type {WalkState} */
  const state = {
    seen: new Set(),
    rootBg,
    rootBgIsDark: rootBg ? rootBg.l <= 0.34 : false
  };
  walkElement(cloneEl, { isSvg: false, bgRole: null }, true, resolved, state);
  return cloneEl;
}
