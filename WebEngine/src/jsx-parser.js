/**
 * Paper for iPad — Zero-Dependency Safe JSX Parser & Renderer
 *
 * Pure JavaScript, no DOM, no eval, no new Function. Runs identically in Node
 * tests and inside the iPad WKWebView. Parses a practical JSX/HTML subset into
 * an AST and renders sanitized HTML with:
 *  - standard HTML + SVG tags, fragments, self-closing/void tags, mixed text
 *  - JSX comments, string/number/boolean/object/array props, style objects
 *  - built-in WebGL2 shader tags (FlutedGlass, LiquidMetal, ...)
 *  - registered custom components with props, defaults, slots and instance tags
 *  - strict stripping of scripts, styles, embeds, forms, SMIL, event handlers and unsafe URLs
 *
 * `parseJsxComponentModule()` statically extracts a component function's name,
 * destructured props/defaults, and JSX return body without executing any code.
 */

import { escapeHtml, isSafeSrcset, isSafeUrl } from './codegen.js';
import { shaderDefaults } from './shaders/gl-engine.js';

export const SHADER_TAGS = Object.freeze({
  FlutedGlass: 'fluted-glass',
  LiquidMetal: 'liquid-metal',
  MeshGradient: 'mesh-gradient',
  HalftoneDither: 'halftone-dither',
  GrainGradient: 'grain-gradient',
  HalftoneCMYK: 'halftone-cmyk',
  GodRays: 'god-rays',
  PaperTexture: 'paper-texture',
  DotOrbit: 'dot-orbit',
  DotGrid: 'dot-grid',
  Warp: 'warp',
  Spiral: 'spiral',
  Water: 'water',
  PerlinNoise: 'perlin-noise',
  Voronoi: 'voronoi',
  NeuroNoise: 'neuro-noise',
  Metaballs: 'metaballs',
  ImageDithering: 'image-dithering',
  HalftoneDots: 'halftone-dots',
  LensDistortion: 'lens-distortion',
  Heatmap: 'heatmap',
  GemSmoke: 'gem-smoke',
  StaticMeshGradient: 'static-mesh-gradient',
  StaticRadialGradient: 'static-radial-gradient',
  Dithering: 'dithering',
  Swirl: 'swirl',
  Waves: 'waves',
  SimplexNoise: 'simplex-noise',
  PulsingBorder: 'pulsing-border',
  ColorPanels: 'color-panels',
  SmokeRing: 'smoke-ring',
  ParticleSystem: 'particle-system'
});

const FALLBACK_SHADER_DEFAULTS = Object.freeze({ angle: 132, tilt: 58, speed: 1, intensity: 1, scale: 1 });

function resolveShaderDefaults(id) {
  try {
    const defs = shaderDefaults(id);
    if (defs && typeof defs === 'object' && Number.isFinite(Number(defs.angle)) && Number.isFinite(Number(defs.tilt))) {
      return defs;
    }
  } catch { /* fall through */ }
  return FALLBACK_SHADER_DEFAULTS;
}

export const SHADER_IDS = Object.freeze(Object.values(SHADER_TAGS));
const SHADER_ID_TO_NAME = Object.freeze(
  Object.fromEntries(Object.entries(SHADER_TAGS).map(([name, id]) => [id, name]))
);

export class JsxParseError extends Error {
  constructor(message, index = null) {
    super(message);
    this.name = 'JsxParseError';
    this.index = index;
  }
}

const BLOCKED_TAGS = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'form', 'applet',
  'link', 'meta', 'base', 'template', 'noscript', 'noembed', 'noframes',
  'xmp', 'plaintext', 'mglyph', 'malignmark',
  // SVG SMIL animation / foreign content
  'animate', 'set', 'animatetransform', 'animatemotion', 'discard', 'foreignobject'
]);
const RAW_TEXT_BLOCKED = new Set(['script', 'style']);

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link',
  'meta', 'param', 'source', 'track', 'wbr'
]);

const BOOLEAN_ATTRS = new Set([
  'allowfullscreen', 'async', 'autofocus', 'autoplay', 'checked', 'controls',
  'default', 'defer', 'disabled', 'formnovalidate', 'hidden', 'inert', 'ismap',
  'itemscope', 'loop', 'multiple', 'muted', 'nomodule', 'novalidate', 'open',
  'playsinline', 'readonly', 'required', 'reversed', 'selected'
]);

const URL_ATTRS = new Set([
  'href', 'src', 'xlink:href', 'action', 'formaction', 'poster', 'background',
  'cite', 'longdesc', 'usemap', 'manifest', 'profile'
]);

const UNITLESS_CSS = new Set([
  'opacity', 'font-weight', 'line-height', 'z-index', 'flex', 'flex-grow',
  'flex-shrink', 'order', 'grid-column', 'grid-row', 'grid-column-start',
  'grid-column-end', 'grid-row-start', 'grid-row-end', 'column-count',
  'row-count', 'orphans', 'widows', 'tab-size', 'zoom', 'scale', 'aspect-ratio',
  'animation-iteration-count', 'font-size-adjust', 'stroke-width', 'stroke-opacity',
  'fill-opacity', 'flood-opacity', 'stop-opacity', 'stroke-miterlimit',
  'shape-image-threshold', 'math-depth', 'line-clamp', 'webkit-line-clamp'
]);

const SVG_KEEP_CASE = new Set([
  'viewBox', 'preserveAspectRatio', 'gradientUnits', 'gradientTransform',
  'patternUnits', 'patternContentUnits', 'patternTransform', 'clipPathUnits',
  'maskUnits', 'maskContentUnits', 'filterUnits', 'primitiveUnits',
  'markerUnits', 'markerWidth', 'markerHeight', 'refX', 'refY', 'textLength',
  'lengthAdjust', 'baseFrequency', 'numOctaves', 'stitchTiles', 'tableValues',
  'xChannelSelector', 'yChannelSelector', 'stdDeviation', 'specularConstant',
  'specularExponent', 'surfaceScale', 'diffuseConstant', 'kernelMatrix',
  'kernelUnitLength', 'targetX', 'targetY', 'edges', 'feColorMatrix',
  'spreadMethod', 'startOffset', 'viewTarget', 'attributeName', 'attributeType',
  'calcMode', 'keyTimes', 'keySplines', 'repeatCount', 'repeatDur'
]);

const NAMED_ENTITIES = Object.freeze({
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
  copy: '\u00a9', reg: '\u00ae', trade: '\u2122', hellip: '\u2026',
  mdash: '\u2014', ndash: '\u2013', lsquo: '\u2018', rsquo: '\u2019',
  ldquo: '\u201c', rdquo: '\u201d', middot: '\u00b7', times: '\u00d7',
  divide: '\u00f7', deg: '\u00b0', plusmn: '\u00b1', frac12: '\u00bd',
  frac14: '\u00bc', frac34: '\u00be', bull: '\u2022', larr: '\u2190',
  rarr: '\u2192', uarr: '\u2191', darr: '\u2193', tab: '\t', newline: '\n', colon: ':', semi: ';'
});

const UNRESOLVED = Symbol('unresolved');
const templateCache = new Map();

/* ─────────────────────────── small text / entity utils ─────────────────────────── */

function decodeEntities(str) {
  return String(str).replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]+);/g, (match, entity) => {
    if (entity[0] === '#') {
      const isHex = entity[1] === 'x' || entity[1] === 'X';
      const code = parseInt(entity.slice(isHex ? 2 : 1), isHex ? 16 : 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return '';
      try { return String.fromCodePoint(code); } catch { return ''; }
    }
    const lower = entity.toLowerCase();
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, lower) ? NAMED_ENTITIES[lower] : match;
  });
}

function cleanJsxText(raw) {
  const decoded = decodeEntities(raw);
  if (!/[\r\n]/.test(decoded)) return decoded;
  const lines = decoded.replace(/\r\n?/g, '\n').split('\n');
  let out = '';
  for (let i = 0; i < lines.length; i += 1) {
    let line = lines[i].replace(/\t/g, ' ');
    if (i !== 0) line = line.replace(/^ +/, '');
    if (i !== lines.length - 1) line = line.replace(/ +$/, '');
    if (!line) continue;
    if (out && !/\s$/.test(out) && !/^ /.test(line)) out += ' ';
    out += line;
  }
  return out;
}

function escapeSingleQuotedAttr(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/'/g, '&#39;');
}

function slugify(value) {
  return String(value ?? '')
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase() || 'component';
}

