/**
 * Full Code Serializer, HTML Escaper & True CSS Color 4 OKLCH Extractor
 * Produces JSX + Tailwind, full plain .html source, Raw CSS, and Paper MCP JSON from live DOM.
 */

import { filterToTailwind, isTailwindFilter, parseFilterCss } from './filters.js';

/**
 * @typedef {Element & ElementCSSInlineStyle & HTMLOrSVGElement & {
 *   offsetWidth: number,
 *   offsetHeight: number
 * }} StyledElement
 */

/** @typedef {{ includeRootPositioning?: boolean }} StyleOptions */

/**
 * @param {unknown} [str]
 * @returns {string}
 */
export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * @param {unknown} [str]
 * @returns {string}
 */
export function escapeJsxText(str) {
  return escapeHtml(str).replace(/[{}]/g, (ch) => (ch === '{' ? "{'{'}" : "{'}'}"));
}

/** Whether every candidate of a `srcset` is a safe URL */
/**
 * @param {unknown} [value]
 * @returns {boolean}
 */
export function isSafeSrcset(value) {
  const text = String(value ?? '').trim();
  if (!text) return true;
  /** @param {string} url @returns {boolean} */
  const everyPartSafe = (url) => url.split(/,(?=\s*[a-z][a-z0-9+.-]*:)/i).every((part) => isSafeUrl(part));
  let i = 0;
  while (i < text.length) {
    // Candidates are separated by commas and whitespace.
    while (i < text.length && /[\s,]/.test(text[i])) i += 1;
    if (i >= text.length) break;
    // A candidate URL runs to the next whitespace and may itself hold commas (a data: URL does).
    let url = '';
    while (i < text.length && !/\s/.test(text[i])) {
      url += text[i];
      i += 1;
    }
    // A trailing comma on a descriptorless URL terminates the candidate rather than
    // swallowing the URL that follows the comma, so `a.png, javascript:alert(1)`
    // validates the `javascript:` candidate instead of hiding it in the descriptors.
    const descriptorless = url.endsWith(',');
    url = url.replace(/,+$/, '');
    if (url && !everyPartSafe(url)) return false;
    if (descriptorless) continue; // No descriptors follow.
    // Skip the width/density descriptors up to the next comma.
    while (i < text.length && text[i] !== ',') i += 1;
    if (i < text.length) i += 1;
  }
  return true;
}

/**
 * Strict URL scheme allowlist for HTML sanitization.
 * Decodes numeric HTML entities and strips all ASCII control characters & whitespace
 * so bypasses like `java&#9;script:alert(1)` or `java\nscript:` are rejected.
 */
/**
 * @param {unknown} [rawVal]
 * @returns {boolean}
 */
