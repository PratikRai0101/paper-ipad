/**
 * Structural canvas mutations for the MCP adapter: artboards, markup, text, names, deletion, duplication and moves.
 */

import {
  INSTANCE, asArtboard, ensureIds, isLayer, recordOverrides, safeFragment, slotIsCustom
} from '../components.js';
import {
  authoredStyleMap, cleanRichTextFragment, finite, isArtboard, layers, parsePxNumber, px
} from './adapter-dom.js';
import { describe, find, lookup, pageIdOf, root, touch } from './adapter-core.js';
import { applyElementStyles } from './adapter-styles.js';

/** @typedef {import('./adapter-core.js').AdapterContext} AdapterContext */

const LEAF_LAYER_TAGS = /^(img|input|svg|hr|video)$/i;

/**
 * @param {HTMLElement} el
 */
export const assertCanHoldLayers = (el) => {
  if (LEAF_LAYER_TAGS.test(el.tagName)) throw new Error(`A <${el.tagName.toLowerCase()}> can't hold other layers.`);
};

/**
 * Parses sanitised markup, resolving instance component labels and assigning missing ids.
 * @param {AdapterContext} adapter
 * @param {string} html
 * @returns {DocumentFragment}
 */
function fragmentFromHtml(adapter, html) {
  const fragment = safeFragment(adapter.app.scene, html);
  /** @type {NodeListOf<HTMLElement>} */ (fragment.querySelectorAll(INSTANCE)).forEach((el) => {
    const comp = adapter.document.getComponent(el.dataset.componentRef);
    if (comp) el.dataset.label = comp.name;
    else ['data-component-ref', 'data-props', 'data-own-props', 'data-component'].forEach((name) => el.removeAttribute(name));
  });
  ensureIds(fragment, { label: true });
  return fragment;
}

/**
 * Where the next artboard goes: beside the rightmost one.
 * @param {HTMLElement} rootEl
 * @returns {{ x: number, y: number }}
 */
export function freeSpot(rootEl) {
  const boards = /** @type {HTMLElement[]} */ ([...rootEl.children].filter(isArtboard));
  if (!boards.length) return { x: 60, y: 60 };
  return {
    x: Math.max(...boards.map((el) => (parseFloat(el.style.left) || 0) + (el.offsetWidth || parseFloat(el.style.width) || 0))) + 40,
    y: Math.min(...boards.map((el) => parseFloat(el.style.top) || 0))
  };
}

/**
 * Validates an explicit node id and rejects collisions.
 * @param {AdapterContext} adapter
 * @param {string | undefined} id
 * @returns {string | undefined}
 */
function newId(adapter, id) {
  if (!id) return undefined;
  if (!/^[\w.:-]{1,120}$/.test(id)) throw new Error(`"${id}" can't be used as a node id.`);
  if (lookup(adapter, id)) throw new Error(`A node with id "${id}" already exists.`);
  return id;
}

/**
 * Collects the node ids of the given roots and all their marked descendants.
 * @param {HTMLElement[]} nodes
 * @returns {string[]}
 */
function idsWithin(nodes) {
  const ids = [];
  for (const node of nodes) {
    if (!node) continue;
    if (node.dataset?.nodeId) ids.push(node.dataset.nodeId);
    /** @type {NodeListOf<HTMLElement>} */ (node.querySelectorAll?.('[data-node-id]')).forEach((child) => ids.push(child.dataset.nodeId));
  }
  return [...new Set(ids.filter(Boolean))];
}

/**
 * Compact rows for the layers a write created.
 * @param {AdapterContext} adapter
 * @param {string[]} ids
 * @returns {Array<Record<string, any>>}
 */
function createdNodeRows(adapter, ids) {
  return ids.map((id) => {
    const found = /** @type {{ el: HTMLElement }} */ (lookup(adapter, id));
    const info = describe(adapter, found.el);
    return {
      id, nodeId: id, name: info.name, component: info.component,
      x: info.x, y: info.y, worldX: info.worldX, worldY: info.worldY, width: info.width, height: info.height
    };
  });
}