/** Paper Desktop writes `import Card from 'paper:components/card'` above JSX. Those lines are not layers. */
const LEADING_JS_TRIVIA = /^(?:\s|\/\/[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/;

function stripPaperComponentImports(source) {
  const original = String(source ?? '');
  let rest = original;
  const aliases = {};
  let found = false;
  for (;;) {
    const trivia = rest.match(LEADING_JS_TRIVIA)?.[0] ?? '';
    const afterTrivia = rest.slice(trivia.length);
    const match = afterTrivia.match(/^import\s+([A-Za-z_$][\w$]*)\s+from\s+(['"])paper:components\/([^'"]+)\2\s*;*/);
    if (!match) break;
    aliases[match[1]] = match[3].trim();
    rest = afterTrivia.slice(match[0].length);
    found = true;
  }
  if (!found) return { source: original, aliases };
  return { source: rest.replace(LEADING_JS_TRIVIA, ''), aliases };
}

/** Binds imported names to the registered component with that id, or that slugified name. */
function applyPaperComponentImports(components, aliases) {
  if (!components || !aliases) return components;
  const defs = [...new Set(components.values())];
  for (const [alias, rawTarget] of Object.entries(aliases)) {
    if (!/^[A-Za-z_$][\w$]*$/.test(alias)) continue;
    const target = String(rawTarget ?? '').trim();
    if (!target) continue;
    const lower = target.toLowerCase();
    const def = defs.find((item) => String(item.id || '').toLowerCase() === lower || slugify(item.name) === lower)
      || lookupComponent(components, target);
    if (!def) continue;
    components.set(alias, def);
    components.set(alias.toLowerCase(), def);
  }
  return components;
}

/* ─────────────────────────── JSX / HTML parser ─────────────────────────── */

function skipWs(src, i) {
  let j = i;
  while (j < src.length && /\s/.test(src[j])) j += 1;
  return j;
}

function skipQuoted(src, index, quote) {
  for (let i = index + 1; i < src.length; i += 1) {
    if (src[i] === '\\') { i += 1; continue; }
    if (src[i] === quote) return i;
  }
  return src.length;
}

function findMatchingBrace(src, openIndex) {
  if (src[openIndex] !== '{') return -1;
  let depth = 0;
  for (let i = openIndex; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipQuoted(src, i, ch);
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i + 2);
      if (nl === -1) return -1;
      i = nl;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end === -1) return -1;
      i = end + 1;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function readName(src, i) {
  if (!/[A-Za-z_$]/.test(src[i] || '')) return null;
  let j = i + 1;
  while (j < src.length && /[A-Za-z0-9_$.:\-]/.test(src[j])) j += 1;
  return { name: src.slice(i, j), end: j };
}

function readAttrName(src, i) {
  let j = i;
  while (j < src.length && !/[\s=/>]/.test(src[j]) && src[j] !== '{') j += 1;
  if (j === i) return null;
  return { name: src.slice(i, j), end: j };
}

function findTagEnd(src, start) {
  for (let i = start; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '"' || ch === "'") { i = skipQuoted(src, i, ch); continue; }
    if (ch === '>') return i;
  }
  return -1;
}

function skipBlockedElement(src, start, lower) {
  let depth = 1;
  let i = start;
  const openRe = new RegExp(`<\\s*${lower}(?=[\\s/>])`, 'ig');
  const closeRe = new RegExp(`</\\s*${lower}\\s*>`, 'ig');
  while (i < src.length) {
    openRe.lastIndex = i;
    closeRe.lastIndex = i;
    const om = openRe.exec(src);
    const cm = closeRe.exec(src);
    if (!cm) return src.length;
    if (om && om.index < cm.index) {
      const gt = findTagEnd(src, om.index);
      if (gt === -1) return src.length;
      if (src[gt - 1] !== '/') depth += 1;
      i = gt + 1;
      continue;
    }
    depth -= 1;
    i = cm.index + cm[0].length;
    if (depth === 0) return i;
  }
  return src.length;
}

function parseOpeningTag(src, start) {
  let i = start + 1;
  const nameInfo = readName(src, i);
  if (!nameInfo) throw new JsxParseError('Expected a tag name after "<"', start);
  const name = nameInfo.name;
  i = nameInfo.end;
  const attributes = [];

  while (i < src.length) {
    i = skipWs(src, i);
    if (i >= src.length) throw new JsxParseError(`Unterminated tag <${name}>`, start);
    if (src[i] === '/' && src[i + 1] === '>') {
      return { name, attributes, selfClosing: true, end: i + 2 };
    }
    if (src[i] === '>') {
      return { name, attributes, selfClosing: false, end: i + 1 };
    }
    if (src[i] === '{') {
      const close = findMatchingBrace(src, i);
      if (close === -1) throw new JsxParseError(`Unterminated expression in <${name}>`, i);
      const raw = src.slice(i + 1, close).trim();
      if (raw && !raw.startsWith('/*') && !raw.startsWith('//') && raw.startsWith('...')) {
        const expr = raw.slice(3).trim();
        const evaluated = evaluateStatic(expr, {});
        attributes.push({
          name: '...spread',
          spread: true,
          expression: true,
          raw: expr,
          value: evaluated === UNRESOLVED ? undefined : evaluated
        });
      }
      i = close + 1;
      continue;
    }

    const attrInfo = readAttrName(src, i);
    if (!attrInfo) throw new JsxParseError(`Unexpected character "${src[i]}" in <${name}>`, i);
    const attrName = attrInfo.name;
    i = skipWs(src, attrInfo.end);

    if (src[i] === '=') {
      i = skipWs(src, i + 1);
      if (src[i] === '"' || src[i] === "'") {
        const quote = src[i];
        i += 1;
        let val = '';
        while (i < src.length && src[i] !== quote) {
          val += src[i];
          i += 1;
        }
        if (i >= src.length) throw new JsxParseError(`Unterminated attribute ${attrName} on <${name}>`, start);
        i += 1;
        attributes.push({ name: attrName, value: decodeEntities(val), expression: false });
      } else if (src[i] === '{') {
        const close = findMatchingBrace(src, i);
        if (close === -1) throw new JsxParseError(`Unterminated attribute expression ${attrName} on <${name}>`, i);
        const raw = src.slice(i + 1, close).trim();
        let value;
        if (raw && !raw.startsWith('/*') && !raw.startsWith('//')) {
          const evaluated = evaluateStatic(raw, {});
          if (evaluated !== UNRESOLVED) value = evaluated;
        }
        attributes.push({ name: attrName, value, expression: true, raw });
        i = close + 1;
      } else {
        let val = '';
        while (i < src.length && !/[\s/>]/.test(src[i])) {
          val += src[i];
          i += 1;
        }
        if (!val) throw new JsxParseError(`Missing value for attribute ${attrName}`, i);
        attributes.push({ name: attrName, value: decodeEntities(val), expression: false });
      }
    } else {
      attributes.push({ name: attrName, value: true, expression: false, boolean: true });
    }
  }
  throw new JsxParseError(`Unterminated tag <${name}>`, start);
}

function parseNodesInternal(source, options = {}) {
  const src = String(source ?? '');
  const state = { src, i: 0, options };
  const root = { type: 'root', children: [] };
  const stack = [{ node: root, children: root.children, tag: null, fragment: true }];
  const top = () => stack[stack.length - 1];
  const append = (node) => { top().children.push(node); };

  while (state.i < src.length) {
    const ch = src[state.i];

    if (ch === '<') {
      if (src.startsWith('<!--', state.i)) {
        const end = src.indexOf('-->', state.i + 4);
        state.i = end === -1 ? src.length : end + 3;
        continue;
      }
      if (src.startsWith('<![CDATA[', state.i)) {
        const end = src.indexOf(']]>', state.i + 9);
        state.i = end === -1 ? src.length : end + 3;
        continue;
      }
      if (src.startsWith('<!', state.i) || src.startsWith('<?', state.i)) {
        const end = src.indexOf('>', state.i + 2);
        if (end === -1) throw new JsxParseError('Unterminated declaration', state.i);
        state.i = end + 1;
        continue;
      }
      if (src[state.i + 1] === '/') {
        let j = skipWs(src, state.i + 2);
        if (src[j] === '>') {
          state.i = j + 1;
          const frame = stack[stack.length - 1];
          if (stack.length <= 1 || !frame.fragment) {
            throw new JsxParseError('Unexpected closing fragment "</>"', state.i);
          }
          stack.pop();
          continue;
        }
        const nameInfo = readName(src, j);
        if (!nameInfo) throw new JsxParseError('Invalid closing tag', j);
        j = skipWs(src, nameInfo.end);
        if (src[j] !== '>') throw new JsxParseError(`Malformed closing tag </${nameInfo.name}>`, j);
        state.i = j + 1;
        const frame = stack[stack.length - 1];
        if (stack.length <= 1) throw new JsxParseError(`Unexpected closing tag </${nameInfo.name}>`, state.i);
        if (frame.fragment || frame.tag.toLowerCase() !== nameInfo.name.toLowerCase()) {
          throw new JsxParseError(
            `Mismatched closing tag </${nameInfo.name}> (expected </${frame.tag ?? ''}>)`,
            state.i
          );
        }
        stack.pop();
        continue;
      }
      if (src[state.i + 1] === '>') {
        const frag = { type: 'fragment', name: null, tagName: null, tag: null, attributes: [], children: [] };
        append(frag);
        stack.push({ node: frag, children: frag.children, tag: null, fragment: true });
        state.i += 2;
        continue;
      }

      const tagInfo = parseOpeningTag(src, state.i);
      state.i = tagInfo.end;
      const lower = tagInfo.name.toLowerCase();
      const isHtmlLowercaseTag = tagInfo.name === lower;

      if (BLOCKED_TAGS.has(lower)) {
        if (!tagInfo.selfClosing && RAW_TEXT_BLOCKED.has(lower)) {
          const closeRe = new RegExp(`</\\s*${lower}\\s*>`, 'ig');
          closeRe.lastIndex = state.i;
          const match = closeRe.exec(src);
          state.i = match ? match.index + match[0].length : src.length;
          continue;
        }
        if (tagInfo.selfClosing || (isHtmlLowercaseTag && VOID_TAGS.has(lower))) continue;
        state.i = skipBlockedElement(src, state.i, lower);
        continue;
      }

      const node = {
        type: 'element',
        name: tagInfo.name,
        tagName: tagInfo.name,
        tag: tagInfo.name,
        attributes: tagInfo.attributes,
        children: [],
        selfClosing: tagInfo.selfClosing
      };
      append(node);

      const isVoid = isHtmlLowercaseTag && VOID_TAGS.has(lower);
      if (tagInfo.selfClosing || isVoid) continue;
      stack.push({ node, children: node.children, tag: tagInfo.name, fragment: false });
      continue;
    }

    if (ch === '{') {
      const close = findMatchingBrace(src, state.i);
      if (close === -1) throw new JsxParseError('Unterminated JSX expression', state.i);
      const raw = src.slice(state.i + 1, close).trim();
      state.i = close + 1;
      if (!raw || raw.startsWith('/*') || raw.startsWith('//')) continue;
      const evaluated = evaluateStatic(raw, options);
      append({
        type: 'expression',
        raw,
        value: evaluated === UNRESOLVED ? undefined : evaluated,
        resolved: evaluated !== UNRESOLVED
      });
      continue;
    }

    let j = state.i;
    while (j < src.length && src[j] !== '<' && src[j] !== '{') j += 1;
    const rawText = src.slice(state.i, j);
    state.i = j;
    const text = cleanJsxText(rawText);
    if (text !== '') append({ type: 'text', value: text, text });
  }

  if (stack.length > 1) {
    const open = stack[stack.length - 1];
    throw new JsxParseError(`Unclosed tag <${open.tag ?? ''}>`, src.length);
  }
  return root;
}

/**
 * Parses JSX/HTML source into a plain-object AST.
 * @returns {{ type: 'root', children: Array<object> }}
 */
export function parseJsxToAst(source, options = {}) {
  const { source: stripped, aliases } = stripPaperComponentImports(source);
  const ast = parseNodesInternal(stripped, options);
  const merged = { ...(options.imports && typeof options.imports === 'object' ? options.imports : {}), ...aliases };
  if (Object.keys(merged).length) ast.imports = merged;
  return ast;
}

/* ─────────────────────────── static expression evaluator ─────────────────────────── */

const SAFE_HTML_MARK = Symbol('paper-safe-html');

class SafeHtmlValue {
  constructor(html) {
    this[SAFE_HTML_MARK] = true;
    this.html = String(html ?? '');
  }
  toString() { return this.html; }
}

const isSafeHtmlValue = (value) => value instanceof SafeHtmlValue;

class JsxLambdaValue {
  constructor(params, body, closure) {
    this.params = params;
    this.body = body;
    this.closure = closure;
  }
}

const DANGEROUS_PROPERTY_KEYS = new Set([
  '__proto__', 'constructor', 'prototype', 'caller', 'callee', 'arguments'
]);

const SAFE_MATH = Object.freeze(Object.assign(Object.create(null), {
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
  min: Math.min,
  max: Math.max,
  abs: Math.abs,
  pow: Math.pow,
  sqrt: Math.sqrt,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  atan2: Math.atan2,
  log: Math.log,
  exp: Math.exp,
  trunc: Math.trunc,
  sign: Math.sign,
  hypot: Math.hypot,
  PI: Math.PI,
  E: Math.E,
  SQRT2: Math.SQRT2,
  LN2: Math.LN2
}));

const SAFE_ARRAY_NAMESPACE = Object.freeze(Object.assign(Object.create(null), {
  isArray: Array.isArray
}));

const SAFE_GLOBALS = Object.freeze(Object.assign(Object.create(null), {
  Math: SAFE_MATH,
  Array: SAFE_ARRAY_NAMESPACE,
  Number,
  String,
  Boolean
}));

const SAFE_FUNCTIONS = new WeakSet();
for (const value of Object.values(SAFE_MATH)) {
  if (typeof value === 'function') SAFE_FUNCTIONS.add(value);
}
SAFE_FUNCTIONS.add(Array.isArray);
SAFE_FUNCTIONS.add(Number);
SAFE_FUNCTIONS.add(String);
SAFE_FUNCTIONS.add(Boolean);

const ARRAY_METHODS = new Set(['map', 'filter', 'slice', 'join', 'includes', 'indexOf', 'concat']);
const STRING_METHODS = new Set([
  'toUpperCase', 'toLowerCase', 'trim', 'trimStart', 'trimEnd', 'slice', 'substring',
  'startsWith', 'endsWith', 'includes', 'replace', 'split', 'charAt', 'padStart', 'padEnd', 'repeat'
]);
const MAX_ARRAY_ITERATIONS = 200;
const MAX_LAMBDA_DEPTH = 32;

function parseLambdaParams(text) {
  const params = [];
  const raw = String(text ?? '').trim();
  if (!raw) return params;
  for (const rawPart of splitTopLevel(raw, ',')) {
    let entry = rawPart.trim();
    if (!entry || entry.startsWith('...')) continue;
    const eq = findTopLevelChar(entry, '=');
    if (eq !== -1) entry = entry.slice(0, eq).trim();
    const colon = findTopLevelChar(entry, ':');
    if (colon !== -1) entry = entry.slice(0, colon).trim();
    if (!/^[A-Za-z_$][\w$]*$/.test(entry)) return [];
    params.push(entry);
  }
  return params;
}

function invokeJsxLambda(lambda, args, currentDepth = 0) {
  if (!(lambda instanceof JsxLambdaValue)) return UNRESOLVED;
  const closure = lambda.closure || {};
  const depth = Math.max(Number(currentDepth) || 0, Number(closure.depth) || 0) + 1;
  if (depth > MAX_LAMBDA_DEPTH) return UNRESOLVED;
  const scope = { ...(closure.locals || {}) };
  for (let idx = 0; idx < lambda.params.length; idx += 1) {
    scope[lambda.params[idx]] = args[idx];
  }
  return evaluateStatic(lambda.body, {
    props: closure.props || {},
    locals: scope,
    vars: closure.vars || {},
    lenient: closure.lenient !== false,
    renderJsx: closure.renderJsx,
    depth
  });
}

function runArrayMethod(array, method, args, depth) {
  if (method === 'map' || method === 'filter') {
    const callback = args[0];
    if (!(callback instanceof JsxLambdaValue)) return UNRESOLVED;
    const limit = Math.min(array.length, MAX_ARRAY_ITERATIONS);
    const out = [];
    for (let idx = 0; idx < limit; idx += 1) {
      const result = invokeJsxLambda(callback, [array[idx], idx, array], depth);
      if (result === UNRESOLVED) return UNRESOLVED;
      if (method === 'map') out.push(result);
      else if (result) out.push(array[idx]);
    }
    return out;
  }
  if (method === 'slice') {
    const nums = args.map((value) => Number(value));
    if (nums.some((value) => !Number.isFinite(value))) return UNRESOLVED;
    return array.slice(...nums);
  }
  if (method === 'join') {
    const separator = args.length && args[0] !== undefined ? String(args[0]) : ',';
    const formatItem = (value) => {
      if (isSafeHtmlValue(value)) return value.html;
      if (value === null || value === undefined) return '';
      if (typeof value === 'object') return JSON.stringify(value);
      return String(value);
    };
    const hasSafe = array.some((value) => isSafeHtmlValue(value));
    if (hasSafe) {
      const parts = array.map((value) => (isSafeHtmlValue(value) ? value.html : escapeHtml(formatItem(value))));
      return new SafeHtmlValue(parts.join(escapeHtml(separator)));
    }
    return array.map(formatItem).join(separator);
  }
  if (method === 'includes') return array.includes(args[0]);
  if (method === 'indexOf') return array.indexOf(args[0]);
  if (method === 'concat') {
    const out = [...array];
    for (const arg of args) {
      if (Array.isArray(arg)) out.push(...arg);
      else out.push(arg);
    }
    return out;
  }
  return UNRESOLVED;
}

function runStringMethod(str, method, args) {
  const first = args[0];
  switch (method) {
    case 'toUpperCase': return str.toUpperCase();
    case 'toLowerCase': return str.toLowerCase();
    case 'trim': return str.trim();
    case 'trimStart': return str.trimStart();
    case 'trimEnd': return str.trimEnd();
    case 'slice':
    case 'substring': {
      const nums = args.map((value) => Number(value));
      if (nums.some((value) => !Number.isFinite(value))) return UNRESOLVED;
      return method === 'slice' ? str.slice(...nums) : str.substring(...nums);
    }
    case 'startsWith': return str.startsWith(String(first ?? ''));
    case 'endsWith': return str.endsWith(String(first ?? ''));
    case 'includes': return str.includes(String(first ?? ''));
    case 'replace': {
      if (args.length < 2 || typeof args[0] === 'function') return UNRESOLVED;
      return str.split(String(args[0])).join(String(args[1] ?? ''));
    }
    case 'split': {
      if (first === undefined) return [str];
      let parts = str.split(String(first));
      if (args.length > 1) {
        const limit = Number(args[1]);
        if (Number.isFinite(limit)) parts = parts.slice(0, Math.max(0, Math.trunc(limit)));
      }
      return parts;
    }
    case 'charAt': {
      const index = Number(first);
      return str.charAt(Number.isFinite(index) ? Math.trunc(index) : 0);
    }
    case 'padStart':
    case 'padEnd': {
      const length = Number(first);
      if (!Number.isFinite(length) || length > 10000) return UNRESOLVED;
      const pad = args.length > 1 ? String(args[1]) : ' ';
      return method === 'padStart' ? str.padStart(Math.trunc(length), pad) : str.padEnd(Math.trunc(length), pad);
    }
    case 'repeat': {
      const count = Number(first);
      if (!Number.isFinite(count) || count < 0 || count > 1000) return UNRESOLVED;
      return str.repeat(Math.trunc(count));
    }
    default: return UNRESOLVED;
  }
}

function scanJsxTagEnd(src, lt) {
  if (src[lt] !== '<') return null;
  let i = lt + 1;
  if (src[i] === '>') return { end: i + 1, name: null, selfClosing: false, fragment: true };
  const nameInfo = readName(src, i);
  if (!nameInfo) return null;
  const tagName = nameInfo.name;
  i = nameInfo.end;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      const close = skipQuoted(src, i, ch);
      if (close >= src.length) return null;
      i = close + 1;
      continue;
    }
    if (ch === '{') {
      const close = findMatchingBrace(src, i);
      if (close === -1) return null;
      i = close + 1;
      continue;
    }
    if (ch === '/' && src[i + 1] === '>') {
      return { end: i + 2, name: tagName, selfClosing: true, fragment: false };
    }
    if (ch === '>') {
      return { end: i + 1, name: tagName, selfClosing: false, fragment: false };
    }
    i += 1;
  }
  return null;
}

/** Finds the end of the JSX element or fragment starting at `start`, or -1. */
function readJsxRange(src, start) {
  if (src[start] !== '<') return -1;
  const stack = [];
  let i = start;
  if (src.startsWith('<>', i)) {
    stack.push('');
    i += 2;
  } else if (src[i + 1] === '/') {
    return -1;
  } else {
    const tag = scanJsxTagEnd(src, i);
    if (!tag) return -1;
    i = tag.end;
    if (tag.selfClosing) return i;
    stack.push(String(tag.name).toLowerCase());
  }
  while (i < src.length) {
    const ch = src[i];
    if (ch === '{') {
      const close = findMatchingBrace(src, i);
      if (close === -1) return -1;
      i = close + 1;
      continue;
    }
    if (ch === '<') {
      if (src.startsWith('<!--', i)) {
        const end = src.indexOf('-->', i + 4);
        if (end === -1) return -1;
        i = end + 3;
        continue;
      }
      if (src.startsWith('<![CDATA[', i)) {
        const end = src.indexOf(']]>', i + 9);
        if (end === -1) return -1;
        i = end + 3;
        continue;
      }
      if (src.startsWith('<!', i) || src.startsWith('<?', i)) {
        const end = src.indexOf('>', i + 2);
        if (end === -1) return -1;
        i = end + 1;
        continue;
      }
      if (src.startsWith('</', i)) {
        let j = skipWs(src, i + 2);
        if (src[j] === '>') {
          j += 1;
          stack.pop();
          i = j;
          if (!stack.length) return i;
          continue;
        }
        const nameInfo = readName(src, j);
        if (!nameInfo) return -1;
        j = skipWs(src, nameInfo.end);
        if (src[j] !== '>') return -1;
        stack.pop();
        i = j + 1;
        if (!stack.length) return i;
        continue;
      }
      if (src[i + 1] === '>') {
        stack.push('');
        i += 2;
        continue;
      }
      const tag = scanJsxTagEnd(src, i);
      if (!tag) return -1;
      i = tag.end;
      if (!tag.selfClosing) stack.push(String(tag.name).toLowerCase());
      continue;
    }
    i += 1;
  }
  return stack.length ? -1 : i;
}

function scanArrowExpressionEnd(source, start) {
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  for (let idx = start; idx < source.length; idx += 1) {
    const ch = source[idx];
    if (ch === '"' || ch === "'" || ch === '`') {
      idx = skipQuoted(source, idx, ch);
      continue;
    }
    if (ch === '/' && source[idx + 1] === '/') {
      const nl = source.indexOf('\n', idx + 2);
      if (nl === -1) return source.length;
      idx = nl;
      continue;
    }
    if (ch === '/' && source[idx + 1] === '*') {
      const end = source.indexOf('*/', idx + 2);
      if (end === -1) return source.length;
      idx = end + 1;
      continue;
    }
    if (ch === '<' && (source[idx + 1] === '>' || /[A-Za-z_$]/.test(source[idx + 1] || ''))) {
      const end = readJsxRange(source, idx);
      if (end > idx) {
        idx = end - 1;
        continue;
      }
    }
    if (ch === '(') paren += 1;
    else if (ch === ')') {
      if (paren === 0 && bracket === 0 && brace === 0) return idx;
      paren -= 1;
    } else if (ch === '[') bracket += 1;
    else if (ch === ']') bracket -= 1;
    else if (ch === '{') brace += 1;
    else if (ch === '}') {
      if (brace === 0 && paren === 0 && bracket === 0) return idx;
      brace -= 1;
    } else if ((ch === ',' || ch === ';') && paren === 0 && bracket === 0 && brace === 0) {
      return idx;
    }
  }
  return source.length;
}

function safePropertyHas(value, key) {
  if (value === null || value === undefined) return false;
  if (DANGEROUS_PROPERTY_KEYS.has(String(key))) return false;
  if (typeof value === 'string') {
    if (key === 'length') return true;
    const numeric = Number(key);
    return Number.isInteger(numeric) && numeric >= 0 && numeric < value.length;
  }
  return Object.prototype.hasOwnProperty.call(Object(value), key);
}

function evaluateStatic(raw, context = {}) {
  const src = String(raw ?? '');
  const ctx = context || {};
  const props = ctx.props && typeof ctx.props === 'object' ? ctx.props : {};
  const locals = ctx.locals && typeof ctx.locals === 'object' ? ctx.locals : {};
  const vars = ctx.vars && typeof ctx.vars === 'object' ? ctx.vars : {};
  const lenient = Boolean(ctx.lenient);
  const renderJsx = typeof ctx.renderJsx === 'function' ? ctx.renderJsx : null;
  const depth = Number(ctx.depth) || 0;
  let i = 0;

  const skip = () => { while (i < src.length && /\s/.test(src[i])) i += 1; };

  function parseEscape() {
    if (i >= src.length) return '';
    const e = src[i];
    i += 1;
    switch (e) {
      case 'n': return '\n';
      case 'r': return '\r';
      case 't': return '\t';
      case 'b': return '\b';
      case 'f': return '\f';
      case 'v': return '\v';
      case '0': return '\0';
      case '\\': return '\\';
      case "'": return "'";
      case '"': return '"';
      case '`': return '`';
      case 'x': {
        const hex = src.slice(i, i + 2);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) { i += 2; return String.fromCharCode(parseInt(hex, 16)); }
        return 'x';
      }
      case 'u': {
        if (src[i] === '{') {
          const end = src.indexOf('}', i + 1);
          if (end !== -1) {
            const hex = src.slice(i + 1, end);
            if (/^[0-9a-fA-F]{1,6}$/.test(hex)) {
              i = end + 1;
              const cp = parseInt(hex, 16);
              try { return String.fromCodePoint(cp); } catch { return ''; }
            }
          }
          return 'u';
        }
        const hex = src.slice(i, i + 4);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) { i += 4; return String.fromCharCode(parseInt(hex, 16)); }
        return 'u';
      }
      default: return e;
    }
  }

  function parseString(quote) {
    i += 1;
    let out = '';
    while (i < src.length) {
      const c = src[i];
      i += 1;
      if (c === quote) return out;
      if (c === '\\') out += parseEscape();
      else out += c;
    }
    return UNRESOLVED;
  }

  function parseTemplate() {
    i += 1; // `
    let out = '';
    while (i < src.length) {
      const c = src[i];
      if (c === '\\') { i += 1; out += parseEscape(); continue; }
      if (c === '`') { i += 1; return out; }
      if (c === '$' && src[i + 1] === '{') {
        const close = findMatchingBrace(src, i + 1);
        if (close === -1) return UNRESOLVED;
        const inner = src.slice(i + 2, close);
        const value = evaluateStatic(inner, {
          props, locals, vars, lenient, renderJsx, depth
        });
        if (value === UNRESOLVED) return UNRESOLVED;
        out += value == null ? '' : (isSafeHtmlValue(value) ? value.html : String(value));
        i = close + 1;
        continue;
      }
      out += c;
      i += 1;
    }
    return UNRESOLVED;
  }

  function parseNumber() {
    const start = i;
    if (src[i] === '-' || src[i] === '+') i += 1;
    while (i < src.length && /[0-9]/.test(src[i])) i += 1;
    if (src[i] === '.') {
      i += 1;
      while (i < src.length && /[0-9]/.test(src[i])) i += 1;
    }
    if (src[i] === 'e' || src[i] === 'E') {
      let j = i + 1;
      if (src[j] === '+' || src[j] === '-') j += 1;
      if (/[0-9]/.test(src[j] || '')) {
        i = j;
        while (i < src.length && /[0-9]/.test(src[i])) i += 1;
      }
    }
    const text = src.slice(start, i);
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return UNRESOLVED;
    return Number(text);
  }

  function lookupIdentifier(name) {
    if (name === 'props') return props;
    if (Object.prototype.hasOwnProperty.call(locals, name)) return locals[name];
    if (Object.prototype.hasOwnProperty.call(props, name)) return props[name];
    if (Object.prototype.hasOwnProperty.call(vars, name)) return vars[name];
    if (Object.prototype.hasOwnProperty.call(SAFE_GLOBALS, name)) return SAFE_GLOBALS[name];
    if (name === 'NaN') return NaN;
    if (name === 'Infinity') return Infinity;
    if (lenient) return undefined;
    return UNRESOLVED;
  }

  function parseCallArguments() {
    if (src[i] !== '(') return null;
    i += 1;
    skip();
    const args = [];
    if (src[i] === ')') { i += 1; return { args }; }
    while (i < src.length) {
      skip();
      const value = parseExpression();
      if (value === UNRESOLVED) return null;
      args.push(value);
      skip();
      if (src[i] === ',') {
        i += 1;
        skip();
        if (src[i] === ')') { i += 1; return { args }; }
        continue;
      }
      if (src[i] === ')') { i += 1; return { args }; }
      return null;
    }
    return null;
  }

  function parseArray() {
    i += 1; // [
    const arr = [];
    skip();
    if (src[i] === ']') { i += 1; return arr; }
    while (i < src.length) {
      skip();
      if (src[i] === ']') { i += 1; return arr; }
      if (src[i] === ',') { i += 1; continue; }
      const val = parseExpression();
      if (val === UNRESOLVED) return UNRESOLVED;
      arr.push(val);
      skip();
      if (src[i] === ',') { i += 1; continue; }
      if (src[i] === ']') { i += 1; return arr; }
      return UNRESOLVED;
    }
    return UNRESOLVED;
  }

  function parseObject() {
    i += 1; // {
    const obj = {};
    skip();
    if (src[i] === '}') { i += 1; return obj; }
    while (i < src.length) {
      skip();
      if (src[i] === '}') { i += 1; return obj; }
      if (src[i] === ',') { i += 1; continue; }
      if (src.startsWith('...', i)) {
        i += 3;
        skip();
        const spread = parseExpression();
        if (spread === UNRESOLVED) return UNRESOLVED;
        if (spread && typeof spread === 'object' && !Array.isArray(spread)) {
          for (const [k, v] of Object.entries(spread)) {
            if (!DANGEROUS_PROPERTY_KEYS.has(k)) obj[k] = v;
          }
        }
        skip();
        if (src[i] === ',') { i += 1; continue; }
        if (src[i] === '}') { i += 1; return obj; }
        return UNRESOLVED;
      }
      let key;
      if (src[i] === '"' || src[i] === "'") {
        key = parseString(src[i]);
        if (key === UNRESOLVED) return UNRESOLVED;
      } else {
        const start = i;
        while (i < src.length && /[A-Za-z0-9_$-]/.test(src[i])) i += 1;
        if (i === start) return UNRESOLVED;
        key = src.slice(start, i);
      }
      if (DANGEROUS_PROPERTY_KEYS.has(String(key))) return UNRESOLVED;
      skip();
      let value;
      if (src[i] === ':') {
        i += 1;
        skip();
        value = parseExpression();
        if (value === UNRESOLVED) return UNRESOLVED;
      } else if (/^[A-Za-z_$][\w$]*$/.test(key)) {
        value = lookupIdentifier(key);
        if (value === UNRESOLVED) return UNRESOLVED;
      } else {
        return UNRESOLVED;
      }
      obj[key] = value;
      skip();
      if (src[i] === ',') { i += 1; continue; }
      if (src[i] === '}') { i += 1; return obj; }
      return UNRESOLVED;
    }
    return UNRESOLVED;
  }

  function parseLambdaBody(params) {
    skip();
    if (i >= src.length) return UNRESOLVED;
    let bodyText;
    if (src[i] === '{') {
      const close = findMatchingDelimiter(src, i, '{', '}');
      if (close === -1) return UNRESOLVED;
      const block = src.slice(i + 1, close);
      const ret = extractTopLevelReturn(block);
      if (ret == null) return UNRESOLVED;
      bodyText = ret;
      i = close + 1;
    } else {
      const start = i;
      const end = scanArrowExpressionEnd(src, start);
      if (end <= start) return UNRESOLVED;
      bodyText = stripOuterParens(src.slice(start, end).trim());
      i = end;
    }
    return new JsxLambdaValue(params, bodyText, { props, locals, vars, lenient, renderJsx, depth });
  }

  function parseIdentifierPrimary() {
    const start = i;
    while (i < src.length && /[A-Za-z0-9_$]/.test(src[i])) i += 1;
    const name = src.slice(start, i);
    const afterName = skipWs(src, i);
    if (src.startsWith('=>', afterName)) {
      i = afterName + 2;
      return parseLambdaBody([name]);
    }
    let value;
    if (name === 'true') value = true;
    else if (name === 'false') value = false;
    else if (name === 'null') value = null;
    else if (name === 'undefined') value = undefined;
    else {
      value = lookupIdentifier(name);
      if (value === UNRESOLVED) return UNRESOLVED;
    }
    return value;
  }

  function parsePrimary() {
    skip();
    if (i >= src.length) return UNRESOLVED;
    const ch = src[i];
    if (ch === '"' || ch === "'") return parseString(ch);
    if (ch === '`') return parseTemplate();
    if (ch === '{') return parseObject();
    if (ch === '[') return parseArray();
    if (ch === '(') {
      const close = findMatchingDelimiter(src, i, '(', ')');
      if (close !== -1) {
        const afterClose = skipWs(src, close + 1);
        if (src.startsWith('=>', afterClose)) {
          const paramsText = src.slice(i + 1, close).trim();
          const params = parseLambdaParams(paramsText);
          if (paramsText && !params.length) return UNRESOLVED;
          i = afterClose + 2;
          return parseLambdaBody(params);
        }
      }
      i += 1;
      const val = parseExpression();
      if (val === UNRESOLVED) return UNRESOLVED;
      skip();
      if (src[i] !== ')') return UNRESOLVED;
      i += 1;
      return val;
    }
    if (ch === '<' && (src[i + 1] === '>' || /[A-Za-z_$]/.test(src[i + 1] || ''))) {
      const end = readJsxRange(src, i);
      if (end === -1) return UNRESOLVED;
      const rawJsx = src.slice(i, end);
      i = end;
      if (!renderJsx) return UNRESOLVED;
      let ast;
      try { ast = parseJsxToAst(rawJsx); } catch { return UNRESOLVED; }
      try { return new SafeHtmlValue(renderJsx(ast, locals)); } catch { return UNRESOLVED; }
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] || ''))) return parseNumber();
    if (/[A-Za-z_$]/.test(ch)) return parseIdentifierPrimary();
    return UNRESOLVED;
  }

  function parsePostfix() {
    let value = parsePrimary();
    if (value === UNRESOLVED) return UNRESOLVED;
    while (i < src.length) {
      skip();
      if (src[i] === '.') {
        let j = i + 1;
        if (!/[A-Za-z_$]/.test(src[j] || '')) return UNRESOLVED;
        while (j < src.length && /[A-Za-z0-9_$]/.test(src[j])) j += 1;
        const prop = src.slice(i + 1, j);
        if (DANGEROUS_PROPERTY_KEYS.has(prop)) return UNRESOLVED;
        const after = skipWs(src, j);
        const isCall = src[after] === '(';
        if (Array.isArray(value)) {
          if (prop === 'length' && !isCall) {
            value = value.length;
            i = j;
            continue;
          }
          if (ARRAY_METHODS.has(prop)) {
            if (!isCall) return UNRESOLVED;
            i = after;
            const call = parseCallArguments();
            if (!call) return UNRESOLVED;
            value = runArrayMethod(value, prop, call.args, depth);
            if (value === UNRESOLVED) return UNRESOLVED;
            continue;
          }
        }
        if (typeof value === 'string') {
          if (prop === 'length' && !isCall) {
            value = value.length;
            i = j;
            continue;
          }
          if (STRING_METHODS.has(prop)) {
            if (!isCall) return UNRESOLVED;
            i = after;
            const call = parseCallArguments();
            if (!call) return UNRESOLVED;
            value = runStringMethod(value, prop, call.args);
            if (value === UNRESOLVED) return UNRESOLVED;
            continue;
          }
        }
        if (value == null) {
          if (lenient) { value = undefined; i = j; continue; }
          return UNRESOLVED;
        }
        if (!safePropertyHas(value, prop)) {
          if (lenient) { value = undefined; i = j; continue; }
          return UNRESOLVED;
        }
        value = value[prop];
        i = j;
        continue;
      }
      if (src[i] === '[') {
        i += 1;
        skip();
        const key = parseExpression();
        if (key === UNRESOLVED) return UNRESOLVED;
        skip();
        if (src[i] !== ']') return UNRESOLVED;
        i += 1;
        if (DANGEROUS_PROPERTY_KEYS.has(String(key))) return UNRESOLVED;
        if (value == null) {
          if (lenient) { value = undefined; continue; }
          return UNRESOLVED;
        }
        if (!safePropertyHas(value, key)) {
          if (lenient) { value = undefined; continue; }
          return UNRESOLVED;
        }
        value = value[key];
        continue;
      }
      if (src[i] === '(') {
        const call = parseCallArguments();
        if (!call) return UNRESOLVED;
        if (value instanceof JsxLambdaValue) {
          value = invokeJsxLambda(value, call.args, depth);
          if (value === UNRESOLVED) return UNRESOLVED;
          continue;
        }
        if (typeof value === 'function' && SAFE_FUNCTIONS.has(value)) {
          try {
            value = value(...call.args);
          } catch {
            return UNRESOLVED;
          }
          if (typeof value === 'function' && !SAFE_FUNCTIONS.has(value)) return UNRESOLVED;
          continue;
        }
        return UNRESOLVED;
      }
      break;
    }
    return value;
  }

  function parseUnary() {
    skip();
    if (src[i] === '!') {
      i += 1;
      const value = parseUnary();
      if (value === UNRESOLVED) return UNRESOLVED;
      return !value;
    }
    if (src[i] === '+' || src[i] === '-') {
      const op = src[i];
      i += 1;
      const value = parseUnary();
      if (value === UNRESOLVED) return UNRESOLVED;
      const n = Number(value);
      if (!Number.isFinite(n)) return UNRESOLVED;
      return op === '-' ? -n : n;
    }
    return parsePostfix();
  }

  function parseMultiplicative() {
    let left = parseUnary();
    if (left === UNRESOLVED) return UNRESOLVED;
    while (true) {
      skip();
      const op = src[i];
      if (op !== '*' && op !== '/' && op !== '%') break;
      i += 1;
      const right = parseUnary();
      if (right === UNRESOLVED) return UNRESOLVED;
      const a = Number(left);
      const b = Number(right);
      if (!Number.isFinite(a) || !Number.isFinite(b)) return UNRESOLVED;
      if ((op === '/' || op === '%') && b === 0) return UNRESOLVED;
      left = op === '*' ? a * b : (op === '/' ? a / b : a % b);
    }
    return left;
  }

  function parseAdditive() {
    let left = parseMultiplicative();
    if (left === UNRESOLVED) return UNRESOLVED;
    while (true) {
      skip();
      const op = src[i];
      if (op !== '+' && op !== '-') break;
      i += 1;
      const right = parseMultiplicative();
      if (right === UNRESOLVED) return UNRESOLVED;
      if (op === '+' && (typeof left === 'string' || typeof right === 'string')) {
        left = String(left) + String(right);
        continue;
      }
      const a = Number(left);
      const b = Number(right);
      if (!Number.isFinite(a) || !Number.isFinite(b)) return UNRESOLVED;
      left = op === '+' ? a + b : a - b;
    }
    return left;
  }

  function parseRelational() {
    let left = parseAdditive();
    if (left === UNRESOLVED) return UNRESOLVED;
    while (true) {
      skip();
      let op = null;
      if (src.startsWith('<=', i) || src.startsWith('>=', i)) {
        op = src.slice(i, i + 2);
        i += 2;
      } else if (src[i] === '<' && src[i + 1] !== '=') {
        op = '<'; i += 1;
      } else if (src[i] === '>' && src[i + 1] !== '=') {
        op = '>'; i += 1;
      } else break;
      const right = parseAdditive();
      if (right === UNRESOLVED) return UNRESOLVED;
      if (op === '<') left = left < right;
      else if (op === '>') left = left > right;
      else if (op === '<=') left = left <= right;
      else left = left >= right;
    }
    return left;
  }

  function parseEquality() {
    let left = parseRelational();
    if (left === UNRESOLVED) return UNRESOLVED;
    while (true) {
      skip();
      let op = null;
      for (const candidate of ['===', '!==', '==', '!=']) {
        if (src.startsWith(candidate, i)) { op = candidate; break; }
      }
      if (!op) break;
      i += op.length;
      const right = parseRelational();
      if (right === UNRESOLVED) return UNRESOLVED;
      if (op === '===') left = left === right;
      else if (op === '!==') left = left !== right;
      else if (op === '==') left = left == right; // eslint-disable-line eqeqeq
      else left = left != right; // eslint-disable-line eqeqeq
    }
    return left;
  }

  function parseLogicalAnd() {
    let left = parseEquality();
    if (left === UNRESOLVED) return UNRESOLVED;
    while (true) {
      skip();
      if (!src.startsWith('&&', i)) break;
      i += 2;
      const right = parseEquality();
      if (left) {
        if (right === UNRESOLVED) return UNRESOLVED;
        left = right;
      }
    }
    return left;
  }

  function parseLogicalOr() {
    let left = parseLogicalAnd();
    if (left === UNRESOLVED) return UNRESOLVED;
    while (true) {
      skip();
      let op = null;
      if (src.startsWith('||', i)) op = '||';
      else if (src.startsWith('??', i)) op = '??';
      if (!op) break;
      i += op.length;
      const right = parseLogicalAnd();
      if (op === '||') {
        if (!left) {
          if (right === UNRESOLVED) return UNRESOLVED;
          left = right;
        }
      } else if (left === null || left === undefined) {
        if (right === UNRESOLVED) return UNRESOLVED;
        left = right;
      }
    }
    return left;
  }

  function parseConditional() {
    const test = parseLogicalOr();
    if (test === UNRESOLVED) return UNRESOLVED;
    skip();
    if (src[i] !== '?') return test;
    i += 1;
    skip();
    const consequent = parseConditional();
    skip();
    if (src[i] !== ':') return UNRESOLVED;
    i += 1;
    skip();
    const alternate = parseConditional();
    if (test) return consequent;
    return alternate;
  }

  function parseExpression() {
    return parseConditional();
  }

  const result = parseExpression();
  skip();
  if (i !== src.length) return UNRESOLVED;
  return result;
}

