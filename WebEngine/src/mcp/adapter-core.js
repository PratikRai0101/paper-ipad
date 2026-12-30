/**
 * Shared adapter primitives: off-screen page hosts, node lookup, geometry and layer descriptions.
 *
 * Every adapter submodule receives the McpAdapter instance as an {@link AdapterContext} instead of importing the
 * coordinator back, so the module graph stays acyclic:
 * `adapter-core` <- `adapter-styles` <- `adapter-read`, etc.
 */

import { INSTANCE, ensureIds, nodeSelector } from '../components.js';
import { INLINE_TEXT_TAGS, MAX_LISTED, isArtboard, layers } from './adapter-dom.js';

/**
 * The slice of McpAdapter shared across the MCP adapter submodules.
 * @typedef {Object} AdapterContext
 * @property {any} app
 * @property {import('../document.js').PaperDocument} document
 * @property {Map<string, { el: HTMLElement, dirty: boolean }>} hosts
 * @property {string} tool
 * @property {boolean} slotMarkers
 * @property {Array<{ id: string, props: Record<string, any> }>} redraws
 */

/**
 * The element holding a page's artboards. Off-screen pages are opened in a hidden host for the duration of a call.
 * @param {AdapterContext} adapter
 * @param {string | null} [pageId]
 * @returns {HTMLElement}
 */
export function root(adapter, pageId) {
  const { app } = adapter;
  const id = pageId == null || pageId === '' ? app.activePage : String(pageId);
  if (id === app.activePage) return app.worldEl;
  const hosted = adapter.hosts.get(id);
  if (hosted) return hosted.el;
  const page = adapter.document.getPage(id);
  if (!page) throw new Error(`Page not found: ${id}. Pages: ${adapter.document.pages.filter((p) => !p.divider).map((p) => p.id).join(', ')}`);
  if (page.divider) throw new Error(`"${page.title}" is a divider, not a page.`);
  const el = document.createElement('div');
  el.className = 'canvas-world mcp-page';
  el.innerHTML = app.pageHtml(id);
  app.stageEl.appendChild(el);
  adapter.hosts.set(id, { el, dirty: ensureIds(el) });
  return el;
}

/**
 * The page a live or hosted node belongs to.
 * @param {AdapterContext} adapter
 * @param {Node} el
 * @returns {string}
 */
export function pageIdOf(adapter, el) {
  for (const [id, host] of adapter.hosts) if (host.el.contains(el)) return id;
  return adapter.app.activePage;
}

/**
 * Marks the off-screen host holding `el` as changed.
 * @param {AdapterContext} adapter
 * @param {Node} el
 */
export function touch(adapter, el) {
  const host = adapter.hosts.get(pageIdOf(adapter, el));
  if (host) host.dirty = true;
}

/**
 * Removes every hidden page host, saving the markup of dirty hosts first when the call succeeded.
 * @param {AdapterContext} adapter
 * @param {boolean} keep
 */
export function closePages(adapter, keep) {
  for (const [id, host] of adapter.hosts) {
    if (keep && host.dirty) adapter.app.pageSnapshots[id] = host.el.innerHTML;
    host.el.remove();
  }
  adapter.hosts.clear();
  adapter.app.shaderEngine.pruneDisconnected();
}

/**
 * Ids of the document's real pages, without dividers.
 * @param {AdapterContext} adapter
 * @returns {string[]}
 */
export function pages(adapter) {
  return adapter.document.pages.filter((p) => !p.divider).map((p) => p.id);
}

/**
 * Finds a node on the active page or on any other page, opening a hidden host when needed.
 * @param {AdapterContext} adapter
 * @param {string} nodeId
 * @returns {{ el: HTMLElement, pageId: string } | null}
 */
export function lookup(adapter, nodeId) {
  const selector = nodeSelector(nodeId);
  const here = /** @type {HTMLElement | null} */ (adapter.app.worldEl.querySelector(selector));
  if (here) return { el: here, pageId: adapter.app.activePage };
  for (const id of pages(adapter)) {
    if (id === adapter.app.activePage || (!adapter.hosts.has(id) && !adapter.app.pageHtml(id).includes(`data-node-id="${nodeId}"`))) continue;
    const el = /** @type {HTMLElement | null} */ (root(adapter, id).querySelector(selector));
    if (el) return { el, pageId: id };
  }
  return null;
}