/**
 * @typedef {Object} NewArtboardOptions
 * @property {string} [id]
 * @property {string} [name]
 * @property {number} [x]
 * @property {number} [y]
 * @property {number} [width]
 * @property {number} [height]
 * @property {string | null} [background]
 */

/**
 * Creates an artboard at an explicit or free spot; a single instance fragment becomes its own artboard.
 * @param {AdapterContext} adapter
 * @param {HTMLElement} rootEl
 * @param {NewArtboardOptions} options
 * @param {DocumentFragment | null} [fragmentEl]
 * @returns {HTMLElement}
 */
function newArtboard(adapter, rootEl, options, fragmentEl = null) {
  const { id, name, x, y, width, height, background } = options;
  const spot = freeSpot(rootEl);
  const at = { x: finite(x) ? Number(x) : spot.x, y: finite(y) ? Number(y) : spot.y };
  const only = fragmentEl && fragmentEl.childElementCount === 1 && !fragmentEl.textContent.replace(fragmentEl.firstElementChild?.textContent ?? '', '').trim()
    ? /** @type {HTMLElement} */ (fragmentEl.firstElementChild)
    : null;
  if (only?.matches(INSTANCE)) {
    if (id) only.dataset.nodeId = id;
    if (finite(width)) only.style.width = px(width);
    return /** @type {HTMLElement} */ (asArtboard(only, { name: /** @type {string} */ (name || only.dataset.label), ...at }));
  }
  if (background != null && background !== '' && !CSS.supports('background-color', background)) throw new Error(`"${background}" is not a valid background color.`);
  const w = finite(width) ? Number(width) : parseFloat(only?.style.width ?? '') || 390;
  const el = /** @type {HTMLElement} */ (adapter.app.scene.buildArtboard({ id, name: name || 'Artboard', ...at, w, bg: background || '#FFFFFF', padX: 0, padY: 0, gap: 0 }));
  if (finite(height)) el.style.minHeight = px(height);
  if (fragmentEl) el.append(fragmentEl);
  return el;
}

/**
 * Creates a new artboard on a page, optionally with authored styles.
 * @param {AdapterContext} adapter
 * @param {Record<string, any>} [args]
 * @returns {Record<string, any>}
 */
export function createArtboard(adapter, args = {}) {
  const rootEl = root(adapter, args.pageId);
  const { name, styles } = args;
  const styleObj = styles && typeof styles === 'object' && !Array.isArray(styles) ? styles : null;
  const width = styleObj ? parsePxNumber(styleObj.width) : undefined;
  const height = styleObj ? parsePxNumber(styleObj.height) : undefined;
  const bg = styleObj?.backgroundColor ?? styleObj?.background;
  if (styleObj?.width != null && Number.isFinite(width) && Number(width) <= 0) throw new Error('width must be more than 0.');
  if (styleObj?.height != null && Number.isFinite(height) && Number(height) <= 0) throw new Error('height must be more than 0.');
  const options = /** @type {NewArtboardOptions} */ ({
    name,
    ...(Number.isFinite(width) && { width }),
    ...(Number.isFinite(height) && { height }),
    ...(typeof bg === 'string' && CSS.supports('background-color', bg) && { background: bg })
  });
  const el = newArtboard(adapter, rootEl, options, null);
  if (styleObj) applyElementStyles(adapter, el, styleObj, { display: 'flex', flexDirection: 'column' });
  rootEl.append(el);
  touch(adapter, el);
  return { ok: true, ...describe(adapter, el), id: el.dataset.nodeId, pageId: pageIdOf(adapter, el), parentId: null };
}

/**
 * The element that takes children written into `el`: an instance takes them in its slot, in place of the slot's fallback.
 * @param {AdapterContext} adapter
 * @param {HTMLElement} el
 * @param {string | null} [slotName]
 * @param {boolean} [replaceSlot]
 * @returns {HTMLElement}
 */