/* ─────────────────────────── CSS sanitizing ─────────────────────────── */

function decodeCssEscapes(value) {
  return String(value)
    .replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_m, hex) => {
      const cp = parseInt(hex, 16);
      try { return String.fromCodePoint(cp); } catch { return ''; }
    })
    .replace(/\\(.)/g, '$1');
}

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

function splitCssDeclarations(input) {
  const src = String(input);
  const parts = [];
  let start = 0;
  let depth = 0;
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

function resolveStyleEntries(styleValue) {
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
      if (!/^(--[A-Za-z0-9_-]+|[A-Za-z][A-Za-z0-9-]*)$/.test(prop)) continue;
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
    if (!prop || !/^(--[A-Za-z0-9_-]+|[A-Za-z][A-Za-z0-9-]*)$/.test(prop)) continue;
    if (prop === 'behavior' || prop === '-moz-binding') continue;
    const value = cssPropertyValue(prop, rawVal);
    if (!value || isUnsafeCssValue(value)) continue;
    entries.push([prop, value]);
  }
  return entries;
}

function styleEntriesToCss(entries) {
  if (!entries.length) return '';
  return `${entries.map(([prop, value]) => `${prop}: ${value}`).join('; ')};`;
}

function styleValueToCss(styleValue) {
  return styleEntriesToCss(resolveStyleEntries(styleValue));
}

