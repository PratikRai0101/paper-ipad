/**
 * What the MCP tools do on the real canvas. createMcpDispatcher() checks arguments and calls the hooks below. callTool() makes
 * each call one undo step, or no change at all when it fails. Hooks throw an Error to explain what went wrong.
 * Tools reach every page: pages that aren't on screen are opened in a hidden host for the length of one call.
 */
import {
  INSTANCE, asArtboard, copyLayer, drawInstance, ensureIds, instanceProps, isLayer, layerToJsx, nodeSelector, ownProps, recordOverrides,
  redrawInstance, safeFragment, shaderSettings, slotIsCustom, writeShaderDataset
} from './components.js';
import { camel, cssColor, serializeCode, styleDeclarations } from './codegen.js';
import { exportScale, layerToSvg, rasterize } from './exporter.js';
import { fillLayers } from './fills.js';
import { jsxToSafeHtml } from './jsx-parser.js';
import { createMcpDispatcher } from './mcp-registry.js';
import { applyStyles, cssProperty, detachToken, invalidStyles, unmarkWorking } from './scene.js';

const READ_ONLY = new Set([
  'get_basic_info', 'get_node_info', 'get_children', 'get_tree_summary', 'find_nodes', 'get_selection', 'get_computed_styles', 'get_fill_image',
  'get_font_family_info', 'get_jsx_component', 'export_jsx_component', 'get_jsx', 'export_jsx', 'get_tokens', 'list_comment_threads',
  'get_comment_thread', 'list_comment_thread_authors', 'get_guide', 'finish_working_on_nodes', 'paper_get_tree', 'paper_get_selection', 'list_resources'
]);
const PAGE_TOOLS = new Set(['create_page', 'update_pages', 'arrange_pages']);
const TOKEN_TOOLS = new Set(['create_tokens', 'set_tokens']);
const TOKEN_PROPERTY = {
  color: 'color', radius: 'border-radius', borderRadius: 'border-radius', spacing: 'padding', space: 'padding', fontSize: 'font-size', letterSpacing: 'letter-spacing',
  lineHeight: 'line-height', fontWeight: 'font-weight', fontFamily: 'font-family', shadow: 'box-shadow', boxShadow: 'box-shadow', opacity: 'opacity'
};
const TEXT_EXPORTS = { html: ['html', 'text/html'], jsx: ['jsx', 'text/jsx'], tailwind: ['jsx', 'text/jsx'], css: ['css', 'text/css'], svg: ['svg', 'image/svg+xml'] };
const MAX_LISTED = 600;

/** CSS variables the app draws itself with. A project's tokens may not replace them. */
export const isAppVariable = (cssVar) => /^--(?:(?:c|paper)-|font-(?:sans|display|serif|mono)$)/.test(cssVar);

export function tokenProblem({ name, cssVar, type, value }) {
  if (isAppVariable(cssVar)) return `"${cssVar}" is a variable the app itself uses. Choose another cssVar.`;
  const property = TOKEN_PROPERTY[type];
  if (/[;{}<>]/.test(value) || (property && !CSS.supports(property, value))) return `"${value}" isn't a valid ${type} value for "${name}".`;
  return null;
}

const errorResult = (message) => ({ content: [{ type: 'text', text: message }], isError: true });
const finite = (value) => value != null && value !== '' && Number.isFinite(Number(value));
const px = (value) => `${Math.round(Number(value) * 100) / 100}px`;
const isArtboard = (el) => el.classList.contains('paper-artboard');
const layers = (el) => [...el.children].filter(isLayer);
const fileName = (text) => String(text || 'layer').replace(/[^\w .-]+/g, '-').trim().slice(0, 60) || 'layer';

export class McpAdapter {
  constructor(app) {
    this.app = app;
    this.slotMarkers = true; // Lets a redrawn instance keep what was put in its slots
    this.hosts = new Map(); // Page id -> hidden copy, only while a call runs
    this.tool = '';
    this.dispatcher = createMcpDispatcher(this);
  }

  get document() { return this.app.document; }

  /* ─────────────────────────── running a call ─────────────────────────── */

  /** Returns an MCP result, or a Promise of one for exports that draw an image. */
  callTool(sessionId, name, rawArgs) {
    let args = rawArgs ?? {};
    if (typeof args === 'string') {
      try { args = args.trim() ? JSON.parse(args) : {}; } catch { return errorResult('Arguments are not valid JSON.'); }
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) return errorResult('Arguments must be a JSON object.');
    if (name === 'export' || name === 'get_screenshot') return this.#runExport(name, args);
    const { app } = this;
    const edits = !READ_ONLY.has(name);
    if (edits) {
      const blocked = app.agentEditBlocker();
      if (blocked) return errorResult(blocked);
    }
    app.syncDocument();
    ensureIds(app.worldEl);
    const step = edits ? app.scene.makeStep() : null;
    const started = performance.now();
    this.tool = name;
    let result;
    try {
      const prepared = edits ? this.#prepare(name, args) : args;
      result = this.dispatcher.callTool(sessionId, name, prepared);
      if (edits && !result.isError) {
        if (TOKEN_TOOLS.has(name)) this.#applyTokens();
        if (PAGE_TOOLS.has(name)) this.#applyPages(step);
      }
    } catch (err) {
      result = errorResult(err?.message || String(err));
    }
    this.#closePages(!result.isError);
    if (edits) {
      if (result.isError) app.scene.revertTo(step);
      else if (app.document.activePageId === app.activePage) this.#finishEdit(name, step, performance.now() - started);
      else app.switchPage(app.document.activePageId); // Undo doesn't cross pages, so there is no step to keep
    }
    this.refreshWorkingMarks();
    return result;
  }

