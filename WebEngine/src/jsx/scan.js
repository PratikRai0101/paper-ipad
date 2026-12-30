/**
 * Lexical scanning helpers shared by the JSX parser, expression evaluator and
 * component-module extractor: quote/template skipping, balanced delimiter
 * matching, top-level splitting, JSX range scanning and return extraction.
 */

import { VOID_TAGS } from './constants.js';

/**
 * @param {string} src
 * @param {number} i
 * @returns {number}
 */
export function skipWs(src, i) {
  let j = i;
  while (j < src.length && /\s/.test(src[j])) j += 1;
  return j;
}

/**
 * @param {string} src
 * @param {number} index
 * @returns {number}
 */
function skipTemplateLiteral(src, index) {
  for (let i = index + 1; i < src.length; i += 1) {
    if (src[i] === '\\') { i += 1; continue; }
    if (src[i] === '`') return i;
    if (src[i] === '$' && src[i + 1] === '{') {
      const close = findMatchingDelimiter(src, i + 1, '{', '}');
      if (close === -1) return src.length;
      i = close;
    }
  }
  return src.length;
}

/**
 * @param {string} src
 * @param {number} index
 * @param {string} quote
 * @returns {number}
 */
export function skipQuoted(src, index, quote) {
  if (quote === '`') return skipTemplateLiteral(src, index);
  for (let i = index + 1; i < src.length; i += 1) {
    if (src[i] === '\\') { i += 1; continue; }
    if (src[i] === quote) return i;
  }
  return src.length;
}

/**
 * @param {string} src
 * @param {number} openIndex
 * @param {string} openChar
 * @param {string} closeChar
 * @returns {number}
 */
export function findMatchingDelimiter(src, openIndex, openChar, closeChar) {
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

/**
 * @param {string} src
 * @param {number} i
 * @returns {{ name: string, end: number } | null}
 */
export function readName(src, i) {
  if (!/[A-Za-z_$]/.test(src[i] || '')) return null;
  let j = i + 1;
  while (j < src.length && /[A-Za-z0-9_$.:\-]/.test(src[j])) j += 1;
  return { name: src.slice(i, j), end: j };
}

/**
 * @param {string} src
 * @param {number} i
 * @returns {{ name: string, end: number } | null}
 */
export function readAttrName(src, i) {
  let j = i;
  while (j < src.length && !/[\s=/>]/.test(src[j]) && src[j] !== '{') j += 1;
  if (j === i) return null;
  return { name: src.slice(i, j), end: j };
}

/**
 * @param {string} src
 * @param {number} start
 * @returns {number}
 */
export function findTagEnd(src, start) {
  for (let i = start; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '"' || ch === "'") { i = skipQuoted(src, i, ch); continue; }
    if (ch === '>') return i;
  }
  return -1;
}

/**
 * @param {string} src
 * @param {number} start
 * @param {string} lower
 * @returns {number}
 */
export function skipBlockedElement(src, start, lower) {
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

/**
 * @param {string | null | undefined} name
 * @returns {boolean}
 */
export function isVoidHtmlTag(name) {
  const lower = String(name ?? '').toLowerCase();
  return name === lower && VOID_TAGS.has(lower);
}

/**
 * @param {string} src
 * @param {number} lt
 * @returns {{ end: number, name: string | null, selfClosing: boolean, fragment: boolean } | null}
 */
export function scanJsxTagEnd(src, lt) {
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
      const close = findMatchingDelimiter(src, i, '{', '}');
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

/**
 * Finds the end of the JSX element or fragment starting at `start`, or -1.
 * @param {string} src
 * @param {number} start
 * @returns {number}
 */
export function readJsxRange(src, start) {
  if (src[start] !== '<') return -1;
  /** @type {string[]} */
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
    if (tag.selfClosing || isVoidHtmlTag(tag.name)) return i;
    stack.push(String(tag.name).toLowerCase());
  }
  while (i < src.length) {
    const ch = src[i];
    if (ch === '{') {
      const close = findMatchingDelimiter(src, i, '{', '}');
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
      if (!tag.selfClosing && !isVoidHtmlTag(tag.name)) stack.push(String(tag.name).toLowerCase());
      continue;
    }
    i += 1;
  }
  return stack.length ? -1 : i;
}

/**
 * @param {string} source
 * @param {number} start
 * @returns {number}
 */
export function scanArrowExpressionEnd(source, start) {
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

/**
 * @param {string} src
 * @param {string} [delimiter]
 * @returns {string[]}
 */
export function splitTopLevel(src, delimiter = ',') {
  /** @type {string[]} */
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

/**
 * @param {string} src
 * @param {string} target
 * @returns {number}
 */
export function findTopLevelChar(src, target) {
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

/**
 * @param {string | null | undefined} text
 * @returns {string}
 */
export function stripOuterParens(text) {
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

/**
 * @param {string} src
 * @param {number} start
 * @returns {string}
 */
export function readExpressionUntilEnd(src, start) {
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

/**
 * @param {string} body
 * @returns {{ expr: string, returnIndex: number } | null}
 */
export function extractTopLevelReturnInfo(body) {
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
        const start = skipWs(body, i + 6);
        const expr = readExpressionUntilEnd(body, start);
        return { expr: stripOuterParens(expr), returnIndex: i };
      }
    }
  }
  return null;
}

/**
 * @param {string} body
 * @returns {string | null}
 */
export function extractTopLevelReturn(body) {
  const info = extractTopLevelReturnInfo(body);
  return info ? info.expr : null;
}