/* ─────────────────────────── component helpers ─────────────────────────── */

function looksLikeComponentModule(source) {
  const trimmed = String(source ?? '').replace(/^\s*\/\*[\s\S]*?\*\/\s*/, '').replace(/^\s*(?:\/\/[^\n]*\n\s*)+/, '').trim();
  return /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+[A-Za-z_$][\w$]*\s*\(/.test(trimmed)
    || /^(?:export\s+)?(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=/.test(trimmed);
}

function normalizeComponentDef(key, raw) {
  if (raw == null) return null;
  let def;
  if (typeof raw === 'function') {
    def = { jsx: String(raw) };
  } else if (typeof raw === 'string') {
    def = { jsx: raw };
  } else if (typeof raw === 'object') {
    def = { ...raw };
  } else {
    return null;
  }
  if (!def.name && typeof key === 'string' && !key.startsWith('__')) def.name = key;
  if (!def.id) def.id = def.componentId || slugify(def.name || key || 'component');
  if (!def.name) def.name = def.id;
  return def;
}

function normalizeComponentsCollection(input) {
  const lookup = new Map();
  if (!input) return lookup;
  const add = (key, raw) => {
    const def = normalizeComponentDef(key, raw);
    if (!def) return;
    const names = [def.name, def.id, key].filter((v) => typeof v === 'string' && v);
    for (const name of names) {
      if (!lookup.has(name)) lookup.set(name, def);
      const lower = name.toLowerCase();
      if (!lookup.has(lower)) lookup.set(lower, def);
    }
  };
  if (input instanceof Map) {
    for (const [key, value] of input.entries()) add(key, value);
  } else if (Array.isArray(input)) {
    for (const item of input) {
      if (item && typeof item === 'object') add(item.name || item.id, item);
    }
  } else if (typeof input === 'object') {
    for (const [key, value] of Object.entries(input)) add(key, value);
  }
  return lookup;
}

function lookupComponent(components, name) {
  if (!components || !name) return null;
  return components.get(name) || components.get(name.toLowerCase()) || null;
}

function normalizeDefaults(raw) {
  const out = {};
  if (!raw) return out;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') { out[item] = undefined; continue; }
      if (item && typeof item === 'object' && typeof item.name === 'string') {
        if ('defaultValue' in item) out[item.name] = item.defaultValue;
        else if ('default' in item) out[item.name] = item.default;
        else if (item.hasDefault) out[item.name] = undefined;
        else out[item.name] = undefined;
      }
    }
  } else if (typeof raw === 'object') {
    for (const [key, value] of Object.entries(raw)) {
      if (value && typeof value === 'object' && !Array.isArray(value) && ('defaultValue' in value || 'default' in value)) {
        out[key] = 'defaultValue' in value ? value.defaultValue : value.default;
      } else {
        out[key] = value;
      }
    }
  }
  return out;
}

function getComponentTemplate(def) {
  const source = String(def.jsx ?? def.template ?? def.source ?? '').trim();
  if (templateCache.has(source)) return templateCache.get(source);
  let jsx = source;
  let defaults = {};
  let declarations = [];
  if (looksLikeComponentModule(source)) {
    try {
      const parsed = parseJsxComponentModule(source);
      if (parsed.jsx) jsx = parsed.jsx;
      defaults = parsed.defaults || {};
      declarations = Array.isArray(parsed.declarations) ? parsed.declarations : [];
    } catch {
      // Fall through to parsing the source as direct JSX; invalid markup will throw below.
    }
  }
  const ast = jsx ? parseJsxToAst(jsx) : { type: 'root', children: [] };
  const entry = { ast, defaults, declarations };
  if (templateCache.size > 200) templateCache.clear();
  templateCache.set(source, entry);
  return entry;
}

/** Evaluates a component module's local `const` bindings and pure helper functions in order. */
function evaluateComponentDeclarations(declarations, context = {}) {
  const locals = { ...(context.locals || {}) };
  if (!Array.isArray(declarations) || !declarations.length) return locals;
  const evalCtx = {
    props: context.props || {},
    locals,
    vars: context.vars || {},
    lenient: true,
    renderJsx: context.renderJsx,
    depth: Number(context.depth) || 0
  };
  for (const decl of declarations) {
    if (!decl || typeof decl.name !== 'string' || !/^[A-Za-z_$][\w$]*$/.test(decl.name)) continue;
    let value;
    if (decl.kind === 'function') {
      value = new JsxLambdaValue(Array.isArray(decl.params) ? decl.params : [], String(decl.expression ?? ''), {
        props: evalCtx.props,
        locals,
        vars: evalCtx.vars,
        lenient: true,
        renderJsx: context.renderJsx,
        depth: 0
      });
    } else {
      value = evaluateStatic(String(decl.expression ?? ''), evalCtx);
      if (value === UNRESOLVED) value = undefined;
    }
    locals[decl.name] = value;
  }
  return locals;
}

/* ─────────────────────────── attribute + slot resolution ─────────────────────────── */

function findAttribute(el, name) {
  const lower = String(name).toLowerCase();
  for (const attr of el.attributes || []) {
    if (attr && !attr.spread && String(attr.name).toLowerCase() === lower) return attr;
  }
  return null;
}

function resolveAttr(attr, ctx) {
  if (!attr) return undefined;
  if (attr.expression) {
    const raw = String(attr.raw ?? '').trim();
    const evaluated = evaluateStatic(raw, {
      props: ctx.props || {},
      locals: ctx.locals || {},
      vars: ctx.vars || {},
      lenient: Boolean(ctx.lenient)
    });
    if (evaluated !== UNRESOLVED) return evaluated;
    return attr.value;
  }
  return attr.value;
}

/** Names from a spread can be any string, so one with a space or quote in it could become a different attribute once parsed */
const isAttrName = (name) => /^[A-Za-z_][A-Za-z0-9_.:-]*$/.test(name);
const isBlockedAttr = (lower) => lower.startsWith('on') || lower === 'srcdoc' || lower === 'dangerouslysetinnerhtml';

function mapAttrName(name, inSvg) {
  if (inSvg) {
    if (name === 'className') return 'class';
    if (name === 'htmlFor') return 'for';
    if (SVG_KEEP_CASE.has(name)) return name;
    if (/^(?:data|aria)-/i.test(name)) return name;
    if (/[A-Z]/.test(name)) {
      return name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
    }
    return name;
  }
  if (name === 'className') return 'class';
  if (name === 'htmlFor') return 'for';
  return name.toLowerCase();
}

