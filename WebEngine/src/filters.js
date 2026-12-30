/**
 * Non-destructive image & layer adjustments.
 * Pure, zero-dependency helpers shared by the browser app and Node tests.
 * State is always a complete normalized filter object so callers can store it
 * on layers without worrying about missing keys.
 */

/**
 * @typedef {Object} FilterState
 * @property {number} brightness
 * @property {number} contrast
 * @property {number} saturate
 * @property {number} hue
 * @property {number} warmth
 * @property {number} blur
 * @property {number} sharpen
 * @property {number} backdropBlur
 */

/**
 * @typedef {Object} CssFunction
 * @property {string} name
 * @property {string} args
 * @property {string} raw
 */

/**
 * @typedef {Object} FilterElement
 * @property {Record<string, any>} style
 * @property {Record<string, string>} [dataset]
 */

export const FILTER_DEFAULTS = {
  brightness: 100,
  contrast: 100,
  saturate: 100,
  hue: 0,
  warmth: 0,
  blur: 0,
  sharpen: 0,
  backdropBlur: 0
};

/** Curated one-tap looks. Every preset carries a complete state object. */
export const FILTER_PRESETS = [
  {
    id: 'none',
    label: 'None',
    values: { ...FILTER_DEFAULTS }
  },
  {
    id: 'vivid',
    label: 'Vivid',
    values: { ...FILTER_DEFAULTS, brightness: 104, contrast: 108, saturate: 135 }
  },
  {
    id: 'warm-film',
    label: 'Warm Film',
    values: { ...FILTER_DEFAULTS, brightness: 102, contrast: 96, saturate: 105, warmth: 55 }
  },
  {
    id: 'noir',
    label: 'Noir',
    values: { ...FILTER_DEFAULTS, brightness: 98, contrast: 122, saturate: 0 }
  },
  {
    id: 'crisp',
    label: 'Crisp',
    values: { ...FILTER_DEFAULTS, contrast: 110, sharpen: 45 }
  },
  {
    id: 'frosted',
    label: 'Frosted',
    values: { ...FILTER_DEFAULTS, brightness: 104, saturate: 115, backdropBlur: 16 }
  },
  {
    id: 'soft-dream',
    label: 'Soft Dream',
    values: { ...FILTER_DEFAULTS, brightness: 106, contrast: 92, saturate: 92, blur: 1.5, warmth: 18 }
  }
];

/** Warmth maps to a gentle sepia wash; one warmth unit is 0.4% sepia. */
const WARM_SEPIA_PER_UNIT = 0.4;
/** Warm/cool hue rotation; positive warmth turns toward red, negative toward cyan. */
const WARM_HUE_PER_UNIT = 0.12;

/**
 * @param {number | string} n
 * @returns {string}
 */
const fmt = (n) => {
  const rounded = Math.round(Number(n) * 100) / 100;
  return Object.is(rounded, -0) ? '0' : String(rounded);
};

/**
 * @param {unknown} value
 * @param {number} fallback
 * @returns {number}
 */
const num = (value, fallback) => {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : fallback;
};

/**
 * @param {number} n
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

/**
 * Splits a CSS filter list into top-level function calls, respecting
 * nested parentheses and quoted strings (e.g. a data-URI url("...")).
 */
/**
 * @param {string | null | undefined} str
 * @returns {CssFunction[]}
 */
function cssFunctions(str) {
  const text = String(str ?? '');
  /** @type {CssFunction[]} */
  const out = [];
  let i = 0;
  while (i < text.length) {
    while (i < text.length && /[\s,]/.test(text[i])) i += 1;
    if (i >= text.length) break;
    const start = i;
    while (i < text.length && /[a-zA-Z0-9_-]/.test(text[i])) i += 1;
    const name = text.slice(start, i);
    let j = i;
    while (j < text.length && /\s/.test(text[j])) j += 1;
    if (!name || text[j] !== '(') {
      i = j < text.length ? j + 1 : text.length;
      continue;
    }
    let depth = 1;
    let quote = '';
    i = j + 1;
    const argStart = i;
    while (i < text.length && depth > 0) {
      const ch = text[i];
      if (quote) {
        if (ch === '\\') {
          i += 2;
          continue;
        }
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '(') {
        depth += 1;
      } else if (ch === ')') {
        depth -= 1;
        if (depth === 0) break;
      }
      i += 1;
    }
    const args = text.slice(argStart, i);
    out.push({ name: name.toLowerCase(), args, raw: text.slice(start, Math.min(text.length, i + 1)) });
    i += 1;
  }
  return out;
}

