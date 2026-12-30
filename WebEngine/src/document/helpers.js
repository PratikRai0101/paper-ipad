/**
 * Pure helpers for the PaperDocument model: token/component/comment normalization,
 * id validation, cloning and name matching.
 */

import { tokenSafetyProblem, isDerivedTokenExpr, validateTokenExpr } from '../tokens-expr.js';
import { parseJsxToAst } from '../jsx-parser.js';

export const TOKEN_TYPE_GROUPS = Object.freeze({
  color: 'Color',
  radius: 'Radius',
  spacing: 'Spacing',
  fontSize: 'Typography',
  fontFamily: 'Typography',
  fontWeight: 'Typography',
  lineHeight: 'Typography',
  letterSpacing: 'Typography',
  shadow: 'Effect',
  opacity: 'Effect',
  borderWidth: 'Border',
  size: 'Layout'
});

/**
 * @param {unknown} value
 * @returns {value is Record<string, any>}
 */
export const isPlainObject = (value) =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export const RESERVED_IDS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Ids become object keys in a saved project, where these names already mean something
 * @param {unknown} id
 * @returns {boolean}
 */
export const isReservedId = (id) => typeof id === 'string' && RESERVED_IDS.has(id.trim());

/**
 * @param {string} id
 * @param {string} kind
 * @returns {string}
 */
export function checkId(id, kind) {
  if (isReservedId(id)) throw new Error(`"${id.trim()}" is a reserved name and can't be used as a ${kind} id.`);
  return id;
}

/**
 * @param {unknown} type
 * @returns {string}
 */
export function groupForType(type) {
  const key = String(type ?? '').trim();
  if (Object.prototype.hasOwnProperty.call(TOKEN_TYPE_GROUPS, key)) return TOKEN_TYPE_GROUPS[/** @type {keyof typeof TOKEN_TYPE_GROUPS} */ (key)];
  const lower = key.toLowerCase();
  for (const [k, group] of Object.entries(TOKEN_TYPE_GROUPS)) {
    if (k.toLowerCase() === lower) return group;
  }
  if (!key) return 'Other';
  return key[0].toUpperCase() + key.slice(1);
}

/**
 * @param {unknown} name
 * @returns {string}
 */
export function tokenCssVarFromName(name) {
  const raw = String(name ?? '').trim();
  const body = raw.startsWith('--') ? raw.slice(2) : raw;
  const slug = body
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `--${slug || 'token'}`;
}

/**
 * @param {unknown} author
 * @returns {string}
 */