export function isSafeUrl(rawVal) {
  if (rawVal == null) return true;
  /** @param {number} cp @returns {string} */
  const safeFromCodePoint = (cp) => (Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '');
  const decoded = String(rawVal)
    .replace(/&#x([0-9a-fA-F]+);?/g, (_, hex) => safeFromCodePoint(parseInt(hex, 16)))
    .replace(/&#([0-9]+);?/g, (_, dec) => safeFromCodePoint(parseInt(dec, 10)));
  const cleaned = decoded.replace(/[\u0000-\u0020\u007f]+/g, '').toLowerCase();
  if (!cleaned) return true;
  if (cleaned.startsWith('#') || cleaned.startsWith('/') || cleaned.startsWith('./') || cleaned.startsWith('../')) {
    return !cleaned.startsWith('//');
  }
  const schemeMatch = cleaned.match(/^([a-z][a-z0-9+.-]*):/);
  if (!schemeMatch) return true; // Relative path without a scheme
  const scheme = schemeMatch[1];
  if (scheme === 'http' || scheme === 'https' || scheme === 'mailto' || scheme === 'tel') return true;
  if (scheme === 'data') {
    return /^data:image\/(png|jpeg|jpg|gif|webp|avif);base64,/i.test(cleaned);
  }
  return false;
}

/** Splits CSS on a separator, leaving alone the ones inside parentheses and quotes */
/**
 * @param {unknown} [css]
 * @param {string} [separator]
 * @returns {string[]}
 */
export function splitTopLevel(css, separator = ',') {
  /** @type {string[]} */
  const parts = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  const text = String(css ?? '');
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\\') i += 1;
    else if (quote) { if (ch === quote) quote = ''; }
    else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    else if (ch === separator && depth === 0) { parts.push(text.slice(start, i)); start = i + 1; }
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

/** Reads a numeric data attribute. Unlike `Number(x) || fallback`, a stored 0 stays 0. */
/**
 * @template T
 * @param {unknown} raw
 * @param {T} fallback
 * @returns {number | T}
 */
export function roundedOr(raw, fallback) {
  const n = raw == null || raw === '' ? NaN : Number(raw);
  return Number.isFinite(n) ? Math.round(n) : fallback;
}

/**
 * @param {string | null | undefined} rgbStr
 * @returns {string | null}
 */
export function rgbToHex(rgbStr) {
  if (!rgbStr || rgbStr === 'transparent' || rgbStr === 'rgba(0, 0, 0, 0)') return null;
  const m = rgbStr.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!m) return null;
  /** @param {string} n @returns {string} */
  const toH = (n) => Number(n).toString(16).padStart(2, '0').toUpperCase();
  return `#${toH(m[1])}${toH(m[2])}${toH(m[3])}`;
}

/** Hex including alpha (#RRGGBBAA) when see-through, null when invisible. Formats hex can't hold, like oklch(), pass through. */
/**
 * @param {string | null | undefined} color
 * @returns {string | null}
 */
export function cssColor(color) {
  if (!color || color === 'transparent') return null;
  const alpha = String(color).match(/^rgba\(.*,\s*([\d.]+)\)$/);
  const a = alpha ? Number(alpha[1]) : 1;
  if (a === 0) return null;
  const hex = rgbToHex(color);
  if (!hex) return String(color);
  return a < 1 ? `${hex}${Math.round(a * 255).toString(16).padStart(2, '0').toUpperCase()}` : hex;
}

/**
 * @param {number} c
 * @returns {number}
 */
function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** Exact CSS Color 4 / Björn Ottosson sRGB -> OKLCH conversion */
/**
 * @param {number} r255
 * @param {number} g255
 * @param {number} b255
 * @returns {{ L: number, C: number, H: number }}
 */
export function rgbToOklch(r255, g255, b255) {
  const lr = srgbToLinear(r255 / 255);
  const lg = srgbToLinear(g255 / 255);
  const lb = srgbToLinear(b255 / 255);

  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);

  const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const b = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;

  const C = Math.hypot(a, b);
  let H = C < 1e-6 ? 0 : (Math.atan2(b, a) * 180) / Math.PI;
  if (H < 0) H += 360;
  return { L: Math.max(0, Math.min(1, L)), C, H };
}

/**
 * @param {string | null | undefined} rgbStr
 * @returns {string}
 */
export function rgbToOklchLabel(rgbStr) {
  const m = rgbStr ? rgbStr.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/) : null;
  if (!m) return '0.0% 0.000 0.0°';
  const { L, C, H } = rgbToOklch(Number(m[1]), Number(m[2]), Number(m[3]));
  return `${(L * 100).toFixed(1)}% ${C.toFixed(3)} ${H.toFixed(1)}°`;
}

/** Colors a layer paints itself: fill, text it holds directly, border, and SVG fill and stroke */
/**
 * @param {Element} el
 * @param {CSSStyleDeclaration} cs
 * @returns {string[]}
 */
function paintedColors(el, cs) {
  if (el.namespaceURI === SVG_NS && el.localName !== 'svg') {
    return /^(path|rect|circle|ellipse|line|polyline|polygon|text|tspan|use)$/.test(el.localName) ? [cs.fill, cs.stroke] : [];
  }
  const colors = [cs.backgroundColor];
  if ([...el.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? '').trim())) colors.push(cs.color);
  if (parseFloat(cs.borderTopWidth) > 0) colors.push(cs.borderTopColor);
  return colors;
}

/**
 * @param {Element | null | undefined} rootEl
 * @returns {Array<{ hex: string, rgb: string, count: number, oklch: string }>}
 */