/**
 * @param {string | null | undefined} raw
 * @returns {number | null}
 */
function parsePercentArg(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  if (text.endsWith('%')) {
    const n = Number(text.slice(0, -1));
    return Number.isFinite(n) ? n : null;
  }
  const n = Number(text);
  if (!Number.isFinite(n)) return null;
  // CSS filter functions accept either a percentage or a 0..1 number.
  return Math.abs(n) <= 3 ? n * 100 : n;
}

/**
 * @param {string | null | undefined} raw
 * @returns {number | null}
 */
export function parseAngleDeg(raw) {
  const text = String(raw ?? '').trim().toLowerCase();
  if (!text) return null;
  const match = text.match(/^(-?(?:\d+\.?\d*|\.\d+))(deg|rad|turn|grad)?$/);
  if (!match) return null;
  let value = Number(match[1]);
  const unit = match[2] || 'deg';
  if (unit === 'rad') value = (value * 180) / Math.PI;
  else if (unit === 'turn') value *= 360;
  else if (unit === 'grad') value *= 0.9;
  return value;
}

/**
 * @param {string | null | undefined} raw
 * @returns {number | null}
 */
function parseBlurPx(raw) {
  const text = String(raw ?? '').trim().toLowerCase();
  if (!text) return null;
  const match = text.match(/^(-?(?:\d+\.?\d*|\.\d+))(px|rem|em)?$/);
  if (!match) return null;
  const n = Number(match[1]);
  if (!Number.isFinite(n)) return null;
  const unit = match[2] || 'px';
  if (unit === 'rem' || unit === 'em') return Math.max(0, n * 16);
  return Math.max(0, n);
}

/**
 * Compact SVG feConvolveMatrix sharpener encoded as a data URI filter hint.
 * @param {number} amount
 * @returns {string}
 */
function sharpenUrl(amount) {
  const level = clamp(amount, 0, 100);
  const strength = 0.3 + (level / 100) * 0.7;
  const edge = strength.toFixed(2);
  const center = (1 + strength * 4).toFixed(2);
  const id = `paper-sharpen-${fmt(level)}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg"><filter id="${id}" color-interpolation-filters="sRGB"><feConvolveMatrix order="3" kernelMatrix="0 -${edge} 0 -${edge} ${center} -${edge} 0 -${edge} 0" preserveAlpha="true"/></filter></svg>#${id}`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg).replace(/\(/g, '%28').replace(/\)/g, '%29')}")`;
}

/**
 * Parses CSS `filter` and `backdrop-filter` strings back into normalized state.
 * A CSS SVG sharpen hint contributes its amount; `sharpenVal` is the fallback
 * for layers whose sharpen state lives outside CSS (e.g. an SVG defs node).
 */
/**
 * @param {string | null | undefined} filterStr
 * @param {string | null | undefined} backdropFilterStr
 * @param {number} [sharpenVal]
 * @returns {FilterState}
 */