function collectStandardAttrs(el, ctx, opts = {}) {
  const inSvg = Boolean(opts.inSvg);
  const omitSlotAttr = Boolean(opts.omitSlotAttr || ctx.omitSlotAttr);
  const out = [];
  let className = '';
  const styleParts = [];

  const addSimple = (rawName, value) => {
    if (!isAttrName(rawName) || value === undefined || value === null) return;
    const lowerRaw = rawName.toLowerCase();
    if (isBlockedAttr(lowerRaw) || lowerRaw === 'key' || lowerRaw === 'ref') return;
    if (lowerRaw === 'slot' && omitSlotAttr) return;
    if (rawName === 'className' || rawName === 'class') {
      if (value === true || value === false || typeof value === 'object') return;
      const text = String(value).trim();
      if (text) className = className ? `${className} ${text}` : text;
      return;
    }
    if (lowerRaw === 'style') {
      for (const entry of resolveStyleEntries(value)) styleParts.push(entry);
      return;
    }
    const mappedName = mapAttrName(rawName, inSvg);
    const lowerName = mappedName.toLowerCase();
    if (!isAttrName(mappedName) || isBlockedAttr(lowerName) || lowerName === 'style') return; // Styles only get in above
    if (typeof value === 'boolean') {
      if (BOOLEAN_ATTRS.has(lowerName)) {
        if (value) out.push({ name: mappedName, value: true });
        return;
      }
      value = value ? 'true' : 'false';
    } else if (typeof value === 'object') {
      return;
    } else {
      value = String(value);
    }
    if (URL_ATTRS.has(lowerName) && !isSafeUrl(value)) return;
    if (lowerName === 'srcset' && !isSafeSrcset(value)) return;
    out.push({ name: mappedName, value });
  };

  for (const attr of el.attributes || []) {
    if (!attr) continue;
    if (attr.spread) {
      const spread = evaluateStatic(attr.raw || '', { props: ctx.props || {}, locals: ctx.locals || {}, lenient: Boolean(ctx.lenient) });
      if (spread && typeof spread === 'object' && !Array.isArray(spread)) {
        for (const [k, v] of Object.entries(spread)) addSimple(k, v);
      }
      continue;
    }
    const rawName = String(attr.name || '');
    let value;
    if (attr.expression) {
      const raw = String(attr.raw ?? '').trim();
      if (raw.startsWith('<')) continue;
      const evaluated = evaluateStatic(raw, {
        props: ctx.props || {},
        locals: ctx.locals || {},
        vars: ctx.vars || {},
        lenient: Boolean(ctx.lenient)
      });
      if (evaluated === UNRESOLVED) continue;
      value = evaluated;
    } else {
      value = attr.value;
    }
    addSimple(rawName, value);
  }

  if (className) out.push({ name: 'class', value: className });
  const styleCss = styleEntriesToCss(styleParts);
  if (styleCss) out.push({ name: 'style', value: styleCss });

  const extra = opts.extraAttrs || [];
  if (extra.length) {
    const extraNames = new Set(extra.map((a) => a.name));
    const filtered = out.filter((a) => !extraNames.has(a.name));
    filtered.push(...extra);
    return filtered;
  }
  return out;
}

function formatAttrs(attrs) {
  if (!attrs || !attrs.length) return '';
  return attrs.map((attr) => {
    if (attr.value === true) return ` ${attr.name}`;
    if (attr.singleQuote) return ` ${attr.name}='${escapeSingleQuotedAttr(attr.value)}'`;
    return ` ${attr.name}="${escapeHtml(attr.value)}"`;
  }).join('');
}

function styleEntriesForShader(styleValue) {
  const map = new Map();
  const defaults = [
    ['position', 'relative'],
    ['width', '100%'],
    ['height', '100%'],
    ['overflow', 'hidden']
  ];
  for (const [prop, val] of defaults) map.set(prop, val);
  for (const [prop, val] of resolveStyleEntries(styleValue)) map.set(prop, val);
  return styleEntriesToCss([...map.entries()]);
}

function normalizeSlotKey(value) {
  return String(value ?? '').trim().toLowerCase();
}

function getSlotOverride(el, ctx) {
  const slotAttr = findAttribute(el, 'data-slot');
  if (!slotAttr) return null;
  const rawSlot = resolveAttr(slotAttr, ctx);
  let key = normalizeSlotKey(rawSlot);
  if (!key || key === 'true') {
    const nameAttr = findAttribute(el, 'data-slot-name') || findAttribute(el, 'data-label');
    const label = nameAttr ? resolveAttr(nameAttr, ctx) : '';
    key = normalizeSlotKey(label) || 'default';
  }
  if (ctx.slotHtml && Object.prototype.hasOwnProperty.call(ctx.slotHtml, key)) {
    return ctx.slotHtml[key];
  }
  if (ctx.propSlots && Object.prototype.hasOwnProperty.call(ctx.propSlots, key)) {
    const val = ctx.propSlots[key];
    if (val != null && typeof val !== 'object') return escapeHtml(String(val));
  }
  return null;
}

/** With `slotMarkers`, slot content keeps a layout-neutral wrapper so an editor can tell it from the component's fixed parts. */
function markSlot(key, html, ctx) {
  if (!ctx.slotMarkers || ctx.inSvg) return html;
  return `<div data-slot="${escapeHtml(key)}" style="display: contents;">${html}</div>`;
}

function renderSlotPlaceholder(el, ctx) {
  const nameAttr = findAttribute(el, 'name');
  const rawName = nameAttr ? resolveAttr(nameAttr, ctx) : 'default';
  const key = normalizeSlotKey(rawName) || 'default';
  if (ctx.slotHtml && Object.prototype.hasOwnProperty.call(ctx.slotHtml, key)) {
    return markSlot(key, ctx.slotHtml[key], ctx);
  }
  if (ctx.propSlots && Object.prototype.hasOwnProperty.call(ctx.propSlots, key)) {
    const val = ctx.propSlots[key];
    if (val != null && typeof val !== 'object') return markSlot(key, escapeHtml(String(val)), ctx);
  }
  return markSlot(key, renderNodes(el.children || [], ctx, {}), ctx);
}

/* ─────────────────────────── renderer ─────────────────────────── */

function renderExpressionValue(value) {
  if (value === UNRESOLVED || value === undefined || value === null || typeof value === 'boolean') return '';
  if (isSafeHtmlValue(value)) return value.html;
  if (Array.isArray(value)) return value.map(renderExpressionValue).join('');
  if (typeof value === 'object') return escapeHtml(JSON.stringify(value));
  return escapeHtml(String(value));
}

function renderExpressionNode(node, ctx) {
  const raw = String(node.raw ?? '').trim();
  if (!raw) return '';
  if (raw === 'children' || raw === 'props.children') {
    if (ctx.slotHtml && Object.prototype.hasOwnProperty.call(ctx.slotHtml, 'default')) return markSlot('default', ctx.slotHtml.default, ctx);
    return markSlot('default', '', ctx);
  }
  if (raw.startsWith('<')) {
    try {
      const ast = parseJsxToAst(raw);
      return renderNodes(ast.children, ctx, {});
    } catch {
      return '';
    }
  }
  const renderJsx = (ast, extraLocals) => renderNodes(ast.children || [], {
    ...ctx,
    locals: { ...(ctx.locals || {}), ...(extraLocals || {}) }
  }, {});
  const evaluated = evaluateStatic(raw, {
    props: ctx.props || {},
    locals: ctx.locals || {},
    vars: ctx.vars || {},
    lenient: true,
    renderJsx
  });
  const value = evaluated === UNRESOLVED ? node.value : evaluated;
  return renderExpressionValue(value);
}

function renderShaderElement(el, shaderId, ctx, opts = {}) {
  const resolved = [];
  const extra = opts.extraAttrs || [];
  const extraNames = new Set(extra.map((a) => a.name));
  let className = '';
  let styleValue = null;
  let id = null;
  const passthrough = [];

  for (const attr of el.attributes || []) {
    if (!attr || attr.spread) continue;
    const rawName = String(attr.name || '');
    if (!isAttrName(rawName) || /^on/i.test(rawName)) continue;
    if (['angle', 'tilt', 'speed', 'tint', 'intensity', 'scale', 'type'].includes(rawName)) continue;
    const value = attr.expression
      ? evaluateStatic(attr.raw || '', { props: ctx.props || {}, locals: ctx.locals || {}, lenient: Boolean(ctx.lenient) })
      : attr.value;
    if (value === UNRESOLVED || value === undefined) continue;
    const lower = rawName.toLowerCase();
    if (rawName === 'className' || rawName === 'class') {
      if (value != null && typeof value !== 'object') className = String(value).trim();
      continue;
    }
    if (lower === 'style') { styleValue = value; continue; }
    if (lower === 'id') { id = value; continue; }
    if (lower.startsWith('data-') || lower.startsWith('aria-')) {
      if (value != null && typeof value !== 'object') passthrough.push({ name: rawName, value: String(value) });
    }
  }

  const getProp = (name) => {
    const attr = el.attributes?.find((a) => !a.spread && a.name === name);
    if (!attr) return undefined;
    if (attr.expression) {
      const evaluated = evaluateStatic(attr.raw || '', { props: ctx.props || {}, locals: ctx.locals || {}, lenient: Boolean(ctx.lenient) });
      return evaluated === UNRESOLVED ? attr.value : evaluated;
    }
    return attr.value;
  };
  const numberOr = (value, fallback) => {
    const n = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(n) ? n : fallback;
  };
  const defaults = resolveShaderDefaults(shaderId);
  const angle = numberOr(getProp('angle'), defaults.angle);
  const tilt = numberOr(getProp('tilt'), defaults.tilt);
  const speedRaw = getProp('speed');
  const defaultNumber = (key) => {
    if (!Object.prototype.hasOwnProperty.call(defaults, key)) return null;
    const num = Number(defaults[key]);
    return Number.isFinite(num) ? num : null;
  };
  const speed = speedRaw == null ? defaultNumber('speed') : numberOr(speedRaw, null);
  const tint = getProp('tint');
  const intensityRaw = getProp('intensity');
  const intensity = intensityRaw == null ? defaultNumber('intensity') : numberOr(intensityRaw, null);
  const scaleRaw = getProp('scale');
  const scale = scaleRaw == null ? defaultNumber('scale') : numberOr(scaleRaw, null);

  resolved.push({ name: 'data-shader', value: shaderId });
  resolved.push({ name: 'data-shader-angle', value: String(angle) });
  resolved.push({ name: 'data-shader-tilt', value: String(tilt) });
  if (speed != null) resolved.push({ name: 'data-shader-speed', value: String(speed) });
  if (tint != null && String(tint).trim()) resolved.push({ name: 'data-shader-tint', value: String(tint).trim() });
  if (intensity != null) resolved.push({ name: 'data-shader-intensity', value: String(intensity) });
  if (scale != null) resolved.push({ name: 'data-shader-scale', value: String(scale) });
  if (id != null) resolved.push({ name: 'id', value: String(id) });
  if (className) resolved.push({ name: 'class', value: className });
  const styleCss = styleEntriesForShader(styleValue);
  if (styleCss) resolved.push({ name: 'style', value: styleCss });
  for (const attr of passthrough) resolved.push(attr);

  const finalAttrs = resolved.filter((a) => !extraNames.has(a.name));
  finalAttrs.push(...extra);

  const childrenHtml = renderNodes(el.children || [], ctx, {});
  return `<div${formatAttrs(finalAttrs)}><canvas class="paper-gl-canvas" style="width: 100%; height: 100%; display: block;"></canvas>${childrenHtml}</div>`;
}