export function container(adapter, el, slotName = null, replaceSlot = false) {
  if (!el.matches(INSTANCE) && !el.dataset.slot) return el;
  const instance = /** @type {HTMLElement | null} */ (el.closest(INSTANCE));
  if (!instance) return el;
  const slots = /** @type {HTMLElement[]} */ ([...instance.querySelectorAll('[data-slot]')].filter((s) => s.closest(INSTANCE) === instance));
  /** @type {HTMLElement | null} */
  let slot = null;
  if (slotName) {
    slot = slots.find((s) => s.dataset.slot === slotName)
      || (slotName === 'children' ? slots.find((s) => s.dataset.slot === 'default') : null)
      || (slotName === 'default' ? slots.find((s) => s.dataset.slot === 'children') : null)
      || null;
    if (!slot) throw new Error(`Slot "${slotName}" not found on component instance ${instance.dataset.nodeId}.`);
  } else {
    slot = (el.dataset.slot ? el : slots.find((s) => /^(default|children)$/.test(s.dataset.slot ?? '')) || (slots.length === 1 ? slots[0] : null)) || null;
  }
  if (!slot) return el;
  recordOverrides(adapter.app.scene, adapter.document, instance);
  if (replaceSlot || !slotIsCustom(instance, /** @type {string} */ (slot.dataset.slot))) slot.replaceChildren();
  return slot;
}

/**
 * Writes sanitised HTML/JSX markup into a target page or node, with Paper Desktop insert/replace semantics.
 * @param {AdapterContext} adapter
 * @param {Record<string, any>} [args]
 * @returns {Record<string, any>}
 */
