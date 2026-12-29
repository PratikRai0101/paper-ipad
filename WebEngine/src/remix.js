/**
 * Offline Selection -> Remix Engine.
 * Applies a curated design direction (palette, type pairing, radii) to a
 * cloned DOM subtree without touching layout, shaders, images or SVG structure.
 */

import { hexToRgb, oklchToHex } from './tokens-expr.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Eight distinct design directions. `colors.surface`, `colors.ink` and
 * `colors.accent` are the three anchor colors of each direction; supporting
 * tones keep borders, muted text and nested panels coherent.
 */
export const REMIX_THEMES = [
  {
    id: 'editorial-serif',
    label: 'Editorial Serif',
    description: 'Warm paper, generous serif headlines and a terracotta accent.',
    mode: 'light',
    colors: {
      surface: '#F7F4EC',
      surfaceAlt: '#EFEAE0',
      ink: '#1A1917',
      muted: '#6B665E',
      accent: '#B85032',
      accentInk: '#FFFBF4',
      accentSoft: '#F3E3DC',
      border: '#DED7CB',
      borderStrong: '#1A1917'
    },
    fonts: {
      display: "'Newsreader', 'New York', Georgia, 'Times New Roman', serif",
      body: "'Newsreader', 'New York', Georgia, 'Times New Roman', serif",
      mono: "'JetBrains Mono', 'SF Mono', ui-monospace, monospace"
    },
    radius: '4px',
    radiusPill: '999px',
    borderWidth: '1px',
    shadow: '0 1px 2px rgba(26, 25, 23, 0.08)'
  },
  {
    id: 'swiss-minimal',
    label: 'Swiss Minimal',
    description: 'Crisp white, razor-sharp edges and a confident cobalt accent.',
    mode: 'light',
    colors: {
      surface: '#FFFFFF',
      surfaceAlt: '#F5F5F5',
      ink: '#111111',
      muted: '#6B7280',
      accent: '#2563EB',
      accentInk: '#FFFFFF',
      accentSoft: '#EFF6FF',
      border: '#E5E7EB',
      borderStrong: '#111111'
    },
    fonts: {
      display: "'Inter', 'SF Pro Display', -apple-system, BlinkMacSystemFont, sans-serif",
      body: "'Inter', 'SF Pro Text', -apple-system, BlinkMacSystemFont, sans-serif",
      mono: "'JetBrains Mono', 'SF Mono', ui-monospace, monospace"
    },
    radius: '0px',
    radiusPill: '999px',
    borderWidth: '1px',
    shadow: 'none'
  },
  {
    id: 'neo-brutalist-mono',
    label: 'Neo-Brutalist Mono',
    description: 'Alabaster canvas, pitch-black bold borders and acid-lime pops.',
    mode: 'light',
    colors: {
      surface: '#F4F4F0',
      surfaceAlt: '#E8E8E2',
      ink: '#0D0D0D',
      muted: '#525252',
      accent: '#84CC16',
      accentInk: '#0D0D0D',
      accentSoft: '#ECFCCB',
      border: '#0D0D0D',
      borderStrong: '#0D0D0D'
    },
    fonts: {
      display: "'JetBrains Mono', 'SF Mono', ui-monospace, monospace",
      body: "'JetBrains Mono', 'SF Mono', ui-monospace, monospace",
      mono: "'JetBrains Mono', 'SF Mono', ui-monospace, monospace"
    },
    radius: '0px',
    radiusPill: '999px',
    borderWidth: '2px',
    shadow: '4px 4px 0 0 #0D0D0D'
  },
  {
    id: 'soft-glass',
    label: 'Soft Glass',
    description: 'Cool misty panels, pillowy radii and an iris accent.',
    mode: 'light',
    colors: {
      surface: '#F1F5F9',
      surfaceAlt: '#E2E8F0',
      ink: '#0F172A',
      muted: '#64748B',
      accent: '#6366F1',
      accentInk: '#FFFFFF',
      accentSoft: '#E0E7FF',
      border: '#CBD5E1',
      borderStrong: '#0F172A'
    },
    fonts: {
      display: "'Plus Jakarta Sans', 'SF Pro Display', -apple-system, BlinkMacSystemFont, sans-serif",
      body: "'Plus Jakarta Sans', 'SF Pro Text', -apple-system, BlinkMacSystemFont, sans-serif",
      mono: "'JetBrains Mono', 'SF Mono', ui-monospace, monospace"
    },
    radius: '20px',
    radiusPill: '999px',
    borderWidth: '1px',
    shadow: '0 12px 32px rgba(15, 23, 42, 0.08)'
  },
  {
    id: 'midnight-studio',
    label: 'Midnight Studio',
    description: 'Obsidian dark studio with ivory type and an amber glow.',
    mode: 'dark',
    colors: {
      surface: '#111318',
      surfaceAlt: '#1B1E25',
      ink: '#F5F5F7',
      muted: '#9CA3AF',
      accent: '#F59E0B',
      accentInk: '#18130A',
      accentSoft: '#2A2114',
      border: '#2A2E38',
      borderStrong: '#F5F5F7'
    },
    fonts: {
      display: "'Space Grotesk', 'SF Pro Display', -apple-system, BlinkMacSystemFont, sans-serif",
      body: "'Space Grotesk', 'SF Pro Text', -apple-system, BlinkMacSystemFont, sans-serif",
      mono: "'JetBrains Mono', 'SF Mono', ui-monospace, monospace"
    },
    radius: '12px',
    radiusPill: '999px',
    borderWidth: '1px',
    shadow: '0 16px 40px rgba(0, 0, 0, 0.45)'
  },
  {
    id: 'botanical-calm',
    label: 'Botanical Calm',
    description: 'Sage paper, forest ink, emerald accents and soft botanical serifs.',
    mode: 'light',
    colors: {
      surface: '#F2F5F0',
      surfaceAlt: '#E8EEE4',
      ink: '#1A2E22',
      muted: '#5A6B5F',
      accent: '#10B981',
      accentInk: '#052E1A',
      accentSoft: '#DCFCE7',
      border: '#CBD5C8',
      borderStrong: '#1A2E22'
    },
    fonts: {
      display: "'Fraunces', Georgia, 'Times New Roman', serif",
      body: "'DM Sans', -apple-system, BlinkMacSystemFont, sans-serif",
      mono: "'JetBrains Mono', 'SF Mono', ui-monospace, monospace"
    },
    radius: '16px',
    radiusPill: '999px',
    borderWidth: '1px',
    shadow: '0 10px 26px rgba(26, 46, 34, 0.08)'
  },
  {
    id: 'warm-sand',
    label: 'Warm Sand',
    description: 'Dune-toned canvas, espresso text and display serif accents.',
    mode: 'light',
    colors: {
      surface: '#FBF7F0',
      surfaceAlt: '#F4ECE0',
      ink: '#2C221E',
      muted: '#7A6A60',
      accent: '#C2410C',
      accentInk: '#FFF8F2',
      accentSoft: '#FDEBE0',
      border: '#E2D5C3',
      borderStrong: '#2C221E'
    },
    fonts: {
      display: "'Instrument Serif', Georgia, 'Times New Roman', serif",
      body: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
      mono: "'JetBrains Mono', 'SF Mono', ui-monospace, monospace"
    },
    radius: '10px',
    radiusPill: '999px',
    borderWidth: '1px',
    shadow: '0 8px 22px rgba(44, 34, 30, 0.08)'
  },
  {
    id: 'cobalt-blueprint',
    label: 'Cobalt Blueprint',
    description: 'Ice-blue drafting paper, navy ink, electric cobalt and mono details.',
    mode: 'light',
    colors: {
      surface: '#EFF6FF',
      surfaceAlt: '#E2EEFF',
      ink: '#0B1B3B',
      muted: '#5B6B8C',
      accent: '#1D4ED8',
      accentInk: '#FFFFFF',
      accentSoft: '#DBEAFE',
      border: '#BFDBFE',
      borderStrong: '#0B1B3B'
    },
    fonts: {
      display: "'IBM Plex Sans', 'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
      body: "'IBM Plex Sans', 'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
      mono: "'IBM Plex Mono', 'SF Mono', ui-monospace, monospace"
    },
    radius: '6px',
    radiusPill: '999px',
    borderWidth: '1px',
    shadow: '0 6px 18px rgba(11, 27, 59, 0.08)'
  }
];