export function parseFilterCss(filterStr, backdropFilterStr, sharpenVal = 0) {
  const state = { ...FILTER_DEFAULTS };
  /**
   * @param {number} n
   * @returns {number}
   */
  const round2 = (n) => Math.round(n * 100) / 100;
  /** @type {number[]} */
  const hueRotates = [];
  let sepiaPct = 0;
  let sharpFromCss = null;

  for (const fn of cssFunctions(filterStr)) {
    switch (fn.name) {
      case 'brightness': {
        const value = parsePercentArg(fn.args);
        if (value != null) state.brightness = round2(value);
        break;
      }
      case 'contrast': {
        const value = parsePercentArg(fn.args);
        if (value != null) state.contrast = round2(value);
        break;
      }
      case 'saturate': {
        const value = parsePercentArg(fn.args);
        if (value != null) state.saturate = round2(value);
        break;
      }
      case 'hue-rotate': {
        const deg = parseAngleDeg(fn.args);
        if (deg != null) hueRotates.push(round2(deg));
        break;
      }
      case 'sepia': {
        const value = parsePercentArg(fn.args);
        if (value != null) sepiaPct = round2(value);
        break;
      }
      case 'blur': {
        const px = parseBlurPx(fn.args);
        if (px != null) state.blur = round2(px);
        break;
      }
      case 'url': {
        const marker = String(fn.args).match(/paper-sharpen-(-?(?:\d+\.?\d*|\.\d+))/);
        if (marker) {
          const parsed = Number(marker[1]);
          if (Number.isFinite(parsed)) sharpFromCss = Math.max(0, round2(parsed));
        }
        break;
      }
      default:
        // drop-shadow() and unknown functions are preserved elsewhere, not parsed as state.
        break;
    }
  }

  for (const fn of cssFunctions(backdropFilterStr)) {
    if (fn.name !== 'blur') continue;
    const px = parseBlurPx(fn.args);
    if (px != null) state.backdropBlur = round2(px);
  }

  // Warmth is encoded as sepia() + a warm hue-rotate(). A user hue rotate is
  // emitted first so warm filters with both values remain round-trippable.
  if (sepiaPct > 0.001) {
    state.warmth = Math.round(sepiaPct / WARM_SEPIA_PER_UNIT);
    if (hueRotates.length >= 2) {
      state.hue = round2(hueRotates[0]);
    } else if (hueRotates.length === 1) {
      const expectedWarmHue = -state.warmth * WARM_HUE_PER_UNIT;
      state.hue = Math.abs(hueRotates[0] - expectedWarmHue) <= 0.25 ? 0 : round2(hueRotates[0]);
    }
  } else if (hueRotates.length >= 2) {
    state.hue = round2(hueRotates[0]);
    const coolDeg = hueRotates[hueRotates.length - 1];
    state.warmth = -Math.round(coolDeg / WARM_HUE_PER_UNIT);
  } else if (hueRotates.length === 1) {
    // One hue-rotate with no sepia is read as the user's explicit hue. A cool
    // (negative) warmth emits the same CSS on rebuild, so round-trips stay stable.
    state.hue = round2(hueRotates[0]);
  }

  if (sharpFromCss != null) state.sharpen = sharpFromCss;
  else {
    const fallback = num(sharpenVal, 0);
    state.sharpen = fallback > 0 ? round2(fallback) : 0;
  }

  return state;
}

/**
 * Turns a normalized state object into clean CSS. Default/no-op values are
 * omitted so inline styles stay tiny.
 */
/**
 * @param {Partial<FilterState> | null | undefined} [state]
 * @returns {{ filter: string, backdropFilter: string, sharpen: number }}
 */
export function buildFilterCss(state = {}) {
  const s = { ...FILTER_DEFAULTS, ...(state || {}) };
  const brightness = clamp(num(s.brightness, 100), 0, 1000);
  const contrast = clamp(num(s.contrast, 100), 0, 1000);
  const saturate = clamp(num(s.saturate, 100), 0, 1000);
  const hue = num(s.hue, 0);
  const warmth = clamp(num(s.warmth, 0), -300, 300);
  const blur = Math.max(0, num(s.blur, 0));
  const sharpen = Math.max(0, num(s.sharpen, 0));
  const backdropBlur = Math.max(0, num(s.backdropBlur, 0));

  const parts = [];
  if (brightness !== 100) parts.push(`brightness(${fmt(brightness)}%)`);
  if (contrast !== 100) parts.push(`contrast(${fmt(contrast)}%)`);
  if (saturate !== 100) parts.push(`saturate(${fmt(saturate)}%)`);
  if (hue !== 0) parts.push(`hue-rotate(${fmt(hue)}deg)`);

  if (warmth > 0) {
    const sepia = clamp(warmth * WARM_SEPIA_PER_UNIT, 0, 100);
    const warmHue = warmth * WARM_HUE_PER_UNIT;
    parts.push(`sepia(${fmt(sepia)}%)`);
    parts.push(`hue-rotate(-${fmt(warmHue)}deg)`);
  } else if (warmth < 0) {
    parts.push(`hue-rotate(${fmt((-warmth) * WARM_HUE_PER_UNIT)}deg)`);
  }

  if (blur > 0) parts.push(`blur(${fmt(blur)}px)`);
  if (sharpen > 0) parts.push(sharpenUrl(sharpen));

  return {
    filter: parts.join(' '),
    backdropFilter: backdropBlur > 0 ? `blur(${fmt(backdropBlur)}px)` : '',
    sharpen: sharpen > 0 ? sharpen : 0
  };
}

const HUE_SCALE = new Set([15, 30, 60, 90, 180]);
const BLUR_SCALE = new Map([
  [4, 'sm'],
  [8, ''],
  [12, 'md'],
  [16, 'lg'],
  [24, 'xl'],
  [40, '2xl'],
  [64, '3xl']
]);

/**
 * @param {number} deg
 * @returns {string}
 */