export function extractSelectionColors(rootEl) {
  if (!rootEl) return [];
  /** @type {Map<string, { hex: string, rgb: string, count: number }>} */
  const counts = new Map();
  const nodes = [rootEl, ...rootEl.querySelectorAll('*')];
  for (const n of nodes) {
    if (n.classList.contains('ab-label') || n.tagName === 'CANVAS') continue;
    for (const color of paintedColors(n, getComputedStyle(n))) {
      const hex = rgbToHex(color);
      if (!hex) continue;
      const entry = counts.get(hex) || { hex, rgb: color, count: 0 };
      entry.count += 1;
      counts.set(hex, entry);
    }
  }
  return [...counts.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 12)
    .map((item) => ({ ...item, oklch: rgbToOklchLabel(item.rgb) }));
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const SIDES = ['Top', 'Right', 'Bottom', 'Left'];
const CORNERS = ['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft'];

/** Written as authored: computed values would turn "fit", percentages and repeat() into fixed pixels */
const AUTHORED = ['width', 'height', 'min-width', 'min-height', 'max-width', 'max-height', 'grid-template-columns', 'grid-template-rows', 'left', 'top', 'right', 'bottom'];

/** Read from computed style below, so the pass over leftover inline styles skips them */
const COVERED = new RegExp(`^(${AUTHORED.join('|')}|grid-(column|row)(-(start|end))?|position|z-index|display|flex-(direction|wrap)|align-items|justify-content|(row-|column-)?gap|(padding|margin)(-.*)?|border(-(top|right|bottom|left))?(-(width|style|color))?|border-(top|bottom)-(left|right)-radius|border-image.*|background-(color|image)|box-shadow|opacity|mix-blend-mode|(-webkit-)?backdrop-filter|filter|overflow(-[xy])?|rotate|color|font-(family|size|weight|style)|line-height|letter-spacing|text-(align|transform)|white-space.*|text-wrap.*)$`);

/** @param {Element} el @returns {boolean} */
const hasContent = (el) => Boolean((el.textContent || '').trim() || el.querySelector?.('svg'));

/** Recent Chrome reports flex-start as flow-start, which other browsers don't accept */
/** @param {string | null | undefined} value @returns {string | undefined} */
const flexKeyword = (value) => value?.replace(/^flow-/, 'flex-');

/** One value when all four sides agree, otherwise the shortest CSS shorthand */
/**
 * @param {string[]} values
 * @returns {string}
 */
function shorthand(values) {
  const [t, r, b, l] = values;
  if (t === r && t === b && t === l) return t;
  return t === b && r === l ? `${t} ${r}` : values.join(' ');
}

/**
 * Everything needed to redraw a layer, as [CSS property, value] pairs. Shared by the Tailwind, CSS and MCP output so they agree.
 * Text styles are only listed where they differ from the parent, because children inherit them.
 */
/**
 * @param {StyledElement} el
 * @param {boolean | StyleOptions} [isRoot]
 * @param {StyleOptions} [options]
 * @returns {Array<[string, string]>}
 */
export function styleDeclarations(el, isRoot, options = {}) {
  if (isRoot && typeof isRoot === 'object') {
    options = isRoot;
    isRoot = true;
  }
  const { includeRootPositioning = false } = options || {};
  const cs = getComputedStyle(el);
  /** @type {Record<string, string | undefined>} */
  const computed = /** @type {Record<string, string | undefined>} */ (/** @type {unknown} */ (cs));
  const inline = el.style;
  /** @param {string} prop @returns {string} */
  const authored = (prop) => inline?.getPropertyValue?.(prop) || '';
  /** @type {Array<[string, string]>} */
  const out = [];
  /**
   * @param {string} prop
   * @param {string | null | undefined} value
   * @param {...string} defaults
   * @returns {void}
   */
  const add = (prop, value, ...defaults) => {
    if (value != null && value !== '' && !defaults.includes(value)) out.push([prop, value]);
  };

  // A root's own place on the canvas means nothing in someone's code. It only has to anchor its children.
  if (!isRoot || includeRootPositioning) {
    add('position', cs.position, 'static');
    for (const side of ['left', 'top', 'right', 'bottom']) add(side, authored(side), 'auto');
    add('z-index', cs.zIndex, 'auto');
  } else {
    add('position', cs.position && cs.position !== 'static' ? 'relative' : null);
  }

  const laidOut = /flex|grid/.test(cs.display || '');
  if (laidOut || cs.display === 'none' || authored('display')) add('display', cs.display);
  if (/flex/.test(cs.display || '')) {
    add('flex-direction', cs.flexDirection);
    add('flex-wrap', cs.flexWrap, 'nowrap');
  }
  const gridColumn = authored('grid-column') || (cs.gridColumn && cs.gridColumn !== 'auto' ? cs.gridColumn : '');
  const gridRow = authored('grid-row') || (cs.gridRow && cs.gridRow !== 'auto' ? cs.gridRow : '');
  add('grid-column', gridColumn, 'auto', 'auto / auto');
  add('grid-row', gridRow, 'auto', 'auto / auto');
  if (laidOut) {
    add('grid-template-columns', authored('grid-template-columns'), 'none');
    add('grid-template-rows', authored('grid-template-rows'), 'none');
    add('align-items', flexKeyword(cs.alignItems), 'normal');
    add('justify-content', flexKeyword(cs.justifyContent), 'normal');
    const columnGap = authored('column-gap') || cs.columnGap;
    const rowGap = authored('row-gap') || cs.rowGap;
    if (columnGap || rowGap) {
      add('column-gap', columnGap, 'normal', '0px');
      add('row-gap', rowGap, 'normal', '0px');
    } else {
      add('gap', cs.gap, 'normal', '0px', 'normal normal');
    }
  }
  for (const prop of AUTHORED.slice(0, 6)) add(prop, authored(prop), 'auto', 'none');

  const padding = SIDES.map((side) => computed[`padding${side}`] || '0px');
  if (cs.paddingRight === undefined) { padding[1] = padding[3]; padding[2] = padding[0]; }
  add('padding', shorthand(padding), '0px');
  add('margin', shorthand(SIDES.map((side) => (authored(`margin-${side.toLowerCase()}`) === 'auto' ? 'auto' : computed[`margin${side}`] || '0px'))), '0px');

  const radii = CORNERS.map((corner) => computed[`border${corner}Radius`] ?? cs.borderRadius ?? '0px');
  add('border-radius', shorthand(radii), '0px');
  const borders = SIDES.map((side) => {
    const width = computed[`border${side}Width`] || '0px';
    const color = cssColor(computed[`border${side}Color`]);
    return width === '0px' || !color ? 'none' : `${width} ${computed[`border${side}Style`]} ${color}`;
  });
  if (new Set(borders).size === 1) add('border', borders[0], 'none');
  else SIDES.forEach((side, i) => add(`border-${side.toLowerCase()}`, borders[i], 'none'));

  add('background-color', cssColor(cs.backgroundColor));
  add('background-image', cs.backgroundImage, 'none');
  add('box-shadow', cs.boxShadow, 'none');
  add('opacity', cs.opacity, '1');
  add('mix-blend-mode', cs.mixBlendMode, 'normal');
  add('filter', cs.filter, 'none');
  add('backdrop-filter', cs.backdropFilter, 'none');
  add('overflow', cs.overflow, 'visible');
  add('rotate', cs.rotate, 'none');

  if (hasContent(el)) {
    /** @type {Partial<CSSStyleDeclaration>} */
    const parent = !isRoot && el.parentElement ? getComputedStyle(el.parentElement) : {};
    /**
     * @param {string} prop
     * @param {string | null | undefined} value
     * @param {string | null | undefined} inherited
     * @param {...string} defaults
     * @returns {void}
     */
    const text = (prop, value, inherited, ...defaults) => {
      if (value !== inherited) add(prop, value, ...(isRoot ? defaults : []));
    };
    text('color', cssColor(cs.color), cssColor(parent.color));
    text('font-family', cs.fontFamily, parent.fontFamily);
    text('font-size', cs.fontSize, parent.fontSize);
    text('font-weight', cs.fontWeight, parent.fontWeight);
    text('font-style', cs.fontStyle, parent.fontStyle, 'normal');
    text('line-height', cs.lineHeight, parent.lineHeight, 'normal');
    text('letter-spacing', cs.letterSpacing, parent.letterSpacing, 'normal');
    text('text-align', cs.textAlign, parent.textAlign, 'start');
    text('text-transform', cs.textTransform, parent.textTransform, 'none');
    text('white-space', cs.whiteSpace, parent.whiteSpace, 'normal');
  }

  // Anything else set on the layer itself
  for (const prop of inline ? [...inline] : []) {
    if (COVERED.test(prop) || prop.startsWith('--')) continue;
    const value = inline.getPropertyValue(prop);
    add(prop, value.includes('var(') ? cs.getPropertyValue(prop) : value, 'initial', 'auto', 'normal', 'none');
  }
  return out;
}

/** @type {Record<string, string>} */
const TW_KEYWORDS = {
  'display:none': 'hidden', 'flex-direction:row': 'flex-row', 'flex-direction:column': 'flex-col',
  'flex-direction:row-reverse': 'flex-row-reverse', 'flex-direction:column-reverse': 'flex-col-reverse',
  'flex-wrap:wrap': 'flex-wrap', 'flex-wrap:wrap-reverse': 'flex-wrap-reverse',
  'align-items:flex-start': 'items-start', 'align-items:flex-end': 'items-end',
  'justify-content:flex-start': 'justify-start', 'justify-content:flex-end': 'justify-end',
  'justify-content:space-between': 'justify-between', 'justify-content:space-around': 'justify-around', 'justify-content:space-evenly': 'justify-evenly',
  'text-transform:none': 'normal-case', 'font-style:italic': 'italic', 'font-style:normal': 'not-italic'
};
/** @type {Record<string, string>} */
const TW_PLAIN = {
  position: '', display: '', 'text-transform': '', 'align-items': 'items-', 'justify-content': 'justify-', 'text-align': 'text-',
  'white-space': 'whitespace-', overflow: 'overflow-', 'mix-blend-mode': 'mix-blend-'
};
/** @type {Record<string, string>} */
const TW_VALUE = {
  width: 'w', height: 'h', 'min-width': 'min-w', 'min-height': 'min-h', 'max-width': 'max-w', 'max-height': 'max-h',
  left: 'left', top: 'top', right: 'right', bottom: 'bottom', 'z-index': 'z',
  'background-color': 'bg', 'background-image': 'bg', color: 'text', opacity: 'opacity',
  'font-size': 'text', 'font-weight': 'font', 'line-height': 'leading', 'letter-spacing': 'tracking'
};

/** Tailwind reads "_" as a space inside [...], and class names can't hold double quotes */
/** @param {unknown} value @returns {string} */
const twValue = (value) => String(value).replace(/_/g, '\\_').replace(/\s+/g, '_').replace(/"/g, "'");

/** Box shorthand to classes, e.g. padding "1px 2px" -> py-[1px] px-[2px] */
/**
 * @param {unknown} value
 * @param {string} all
 * @param {string[] | null} pairs
 * @param {string[]} each
 * @returns {string[]}
 */
function twSides(value, all, pairs, each) {
  const parts = String(value).split(' ');
  if (parts.length === 1) return [`${all}-[${value}]`];
  const [t, r, b = t, l = r] = parts;
  const names = pairs && t === b && r === l ? [[pairs[0], t], [pairs[1], r]] : each.map((name, i) => [name, [t, r, b, l][i]]);
  return names.filter(([, v]) => v !== '0px').map(([name, v]) => `${name}-[${v}]`);
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function twSpacingToken(value) {
  const text = String(value ?? '').trim().toLowerCase();
  let px = null;
  const pxMatch = /^(-?(?:\d+\.?\d*|\.\d+))px$/.exec(text);
  const remMatch = /^(-?(?:\d+\.?\d*|\.\d+))rem$/.exec(text);
  if (pxMatch) px = Number(pxMatch[1]);
  else if (remMatch) px = Number(remMatch[1]) * 16;
  if (px != null && Number.isFinite(px)) {
    if (px === 0) return '0';
    if (px > 0 && px <= 384 && Math.abs(px % 4) < 1e-9) return String(px / 4);
  }
  return `[${twValue(value)}]`;
}

/**
 * @param {string} prefix
 * @param {unknown} value
 * @returns {string}
 */
function twGridTrack(prefix, value) {
  const text = String(value ?? '').trim();
  const repeat = /^repeat\(\s*(\d+)\s*,\s*([\s\S]+)\)$/i.exec(text);
  if (repeat) {
    const count = Number(repeat[1]);
    const track = repeat[2].trim();
    if (count > 0) {
      if (prefix === 'grid-rows') return `${prefix}-${count}`;
      if (/^(?:minmax\(\s*0(?:px)?\s*,\s*1fr\s*\)|1fr)$/i.test(track)) return `${prefix}-${count}`;
    }
  }
  return `${prefix}-[${twValue(value)}]`;
}

/**
 * @param {string} prefix
 * @param {unknown} value
 * @returns {string}
 */
function twGridSpan(prefix, value) {
  const text = String(value ?? '').trim();
  const span = /^span\s+(\d+)(?:\s*\/\s*(?:span\s+)?(\d+))?$/i.exec(text);
  if (span && (!span[2] || span[2] === span[1])) return `${prefix}-span-${span[1]}`;
  if (/^1\s*\/\s*-1$/.test(text)) return `${prefix}-span-full`;
  const property = prefix === 'col' ? 'grid-column' : 'grid-row';
  return `[${property}:${twValue(value)}]`;
}

/**
 * @param {[string, string]} declaration
 * @returns {string[]}
 */
function tailwindClasses([prop, value]) {
  const keyword = TW_KEYWORDS[`${prop}:${value}`];
  if (keyword) return [keyword];
  if (prop === 'padding') return twSides(value, 'p', ['py', 'px'], ['pt', 'pr', 'pb', 'pl']);
  if (prop === 'margin') return twSides(value, 'm', ['my', 'mx'], ['mt', 'mr', 'mb', 'ml']);
  if (prop === 'gap') return twSides(value, 'gap', ['gap-y', 'gap-x'], []);
  if (prop === 'column-gap') return [`gap-x-${twSpacingToken(value)}`];
  if (prop === 'row-gap') return [`gap-y-${twSpacingToken(value)}`];
  if (prop === 'grid-template-columns') return [twGridTrack('grid-cols', value)];
  if (prop === 'grid-template-rows') return [twGridTrack('grid-rows', value)];
  if (prop === 'grid-column') return [twGridSpan('col', value)];
  if (prop === 'grid-row') return [twGridSpan('row', value)];
  // Anything the utilities can't say in full is written out as the whole property below
  if ((prop === 'filter' || prop === 'backdrop-filter') && isTailwindFilter(value, { backdrop: prop === 'backdrop-filter' })) {
    const state = prop === 'filter' ? parseFilterCss(value, '') : parseFilterCss('', value);
    const classes = filterToTailwind(state).split(' ').filter(Boolean);
    if (classes.length) return classes;
  }
  if (prop === 'border-radius') {
    if (value === '50%' || /^\d{3,}(\.\d+)?px$/.test(value) && parseFloat(value) >= 999) return ['rounded-full'];
    if (!/^[\d.]+(px|%)( [\d.]+(px|%))*$/.test(value)) return [`[border-radius:${twValue(value)}]`];
    return twSides(value, 'rounded', null, ['rounded-tl', 'rounded-tr', 'rounded-br', 'rounded-bl']);
  }
  const border = prop.match(/^border(?:-(top|right|bottom|left))?$/);
  if (border) {
    const name = border[1] ? `border-${border[1][0]}` : 'border';
    const borderParts = /** @type {RegExpMatchArray} */ (value.match(/^(\S+) (\S+) (.+)$/));
    const [, width, line, color] = borderParts;
    return [`${name}-[${width}]`, ...(line === 'solid' ? [] : [`border-${line}`]), `${name}-[${twValue(color)}]`];
  }
  if (prop in TW_PLAIN && /^[a-z-]+$/.test(value)) return [`${TW_PLAIN[prop]}${value}`];
  // Stacked fills: `bg-[a,b]` leaves Tailwind to guess the property, so it is named
  if (prop === 'background-image' && splitTopLevel(value).length > 1) return [`[background-image:${twValue(value)}]`];
  if (prop in TW_VALUE) return [`${TW_VALUE[prop]}-[${twValue(value)}]`];
  return [`[${prop}:${twValue(value)}]`];
}

/** @param {string} prop @returns {string} */
export const camel = (prop) => prop.replace(/^-/, '').replace(/[-:]([a-z])/g, (_, c) => c.toUpperCase());

/** Image URLs are too long and too fragile for class names, so they go in the style prop with anything else that can't be one */
/**
 * @param {StyledElement} el
 * @param {boolean} isRoot
 * @param {StyleOptions} [options]
 * @returns {string[]}
 */
function jsxStyling(el, isRoot, options = {}) {
  /** @type {string[]} */
  const classes = [];
  /** @type {string[]} */
  const style = [];
  for (const decl of styleDeclarations(el, isRoot, options)) {
    if (/url\(|[<>`{}]/.test(decl[1])) style.push(`${camel(decl[0])}: ${JSON.stringify(decl[1])}`);
    else classes.push(...tailwindClasses(decl));
  }
  /** @type {string[]} */
  const attrs = [];
  if (classes.length) attrs.push(`className="${classes.join(' ').replace(/&/g, '&amp;')}"`);
  if (style.length) attrs.push(`style={{ ${style.join(', ')} }}`);
  return attrs;
}

const HTML_ATTRS = { alt: 'alt', title: 'title', type: 'type', placeholder: 'placeholder', value: 'defaultValue', for: 'htmlFor', target: 'target', rel: 'rel', colspan: 'colSpan', rowspan: 'rowSpan', role: 'role' };

/** SVG is described by its attributes, so all of them are kept under their JSX names */
/**
 * @param {StyledElement} el
 * @returns {string[]}
 */
function svgAttributes(el) {
  /** @type {string[]} */
  const attrs = [];
  for (const { name, value } of el.attributes || []) {
    if (/^(on|data-|xmlns)|^(style|class)$/i.test(name)) continue;
    if (/href$/i.test(name) && !isSafeUrl(value)) continue;
    attrs.push(`${/^aria-/.test(name) ? name : camel(name)}="${escapeHtml(value)}"`);
  }
  const style = [...(el.style || [])].map((prop) => `${camel(prop)}: ${JSON.stringify(el.style.getPropertyValue(prop))}`);
  if (style.length) attrs.push(`style={{ ${style.join(', ')} }}`);
  return attrs;
}

/**
 * @param {StyledElement} el
 * @returns {string[]}
 */
function htmlAttributes(el) {
  /** @type {string[]} */
  const attrs = [];
  for (const name of ['href', 'src']) {
    const value = el.getAttribute?.(name);
    if (value && isSafeUrl(value)) attrs.push(`${name}="${escapeHtml(value)}"`);
  }
  for (const [name, jsxName] of Object.entries(HTML_ATTRS)) {
    const value = el.getAttribute?.(name);
    if (value != null) attrs.push(`${jsxName}="${escapeHtml(value)}"`);
  }
  return attrs;
}

const VOID_TAGS = new Set(['img', 'br', 'hr', 'input', 'meta', 'link', 'source', 'area', 'base', 'col', 'embed', 'param', 'track', 'wbr']);

/**
 * @param {StyledElement} el
 * @param {number} [depth]
 * @param {StyleOptions} [options]
 * @returns {string}
 */
function serializeJsxNode(el, depth = 0, options = {}) {
  const pad = '  '.repeat(depth);
  const isSvg = el.namespaceURI === SVG_NS;
  const tag = isSvg ? el.localName : el.tagName.toLowerCase();
  const attrs = isSvg ? svgAttributes(el) : [...jsxStyling(el, depth === 0, options), ...htmlAttributes(el)];
  const attrStr = attrs.length ? ` ${attrs.join(' ')}` : '';

  if (VOID_TAGS.has(tag)) {
    return `${pad}<${tag}${attrStr} />`;
  }

  const safeAng = roundedOr(el.dataset?.shaderAngle, 132);
  const safeTilt = roundedOr(el.dataset?.shaderTilt, 58);
  const speed = Number(el.dataset?.shaderSpeed ?? 1);
  const extras = `${Number.isFinite(speed) && speed !== 1 ? ` speed={${speed}}` : ''}${/^#[0-9a-f]{3,8}$/i.test(el.dataset?.shaderTint || '') ? ` tint="${el.dataset.shaderTint}"` : ''}`;
  const shaderLine = el.dataset?.shader
    ? `${pad}  <PaperShader type="${escapeHtml(el.dataset.shader)}" angle={${safeAng}} tilt={${safeTilt}}${extras} />`
    : '';

  /** @type {string[]} */
  const parts = [];
  if (shaderLine) parts.push(shaderLine);
  const childNodes = [...(el.childNodes || [])];
  const meaningful = childNodes.filter((node) => {
    if (node.nodeType === 3) return Boolean((node.textContent || '').trim());
    if (node.nodeType === 1) {
      const element = /** @type {StyledElement} */ (node);
      return !(element.classList?.contains('ab-label') || element.tagName === 'CANVAS' || element.dataset?.shaderChip);
    }
    return false;
  });
  for (let i = 0; i < meaningful.length; i++) {
    const node = meaningful[i];
    if (node.nodeType === 3) {
      const raw = String(node.textContent || '');
      const hasLeadSpace = /^\s/.test(raw) && i > 0;
      const hasTrailSpace = /\s$/.test(raw) && i < meaningful.length - 1;
      const core = raw.replace(/\s+/g, ' ').trim();
      if (core) {
        const prefix = hasLeadSpace ? "{' '}" : '';
        const suffix = hasTrailSpace ? "{' '}" : '';
        parts.push(`${pad}  ${prefix}${escapeJsxText(core)}${suffix}`);
      }
    } else if (node.nodeType === 1) {
      parts.push(serializeJsxNode(/** @type {StyledElement} */ (node), depth + 1, options));
    }
  }

  if (!parts.length) {
    return `${pad}<${tag}${attrStr} />`;
  }
  if (parts.length === 1 && !parts[0].trimStart().startsWith('<')) {
    return `${pad}<${tag}${attrStr}>${parts[0].trim()}</${tag}>`;
  }
  return `${pad}<${tag}${attrStr}>\n${parts.join('\n')}\n${pad}</${tag}>`;
}

/**
 * @param {StyledElement | null | undefined} el
 * @param {string} [mode]
 * @param {StyleOptions} [options]
 * @returns {string}
 */
export function serializeCode(el, mode = 'tailwind', options = {}) {
  if (!el) return '// Select any frame, component, or shader on the canvas.';
  const cs = getComputedStyle(el);
  const tag = el.tagName.toLowerCase();
  const label = el.dataset.label || tag;

  if (mode === 'css') {
    return [
      `/* ${label.replace(/\*\//g, '')} */`,
      `.${(el.dataset.nodeId || 'node').replace(/[^a-z0-9-_]/gi, '')} {`,
      ...styleDeclarations(el, true, options).map(([prop, value]) => `  ${prop}: ${value};`),
      cssColor(cs.backgroundColor) ? `  /* Fill in OKLCH: ${rgbToOklchLabel(cs.backgroundColor)} */` : null,
      `}`
    ].filter(Boolean).join('\n');
  }

  if (mode === 'mcp') {
    return JSON.stringify({
      tool: 'paper_update_styles',
      nodeId: el.dataset.nodeId,
      label,
      component: el.dataset.component === 'true',
      shader: el.dataset.shader || null,
      rect: { width: el.offsetWidth, height: el.offsetHeight },
      styles: Object.fromEntries(styleDeclarations(el, true, options).map(([prop, value]) => [camel(prop), value]))
    }, null, 2);
  }

  if (mode === 'html') {
    const clone = /** @type {StyledElement} */ (el.cloneNode(true));
    clone.querySelectorAll('.ab-label, canvas.paper-gl-canvas').forEach((n) => n.remove());
    [clone, ...clone.querySelectorAll('.mcp-working')].forEach((n) => n.classList?.remove('mcp-working'));
    const fallbackGrad = 'linear-gradient(135deg, #243b6b 0%, #81ACEC 48%, #e6a17a 100%)';
    clone.querySelectorAll('[data-shader]').forEach((n) => {
      /** @type {StyledElement} */ (n).style.background = fallbackGrad;
    });
    if (clone.dataset?.shader) {
      clone.style.background = fallbackGrad;
    }
    // Token colors are var() references, so the file has to bring the values along
    const source = clone.outerHTML;
    const root = getComputedStyle(document.documentElement);
    const tokens = [...new Set([...source.matchAll(/var\(\s*(--(?!font-)[\w-]+)/g)].map((m) => m[1]))]
      .map((name) => `${name}:${root.getPropertyValue(name).replace(/[<>{};]/g, '').trim()};`).join('');
    const baseStyle = `<style>:root{${tokens}--font-sans:-apple-system,BlinkMacSystemFont,"SF Pro Text","Inter",sans-serif;--font-serif:"New York","Georgia",serif;--font-mono:"SF Mono",ui-monospace,Menlo,monospace;}</style>`;
    return `<!doctype html>\n<!-- Plain .html source for ${label.replace(/--/g, '')} -->\n${baseStyle}\n${source}`;
  }

  return serializeJsxNode(el, 0, options);
}