/* ------------------------------------------------------------------ */
/* Color parsing & analysis                                            */
/* ------------------------------------------------------------------ */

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

const NON_COLOR_KEYWORDS = new Set([
  'none',
  'currentcolor',
  'inherit',
  'initial',
  'unset',
  'revert',
  'auto',
  'solid',
  'dashed',
  'dotted',
  'double',
  'groove',
  'ridge',
  'inset',
  'outset',
  'hidden',
  'url'
]);

const clampByte = (n) => Math.max(0, Math.min(255, Math.round(n)));
const clampAlpha = (n) => Math.max(0, Math.min(1, Number.isFinite(n) ? n : 1));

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

function parseChannel(token) {
  const text = String(token ?? '').trim();
  if (text.endsWith('%')) {
    const n = parseFloat(text.slice(0, -1));
    return Number.isFinite(n) ? clampByte((n / 100) * 255) : null;
  }
  const n = parseFloat(text);
  return Number.isFinite(n) ? clampByte(n) : null;
}

function parseHueDeg(token) {
  const text = String(token ?? '').trim().toLowerCase();
  const match = /^(-?(?:\d+\.?\d*|\.\d+))(deg|rad|turn|grad)?$/.exec(text);
  if (!match) return null;
  let value = Number(match[1]);
  const unit = match[2] || 'deg';
  if (unit === 'rad') value = (value * 180) / Math.PI;
  else if (unit === 'turn') value *= 360;
  else if (unit === 'grad') value *= 0.9;
  return value;
}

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