export function writeHtml(adapter, args = {}) {
  const { targetNodeId, mode, slot, nodeId, name, id } = args;
  const { app } = adapter;
  if (adapter.tool === 'paper_write_html') {
    const found = lookup(adapter, id);
    if (!found || found.pageId === app.activePage) {
      const el = app.scene.upsertHtmlArtboard(id, name, fragmentToHtml(fragmentFromHtml(adapter, args.html)), { skipSnapshot: true, trusted: true });
      return { nodeId: el.dataset.nodeId, id: el.dataset.nodeId, pageId: app.activePage };
    }
  }
  const fragment = fragmentFromHtml(adapter, args.html);
  const added = /** @type {HTMLElement[]} */ ([...fragment.children].filter(isLayer));
  if (!added.length && !fragment.textContent.trim()) throw new Error('There was nothing to draw in that markup.');

  // Paper Desktop exact semantics: targetNodeId + mode ('insert-children' | 'replace') + optional slot
  if (targetNodeId) {
    const page = adapter.document.getPage(targetNodeId);
    if (page && !page.divider) {
      if (slot) throw new Error(`Slot "${slot}" not found: target ${targetNodeId} is not a component instance.`);
      const rootEl = root(adapter, page.id);
      const ab = newArtboard(adapter, rootEl, { ...args, id: newId(adapter, id) }, fragment);
      rootEl.append(ab);
      touch(adapter, ab);
      const made = idsWithin([ab]);
      return { ok: true, ...describe(adapter, ab), id: ab.dataset.nodeId, nodeIds: made, createdNodes: createdNodeRows(adapter, made), pageId: page.id };
    }
    const { el: found, pageId } = find(adapter, targetNodeId);
    if (slot) {
      if (!found.matches(INSTANCE) && !found.closest(INSTANCE)) {
        throw new Error(`Slot "${slot}" not found: target ${targetNodeId} is not a component instance.`);
      }
      const slotEl = container(adapter, found, slot, mode === 'replace');
      slotEl.append(fragment);
      touch(adapter, found);
      const made = idsWithin(added);
      return { ok: true, nodeId: found.dataset.nodeId, slot, nodeIds: made, createdNodes: createdNodeRows(adapter, made), parentId: found.dataset.nodeId, pageId };
    }
    if (mode === 'replace') {
      const wasArtboard = isArtboard(found);
      const prevLeft = found.style.left;
      const prevTop = found.style.top;
      const prevLabel = found.dataset.label;
      const parent = /** @type {HTMLElement} */ (found.parentElement);
      const prevX = Number.parseFloat(prevLeft);
      const prevY = Number.parseFloat(prevTop);
      const at = {
        x: Number.isFinite(prevX) ? prevX : 60,
        y: Number.isFinite(prevY) ? prevY : 60
      };
      const prevStyle = wasArtboard ? authoredStyleMap(found) : {};
      const prevGeometry = {
        width: prevStyle.width,
        height: prevStyle.height,
        minHeight: prevStyle['min-height'],
        backgroundColor: prevStyle['background-color'],
        background: prevStyle.background,
        backgroundImage: prevStyle['background-image']
      };
      /** @type {(target: HTMLElement) => void} */
      const copyMissingGeometry = (target) => {
        if (prevGeometry.width && !target.style.getPropertyValue('width')) target.style.width = prevGeometry.width;
        const hasHeight = target.style.getPropertyValue('height');
        if (prevGeometry.height && !hasHeight) target.style.height = prevGeometry.height;
        else if (!hasHeight && prevGeometry.minHeight && !target.style.getPropertyValue('min-height')) target.style.minHeight = prevGeometry.minHeight;
        const hasBgShorthand = Boolean(target.style.getPropertyValue('background'));
        const hasBgColor = Boolean(target.style.getPropertyValue('background-color'));
        const hasBgImage = Boolean(target.style.getPropertyValue('background-image'));
        if (!hasBgShorthand && !hasBgColor) {
          if (prevGeometry.background && !hasBgImage) target.style.background = prevGeometry.background;
          if (prevGeometry.backgroundColor) target.style.backgroundColor = prevGeometry.backgroundColor;
          if (prevGeometry.backgroundImage && !hasBgImage && !prevGeometry.background) target.style.backgroundImage = prevGeometry.backgroundImage;
        }
      };
      if (wasArtboard && added.length === 1) {
        asArtboard(added[0], { name: name || added[0].dataset.label || prevLabel || 'Artboard', x: at.x, y: at.y });
        copyMissingGeometry(added[0]);
        found.replaceWith(added[0]);
      } else if (wasArtboard) {
        // Pages hold artboards, so several layers get a new one around them, where the old one was
        const board = newArtboard(adapter, parent, { name: name || prevLabel || 'Artboard', x: at.x, y: at.y }, fragment);
        if (prevGeometry.width) board.style.width = prevGeometry.width;
        if (prevGeometry.height) board.style.height = prevGeometry.height;
        else if (prevGeometry.minHeight) board.style.minHeight = prevGeometry.minHeight;
        if (prevGeometry.background) board.style.background = prevGeometry.background;
        if (prevGeometry.backgroundColor) board.style.backgroundColor = prevGeometry.backgroundColor;
        if (prevGeometry.backgroundImage) board.style.backgroundImage = prevGeometry.backgroundImage;
        found.replaceWith(board);
        touch(adapter, parent);
        const made = idsWithin([board]);
        return { ok: true, replacedNodeId: targetNodeId, nodeId: board.dataset.nodeId, nodeIds: made, createdNodes: createdNodeRows(adapter, made), pageId };
      } else {
        found.replaceWith(fragment);
      }
      touch(adapter, parent);
      const primary = added[0]?.dataset.nodeId || targetNodeId;
      const made = idsWithin(added);
      return { ok: true, replacedNodeId: targetNodeId, nodeId: primary, nodeIds: made, createdNodes: createdNodeRows(adapter, made), pageId };
    }
    assertCanHoldLayers(found);
    const containerEl = container(adapter, found);
    containerEl.append(fragment);
    if (name) renameElement(found, name);
    touch(adapter, found);
    const made = idsWithin(added);
    return { ok: true, nodeId: added[0]?.dataset.nodeId || found.dataset.nodeId, nodeIds: made, createdNodes: createdNodeRows(adapter, made), parentId: found.dataset.nodeId, pageId };
  }

  const target = adapter.tool === 'paper_write_html' ? id : nodeId;
  if (!target) throw new Error('targetNodeId is required.');
  const found = find(adapter, target).el;
  assertCanHoldLayers(found);
  const el = container(adapter, found);
  const keep = [...el.children].filter((child) => child.matches('.ab-label, canvas.paper-gl-canvas'));
  el.replaceChildren(...keep);
  el.append(fragment);
  if (name) renameElement(found, name);
  touch(adapter, found);
  const made = idsWithin(added);
  return { ok: true, nodeId: found.dataset.nodeId, nodeIds: made, createdNodes: createdNodeRows(adapter, made), parentId: el.dataset.nodeId, pageId: pageIdOf(adapter, found) };
}

