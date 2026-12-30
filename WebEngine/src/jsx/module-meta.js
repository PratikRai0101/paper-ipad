/**
 * Static component-module extraction: parses React-style function/arrow
 * components without executing source, collecting defaults, local declarations,
 * TS/JSDoc prop metadata and used slot names.
 */

import { JsxParseError, UNRESOLVED } from './constants.js';
import { parseJsxToAst } from './ast.js';
import { evaluateStatic, parseLambdaParams } from './eval.js';
import {
  skipWs,
  skipQuoted,
  findMatchingDelimiter,
  splitTopLevel,
  findTopLevelChar,
  stripOuterParens,
  readExpressionUntilEnd,
  extractTopLevelReturnInfo
} from './scan.js';

/**
 * @typedef {{ name: string, kind: 'expression' | 'function', expression: string, params?: string[] }} ComponentDeclaration
 * @typedef {{ name: string, hasDefault: boolean, defaultValue: unknown }} PropDef
 * @typedef {{
 *   type: string | null,
 *   options: Array<string | number | boolean>,
 *   control: string | null,
 *   min: number | null,
 *   max: number | null,
 *   step: number | null,
 *   description: string,
 *   hasDefault: boolean,
 *   defaultValue: unknown
 * }} PropEntry
 * @typedef {PropEntry & { name: string }} DocEntry
 * @typedef {{
 *   type: string,
 *   defaultValue: unknown,
 *   control: string | null,
 *   options: Array<string | number | boolean>,
 *   min: number | null,
 *   max: number | null,
 *   step: number | null,
 *   description: string
 * }} PropMeta
 * @typedef {{ type?: string, options?: Array<string | number | boolean> }} TypeDescriptor
 * @typedef {{
 *   name: string,
 *   props: string[],
 *   propNames: string[],
 *   defaults: Record<string, unknown>,
 *   propDefs: PropDef[],
 *   propMeta: Record<string, PropMeta>,
 *   declarations: ComponentDeclaration[],
 *   slots: string[],
 *   jsx: string,
 *   source: string
 * }} ComponentModule
 */

/**
 * @param {string} src
 * @param {number} start
 * @returns {string}
 */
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

/**
 * @param {string} text
 * @returns {number}
 */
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

/**
 * @param {string | null | undefined} [prelude]
 * @returns {ComponentDeclaration[]}
 */
function parseLocalDeclarations(prelude) {
  /** @type {ComponentDeclaration[]} */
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
      const ret = extractTopLevelReturnInfo(block);
      if (ret != null) declarations.push({ name: m[1], kind: 'function', params, expression: ret.expr });
      i = bodyClose + 1;
      continue;
    }
    const skipped = readLocalStatement(src, i);
    i += skipped.length || 1;
  }
  return declarations;
}

/**
 * @param {string | null | undefined} [paramText]
 * @returns {string | null}
 */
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

/**
 * @param {string | null | undefined} [typeText]
 * @returns {TypeDescriptor}
 */
