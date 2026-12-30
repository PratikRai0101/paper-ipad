/**
 * JSX component registry and component override records for PaperDocument.
 */

import { parseJsxComponentModule, parseJsxToAst } from '../jsx-parser.js';
import {
  isPlainObject,
  checkId,
  cloneJson,
  clonePlain,
  mergePatch,
  slugifyComponentName,
  normalizeComponentProps,
  normalizeSlotsInput,
  extractSlotsFromJsx
} from './helpers.js';

/** @typedef {import('../document.js').PaperDocument} PaperDocument */
/** @typedef {{ id: string, name: string, jsx: string, props: Record<string, any>, slots: string[], link: any, propMeta?: Record<string, any>, declarations?: any[] }} ComponentRecord */

/**
 * @param {unknown} input
 * @param {ComponentRecord | null} [existing]
 * @param {boolean} [saved]
 * @returns {ComponentRecord}
 */
export function normalizeComponent(input, existing = null, saved = false) {
  if (!isPlainObject(input)) throw new TypeError('Component must be an object.');
  let rawJsx = input.jsx !== undefined ? input.jsx : (existing ? existing.jsx : undefined);
  if (typeof rawJsx !== 'string' || !rawJsx.trim()) throw new Error('Component jsx source is required.');
  let jsxBody = rawJsx.trim();
  /** @type {ReturnType<typeof parseJsxComponentModule> | null} */
  let parsedModule = null;
  const moduleProbe = jsxBody
    .replace(/^\s*\/\*[\s\S]*?\*\/\s*/, '')
    .replace(/^\s*(?:\/\/[^\n]*\n\s*)+/, '')
    .trim();
  const moduleLike = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+[A-Za-z_$][\w$]*\s*\(/.test(moduleProbe)
    || /^(?:export\s+)?(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=/.test(moduleProbe);
  if (moduleLike) {
    parsedModule = parseJsxComponentModule(jsxBody);
    jsxBody = parsedModule.jsx.trim();
  } else {
    parseJsxToAst(jsxBody); // Validate direct template markup memory-safely.
  }

  const name = (typeof input.name === 'string' && input.name.trim())
    || (existing && existing.name)
    || (parsedModule && parsedModule.name)
    || '';
  if (!name) throw new Error('Component name is required.');

  const id = (typeof input.id === 'string' && input.id.trim())
    || (typeof input.componentId === 'string' && input.componentId.trim())
    || (existing && existing.id)
    || slugifyComponentName(name);
  if (!saved) checkId(id, 'component');

  /** @type {Record<string, any>} */
  const props = {};
  if (existing) {
    Object.assign(props, normalizeComponentProps(existing.props || {}));
  }
  if (parsedModule) {
    for (const def of parsedModule.propDefs || []) {
      if (def.hasDefault) props[def.name] = def.defaultValue;
      else if (!(def.name in props)) props[def.name] = undefined;
    }
  }
  if (input.props !== undefined) {
    Object.assign(props, normalizeComponentProps(input.props));
  }

  const slots = normalizeSlotsInput(input.slots);
  if (existing && input.slots === undefined) {
    for (const s of normalizeSlotsInput(existing.slots || [])) {
      if (!slots.includes(s)) slots.push(s);
    }
  }
  for (const s of extractSlotsFromJsx(jsxBody)) {
    if (!slots.includes(s)) slots.push(s);
  }

  const link = input.link !== undefined ? cloneJson(input.link) : (existing && existing.link !== undefined ? cloneJson(existing.link) : null);

  let propMeta = existing && isPlainObject(existing.propMeta) ? (cloneJson(existing.propMeta) || {}) : {};
  let declarations = existing && Array.isArray(existing.declarations) ? (cloneJson(existing.declarations) || []) : [];
  if (parsedModule) {
    if (isPlainObject(parsedModule.propMeta)) propMeta = cloneJson(parsedModule.propMeta) || {};
    if (Array.isArray(parsedModule.declarations)) declarations = cloneJson(parsedModule.declarations) || [];
  }
  if (isPlainObject(input.propMeta)) {
    propMeta = { ...propMeta, ...(cloneJson(input.propMeta) || {}) };
  }
  if (Array.isArray(input.declarations)) {
    declarations = cloneJson(input.declarations) || [];
  }

  /** @type {ComponentRecord} */
  const comp = { id, name: String(name), jsx: jsxBody, props, slots, link };
  if (Object.keys(propMeta).length) comp.propMeta = propMeta;
  if (declarations.length) comp.declarations = declarations;
  return comp;
}

/**
 * @param {PaperDocument} doc
 * @param {unknown} input
 * @param {{ saved?: boolean }} [options]
 * @returns {ComponentRecord}
 */
export function upsertComponent(doc, input, { saved = false } = {}) {
  if (!isPlainObject(input)) throw new TypeError('upsertComponent expects a component object.');
  /** @type {ComponentRecord | null} */
  let existing = null;
  if (typeof input.id === 'string' && input.id.trim()) existing = doc.getComponent(input.id.trim());
  else if (typeof input.componentId === 'string' && input.componentId.trim()) existing = doc.getComponent(input.componentId.trim());
  if (!existing && typeof input.name === 'string' && input.name.trim()) existing = doc.getComponent(input.name.trim());
  const comp = doc._normalizeComponent(input, existing, saved);
  if (!existing && doc.components.has(comp.id)) {
    let suffix = 2;
    const base = comp.id;
    while (doc.components.has(`${base}-${suffix}`)) suffix += 1;
    comp.id = `${base}-${suffix}`;
  }
  doc.components.set(comp.id, comp);
  return comp;
}

/**
 * @param {PaperDocument} doc
 * @param {unknown} identifier
 * @returns {ComponentRecord | null}
 */
export function getComponent(doc, identifier) {
  if (identifier == null) return null;
  const key = String(identifier);
  if (doc.components.has(key)) return /** @type {ComponentRecord} */ (doc.components.get(key));
  for (const comp of doc.components.values()) {
    if (comp.name === key) return comp;
  }
  const lower = key.toLowerCase();
  for (const comp of doc.components.values()) {
    if (comp.name.toLowerCase() === lower || comp.id.toLowerCase() === lower) return comp;
  }
  return null;
}

/**
 * @param {PaperDocument} doc
 * @returns {ComponentRecord[]}
 */
export function listComponents(doc) {
  return [...doc.components.values()];
}

/**
 * @param {PaperDocument} doc
 * @param {unknown} identifier
 * @returns {boolean}
 */
export function removeComponent(doc, identifier) {
  const comp = doc.getComponent(identifier);
  if (!comp) return false;
  return doc.components.delete(comp.id);
}

/**
 * @param {PaperDocument} doc
 * @param {unknown} identifier
 * @param {unknown} link
 * @returns {ComponentRecord | null}
 */
export function setComponentLink(doc, identifier, link) {
  const comp = doc.getComponent(identifier);
  if (!comp) return null;
  comp.link = link === undefined ? null : cloneJson(link);
  return comp;
}

/**
 * @param {PaperDocument} doc
 * @param {unknown} instanceId
 * @param {unknown} partId
 * @param {Record<string, any>} patch
 * @returns {Record<string, any>}
 */
export function recordOverride(doc, instanceId, partId, patch) {
  const instance = String(instanceId ?? '').trim();
  const part = String(partId ?? '').trim();
  if (!instance) throw new Error('instanceId is required to record an override.');
  if (!part) throw new Error('partId is required to record an override.');
  checkId(instance, 'instance');
  checkId(part, 'part');
  if (!isPlainObject(patch)) throw new TypeError('Override patch must be an object.');
  let parts = doc.overrides.get(instance);
  if (!parts) {
    parts = new Map();
    doc.overrides.set(instance, parts);
  }
  const merged = mergePatch(parts.get(part), patch);
  parts.set(part, merged);
  return merged;
}

/**
 * @param {PaperDocument} doc
 * @param {unknown} instanceId
 * @returns {Record<string, any> | null}
 */
export function getOverrides(doc, instanceId) {
  const parts = doc.overrides.get(String(instanceId ?? ''));
  if (!parts) return null;
  return Object.fromEntries([...parts].map(([partId, patch]) => [partId, clonePlain(patch)]));
}

/**
 * @param {PaperDocument} doc
 * @param {unknown} nodeId
 * @returns {boolean}
 */
export function resetOverrides(doc, nodeId) {
  const key = String(nodeId ?? '');
  if (!key) return false;
  if (doc.overrides.has(key)) {
    doc.overrides.delete(key);
    return true;
  }
  let changed = false;
  for (const parts of doc.overrides.values()) {
    if (parts.has(key)) {
      parts.delete(key);
      changed = true;
    }
  }
  for (const [instanceId, parts] of [...doc.overrides.entries()]) {
    if (!parts.size) doc.overrides.delete(instanceId);
  }
  return changed;
}
