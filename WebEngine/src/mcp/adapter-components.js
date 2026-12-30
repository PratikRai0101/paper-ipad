/**
 * Component instances, shader props and override bookkeeping for the canvas MCP adapter.
 */

import {
  INSTANCE, asArtboard, drawInstance, ensureIds, layerToJsx, nodeSelector, ownProps,
  recordOverrides as recordComponentOverrides, redrawInstance, shaderSettings, writeShaderDataset
} from '../components.js';
import { shaderDefaults } from '../shaders/catalog.js';
import { shaderPropsOf } from '../scene.js';
import { isArtboard } from './adapter-dom.js';
import { componentPropsError } from './component-source.js';
import { find, pages, root, touch } from './adapter-core.js';

/** @typedef {import('./adapter-core.js').AdapterContext} AdapterContext */

/**
 * Instances that are drawn on their own, so not the ones that are a fixed part of another instance.
 * @param {AdapterContext} adapter
 * @param {HTMLElement} rootEl
 * @returns {HTMLElement[]}
 */
function topInstances(adapter, rootEl) {
  return /** @type {HTMLElement[]} */ ([...rootEl.querySelectorAll(INSTANCE)]).filter((el) => {
    const outer = /** @type {HTMLElement | null} */ (el.parentElement?.closest(`${INSTANCE}, [data-slot]`));
    return Boolean(adapter.document.getComponent(el.dataset.componentRef)) && (!outer || Boolean(outer.dataset.slot));
  });
}

/**
 * Records every instance's own changes while the component they were drawn from still exists as it was.
 * @param {AdapterContext} adapter
 * @returns {Array<{ id: string, props: Record<string, any> }>}
 */
export function collectInstances(adapter) {
  return pages(adapter).flatMap((pageId) => {
    if (pageId !== adapter.app.activePage && !adapter.hosts.has(pageId) && !adapter.app.pageHtml(pageId).includes('data-component-ref')) return [];
    return topInstances(adapter, root(adapter, pageId)).map((el) => {
      recordComponentOverrides(adapter.app.scene, adapter.document, el);
      return { id: /** @type {string} */ (el.dataset.nodeId), props: ownProps(el, adapter.document.getComponent(el.dataset.componentRef)) };
    });
  });
}

/**
 * Redraws instances collected before a component rewrite so overrides and slots survive.
 * @param {AdapterContext} adapter
 * @param {{ id: string }} comp
 * @returns {boolean}
 */
export function writeJsxComponent(adapter, comp) {
  const target = /** @type {import('../document/components.js').ComponentRecord} */ (adapter.document.getComponent(comp.id));
  drawInstance(adapter.app.scene, adapter.document, target, {}); // Throws now rather than on first use
  for (const { id, props } of adapter.redraws || []) {
    const { el } = find(adapter, id);
    touch(adapter, redrawInstance(adapter.app.scene, adapter.document, el, /** @type {any} */ (props)));
  }
  adapter.redraws = [];
  return true;
}

/**
 * Updates one node's shader, instance or built-in component props, honouring resetProps.
 * @param {AdapterContext} adapter
 * @param {string} nodeId
 * @param {Record<string, any>} [props]
 * @param {string[]} [resetProps]
 * @returns {Record<string, any>}
 */
function updatePropsOne(adapter, nodeId, props, resetProps = []) {
  const { el } = find(adapter, nodeId);
  const isShader = Boolean(el.dataset.shader && !el.matches(INSTANCE));
  const merged = { ...(props || {}) };
  if (Array.isArray(resetProps)) {
    for (const key of resetProps) {
      if (!isShader) { merged[key] = null; continue; }
      if (key === 'tintHex' || key === 'tint' || key === 'color') merged.tintHex = 'default';
      else if (key === 'type' || key === 'shader' || key === 'componentName') merged.type = 'fluted-glass';
      else if (['angle', 'tilt', 'speed', 'intensity', 'scale'].includes(key)) merged[key] = /** @type {Record<string, any>} */ (shaderDefaults(/** @type {string} */ (el.dataset.shader)))[key];
      else merged[key] = null;
    }
  }
  let result;
  if (isShader) result = updateShader(adapter, el, merged);
  else {
    const instance = /** @type {HTMLElement | null} */ (el.closest(INSTANCE));
    const comp = instance && adapter.document.getComponent(instance.dataset.componentRef);
    result = comp ? updateInstance(adapter, instance, comp, merged) : updateBuiltIn(el, merged);
  }
  touch(adapter, find(adapter, result.nodeId).el);
  return result;
}