export function slugifyUserId(author) {
  const slug = String(author ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'user-local';
}

/**
 * @param {unknown} author
 * @param {unknown} [explicit]
 * @returns {string}
 */
export function authorUserIdFor(author, explicit) {
  if (typeof explicit === 'string' && explicit.trim()) return explicit.trim();
  const name = typeof author === 'string' && author.trim() ? author.trim() : 'You';
  return name === 'You' ? 'user-local' : slugifyUserId(name);
}

/**
 * @param {unknown} value
 * @returns {{ aliasOf: string } | null}
 */
export function inferAliasFromValue(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (isDerivedTokenExpr(trimmed)) return null;
  const varMatch = trimmed.match(/^var\(\s*(--[A-Za-z0-9_-]+)\s*\)$/);
  if (varMatch) return { aliasOf: varMatch[1] };
  const braceMatch = trimmed.match(/^\{([A-Za-z0-9_-]+)\}$/);
  if (braceMatch) return { aliasOf: braceMatch[1] };
  return null;
}

/**
 * Whether a stored value may be written into a stylesheet. An unresolved alias has none yet, which is harmless.
 * @param {unknown} value
 * @returns {boolean}
 */
export const isSafeTokenValue = (value) => !String(value ?? '').trim() || tokenSafetyProblem(String(value)) === null;

/**
 * Every value must be safe to put in a stylesheet. Derived expressions (color-mix/calc/min/max/clamp) must also be well formed.
 * @param {unknown} type
 * @param {unknown} value
 * @param {string} name
 * @returns {void}
 */
export function checkTokenValue(type, value, name) {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) return;
  const unsafe = tokenSafetyProblem(trimmed);
  if (unsafe) throw new Error(`Invalid token value for "${name}": ${unsafe}`);
  const derivedStart = /^(?:color-mix|calc|min|max|clamp)\s*\(/i.test(trimmed);
  if (!derivedStart) return;
  const problem = validateTokenExpr(type, trimmed);
  if (problem) throw new Error(`Invalid token expression for "${name}": ${problem}`);
}

/**
 * @param {unknown} value
 * @returns {any}
 */
export function cloneJson(value) {
  if (value === undefined) return null;
  try { return JSON.parse(JSON.stringify(value)); } catch { return null; }
}

/**
 * @param {unknown} value
 * @returns {Record<string, any>}
 */
export function clonePlain(value) {
  if (!isPlainObject(value)) return {};
  return JSON.parse(JSON.stringify(value));
}

/**
 * @param {Record<string, any> | null | undefined} base
 * @param {Record<string, any>} patch
 * @returns {Record<string, any>}
 */
export function mergePatch(base, patch) {
  /** @type {Record<string, any>} */
  const out = { ...(base || {}) };
  for (const [key, value] of Object.entries(patch)) {
    if (isPlainObject(value) && isPlainObject(out[key])) out[key] = mergePatch(out[key], value);
    else out[key] = value;
  }
  return out;
}

/**
 * @param {import('./components.js').ComponentRecord} comp
 * @returns {import('./components.js').ComponentRecord}
 */
export function cloneComponent(comp) {
  /** @type {import('./components.js').ComponentRecord} */
  const out = {
    id: comp.id,
    name: comp.name,
    jsx: comp.jsx,
    props: clonePlain(comp.props || {}),
    slots: Array.isArray(comp.slots) ? [...comp.slots] : [],
    link: comp.link === undefined ? null : cloneJson(comp.link)
  };
  if (isPlainObject(comp.propMeta) && Object.keys(comp.propMeta).length) out.propMeta = cloneJson(comp.propMeta);
  if (Array.isArray(comp.declarations) && comp.declarations.length) out.declarations = cloneJson(comp.declarations);
  return out;
}

/**
 * @param {Record<string, any>} msg
 * @returns {import('./comments.js').CommentMessage}
 */
export function cloneMessage(msg) {
  /** @type {import('./comments.js').CommentMessage} */
  const out = /** @type {any} */ ({
    id: msg.id,
    author: msg.author,
    authorUserId: msg.authorUserId || authorUserIdFor(msg.author),
    text: msg.text,
    createdAt: msg.createdAt
  });
  if (Array.isArray(msg.reactions)) out.reactions = cloneJson(msg.reactions) || [];
  else out.reactions = [];
  if (Array.isArray(msg.attachments)) out.attachments = cloneJson(msg.attachments) || [];
  else out.attachments = [];
  return out;
}

/**
 * @param {import('./comments.js').CommentThread} thread
 * @returns {import('./comments.js').CommentThread}
 */
export function cloneThread(thread) {
  return {
    id: thread.id,
    nodeId: thread.nodeId,
    pageId: thread.pageId,
    x: thread.x,
    y: thread.y,
    status: thread.status,
    author: thread.author,
    authorUserId: thread.authorUserId || authorUserIdFor(thread.author),
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt || thread.createdAt,
    messages: (thread.messages || []).map(cloneMessage)
  };
}

/**
 * @param {unknown} name
 * @returns {string}
 */
export function slugifyComponentName(name) {
  const slug = String(name ?? '')
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase() || 'component';
  return isReservedId(slug) ? `${slug}-component` : slug;
}

/**
 * @param {unknown} raw
 * @returns {Record<string, any>}
 */
export function normalizeComponentProps(raw) {
  /** @type {Record<string, any>} */
  const out = {};
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') {
        out[item] = undefined;
      } else if (isPlainObject(item) && typeof item.name === 'string') {
        if ('defaultValue' in item) out[item.name] = item.defaultValue;
        else if ('default' in item) out[item.name] = item.default;
        else out[item.name] = undefined;
      }
    }
  } else if (isPlainObject(raw)) {
    for (const [key, value] of Object.entries(raw)) {
      if (isPlainObject(value) && ('defaultValue' in value || 'default' in value)) {
        out[key] = 'defaultValue' in value ? value.defaultValue : value.default;
      } else {
        out[key] = value;
      }
    }
  }
  return out;
}

/**
 * @param {unknown} raw
 * @returns {string[]}
 */
export function normalizeSlotsInput(raw) {
  /** @type {string[]} */
  const out = [];
  /** @param {unknown} name */
  const add = (name) => {
    const s = String(name ?? '').trim();
    if (!s || s === 'true' || out.includes(s)) return;
    out.push(s);
  };
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') add(item);
      else if (isPlainObject(item) && typeof item.name === 'string') add(item.name);
    }
  } else if (isPlainObject(raw)) {
    for (const key of Object.keys(raw)) add(key);
  } else if (typeof raw === 'string') {
    add(raw);
  }
  return out;
}

/**
 * @param {unknown} jsx
 * @returns {string[]}
 */
export function extractSlotsFromJsx(jsx) {
  /** @type {string[]} */
  const found = [];
  /** @param {unknown} name */
  const add = (name) => {
    const s = String(name ?? '').trim();
    if (!s || s === 'true' || found.includes(s)) return;
    found.push(s);
  };
  /** @param {any} node */
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'element') {
      const tag = String(node.tagName || node.name || '');
      const attrs = Array.isArray(node.attributes) ? node.attributes : [];
      for (const attr of attrs) {
        if (!attr || attr.expression || typeof attr.value !== 'string') continue;
        if ((tag === 'slot' || tag === 'Slot') && attr.name === 'name') add(attr.value);
        if (attr.name === 'data-slot' || attr.name === 'data-slot-name') add(attr.value);
      }
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) visit(child);
    }
  };
  try {
    visit(parseJsxToAst(String(jsx ?? '')));
  } catch {
    return found;
  }
  return found;
}

/**
 * @param {unknown} pattern
 * @returns {RegExp | null}
 */
export function buildNameMatcher(pattern) {
  if (pattern == null || pattern === '') return null;
  if (pattern instanceof RegExp) return pattern;
  const text = String(pattern);
  if (/[*?]/.test(text)) {
    const escaped = text.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    return new RegExp(`^${escaped}$`, 'i');
  }
  try { return new RegExp(text, 'i'); } catch {
    return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  }
}
