/**
 * Scene node identity and DOM building helpers.
 *
 * Owns the shared id counter, artboard element construction, viewport
 * placement, layer-tree introspection and excluding a duplicated subtree from
 * the working-state outline.
 */

import { remapCloneIds } from './sanitize.js';

let uidCounter = 100;

/**
 * @param {string} [prefix]
 * @returns {string}
 */
export function nextId(prefix = 'node') {
  uidCounter += 1;
  return `${prefix}-${uidCounter}`;
}

/**
 * Advances uidCounter past all existing [data-node-id] suffixes so reload/restore NEVER creates duplicate IDs!
 *
 * @param {Element} worldEl
 * @param {string[]} [otherPages]
 * @returns {void}
 */
export function syncUidCounter(worldEl, otherPages = []) {
  let maxSeen = uidCounter;
  for (const html of otherPages) {
    for (const m of String(html).matchAll(/data-node-id="[^"]*-(\d{1,9})"/g)) maxSeen = Math.max(maxSeen, Number(m[1]));
  }
  worldEl.querySelectorAll('[data-node-id]').forEach((el) => {
    const nodeId = /** @type {HTMLElement} */ (el).dataset.nodeId || '';
    const m = String(nodeId).match(/-(\d+)$/);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > maxSeen) maxSeen = n;
    }
  });
  uidCounter = maxSeen + 1;
}

/**
 * @param {Element} el
 * @returns {void}
 */
export function unmarkWorking(el) {
  el.classList.remove('mcp-working');
  if (!el.getAttribute('class')) el.removeAttribute('class');
}

/**
 * @typedef {{
 *   id?: string,
 *   name: string,
 *   isComponent?: boolean,
 *   x: number,
 *   y: number,
 *   w: number,
 *   bg: string,
 *   radius?: number,
 *   padX?: number,
 *   padY?: number,
 *   gap?: number,
 *   innerHTML?: string
 * }} ArtboardOptions
 */

/**
 * @typedef {(options: ArtboardOptions) => HTMLElement} BuildArtboard
 */

/**
 * An empty artboard element, not yet on the canvas
 *
 * @param {ArtboardOptions} options
 * @returns {HTMLElement}
 */
export function buildArtboard({ id, name, isComponent = false, x, y, w, bg, radius = 0, padX = 16, padY = 16, gap = 12, innerHTML = '' }) {
  const ab = document.createElement('article');
  ab.className = 'paper-artboard';
  ab.dataset.nodeId = id || nextId('ab');
  ab.dataset.label = name;
  if (isComponent) ab.dataset.component = 'true';
  ab.style.left = `${x}px`;
  ab.style.top = `${y}px`;
  ab.style.width = `${w}px`;
  ab.style.backgroundColor = bg;
  ab.style.borderRadius = `${radius}px`;
  ab.style.padding = `${padY}px ${padX}px`;
  ab.style.gap = `${gap}px`;
  ab.style.display = 'flex';
  ab.style.flexDirection = 'column';

  const lbl = document.createElement('div');
  lbl.className = 'ab-label';
  lbl.textContent = isComponent ? `◇ ${name}` : name;
  ab.appendChild(lbl);

  const tmp = document.createElement('div');
  tmp.innerHTML = innerHTML.trim();
  while (tmp.firstChild) ab.appendChild(tmp.firstChild);
  return ab;
}

/**
 * Top left for something about `w` × `h` in the middle of the view, stepped aside from anything already exactly there
 *
 * @param {Element} worldEl
 * @param {{ x: number, y: number } | null | undefined} center
 * @param {number} w
 * @param {number} h
 * @returns {{ x: number, y: number }}
 */
export function spotInView(worldEl, center, w, h) {
  const point = center || { x: 300, y: 240 };
  let x = Math.round(point.x - w / 2);
  let y = Math.round(point.y - h / 2);
  const taken = new Set([...worldEl.children].map((el) => {
    const style = /** @type {HTMLElement} */ (el).style;
    return `${parseFloat(style.left)},${parseFloat(style.top)}`;
  }));
  while (taken.has(`${x},${y}`)) { x += 24; y += 24; }
  return { x, y };
}