/**
 * Updates props on a batch of nodes.
 * @param {AdapterContext} adapter
 * @param {Record<string, any>} [args]
 * @returns {Record<string, any>}
 */
export function updateProps(adapter, args = {}) {
  /** @type {Array<Record<string, any>>} */
  const updated = [];
  for (const item of args.updates) {
    for (const id of item.nodeIds) updated.push(updatePropsOne(adapter, id, item.props, item.resetProps));
  }
  return { ok: true, updated };
}

/**
 * Updates a shader layer's settings and live canvas preview.
 * @param {AdapterContext} adapter
 * @param {HTMLElement} el
 * @param {Record<string, any>} props
 * @returns {Record<string, any>}
 */
function updateShader(adapter, el, props) {
  const unknown = Object.keys(props).filter((k) => !['type', 'shader', 'componentName', 'angle', 'tilt', 'speed', 'intensity', 'scale', 'tintHex', 'tint', 'color'].includes(k));
  if (unknown.length) throw new Error(`Shaders have no "${unknown.join('", "')}". Use type, angle, tilt, speed, intensity, scale or tintHex.`);
  const settings = shaderSettings(props);
  writeShaderDataset(el, settings);
  const canvas = /** @type {HTMLCanvasElement | null} */ (el.querySelector(':scope > canvas.paper-gl-canvas'));
  const live = canvas && adapter.app.shaderEngine.updateProps(canvas, settings);
  const chip = el.querySelector(':scope > [data-shader-chip]');
  if (chip) chip.textContent = `${el.dataset.shader} · ${el.dataset.shaderAngle ?? 132}°`;
  return { ok: true, nodeId: el.dataset.nodeId, props: { ...shaderPropsOf(el), ...live } };
}

/**
 * Applies props to a component instance, validating declared props and preserving existing overrides.
 * @param {AdapterContext} adapter
 * @param {HTMLElement} instance
 * @param {any} comp
 * @param {Record<string, any>} props
 * @returns {Record<string, any>}
 */
function updateInstance(adapter, instance, comp, props) {
  const problem = componentPropsError(comp, Object.keys(props));
  if (problem) throw new Error(problem);
  const next = { ...ownProps(instance, comp), ...props };
  for (const key of Object.keys(next)) if (next[key] === null) delete next[key];
  recordComponentOverrides(adapter.app.scene, adapter.document, instance);
  const el = redrawInstance(adapter.app.scene, adapter.document, instance, next);
  return { ok: true, nodeId: /** @type {HTMLElement} */ (el).dataset.nodeId, componentId: comp.id, props: { ...comp.props, ...next } };
}

/**
 * PlantCard and the like, which come with the app: their props are texts marked with data-prop-bind.
 * @param {HTMLElement} el
 * @param {Record<string, any>} props
 * @returns {Record<string, any>}
 */
function updateBuiltIn(el, props) {
  const rootEl = /** @type {HTMLElement | null} */ (el.closest('[data-component="true"]'));
  if (!rootEl) throw new Error(`${el.dataset.nodeId} is not a component instance or a shader.`);
  const bound = /** @type {HTMLElement[]} */ ([...rootEl.querySelectorAll('[data-prop-bind]')]);
  const names = bound.map((n) => n.dataset.propBind ?? '');
  const unknown = Object.keys(props).filter((key) => !names.includes(key));
  if (unknown.length) throw new Error(`This component has no "${unknown.join('", "')}". Its props: ${names.join(', ') || 'none'}`);
  bound.forEach((n) => {
    const key = n.dataset.propBind ?? '';
    if (key in props) n.textContent = String(props[key] ?? '');
  });
  return { ok: true, nodeId: rootEl.dataset.nodeId, props: Object.fromEntries(bound.map((n) => [n.dataset.propBind ?? '', n.textContent])) };
}

/**
 * Redraws instances whose override records the dispatcher already dropped.
 * @param {AdapterContext} adapter
 * @param {Record<string, any>} [args]
 * @returns {Record<string, any>}
 */
export function resetOverrides(adapter, args = {}) {
  const { nodeIds = [] } = args;
  for (const id of nodeIds) {
    const instance = /** @type {HTMLElement} */ (find(adapter, id).el.closest(INSTANCE));
    touch(adapter, redrawInstance(adapter.app.scene, adapter.document, instance));
  }
  return { ok: true, reset: nodeIds };
}

/**
 * Applies a shader to a node through the scene.
 * @param {AdapterContext} adapter
 * @param {Record<string, any>} args
 * @returns {Record<string, any>}
 */
