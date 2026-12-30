/**
 * Read-only inspection, search, selection telemetry and font queries for the canvas MCP adapter.
 */

import { INSTANCE, instanceProps, isLayer, recordOverrides } from '../components.js';
import { fillLayers } from '../fills.js';
import { shaderPropsOf } from '../scene.js';
import { GOOGLE_FONTS, GOOGLE_FONT_MAP, SYSTEM_FONTS, finite, isArtboard, layers, wildcardMatch } from './adapter-dom.js';
import { describe, find, list, lookup, pageIdOf, pages, root, subtreeSummary, summaryText } from './adapter-core.js';
import { matchesStyleFilter } from './adapter-styles.js';

/** @typedef {import('./adapter-core.js').AdapterContext} AdapterContext */
/** @typedef {Window & { __paperBridge: { mcpGetSelection(): string, mcpGetTree(): string } }} McpBridgeWindow */

/**
 * Document, page, artboard, component, token and font overview for the open file.
 * @param {AdapterContext} adapter
 * @param {Record<string, any>} [args]
 * @returns {Record<string, any>}
 */
export function getBasicInfo(adapter, args = {}) {
  const { app, document: doc } = adapter;
  const rootEl = root(adapter, args?.pageId);
  const pageId = pageIdOf(adapter, rootEl);
  const page = doc.getPage(pageId);
  const artboards = /** @type {HTMLElement[]} */ (layers(rootEl).filter(isArtboard));
  const nodeCount = rootEl.querySelectorAll('[data-node-id]').length + 1;
  const components = doc.listComponents().map((c) => ({ id: c.id, name: c.name, props: Object.keys(c.props || {}), slots: c.slots }));
  const tokens = doc.tokens.map((t) => ({
    name: t.name, type: t.type, value: t.value, ...(t.description ? { description: t.description } : {})
  }));
  return {
    fileId: args?.fileId || doc.name || app._lastSavedDocName || 'local',
    fileName: doc.name || app._lastSavedDocName || 'Untitled',
    activePageId: app.activePage,
    pageId,
    pageName: page ? page.title : null,
    rootNodeId: pageId,
    url: `paper://open/${encodeURIComponent(doc.name || app._lastSavedDocName || 'Untitled')}?page=${encodeURIComponent(pageId)}`,
    nodeCount,
    artboardCount: artboards.length,
    pages: doc.pages.map((p) => (
      p.divider
        ? { type: 'divider', id: p.id }
        : { type: 'page', id: p.id, name: p.title, title: p.title, icon: p.icon ?? null, isActive: p.id === app.activePage, divider: false }
    )),
    artboards: artboards.map((el) => describe(adapter, el)),
    components,
    ...(components.length ? { guides: ['components/using'] } : {}),
    fontFamilies: [...new Set([rootEl, ...rootEl.querySelectorAll('[data-node-id]')].map((el) => getComputedStyle(el).fontFamily))].slice(0, 12),
    tokens: { items: tokens },
    tokensCount: tokens.length
  };
}

/**
 * Detailed info for one node: parent/child ids, component props, overrides and shader props.
 * @param {AdapterContext} adapter
 * @param {HTMLElement} el
 * @param {string} pageId
 * @returns {Record<string, any>}
 */
function describeNodeDetailed(adapter, el, pageId) {
  const comp = el.matches(INSTANCE) ? adapter.document.getComponent(el.dataset.componentRef) : null;
  if (comp) recordOverrides(adapter.app.scene, adapter.document, el);
  const artboard = /** @type {HTMLElement | null} */ (el.closest('.paper-artboard'));
  const parent = /** @type {HTMLElement | null} */ (el.parentElement?.closest('[data-node-id]'));
  return {
    ...describe(adapter, el),
    pageId,
    parentId: parent?.dataset.nodeId || pageId,
    childIds: layers(el).map((child) => child.dataset.nodeId),
    artboardId: artboard ? artboard.dataset.nodeId || null : pageId,
    ...(comp && { props: { ...comp.props, ...instanceProps(el) }, overrides: adapter.document.getOverrides(el.dataset.nodeId) || {} }),
    ...(el.dataset.shader && { shaderProps: shaderPropsOf(el) })
  };
}

/**
 * Reads several nodes by id, listing missing ids rather than failing.
 * @param {AdapterContext} adapter
 * @param {Record<string, any>} [args]
 * @returns {Record<string, any>}
 */
export function getNodeInfo(adapter, args = {}) {
  /** @type {any[]} */
  const nodes = [];
  /** @type {any[]} */
  const notFound = [];
  for (const id of args.nodeIds) {
    const found = lookup(adapter, String(id ?? '').trim());
    if (!found) { notFound.push(id); continue; }
    nodes.push(describeNodeDetailed(adapter, found.el, found.pageId));
  }
  return { ok: true, nodes, notFound };
}

