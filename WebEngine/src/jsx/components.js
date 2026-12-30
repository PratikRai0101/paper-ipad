/**
 * Component definition normalization, template caching, import aliases and
 * module-local declaration evaluation. Rendering lives in render.js.
 */

import { UNRESOLVED } from './constants.js';
import { slugify } from './text.js';
import { parseJsxToAst } from './ast.js';
import { JsxLambdaValue, evaluateStatic } from './eval.js';
import { parseJsxComponentModule } from './module-meta.js';

const templateCache = new Map();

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

export function normalizeComponentsCollection(input) {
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

export function lookupComponent(components, name) {
  if (!components || !name) return null;
  return components.get(name) || components.get(name.toLowerCase()) || null;
}

export function normalizeDefaults(raw) {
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

export function getComponentTemplate(def) {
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