/**
 * Like {@link lookup}, but throws when the node doesn't exist.
 * @param {AdapterContext} adapter
 * @param {unknown} nodeId
 * @returns {{ el: HTMLElement, pageId: string }}
 */
export function find(adapter, nodeId) {
  const id = String(nodeId ?? '').trim();
  const found = lookup(adapter, id);
  if (!found) throw new Error(`Node not found: ${id}`);
  return found;
}

/**
 * A layer's position and size, relative to its parent layer and to the page.
 * @param {AdapterContext} adapter
 * @param {HTMLElement} el
 * @returns {{ x: number, y: number, worldX: number, worldY: number, width: number, height: number }}
 */
export function rect(adapter, el) {
  const rootEl = /** @type {HTMLElement} */ (el.closest('.canvas-world'));
  const scale = rootEl === adapter.app.worldEl ? adapter.app.camera.scale : 1;
  const r = el.getBoundingClientRect();
  const base = rootEl.getBoundingClientRect();
  const worldX = Math.round((r.left - base.left) / scale);
  const worldY = Math.round((r.top - base.top) / scale);
  const parent = el.parentElement?.closest('[data-node-id]');
  let x = worldX;
  let y = worldY;
  if (parent && rootEl.contains(parent)) {
    const pr = parent.getBoundingClientRect();
    x = Math.round((r.left - pr.left) / scale);
    y = Math.round((r.top - pr.top) / scale);
  }
  return { x, y, worldX, worldY, width: Math.round(r.width / scale), height: Math.round(r.height / scale) };
}

/**
 * @param {HTMLElement} el
 * @returns {boolean}
 */
export function isVisible(el) {
  const cs = getComputedStyle(el);
  return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) !== 0;
}

/**
 * The MCP layer type of an element.
 * @param {HTMLElement} el
 * @returns {'slot' | 'component-instance' | 'artboard' | 'shader' | 'image' | 'svg' | 'text' | 'frame'}
 */
export function layerType(el) {
  if (el.dataset.slot) return 'slot';
  if (el.matches(INSTANCE)) return 'component-instance';
  if (isArtboard(el)) return 'artboard';
  if (el.dataset.shader) return 'shader';
  const tag = el.tagName.toLowerCase();
  if (tag === 'img' || tag === 'svg') return tag === 'img' ? 'image' : 'svg';
  return !layers(el).length && el.textContent.trim() ? 'text' : 'frame';
}

/**
 * @param {AdapterContext} adapter
 * @param {HTMLElement} el
 * @returns {string | null}
 */
export function artboardId(adapter, el) {
  const board = /** @type {HTMLElement | null} */ (el.closest('.paper-artboard'));
  return board ? board.dataset.nodeId || null : (el.closest('.canvas-world') ? pageIdOf(adapter, el) : null);
}

/**
 * Display name for a layer when it has no authored label.
 * @param {HTMLElement} el
 * @param {string} type
 * @param {{ name: string } | null} [comp]
 * @returns {string}
 */
export function componentName(el, type, comp = null) {
  if (comp) return comp.name;
  if (el.dataset.shader) return el.dataset.shader;
  return {
    artboard: 'Frame',
    text: 'Text',
    image: 'Image',
    svg: 'SVG',
    shader: 'Shader',
    'component-instance': 'Instance',
    slot: 'Slot'
  }[type] || 'Frame';
}

/**
 * The MCP description of one layer: ids, type, component, text, geometry and visibility.
 * @param {AdapterContext} adapter
 * @param {HTMLElement} el
 * @returns {Record<string, any>}
 */
