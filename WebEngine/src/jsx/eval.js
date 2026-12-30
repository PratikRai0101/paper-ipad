/**
 * Pure static expression evaluator for JSX expressions: literals, templates,
 * objects/arrays, safe math/string/array methods, lambdas and short-circuit
 * operators. Never uses eval or `new Function`; nested JSX is delegated through
 * the caller-supplied `parseJsx` / `renderJsx` context hooks to avoid cycles.
 */

import { escapeHtml } from '../codegen.js';
import { UNRESOLVED } from './constants.js';
import {
  skipWs,
  skipQuoted,
  findMatchingDelimiter,
  splitTopLevel,
  findTopLevelChar,
  stripOuterParens,
  scanArrowExpressionEnd,
  readJsxRange,
  extractTopLevelReturn
} from './scan.js';

/**
 * Dynamic value produced or consumed by the safe expression evaluator.
 * @typedef {any} JsxValue
 */

/**
 * Context available to static evaluation and JSX lambdas.
 * @typedef {{
 *   props?: Record<string, JsxValue>,
 *   locals?: Record<string, JsxValue>,
 *   vars?: Record<string, JsxValue>,
 *   lenient?: boolean,
 *   renderJsx?: ((ast: any, extraLocals?: Record<string, JsxValue>) => string) | null,
 *   parseJsx?: ((source: string, options?: any) => any) | null,
 *   depth?: number
 * }} EvalContext
 */

export class SafeHtmlValue {
  /** @param {unknown} html */
  constructor(html) {
    this.html = String(html ?? '');
  }
  toString() { return this.html; }
}

/** @type {(value: unknown) => value is SafeHtmlValue} */
export const isSafeHtmlValue = (value) => value instanceof SafeHtmlValue;

export class JsxLambdaValue {
  /**
   * @param {string[]} params
   * @param {string} body
   * @param {EvalContext} closure
   */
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

/** @type {WeakSet<Function>} */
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

/**
 * @param {string | null | undefined} [text]
 * @returns {string[]}
 */
export function parseLambdaParams(text) {
  /** @type {string[]} */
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

/**
 * @param {JsxLambdaValue} lambda
 * @param {JsxValue[]} args
 * @param {number} [currentDepth]
 * @returns {JsxValue}
 */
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
    parseJsx: closure.parseJsx,
    depth
  });
}

/**
 * @param {JsxValue[]} array
 * @param {string} method
 * @param {JsxValue[]} args
 * @param {number} depth
 * @returns {JsxValue}
 */