/**
 * @param {DocumentFragment} fragment
 * @returns {string}
 */
function fragmentToHtml(fragment) {
  const holder = document.createElement('div');
  holder.append(fragment);
  return holder.innerHTML;
}

/**
 * Replaces a node's text content, optionally with sanitised rich text HTML.
 * @param {AdapterContext} adapter
 * @param {string} nodeId
 * @param {unknown} rawValue
 * @param {boolean} [isHtml]
 * @returns {Record<string, any>}
 */
function setTextOne(adapter, nodeId, rawValue, isHtml = false) {
  const { el } = find(adapter, nodeId);
  if (/^(img|svg|input|canvas)$/i.test(el.tagName)) throw new Error(`${nodeId} is a <${el.tagName.toLowerCase()}>, which has no text.`);
  if (layers(el).length && !isHtml) throw new Error(`${nodeId} contains other layers. Set the text of the layer inside it: ${layers(el).map((n) => n.dataset.nodeId).join(', ')}`);
  const keep = [...el.children].filter((child) => child.matches('.ab-label, canvas, [data-shader-chip]'));
  const text = String(rawValue ?? '');
  if (isHtml && /<[a-z!/]/i.test(text)) {
    const fragment = safeFragment(adapter.app.scene, text);
    cleanRichTextFragment(fragment);
    el.replaceChildren(...keep, fragment);
  } else {
    el.replaceChildren(...keep, text);
  }
  touch(adapter, el);
  return { nodeId, text: el.textContent };
}

/**
 * Applies text updates, either plain text or rich text HTML.
 * @param {AdapterContext} adapter
 * @param {Record<string, any>} [args]
 * @returns {Record<string, any>}
 */
export function setTextContent(adapter, args = {}) {
  /** @param {Record<string, any>} u @returns {any} */
  const valueOf = (u) => (u.html !== undefined ? u.html : u.textContent);
  /** @param {Record<string, any>} u @returns {boolean} */
  const isHtml = (u) => u.html !== undefined;
  const updated = /** @type {Array<Record<string, any>>} */ (args.updates).map((u) => setTextOne(adapter, u.nodeId, valueOf(u), isHtml(u)));
  return { ok: true, updated, updates: updated };
}

/**
 * @param {HTMLElement} el
 * @param {string} name
 */
export function renameElement(el, name) {
  el.dataset.label = name;
  const label = el.querySelector(':scope > .ab-label');
  if (label) label.textContent = el.dataset.component === 'true' ? `◇ ${name}` : name;
}

/**
 * Renames layers by node id.
 * @param {AdapterContext} adapter
 * @param {Record<string, any>} args
 * @returns {Record<string, any>}
 */
export function renameNodes(adapter, args) {
  const updates = /** @type {Array<{ nodeId: string, name: string }>} */ (args.updates);
  const found = updates.map(({ nodeId, name }) => {
    if (!name.trim()) throw new Error('A layer name can\'t be empty.');
    return /** @type {[HTMLElement, string]} */ ([find(adapter, nodeId).el, name.trim()]);
  });
  found.forEach(([el, name]) => { renameElement(el, name); touch(adapter, el); });
  return { ok: true, renamed: updates.map((u) => u.nodeId), updates };
}

/**
 * Deletes layers by node id.
 * @param {AdapterContext} adapter
 * @param {Record<string, any>} args
 * @returns {Record<string, any>}
 */
export function deleteNodes(adapter, args) {
  const found = /** @type {string[]} */ (args.nodeIds).map((id) => find(adapter, id).el);
  found.forEach((el) => { touch(adapter, el); el.remove(); });
  return { ok: true, deleted: args.nodeIds };
}