function renderComponentInstance(el, def, ctx, opts = {}) {
  const componentId = String(def.id || def.name || 'component');
  if ((ctx.stack || []).includes(componentId)) {
    throw new Error(`Cyclic component reference: ${componentId}`);
  }
  if ((ctx.depth || 0) >= 12) {
    throw new Error('Component expansion depth exceeded');
  }

  const props = {};
  const slotPropAsts = {};
  for (const attr of el.attributes || []) {
    if (!attr) continue;
    if (attr.spread) {
      const spread = evaluateStatic(attr.raw || '', { props: ctx.props || {}, locals: ctx.locals || {}, lenient: Boolean(ctx.lenient) });
      if (spread && typeof spread === 'object' && !Array.isArray(spread)) {
        for (const [k, v] of Object.entries(spread)) {
          if (!/^on/i.test(k) && k !== 'slot' && k !== 'key' && k !== 'ref') props[k] = v;
        }
      }
      continue;
    }
    const rawName = String(attr.name || '');
    if (!rawName || rawName === 'slot' || rawName === 'key' || rawName === 'ref') continue;
    if (/^on/i.test(rawName)) continue;
    if (attr.expression) {
      const raw = String(attr.raw ?? '').trim();
      if (raw.startsWith('<')) {
        try {
          const ast = parseJsxToAst(raw);
          slotPropAsts[rawName] = ast;
        } catch {
          // Keep the raw source as a string prop when it is not valid JSX.
        }
        props[rawName] = raw;
        continue;
      }
      const evaluated = evaluateStatic(raw, {
        props: ctx.props || {},
        locals: ctx.locals || {},
        vars: ctx.vars || {},
        lenient: Boolean(ctx.lenient)
      });
      if (evaluated === UNRESOLVED) continue;
      props[rawName] = evaluated;
    } else {
      props[rawName] = attr.value;
    }
  }

  const template = getComponentTemplate(def);
  const defaults = {
    ...template.defaults,
    ...normalizeDefaults(def.defaults),
    ...normalizeDefaults(def.props)
  };
  const mergedProps = { ...defaults, ...props };

  const slotNodes = new Map();
  const defaultChildren = [];
  for (const child of el.children || []) {
    if (child.type === 'text' && !String(child.value ?? '').trim()) continue;
    if (child.type === 'element') {
      const slotAttr = findAttribute(child, 'slot');
      if (slotAttr) {
        const rawSlot = resolveAttr(slotAttr, ctx);
        if (rawSlot !== undefined && rawSlot !== null && String(rawSlot).trim()) {
          const key = normalizeSlotKey(rawSlot);
          if (!slotNodes.has(key)) slotNodes.set(key, []);
          slotNodes.get(key).push(child);
          continue;
        }
      }
    }
    defaultChildren.push(child);
  }

  const slotHtml = {};
  if (defaultChildren.length) {
    slotHtml.default = renderNodes(defaultChildren, ctx, { omitSlotAttr: true });
  }
  for (const [key, nodes] of slotNodes) {
    slotHtml[key] = renderNodes(nodes, ctx, { omitSlotAttr: true });
  }
  for (const [propName, ast] of Object.entries(slotPropAsts)) {
    const key = normalizeSlotKey(propName);
    if (!Object.prototype.hasOwnProperty.call(slotHtml, key)) {
      slotHtml[key] = renderNodes(ast.children, ctx, { omitSlotAttr: true });
    }
  }

  const propsJson = JSON.stringify(mergedProps);
  const ownPropsJson = JSON.stringify(props); // Without the defaults, so a changed default never replaces a prop that was passed
  const componentExtra = [
    { name: 'data-component-ref', value: componentId },
    { name: 'data-props', value: propsJson, singleQuote: true },
    { name: 'data-own-props', value: ownPropsJson, singleQuote: true }
  ];

  const declarations = Array.isArray(def.declarations) && def.declarations.length
    ? def.declarations
    : (template.declarations || []);
  const templateCtx = {
    ...ctx,
    components: template.ast?.imports && Object.keys(template.ast.imports).length
      ? applyPaperComponentImports(new Map(ctx.components || []), template.ast.imports)
      : ctx.components,
    props: mergedProps,
    locals: ctx.locals || {},
    depth: (ctx.depth || 0) + 1,
    stack: [...(ctx.stack || []), componentId],
    slotHtml,
    propSlots: mergedProps,
    omitSlotAttr: false,
    inSvg: false,
    lenient: true
  };
  const renderJsxForComponent = (ast, extraLocals) => {
    const innerCtx = {
      ...templateCtx,
      locals: { ...(templateCtx.locals || {}), ...(extraLocals || {}) }
    };
    return renderNodes(ast.children || [], innerCtx, {});
  };
  const moduleLocals = evaluateComponentDeclarations(declarations, {
    props: mergedProps,
    locals: ctx.locals || {},
    vars: ctx.vars || {},
    lenient: true,
    renderJsx: renderJsxForComponent
  });
  templateCtx.locals = moduleLocals;

  const templateComponents = template.ast?.imports && Object.keys(template.ast.imports).length
    ? applyPaperComponentImports(new Map(ctx.components || []), template.ast.imports)
    : ctx.components;
  const children = template.ast.children || [];
  const meaningful = children.filter((node) => !(node.type === 'text' && !String(node.value ?? '').trim()));

  if (meaningful.length === 1 && meaningful[0].type === 'element') {
    const root = meaningful[0];
    const rootName = root.name || root.tagName || '';
    const rootLower = rootName.toLowerCase();
    const isSlotTag = rootLower === 'slot' || rootName === 'Slot';
    const isShaderTag = Boolean(SHADER_TAGS[rootName]) || rootName === 'PaperShader';
    const isComponentTag = !isShaderTag && Boolean(lookupComponent(templateComponents, rootName));
    const isUnknownUpper = !isShaderTag && !isComponentTag && /^[A-Z]/.test(rootName);
    if (!isSlotTag && !isShaderTag && !isComponentTag && !isUnknownUpper && !BLOCKED_TAGS.has(rootLower)) {
      return renderElementNode(root, templateCtx, { ...opts, extraAttrs: componentExtra });
    }
  }

  return `<div data-component-ref="${escapeHtml(componentId)}" data-props='${escapeSingleQuotedAttr(propsJson)}' data-own-props='${escapeSingleQuotedAttr(ownPropsJson)}'>${renderNodes(children, templateCtx, {})}</div>`;
}

function renderElementNode(el, ctx, opts = {}) {
  const name = el.name || el.tagName || el.tag || '';
  if (!name) return renderNodes(el.children || [], ctx, opts);
  const lower = name.toLowerCase();

  if (BLOCKED_TAGS.has(lower)) return '';
  if (lower === 'slot' || name === 'Slot') return renderSlotPlaceholder(el, ctx);

  if (SHADER_TAGS[name]) {
    return renderShaderElement(el, SHADER_TAGS[name], ctx, opts);
  }
  if (name === 'PaperShader') {
    const typeAttr = findAttribute(el, 'type');
    const rawType = typeAttr ? resolveAttr(typeAttr, ctx) : '';
    let shaderId = String(rawType ?? '').trim();
    if (SHADER_TAGS[shaderId]) shaderId = SHADER_TAGS[shaderId];
    else {
      const byName = SHADER_ID_TO_NAME[shaderId];
      if (byName) shaderId = SHADER_TAGS[byName];
      else if (SHADER_IDS.includes(shaderId.toLowerCase())) shaderId = shaderId.toLowerCase();
    }
    if (!SHADER_IDS.includes(shaderId)) {
      throw new Error(`Unknown PaperShader type "${String(rawType ?? '')}"`);
    }
    return renderShaderElement(el, shaderId, ctx, opts);
  }

  const compDef = lookupComponent(ctx.components, name);
  if (compDef) return renderComponentInstance(el, compDef, ctx, opts);

  if (/^[A-Z]/.test(name)) {
    // Unregistered custom component: keep its sanitized children, drop the unknown tag.
    return renderNodes(el.children || [], ctx, opts);
  }

  const inSvgHere = Boolean(ctx.inSvg) || lower === 'svg';
  const finalAttrs = collectStandardAttrs(el, ctx, {
    ...opts,
    inSvg: inSvgHere
  });
  const attrs = formatAttrs(finalAttrs);

  const isVoid = VOID_TAGS.has(lower);
  if (isVoid) return `<${lower}${attrs} />`;

  let childrenHtml;
  const bindAttr = findAttribute(el, 'data-prop-bind');
  const boundName = bindAttr ? String(resolveAttr(bindAttr, ctx) ?? '') : '';
  if (boundName && ctx.props && Object.prototype.hasOwnProperty.call(ctx.props, boundName)) {
    const boundValue = ctx.props[boundName];
    if (boundValue !== undefined && boundValue !== null && typeof boundValue !== 'object') {
      childrenHtml = escapeHtml(String(boundValue));
    } else if (boundValue === null || boundValue === '') {
      childrenHtml = '';
    } else {
      childrenHtml = renderNodes(el.children || [], { ...ctx, inSvg: inSvgHere }, {});
    }
  } else {
    const slotOverride = getSlotOverride(el, ctx);
    if (slotOverride !== null) {
      childrenHtml = slotOverride;
    } else {
      childrenHtml = renderNodes(el.children || [], { ...ctx, inSvg: inSvgHere }, {});
    }
  }

  if (!childrenHtml && (el.selfClosing || (inSvgHere && lower !== 'svg' && lower !== 'g'))) {
    return `<${inSvgHere ? name : lower}${attrs} />`;
  }
  const tagOut = inSvgHere ? name : lower;
  return `<${tagOut}${attrs}>${childrenHtml}</${tagOut}>`;
}

function renderNode(node, ctx, opts = {}) {
  if (!node) return '';
  if (typeof node === 'string') return escapeHtml(node);
  if (node.type === 'root') return renderNodes(node.children || [], ctx, opts);
  if (node.type === 'fragment') return renderNodes(node.children || [], ctx, opts);
  if (node.type === 'text') return escapeHtml(node.value ?? node.text ?? '');
  if (node.type === 'expression') return renderExpressionNode(node, ctx);
  if (node.type === 'element') return renderElementNode(node, ctx, opts);
  return '';
}

function renderNodes(nodes, ctx, opts = {}) {
  if (!Array.isArray(nodes)) return '';
  let out = '';
  for (const node of nodes) out += renderNode(node, ctx, opts);
  return out;
}

/**
 * Convert JSX (or HTML-like JSX) source or a parsed AST into sanitized HTML.
 * @param {string|object} input
 * @param {{ components?: object|Array|Map, props?: object, slots?: object }} [options]
 * @returns {string}
 */
export function jsxToSafeHtml(input, options = {}) {
  const ast = typeof input === 'string' ? parseJsxToAst(input) : input;
  if (!ast || typeof ast !== 'object') throw new JsxParseError('Expected JSX source or AST');
  const components = normalizeComponentsCollection(options.components);
  const imports = { ...(options.imports && typeof options.imports === 'object' ? options.imports : {}), ...(ast.imports && typeof ast.imports === 'object' ? ast.imports : {}) };
  if (Object.keys(imports).length) applyPaperComponentImports(components, imports);
  const ctx = {
    components,
    props: options.props && typeof options.props === 'object' ? options.props : {},
    locals: options.locals && typeof options.locals === 'object' ? options.locals : {},
    vars: options.vars && typeof options.vars === 'object' ? options.vars : {},
    slotHtml: options.slotHtml || {},
    propSlots: options.propSlots || {},
    depth: 0,
    stack: [],
    inSvg: false,
    omitSlotAttr: false,
    slotMarkers: Boolean(options.slotMarkers)
  };
  return renderNode(ast, ctx, {});
}

/* ─────────────────────────── component module extraction ─────────────────────────── */

function findMatchingDelimiter(src, openIndex, openChar, closeChar) {
  if (src[openIndex] !== openChar) return -1;
  let depth = 0;
  for (let i = openIndex; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipQuoted(src, i, ch);
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i + 2);
      if (nl === -1) return -1;
      i = nl;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end === -1) return -1;
      i = end + 1;
      continue;
    }
    if (ch === openChar) depth += 1;
    else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitTopLevel(src, delimiter = ',') {
  const parts = [];
  let start = 0;
  let brace = 0;
  let paren = 0;
  let bracket = 0;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipQuoted(src, i, ch);
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i + 2);
      if (nl === -1) break;
      i = nl;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end === -1) break;
      i = end + 1;
      continue;
    }
    if (ch === '{') brace += 1;
    else if (ch === '}') brace -= 1;
    else if (ch === '(') paren += 1;
    else if (ch === ')') paren -= 1;
    else if (ch === '[') bracket += 1;
    else if (ch === ']') bracket -= 1;
    else if (ch === delimiter && brace === 0 && paren === 0 && bracket === 0) {
      parts.push(src.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(src.slice(start));
  return parts;
}

function findTopLevelChar(src, target) {
  let brace = 0;
  let paren = 0;
  let bracket = 0;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipQuoted(src, i, ch);
      continue;
    }
    if (ch === '{') brace += 1;
    else if (ch === '}') brace -= 1;
    else if (ch === '(') paren += 1;
    else if (ch === ')') paren -= 1;
    else if (ch === '[') bracket += 1;
    else if (ch === ']') bracket -= 1;
    else if (ch === target && brace === 0 && paren === 0 && bracket === 0) return i;
  }
  return -1;
}

function stripOuterParens(text) {
  let out = String(text ?? '').trim();
  while (out.endsWith(';')) out = out.slice(0, -1).trim();
  let changed = true;
  while (changed && out.startsWith('(') && out.endsWith(')')) {
    changed = false;
    const close = findMatchingDelimiter(out, 0, '(', ')');
    if (close === out.length - 1) {
      out = out.slice(1, -1).trim();
      changed = true;
    }
  }
  return out;
}

function squashWhitespace(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

function readExpressionUntilEnd(src, start) {
  let brace = 0;
  let paren = 0;
  let bracket = 0;
  let i = start;
  for (; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipQuoted(src, i, ch);
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i + 2);
      if (nl === -1) { i = src.length; break; }
      i = nl;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end === -1) { i = src.length; break; }
      i = end + 1;
      continue;
    }
    if (ch === '{') brace += 1;
    else if (ch === '}') {
      if (brace === 0) break;
      brace -= 1;
    } else if (ch === '(') paren += 1;
    else if (ch === ')') {
      if (paren === 0 && brace === 0 && bracket === 0) break;
      paren -= 1;
    } else if (ch === '[') bracket += 1;
    else if (ch === ']') bracket -= 1;
    else if (ch === ';' && brace === 0 && paren === 0 && bracket === 0) break;
  }
  return src.slice(start, i);
}

function extractTopLevelReturnInfo(body) {
  let brace = 0;
  let paren = 0;
  let bracket = 0;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipQuoted(body, i, ch);
      continue;
    }
    if (ch === '/' && body[i + 1] === '/') {
      const nl = body.indexOf('\n', i + 2);
      if (nl === -1) break;
      i = nl;
      continue;
    }
    if (ch === '/' && body[i + 1] === '*') {
      const end = body.indexOf('*/', i + 2);
      if (end === -1) break;
      i = end + 1;
      continue;
    }
    if (ch === '{') { brace += 1; continue; }
    if (ch === '}') { brace -= 1; continue; }
    if (ch === '(') { paren += 1; continue; }
    if (ch === ')') { paren -= 1; continue; }
    if (ch === '[') { bracket += 1; continue; }
    if (ch === ']') { bracket -= 1; continue; }
    if (brace === 0 && paren === 0 && bracket === 0 && body.startsWith('return', i)) {
      const before = i === 0 ? '' : body[i - 1];
      const after = body[i + 6] ?? '';
      if (!/[A-Za-z0-9_$]/.test(before) && !/[A-Za-z0-9_$]/.test(after)) {
        let start = skipWs(body, i + 6);
        const expr = readExpressionUntilEnd(body, start);
        return { expr: stripOuterParens(expr), returnIndex: i };
      }
    }
  }
  return null;
}

function extractTopLevelReturn(body) {
  const info = extractTopLevelReturnInfo(body);
  return info ? info.expr : null;
}

function readLocalStatement(src, start) {
  let brace = 0;
  let paren = 0;
  let bracket = 0;
  for (let i = start; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipQuoted(src, i, ch);
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i + 2);
      if (nl === -1) return src.slice(start);
      i = nl;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end === -1) return src.slice(start);
      i = end + 1;
      continue;
    }
    if (ch === '{') brace += 1;
    else if (ch === '}') {
      if (brace === 0 && paren === 0 && bracket === 0) return src.slice(start, i);
      brace -= 1;
    } else if (ch === '(') paren += 1;
    else if (ch === ')') {
      if (paren === 0 && brace === 0 && bracket === 0) return src.slice(start, i);
      paren -= 1;
    } else if (ch === '[') bracket += 1;
    else if (ch === ']') {
      if (bracket === 0 && brace === 0 && paren === 0) return src.slice(start, i);
      bracket -= 1;
    } else if (brace === 0 && paren === 0 && bracket === 0) {
      if (ch === ';') return src.slice(start, i + 1);
      if (ch === '\n') {
        const ahead = src.slice(i + 1).trimStart();
        if (/^(?:const|let|var|function|return|if|for|while|switch|try)\b/.test(ahead)) {
          return src.slice(start, i);
        }
      }
    }
  }
  return src.slice(start);
}

function findAssignmentIndex(text) {
  let brace = 0;
  let paren = 0;
  let bracket = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipQuoted(text, i, ch);
      continue;
    }
    if (ch === '{') brace += 1;
    else if (ch === '}') brace -= 1;
    else if (ch === '(') paren += 1;
    else if (ch === ')') paren -= 1;
    else if (ch === '[') bracket += 1;
    else if (ch === ']') bracket -= 1;
    else if (ch === '=' && brace === 0 && paren === 0 && bracket === 0) {
      const prev = text[i - 1] ?? '';
      const next = text[i + 1] ?? '';
      if (next !== '>' && !/[=!<>+\-*/%&|^~?]/.test(prev)) return i;
    }
  }
  return -1;
}