/**
 * @typedef {{
 *   el: Element,
 *   id: string,
 *   label: string,
 *   depth: number,
 *   isArtboard: boolean,
 *   isComponent: boolean,
 *   isSlot: boolean,
 *   isShader: boolean,
 *   isFlexRow: boolean,
 *   isFlexCol: boolean,
 *   isText: boolean
 * }} NodeTreeEntry
 */

/**
 * @param {Element} el
 * @param {number} [depth]
 * @returns {NodeTreeEntry[]}
 */
function walkNodeTree(el, depth = 0) {
  const out = [];
  for (const child of el.children) {
    if (child.classList.contains('ab-label') || child.classList.contains('comment-pin') || child.tagName === 'CANVAS' || child.tagName === 'BR') continue;
    const node = /** @type {HTMLElement} */ (child);
    if (!node.dataset.label && !child.classList.contains('paper-artboard') && child.children.length === 0) continue;
    if (!node.dataset.nodeId) node.dataset.nodeId = nextId(child.tagName.toLowerCase());
    const cs = getComputedStyle(child);
    out.push({
      el: child,
      id: node.dataset.nodeId || '',
      label: node.dataset.label || child.tagName.toLowerCase(),
      depth,
      isArtboard: child.classList.contains('paper-artboard'),
      isComponent: node.dataset.component === 'true',
      isSlot: node.dataset.slot === 'true',
      isShader: Boolean(node.dataset.shader),
      isFlexRow: cs.display === 'flex' && cs.flexDirection === 'row',
      isFlexCol: cs.display === 'flex' && cs.flexDirection === 'column',
      isText: ['H1', 'H2', 'H3', 'P', 'SPAN', 'STRONG', 'BUTTON'].includes(child.tagName)
    });
    out.push(...walkNodeTree(child, depth + 1));
  }
  return out;
}

/**
 * @param {Element} worldEl
 * @returns {NodeTreeEntry[]}
 */
export function nodeTree(worldEl) {
  return walkNodeTree(worldEl, 0);
}

/**
 * Clones a selected node, gives every layer a fresh id, strips working state,
 * and places the copy beside the source (28px offset for artboards).
 *
 * @param {HTMLElement} source
 * @param {Element} worldEl
 * @returns {HTMLElement}
 */
export function duplicateNodeElement(source, worldEl) {
  const clone = /** @type {HTMLElement} */ (source.cloneNode(true));
  [clone, ...clone.querySelectorAll('.mcp-working')].forEach(unmarkWorking);
  /** @param {HTMLElement} node */
  const reassign = (node) => {
    if (node.dataset?.nodeId) node.dataset.nodeId = nextId('dup');
    for (const ch of node.children) reassign(/** @type {HTMLElement} */ (ch));
  };
  reassign(clone);
  remapCloneIds(clone, source);

  if (clone.classList.contains('paper-artboard')) {
    const left = (parseFloat(source.style.left) || 0) + 28;
    const top = (parseFloat(source.style.top) || 0) + 28;
    clone.style.left = `${Math.round(left)}px`;
    clone.style.top = `${Math.round(top)}px`;
    const lbl = clone.querySelector(':scope > .ab-label');
    if (lbl) lbl.textContent = `${source.dataset.label || 'Frame'} Copy`;
    clone.dataset.label = `${source.dataset.label || 'Frame'} Copy`;
    worldEl.appendChild(clone);
  } else if (source.parentElement) {
    source.parentElement.insertBefore(clone, source.nextSibling);
  }
  return clone;
}

/**
 * Moves a layer earlier/later among its non-label, non-canvas siblings. The
 * snapshot callback runs only when the move will actually happen.
 *
 * @param {HTMLElement} sel
 * @param {string} direction
 * @param {() => void} beforeChange
 * @returns {boolean}
 */
export function reorderNodeElement(sel, direction, beforeChange) {
  const parent = sel.parentElement;
  if (!parent) return false;
  const siblings = [...parent.children].filter((c) => !c.classList.contains('ab-label') && c.tagName !== 'CANVAS');
  const idx = siblings.indexOf(sel);
  if (idx < 0) return false;
  if (direction === 'up' && idx > 0) {
    beforeChange();
    parent.insertBefore(sel, siblings[idx - 1]);
    return true;
  }
  if (direction === 'down' && idx < siblings.length - 1) {
    beforeChange();
    parent.insertBefore(siblings[idx + 1], sel);
    return true;
  }
  return false;
}