  #finishEdit(name, step, ms) {
    const { app } = this;
    app.scene.pushStep(step);
    app.scene.rehydrateCanvases();
    const selected = app.scene.selectedEl;
    if (selected && !selected.isConnected) {
      app.scene.select(selected.dataset.nodeId ? app.worldEl.querySelector(nodeSelector(selected.dataset.nodeId)) : null);
    }
    app.syncCommentPins();
    app.showAgentTrace([`✓ mcp.${name} · ${ms.toFixed(1)}ms`, '✓ canvas updated live']);
    app.onSceneMutated();
  }

  removeSession(sessionId) {
    this.dispatcher.removeSession(sessionId);
    this.refreshWorkingMarks();
  }

  /** Outlines the layers agents say they are working on */
  refreshWorkingMarks() {
    const ids = this.dispatcher.getWorkingNodes();
    const marked = new Set(ids.map((id) => this.app.worldEl.querySelector(nodeSelector(id))).filter(Boolean));
    this.app.worldEl.querySelectorAll('.mcp-working').forEach((el) => { if (!marked.has(el)) unmarkWorking(el); });
    marked.forEach((el) => { if (!el.classList.contains('mcp-working')) el.classList.add('mcp-working'); });
  }

  /** What has to happen before the dispatcher touches the document. Returns the arguments to use. */
  #prepare(name, args) {
    const doc = this.document;
    if (name === 'reset_overrides') {
      const nodeId = [args.nodeId, args.instanceId].find((id) => typeof id === 'string' && id.trim());
      if (!nodeId) throw new Error('reset_overrides requires nodeId or instanceId.');
      const instance = this.#find(nodeId).el.closest(INSTANCE);
      if (!instance) throw new Error(`${nodeId} is not part of a component instance.`);
      recordOverrides(this.app.scene, doc, instance);
    }
    if (name === 'write_jsx_component') {
      const comp = doc.getComponent(args.id || args.componentId || args.name || args.jsx?.match(/(?:function|const|let|var)\s+([A-Z][\w$]*)/)?.[1]);
      this.redraws = comp ? this.#collectInstances() : [];
    }
    if (name === 'create_page') {
      if (args.divider && args.activate) throw new Error('A divider has no canvas, so it can\'t be the active page.');
      return { ...args, html: this.#pageHtml(args.html), background: this.#pageColor(args.background) };
    }
    if (name === 'update_pages') {
      const key = Array.isArray(args.updates) ? 'updates' : 'pages';
      return !Array.isArray(args[key]) ? args : {
        ...args,
        [key]: args[key].map((update) => {
          if (!update || typeof update !== 'object') return update;
          const page = doc.getPage(update.id ?? update.pageId);
          if (update.divider && page && !page.divider && (page.id === doc.activePageId || page.html.trim())) {
            throw new Error(`"${page.title}" is ${page.id === doc.activePageId ? 'the active page' : 'not empty'}, so it can't become a divider.`);
          }
          return { ...update, ...('html' in update && { html: this.#pageHtml(update.html) }), ...('background' in update && { background: this.#pageColor(update.background) }) };
        })
      };
    }
    return args;
  }

  #pageColor(value) {
    if (value == null || value === '') return null;
    const hex = CSS.supports('color', String(value)) && cssColor(this.#computedColor(value));
    if (!hex) throw new Error(`"${value}" is not a color a page can use.`);
    return hex.slice(0, 7).toUpperCase();
  }

  #computedColor(value) {
    const probe = document.createElement('i');
    probe.style.color = value;
    this.app.stageEl.appendChild(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }

  /** Pages hold artboards, so anything else an agent writes gets one around it */
  #pageHtml(html) {
    if (!html || !String(html).trim()) return '';
    const fragment = this.#fragment(jsxToSafeHtml(html, { components: this.document.listComponents(), slotMarkers: true }));
    const host = document.createElement('div');
    host.appendChild(this.#newArtboard(host, { name: 'Artboard' }, fragment));
    return host.innerHTML;
  }

  #applyTokens() {
    const { app, document: doc } = this;
    const before = new Map(app.scene.tokens.map((t) => [t.cssVar, t]));
    for (const token of doc.tokens) {
      const old = before.get(token.cssVar);
      const problem = old?.value === token.value && old.type === token.type ? null : tokenProblem(token);
      if (problem) throw new Error(`Nothing was changed. ${problem}`);
    }
    this.replaceTokens(doc.tokens);
  }

  /** Puts a changed token list in place. Whatever used a removed token, on any page or in a component, keeps the value it had. */
  replaceTokens(tokens) {
    const { app, document: doc } = this;
    for (const token of app.scene.replaceTokens(tokens)) {
      for (const [id, html] of Object.entries(app.pageSnapshots)) if (id !== app.activePage) app.pageSnapshots[id] = detachToken(html, token);
      for (const comp of doc.components.values()) comp.jsx = detachToken(comp.jsx, token);
    }
    app.renderThemeTokens();
  }

  #applyPages(step) {
    const { app, document: doc } = this;
    for (const page of doc.pages) {
      const before = step.state.pages.find((p) => p.id === page.id);
      const active = page.id === app.activePage;
      if (page.background) app.pageColors[page.id] = page.background;
      else delete app.pageColors[page.id];
      if (!before || before.html !== page.html) {
        app.pageSnapshots[page.id] = page.html;
        if (active) app.worldEl.innerHTML = page.html;
      }
    }
    app.pagesChanged();
  }

  /* ─────────────────────────── pages and layers ─────────────────────────── */

  /** The element holding a page's artboards */
  #root(pageId) {
    const { app } = this;
    const id = pageId == null || pageId === '' ? app.activePage : String(pageId);
    if (id === app.activePage) return app.worldEl;
    if (this.hosts.has(id)) return this.hosts.get(id).el;
    const page = this.document.getPage(id);
    if (!page) throw new Error(`Page not found: ${id}. Pages: ${this.document.pages.filter((p) => !p.divider).map((p) => p.id).join(', ')}`);
    if (page.divider) throw new Error(`"${page.title}" is a divider, not a page.`);
    const el = document.createElement('div');
    el.className = 'canvas-world mcp-page';
    el.innerHTML = app.pageHtml(id);
    app.stageEl.appendChild(el);
    this.hosts.set(id, { el, dirty: ensureIds(el) });
    return el;
  }

  #pageIdOf(el) {
    for (const [id, host] of this.hosts) if (host.el.contains(el)) return id;
    return this.app.activePage;
  }

  #touch(el) {
    const host = this.hosts.get(this.#pageIdOf(el));
    if (host) host.dirty = true;
  }

  #closePages(keep) {
    for (const [id, host] of this.hosts) {
      if (keep && host.dirty) this.app.pageSnapshots[id] = host.el.innerHTML;
      host.el.remove();
    }
    this.hosts.clear();
    this.app.shaderEngine.pruneDisconnected();
  }

  #pages() {
    return this.document.pages.filter((p) => !p.divider).map((p) => p.id);
  }

  #lookup(nodeId) {
    const selector = nodeSelector(nodeId);
    const here = this.app.worldEl.querySelector(selector);
    if (here) return { el: here, pageId: this.app.activePage };
    for (const id of this.#pages()) {
      if (id === this.app.activePage || (!this.hosts.has(id) && !this.app.pageHtml(id).includes(`data-node-id="${nodeId}"`))) continue;
      const el = this.#root(id).querySelector(selector);
      if (el) return { el, pageId: id };
    }
    return null;
  }

  #find(nodeId) {
    const id = String(nodeId ?? '').trim();
    const found = this.#lookup(id);
    if (!found) throw new Error(`Node not found: ${id}`);
    return found;
  }

  #rect(el) {
    const root = el.closest('.canvas-world');
    const scale = root === this.app.worldEl ? this.app.camera.scale : 1;
    const r = el.getBoundingClientRect();
    const base = root.getBoundingClientRect();
    return Object.fromEntries(Object.entries({ x: r.left - base.left, y: r.top - base.top, width: r.width, height: r.height }).map(([k, v]) => [k, Math.round(v / scale)]));
  }

  #type(el) {
    if (el.dataset.slot) return 'slot';
    if (el.matches(INSTANCE)) return 'component-instance';
    if (isArtboard(el)) return 'artboard';
    if (el.dataset.shader) return 'shader';
    const tag = el.tagName.toLowerCase();
    if (tag === 'img' || tag === 'svg') return tag === 'img' ? 'image' : 'svg';
    return !layers(el).length && el.textContent.trim() ? 'text' : 'frame';
  }

  #describe(el) {
    const kids = el.tagName.toLowerCase() === 'svg' ? [] : layers(el);
    const comp = el.matches(INSTANCE) ? this.document.getComponent(el.dataset.componentRef) : null;
    const text = kids.length ? '' : [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim();
    return {
      nodeId: el.dataset.nodeId,
      name: el.dataset.label || el.tagName.toLowerCase(),
      type: this.#type(el),
      tag: el.tagName.toLowerCase(),
      ...(text && { text: text.slice(0, 200) }),
      ...this.#rect(el),
      ...(el.dataset.shader && { shader: el.dataset.shader }),
      ...(comp && { componentId: comp.id, component: comp.name }),
      ...(el.dataset.slot && { slot: el.dataset.slot }),
      childCount: kids.length
    };
  }

  #list(root, maxDepth = Infinity) {
    const out = [];
    const walk = (el, depth) => {
      for (const child of layers(el)) {
        if (out.length >= MAX_LISTED) return;
        out.push({ depth, ...this.#describe(child) });
        if (depth + 1 < maxDepth && child.tagName.toLowerCase() !== 'svg') walk(child, depth + 1);
      }
    };
    walk(root, 0);
    return out;
  }

  /* ─────────────────────────── reading ─────────────────────────── */

  getBasicInfo() {
    const { app, document: doc } = this;
    const artboards = layers(app.worldEl).filter(isArtboard);
    return {
      artboards: artboards.map((el) => this.#describe(el)),
      components: doc.listComponents().map((c) => ({ id: c.id, name: c.name, props: Object.keys(c.props || {}), slots: c.slots })),
      fontFamilies: [...new Set([app.worldEl, ...app.worldEl.querySelectorAll('[data-node-id]')].map((el) => getComputedStyle(el).fontFamily))].slice(0, 12)
    };
  }

  getNodeInfo({ nodeId, includeStyles }) {
    const { el, pageId } = this.#find(nodeId);
    const comp = el.matches(INSTANCE) ? this.document.getComponent(el.dataset.componentRef) : null;
    if (comp) recordOverrides(this.app.scene, this.document, el);
    return {
      ok: true,
      ...this.#describe(el),
      pageId,
      parentId: el.parentElement?.closest('[data-node-id]')?.dataset.nodeId || null,
      childIds: layers(el).map((child) => child.dataset.nodeId),
      ...(comp && { props: { ...comp.props, ...instanceProps(el) }, overrides: this.document.getOverrides(el.dataset.nodeId) || {} }),
      ...(el.dataset.shader && { shaderProps: this.#shaderProps(el) }),
      ...(includeStyles && { styles: this.#styles(el) })
    };
  }

  #shaderProps(el) {
    const d = el.dataset;
    return {
      type: d.shader, angle: Number(d.shaderAngle ?? 132), tilt: Number(d.shaderTilt ?? 58) / 100, speed: Number(d.shaderSpeed ?? 1),
      intensity: Number(d.shaderIntensity ?? 0.62), scale: Number(d.shaderScale ?? 1), tintHex: d.shaderTint || null
    };
  }

  #styles(el) {
    return Object.fromEntries(styleDeclarations(el, true).map(([prop, value]) => [camel(prop), value]));
  }

  getChildren({ nodeId, depth }) {
    const { el, pageId } = this.#find(nodeId);
    return { ok: true, nodeId, pageId, children: this.#list(el, finite(depth) ? Math.max(1, Number(depth)) : 1) };
  }

  getTreeSummary({ pageId, maxDepth }) {
    const root = this.#root(pageId);
    const nodes = this.#list(root, finite(maxDepth) ? Math.max(1, Number(maxDepth)) : Infinity);
    return { ok: true, pageId: this.#pageIdOf(root), count: nodes.length, truncated: nodes.length >= MAX_LISTED, nodes };
  }

  findNodes({ query, tag, type, shader, limit }) {
    const wanted = query.trim().toLowerCase();
    const same = (value, filter) => !filter || String(value || '').toLowerCase() === String(filter).trim().toLowerCase();
    const matches = this.#pages().flatMap((pageId) => [...this.#root(pageId).querySelectorAll('[data-node-id]')]
      .filter((el) => isLayer(el) && same(el.tagName, tag) && same(this.#type(el), type) && same(el.dataset.shader, shader))
      .map((el) => ({ ...this.#describe(el), pageId }))
      .filter((n) => wanted === '*' || [n.nodeId, n.name, n.text, n.tag, n.type, n.shader, n.component].join(' ').toLowerCase().includes(wanted)));
    return { ok: true, query, count: matches.length, matches: matches.slice(0, finite(limit) && Number(limit) > 0 ? Number(limit) : 100) };
  }

  getSelection() {
    const { app } = this;
    const many = app.tools.multiSelected.filter((el) => el.isConnected);
    const selected = many.length ? many : [app.scene.selectedEl].filter((el) => el?.isConnected);
    return { ...this.mcpGetSelection(), selection: selected.map((el) => ({ ...this.#describe(el), pageId: app.activePage })) };
  }

  mcpGetSelection() { return JSON.parse(window.__paperBridge.mcpGetSelection()); }

  mcpGetTree() { return JSON.parse(window.__paperBridge.mcpGetTree()); }

  getPencilTelemetry() { return this.mcpGetSelection().pencilHover; }

  getComputedStyles({ nodeId, properties }) {
    const { el } = this.#find(nodeId);
    const cs = getComputedStyle(el);
    const linked = [...el.style].filter((prop) => el.style.getPropertyValue(prop).includes('var('));
    return {
      ok: true,
      nodeId,
      styles: properties?.length ? Object.fromEntries(properties.map((p) => [p, cs.getPropertyValue(cssProperty(String(p)))])) : this.#styles(el),
      ...(linked.length && { tokens: Object.fromEntries(linked.map((prop) => [camel(prop), el.style.getPropertyValue(prop)])) })
    };
  }

  getFillImage({ nodeId, includeData }) {
    const { el } = this.#find(nodeId);
    const layer = fillLayers(getComputedStyle(el).backgroundImage).find((fill) => /^url\(/.test(fill));
    const src = el.tagName === 'IMG' ? el.getAttribute('src') : layer?.match(/^url\(["']?(.*?)["']?\)$/)?.[1];
    if (!src) return { ok: true, nodeId, image: null };
    const embedded = src.startsWith('data:');
    return {
      ok: true,
      nodeId,
      image: { embedded, ...(embedded && { mimeType: src.slice(5).split(/[;,]/)[0], bytes: Math.round(src.length * 0.75) }), ...((!embedded || includeData) && { src }) }
    };
  }

  getFontFamilyInfo({ fontFamily, family }) {
    const ctx = document.createElement('canvas').getContext('2d');
    const width = (stack) => { ctx.font = `72px ${stack}`; return ctx.measureText('mmmmwwwwlli0O&Qg').width; };
    const has = (name) => ['monospace', 'serif'].some((base) => width(`${JSON.stringify(name)}, ${base}`) !== width(base));
    const wanted = (fontFamily || family || '').trim().replace(/["\\]/g, '');
    const known = ['SF Pro Text', 'SF Pro Display', 'New York', 'SF Mono', 'Inter', 'Helvetica Neue', 'Avenir Next', 'Georgia', 'Menlo', 'Courier New', 'Futura', 'Didot', 'Baskerville', 'Arial', 'Times New Roman'];
    return {
      ok: true,
      ...(wanted && { requested: wanted, available: has(wanted) }),
      fontFamilies: known.filter(has),
      projectFonts: { sans: 'var(--font-sans)', serif: 'var(--font-serif)', mono: 'var(--font-mono)' }
    };
  }

  /* ─────────────────────────── writing ─────────────────────────── */

  #fragment(html) {
    const fragment = safeFragment(this.app.scene, html);
    fragment.querySelectorAll(INSTANCE).forEach((el) => {
      const comp = this.document.getComponent(el.dataset.componentRef);
      if (comp) el.dataset.label = comp.name;
      else ['data-component-ref', 'data-props', 'data-own-props', 'data-component'].forEach((name) => el.removeAttribute(name));
    });
    ensureIds(fragment, { label: true });
    return fragment;
  }

  /** Where the next artboard goes: beside the rightmost one */
  #freeSpot(root) {
    const boards = [...root.children].filter(isArtboard);
    if (!boards.length) return { x: 60, y: 60 };
    return {
      x: Math.max(...boards.map((el) => (parseFloat(el.style.left) || 0) + (el.offsetWidth || parseFloat(el.style.width) || 0))) + 40,
      y: Math.min(...boards.map((el) => parseFloat(el.style.top) || 0))
    };
  }

  #newId(id) {
    if (!id) return undefined;
    if (!/^[\w.:-]{1,120}$/.test(id)) throw new Error(`"${id}" can't be used as a node id.`);
    if (this.#lookup(id)) throw new Error(`A node with id "${id}" already exists.`);
    return id;
  }

  #newArtboard(root, { id, name, x, y, width, height, background }, fragment = null) {
    const spot = this.#freeSpot(root);
    const at = { x: finite(x) ? Number(x) : spot.x, y: finite(y) ? Number(y) : spot.y };
    const only = fragment?.childElementCount === 1 && !fragment.textContent.replace(fragment.firstElementChild.textContent, '').trim() ? fragment.firstElementChild : null;
    if (only?.matches(INSTANCE)) {
      if (id) only.dataset.nodeId = id;
      if (finite(width)) only.style.width = px(width);
      return asArtboard(only, { name: name || only.dataset.label, ...at });
    }
    if (background != null && background !== '' && !CSS.supports('background-color', background)) throw new Error(`"${background}" is not a valid background color.`);
    const w = finite(width) ? Number(width) : parseFloat(only?.style.width) || 390;
    const el = this.app.scene.buildArtboard({ id, name: name || 'Artboard', ...at, w, bg: background || '#FFFFFF', padX: 0, padY: 0, gap: 0 });
    if (finite(height)) el.style.minHeight = px(height);
    if (fragment) el.append(fragment);
    return el;
  }

  createArtboard(args) {
    const root = this.#root(args.pageId);
    const { name, html, parentId } = args;
    const size = ['width', 'height'].filter((key) => args[key] != null && !(Number(args[key]) > 0));
    if (size.length) throw new Error(`${size.join(' and ')} must be more than 0.`);
    const id = this.#newId(args.id);
    const fragment = html ? this.#fragment(jsxToSafeHtml(html, { components: this.document.listComponents(), slotMarkers: true })) : null;
    let el = this.#newArtboard(root, { ...args, id }, fragment);
    if (parentId) {
      const parent = this.#find(parentId).el;
      this.#asChild(el);
      if (finite(args.x) || finite(args.y)) Object.assign(el.style, { position: 'relative', left: px(args.x || 0), top: px(args.y || 0) });
      parent.append(el);
      el.dataset.label = name;
    } else root.append(el);
    this.#touch(el);
    return { ok: true, ...this.#describe(el), id: el.dataset.nodeId, pageId: this.#pageIdOf(el), parentId: parentId || null };
  }

  #asChild(el) {
    el.classList.remove('paper-artboard');
    if (!el.getAttribute('class')) el.removeAttribute('class');
    el.querySelector(':scope > .ab-label')?.remove();
    for (const prop of ['left', 'top', 'position']) el.style.removeProperty(prop);
  }

  /** The element that takes children written into `el`: an instance takes them in its slot, in place of the slot's fallback */
  #container(el) {
    if (!el.matches(INSTANCE) && !el.dataset.slot) return el;
    const instance = el.closest(INSTANCE);
    if (!instance) return el;
    const slots = [...instance.querySelectorAll('[data-slot]')].filter((s) => s.closest(INSTANCE) === instance);
    const slot = el.dataset.slot ? el : slots.find((s) => /^(default|children)$/.test(s.dataset.slot)) || (slots.length === 1 ? slots[0] : null);
    if (!slot) return el;
    recordOverrides(this.app.scene, this.document, instance);
    if (!slotIsCustom(instance, slot.dataset.slot)) slot.replaceChildren();
    return slot;
  }

  writeJsx(args) { return this.writeHtml(args); }

  writeHtml(args) {
    const { nodeId, parentId, name, id } = args;
    const { app } = this;
    if (this.tool === 'paper_write_html') {
      const found = this.#lookup(id);
      if (!found || found.pageId === app.activePage) {
        const el = app.scene.upsertHtmlArtboard(id, name, this.#toHtml(this.#fragment(args.html)), { skipSnapshot: true, trusted: true });
        return { nodeId: el.dataset.nodeId, id: el.dataset.nodeId, pageId: app.activePage };
      }
    }
    const fragment = this.#fragment(args.html);
    const added = [...fragment.children].filter(isLayer);
    if (!added.length && !fragment.textContent.trim()) throw new Error('There was nothing to draw in that markup.');
    const target = nodeId || (this.tool === 'paper_write_html' ? id : null);
    let el;
    if (target || parentId) {
      const found = this.#find(target || parentId).el;
      if (/^(img|input|svg|hr|video)$/i.test(found.tagName)) throw new Error(`A <${found.tagName.toLowerCase()}> can't hold other layers.`);
      el = this.#container(found);
      if (target) {
        const keep = [...el.children].filter((child) => child.matches('.ab-label, canvas.paper-gl-canvas'));
        el.replaceChildren(...keep);
      }
      el.append(fragment);
      if (target && name) this.#rename(found, name);
      this.#touch(found);
      return { ok: true, nodeId: target ? found.dataset.nodeId : added[0]?.dataset.nodeId || found.dataset.nodeId, nodeIds: added.map((n) => n.dataset.nodeId), parentId: el.dataset.nodeId, pageId: this.#pageIdOf(found) };
    }
    const root = this.#root(args.pageId);
    el = this.#newArtboard(root, { ...args, id: this.#newId(id) }, fragment);
    root.append(el);
    this.#touch(el);
    return { ok: true, ...this.#describe(el), id: el.dataset.nodeId, nodeIds: layers(el).map((n) => n.dataset.nodeId), pageId: this.#pageIdOf(el) };
  }

  #toHtml(fragment) {
    const holder = document.createElement('div');
    holder.append(fragment);
    return holder.innerHTML;
  }

  updateStyles({ nodeId, styles }) {
    const { el } = this.#find(nodeId);
    // A bare number means pixels wherever CSS wants a length
    const wanted = Object.fromEntries(Object.entries(styles).map(([key, value]) => (
      typeof value === 'number' && !CSS.supports(cssProperty(key), String(value)) ? [key, `${value}px`] : [key, value])));
    const invalid = invalidStyles(wanted);
    if (invalid.length) throw new Error(`Nothing was changed. Not valid CSS here: ${invalid.join('; ')}`);
    applyStyles(el, wanted);
    if (isArtboard(el) && 'height' in wanted && !('minHeight' in wanted) && !('min-height' in wanted)) el.style.removeProperty('min-height');
    this.#touch(el);
    return { ok: true, nodeId, styles: wanted, ...this.#rect(el) };
  }

  setTextContent({ nodeId, text }) {
    const { el } = this.#find(nodeId);
    if (/^(img|svg|input|canvas)$/i.test(el.tagName)) throw new Error(`${nodeId} is a <${el.tagName.toLowerCase()}>, which has no text.`);
    if (layers(el).length) throw new Error(`${nodeId} contains other layers. Set the text of the layer inside it: ${layers(el).map((n) => n.dataset.nodeId).join(', ')}`);
    const keep = [...el.children].filter((child) => child.matches('.ab-label, canvas, [data-shader-chip]'));
    el.replaceChildren(...keep, text);
    this.#touch(el);
    return { ok: true, nodeId, text };
  }

  #rename(el, name) {
    el.dataset.label = name;
    const label = el.querySelector(':scope > .ab-label');
    if (label) label.textContent = el.dataset.component === 'true' ? `◇ ${name}` : name;
  }

  renameNodes({ updates }) {
    const found = updates.map(({ nodeId, name }) => {
      if (!name.trim()) throw new Error('A layer name can\'t be empty.');
      return [this.#find(nodeId).el, name.trim()];
    });
    found.forEach(([el, name]) => { this.#rename(el, name); this.#touch(el); });
    return { ok: true, renamed: updates.map((u) => u.nodeId), updates };
  }

  deleteNodes({ nodeIds }) {
    const found = nodeIds.map((id) => this.#find(id).el);
    found.forEach((el) => { this.#touch(el); el.remove(); });
    return { ok: true, deleted: nodeIds };
  }

  duplicateNodes(args) {
    const dx = args.offsetX ?? args.dx;
    const dy = args.offsetY ?? args.dy;
    const found = args.nodeIds.map((id) => this.#find(id).el);
    const idMap = {};
    const nodeIds = found.map((el) => {
      const { clone, ids } = copyLayer(el);
      Object.assign(idMap, ids);
      if (isArtboard(el)) {
        this.#rename(clone, `${el.dataset.label || 'Frame'} Copy`);
        clone.style.left = px((parseFloat(el.style.left) || 0) + (finite(dx) ? Number(dx) : finite(dy) ? 0 : el.offsetWidth + 40));
        clone.style.top = px((parseFloat(el.style.top) || 0) + (finite(dy) ? Number(dy) : 0));
      } else if (finite(dx) || finite(dy)) this.#shift(clone, el, Number(dx) || 0, Number(dy) || 0);
      el.after(clone);
      this.#touch(el);
      return clone.dataset.nodeId;
    });
    return { ok: true, duplicated: args.nodeIds, nodeIds, idMap };
  }

  #shift(el, from, dx, dy) {
    if (!isArtboard(el) && getComputedStyle(from).position === 'static') el.style.position = 'relative';
    el.style.left = px((parseFloat(from.style.left) || 0) + dx);
    el.style.top = px((parseFloat(from.style.top) || 0) + dy);
  }

  moveNodes(args) {
    const found = args.nodeIds.map((id) => this.#find(id).el);
    const hasParent = args.parentId !== undefined || args.targetParentId !== undefined || args.pageId !== undefined;
    const parentId = args.parentId ?? args.targetParentId;
    const parent = !hasParent ? null : parentId && !this.document.getPage(parentId) ? this.#container(this.#find(parentId).el) : this.#root(parentId || args.pageId);
    if (parent && /^(img|input|svg|hr|video)$/i.test(parent.tagName)) throw new Error(`A <${parent.tagName.toLowerCase()}> can't hold other layers.`);
    if (parent && found.some((el) => el.contains(parent))) throw new Error('A layer can\'t be moved into itself.');
    found.forEach((el, i) => {
      this.#touch(el);
      const target = parent || el.parentElement;
      if (hasParent || args.index !== undefined) {
        const toPage = target.classList.contains('canvas-world');
        if (toPage && !isArtboard(el)) {
          el.style.width = px(el.offsetWidth);
          asArtboard(el, { name: el.dataset.label || 'Frame', ...this.#freeSpot(target) });
        } else if (!toPage && isArtboard(el)) this.#asChild(el);
        const siblings = layers(target).filter((sib) => sib !== el);
        const at = finite(args.index) ? Math.max(0, Math.round(Number(args.index)) + i) : siblings.length;
        if (siblings[at]) siblings[at].before(el);
        else target.append(el);
      }
      if (finite(args.x) || finite(args.y)) {
        if (!isArtboard(el) && getComputedStyle(el).position === 'static') el.style.position = 'relative';
        if (finite(args.x)) el.style.left = px(args.x);
        if (finite(args.y)) el.style.top = px(args.y);
      }
      if (finite(args.offsetX) || finite(args.offsetY)) this.#shift(el, el, Number(args.offsetX) || 0, Number(args.offsetY) || 0);
      this.#touch(el);
    });
    return { ok: true, moved: args.nodeIds, nodes: found.map((el) => ({ ...this.#describe(el), pageId: this.#pageIdOf(el) })) };
  }

  /* ─────────────────────────── components and shaders ─────────────────────────── */

  /** Instances that are drawn on their own, so not the ones that are a fixed part of another instance */
  #topInstances(root) {
    return [...root.querySelectorAll(INSTANCE)].filter((el) => {
      const outer = el.parentElement?.closest(`${INSTANCE}, [data-slot]`);
      return this.document.getComponent(el.dataset.componentRef) && (!outer || outer.dataset.slot);
    });
  }

  /** Records every instance's own changes while the component they were drawn from still exists as it was */
  #collectInstances() {
    return this.#pages().flatMap((pageId) => {
      if (pageId !== this.app.activePage && !this.hosts.has(pageId) && !this.app.pageHtml(pageId).includes('data-component-ref')) return [];
      return this.#topInstances(this.#root(pageId)).map((el) => {
        recordOverrides(this.app.scene, this.document, el);
        return { id: el.dataset.nodeId, props: ownProps(el, this.document.getComponent(el.dataset.componentRef)) };
      });
    });
  }

  writeJsxComponent(comp) {
    drawInstance(this.app.scene, this.document, this.document.getComponent(comp.id), {}); // Throws now rather than on first use
    for (const { id, props } of this.redraws || []) {
      const { el } = this.#find(id);
      this.#touch(redrawInstance(this.app.scene, this.document, el, props));
    }
    this.redraws = [];
    return true;
  }

  updateProps({ nodeId, props }) {
    const { el } = this.#find(nodeId);
    let result;
    if (el.dataset.shader && !el.matches(INSTANCE)) result = this.#updateShader(el, props);
    else {
      const instance = el.closest(INSTANCE);
      const comp = instance && this.document.getComponent(instance.dataset.componentRef);
      result = comp ? this.#updateInstance(instance, comp, props) : this.#updateBuiltIn(el, props);
    }
    this.#touch(this.#find(result.nodeId).el);
    return result;
  }

  #updateShader(el, props) {
    const unknown = Object.keys(props).filter((k) => !['type', 'shader', 'componentName', 'angle', 'tilt', 'speed', 'intensity', 'scale', 'tintHex', 'tint', 'color'].includes(k));
    if (unknown.length) throw new Error(`Shaders have no "${unknown.join('", "')}". Use type, angle, tilt, speed, intensity, scale or tintHex.`);
    const settings = shaderSettings(props);
    writeShaderDataset(el, settings);
    const canvas = el.querySelector(':scope > canvas.paper-gl-canvas');
    const live = canvas && this.app.shaderEngine.updateProps(canvas, settings);
    const chip = el.querySelector(':scope > [data-shader-chip]');
    if (chip) chip.textContent = `${el.dataset.shader} · ${el.dataset.shaderAngle ?? 132}°`;
    return { ok: true, nodeId: el.dataset.nodeId, props: { ...this.#shaderProps(el), ...live } };
  }

  #updateInstance(instance, comp, props) {
    const known = (key) => key in (comp.props || {}) || new RegExp(`\\b${key.replace(/[^\w$]/g, '')}\\b`).test(comp.jsx);
    const unknown = Object.keys(props).filter((key) => !known(key));
    if (unknown.length) throw new Error(`${comp.name} has no "${unknown.join('", "')}". Its props: ${Object.keys(comp.props || {}).join(', ') || 'none'}`);
    const next = { ...ownProps(instance, comp), ...props };
    for (const key of Object.keys(next)) if (next[key] === null) delete next[key];
    recordOverrides(this.app.scene, this.document, instance);
    const el = redrawInstance(this.app.scene, this.document, instance, next);
    return { ok: true, nodeId: el.dataset.nodeId, componentId: comp.id, props: { ...comp.props, ...next } };
  }

  /** PlantCard and the like, which come with the app: their props are texts marked with data-prop-bind */
  #updateBuiltIn(el, props) {
    const root = el.closest('[data-component="true"]');
    if (!root) throw new Error(`${el.dataset.nodeId} is not a component instance or a shader.`);
    const bound = [...root.querySelectorAll('[data-prop-bind]')];
    const names = bound.map((n) => n.dataset.propBind);
    const unknown = Object.keys(props).filter((key) => !names.includes(key));
    if (unknown.length) throw new Error(`This component has no "${unknown.join('", "')}". Its props: ${names.join(', ') || 'none'}`);
    bound.forEach((n) => { if (n.dataset.propBind in props) n.textContent = String(props[n.dataset.propBind] ?? ''); });
    return { ok: true, nodeId: root.dataset.nodeId, props: Object.fromEntries(bound.map((n) => [n.dataset.propBind, n.textContent])) };
  }

  /** The dispatcher has already dropped the overrides from the document */
  resetOverrides({ nodeId }) {
    const instance = this.#find(nodeId).el.closest(INSTANCE);
    this.#touch(redrawInstance(this.app.scene, this.document, instance));
    return { ok: true };
  }

  applyShader({ nodeId, shader, angle, tilt }) {
    const { el } = this.#find(nodeId);
    this.app.scene.applyShaderToNode(el, shader, angle, tilt, true);
    this.#touch(el);
    return { ok: true };
  }

  /* ─────────────────────────── code and files ─────────────────────────── */

  /** The layers a read is about: the ones named, else the page named, else the selection, else the whole page */
  #targets({ nodeId, nodeIds, pageId }, useSelection = true) {
    const ids = [...new Set([...(nodeIds || []), nodeId].filter(Boolean))];
    if (ids.length) return ids.map((id) => this.#find(id).el);
    const selected = this.app.scene.selectedEl;
    if (useSelection && !pageId && selected?.isConnected) return [selected];
    const boards = layers(this.#root(pageId));
    if (!boards.length) throw new Error('This page is empty.');
    return boards;
  }

  #inlineJsx(el) { return layerToJsx(el, { doc: this.document, scene: this.app.scene }); }

  getJsx(args) { return this.#targets(args).map((el) => this.#inlineJsx(el)).join('\n\n'); }

  exportJsx(args) {
    const inline = /^inline/.test(args.format || '');
    return this.#targets(args).map((el) => (inline ? this.#inlineJsx(el) : serializeCode(el, 'tailwind'))).join('\n\n');
  }

  /** An SVG of any layer. Shaders are drawn as they look right now. */
  layerSvg(el) {
    const root = el.closest('.canvas-world');
    if (root !== this.app.worldEl) this.app.scene.paintStills(root);
    const styles = [...root.querySelectorAll('style')].map((s) => s.textContent).join('\n');
    return layerToSvg(el, { engine: this.app.shaderEngine, tokens: this.app.scene.tokens, styles });
  }

  #exportJobs(name, args) {
    if (name === 'get_screenshot') {
      const [el] = args.nodeId ? this.#targets(args) : [this.app.scene.selectedEl?.closest('.paper-artboard') || this.#targets(args, false)[0]];
      return [{ el, format: args.format || 'png', scale: args.scale || 1 }];
    }
    if (args.nodes) {
      return Object.entries(args.nodes).flatMap(([id, jobs]) => (Array.isArray(jobs) && jobs.length ? jobs : [{}])
        .map((job) => ({ el: this.#find(id).el, format: job.format || 'png', scale: job.scale })));
    }
    return this.#targets(args, false).map((el) => ({ el, format: args.format || 'html', scale: args.scale }));
  }

  #runExport(name, args) {
    this.app.syncDocument();
    ensureIds(this.app.worldEl);
    try {
      const files = this.#exportJobs(name, args).map((job) => {
        const format = String(job.format).toLowerCase().replace('jpeg', 'jpg');
        const { el } = job;
        const file = { nodeIds: [el.dataset.nodeId], format, width: el.offsetWidth, height: el.offsetHeight };
        const base = fileName(args.filename?.replace(/\.\w+$/, '') || el.dataset.label);
        if (format === 'pdf') throw new Error('PDFs are made on the iPad. Pass nodeIds, or use export_combined_pdf.');
        if (!TEXT_EXPORTS[format]) {
          if (!['png', 'jpg', 'webp'].includes(format)) throw new Error(`Can't export "${job.format}".`);
          exportScale(job.scale, file.width, file.height);
          return { ...file, fileName: `${base}.${format}`, svg: this.layerSvg(el), scale: job.scale };
        }
        const [ext, mimeType] = TEXT_EXPORTS[format];
        const text = format === 'svg' ? this.layerSvg(el).svg : serializeCode(el, format === 'jsx' ? 'tailwind' : format);
        return { ...file, fileName: `${base}.${ext}`, mimeType, text };
      });
      this.#closePages(false);
      if (files.every((file) => file.text != null)) return this.#exportResult(files, name);
      return Promise.all(files.map(async (file) => (file.svg ? { ...file, ...(await rasterize(file.svg, file.format, file.scale)) } : file)))
        .then((done) => this.#exportResult(done, name, args.includeImage !== false))
        .catch((err) => errorResult(err.message));
    } catch (err) {
      this.#closePages(false);
      return errorResult(err.message);
    }
  }

  #exportResult(files, name, withImages = true) {
    const rows = files.map(({ svg, scale, text, data, ...file }) => ({ ...file, bytes: text != null ? new Blob([text]).size : Math.floor(data.length * 0.75) }));
    const contents = files.filter((f) => f.text != null || withImages)
      .map((f) => (f.text != null ? { type: 'text', text: f.text } : { type: 'image', data: f.data, mimeType: f.mimeType }));
    const summary = name === 'get_screenshot' ? { ok: true, ...rows[0] } : { ok: true, files: rows };
    return { content: [{ type: 'text', text: JSON.stringify(summary) }, ...contents] };
  }

  /* ─────────────────────────── for the app itself ─────────────────────────── */

  /** Brings the saved overrides up to date with the page on screen, and drops those of instances that are gone */
  recordOverrides() {
    const { app, document: doc } = this;
    const elsewhere = Object.entries(app.pageSnapshots).filter(([id]) => id !== app.activePage).map(([, html]) => html);
    for (const id of [...doc.overrides.keys()]) {
      if (!app.worldEl.querySelector(nodeSelector(id)) && !elsewhere.some((html) => html.includes(`data-node-id="${id}"`))) doc.overrides.delete(id);
    }
    if (!doc.components.size) return;
    ensureIds(app.worldEl);
    this.#topInstances(app.worldEl).forEach((el) => recordOverrides(app.scene, doc, el));
  }

  hasOverrides(instance) {
    try { return recordOverrides(this.app.scene, this.document, instance) > 0; } catch { return false; }
  }

  setProps(instance, props) { return this.#updateInstance(instance, this.document.getComponent(instance.dataset.componentRef), props); }

  resetInstance(instance) {
    recordOverrides(this.app.scene, this.document, instance);
    this.document.resetOverrides(instance.dataset.nodeId);
    return redrawInstance(this.app.scene, this.document, instance);
  }

  /** Puts an instance on the canvas as an artboard and returns it */
  insertInstance(componentId, { x, y } = {}) {
    const doc = this.document;
    const comp = doc.getComponent(componentId);
    const el = drawInstance(this.app.scene, doc, comp, {});
    const holder = document.createElement('div');
    holder.append(el);
    ensureIds(holder, { label: true });
    asArtboard(el, { name: comp.name, x, y });
    return el;
  }

  /** Makes a component from a layer, which becomes its first instance. Returns the instance. */
  componentFrom(el) {
    const { document: doc } = this;
    const words = (el.dataset.label || 'Component').replace(/[^A-Za-z0-9]+/g, ' ').trim().split(' ').map((w) => w[0]?.toUpperCase() + w.slice(1)).join('');
    const base = /^[A-Z]/.test(words) ? words : `Component${/^\d/.test(words) ? words : ''}`;
    let name = base;
    for (let n = 2; doc.getComponent(name); n += 1) name = `${base}${n}`;
    const props = {};
    const jsx = layerToJsx(el, { doc, scene: this.app.scene, template: true, props });
    const comp = doc.upsertComponent({ name, jsx, props });
    const fresh = drawInstance(this.app.scene, doc, comp, {});
    fresh.dataset.nodeId = el.dataset.nodeId;
    for (const prop of ['left', 'top', 'position', 'z-index']) if (el.style.getPropertyValue(prop)) fresh.style.setProperty(prop, el.style.getPropertyValue(prop));
    if (isArtboard(el)) asArtboard(fresh, { name, x: parseFloat(el.style.left) || 0, y: parseFloat(el.style.top) || 0 });
    el.replaceWith(fresh);
    ensureIds(fresh, { label: true });
    return fresh;
  }
}