function parseRgbBody(inner) {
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
  if (parts.length < 3) return null;
  const r = parseChannel(parts[0]);
  const g = parseChannel(parts[1]);
  const b = parseChannel(parts[2]);
  if (r == null || g == null || b == null) return null;
  return { r, g, b, a: clampAlpha(alpha) };
}

function parseHslBody(inner) {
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
  if (parts.length < 3) return null;
  const h = parseHueDeg(parts[0]);
  const s = parseFloat(parts[1]);
  const l = parseFloat(parts[2]);
  if (h == null || !Number.isFinite(s) || !Number.isFinite(l)) return null;
  const rgb = hslToRgb(h, s / 100, l / 100);
  return { ...rgb, a: clampAlpha(alpha) };
}

function parseOklchBody(inner) {
  let alpha = 1;
  const [colorPart, alphaPart] = inner.split('/');
  if (alphaPart != null) alpha = parseAlphaToken(alphaPart);
  const parts = colorPart.trim().split(/[\s,]+/).filter(Boolean);
  if (parts.length < 3) return null;
  const lRaw = parts[0];
  const L = lRaw.endsWith('%') ? parseFloat(lRaw) / 100 : parseFloat(lRaw);
  const C = parseFloat(parts[1].replace('%', ''));
  const H = parseHueDeg(parts[2]);
  if (!Number.isFinite(L) || !Number.isFinite(C) || H == null) return null;
  const hex = oklchToHex(L, C, H);
  const rgb = hexToRgb(hex);
  if (!rgb) return null;
  return { ...rgb, a: clampAlpha(alpha) };
}

