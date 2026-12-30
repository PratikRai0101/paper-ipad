/**
 * Derived design-token expressions: CSS color-mix()/calc() validation,
 * OKLCH <-> sRGB conversion (CSS Color 4 / Björn Ottosson matrices) and
 * perceptually uniform 11-step OKLCH shade ramps.
 *
 * Pure ES module: works in the browser and in Node tests.
 */

import { rgbToOklch } from './codegen.js';

/**
 * @typedef {{ name: string, args: string }} FunctionCall
 */

/**
 * @param {number} n
 * @returns {number}
 */
const clamp01 = (n) => Math.min(1, Math.max(0, n));

/**
 * @param {unknown} hex
 * @returns {{ r: number, g: number, b: number } | null}
 */
export function hexToRgb(hex) {
  if (typeof hex !== 'string') return null;
  let value = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]+$/.test(value)) return null;
  if (value.length === 3 || value.length === 4) {
    value = value
      .slice(0, 3)
      .split('')
      .map((ch) => ch + ch)
      .join('');
  } else if (value.length === 6 || value.length === 8) {
    value = value.slice(0, 6);
  } else {
    return null;
  }
  return {
    r: parseInt(value.slice(0, 2), 16),
    g: parseInt(value.slice(2, 4), 16),
    b: parseInt(value.slice(4, 6), 16)
  };
}

/**
 * @param {number} c
 * @returns {number}
 */
const linearToSrgb = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);

/**
 * OKLCH -> linear sRGB, without gamut clamping (used for gamut checks).
 * @param {number} L
 * @param {number} C
 * @param {number} H
 * @returns {number[]}
 */
function oklchToLinearSrgb(L, C, H) {
  const hRad = (H * Math.PI) / 180;
  const a = C * Math.cos(hRad);
  const b = C * Math.sin(hRad);

  // Björn Ottosson OKLab -> LMS cube roots
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
  ];
}

/**
 * @param {number} n
 * @returns {string}
 */
const hexByte = (n) => Math.round(clamp01(n) * 255).toString(16).padStart(2, '0').toUpperCase();

/**
 * Exact inverse of rgbToOklch(). L is 0..1, C is chroma, H is degrees.
 * Out-of-sRGB channels are clamped to the 0..255 display gamut.
 * @param {unknown} L
 * @param {unknown} C
 * @param {unknown} H
 * @returns {string}
 */
export function oklchToHex(L, C, H) {
  const lightness = clamp01(Number.isFinite(Number(L)) ? Number(L) : 0);
  const chroma = Math.max(0, Number.isFinite(Number(C)) ? Number(C) : 0);
  const hue = Number.isFinite(Number(H)) ? Number(H) : 0;
  const [lr, lg, lb] = oklchToLinearSrgb(lightness, chroma, hue);
  return `#${hexByte(linearToSrgb(lr))}${hexByte(linearToSrgb(lg))}${hexByte(linearToSrgb(lb))}`;
}

/* ------------------------------------------------------------------ */
/* Expression safety & syntax validation                              */
/* ------------------------------------------------------------------ */

