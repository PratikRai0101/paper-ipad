/**
 * Layer arrangement operations for the canvas MCP adapter: duplication and moves.
 */

import { asArtboard, copyLayer } from '../components.js';
import { finite, isArtboard, layers, px } from './adapter-dom.js';
import { describe, find, pageIdOf, root, touch } from './adapter-core.js';
import { assertCanHoldLayers, container, freeSpot, renameElement } from './adapter-write.js';

/** @typedef {import('./adapter-core.js').AdapterContext} AdapterContext */

/**
 * Strips artboard chrome and positioning so an artboard can live as a nested layer.
 * @param {HTMLElement} el
 */
function asChild(el) {
  el.classList.remove('paper-artboard');
  if (!el.getAttribute('class')) el.removeAttribute('class');
  el.querySelector(':scope > .ab-label')?.remove();
  for (const prop of ['left', 'top', 'position']) el.style.removeProperty(prop);
}

/**
 * Duplicates layers, optionally moving the copies under another parent, with remapped descendant ids.
 * @param {AdapterContext} adapter
 * @param {Record<string, any>} [args]
 * @returns {Record<string, any>}
 */
export function duplicateNodes(adapter, args = {}) {
  const specs = /** @type {Array<{ id: string, parentId?: string | null }>} */ (args.nodes).map((n) => ({ id: n.id, parentId: n.parentId ?? null }));
  const resolved = specs.map((spec) => ({
    ...spec,
    el: find(adapter, spec.id).el,
    targetParent: spec.parentId
      ? (adapter.document.getPage(spec.parentId) ? root(adapter, spec.parentId) : container(adapter, find(adapter, spec.parentId).el))
      : null
  }));
  /** @type {Record<string, string>} */
  const idMap = {};
  /** @type {string[]} */
  const nodeIds = [];
  const results = resolved.map(({ id, el, targetParent, parentId }) => {
    const { clone, ids } = copyLayer(el);
    Object.assign(idMap, ids);
    if (targetParent) {
      if (targetParent.classList.contains('canvas-world') && !isArtboard(clone)) {
        clone.style.width = px(el.offsetWidth);
        asArtboard(clone, { name: `${el.dataset.label || 'Frame'} Copy`, ...freeSpot(targetParent) });
      } else if (!targetParent.classList.contains('canvas-world') && isArtboard(clone)) {
        asChild(clone);
      } else if (isArtboard(clone)) {
        renameElement(clone, `${el.dataset.label || 'Frame'} Copy`);
        const spot = freeSpot(targetParent);
        clone.style.left = px(spot.x);
        clone.style.top = px(spot.y);
      }
      targetParent.append(clone);
      touch(adapter, targetParent);
    } else {
      if (isArtboard(el)) {
        renameElement(clone, `${el.dataset.label || 'Frame'} Copy`);
        clone.style.left = px((parseFloat(el.style.left) || 0) + el.offsetWidth + 40);
        clone.style.top = px(parseFloat(el.style.top) || 0);
      }
      el.after(clone);
      touch(adapter, el);
    }
    nodeIds.push(/** @type {string} */ (clone.dataset.nodeId));
    const clonedInfo = describe(adapter, clone);
    /** @type {Record<string, string>} */
    const descendantIdMap = {};
    for (const [from, to] of Object.entries(ids)) if (from !== id) descendantIdMap[from] = to;
    const parent = /** @type {HTMLElement | null} */ (clone.parentElement?.closest('[data-node-id]'));
    return {
      sourceId: id, newId: clone.dataset.nodeId, nodeId: clone.dataset.nodeId,
      name: clonedInfo.name, component: clonedInfo.component,
      x: clonedInfo.x, y: clonedInfo.y, worldX: clonedInfo.worldX, worldY: clonedInfo.worldY,
      parentId: parentId || parent?.dataset.nodeId || pageIdOf(adapter, clone),
      descendantIdMap
    };
  });
  return { ok: true, duplicated: specs.map((s) => s.id), nodeIds, nodes: results, idMap };
}

/**
 * Resolves a move destination: page root, page id or a slot container.
 * @param {AdapterContext} adapter
 * @param {string} parentId
 * @param {HTMLElement} sourceEl
 * @returns {HTMLElement}
 */
function resolveMoveParent(adapter, parentId, sourceEl) {
  if (parentId === 'root') return root(adapter, pageIdOf(adapter, sourceEl));
  if (adapter.document.getPage(parentId)) return root(adapter, parentId);
  return container(adapter, find(adapter, parentId).el);
}

/**
 * Moves layers before/after siblings or into a parent at an index.
 * @param {AdapterContext} adapter
 * @param {Record<string, any>} [args]
 * @returns {Record<string, any>}
 */
export function moveNodes(adapter, args = {}) {
  /** @type {Set<HTMLElement>} */
  const affected = new Set();
  /** @type {Array<Record<string, any>>} */
  const results = [];
  /** @type {(el: HTMLElement, parent: HTMLElement) => void} */
  const fitToParent = (el, parent) => {
    const toPage = parent.classList.contains('canvas-world');
    if (toPage && !isArtboard(el)) {
      el.style.width = px(el.offsetWidth);
      asArtboard(el, { name: el.dataset.label || 'Frame', ...freeSpot(parent) });
    } else if (!toPage && isArtboard(el)) asChild(el);
  };
  for (const op of args.moves) {
    const { el } = find(adapter, op.nodeId);
    const oldParent = el.parentElement;
    if (oldParent) affected.add(oldParent);
    touch(adapter, el);
    /** @type {HTMLElement} */
    let destParent;
    if (op.before || op.after) {
      const sibId = op.before || op.after;
      if (sibId === op.nodeId) throw new Error('Cannot move a node relative to itself.');
      const { el: sib } = find(adapter, sibId);
      const siblingParent = /** @type {HTMLElement | null} */ (sib.parentElement);
      if (!siblingParent) throw new Error(`Sibling ${sibId} has no parent.`);
      destParent = siblingParent;
      if (el.contains(destParent)) throw new Error('A layer can\'t be moved into itself.');
      fitToParent(el, destParent);
      if (op.before) sib.before(el); else sib.after(el);
    } else {
      destParent = resolveMoveParent(adapter, op.parentId ?? op.targetParentId ?? 'root', el);
      assertCanHoldLayers(destParent);
      if (el.contains(destParent)) throw new Error('A layer can\'t be moved into itself.');
      fitToParent(el, destParent);
      const siblings = layers(destParent).filter((s) => s !== el);
      const at = finite(op.index) ? Math.max(0, Math.min(siblings.length, Math.round(Number(op.index)))) : siblings.length;
      if (siblings[at]) siblings[at].before(el); else destParent.append(el);
    }
    touch(adapter, el);
    affected.add(destParent);
    const index = layers(destParent).indexOf(el);
    const resolvedParentId = destParent.classList.contains('canvas-world') ? pageIdOf(adapter, el) : destParent.dataset.nodeId;
    results.push({ nodeId: op.nodeId, parentId: resolvedParentId, index, pageId: pageIdOf(adapter, el) });
  }
  const affectedParents = [...affected].map((p) => ({
    parentId: p.classList.contains('canvas-world') ? pageIdOf(adapter, p) : p.dataset.nodeId,
    childIds: layers(p).map((c) => c.dataset.nodeId)
  }));
  return { ok: true, moves: results, results, moved: /** @type {Array<{ nodeId: string }>} */ (args.moves).map((m) => m.nodeId), affectedParents };
}