export function describe(adapter, el) {
  const kids = el.tagName.toLowerCase() === 'svg' ? [] : layers(el);
  const comp = el.matches(INSTANCE) ? adapter.document.getComponent(el.dataset.componentRef) : null;
  const directText = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim();
  const contentChildren = [...el.children].filter((child) => !child.matches('.ab-label, .comment-pin, canvas, style, [data-shader-chip]'));
  const mixedInlineText = kids.length > 0 && Boolean(directText) && contentChildren.length > 0
    && contentChildren.every((child) => INLINE_TEXT_TAGS.has(child.tagName.toLowerCase()));
  const fullText = kids.length
    ? (mixedInlineText ? el.textContent.replace(/\s+/g, ' ').trim() : '')
    : directText;
  const type = layerType(el);
  return {
    nodeId: el.dataset.nodeId,
    id: el.dataset.nodeId,
    name: el.dataset.label || el.tagName.toLowerCase(),
    type,
    component: componentName(el, type, comp),
    tag: el.tagName.toLowerCase(),
    isVisible: isVisible(el),
    ...(fullText && { text: fullText.slice(0, 200), textContent: fullText }),
    ...rect(adapter, el),
    ...(el.dataset.shader && { shader: el.dataset.shader }),
    ...(comp && { componentId: comp.id }),
    ...(el.dataset.slot && { slot: el.dataset.slot }),
    artboardId: artboardId(adapter, el),
    childCount: kids.length
  };
}

/**
 * Lists the layers below a root with their depth, capped at MAX_LISTED.
 * @param {AdapterContext} adapter
 * @param {HTMLElement} rootEl
 * @param {number} [maxDepth]
 * @returns {Array<Record<string, any>>}
 */
export function list(adapter, rootEl, maxDepth = Infinity) {
  /** @type {Array<Record<string, any>>} */
  const out = [];
  /** @param {HTMLElement} el @param {number} depth */
  const walk = (el, depth) => {
    for (const child of layers(el)) {
      if (out.length >= MAX_LISTED) return;
      out.push({ depth, ...describe(adapter, child) });
      if (depth + 1 < maxDepth && child.tagName.toLowerCase() !== 'svg') walk(child, depth + 1);
    }
  };
  walk(rootEl, 0);
  return out;
}

/**
 * One indented text line per layer, bounded by maxDepth.
 * @param {AdapterContext} adapter
 * @param {HTMLElement} el
 * @param {number} depth
 * @param {number} maxDepth
 * @returns {string}
 */
export function summaryText(adapter, el, depth, maxDepth) {
  const info = describe(adapter, el);
  const kids = el.tagName.toLowerCase() === 'svg' ? [] : layers(el);
  const pad = '  '.repeat(depth);
  const tag = info.tag ? ` <${info.tag}>` : '';
  const dimensions = `${info.width ?? '?'}×${info.height ?? '?'}`;
  const text = info.textContent
    ? ` "${String(info.textContent).slice(0, 60).replace(/\n/g, '\\n')}${String(info.textContent).length > 60 ? '...' : ''}"`
    : '';
  const hidden = info.isVisible === false ? ' [hidden]' : '';
  const line = `${pad}${info.component || 'Frame'}${tag} "${info.name}" (${info.nodeId}) ${dimensions}${text}${hidden}`;
  if (depth >= maxDepth) return kids.length ? `${line}\n${pad}  ... ${kids.length} children` : line;
  if (!kids.length) return line;
  return [line, ...kids.map((child) => summaryText(adapter, child, depth + 1, maxDepth))].join('\n');
}

/**
 * A tree summary of a layer with its description, text summary and bounded children.
 * @param {AdapterContext} adapter
 * @param {HTMLElement} el
 * @param {number} [maxDepth]
 * @param {number} [depth]
 * @returns {Record<string, any>}
 */
export function subtreeSummary(adapter, el, maxDepth = 3, depth = 0) {
  const info = describe(adapter, el);
  const kids = el.tagName.toLowerCase() === 'svg' ? [] : layers(el);
  const summary = summaryText(adapter, el, 0, Math.max(0, maxDepth - depth));
  if (depth >= maxDepth) return { ...info, summary, ...(kids.length && { truncatedChildrenCount: kids.length }) };
  return { ...info, summary, children: kids.map((child) => subtreeSummary(adapter, child, maxDepth, depth + 1)) };
}