/**
 * Direct child layers of nodes, or of pages when the id names a page.
 * @param {AdapterContext} adapter
 * @param {Record<string, any>} [args]
 * @returns {Record<string, any>}
 */
export function getChildren(adapter, args = {}) {
  /** @type {any[]} */
  const parents = [];
  /** @type {any[]} */
  const notFound = [];
  for (const id of args.nodeIds) {
    const key = String(id ?? '').trim();
    const page = adapter.document.getPage(key);
    if (page && !page.divider) {
      const rootEl = root(adapter, page.id);
      parents.push({ nodeId: page.id, pageId: page.id, children: list(adapter, rootEl, 1) });
      continue;
    }
    const found = lookup(adapter, key);
    if (!found) { notFound.push(id); continue; }
    parents.push({ nodeId: found.el.dataset.nodeId, pageId: found.pageId, children: list(adapter, found.el, 1) });
  }
  if (!parents.length && notFound.length) throw new Error(`Node not found: ${notFound.join(', ')}`);
  return { ok: true, parents, notFound };
}

/**
 * Text tree summaries for nodes or pages, bounded by depth.
 * @param {AdapterContext} adapter
 * @param {Record<string, any>} [args]
 * @returns {Record<string, any>}
 */
export function getTreeSummary(adapter, args = {}) {
  const { nodeIds, depth } = args;
  const limitDepth = finite(depth) ? Math.max(0, Math.min(10, Number(depth))) : 3;
  /** @type {any[]} */
  const summaries = [];
  /** @type {any[]} */
  const notFound = [];
  for (const id of nodeIds.slice(0, 20)) {
    const key = String(id ?? '').trim();
    const page = adapter.document.getPage(key);
    if (page && !page.divider) {
      const rootEl = root(adapter, page.id);
      const children = layers(rootEl).map((child) => subtreeSummary(adapter, child, limitDepth, 1));
      const summary = [`${page.title} (${page.id})`, ...layers(rootEl).map((child) => summaryText(adapter, child, 1, limitDepth))].join('\n');
      summaries.push({ nodeId: page.id, id: page.id, name: page.title, type: 'page', pageId: page.id, summary, depth: limitDepth, children });
      continue;
    }
    const found = lookup(adapter, key);
    if (!found) { notFound.push(id); continue; }
    const tree = subtreeSummary(adapter, found.el, limitDepth, 0);
    summaries.push({ ...tree, pageId: found.pageId, depth: limitDepth });
  }
  if (!summaries.length && notFound.length) throw new Error(`Node not found: ${notFound.join(', ')}`);
  return { ok: true, summaries, notFound };
}

/**
 * Ancestor breadcrumb for search results, e.g. `Page 1 › Card › Button`.
 * @param {AdapterContext} adapter
 * @param {HTMLElement} el
 * @param {string} pageId
 * @returns {string | undefined}
 */
function location(adapter, el, pageId) {
  const page = adapter.document.getPage(pageId);
  const parts = [];
  if (page) parts.push(page.title);
  /** @type {any[]} */
  const ancestors = [];
  for (let parent = /** @type {HTMLElement | null} */ (el.parentElement?.closest('[data-node-id]')); parent; parent = /** @type {HTMLElement | null} */ (parent.parentElement?.closest('[data-node-id]'))) {
    if (isArtboard(parent) || parent.dataset.label || parent.matches(INSTANCE)) ancestors.unshift(parent.dataset.label || parent.dataset.componentRef || parent.dataset.nodeId);
  }
  parts.push(...ancestors);
  return parts.length ? parts.join(' › ') : undefined;
}

/**
 * Searches layers by name wildcard, text, component and style filters.
 * @param {AdapterContext} adapter
 * @param {Record<string, any>} [args]
 * @returns {Record<string, any>}
 */