function parseTypeDescriptor(typeText) {
  const raw = String(typeText ?? '').trim();
  if (!raw) return {};
  const parts = splitTopLevel(raw, '|').map((part) => part.trim()).filter(Boolean);
  if (parts.length > 1) {
    /** @type {Array<string | number | boolean>} */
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
    return parseTypeDescriptor(primary);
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

/**
 * @param {string | null | undefined} [text]
 * @returns {string}
 */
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

/**
 * @param {string} inner
 * @returns {string[]}
 */
function splitTypeMembers(inner) {
  /** @type {string[]} */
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

/**
 * @param {string | null | undefined} [typeText]
 * @returns {Array<{ name: string } & TypeDescriptor>}
 */
function parseInlineTypeFields(typeText) {
  const text = String(typeText ?? '').trim();
  if (!text.startsWith('{')) return [];
  const close = findMatchingDelimiter(text, 0, '{', '}');
  const inner = close === -1 ? text.slice(1) : text.slice(1, close);
  /** @type {Array<{ name: string } & TypeDescriptor>} */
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

/**
 * @param {string | null | undefined} [paramText]
 * @param {string | null | undefined} [bodyText]
 * @returns {{ propDefs: PropDef[], defaults: Record<string, unknown> }}
 */
function parseDestructuredProps(paramText, bodyText) {
  /** @type {PropDef[]} */
  const propDefs = [];
  const seen = new Set();
  /** @param {string} name @param {boolean} hasDefault @param {unknown} defaultValue */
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
      /** @type {unknown} */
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
  /** @type {RegExpExecArray | null} */
  let m;
  while ((m = dotRe.exec(body))) {
    if (!seen.has(m[1])) pushDef(m[1], false, undefined);
  }
  const bracketRe = /\bprops\[\s*(['"])([^'"]+)\1\s*\]/g;
  while ((m = bracketRe.exec(body))) {
    if (!seen.has(m[2])) pushDef(m[2], false, undefined);
  }
  /** @type {Record<string, unknown>} */
  const defaults = {};
  for (const def of propDefs) {
    if (def.hasDefault) defaults[def.name] = def.defaultValue;
  }
  return { propDefs, defaults };
}

/**
 * @param {string | null | undefined} [jsx]
 * @returns {string[]}
 */
function extractSlotsFromJsxSource(jsx) {
  /** @type {string[]} */
  const found = [];
  /** @param {string | null | undefined} name */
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

/**
 * @param {unknown} value
 * @returns {string | null}
 */
function normalizeControlValue(value) {
  const raw = String(value ?? '').trim().replace(/^[{["'<]+|[{["'>]+$/g, '').toLowerCase();
  if (!raw) return null;
  if (raw === 'boolean' || raw === 'bool' || raw === 'switch') return 'toggle';
  if (raw === 'number' || raw === 'range') return 'slider';
  if (raw === 'enum' || raw === 'dropdown') return 'select';
  return raw;
}

/**
 * @param {string | null | undefined} [text]
 * @returns {string[]}
 */
function parseOptionValues(text) {
  let s = String(text ?? '').trim();
  if (!s) return [];
  if ((s.startsWith('{') && s.endsWith('}')) || (s.startsWith('[') && s.endsWith(']'))) {
    s = s.slice(1, -1).trim();
  }
  /** @type {string[]} */
  const tokens = [];
  let current = '';
  /** @type {string | null} */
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

/**
 * @param {string | null | undefined} [text]
 * @returns {{ description: string, tags: Array<{ tag: string, value: string }> }}
 */
function splitInlineJSDocTags(text) {
  const input = String(text ?? '');
  const tagRe = /(?:^|\s)@(control|option|min|max|step)\b/g;
  /** @type {Array<{ tag: string, start: number, end: number }>} */
  const matches = [];
  /** @type {RegExpExecArray | null} */
  let match;
  while ((match = tagRe.exec(input))) {
    matches.push({ tag: match[1], start: match.index, end: match.index + match[0].length });
  }
  if (!matches.length) return { description: input.trim().replace(/^-\s*/, ''), tags: [] };
  const description = input.slice(0, matches[0].start).trim().replace(/^-\s*/, '');
  /** @type {Array<{ tag: string, value: string }>} */
  const tags = [];
  for (let idx = 0; idx < matches.length; idx += 1) {
    const start = matches[idx].end;
    const end = idx + 1 < matches.length ? matches[idx + 1].start : input.length;
    tags.push({ tag: matches[idx].tag, value: input.slice(start, end).trim() });
  }
  return { description, tags };
}

/**
 * @param {PropEntry} entry
 * @param {string} tag
 * @param {unknown} [value]
 * @returns {void}
 */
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

/**
 * @param {PropEntry} entry
 * @param {string} line
 * @returns {void}
 */
function applyJSDocTagLine(entry, line) {
  const m = /^@(control|option|min|max|step)\b\s*([\s\S]*)$/.exec(line);
  if (!m) return;
  applyJSDocTag(entry, m[1], m[2].trim());
}

/**
 * @param {string} line
 * @returns {DocEntry | null}
 */
function parseJSDocParamLine(line) {
  let rest = line.replace(/^@(?:param|prop|property)\s+/, '');
  let typeText = null;
  let defaultRaw = null;
  let hasDefault = false;
  if (rest.startsWith('{')) {
    const close = findMatchingDelimiter(rest, 0, '{', '}');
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

  /** @type {DocEntry} */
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

/**
 * @param {string} source
 * @returns {DocEntry[]}
 */
function parseJSDocPropEntries(source) {
  /** @type {DocEntry[]} */
  const entries = [];
  const re = /\/\*\*([\s\S]*?)\*\//g;
  /** @type {RegExpExecArray | null} */
  let match;
  while ((match = re.exec(source))) {
    const afterPos = match.index + match[0].length;
    const lines = match[1]
      .split(/\r?\n/)
      .map((line) => line.replace(/^\s*\*\s?/, '').trim())
      .filter(Boolean);
    const hasParam = lines.some((line) => /^@(?:param|prop|property)\b/.test(line));
    if (hasParam) {
      /** @type {DocEntry | null} */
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
    if (!lines.some((line) => /^@(?:control|option|min|max|step)\b/.test(line))) continue;
    /** @type {string | null} */
    let name = null;
    const rest = source.slice(afterPos);
    const nm = /^\s*(?:\.\.\.)?([A-Za-z_$][\w$]*)/.exec(rest);
    if (nm && !/^(?:function|export|const|let|var|default|return|class|interface|type)$/.test(nm[1])) name = nm[1];
    if (!name) continue;
    /** @type {DocEntry} */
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
      else if (!/^@\w+/.test(line) && line) {
        entry.description = entry.description ? `${entry.description} ${line}` : line;
      }
    }
    entries.push(entry);
  }
  return entries;
}

/**
 * @param {string} originalSource
 * @param {string} paramText
 * @param {PropDef[]} propDefs
 * @returns {Record<string, PropMeta>}
 */
function buildPropMeta(originalSource, paramText, propDefs) {
  /** @type {Map<string, PropEntry>} */
  const entries = new Map();
  /** @param {string} name @returns {PropEntry} */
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
    return /** @type {PropEntry} */ (entries.get(name));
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
    /** @type {Array<'min' | 'max' | 'step'>} */
    const numericKeys = ['min', 'max', 'step'];
    for (const key of numericKeys) {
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

  /** @type {Record<string, PropMeta>} */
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
/**
 * @param {string} jsxSource
 * @returns {ComponentModule}
 */
export function parseJsxComponentModule(jsxSource) {
  const original = String(jsxSource ?? '');
  const source = original
    .replace(/^\uFEFF/, '')
    .replace(/^\s*\/\*[\s\S]*?\*\/\s*/, '')
    .replace(/^\s*(?:\/\/[^\n]*\n\s*)+/, '')
    .trim();
  if (!source) throw new Error('Component source is empty.');

  /** @type {string | null} */
  let name = null;
  let paramOpen = -1;

  const fnMatch = source.match(/^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/);
  const constMatch = source.match(/^(?:export\s+)?(?:default\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:(?:function)\s*)?\(/);

  if (fnMatch) {
    name = fnMatch[1];
    paramOpen = fnMatch[0].length - 1;
  } else if (constMatch) {
    name = constMatch[1];
    paramOpen = constMatch[0].length - 1;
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
  /** @type {ComponentDeclaration[]} */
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
    if (!retInfo) throw new JsxParseError(`Component ${name} has no return statement with JSX.`);
    jsx = retInfo.expr;
    declarations = parseLocalDeclarations(bodyText.slice(0, retInfo.returnIndex));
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
