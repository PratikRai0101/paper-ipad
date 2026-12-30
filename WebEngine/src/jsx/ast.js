/**
 * JSX/HTML subset parser producing a plain-object AST. Evaluates static
 * attribute and expression values through the safe evaluator, with nested JSX
 * delegated back to `parseJsxToAst` explicitly (no circular imports).
 */

import { BLOCKED_TAGS, RAW_TEXT_BLOCKED, UNRESOLVED, JsxParseError } from './constants.js';
import { decodeEntities, cleanJsxText, stripPaperComponentImports } from './text.js';
import {
  skipWs,
  findMatchingDelimiter,
  readName,
  readAttrName,
  skipBlockedElement,
  isVoidHtmlTag
} from './scan.js';
import { evaluateStatic } from './eval.js';

/**
 * @typedef {Object} ParseOptions
 * @property {Record<string, unknown>} [imports]
 * @property {(source: string, options?: ParseOptions) => { type: 'root', children: Array<object>, imports?: Record<string, unknown> }} [parseJsx]
 * @property {boolean} [lenient]
 * @property {any} [props]
 * @property {any} [locals]
 * @property {any} [vars]
 * @property {(ast: any, extraLocals?: Record<string, unknown>) => string} [renderJsx]
 * @property {number} [depth]
 */

/**
 * @param {string} src
 * @param {number} start
 * @returns {{ name: string, attributes: Array<Record<string, unknown>>, selfClosing: boolean, end: number }}
 */
function parseOpeningTag(src, start) {
  let i = start + 1;
  const nameInfo = readName(src, i);
  if (!nameInfo) throw new JsxParseError('Expected a tag name after "<"', start);
  const name = nameInfo.name;
  i = nameInfo.end;
  /** @type {Array<Record<string, unknown>>} */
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
      const close = findMatchingDelimiter(src, i, '{', '}');
      if (close === -1) throw new JsxParseError(`Unterminated expression in <${name}>`, i);
      const raw = src.slice(i + 1, close).trim();
      if (raw && !raw.startsWith('/*') && !raw.startsWith('//') && raw.startsWith('...')) {
        const expr = raw.slice(3).trim();
        const evaluated = evaluateStatic(expr, { parseJsx: parseJsxToAst });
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
        const close = findMatchingDelimiter(src, i, '{', '}');
        if (close === -1) throw new JsxParseError(`Unterminated attribute expression ${attrName} on <${name}>`, i);
        const raw = src.slice(i + 1, close).trim();
        let value;
        if (raw && !raw.startsWith('/*') && !raw.startsWith('//')) {
          const evaluated = evaluateStatic(raw, { parseJsx: parseJsxToAst });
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

/**
 * @param {string} source
 * @param {ParseOptions} [options]
 * @returns {{ type: 'root', children: Array<object>, imports?: Record<string, unknown> }}
 */
function parseNodesInternal(source, options = {}) {
  const src = String(source ?? '');
  const state = { src, i: 0, options };
  /** @type {{ type: 'root', children: Array<object>, imports?: Record<string, unknown> }} */
  const root = { type: 'root', children: [] };
  /** @type {Array<{ node: any, children: Array<object>, tag: string | null, fragment: boolean }>} */
  /** @type {Array<{ node: object, children: Array<object>, tag: string | null, fragment: boolean }>} */
  const stack = [{ node: root, children: root.children, tag: null, fragment: true }];
  const top = () => stack[stack.length - 1];
  /** @param {object} node */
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
        if (frame.fragment || String(frame.tag ?? '').toLowerCase() !== nameInfo.name.toLowerCase()) {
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
      const isVoid = isVoidHtmlTag(tagInfo.name);

      if (BLOCKED_TAGS.has(lower)) {
        if (!tagInfo.selfClosing && RAW_TEXT_BLOCKED.has(lower)) {
          const closeRe = new RegExp(`</\\s*${lower}\\s*>`, 'ig');
          closeRe.lastIndex = state.i;
          const match = closeRe.exec(src);
          state.i = match ? match.index + match[0].length : src.length;
          continue;
        }
        if (tagInfo.selfClosing || isVoid) continue;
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

      if (tagInfo.selfClosing || isVoid) continue;
      stack.push({ node, children: node.children, tag: tagInfo.name, fragment: false });
      continue;
    }

    if (ch === '{') {
      const close = findMatchingDelimiter(src, state.i, '{', '}');
      if (close === -1) throw new JsxParseError('Unterminated JSX expression', state.i);
      const raw = src.slice(state.i + 1, close).trim();
      state.i = close + 1;
      if (!raw || raw.startsWith('/*') || raw.startsWith('//')) continue;
      const evaluated = evaluateStatic(raw, { ...options, parseJsx: parseJsxToAst });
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
 * @param {string} source
 * @param {ParseOptions} [options]
 * @returns {{ type: 'root', children: Array<object>, imports?: Record<string, unknown> }}
 */
export function parseJsxToAst(source, options = {}) {
  const { source: stripped, aliases } = stripPaperComponentImports(source);
  const ast = parseNodesInternal(stripped, options);
  const merged = { ...(options.imports && typeof options.imports === 'object' ? options.imports : {}), ...aliases };
  if (Object.keys(merged).length) ast.imports = merged;
  return ast;
}