export function findNodes(adapter, args = {}) {
  const { name, textValue, filters, componentId, nodeId, pageId } = args;

  /** @type {Array<{ pageId: string, els: any[] }>} */
  let scopes = [];
  if (nodeId) {
    const page = adapter.document.getPage(nodeId);
    if (page && !page.divider) {
      scopes = [{ pageId: page.id, els: [...root(adapter, page.id).querySelectorAll('[data-node-id]')] }];
    } else {
      const found = find(adapter, nodeId);
      scopes = [{ pageId: found.pageId, els: [found.el, ...found.el.querySelectorAll('[data-node-id]')] }];
    }
  } else if (pageId) {
    const rootEl = root(adapter, pageId);
    scopes = [{ pageId: pageIdOf(adapter, rootEl), els: [...rootEl.querySelectorAll('[data-node-id]')] }];
  } else {
    scopes = pages(adapter).map((pid) => ({ pageId: pid, els: [...root(adapter, pid).querySelectorAll('[data-node-id]')] }));
  }

  /** @type {any[]} */
  const matches = [];
  for (const scope of scopes) {
    for (const el of scope.els) {
      if (!isLayer(el)) continue;
      const desc = /** @type {Record<string, any>} */ ({ ...describe(adapter, el), pageId: scope.pageId });
      if (name && !wildcardMatch(name, desc.name)) continue;
      if (textValue && (!desc.textContent || !wildcardMatch(textValue, desc.textContent))) continue;
      if (componentId) {
        const ref = el.dataset.componentRef || '';
        const comp = ref ? adapter.document.getComponent(ref) : null;
        if (ref !== componentId && comp?.id !== componentId && comp?.name !== componentId) continue;
      }
      const filterHits = Array.isArray(filters) ? filters.filter((f) => matchesStyleFilter(adapter, el, f)) : [];
      if (Array.isArray(filters) && filters.length && filterHits.length !== filters.length) continue;
      const matched = [];
      if (textValue !== undefined) matched.push({ textValue });
      if (componentId !== undefined) matched.push({ componentId });
      for (const f of filterHits) matched.push({ styleName: f.styleName, styleValue: f.styleValue });
      const board = /** @type {HTMLElement | null} */ (el.closest('.paper-artboard'));
      matches.push({
        ...desc,
        matched,
        parentId: el.parentElement?.closest('[data-node-id]')?.dataset.nodeId || scope.pageId,
        artboardId: board ? board.dataset.nodeId || null : scope.pageId,
        location: location(adapter, el, scope.pageId)
      });
    }
  }
  const total = matches.length;
  const max = 200;
  const nodes = matches.slice(0, max);
  let instanceCount;
  if (componentId !== undefined) {
    instanceCount = matches.filter((m) => m.componentId || m.type === 'component-instance').length;
  }
  let byArtboard;
  if (total > nodes.length) {
    const counts = new Map();
    for (const m of matches) {
      const key = m.artboardId ?? null;
      const entry = counts.get(key) || { artboardId: key, name: null, count: 0 };
      entry.count += 1;
      counts.set(key, entry);
    }
    byArtboard = [...counts.values()].sort((a, b) => b.count - a.count).slice(0, 20);
  }
  return {
    ok: true,
    count: nodes.length,
    total,
    ...(instanceCount !== undefined && { instanceCount }),
    ...(byArtboard && byArtboard.length > 1 && { byArtboard }),
    nodes,
    ...(total > nodes.length && {
      truncated: true,
      truncatedMessage: `Showing the first ${nodes.length} of ${total} matches. Narrow with nodeId, pageId, or more specific filters.`
    }),
    matches: nodes
  };
}

/**
 * The current selection plus the bridge's selection telemetry.
 * @param {AdapterContext} adapter
 * @returns {Record<string, any>}
 */
export function getSelection(adapter) {
  const { app } = adapter;
  const multiSelected = /** @type {HTMLElement[]} */ (app.tools.multiSelected);
  const selectedEl = /** @type {HTMLElement | null} */ (app.scene.selectedEl);
  const many = multiSelected.filter((el) => el.isConnected);
  const selected = many.length ? many : /** @type {HTMLElement[]} */ ([selectedEl].filter((el) => el?.isConnected));
  const selectedNodes = selected.map((el) => {
    const info = { ...describe(adapter, el), pageId: app.activePage };
    const artboard = /** @type {HTMLElement | null} */ (el.closest('.paper-artboard'));
    return { ...info, artboardId: artboard ? artboard.dataset.nodeId || null : null, artboardName: artboard?.dataset.label || null };
  });
  const telemetry = mcpGetSelection();
  return { ...telemetry, selection: selectedNodes, selectedNodes, count: selectedNodes.length };
}

/**
 * Raw selection telemetry from the native bridge.
 * @returns {any}
 */
export function mcpGetSelection() {
  return JSON.parse(/** @type {McpBridgeWindow} */ (/** @type {unknown} */ (window)).__paperBridge.mcpGetSelection());
}

/**
 * Raw page tree telemetry from the native bridge.
 * @returns {any}
 */
export function mcpGetTree() {
  return JSON.parse(/** @type {McpBridgeWindow} */ (/** @type {unknown} */ (window)).__paperBridge.mcpGetTree());
}

/**
 * Pencil hover telemetry from the native bridge.
 * @returns {any}
 */
export function getPencilTelemetry() {
  return mcpGetSelection().pencilHover;
}