function parseLocalDeclarations(prelude) {
  const declarations = [];
  const src = String(prelude ?? '');
  let i = 0;
  while (i < src.length) {
    while (i < src.length) {
      if (/\s/.test(src[i])) { i += 1; continue; }
      if (src.startsWith('//', i)) {
        const nl = src.indexOf('\n', i + 2);
        i = nl === -1 ? src.length : nl + 1;
        continue;
      }
      if (src.startsWith('/*', i)) {
        const end = src.indexOf('*/', i + 2);
        i = end === -1 ? src.length : end + 2;
        continue;
      }
      break;
    }
    if (i >= src.length) break;
    const rest = src.slice(i);
    if (/^(?:export\s+)?(?:const|let|var)\b/.test(rest)) {
      const stmt = readLocalStatement(src, i);
      i += stmt.length || 1;
      const cleaned = stmt.trim().replace(/;$/, '').trim();
      const kw = /^(?:export\s+)?(?:const|let|var)\s+/.exec(cleaned);
      if (!kw) continue;
      const afterKw = cleaned.slice(kw[0].length);
      const eq = findAssignmentIndex(afterKw);
      if (eq === -1) continue;
      let namePart = afterKw.slice(0, eq).trim();
      const colon = findTopLevelChar(namePart, ':');
      if (colon !== -1) namePart = namePart.slice(0, colon).trim();
      const expression = afterKw.slice(eq + 1).trim();
      if (!/^[A-Za-z_$][\w$]*$/.test(namePart) || !expression) continue;
      declarations.push({ name: namePart, kind: 'expression', expression });
      continue;
    }
    if (/^function\b/.test(rest)) {
      const m = /^function\s+([A-Za-z_$][\w$]*)\s*\(/.exec(rest);
      if (!m) {
        const skipped = readLocalStatement(src, i);
        i += skipped.length || 1;
        continue;
      }
      const paramOpen = i + m[0].length - 1;
      const paramClose = findMatchingDelimiter(src, paramOpen, '(', ')');
      if (paramClose === -1) break;
      const params = parseLambdaParams(src.slice(paramOpen + 1, paramClose));
      let bodyOpen = skipWs(src, paramClose + 1);
      if (src[bodyOpen] === ':') {
        let scan = bodyOpen + 1;
        while (scan < src.length && src[scan] !== '{') {
          if (src[scan] === '"' || src[scan] === "'" || src[scan] === '`') {
            scan = skipQuoted(src, scan, src[scan]) + 1;
            continue;
          }
          scan += 1;
        }
        bodyOpen = skipWs(src, scan);
      }
      if (src[bodyOpen] !== '{') { i = paramClose + 1; continue; }
      const bodyClose = findMatchingDelimiter(src, bodyOpen, '{', '}');
      if (bodyClose === -1) break;
      const block = src.slice(bodyOpen + 1, bodyClose);
      const ret = extractTopLevelReturn(block);
      if (ret != null) declarations.push({ name: m[1], kind: 'function', params, expression: ret });
      i = bodyClose + 1;
      continue;
    }
    const skipped = readLocalStatement(src, i);
    i += skipped.length || 1;
  }
  return declarations;
}

function extractParamTypeText(paramText) {
  const params = String(paramText ?? '').trim();
  if (!params) return null;
  if (params.startsWith('{') || params.startsWith('[')) {
    const open = params[0];
    const closeChar = open === '{' ? '}' : ']';
    const close = findMatchingDelimiter(params, 0, open, closeChar);
    if (close === -1) return null;
    const rest = params.slice(close + 1).trim();
    if (!rest.startsWith(':')) return null;
    let typeText = rest.slice(1).trim();
    const eq = findAssignmentIndex(typeText);
    if (eq !== -1) typeText = typeText.slice(0, eq).trim();
    return typeText || null;
  }
  const colon = findTopLevelChar(params, ':');
  if (colon === -1) return null;
  let typeText = params.slice(colon + 1).trim();
  const eq = findAssignmentIndex(typeText);
  if (eq !== -1) typeText = typeText.slice(0, eq).trim();
  return typeText || null;
}

function parseTypeDescriptor(typeText) {
  let raw = String(typeText ?? '').trim();
  if (!raw) return {};
  if (raw.startsWith('{') && raw.endsWith('}')) {
    const close = findMatchingBrace(raw, 0);
    if (close === raw.length - 1) raw = raw.slice(1, -1).trim();
  }
  const parts = splitTopLevel(raw, '|').map((part) => part.trim()).filter(Boolean);
  if (parts.length > 1) {
    const literals = [];
    let allLiterals = true;
    for (const part of parts) {
      if (part === 'null' || part === 'undefined' || part === 'void') continue;
      const evaluated = evaluateStatic(part, {});
      if (evaluated !== UNRESOLVED && (typeof evaluated === 'string' || typeof evaluated === 'number' || typeof evaluated === 'boolean')) {
        literals.push(evaluated);
      } else {
        allLiterals = false;
        break;
      }
    }
    if (allLiterals && literals.length) {
      const allStrings = literals.every((value) => typeof value === 'string');
      const allNumbers = literals.every((value) => typeof value === 'number');
      const allBooleans = literals.every((value) => typeof value === 'boolean');
      return {
        type: allStrings ? 'string' : allNumbers ? 'number' : allBooleans ? 'boolean' : 'string',
        options: literals
      };
    }
    const primary = parts.find((part) => !['null', 'undefined', 'void'].includes(part)) || parts[0];
    const desc = parseTypeDescriptor(primary);
    if (!desc.type && typeof primary === 'string' && primary === 'null') return { type: 'null' };
    return desc;
  }
  const text = raw.replace(/\s+/g, ' ').trim();
  const lower = text.toLowerCase();
  if (lower === 'string' || lower === 'text') return { type: 'string' };
  if (lower === 'number') return { type: 'number' };
  if (lower === 'boolean' || lower === 'bool') return { type: 'boolean' };
  if (lower === 'color') return { type: 'color' };
  if (lower === 'array' || /\[\]$/.test(lower) || /^array</.test(lower) || /^readonly\s+/.test(lower)) return { type: 'array' };
  if (lower === 'object' || lower.startsWith('{')) return { type: 'object' };
  if (lower === 'any' || lower === 'unknown') return { type: 'any' };
  if (lower === 'null') return { type: 'null' };
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
    const evaluated = evaluateStatic(text, {});
    if (typeof evaluated === 'string') return { type: 'string', options: [evaluated] };
  }
  return { type: text.slice(0, 40) };
}

function stripOuterComments(text) {
  let out = String(text ?? '').trim();
  let changed = true;
  while (changed && out) {
    changed = false;
    if (out.startsWith('/*')) {
      const end = out.indexOf('*/');
      if (end !== -1) { out = out.slice(end + 2).trim(); changed = true; continue; }
    }
    if (out.startsWith('//')) {
      const nl = out.indexOf('\n');
      out = nl === -1 ? '' : out.slice(nl + 1).trim();
      changed = true;
    }
  }
  return out;
}

function splitTypeMembers(inner) {
  const parts = [];
  let start = 0;
  let brace = 0;
  let paren = 0;
  let bracket = 0;
  let angle = 0;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipQuoted(inner, i, ch);
      continue;
    }
    if (ch === '/' && inner[i + 1] === '/') {
      const nl = inner.indexOf('\n', i + 2);
      if (nl === -1) break;
      i = nl;
      continue;
    }
    if (ch === '/' && inner[i + 1] === '*') {
      const end = inner.indexOf('*/', i + 2);
      if (end === -1) break;
      i = end + 1;
      continue;
    }
    if (ch === '{') brace += 1;
    else if (ch === '}') brace -= 1;
    else if (ch === '(') paren += 1;
    else if (ch === ')') paren -= 1;
    else if (ch === '[') bracket += 1;
    else if (ch === ']') bracket -= 1;
    else if (ch === '<') angle += 1;
    else if (ch === '>') { if (angle > 0) angle -= 1; }
    if (brace === 0 && paren === 0 && bracket === 0 && angle === 0) {
      if (ch === ';' || ch === ',') {
        parts.push(inner.slice(start, i));
        start = i + 1;
        continue;
      }
      if (ch === '\n') {
        const ahead = inner.slice(i + 1).trimStart();
        const current = inner.slice(start, i).trimEnd();
        if (/^[A-Za-z_$][\w$]*\??\s*:/.test(ahead) && !/[|&]$/.test(current)) {
          parts.push(inner.slice(start, i));
          start = i + 1;
        }
      }
    }
  }
  parts.push(inner.slice(start));
  return parts;
}

function parseInlineTypeFields(typeText) {
  const text = String(typeText ?? '').trim();
  if (!text.startsWith('{')) return [];
  const close = findMatchingDelimiter(text, 0, '{', '}');
  const inner = close === -1 ? text.slice(1) : text.slice(1, close);
  const fields = [];
  for (const rawPart of splitTypeMembers(inner)) {
    let part = stripOuterComments(rawPart);
    if (!part) continue;
    part = part.replace(/^readonly\s+/, '');
    const colon = findTopLevelChar(part, ':');
    if (colon === -1) continue;
    const name = part.slice(0, colon).trim().replace(/\?$/, '').trim();
    if (!/^[A-Za-z_$][\w$]*$/.test(name)) continue;
    const typePart = part.slice(colon + 1).trim();
    const desc = parseTypeDescriptor(typePart);
    fields.push({ name, ...desc });
  }
  return fields;
}

