/**
 * Text, entity and leading-import helpers for JSX source handling.
 * Kept free of parser/evaluator imports so every JSX layer can reuse them.
 */

import { NAMED_ENTITIES } from './constants.js';

/**
 * @param {string} str
 * @returns {string}
 */
export function decodeEntities(str) {
  return String(str).replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]+);/g, (match, entity) => {
    if (entity[0] === '#') {
      const isHex = entity[1] === 'x' || entity[1] === 'X';
      const code = parseInt(entity.slice(isHex ? 2 : 1), isHex ? 16 : 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return '';
      return String.fromCodePoint(code);
    }
    const lower = entity.toLowerCase();
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, lower) ? NAMED_ENTITIES[lower] : match;
  });
}

/**
 * @param {string} raw
 * @returns {string}
 */
export function cleanJsxText(raw) {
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

/**
 * @param {unknown} value
 * @returns {string}
 */
export function escapeSingleQuotedAttr(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/'/g, '&#39;');
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function slugify(value) {
  return String(value ?? '')
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase() || 'component';
}

/** Paper Desktop writes `import Card from 'paper:components/card'` above JSX. Those lines are not layers. */
const LEADING_JS_TRIVIA = /^(?:\s|\/\/[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/;

/**
 * @param {string | null | undefined} source
 * @returns {{ source: string, aliases: Record<string, string> }}
 */
export function stripPaperComponentImports(source) {
  const original = String(source ?? '');
  let rest = original;
  /** @type {Record<string, string>} */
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