/**
 * Returns a layer's image fill or `<img>` source, optionally including base64 data.
 * @param {AdapterContext} adapter
 * @param {Record<string, any>} args
 * @returns {Record<string, any>}
 */
export function getFillImage(adapter, args) {
  const { nodeId, includeData = true } = args;
  const { el } = find(adapter, nodeId);
  const layer = fillLayers(getComputedStyle(el).backgroundImage).find((fill) => /^url\(/.test(fill));
  const src = el.tagName === 'IMG' ? el.getAttribute('src') : layer?.match(/^url\(["']?(.*?)["']?\)$/)?.[1];
  if (!src) return { ok: true, nodeId, image: null };
  const embedded = src.startsWith('data:');
  /** @type {string | null} */
  let mimeType = null;
  /** @type {string | null} */
  let data = null;
  if (embedded) {
    const match = src.match(/^data:([^;,]+);base64,(.+)$/i);
    if (match) {
      mimeType = match[1];
      data = match[2];
    } else {
      mimeType = src.slice(5).split(/[;,]/)[0] || 'image/png';
    }
  }
  return {
    ok: true,
    nodeId,
    image: {
      embedded,
      ...(mimeType ? { mimeType } : {}),
      ...(data && includeData ? { data } : {}),
      ...(embedded ? { bytes: Math.round((data?.length || src.length) * 0.75) } : {}),
      ...((!embedded || includeData) ? { src } : {})
    }
  };
}

/**
 * Reports which requested font families are available locally or through Google Fonts.
 * @param {AdapterContext} adapter
 * @param {Record<string, any>} [args]
 * @returns {Record<string, any>}
 */
export function getFontFamilyInfo(adapter, args = {}) {
  const ctx = /** @type {CanvasRenderingContext2D} */ (document.createElement('canvas').getContext('2d'));
  /** @param {string} stack */
  const width = (stack) => { ctx.font = `72px ${stack}`; return ctx.measureText('mmmmwwwwlli0O&Qg').width; };
  /** @param {string} name */
  const hasLocal = (name) => ['monospace', 'serif'].some((base) => width(`${JSON.stringify(name)}, ${base}`) !== width(base));
  const names = /** @type {any[]} */ (args.familyNames).map((n) => String(n || '').trim().replace(/["\\]/g, '')).filter(Boolean);
  // Google Fonts need the network. The native app is offline over paper-app://, so a Google-only family is not available there.
  const protocol = typeof window !== 'undefined' && window.location ? window.location.protocol : '';
  const offlineHost = adapter.app?.isNativeHost || protocol === 'paper-app:' || protocol === 'file:';
  const online = !offlineHost && (typeof navigator === 'undefined' || navigator.onLine !== false);
  const weights = [300, 400, 500, 600, 700];
  const styles = ['normal', 'italic'];
  /** @type {string[]} */
  const errors = [];
  /** @type {string[]} */
  const note = [];
  const families = names.map((family) => {
    const local = hasLocal(family);
    const google = GOOGLE_FONT_MAP.get(family.toLowerCase()) || null;
    const canUseGoogle = Boolean(google) && online;
    const available = local || canUseGoogle;
    if (!available) errors.push(`Font family "${family}" is not available on this ${offlineHost ? 'offline iPad' : 'device'}.`);
    else if (local && google) note.push(`"${family}" is available locally.`);
    return {
      family: google || family,
      familyName: google || family,
      available,
      source: local ? 'system' : canUseGoogle ? 'google-fonts' : 'unavailable',
      weights: available ? weights : [],
      styles: available ? styles : []
    };
  });
  const wanted = names[0] || '';
  const availableSystem = SYSTEM_FONTS.filter(hasLocal);
  /** @type {Record<string, any>} */
  const fontsPerFamily = {};
  for (const item of families) {
    fontsPerFamily[item.family] = {
      family: item.family,
      available: item.available,
      source: item.source,
      groups: item.available ? [{ family: item.family, weights: item.weights, styles: item.styles }] : []
    };
  }
  return {
    ok: true,
    ...(wanted && { requested: wanted, available: families[0]?.available ?? false }),
    families,
    ...(Object.keys(fontsPerFamily).length && { fontsPerFamily }),
    ...(note.length && { note: note.join('\n') }),
    ...(errors.length && { errors }),
    fontFamilies: [...new Set([...availableSystem, ...(online ? GOOGLE_FONTS : [])])],
    systemFonts: availableSystem,
    googleFonts: online ? GOOGLE_FONTS : [],
    offline: offlineHost,
    projectFonts: { sans: 'var(--font-sans)', serif: 'var(--font-serif)', mono: 'var(--font-mono)' }
  };
}