export function applyShader(adapter, args) {
  const { nodeId, shader, angle, tilt } = args;
  const { el } = find(adapter, nodeId);
  adapter.app.scene.applyShaderToNode(el, shader, angle, tilt, true);
  touch(adapter, el);
  return { ok: true };
}

/**
 * Brings the saved overrides up to date with the page on screen, and drops those of instances that are gone.
 * @param {AdapterContext} adapter
 */
export function recordOverrides(adapter) {
  const { app, document: doc } = adapter;
  const elsewhere = Object.entries(app.pageSnapshots).filter(([id]) => id !== app.activePage).map(([, html]) => html);
  for (const id of [...doc.overrides.keys()]) {
    if (!app.worldEl.querySelector(nodeSelector(id)) && !elsewhere.some((html) => html.includes(`data-node-id="${id}"`))) doc.overrides.delete(id);
  }
  if (!doc.components.size) return;
  ensureIds(app.worldEl);
  topInstances(adapter, app.worldEl).forEach((el) => recordComponentOverrides(app.scene, doc, el));
}

/**
 * Whether an instance has any recorded overrides.
 * @param {AdapterContext} adapter
 * @param {HTMLElement} instance
 * @returns {boolean}
 */
export function hasOverrides(adapter, instance) {
  return recordComponentOverrides(adapter.app.scene, adapter.document, instance) > 0;
}

/**
 * Sets props on an existing component instance.
 * @param {AdapterContext} adapter
 * @param {HTMLElement} instance
 * @param {Record<string, any>} props
 * @returns {Record<string, any>}
 */
export function setProps(adapter, instance, props) {
  return updateInstance(adapter, instance, adapter.document.getComponent(instance.dataset.componentRef), props);
}

/**
 * Drops an instance's overrides and redraws it from its component.
 * @param {AdapterContext} adapter
 * @param {HTMLElement} instance
 * @returns {HTMLElement}
 */
export function resetInstance(adapter, instance) {
  recordComponentOverrides(adapter.app.scene, adapter.document, instance);
  adapter.document.resetOverrides(instance.dataset.nodeId);
  return redrawInstance(adapter.app.scene, adapter.document, instance);
}

/**
 * Puts an instance on the canvas as an artboard and returns it.
 * @param {AdapterContext} adapter
 * @param {string} componentId
 * @param {{ x?: number, y?: number }} [options]
 * @returns {HTMLElement}
 */
export function insertInstance(adapter, componentId, options = {}) {
  const { x, y } = options;
  const doc = adapter.document;
  const comp = /** @type {import('../document/components.js').ComponentRecord} */ (doc.getComponent(componentId));
  const el = /** @type {HTMLElement} */ (drawInstance(adapter.app.scene, doc, comp, {}));
  const holder = document.createElement('div');
  holder.append(el);
  ensureIds(holder, { label: true });
  asArtboard(el, { name: comp.name, x: /** @type {number} */ (x), y: /** @type {number} */ (y) });
  return el;
}

/**
 * Makes a component from a layer, which becomes its first instance. Returns the instance.
 * @param {AdapterContext} adapter
 * @param {HTMLElement} el
 * @returns {HTMLElement}
 */
export function componentFrom(adapter, el) {
  const { document: doc } = adapter;
  const words = (el.dataset.label || 'Component').replace(/[^A-Za-z0-9]+/g, ' ').trim().split(' ').map((w) => w[0]?.toUpperCase() + w.slice(1)).join('');
  const base = /^[A-Z]/.test(words) ? words : `Component${/^\d/.test(words) ? words : ''}`;
  let name = base;
  for (let n = 2; doc.getComponent(name); n += 1) name = `${base}${n}`;
  /** @type {Record<string, any>} */
  const props = {};
  const jsx = layerToJsx(el, { doc: /** @type {any} */ (doc), scene: adapter.app.scene, template: true, props });
  const comp = doc.upsertComponent({ name, jsx, props });
  const fresh = /** @type {HTMLElement} */ (drawInstance(adapter.app.scene, doc, comp, {}));
  fresh.dataset.nodeId = el.dataset.nodeId;
  for (const prop of ['left', 'top', 'position', 'z-index']) if (el.style.getPropertyValue(prop)) fresh.style.setProperty(prop, el.style.getPropertyValue(prop));
  if (isArtboard(el)) asArtboard(fresh, { name, x: parseFloat(el.style.left) || 0, y: parseFloat(el.style.top) || 0 });
  el.replaceWith(fresh);
  ensureIds(fresh, { label: true });
  return fresh;
}