const DERIVED_FUNCTIONS = new Set(['color-mix', 'calc', 'min', 'max', 'clamp']);
const COLOR_FUNCTIONS = new Set(['rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'color', 'color-mix']);
const COLOR_SPACES = new Set([
  'srgb',
  'srgb-linear',
  'display-p3',
  'a98-rgb',
  'prophoto-rgb',
  'rec2020',
  'lab',
  'oklab',
  'xyz',
  'xyz-d50',
  'xyz-d65',
  'hsl',
  'hwb',
  'lch',
  'oklch'
]);

/**
 * Returns an error string for constructs no token may contain, whatever its type, otherwise null. A browser accepts
 * anything inside var(), so `CSS.supports` alone would let `var(--missing, url(...))` through and load it.
 * @param {unknown} value
 * @returns {string | null}
 */
export function tokenSafetyProblem(value) {
  if (typeof value !== 'string') return 'Expression must be a string.';
  const trimmed = value.trim();
  if (!trimmed) return 'Expression is empty.';
  if (/[;{}<>]/.test(trimmed)) return 'Expression contains disallowed characters (; { } < >).';
  if (/\\/.test(trimmed)) return 'Backslash escapes are not allowed in token expressions.';
  if (/\burl\s*\(/i.test(trimmed)) return 'url() is not allowed in token expressions.';
  if (/\b(?:image-set|image|src)\s*\(/i.test(trimmed)) return 'Image functions are not allowed in token expressions.';
  if (/\bexpression\s*\(/i.test(trimmed)) return 'expression() is not allowed in token expressions.';
  if (/\b(?:javascript|vbscript)\s*:/i.test(trimmed)) return 'Script URLs are not allowed in token expressions.';
  if (/\/\*/.test(trimmed)) return 'CSS comments are not allowed in token expressions.';
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return 'Control characters are not allowed in token expressions.';
  if (!hasBalancedParens(trimmed)) return 'Unbalanced parentheses.';
  return null;
}

/**
 * @param {string} value
 * @returns {boolean}
 */
function hasBalancedParens(value) {
  let depth = 0;
  let quote = '';
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (quote) {
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0 && quote === '';
}

/**
 * Matches a whole string that is one function call: name(args).
 * @param {string} value
 * @returns {FunctionCall | null}
 */
function topLevelFunction(value) {
  const match = /^([a-zA-Z][a-zA-Z0-9-]*)\s*\(/.exec(value);
  if (!match) return null;
  const open = value.indexOf('(', match[0].length - 1);
  let depth = 0;
  let quote = '';
  let close = -1;
  for (let i = open; i < value.length; i += 1) {
    const ch = value[i];
    if (quote) {
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        close = i;
        break;
      }
    }
  }
  if (close === -1) return null;
  if (value.slice(close + 1).trim() !== '') return null;
  return { name: match[1].toLowerCase(), args: value.slice(open + 1, close) };
}

/**
 * @param {string} value
 * @returns {string[]}
 */
function splitTopLevelCommas(value) {
  const parts = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (quote) {
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    else if (ch === ',' && depth === 0) {
      parts.push(value.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(value.slice(start));
  return parts;
}

/**
 * Replaces nested function calls with 0 until only arithmetic tokens remain.
 * @param {string} value
 * @returns {string}
 */
function unwrapMathFunctions(value) {
  let out = value;
  for (let i = 0; i < 32; i += 1) {
    const next = out.replace(/[a-zA-Z][a-zA-Z0-9-]*\s*\([^()]*\)/g, '0');
    if (next === out) break;
    out = next;
  }
  return out;
}

/**
 * Lightweight calc grammar check: values/operators balance, no dangling ops.
 * @param {unknown} rawArgs
 * @returns {string | null}
 */
function calcSyntaxProblem(rawArgs) {
  const args = String(rawArgs ?? '').trim();
  if (!args) return 'calc() needs an expression.';
  if (splitTopLevelCommas(args).length > 1) return 'calc() accepts a single expression without commas.';

  const unwrapped = unwrapMathFunctions(args);
  if (/[a-zA-Z]/.test(unwrapped.replace(/(?:\d|^)(?:px|rem|em|%|vh|vw|vmin|vmax|ch|ex|pt|pc|cm|mm|in|deg|rad|turn|ms|s|fr)\b/gi, ''))) {
    return 'calc() contains an invalid identifier.';
  }

  let i = 0;
  let expectValue = true;
  let depth = 0;
  while (i < unwrapped.length) {
    const ch = unwrapped[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '(') {
      if (!expectValue) return 'calc() is missing an operator before "(".';
      depth += 1;
      expectValue = true;
      i += 1;
      continue;
    }
    if (ch === ')') {
      if (expectValue || depth === 0) return 'calc() has an empty or unbalanced group.';
      depth -= 1;
      expectValue = false;
      i += 1;
      continue;
    }
    if ('+-*/'.includes(ch)) {
      if (expectValue) {
        if (ch !== '+' && ch !== '-') return `calc() cannot start with "${ch}".`;
        // Unary sign, still expecting a value.
      } else {
        if (ch === '/' && /^0(?:\.0+)?(?![.\d])/.test(unwrapped.slice(i + 1).trimStart())) {
          return 'calc() cannot divide by zero.';
        }
        expectValue = true;
      }
      i += 1;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      if (!expectValue) return 'calc() is missing an operator between values.';
      const rest = unwrapped.slice(i);
      const match = /^(?:\d+\.?\d*|\.\d+)(?:[a-zA-Z%]+)?/.exec(rest);
      if (!match) return 'calc() contains an invalid number.';
      const unit = /[a-zA-Z%]+/.exec(match[0])?.[0];
      if (unit && !/^(?:px|rem|em|%|vh|vw|vmin|vmax|ch|ex|pt|pc|cm|mm|in|deg|rad|turn|ms|s|fr)$/i.test(unit)) {
        return `calc() contains an unsupported unit "${unit}".`;
      }
      i += match[0].length;
      expectValue = false;
      continue;
    }
    // A replaced nested function call becomes 0, so anything left is invalid.
    return `calc() contains an unexpected character "${ch}".`;
  }
  if (expectValue) return 'calc() ends with a missing value.';
  if (depth !== 0) return 'calc() has unbalanced parentheses.';
  return null;
}

/**
 * @param {string} name
 * @param {string} args
 * @returns {string | null}
 */
function validateMathFunction(name, args) {
  if (name === 'calc') return calcSyntaxProblem(args);
  const parts = splitTopLevelCommas(args);
  if (name === 'clamp') {
    if (parts.length !== 3) return 'clamp() needs exactly three arguments.';
  } else if (parts.length < 1 || parts.some((part) => !part.trim())) {
    return `${name}() needs at least one argument.`;
  }
  for (const part of parts) {
    const problem = calcSyntaxProblem(part);
    if (problem) return problem;
  }
  return null;
}

/**
 * @param {string} part
 * @returns {string | null}
 */
function isColorStopPart(part) {
  let text = part.trim();
  if (!text) return 'Missing color in color-mix().';
  const pct = /\s+(-?(?:\d+\.?\d*|\.\d+)%)\s*$/.exec(text);
  if (pct) {
    const amount = parseFloat(pct[1]);
    if (!Number.isFinite(amount) || amount < 0 || amount > 100) return 'color-mix() percentages must be between 0% and 100%.';
    text = text.slice(0, pct.index).trim();
  }
  if (!text) return 'Missing color in color-mix().';
  if (/^#[0-9a-fA-F]{3,8}$/.test(text)) return null;
  if (/^(?!var$)[a-zA-Z]+$/i.test(text)) return null;
  // A color stop is a single function call: the whole token must be exactly one
  // function, so `rgb(255,0,0) junk()` or `var(bad)` are rejected instead of being
  // swallowed by a greedy match.
  const top = topLevelFunction(text);
  if (!top) return 'Invalid color in color-mix().';
  const fnName = top.name;
  if (COLOR_FUNCTIONS.has(fnName) || fnName === 'calc' || fnName === 'min' || fnName === 'max' || fnName === 'clamp') return null;
  if (fnName === 'var') return /^\s*--[A-Za-z0-9_-]+\s*(?:,[\s\S]+)?$/.test(top.args) ? null : 'var() needs a CSS custom property name.';
  return `Unsupported function in color-mix(): ${fnName}().`;
}

/**
 * @param {string} args
 * @returns {string | null}
 */
function validateColorMix(args) {
  const parts = splitTopLevelCommas(args);
  if (parts.length !== 3) return 'color-mix() needs an interpolation method and two colors.';
  const method = parts[0].trim();
  const match = /^in\s+([a-zA-Z0-9-]+)(?:\s+(shorter|longer|increasing|decreasing)\s+hue)?$/i.exec(method);
  if (!match) return 'color-mix() needs an interpolation method like "in oklch".';
  if (!COLOR_SPACES.has(match[1].toLowerCase())) return `Unsupported color-mix() interpolation space "${match[1]}".`;
  for (const part of [parts[1], parts[2]]) {
    const problem = isColorStopPart(part);
    if (problem) return problem;
  }
  return null;
}

/**
 * @param {FunctionCall} top
 * @param {string | null | undefined} type
 * @returns {string | null}
 */
function functionSyntaxProblem(top, type) {
  if (top.name === 'color-mix') {
    if (type && type !== 'color') return 'color-mix() is only valid for color tokens.';
    return validateColorMix(top.args);
  }
  if (top.name === 'calc' || top.name === 'min' || top.name === 'max' || top.name === 'clamp') {
    if (type === 'color') return `${top.name}() is not a valid color token value.`;
    return validateMathFunction(top.name, top.args);
  }
  if (COLOR_FUNCTIONS.has(top.name)) {
    if (!top.args.trim()) return `${top.name}() needs arguments.`;
    if (type && type !== 'color') return `${top.name}() is only valid for color tokens.`;
    return null;
  }
  if (top.name === 'var') {
    if (!/^\s*--[A-Za-z0-9_-]+\s*(?:,[\s\S]+)?$/.test(top.args)) return 'var() needs a CSS custom property name.';
    return null;
  }
  return `Unsupported function "${top.name}()".`;
}

/**
 * True for safe, syntactically valid derived expression functions.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isDerivedTokenExpr(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (tokenSafetyProblem(trimmed)) return false;
  const top = topLevelFunction(trimmed);
  if (!top || !DERIVED_FUNCTIONS.has(top.name)) return false;
  return functionSyntaxProblem(top, null) === null;
}

/**
 * Validates a token value / derived expression. Returns null when valid or a
 * human-readable error string when invalid.
 * @param {unknown} type
 * @param {unknown} value
 * @returns {string | null}
 */
export function validateTokenExpr(type, value) {
  if (typeof value !== 'string') return 'Token value must be a string.';
  const trimmed = value.trim();
  const safety = tokenSafetyProblem(trimmed);
  if (safety) return safety;
  const tokenType = typeof type === 'string' ? type : '';

  const top = topLevelFunction(trimmed);
  if (top) {
    return functionSyntaxProblem(top, tokenType);
  }

  // Simple literal values (hex, lengths/numbers, keywords).
  if (tokenType === 'color') {
    if (/^#[0-9a-fA-F]{3,8}$/.test(trimmed)) return null;
    if (/^[a-zA-Z]+$/.test(trimmed)) return null;
    return 'Invalid color value.';
  }

  if (/^-?(?:\d+\.?\d*|\.\d+)(?:px|rem|em|%|vh|vw|vmin|vmax|ch|ex|pt|pc|cm|mm|in|deg|rad|turn|ms|s|fr)?$/i.test(trimmed)) {
    return null;
  }
  if (/^#[0-9a-fA-F]{3,8}$/.test(trimmed) && !tokenType) return null;
  if (/^[a-zA-Z]+$/.test(trimmed)) return null; // named keywords, e.g. "normal"
  return 'Invalid token value.';
}

/* ------------------------------------------------------------------ */
/* OKLCH shade ramp                                                    */
/* ------------------------------------------------------------------ */

const SCALE_STEPS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];
// Perceptually even Tailwind-like lightness anchors, strictly decreasing.
const SCALE_LIGHTNESS = [0.97, 0.93, 0.86, 0.78, 0.7, 0.62, 0.53, 0.44, 0.36, 0.28, 0.2];
const SCALE_CHROMA_FACTORS = [0.12, 0.24, 0.44, 0.64, 0.86, 1, 0.94, 0.84, 0.72, 0.58, 0.44];
const SCALE_MIX = [
  [10, 'white'],
  [25, 'white'],
  [45, 'white'],
  [65, 'white'],
  [82, 'white'],
  [100, 'white'],
  [88, 'black'],
  [74, 'black'],
  [58, 'black'],
  [42, 'black'],
  [26, 'black']
];

/**
 * @param {number} L
 * @param {number} C
 * @param {number} H
 * @returns {boolean}
 */
function oklchInGamut(L, C, H) {
  const [r, g, b] = oklchToLinearSrgb(L, C, H);
  const eps = 1e-4;
  return r >= -eps && r <= 1 + eps && g >= -eps && g <= 1 + eps && b >= -eps && b <= 1 + eps;
}

/**
 * Largest chroma that still fits inside the sRGB gamut at this lightness/hue.
 * @param {number} L
 * @param {number} H
 * @returns {number}
 */
function maxChromaFor(L, H) {
  let lo = 0;
  let hi = 0.4;
  for (let i = 0; i < 24; i += 1) {
    const mid = (lo + hi) / 2;
    if (oklchInGamut(L, mid, H)) lo = mid;
    else hi = mid;
  }
  return lo;
}

/*
 * Builds an 11-step OKLCH shade ramp from any #RRGGBB color.
 * Chroma is scaled down toward the extremes and clamped to the sRGB gamut so
 * lightness advances monotonically from 50 (lightest) to 950 (darkest).
 */
/**
 * @param {unknown} baseHex
 * @returns {Array<{ step: number, hex: string, oklch: string, colorMixExpr: string }>}
 */
export function generateOklchScale(baseHex) {
  const rgb = hexToRgb(baseHex);
  if (!rgb) throw new Error(`Invalid hex color: ${String(baseHex)}`);
  const normalizedBase = `#${hexByte(rgb.r / 255)}${hexByte(rgb.g / 255)}${hexByte(rgb.b / 255)}`;
  const base = rgbToOklch(rgb.r, rgb.g, rgb.b);
  const hue = base.H;

  return SCALE_STEPS.map((step, index) => {
    const L = SCALE_LIGHTNESS[index];
    const maxChroma = maxChromaFor(L, hue);
    const C = Math.max(0, Math.min(base.C * SCALE_CHROMA_FACTORS[index], maxChroma * 0.98));
    const hex = oklchToHex(L, C, hue);
    const oklch = `oklch(${(L * 100).toFixed(1)}% ${C.toFixed(3)} ${hue.toFixed(1)})`;
    const [percent, partner] = SCALE_MIX[index];
    const colorMixExpr = `color-mix(in oklch, ${normalizedBase} ${percent}%, ${partner})`;
    return { step, hex, oklch, colorMixExpr };
  });
}

/**
 * @param {unknown} baseTokenName
 * @returns {string}
 */
function normalizeBaseVar(baseTokenName) {
  const raw = String(baseTokenName ?? '').trim();
  if (/^--[\w-]*\w$/.test(raw)) return raw;
  const slug = raw.replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '');
  return `--${slug || 'color-brand'}`;
}

/**
 * Ready-to-insert Paper color tokens for a full 11-step derived scale.
 * `mode: 'oklch'` writes hex values computed in OKLCH; `mode: 'color-mix'`
 * writes live CSS color-mix() expressions referencing the base token.
 * @param {unknown} baseTokenName
 * @param {unknown} baseHex
 * @param {{ mode?: string }} [options]
 * @returns {Array<{ group: string, name: string, cssVar: string, type: string, value: string }>}
 */
export function buildDerivedScaleTokens(baseTokenName, baseHex, { mode = 'oklch' } = {}) {
  const baseVar = normalizeBaseVar(baseTokenName);
  const scale = generateOklchScale(baseHex);
  return scale.map((entry, index) => {
    const name = `${baseVar}-${entry.step}`;
    let value = entry.hex;
    if (mode === 'color-mix') {
      const [percent, partner] = SCALE_MIX[index];
      value = `color-mix(in oklch, var(${baseVar}) ${percent}%, ${partner})`;
    }
    return {
      group: 'Color',
      name,
      cssVar: name,
      type: 'color',
      value
    };
  });
}
