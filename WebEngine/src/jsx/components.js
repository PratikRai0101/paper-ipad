/**
 * Component definition normalization, template caching, import aliases and
 * module-local declaration evaluation. Rendering lives in render.js.
 */

import { UNRESOLVED } from './constants.js';
import { slugify } from './text.js';
import { parseJsxToAst } from './ast.js';
import { JsxLambdaValue, evaluateStatic } from './eval.js';
import { parseJsxComponentModule } from './module-meta.js';

/**
 * @typedef {{
 *   id?: string,
 *   name?: string,
 *   jsx?: unknown,
 *   template?: unknown,
 *   source?: unknown,
 *   componentId?: string,
 *   defaults?: unknown,
 *   props?: unknown,
 *   declarations?: unknown,
 *   [key: string]: unknown
 * }} ComponentDef
 */

/**
 * @typedef {{
 *   type: string,
 *   children: Array<object>,
 *   imports?: Record<string, unknown>
 * }} ComponentAst
 */

/**
 * @typedef {{
 *   name: string,
 *   kind: string,
 *   expression?: string,
 *   params?: string[]
 * }} ComponentDeclaration
 */

/**
 * @typedef {{
 *   ast: ComponentAst,
 *   defaults: Record<string, unknown>,
 *   declarations: ComponentDeclaration[]
 * }} ComponentTemplate
 */

/**
 * @typedef {{
 *   props?: Record<string, unknown>,
 *   locals?: Record<string, unknown>,
 *   vars?: Record<string, unknown>,
 *   lenient?: boolean,
 *   renderJsx?: (ast: any, extraLocals?: Record<string, unknown>) => string,
 *   parseJsx?: (source: string, options?: any) => any,
 *   depth?: number
 * }} ComponentEvalContext
 */

/** @type {Map<string, ComponentTemplate>} */
const templateCache = new Map();

/**
 * @param {Map<string, ComponentDef> | null | undefined} components
 * @param {Record<string, unknown> | null | undefined} aliases
 * @returns {Map<string, ComponentDef> | null | undefined}
 */
export function applyPaperComponentImports(components, aliases) {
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

/**
 * @param {unknown} source
 * @returns {boolean}
 */
function looksLikeComponentModule(source) {
  const trimmed = String(source ?? '').replace(/^\s*\/\*[\s\S]*?\*\/\s*/, '').replace(/^\s*(?:\/\/[^\n]*\n\s*)+/, '').trim();
  return /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+[A-Za-z_$][\w$]*\s*\(/.test(trimmed)
    || /^(?:export\s+)?(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=/.test(trimmed);
}

/**
 * @param {unknown} key
 * @param {unknown} raw
 * @returns {ComponentDef | null}
 */
function normalizeComponentDef(key, raw) {
  if (raw == null) return null;
  /** @type {ComponentDef} */
  let def;
  if (typeof raw === 'function') {
    def = { jsx: String(raw) };
  } else if (typeof raw === 'string') {
    def = { jsx: raw };
  } else if (typeof raw === 'object') {
    def = /** @type {ComponentDef} */ ({ ...raw });
  } else {
    return null;
  }
  if (!def.name && typeof key === 'string' && !key.startsWith('__')) def.name = key;
  if (!def.id) def.id = def.componentId || slugify(def.name || key || 'component');
  if (!def.name) def.name = def.id;
  return def;
}

/**
 * @param {unknown} input
 * @returns {Map<string, ComponentDef>}
 */
export function normalizeComponentsCollection(input) {
  /** @type {Map<string, ComponentDef>} */
  const lookup = new Map();
  if (!input) return lookup;
  /** @param {unknown} key @param {unknown} raw */
  const add = (key, raw) => {
    const def = normalizeComponentDef(key, raw);
    if (!def) return;
    const names = /** @type {string[]} */ ([def.name, def.id, key].filter((v) => typeof v === 'string' && v));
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

/**
 * @param {Map<string, ComponentDef> | null | undefined} components
 * @param {string | null | undefined} name
 * @returns {ComponentDef | null}
 */
export function lookupComponent(components, name) {
  if (!components || !name) return null;
  return components.get(name) || components.get(name.toLowerCase()) || null;
}

/**
 * @param {unknown} raw
 * @returns {Record<string, unknown>}
 */
export function normalizeDefaults(raw) {
  /** @type {Record<string, unknown>} */
  const out = {};
  if (!raw) return out;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') { out[item] = undefined; continue; }
      if (item && typeof item === 'object' && typeof item.name === 'string') {
        if ('defaultValue' in item) out[item.name] = item.defaultValue;
        else if ('default' in item) out[item.name] = item.default;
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

/**
 * @param {ComponentDef} def
 * @returns {ComponentTemplate}
 */
export function getComponentTemplate(def) {
  const source = String(def.jsx ?? def.template ?? def.source ?? '').trim();
  if (templateCache.has(source)) return /** @type {ComponentTemplate} */ (templateCache.get(source));
  let jsx = source;
  /** @type {Record<string, unknown>} */
  let defaults = {};
  /** @type {ComponentDeclaration[]} */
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
  /** @type {ComponentAst} */
  const ast = jsx ? parseJsxToAst(jsx) : { type: 'root', children: [] };
  const entry = { ast, defaults, declarations };
  if (templateCache.size > 200) templateCache.clear();
  templateCache.set(source, entry);
  return entry;
}

/** Evaluates a component module's local `const` bindings and pure helper functions in order. */
/**
 * @param {ComponentDeclaration[] | null | undefined} declarations
 * @param {ComponentEvalContext} [context]
 * @returns {Record<string, unknown>}
 */
export function evaluateComponentDeclarations(declarations, context = {}) {
  const locals = { ...(context.locals || {}) };
  if (!Array.isArray(declarations) || !declarations.length) return locals;
  const evalCtx = {
    props: context.props || {},
    locals,
    vars: context.vars || {},
    lenient: true,
    renderJsx: context.renderJsx,
    parseJsx: parseJsxToAst,
    depth: Number(context.depth) || 0
  };
  for (const decl of declarations) {
    if (!decl || typeof decl.name !== 'string' || !/^[A-Za-z_$][\w$]*$/.test(decl.name)) continue;
    /** @type {unknown} */
    let value;
    if (decl.kind === 'function') {
      value = new JsxLambdaValue(Array.isArray(decl.params) ? decl.params : [], String(decl.expression ?? ''), {
        props: evalCtx.props,
        locals,
        vars: evalCtx.vars,
        lenient: true,
        renderJsx: context.renderJsx,
        parseJsx: parseJsxToAst,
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