function tailwindHue(deg) {
  if (!deg) return '';
  const abs = Math.abs(deg);
  if (HUE_SCALE.has(abs)) return deg < 0 ? `-hue-rotate-${abs}` : `hue-rotate-${abs}`;
  return `hue-rotate-[${fmt(deg)}deg]`;
}

/**
 * @param {string} prefix
 * @param {number} value
 * @returns {string}
 */
function tailwindPercentUtility(prefix, value) {
  if (value === 100) return '';
  if (Number.isInteger(value) && Math.abs(value) < 1000) return `${prefix}-${value}`;
  return `${prefix}-[${fmt(value)}%]`;
}

/**
 * @param {string} prefix
 * @param {number} px
 * @returns {string}
 */
function tailwindBlur(prefix, px) {
  if (px <= 0) return '';
  if (BLUR_SCALE.has(px)) {
    const suffix = BLUR_SCALE.get(px);
    return suffix ? `${prefix}-${suffix}` : prefix;
  }
  return `${prefix}-[${fmt(px)}px]`;
}

/**
 * Idiomatic Tailwind filter utilities for a state object. Sharpen folds into a
 * crisp contrast bump since Tailwind has no native sharpen utility.
 */
/**
 * @param {Partial<FilterState> | null | undefined} [state]
 * @returns {string}
 */
export function filterToTailwind(state = {}) {
  const s = { ...FILTER_DEFAULTS, ...(state || {}) };
  const brightness = clamp(num(s.brightness, 100), 0, 1000);
  const contrast = clamp(num(s.contrast, 100), 0, 1000);
  const saturate = clamp(num(s.saturate, 100), 0, 1000);
  const hue = num(s.hue, 0);
  const warmth = num(s.warmth, 0);
  const blur = Math.max(0, num(s.blur, 0));
  const sharpen = Math.max(0, num(s.sharpen, 0));
  const backdropBlur = Math.max(0, num(s.backdropBlur, 0));

  const classes = [];
  const brightnessClass = tailwindPercentUtility('brightness', brightness);
  if (brightnessClass) classes.push(brightnessClass);

  // A little extra contrast approximates sharpening on the utility scale.
  const effectiveContrast = contrast + sharpen * 0.08;
  const contrastClass = tailwindPercentUtility('contrast', effectiveContrast);
  if (contrastClass) classes.push(contrastClass);

  const saturateClass = tailwindPercentUtility('saturate', saturate);
  if (saturateClass) classes.push(saturateClass);

  if (hue !== 0) classes.push(tailwindHue(hue));

  if (warmth > 0) {
    const sepia = clamp(warmth * WARM_SEPIA_PER_UNIT, 0, 100);
    classes.push(`sepia-[${fmt(sepia)}%]`);
    classes.push(tailwindHue(-warmth * WARM_HUE_PER_UNIT));
  } else if (warmth < 0) {
    classes.push(tailwindHue((-warmth) * WARM_HUE_PER_UNIT));
  }

  const blurClass = tailwindBlur('blur', blur);
  if (blurClass) classes.push(blurClass);

  const backdropClass = tailwindBlur('backdrop-blur', backdropBlur);
  if (backdropClass) classes.push(backdropClass);

  return classes.filter(Boolean).join(' ');
}

/**
 * Whether filterToTailwind() can write a whole `filter` (or `backdrop-filter`) value. It can't when the list holds other
 * functions, repeats one, or uses sepia() and hue-rotate() in a way that isn't a warmth, since those would be lost or changed.
 */
/**
 * @param {string | null | undefined} value
 * @param {{ backdrop?: boolean }} [options]
 * @returns {boolean}
 */
export function isTailwindFilter(value, { backdrop = false } = {}) {
  const fns = cssFunctions(value);
  if (!fns.length || new Set(fns.map((fn) => fn.name)).size !== fns.length) return false;
  if (backdrop) return fns.length === 1 && fns[0].name === 'blur' && parseBlurPx(fns[0].args) != null;
  /**
   * @param {CssFunction} fn
   * @returns {boolean}
   */
  const readable = ({ name, args }) => {
    if (name === 'blur') return parseBlurPx(args) != null;
    if (name === 'hue-rotate') return parseAngleDeg(args) != null;
    if (!['brightness', 'contrast', 'saturate', 'sepia'].includes(name)) return false;
    return parsePercentArg(args) != null && (/%\s*$/.test(args) || Number(args) <= 3); // Larger plain numbers are read as percentages
  };
  if (!fns.every(readable)) return false;
  /**
   * @param {CssFunction[]} list
   * @returns {number[]}
   */
  const amounts = (list) => ['sepia', 'hue-rotate'].map((name) => {
    const fn = list.find((entry) => entry.name === name);
    if (!fn) return 0;
    const amount = name === 'sepia' ? parsePercentArg(fn.args) : parseAngleDeg(fn.args);
    return amount ?? 0;
  });
  const rebuilt = cssFunctions(buildFilterCss(parseFilterCss(value, '')).filter);
  if (rebuilt.filter((fn) => fn.name === 'hue-rotate').length > 1) return false;
  const [now, then] = [amounts(fns), amounts(rebuilt)];
  return now.every((amount, i) => Math.abs(amount - then[i]) <= 0.25);
}