function runArrayMethod(array, method, args, depth) {
  if (method === 'map' || method === 'filter') {
    const callback = args[0];
    if (!(callback instanceof JsxLambdaValue)) return UNRESOLVED;
    const limit = Math.min(array.length, MAX_ARRAY_ITERATIONS);
    /** @type {JsxValue[]} */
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
    /** @type {(value: JsxValue) => string} */
    const formatPlain = (value) => {
      if (value === null || value === undefined) return '';
      if (typeof value === 'object') return JSON.stringify(value);
      return String(value);
    };
    const hasSafe = array.some((value) => isSafeHtmlValue(value));
    if (hasSafe) {
      const parts = array.map((value) => (isSafeHtmlValue(value) ? value.html : escapeHtml(formatPlain(value))));
      return new SafeHtmlValue(parts.join(escapeHtml(separator)));
    }
    return array.map(formatPlain).join(separator);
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

/**
 * @param {string} str
 * @param {string} method
 * @param {JsxValue[]} args
 * @returns {JsxValue}
 */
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
      const limits = /** @type {[number, number?]} */ (nums);
      return method === 'slice' ? str.slice(...limits) : str.substring(...limits);
    }
    case 'startsWith': return str.startsWith(String(first ?? ''));
    case 'endsWith': return str.endsWith(String(first ?? ''));
    case 'includes': return str.includes(String(first ?? ''));
    case 'replace': {
      if (args.length < 2 || typeof args[0] === 'function') return UNRESOLVED;
      return str.replace(String(args[0]), () => String(args[1] ?? ''));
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

/**
 * @param {unknown} value
 * @param {unknown} key
 * @returns {boolean}
 */
function safePropertyHas(value, key) {
  if (value === null || value === undefined) return false;
  if (DANGEROUS_PROPERTY_KEYS.has(String(key))) return false;
  if (typeof value === 'string') {
    if (key === 'length') return true;
    const numeric = Number(key);
    return Number.isInteger(numeric) && numeric >= 0 && numeric < value.length;
  }
  return Object.prototype.hasOwnProperty.call(Object(value), /** @type {PropertyKey} */ (key));
}

/**
 * @param {string | null | undefined} raw
 * @param {EvalContext} [context]
 * @returns {JsxValue}
 */
export function evaluateStatic(raw, context = {}) {
  const src = String(raw ?? '');
  const ctx = context || {};
  const props = ctx.props && typeof ctx.props === 'object' ? ctx.props : {};
  const locals = ctx.locals && typeof ctx.locals === 'object' ? ctx.locals : {};
  const vars = ctx.vars && typeof ctx.vars === 'object' ? ctx.vars : {};
  const lenient = Boolean(ctx.lenient);
  const renderJsx = typeof ctx.renderJsx === 'function' ? ctx.renderJsx : null;
  const parseJsx = typeof ctx.parseJsx === 'function' ? ctx.parseJsx : null;
  const depth = Number(ctx.depth) || 0;
  let i = 0;

  const skip = () => { while (i < src.length && /\s/.test(src[i])) i += 1; };

  /** @returns {string} */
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

  /** @param {string} quote @returns {JsxValue} */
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

  /** @returns {JsxValue} */
  function parseTemplate() {
    i += 1; // `
    let out = '';
    while (i < src.length) {
      const c = src[i];
      if (c === '\\') { i += 1; out += parseEscape(); continue; }
      if (c === '`') { i += 1; return out; }
      if (c === '$' && src[i + 1] === '{') {
        const close = findMatchingDelimiter(src, i + 1, '{', '}');
        if (close === -1) return UNRESOLVED;
        const inner = src.slice(i + 2, close);
        const value = evaluateStatic(inner, {
          props, locals, vars, lenient, renderJsx, parseJsx, depth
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

  /** @returns {JsxValue} */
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

  /** @param {string} name @returns {JsxValue} */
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

  /** @returns {{ args: JsxValue[] } | null} */
  function parseCallArguments() {
    if (src[i] !== '(') return null;
    i += 1;
    skip();
    /** @type {JsxValue[]} */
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

  /** @returns {JsxValue} */
  function parseArray() {
    i += 1; // [
    /** @type {JsxValue[]} */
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

  /** @returns {JsxValue} */
  function parseObject() {
    i += 1; // {
    /** @type {Record<string, JsxValue>} */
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

  /** @param {string[]} params @returns {JsxValue} */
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
    return new JsxLambdaValue(params, bodyText, {
      props, locals, vars, lenient, renderJsx, parseJsx, depth
    });
  }

  /** @returns {JsxValue} */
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

  /** @returns {JsxValue} */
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
      if (!renderJsx || !parseJsx) return UNRESOLVED;
      /** @type {any} */
      let ast;
      try { ast = parseJsx(rawJsx); } catch { return UNRESOLVED; }
      try { return new SafeHtmlValue(renderJsx(ast, locals)); } catch { return UNRESOLVED; }
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] || ''))) return parseNumber();
    if (/[A-Za-z_$]/.test(ch)) return parseIdentifierPrimary();
    return UNRESOLVED;
  }

  /** @returns {JsxValue} */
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

  /** @returns {JsxValue} */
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

  /** @returns {JsxValue} */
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

  /** @returns {JsxValue} */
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

  /** @returns {JsxValue} */
  function parseRelational() {
    let left = parseAdditive();
    if (left === UNRESOLVED) return UNRESOLVED;
    while (true) {
      skip();
      /** @type {string | null} */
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

  /** @returns {JsxValue} */
  function parseEquality() {
    let left = parseRelational();
    if (left === UNRESOLVED) return UNRESOLVED;
    while (true) {
      skip();
      /** @type {string | null} */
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

  /**
   * Skips an untaken branch at the current `i` without evaluating it, stopping
   * before a top-level operator boundary, closing delimiter, comma or semicolon.
   * `trackTernary` leaves `i` at the matching `:` for an untaken consequent.
   */
  /**
   * @param {{ stops?: string[], trackTernary?: boolean }} options
   * @returns {boolean}
   */
  function skipExpressionPart({ stops = [], trackTernary = false }) {
    const start = i;
    let paren = 0;
    let bracket = 0;
    let brace = 0;
    let pendingTernary = 0;
    while (i < src.length) {
      const ch = src[i];
      if (ch === '"' || ch === "'" || ch === '`') {
        const end = skipQuoted(src, i, ch);
        if (end >= src.length) { i = src.length; break; }
        i = end + 1;
        continue;
      }
      if (ch === '/' && src[i + 1] === '/') {
        const nl = src.indexOf('\n', i + 2);
        if (nl === -1) { i = src.length; break; }
        i = nl + 1;
        continue;
      }
      if (ch === '/' && src[i + 1] === '*') {
        const end = src.indexOf('*/', i + 2);
        if (end === -1) { i = src.length; break; }
        i = end + 2;
        continue;
      }
      if (ch === '<' && (src[i + 1] === '>' || /[A-Za-z_$]/.test(src[i + 1] || ''))) {
        const end = readJsxRange(src, i);
        if (end > i) { i = end; continue; }
      }
      if (paren === 0 && bracket === 0 && brace === 0) {
        if (trackTernary) {
          if (ch === '?' && src[i + 1] === '?') { i += 2; continue; }
          if (ch === '?' && src[i + 1] === '.') { i += 2; continue; }
          if (ch === '?') { pendingTernary += 1; i += 1; continue; }
          if (ch === ':') {
            if (pendingTernary === 0) return i > start;
            pendingTernary -= 1;
            i += 1;
            continue;
          }
        } else if (stops.length && stops.some((stop) => src.startsWith(stop, i))) {
          return i > start;
        }
        if (ch === ')' || ch === ']' || ch === '}' || ch === ',' || ch === ';') return i > start;
      }
      if (ch === '(') paren += 1;
      else if (ch === ')') paren = Math.max(0, paren - 1);
      else if (ch === '[') bracket += 1;
      else if (ch === ']') bracket = Math.max(0, bracket - 1);
      else if (ch === '{') brace += 1;
      else if (ch === '}') brace = Math.max(0, brace - 1);
      i += 1;
    }
    if (trackTernary) return false;
    return i > start;
  }

  /** @returns {JsxValue} */
  function parseLogicalAnd() {
    let left = parseEquality();
    if (left === UNRESOLVED) return UNRESOLVED;
    while (true) {
      skip();
      if (!src.startsWith('&&', i)) break;
      i += 2;
      skip();
      if (left) {
        const right = parseEquality();
        if (right === UNRESOLVED) return UNRESOLVED;
        left = right;
      } else if (!skipExpressionPart({ stops: ['&&', '||', '??', '?', ':'] })) {
        return UNRESOLVED;
      }
    }
    return left;
  }

  /** @returns {JsxValue} */
  function parseLogicalOr() {
    let left = parseLogicalAnd();
    if (left === UNRESOLVED) return UNRESOLVED;
    while (true) {
      skip();
      /** @type {string | null} */
      let op = null;
      if (src.startsWith('||', i)) op = '||';
      else if (src.startsWith('??', i)) op = '??';
      if (!op) break;
      i += op.length;
      skip();
      const takesRight = op === '||' ? !left : (left === null || left === undefined);
      if (takesRight) {
        const right = parseLogicalAnd();
        if (right === UNRESOLVED) return UNRESOLVED;
        left = right;
      } else if (!skipExpressionPart({ stops: ['||', '??', '?', ':'] })) {
        return UNRESOLVED;
      }
    }
    return left;
  }

  /** @returns {JsxValue} */
  function parseConditional() {
    const test = parseLogicalOr();
    if (test === UNRESOLVED) return UNRESOLVED;
    skip();
    if (src[i] !== '?') return test;
    i += 1;
    skip();
    if (test) {
      const consequent = parseConditional();
      if (consequent === UNRESOLVED) return UNRESOLVED;
      skip();
      if (src[i] !== ':') return UNRESOLVED;
      i += 1;
      skip();
      if (!skipExpressionPart({})) return UNRESOLVED;
      return consequent;
    }
    if (!skipExpressionPart({ stops: [':'], trackTernary: true })) return UNRESOLVED;
    if (src[i] !== ':') return UNRESOLVED;
    i += 1;
    skip();
    const alternate = parseConditional();
    if (alternate === UNRESOLVED) return UNRESOLVED;
    return alternate;
  }

  /** @returns {JsxValue} */
  function parseExpression() {
    return parseConditional();
  }

  const result = parseExpression();
  skip();
  if (i !== src.length) return UNRESOLVED;
  return result;
}