/** Parses common CSS color syntaxes into { r, g, b, a }. */
function parseCssColor(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.replace(/!important/gi, '').trim();
  if (!text) return null;
  const lower = text.toLowerCase();
  if (NAMED_COLORS[lower]) {
    const [r, g, b, a] = NAMED_COLORS[lower];
    return { r, g, b, a };
  }
  if (NON_COLOR_KEYWORDS.has(lower)) return null;
  if (/^url\s*\(/i.test(lower)) return null;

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

function analyzeColor(info) {
  const rn = info.r / 255;
  const gn = info.g / 255;
  const bn = info.b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const delta = max - min;
  const s = delta === 0 ? 0 : delta / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (delta !== 0) {
    if (max === rn) h = ((gn - bn) / delta) % 6;
    else if (max === gn) h = (bn - rn) / delta + 2;
    else h = (rn - gn) / delta + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return {
    ...info,
    l,
    s,
    h,
    chroma: (max - min) * 255
  };
}

function colorDistance(a, b) {
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function formatColorValue(color, alpha) {
  const a = alpha == null ? 1 : clampAlpha(alpha);
  if (a >= 0.995) return color;
  const rgb = parseCssColor(color);
  if (!rgb) return color;
  const alphaText = Number(a.toFixed(3));
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alphaText})`;
}

function normalizeThemeColor(value, fallback) {
  const parsed = parseCssColor(value);
  if (!parsed) return fallback;
  // Keep the caller's format (e.g. #fff or rgb(...)); downstream mapping parses it.
  return String(value).replace(/!important/gi, '').trim();
}

/* ------------------------------------------------------------------ */
/* DOM helpers                                                         */
/* ------------------------------------------------------------------ */

function getClassName(el) {
  if (typeof el.className === 'string') return el.className;
  if (el.className && typeof el.className.baseVal === 'string') return el.className.baseVal;
  if (el.classList && typeof el.classList.value === 'string') return el.classList.value;
  if (typeof el.getAttribute === 'function') {
    try {
      return el.getAttribute('class') || '';
    } catch {
      return '';
    }
  }
  return '';
}

function hasClass(el, name) {
  if (new RegExp(`(?:^|\\s)${name}(?:\\s|$)`).test(getClassName(el))) return true;
  if (el && el.classList && typeof el.classList.contains === 'function') {
    try {
      return el.classList.contains(name);
    } catch {
      return false;
    }
  }
  return false;
}

function getAttr(el, name) {
  if (typeof el.getAttribute === 'function') {
    try {
      const value = el.getAttribute(name);
      if (value != null) return value;
    } catch {
      // Fall through to dataset/attrs.
    }
  }
  if (name.startsWith('data-') && el.dataset) {
    const key = name
      .slice(5)
      .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
    if (el.dataset[key] != null) return String(el.dataset[key]);
  }
  if (el.attrs && typeof el.attrs === 'object' && el.attrs[name] != null) return String(el.attrs[name]);
  return null;
}

function setAttr(el, name, value) {
  if (typeof el.setAttribute === 'function') {
    try {
      el.setAttribute(name, value);
      return;
    } catch {
      // Fall through to attrs map.
    }
  }
  if (!el.attrs || typeof el.attrs !== 'object') {
    try {
      el.attrs = {};
    } catch {
      return;
    }
  }
  if (el.attrs) el.attrs[name] = value;
}

function camelProp(prop) {
  return prop.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

function getStyleProp(el, prop) {
  const style = el && el.style;
  if (!style) return '';
  if (typeof style.getPropertyValue === 'function') {
    try {
      const value = style.getPropertyValue(prop);
      if (value) return String(value).trim();
    } catch {
      // Fall through to camelCase lookup.
    }
  }
  const camel = camelProp(prop);
  const value = style[camel] != null ? style[camel] : style[prop];
  return value == null ? '' : String(value).trim();
}

function setStyleProp(el, prop, value) {
  const style = el && el.style;
  if (!style) return;
  if (typeof style.setProperty === 'function') {
    try {
      style.setProperty(prop, value);
    } catch {
      // Still populate camelCase for mock styles.
    }
  }
  const camel = camelProp(prop);
  try {
    style[camel] = value;
    if (camel !== prop) style[prop] = value;
  } catch {
    // Best effort for read-only style hosts.
  }
}

function isShaderNode(el) {
  if (!el) return false;
  if (getAttr(el, 'data-shader') != null) return true;
  if (el.dataset && el.dataset.shader != null) return true;
  if (hasClass(el, 'paper-gl-canvas') || hasClass(el, 'shader-host') || hasClass(el, 'shader-layer')) return true;
  const classes = getClassName(el);
  if (/(?:^|\s)(?:[\w-]*shader[\w-]*|[\w-]*gl-canvas[\w-]*)(?:\s|$)/i.test(classes)) return true;
  return false;
}

function childElements(el) {
  const result = [];
  if (!el) return result;
  const children = el.children || el.childNodes;
  if (!children) return result;
  if (typeof children.length === 'number') {
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i] || (typeof children.item === 'function' ? children.item(i) : null);
      if (!child) continue;
      if (child.nodeType == null || child.nodeType === 1) result.push(child);
    }
  }
  return result;
}

function isSvgElement(el, tag, parentIsSvg) {
  return el.namespaceURI === SVG_NS || tag === 'SVG' || Boolean(parentIsSvg);
}

/* ------------------------------------------------------------------ */
/* Color role mapping                                                  */
/* ------------------------------------------------------------------ */

function mapBackground(info, theme, ctx) {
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

function mapText(info, ctx, theme) {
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

function mapBorder(info, theme) {
  const color = analyzeColor(info);
  if (color.chroma >= 28) return { role: 'accent', color: theme.colors.accent };
  if (color.l >= 0.72) return { role: 'border', color: theme.colors.border };
  return { role: 'borderStrong', color: theme.colors.borderStrong };
}

function mapSvgColor(info, ctx, theme) {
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

/* ------------------------------------------------------------------ */
/* Subtree traversal                                                   */
/* ------------------------------------------------------------------ */

function extractColorToken(raw) {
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
      return { info: parseCssColor(lower), fromShorthand: true };
    }
  }
  return null;
}

function readBackground(el) {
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

function readTextColor(el) {
  const raw = getStyleProp(el, 'color');
  if (!raw) return null;
  const info = parseCssColor(raw);
  return info ? { raw, info } : null;
}

function readBorderColor(el) {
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

function isDisplayElement(el, tag, classes) {
  if (['H1', 'H2', 'H3', 'H4', 'H5', 'H6'].includes(tag)) return true;
  if (/\b(display|heading|headline|hero|serif|title)\b/i.test(classes)) return true;
  const role = getAttr(el, 'data-remix-role') || getAttr(el, 'data-role');
  if (role && /^(display|heading|title|hero)$/i.test(role)) return true;
  const fontSize = parseFloat(getStyleProp(el, 'font-size'));
  return Number.isFinite(fontSize) && fontSize >= 28;
}

function isMonoElement(tag, classes, oldFont) {
  if (['CODE', 'PRE', 'KBD', 'SAMP'].includes(tag)) return true;
  if (/\b(mono|code|terminal|kbd|pre)\b/i.test(classes)) return true;
  return /mono|courier|menlo|monaco|consolas/i.test(oldFont);
}

function mapRadius(raw, theme) {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  if (text.includes('50%')) return '50%';
  const first = parseFloat(text);
  if (!Number.isFinite(first)) return theme.radius;
  if (text.includes('%')) return theme.radius;
  if (first >= 100) return theme.radiusPill || '999px';
  return theme.radius;
}

const SKIP_TAGS = new Set([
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

const SVG_PRESENTATION_ATTRS = ['fill', 'stroke', 'stop-color', 'flood-color', 'lighting-color', 'color'];
const SVG_SKIP_COLOR = /^(?:none|currentcolor|inherit|initial|unset|transparent|context-[a-z-]+|url\s*\()/i;

function walkElement(el, parentCtx, isRoot, theme, state) {
  if (!el || typeof el !== 'object' || state.seen.has(el)) return;
  state.seen.add(el);

  const tag = String(el.tagName || el.localName || '').toUpperCase();
  const classes = getClassName(el);
  if (SKIP_TAGS.has(tag)) return;
  if (/\bab-label\b/.test(classes)) return;
  if (isShaderNode(el)) return;

  const isSvg = isSvgElement(el, tag, parentCtx.isSvg);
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
  let mappedBg = null;
  if (oldBg && oldBg.info.a > 0.001) {
    mappedBg = mapBackground(oldBg.info, theme, { ...rootCtx, isRoot });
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
  if (isRoot && !isSvg && !oldRadius && !oldCorners.length) {
    // Root artboards without an explicit radius keep their natural corners.
  }

  // --- SVG paint attributes & styles (structure untouched) ------------
  if (isSvg) {
    for (const attr of SVG_PRESENTATION_ATTRS) {
      const raw = getAttr(el, attr);
      if (typeof raw !== 'string') continue;
      const trimmed = raw.trim();
      if (!trimmed || SVG_SKIP_COLOR.test(trimmed) || trimmed.includes('var(')) continue;
      const info = parseCssColor(trimmed);
      if (!info || info.a <= 0.001) continue;
      const mapped = attr === 'color' ? mapText(info, rootCtx, theme) : mapSvgColor(info, rootCtx, theme);
      const value = formatColorValue(mapped.color, info.a);
      if (value !== raw) setAttr(el, attr, value);
    }
    for (const [prop, raw] of [
      ['fill', oldFill],
      ['stroke', oldStroke]
    ]) {
      if (!raw) continue;
      const trimmed = raw.trim();
      if (!trimmed || SVG_SKIP_COLOR.test(trimmed) || trimmed.includes('var(')) continue;
      const info = parseCssColor(trimmed);
      if (!info || info.a <= 0.001) continue;
      const mapped = mapSvgColor(info, rootCtx, theme);
      setStyleProp(el, prop, formatColorValue(mapped.color, info.a));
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

function resolveTheme(theme) {
  const input = typeof theme === 'string' ? REMIX_THEMES.find((entry) => entry.id === theme) : theme;
  if (!input || typeof input !== 'object') return null;
  const base = REMIX_THEMES.find((entry) => entry.id === input.id) || {};
  const rawColors = {
    ...(base.colors || {}),
    ...(input.colors || {})
  };
  if (!input.colors) {
    if (input.surface) rawColors.surface = input.surface;
    if (input.ink) rawColors.ink = input.ink;
    if (input.accent) rawColors.accent = input.accent;
  }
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
    display: rawFonts.display || input.fontDisplay || fallbackFont,
    body: rawFonts.body || input.fontBody || fallbackFont,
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
 */
export function applyRemixThemeToClone(cloneEl, theme) {
  if (!cloneEl) return cloneEl;
  const resolved = resolveTheme(theme);
  if (!resolved) return cloneEl;

  const rootBgEntry = cloneEl.nodeType === 1 || cloneEl.tagName ? readBackground(cloneEl) : null;
  const rootBg = rootBgEntry ? analyzeColor(rootBgEntry.info) : null;
  const state = {
    seen: new Set(),
    rootBg,
    rootBgIsDark: rootBg ? rootBg.l <= 0.34 : false
  };
  walkElement(cloneEl, { isSvg: false, bgRole: null }, true, resolved, state);
  return cloneEl;
}

/**
 * Cycles through the theme catalog, returning `count` distinct directions.
 * Each increment of `seed` rotates the starting point so tapping Remix gives
 * a fresh combination.
 */
export function pickRemixThemes(count = 3, seed = 0) {
  const total = REMIX_THEMES.length;
  const requested = Number.isFinite(Number(count)) ? Math.floor(Number(count)) : 3;
  if (requested <= 0) return [];
  const take = Math.min(requested, total);
  const numericSeed = Number.isFinite(Number(seed)) ? Math.floor(Number(seed)) : 0;
  const start = ((numericSeed % total) + total) % total;
  const stride = 3; // coprime with 8 -> full coverage and varied triples
  const picked = [];
  const used = new Set();
  for (let i = 0; i < take; i += 1) {
    let index = (start + i * stride) % total;
    while (used.has(index)) index = (index + 1) % total;
    used.add(index);
    picked.push(REMIX_THEMES[index]);
  }
  return picked;
}