/**
 * Functions of a filter list the adjustments have no control for, as written
 * @param {string | null | undefined} value
 * @returns {string[]}
 */
const unmanagedFilters = (value) => cssFunctions(value)
  .filter((fn) => !['brightness', 'contrast', 'saturate', 'hue-rotate', 'sepia', 'blur'].includes(fn.name) && !/paper-sharpen-/.test(fn.args))
  .map((fn) => fn.raw);

/**
 * A backdrop-filter list with its blur() set to `px`, or taken out at 0. Everything else in it stays.
 * @param {string | null | undefined} value
 * @param {number} px
 * @returns {string}
 */
export function withBackdropBlur(value, px) {
  const blur = px > 0 ? `blur(${fmt(px)}px)` : '';
  const fns = cssFunctions(value);
  const at = fns.findIndex((fn) => fn.name === 'blur');
  const out = fns.map((fn, i) => (fn.name !== 'blur' ? fn.raw : i === at ? blur : ''));
  if (at < 0) out.push(blur);
  return out.filter(Boolean).join(' ');
}

/**
 * The filter lists in effect on a layer: its own when it has them, otherwise what a stylesheet gives it
 * @param {FilterElement | null | undefined} el
 * @returns {{ filter: string, backdropFilter: string }}
 */
export function effectiveFilters(el) {
  /** @type {Record<string, any>} */
  const style = el?.style || {};
  /** @type {Record<string, any> | null} */
  let sheet = null;
  /**
   * @param {...string} props
   * @returns {string}
   */
  const read = (...props) => {
    const own = props.map((prop) => style[prop] || style.getPropertyValue?.(prop)).find(Boolean);
    if (own) return own;
    try { sheet ||= /** @type {Record<string, any>} */ (/** @type {unknown} */ (getComputedStyle(/** @type {Element} */ (/** @type {unknown} */ (el))))); } catch { return ''; } // Plain mocks have no computed style
    return props.map((prop) => sheet?.[prop]).find((value) => value && value !== 'none') || '';
  };
  return { filter: read('filter'), backdropFilter: read('backdropFilter', 'webkitBackdropFilter') };
}

/**
 * Applies filter state to a DOM element, preserving drop-shadow() and any other function
 * the state has no key for, and keeping the sharpen amount on dataset.filterSharpen.
 */
/**
 * @param {FilterElement | null | undefined} el
 * @param {Partial<FilterState> | null | undefined} [state]
 * @returns {FilterElement | null | undefined}
 */
export function applyFiltersToElement(el, state = {}) {
  if (!el) return el;
  const built = buildFilterCss(state);
  const style = el.style || (el.style = {});

  const existing = effectiveFilters(el);
  let filter = [...unmanagedFilters(existing.filter), built.filter].filter(Boolean).join(' ');
  let backdropFilter = withBackdropBlur(existing.backdropFilter, Math.max(0, num(state?.backdropBlur, 0)));

  style.filter = filter;
  style.backdropFilter = backdropFilter;
  style.webkitBackdropFilter = backdropFilter;
  // With nothing left to write, a stylesheet's own filter would show again
  const rest = effectiveFilters(el);
  if (!filter && rest.filter) style.filter = filter = 'none';
  if (!backdropFilter && rest.backdropFilter) style.backdropFilter = style.webkitBackdropFilter = backdropFilter = 'none';

  if (typeof style.setProperty === 'function') {
    try {
      style.setProperty('filter', filter);
      style.setProperty('backdrop-filter', backdropFilter);
      style.setProperty('-webkit-backdrop-filter', backdropFilter);
    } catch {
      // Plain mock styles may only expose camelCase properties.
    }
  }

  if (!el.dataset) {
    try {
      el.dataset = {};
    } catch {
      // Ignore read-only datasets on exotic hosts.
    }
  }
  if (el.dataset) el.dataset.filterSharpen = String(built.sharpen);
  return el;
}