function parseDestructuredProps(paramText, bodyText) {
  const propDefs = [];
  const seen = new Set();
  const pushDef = (name, hasDefault, defaultValue) => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    propDefs.push({ name, hasDefault, defaultValue });
  };
  const params = String(paramText ?? '').trim();
  if (params.startsWith('{')) {
    const close = findMatchingDelimiter(params, 0, '{', '}');
    const content = close === -1 ? params.slice(1) : params.slice(1, close);
    for (const rawPart of splitTopLevel(content, ',')) {
      let entry = stripOuterComments(rawPart);
      if (!entry || entry.startsWith('...')) continue;
      const eq = findTopLevelChar(entry, '=');
      let left = eq === -1 ? entry : entry.slice(0, eq).trim();
      const defaultRaw = eq === -1 ? null : entry.slice(eq + 1).trim();
      const colon = findTopLevelChar(left, ':');
      if (colon !== -1) left = left.slice(0, colon).trim();
      left = left.replace(/\?$/, '').trim();
      if ((left.startsWith('"') && left.endsWith('"')) || (left.startsWith("'") && left.endsWith("'"))) {
        left = left.slice(1, -1);
      }
      if (!/^[A-Za-z_$][\w$]*$/.test(left)) continue;
      const hasDefault = defaultRaw !== null;
      let defaultValue;
      if (hasDefault) {
        const evaluated = evaluateStatic(defaultRaw, {});
        defaultValue = evaluated === UNRESOLVED ? undefined : evaluated;
      }
      pushDef(left, hasDefault, defaultValue);
    }
  }
  // `props.foo` / `props['foo']` references (useful when the function takes `props`)
  const body = String(bodyText ?? '');
  const dotRe = /\bprops\.([A-Za-z_$][\w$]*)/g;
  let m;
  while ((m = dotRe.exec(body))) {
    if (!seen.has(m[1])) pushDef(m[1], false, undefined);
  }
  const bracketRe = /\bprops\[\s*(['"])([^'"]+)\1\s*\]/g;
  while ((m = bracketRe.exec(body))) {
    if (!seen.has(m[2])) pushDef(m[2], false, undefined);
  }
  const defaults = {};
  for (const def of propDefs) {
    if (def.hasDefault) defaults[def.name] = def.defaultValue;
  }
  return { propDefs, defaults };
}

function extractSlotsFromJsxSource(jsx) {
  const found = [];
  const add = (name) => {
    const s = String(name ?? '').trim();
    if (!s || s === 'true' || found.includes(s)) return;
    found.push(s);
  };
  const src = String(jsx ?? '');
  const slotTagRe = /<(?:slot|Slot)\b[^>]*\bname\s*=\s*["']([^"']+)["'][^>]*>/g;
  let match;
  while ((match = slotTagRe.exec(src))) add(match[1]);
  const dataSlotRe = /\bdata-slot\s*=\s*["']([^"']+)["']/g;
  while ((match = dataSlotRe.exec(src))) add(match[1]);
  const dataSlotNameRe = /\bdata-slot-name\s*=\s*["']([^"']+)["']/g;
  while ((match = dataSlotNameRe.exec(src))) add(match[1]);
  return found;
}

/* ── JSDoc prop metadata ── */

function normalizeControlValue(value) {
  const raw = String(value ?? '').trim().replace(/^[{["'<]+|[{["'>]+$/g, '').toLowerCase();
  if (!raw) return null;
  if (raw === 'boolean' || raw === 'bool' || raw === 'switch') return 'toggle';
  if (raw === 'number' || raw === 'range') return 'slider';
  if (raw === 'enum' || raw === 'dropdown') return 'select';
  return raw;
}

function parseOptionValues(text) {
  let s = String(text ?? '').trim();
  if (!s) return [];
  if ((s.startsWith('{') && s.endsWith('}')) || (s.startsWith('[') && s.endsWith(']'))) {
    s = s.slice(1, -1).trim();
  }
  const tokens = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quote) {
      if (ch === '\\' && i + 1 < s.length) { current += s[i + 1]; i += 1; continue; }
      if (ch === quote) { quote = null; continue; }
      current += ch;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === ',' || /\s/.test(ch)) {
      if (current.trim()) tokens.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) tokens.push(current.trim());
  return tokens;
}

function splitInlineJSDocTags(text) {
  const input = String(text ?? '');
  const tagRe = /(?:^|\s)@(control|option|min|max|step)\b/g;
  const matches = [];
  let match;
  while ((match = tagRe.exec(input))) {
    matches.push({ tag: match[1], start: match.index, end: match.index + match[0].length });
  }
  if (!matches.length) return { description: input.trim().replace(/^-\s*/, ''), tags: [] };
  const description = input.slice(0, matches[0].start).trim().replace(/^-\s*/, '');
  const tags = [];
  for (let idx = 0; idx < matches.length; idx += 1) {
    const start = matches[idx].end;
    const end = idx + 1 < matches.length ? matches[idx + 1].start : input.length;
    tags.push({ tag: matches[idx].tag, value: input.slice(start, end).trim() });
  }
  return { description, tags };
}

function applyJSDocTag(entry, tag, value) {
  const rawValue = String(value ?? '').trim();
  if (tag === 'control') {
    const control = normalizeControlValue(rawValue.split(/\s+/)[0] || '');
    if (control) entry.control = control;
    return;
  }
  if (tag === 'option') {
    const values = parseOptionValues(rawValue);
    if (values.length) entry.options = [...new Set([...entry.options, ...values])];
    return;
  }
  if (tag === 'min' || tag === 'max' || tag === 'step') {
    const cleaned = rawValue.replace(/^[{["']+|[{["']+$/g, '').trim();
    const num = Number(cleaned);
    if (cleaned && Number.isFinite(num)) entry[tag] = num;
  }
}

function applyJSDocTagLine(entry, line) {
  const m = /^@(control|option|min|max|step)\b\s*([\s\S]*)$/.exec(line);
  if (!m) return;
  applyJSDocTag(entry, m[1], m[2].trim());
}

function parseJSDocParamLine(line) {
  let rest = line.replace(/^@(?:param|prop|property)\s+/, '');
  let typeText = null;
  let defaultRaw = null;
  let hasDefault = false;
  if (rest.startsWith('{')) {
    const close = findMatchingBrace(rest, 0);
    if (close !== -1) {
      typeText = rest.slice(1, close);
      rest = rest.slice(close + 1).trim();
    } else {
      const end = rest.indexOf('}');
      if (end !== -1) {
        typeText = rest.slice(1, end);
        rest = rest.slice(end + 1).trim();
      }
    }
  }
  rest = rest.replace(/^-\s*/, '');
  let nameToken = '';
  let remainder = '';
  if (rest.startsWith('[')) {
    const close = rest.indexOf(']');
    if (close === -1) return null;
    const inside = rest.slice(1, close).trim();
    remainder = rest.slice(close + 1).trim();
    const eq = findTopLevelChar(inside, '=');
    if (eq !== -1) {
      nameToken = inside.slice(0, eq).trim();
      defaultRaw = inside.slice(eq + 1).trim();
      hasDefault = true;
    } else {
      nameToken = inside;
    }
  } else {
    const m = /^(\S+)\s*([\s\S]*)$/.exec(rest);
    if (!m) return null;
    nameToken = m[1];
    remainder = m[2] || '';
  }
  let name = String(nameToken ?? '').trim();
  const bracketKey = /^props\[['"]([^'"]+)['"]\]$/.exec(name);
  if (bracketKey) name = bracketKey[1];
  else if (name.startsWith('props.')) name = name.slice(6);
  name = name.replace(/^\[|\]$/g, '').trim();
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) return null;

  const entry = {
    name,
    type: null,
    options: [],
    control: null,
    min: null,
    max: null,
    step: null,
    description: '',
    hasDefault: false,
    defaultValue: undefined
  };
  if (typeText) {
    const desc = parseTypeDescriptor(typeText);
    if (desc.type) entry.type = desc.type;
    if (desc.options && desc.options.length) entry.options = [...desc.options];
  }
  if (hasDefault) {
    entry.hasDefault = true;
    const evaluated = evaluateStatic(defaultRaw, {});
    entry.defaultValue = evaluated === UNRESOLVED ? String(defaultRaw ?? '').replace(/^['"`]|['"`]$/g, '') : evaluated;
  }
  const { description, tags } = splitInlineJSDocTags(remainder);
  entry.description = description;
  for (const tag of tags) applyJSDocTag(entry, tag.tag, tag.value);
  return entry;
}

function parseJSDocPropEntries(source) {
  const entries = [];
  const re = /\/\*\*([\s\S]*?)\*\//g;
  let match;
  while ((match = re.exec(source))) {
    const afterPos = match.index + match[0].length;
    const lines = match[1]
      .split(/\r?\n/)
      .map((line) => line.replace(/^\s*\*\s?/, '').trim())
      .filter(Boolean);
    const hasParam = lines.some((line) => /^@(?:param|prop|property)\b/.test(line));
    if (hasParam) {
      let current = null;
      for (const line of lines) {
        if (/^@(?:param|prop|property)\b/.test(line)) {
          current = parseJSDocParamLine(line);
          if (current) entries.push(current);
          continue;
        }
        if (/^@(control|option|min|max|step)\b/.test(line)) {
          if (current) applyJSDocTagLine(current, line);
          continue;
        }
        if (/^@\w+/.test(line)) continue;
        if (current && line) {
          current.description = current.description ? `${current.description} ${line}` : line;
        }
      }
      continue;
    }
    if (!lines.some((line) => /^@(?:control|option|min|max|step|prop|property)\b/.test(line))) continue;
    let name = null;
    const propLine = lines.find((line) => /^@(?:prop|property)\s+/.test(line));
    if (propLine) {
      const m = /^@(?:prop|property)\s+(?:\{(?:[^}]|\\})*\}\s+)?(?:(?:props\.)?)([A-Za-z_$][\w$]*)/.exec(propLine);
      if (m) name = m[1];
    } else {
      const rest = source.slice(afterPos);
      const nm = /^\s*(?:\.\.\.)?([A-Za-z_$][\w$]*)/.exec(rest);
      if (nm && !/^(?:function|export|const|let|var|default|return|class|interface|type)$/.test(nm[1])) name = nm[1];
    }
    if (!name) continue;
    const entry = {
      name,
      type: null,
      options: [],
      control: null,
      min: null,
      max: null,
      step: null,
      description: '',
      hasDefault: false,
      defaultValue: undefined
    };
    for (const line of lines) {
      if (/^@(control|option|min|max|step)\b/.test(line)) applyJSDocTagLine(entry, line);
      else if (/^@(?:prop|property)\b/.test(line)) {
        const parsed = parseJSDocParamLine(line.replace(/^@(?:prop|property)/, '@param'));
        if (parsed) {
          if (parsed.type) entry.type = parsed.type;
          if (parsed.options.length) entry.options = [...new Set([...entry.options, ...parsed.options])];
          if (parsed.description) entry.description = parsed.description;
          if (parsed.hasDefault) { entry.hasDefault = true; entry.defaultValue = parsed.defaultValue; }
        }
      } else if (!/^@\w+/.test(line) && line) {
        entry.description = entry.description ? `${entry.description} ${line}` : line;
      }
    }
    entries.push(entry);
  }
  return entries;
}

function buildPropMeta(originalSource, paramText, propDefs) {
  const entries = new Map();
  const ensure = (name) => {
    if (!entries.has(name)) {
      entries.set(name, {
        type: null,
        defaultValue: undefined,
        hasDefault: false,
        control: null,
        options: [],
        min: null,
        max: null,
        step: null,
        description: ''
      });
    }
    return entries.get(name);
  };
  for (const def of propDefs) {
    const entry = ensure(def.name);
    if (def.hasDefault) {
      entry.hasDefault = true;
      entry.defaultValue = def.defaultValue;
    }
  }
  const tsFields = parseInlineTypeFields(extractParamTypeText(paramText) || '');
  for (const field of tsFields) {
    const entry = ensure(field.name);
    if (field.type) entry.type = field.type;
    if (field.options && field.options.length) {
      entry.options = [...new Set([...entry.options, ...field.options])];
    }
  }
  for (const docEntry of parseJSDocPropEntries(originalSource)) {
    const entry = ensure(docEntry.name);
    if (docEntry.type) entry.type = docEntry.type;
    if (docEntry.options.length) entry.options = [...new Set([...entry.options, ...docEntry.options])];
    if (docEntry.control) entry.control = docEntry.control;
    for (const key of ['min', 'max', 'step']) {
      if (docEntry[key] != null) entry[key] = docEntry[key];
    }
    if (docEntry.description) entry.description = docEntry.description;
    if (docEntry.hasDefault && !entry.hasDefault) {
      entry.hasDefault = true;
      entry.defaultValue = docEntry.defaultValue;
    }
  }

  const existingNames = new Set(propDefs.map((def) => def.name));
  for (const [name, entry] of entries) {
    if (!existingNames.has(name)) {
      propDefs.push({ name, hasDefault: entry.hasDefault, defaultValue: entry.defaultValue });
      continue;
    }
    if (entry.hasDefault) {
      const def = propDefs.find((item) => item.name === name);
      if (def && !def.hasDefault) {
        def.hasDefault = true;
        def.defaultValue = entry.defaultValue;
      }
    }
  }

  const propMeta = {};
  for (const [name, entry] of entries) {
    let type = entry.type;
    if (!type) {
      if (entry.hasDefault) {
        if (typeof entry.defaultValue === 'number') type = 'number';
        else if (typeof entry.defaultValue === 'boolean') type = 'boolean';
        else if (Array.isArray(entry.defaultValue)) type = 'array';
        else if (typeof entry.defaultValue === 'string') {
          type = /^#[0-9a-f]{3,8}$/i.test(entry.defaultValue) ? 'color' : 'string';
        } else type = 'string';
      } else {
        type = 'string';
      }
    }
    let control = entry.control;
    if (!control) {
      if (entry.options.length) control = 'select';
      else if (type === 'boolean') control = 'toggle';
      else if (type === 'color') control = 'color';
      else if (type === 'number' && (entry.min != null || entry.max != null)) control = 'slider';
      else if (type === 'string' && entry.hasDefault && typeof entry.defaultValue === 'string' && /^#[0-9a-f]{3,8}$/i.test(entry.defaultValue)) control = 'color';
      else if (type === 'string' || type === 'number') control = 'text';
      else control = null;
    }
    propMeta[name] = {
      type,
      defaultValue: entry.hasDefault ? (entry.defaultValue === undefined ? null : entry.defaultValue) : null,
      control,
      options: entry.options,
      min: entry.min,
      max: entry.max,
      step: entry.step,
      description: entry.description || ''
    };
  }
  return propMeta;
}

/**
 * Statically extracts a React-style function component module.
 * Supports:
 *   function Card({ title = 'Hi', compact = false }) { return (<article>...</article>); }
 *   export function Card(props) { ... }
 *   export const Card = ({ title }) => <article>...</article>;
 *
 * Never executes source. Throws JsxParseError / Error on unreadable modules.
 */
export function parseJsxComponentModule(jsxSource) {
  const original = String(jsxSource ?? '');
  const source = original
    .replace(/^\uFEFF/, '')
    .replace(/^\s*\/\*[\s\S]*?\*\/\s*/, '')
    .replace(/^\s*(?:\/\/[^\n]*\n\s*)+/, '')
    .trim();
  if (!source) throw new Error('Component source is empty.');

  let name = null;
  let paramOpen = -1;
  let declarationKind = null;

  const fnMatch = source.match(/^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/);
  const constMatch = source.match(/^(?:export\s+)?(?:default\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:(?:function)\s*)?\(/);

  if (fnMatch) {
    name = fnMatch[1];
    paramOpen = fnMatch[0].length - 1;
    declarationKind = 'function';
  } else if (constMatch) {
    name = constMatch[1];
    paramOpen = constMatch[0].length - 1;
    declarationKind = 'const';
  } else {
    throw new JsxParseError('Could not find a component function declaration (expected function Name(...) or const Name = (...) => ...).');
  }

  const paramClose = findMatchingDelimiter(source, paramOpen, '(', ')');
  if (paramClose === -1) throw new JsxParseError(`Unterminated parameter list for ${name}`, paramOpen);
  const paramText = source.slice(paramOpen + 1, paramClose);

  let afterParams = skipWs(source, paramClose + 1);
  // Optional TypeScript return type annotation before a block or arrow
  if (source[afterParams] === ':') {
    let scan = afterParams + 1;
    while (scan < source.length && !(source[scan] === '{' && source[scan + 1] !== '}') && !source.startsWith('=>', scan)) {
      if (source[scan] === '"' || source[scan] === "'") { scan = skipQuoted(source, scan, source[scan]); }
      scan += 1;
    }
    afterParams = skipWs(source, scan);
  }

  let jsx = '';
  let bodyForPropScan = '';
  let declarations = [];

  if (source.startsWith('=>', afterParams)) {
    const exprStart = skipWs(source, afterParams + 2);
    if (source[exprStart] === '{') {
      const bodyClose = findMatchingDelimiter(source, exprStart, '{', '}');
      if (bodyClose === -1) throw new JsxParseError(`Unterminated body for ${name}`, exprStart);
      const bodyText = source.slice(exprStart + 1, bodyClose);
      bodyForPropScan = bodyText;
      const retInfo = extractTopLevelReturnInfo(bodyText);
      if (!retInfo) throw new JsxParseError(`Component ${name} has no return statement with JSX.`);
      jsx = retInfo.expr;
      declarations = parseLocalDeclarations(bodyText.slice(0, retInfo.returnIndex));
    } else {
      const expr = readExpressionUntilEnd(source, exprStart);
      bodyForPropScan = expr;
      jsx = stripOuterParens(expr);
    }
  } else if (source[afterParams] === '{') {
    const bodyClose = findMatchingDelimiter(source, afterParams, '{', '}');
    if (bodyClose === -1) throw new JsxParseError(`Unterminated body for ${name}`, afterParams);
    const bodyText = source.slice(afterParams + 1, bodyClose);
    bodyForPropScan = bodyText;
    const retInfo = extractTopLevelReturnInfo(bodyText);
    if (!retInfo) {
      // Arrow/function expression assigned via const with implicit return
      if (declarationKind === 'const') {
        const arrowIdx = source.indexOf('=>', paramClose + 1);
        if (arrowIdx !== -1 && arrowIdx < afterParams) {
          const expr = readExpressionUntilEnd(source, skipWs(source, arrowIdx + 2));
          jsx = stripOuterParens(expr);
        }
      }
      if (!jsx) throw new JsxParseError(`Component ${name} has no return statement with JSX.`);
    } else {
      jsx = retInfo.expr;
      declarations = parseLocalDeclarations(bodyText.slice(0, retInfo.returnIndex));
    }
  } else {
    throw new JsxParseError(`Expected a function body or arrow for ${name}`);
  }

  jsx = jsx.trim();
  if (!jsx) throw new JsxParseError(`Component ${name} has an empty JSX return body.`);
  // Validate the returned JSX without evaluating any JS.
  parseJsxToAst(jsx);

  const { propDefs, defaults } = parseDestructuredProps(paramText, bodyForPropScan);
  let metaSource = original;
  const headerAnchor = source.slice(0, Math.max(1, afterParams));
  const headerPos = original.indexOf(headerAnchor);
  if (headerPos !== -1) metaSource = original.slice(0, headerPos + headerAnchor.length + 1);
  const propMeta = buildPropMeta(metaSource, paramText, propDefs);
  for (const def of propDefs) {
    if (def.hasDefault) defaults[def.name] = def.defaultValue;
  }
  const slots = extractSlotsFromJsxSource(jsx);
  return {
    name,
    props: propDefs.map((d) => d.name),
    propNames: propDefs.map((d) => d.name),
    defaults,
    propDefs,
    propMeta,
    declarations,
    slots,
    jsx,
    source: original
  };
}
