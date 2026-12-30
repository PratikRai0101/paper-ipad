/**
 * What the MCP tools do on the real canvas. createMcpDispatcher() checks arguments and calls the hooks below. callTool() makes
 * each call one undo step, or no change at all when it fails. Hooks throw an Error to explain what went wrong.
 * Tools reach every page: pages that aren't on screen are opened in a hidden host for the length of one call.
 */
import {
  INSTANCE, asArtboard, copyLayer, drawInstance, ensureIds, instanceProps, isLayer, layerToJsx, nodeSelector, ownProps, recordOverrides,
  redrawInstance, safeFragment, shaderSettings, slotIsCustom, writeShaderDataset
} from './components.js';
import { camel, serializeCode, styleDeclarations } from './codegen.js';
import { exportScale, layerToSvg, rasterize } from './exporter.js';
import { fillLayers } from './fills.js';
import { createMcpDispatcher, validateToolCall } from './mcp-registry.js';
import { applyStyles, cssProperty, detachToken, invalidStyles, shaderPropsOf, unmarkWorking } from './scene.js';
import { componentPropsError } from './mcp/component-source.js';
import { shaderDefaults } from './shaders/catalog.js';
import { READ_ONLY, PAGE_TOOLS, TOKEN_TOOLS, TEXT_EXPORTS, MAX_LISTED, SYSTEM_FONTS, GOOGLE_FONTS, GOOGLE_FONT_MAP, LOADED_GOOGLE_FONTS, wildcardMatch, parsePxNumber, INLINE_TEXT_TAGS, authoredStyleMap, expandShorthandProperties, shorthandCovers, cleanRichTextFragment, tokenProblem, errorResult, finite, px, isArtboard, layers, fileName, regionInside, cropSvg } from './mcp/adapter-dom.js';

/** @typedef {import('./mcp/types.js').McpToolName} McpToolName */
/** @typedef {import('./mcp/types.js').McpToolResult} McpToolResult */
/** @typedef {import('./mcp/types.js').McpContent} McpContent */
/** @typedef {Window & { __paperBridge: { mcpGetSelection(): string, mcpGetTree(): string } }} McpBridgeWindow */

export { isAppVariable, tokenProblem } from './mcp/adapter-dom.js';

const LEAF_LAYER_TAGS = /^(img|input|svg|hr|video)$/i;
const assertCanHoldLayers = (el) => {
  if (LEAF_LAYER_TAGS.test(el.tagName)) throw new Error(`A <${el.tagName.toLowerCase()}> can't hold other layers.`);
};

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

  /**
   * Returns an MCP result, or a Promise of one for exports that draw an image.
   * @param {string | null | undefined} sessionId
   * @param {McpToolName} name
   * @param {string | Record<string, any> | null} [rawArgs]
   * @returns {McpToolResult | Promise<McpToolResult>}
   */
  callTool(sessionId, name, rawArgs) {
    let args = rawArgs ?? {};
    if (typeof args === 'string') {
      try { args = args.trim() ? JSON.parse(args) : {}; } catch { return errorResult('Arguments are not valid JSON.'); }
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) return errorResult('Arguments must be a JSON object.');
    const problem = name === 'get_screenshot' || name === 'export' ? validateToolCall(name, args) : null;
    if (problem) return errorResult(problem);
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
      const ids = Array.isArray(args.nodeIds) ? args.nodeIds.filter((id) => typeof id === 'string' && id.trim()) : [];
      if (!ids.length) throw new Error('reset_overrides requires nodeIds.');
      for (const nodeId of ids) {
        const instance = this.#find(nodeId).el.closest(INSTANCE);
        if (!instance) throw new Error(`${nodeId} is not part of a component instance.`);
        recordOverrides(this.app.scene, doc, instance);
      }
    }
    if (name === 'write_jsx_component') {
      const comp = doc.getComponent(args.componentId || args.jsx?.match(/(?:function|const|let|var)\s+([A-Z][\w$]*)/)?.[1]);
      this.redraws = comp ? this.#collectInstances() : [];
    }
    return args;
  }

  #computedColor(value) {
    const probe = document.createElement('i');
    probe.style.color = value;
    this.app.stageEl.appendChild(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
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
    const worldX = Math.round((r.left - base.left) / scale);
    const worldY = Math.round((r.top - base.top) / scale);
    const parent = el.parentElement?.closest('[data-node-id]');
    let x = worldX;
    let y = worldY;
    if (parent && root.contains(parent)) {
      const pr = parent.getBoundingClientRect();
      x = Math.round((r.left - pr.left) / scale);
      y = Math.round((r.top - pr.top) / scale);
    }
    return { x, y, worldX, worldY, width: Math.round(r.width / scale), height: Math.round(r.height / scale) };
  }

  #isVisible(el) {
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) !== 0;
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

  #artboardId(el) {
    const board = el.closest('.paper-artboard');
    return board ? board.dataset.nodeId || null : (el.closest('.canvas-world') ? this.#pageIdOf(el) : null);
  }

  #componentName(el, type, comp = null) {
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

  #describe(el) {
    const kids = el.tagName.toLowerCase() === 'svg' ? [] : layers(el);
    const comp = el.matches(INSTANCE) ? this.document.getComponent(el.dataset.componentRef) : null;
    const directText = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim();
    const contentChildren = [...el.children].filter((child) => !child.matches('.ab-label, .comment-pin, canvas, style, [data-shader-chip]'));
    const mixedInlineText = kids.length > 0 && Boolean(directText) && contentChildren.length > 0
      && contentChildren.every((child) => INLINE_TEXT_TAGS.has(child.tagName.toLowerCase()));
    const fullText = kids.length
      ? (mixedInlineText ? el.textContent.replace(/\s+/g, ' ').trim() : '')
      : directText;
    const type = this.#type(el);
    return {
      nodeId: el.dataset.nodeId,
      id: el.dataset.nodeId,
      name: el.dataset.label || el.tagName.toLowerCase(),
      type,
      component: this.#componentName(el, type, comp),
      tag: el.tagName.toLowerCase(),
      isVisible: this.#isVisible(el),
      ...(fullText && { text: fullText.slice(0, 200), textContent: fullText }),
      ...this.#rect(el),
      ...(el.dataset.shader && { shader: el.dataset.shader }),
      ...(comp && { componentId: comp.id }),
      ...(el.dataset.slot && { slot: el.dataset.slot }),
      artboardId: this.#artboardId(el),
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

  #summaryText(el, depth, maxDepth) {
    const info = this.#describe(el);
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
    return [line, ...kids.map((child) => this.#summaryText(child, depth + 1, maxDepth))].join('\n');
  }

  #subtreeSummary(el, maxDepth = 3, depth = 0) {
    const info = this.#describe(el);
    const kids = el.tagName.toLowerCase() === 'svg' ? [] : layers(el);
    const summary = this.#summaryText(el, 0, Math.max(0, maxDepth - depth));
    if (depth >= maxDepth) return { ...info, summary, ...(kids.length && { truncatedChildrenCount: kids.length }) };
    return { ...info, summary, children: kids.map((child) => this.#subtreeSummary(child, maxDepth, depth + 1)) };
  }

  /* ─────────────────────────── reading ─────────────────────────── */

  getBasicInfo(args = {}) {
    const { app, document: doc } = this;
    const root = this.#root(args?.pageId);
    const pageId = this.#pageIdOf(root);
    const page = doc.getPage(pageId);
    const artboards = layers(root).filter(isArtboard);
    const nodeCount = root.querySelectorAll('[data-node-id]').length + 1;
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
      artboards: artboards.map((el) => this.#describe(el)),
      components,
      ...(components.length ? { guides: ['components/using'] } : {}),
      fontFamilies: [...new Set([root, ...root.querySelectorAll('[data-node-id]')].map((el) => getComputedStyle(el).fontFamily))].slice(0, 12),
      tokens: { items: tokens },
      tokensCount: tokens.length
    };
  }

  #describeNodeDetailed(el, pageId) {
    const comp = el.matches(INSTANCE) ? this.document.getComponent(el.dataset.componentRef) : null;
    if (comp) recordOverrides(this.app.scene, this.document, el);
    const artboard = el.closest('.paper-artboard');
    return {
      ...this.#describe(el),
      pageId,
      parentId: el.parentElement?.closest('[data-node-id]')?.dataset.nodeId || pageId,
      childIds: layers(el).map((child) => child.dataset.nodeId),
      artboardId: artboard ? artboard.dataset.nodeId || null : pageId,
      ...(comp && { props: { ...comp.props, ...instanceProps(el) }, overrides: this.document.getOverrides(el.dataset.nodeId) || {} }),
      ...(el.dataset.shader && { shaderProps: shaderPropsOf(el) })
    };
  }

  getNodeInfo(args = {}) {
    const nodes = [];
    const notFound = [];
    for (const id of args.nodeIds) {
      const found = this.#lookup(String(id ?? '').trim());
      if (!found) { notFound.push(id); continue; }
      nodes.push(this.#describeNodeDetailed(found.el, found.pageId));
    }
    return { ok: true, nodes, notFound };
  }

  #styles(el) {
    return Object.fromEntries(styleDeclarations(el, true).map(([prop, value]) => [camel(prop), value]));
  }

  getChildren(args = {}) {
    const parents = [];
    const notFound = [];
    for (const id of args.nodeIds) {
      const key = String(id ?? '').trim();
      const page = this.document.getPage(key);
      if (page && !page.divider) {
        const root = this.#root(page.id);
        parents.push({ nodeId: page.id, pageId: page.id, children: this.#list(root, 1) });
        continue;
      }
      const found = this.#lookup(key);
      if (!found) { notFound.push(id); continue; }
      parents.push({ nodeId: found.el.dataset.nodeId, pageId: found.pageId, children: this.#list(found.el, 1) });
    }
    if (!parents.length && notFound.length) throw new Error(`Node not found: ${notFound.join(', ')}`);
    return { ok: true, parents, notFound };
  }

  getTreeSummary(args = {}) {
    const { nodeIds, depth } = args;
    const limitDepth = finite(depth) ? Math.max(0, Math.min(10, Number(depth))) : 3;
    const summaries = [];
    const notFound = [];
    for (const id of nodeIds.slice(0, 20)) {
      const key = String(id ?? '').trim();
      const page = this.document.getPage(key);
      if (page && !page.divider) {
        const root = this.#root(page.id);
        const children = layers(root).map((child) => this.#subtreeSummary(child, limitDepth, 1));
        const summary = [`${page.title} (${page.id})`, ...layers(root).map((child) => this.#summaryText(child, 1, limitDepth))].join('\n');
        summaries.push({ nodeId: page.id, id: page.id, name: page.title, type: 'page', pageId: page.id, summary, depth: limitDepth, children });
        continue;
      }
      const found = this.#lookup(key);
      if (!found) { notFound.push(id); continue; }
      const tree = this.#subtreeSummary(found.el, limitDepth, 0);
      summaries.push({ ...tree, pageId: found.pageId, depth: limitDepth });
    }
    if (!summaries.length && notFound.length) throw new Error(`Node not found: ${notFound.join(', ')}`);
    return { ok: true, summaries, notFound };
  }

  #normalizeColor(val) {
    const s = String(val ?? '').trim();
    if (!s || !CSS.supports('color', s)) return null;
    return this.#computedColor(s);
  }

  #matchesStyleFilter(el, { styleName, styleValue }) {
    const cs = getComputedStyle(el);
    const authored = {};
    for (const prop of el.style) authored[prop] = el.style.getPropertyValue(prop).trim();
    const rawDecls = [];
    for (const [prop, value] of Object.entries(authoredStyleMap(el))) rawDecls.push([prop, value]);
    for (const [prop, value] of rawDecls) if (!(prop in authored)) authored[prop] = value;
    const candidates = new Set([...Object.keys(authored)]);
    for (const prop of Object.keys(authored)) {
      for (const expanded of expandShorthandProperties(prop)) candidates.add(expanded);
    }
    if (styleName && !styleName.includes('*')) {
      candidates.add(cssProperty(styleName));
    } else {
      for (const [p] of styleDeclarations(el, true)) candidates.add(p);
      ['color', 'background-color', 'border-color', 'fill', 'stroke', 'font-family', 'font-size', 'font-weight', 'padding', 'gap', 'display', 'border-radius', 'opacity'].forEach((p) => candidates.add(p));
    }
    const wantedColor = styleValue && !styleValue.includes('*') && !/^var\(|^--/.test(styleValue.trim()) ? this.#normalizeColor(styleValue) : null;
    const tokenNeedle = styleValue ? styleValue.trim().replace(/^var\(\s*(--[\w-]+)\s*\)$/, '$1') : null;
    const isTokenQuery = Boolean(tokenNeedle && tokenNeedle.startsWith('--'));
    for (const prop of candidates) {
      const normalizedProp = prop.startsWith('--') ? prop : prop.toLowerCase();
      if (styleName) {
        const camelName = camel(normalizedProp);
        if (!wildcardMatch(styleName, normalizedProp) && !wildcardMatch(styleName, camelName)) continue;
      }
      const rawValues = [];
      if (authored[normalizedProp]) rawValues.push(authored[normalizedProp]);
      for (const [rawProp, rawValue] of rawDecls) if (shorthandCovers(rawProp, normalizedProp)) rawValues.push(rawValue);
      const rawAuthored = rawValues.join(' ');
      const computed = cs.getPropertyValue(normalizedProp).trim() || el.getAttribute(normalizedProp) || '';
      if (!styleValue) {
        if (rawAuthored || computed) return true;
        continue;
      }
      if (isTokenQuery) {
        if (rawValues.some((value) => value.includes(`var(${tokenNeedle})`) || value.includes(tokenNeedle))) return true;
        continue;
      }
      if (wildcardMatch(styleValue, computed) || rawValues.some((value) => value && wildcardMatch(styleValue, value))) return true;
      if (wantedColor && computed && this.#normalizeColor(computed) === wantedColor) return true;
    }
    return false;
  }

  #location(el, pageId) {
    const page = this.document.getPage(pageId);
    const parts = [];
    if (page) parts.push(page.title);
    const ancestors = [];
    for (let parent = el.parentElement?.closest('[data-node-id]'); parent; parent = parent.parentElement?.closest('[data-node-id]')) {
      if (isArtboard(parent) || parent.dataset.label || parent.matches(INSTANCE)) ancestors.unshift(parent.dataset.label || parent.dataset.componentRef || parent.dataset.nodeId);
    }
    parts.push(...ancestors);
    return parts.length ? parts.join(' › ') : undefined;
  }

  findNodes(args = {}) {
    const { name, textValue, filters, componentId, nodeId, pageId } = args;

    let scopes = [];
    if (nodeId) {
      const page = this.document.getPage(nodeId);
      if (page && !page.divider) {
        scopes = [{ pageId: page.id, els: [...this.#root(page.id).querySelectorAll('[data-node-id]')] }];
      } else {
        const found = this.#find(nodeId);
        scopes = [{ pageId: found.pageId, els: [found.el, ...found.el.querySelectorAll('[data-node-id]')] }];
      }
    } else if (pageId) {
      const root = this.#root(pageId);
      scopes = [{ pageId: this.#pageIdOf(root), els: [...root.querySelectorAll('[data-node-id]')] }];
    } else {
      scopes = this.#pages().map((pid) => ({ pageId: pid, els: [...this.#root(pid).querySelectorAll('[data-node-id]')] }));
    }

    const matches = [];
    for (const scope of scopes) {
      for (const el of scope.els) {
        if (!isLayer(el)) continue;
        const desc = { ...this.#describe(el), pageId: scope.pageId };
        if (name && !wildcardMatch(name, desc.name)) continue;
        if (textValue && (!desc.textContent || !wildcardMatch(textValue, desc.textContent))) continue;
        if (componentId) {
          const ref = el.dataset.componentRef || '';
          const comp = ref ? this.document.getComponent(ref) : null;
          if (ref !== componentId && comp?.id !== componentId && comp?.name !== componentId) continue;
        }
        const filterHits = Array.isArray(filters) ? filters.filter((f) => this.#matchesStyleFilter(el, f)) : [];
        if (Array.isArray(filters) && filters.length && filterHits.length !== filters.length) continue;
        const matched = [];
        if (textValue !== undefined) matched.push({ textValue });
        if (componentId !== undefined) matched.push({ componentId });
        for (const f of filterHits) matched.push({ styleName: f.styleName, styleValue: f.styleValue });
        const board = el.closest('.paper-artboard');
        matches.push({
          ...desc,
          matched,
          parentId: el.parentElement?.closest('[data-node-id]')?.dataset.nodeId || scope.pageId,
          artboardId: board ? board.dataset.nodeId || null : scope.pageId,
          location: this.#location(el, scope.pageId)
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

  getSelection() {
    const { app } = this;
    const many = app.tools.multiSelected.filter((el) => el.isConnected);
    const selected = many.length ? many : [app.scene.selectedEl].filter((el) => el?.isConnected);
    const selectedNodes = selected.map((el) => {
      const info = { ...this.#describe(el), pageId: app.activePage };
      const artboard = el.closest('.paper-artboard');
      return { ...info, artboardId: artboard ? artboard.dataset.nodeId || null : null, artboardName: artboard?.dataset.label || null };
    });
    const telemetry = this.mcpGetSelection();
    return { ...telemetry, selection: selectedNodes, selectedNodes, count: selectedNodes.length };
  }

  mcpGetSelection() { return JSON.parse(/** @type {McpBridgeWindow} */ (/** @type {unknown} */ (window)).__paperBridge.mcpGetSelection()); }

  mcpGetTree() { return JSON.parse(/** @type {McpBridgeWindow} */ (/** @type {unknown} */ (window)).__paperBridge.mcpGetTree()); }

  getPencilTelemetry() { return this.mcpGetSelection().pencilHover; }

  #stylesForEl(el) {
    const linked = [...el.style].filter((prop) => el.style.getPropertyValue(prop).includes('var('));
    return {
      nodeId: el.dataset.nodeId,
      styles: this.#styles(el),
      ...(linked.length && { tokens: Object.fromEntries(linked.map((prop) => [camel(prop), el.style.getPropertyValue(prop)])) })
    };
  }

  getComputedStyles(args = {}) {
    const nodes = [];
    const notFound = [];
    const styles = {};
    for (const id of args.nodeIds) {
      const key = String(id ?? '').trim();
      const found = this.#lookup(key);
      if (!found) { notFound.push(id); styles[key] = null; continue; }
      const entry = this.#stylesForEl(found.el);
      nodes.push(entry);
      styles[key] = entry.styles;
    }
    return { ok: true, nodes, notFound, styles };
  }

  getFillImage({ nodeId, includeData = true }) {
    const { el } = this.#find(nodeId);
    const layer = fillLayers(getComputedStyle(el).backgroundImage).find((fill) => /^url\(/.test(fill));
    const src = el.tagName === 'IMG' ? el.getAttribute('src') : layer?.match(/^url\(["']?(.*?)["']?\)$/)?.[1];
    if (!src) return { ok: true, nodeId, image: null };
    const embedded = src.startsWith('data:');
    let mimeType = null;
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
        ...(mimeType && { mimeType }),
        ...(data && includeData && { data }),
        ...(embedded && { bytes: Math.round((data?.length || src.length) * 0.75) }),
        ...((!embedded || includeData) && { src })
      }
    };
  }

  #ensureGoogleFont(fontFamilyValue) {
    if (!fontFamilyValue) return;
    const protocol = typeof window !== 'undefined' && window.location ? window.location.protocol : '';
    if (this.app?.isNativeHost || protocol === 'paper-app:' || protocol === 'file:') return;
    const parts = String(fontFamilyValue).split(',').map((s) => s.trim().replace(/^["']|["']$/g, ''));
    for (const part of parts) {
      const canonical = GOOGLE_FONT_MAP.get(part.toLowerCase());
      if (!canonical || LOADED_GOOGLE_FONTS.has(canonical)) continue;
      LOADED_GOOGLE_FONTS.add(canonical);
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(canonical).replace(/%20/g, '+')}:ital,wght@0,300;0,400;0,500;0,600;0,700;1,400&display=swap`;
      document.head.appendChild(link);
    }
  }

  getFontFamilyInfo(args = {}) {
    const ctx = document.createElement('canvas').getContext('2d');
    const width = (stack) => { ctx.font = `72px ${stack}`; return ctx.measureText('mmmmwwwwlli0O&Qg').width; };
    const hasLocal = (name) => ['monospace', 'serif'].some((base) => width(`${JSON.stringify(name)}, ${base}`) !== width(base));
    const names = args.familyNames.map((n) => String(n || '').trim().replace(/["\\]/g, '')).filter(Boolean);
    // Google Fonts need the network. The native app is offline over paper-app://, so a Google-only family is not available there.
    const protocol = typeof window !== 'undefined' && window.location ? window.location.protocol : '';
    const offlineHost = this.app?.isNativeHost || protocol === 'paper-app:' || protocol === 'file:';
    const online = !offlineHost && (typeof navigator === 'undefined' || navigator.onLine !== false);
    const weights = [300, 400, 500, 600, 700];
    const styles = ['normal', 'italic'];
    const errors = [];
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

  /* ─────────────────────────── writing ─────────────────────────── */

  #fragment(html) {
    const fragment = safeFragment(this.app.scene, html);
    /** @type {NodeListOf<HTMLElement>} */ (fragment.querySelectorAll(INSTANCE)).forEach((el) => {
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

  #idsWithin(nodes) {
    const ids = [];
    for (const node of nodes) {
      if (!node) continue;
      if (node.dataset?.nodeId) ids.push(node.dataset.nodeId);
      node.querySelectorAll?.('[data-node-id]').forEach((child) => ids.push(child.dataset.nodeId));
    }
    return [...new Set(ids.filter(Boolean))];
  }

  #createdNodeRows(ids) {
    return ids.map((id) => {
      const info = this.#describe(this.#lookup(id).el);
      return {
        id, nodeId: id, name: info.name, component: info.component,
        x: info.x, y: info.y, worldX: info.worldX, worldY: info.worldY, width: info.width, height: info.height
      };
    });
  }

  /**
   * @param {any} root
   * @param {{ id?: string, name?: string, x?: number, y?: number, width?: number, height?: number, background?: string | null }} options
   * @param {any} [fragment]
   */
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

  createArtboard(args = {}) {
    const root = this.#root(args.pageId);
    const { name, styles } = args;
    const styleObj = styles && typeof styles === 'object' && !Array.isArray(styles) ? styles : null;
    const width = styleObj ? parsePxNumber(styleObj.width) : undefined;
    const height = styleObj ? parsePxNumber(styleObj.height) : undefined;
    const bg = styleObj?.backgroundColor ?? styleObj?.background;
    if (styleObj?.width != null && Number.isFinite(width) && width <= 0) throw new Error('width must be more than 0.');
    if (styleObj?.height != null && Number.isFinite(height) && height <= 0) throw new Error('height must be more than 0.');
    const el = this.#newArtboard(root, {
      name,
      ...(Number.isFinite(width) && { width }),
      ...(Number.isFinite(height) && { height }),
      ...(typeof bg === 'string' && CSS.supports('background-color', bg) && { background: bg })
    }, null);
    if (styleObj) this.#applyElementStyles(el, styleObj, { display: 'flex', flexDirection: 'column' });
    root.append(el);
    this.#touch(el);
    return { ok: true, ...this.#describe(el), id: el.dataset.nodeId, pageId: this.#pageIdOf(el), parentId: null };
  }

  #asChild(el) {
    el.classList.remove('paper-artboard');
    if (!el.getAttribute('class')) el.removeAttribute('class');
    el.querySelector(':scope > .ab-label')?.remove();
    for (const prop of ['left', 'top', 'position']) el.style.removeProperty(prop);
  }

  /** The element that takes children written into `el`: an instance takes them in its slot, in place of the slot's fallback */
  #container(el, slotName = null, replaceSlot = false) {
    if (!el.matches(INSTANCE) && !el.dataset.slot) return el;
    const instance = el.closest(INSTANCE);
    if (!instance) return el;
    const slots = [...instance.querySelectorAll('[data-slot]')].filter((s) => s.closest(INSTANCE) === instance);
    let slot = null;
    if (slotName) {
      slot = slots.find((s) => s.dataset.slot === slotName)
        || (slotName === 'children' ? slots.find((s) => s.dataset.slot === 'default') : null)
        || (slotName === 'default' ? slots.find((s) => s.dataset.slot === 'children') : null);
      if (!slot) throw new Error(`Slot "${slotName}" not found on component instance ${instance.dataset.nodeId}.`);
    } else {
      slot = el.dataset.slot ? el : slots.find((s) => /^(default|children)$/.test(s.dataset.slot)) || (slots.length === 1 ? slots[0] : null);
    }
    if (!slot) return el;
    recordOverrides(this.app.scene, this.document, instance);
    if (replaceSlot || !slotIsCustom(instance, slot.dataset.slot)) slot.replaceChildren();
    return slot;
  }

  writeHtml(args = {}) {
    const { targetNodeId, mode, slot, nodeId, name, id } = args;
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

    // Paper Desktop exact semantics: targetNodeId + mode ('insert-children' | 'replace') + optional slot
    if (targetNodeId) {
      const page = this.document.getPage(targetNodeId);
      if (page && !page.divider) {
        if (slot) throw new Error(`Slot "${slot}" not found: target ${targetNodeId} is not a component instance.`);
        const root = this.#root(page.id);
        const ab = this.#newArtboard(root, { ...args, id: this.#newId(id) }, fragment);
        root.append(ab);
        this.#touch(ab);
        const made = this.#idsWithin([ab]);
        return { ok: true, ...this.#describe(ab), id: ab.dataset.nodeId, nodeIds: made, createdNodes: this.#createdNodeRows(made), pageId: page.id };
      }
      const { el: found, pageId } = this.#find(targetNodeId);
      if (slot) {
        if (!found.matches(INSTANCE) && !found.closest(INSTANCE)) {
          throw new Error(`Slot "${slot}" not found: target ${targetNodeId} is not a component instance.`);
        }
        const slotEl = this.#container(found, slot, mode === 'replace');
        slotEl.append(fragment);
        this.#touch(found);
        const made = this.#idsWithin(added);
        return { ok: true, nodeId: found.dataset.nodeId, slot, nodeIds: made, createdNodes: this.#createdNodeRows(made), parentId: found.dataset.nodeId, pageId };
      }
      if (mode === 'replace') {
        const wasArtboard = isArtboard(found);
        const prevLeft = found.style.left;
        const prevTop = found.style.top;
        const prevLabel = found.dataset.label;
        const parent = found.parentElement;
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
          asArtboard(added[0], { name: name || /** @type {HTMLElement} */ (added[0]).dataset.label || prevLabel || 'Artboard', x: at.x, y: at.y });
          copyMissingGeometry(added[0]);
          found.replaceWith(added[0]);
        } else if (wasArtboard) {
          // Pages hold artboards, so several layers get a new one around them, where the old one was
          const board = this.#newArtboard(parent, { name: name || prevLabel || 'Artboard', x: at.x, y: at.y }, fragment);
          if (prevGeometry.width) board.style.width = prevGeometry.width;
          if (prevGeometry.height) board.style.height = prevGeometry.height;
          else if (prevGeometry.minHeight) board.style.minHeight = prevGeometry.minHeight;
          if (prevGeometry.background) board.style.background = prevGeometry.background;
          if (prevGeometry.backgroundColor) board.style.backgroundColor = prevGeometry.backgroundColor;
          if (prevGeometry.backgroundImage) board.style.backgroundImage = prevGeometry.backgroundImage;
          found.replaceWith(board);
          this.#touch(parent);
          const made = this.#idsWithin([board]);
          return { ok: true, replacedNodeId: targetNodeId, nodeId: board.dataset.nodeId, nodeIds: made, createdNodes: this.#createdNodeRows(made), pageId };
        } else {
          found.replaceWith(fragment);
        }
        this.#touch(parent);
        const primary = /** @type {HTMLElement | undefined} */ (added[0])?.dataset.nodeId || targetNodeId;
        const made = this.#idsWithin(added);
        return { ok: true, replacedNodeId: targetNodeId, nodeId: primary, nodeIds: made, createdNodes: this.#createdNodeRows(made), pageId };
      }
      assertCanHoldLayers(found);
      const container = this.#container(found);
      container.append(fragment);
      if (name) this.#rename(found, name);
      this.#touch(found);
      const made = this.#idsWithin(added);
      return { ok: true, nodeId: /** @type {HTMLElement | undefined} */ (added[0])?.dataset.nodeId || found.dataset.nodeId, nodeIds: made, createdNodes: this.#createdNodeRows(made), parentId: found.dataset.nodeId, pageId };
    }

    const target = this.tool === 'paper_write_html' ? id : nodeId;
    if (!target) throw new Error('targetNodeId is required.');
    const found = this.#find(target).el;
    assertCanHoldLayers(found);
    const el = this.#container(found);
    const keep = [...el.children].filter((child) => child.matches('.ab-label, canvas.paper-gl-canvas'));
    el.replaceChildren(...keep);
    el.append(fragment);
    if (name) this.#rename(found, name);
    this.#touch(found);
    const made = this.#idsWithin(added);
    return { ok: true, nodeId: found.dataset.nodeId, nodeIds: made, createdNodes: this.#createdNodeRows(made), parentId: el.dataset.nodeId, pageId: this.#pageIdOf(found) };
  }

  #toHtml(fragment) {
    const holder = document.createElement('div');
    holder.append(fragment);
    return holder.innerHTML;
  }

  /**
   * @param {Element} el
   * @param {Record<string, any>} styles
   * @param {Record<string, any>} [defaults]
   */
  #applyElementStyles(el, styles, defaults = {}) {
    const wanted = Object.fromEntries(Object.entries(styles).map(([key, value]) => (
      typeof value === 'number' && !CSS.supports(cssProperty(key), String(value)) ? [key, `${value}px`] : [key, value])));
    const normalized = { ...defaults, ...wanted };
    const invalid = invalidStyles(normalized);
    if (invalid.length) throw new Error(`Nothing was changed. Not valid CSS here: ${invalid.join('; ')}`);
    applyStyles(el, normalized);
    if (normalized.fontFamily || normalized['font-family']) this.#ensureGoogleFont(normalized.fontFamily || normalized['font-family']);
    if (isArtboard(el) && 'height' in normalized && !('minHeight' in normalized) && !('min-height' in normalized)) /** @type {HTMLElement} */ (el).style.removeProperty('min-height');
    return normalized;
  }

  #applyStylesOne(nodeId, styles) {
    const { el } = this.#find(nodeId);
    const wanted = this.#applyElementStyles(el, styles);
    this.#touch(el);
    return { nodeId, styles: wanted, ...this.#rect(el) };
  }

  updateStyles(args = {}) {
    if (Array.isArray(args.updates)) {
      const updated = [];
      for (const item of args.updates) {
        const ids = Array.isArray(item.nodeIds) ? item.nodeIds : [item.nodeId].filter(Boolean);
        for (const id of ids) updated.push({ nodeId: id, ...this.#applyStylesOne(id, item.styles || {}) });
      }
      return { ok: true, updated, updates: updated };
    }
    return { ok: true, ...this.#applyStylesOne(args.nodeId, args.styles || {}) };
  }

  #setTextOne(nodeId, rawValue, isHtml = false) {
    const { el } = this.#find(nodeId);
    if (/^(img|svg|input|canvas)$/i.test(el.tagName)) throw new Error(`${nodeId} is a <${el.tagName.toLowerCase()}>, which has no text.`);
    if (layers(el).length && !isHtml) throw new Error(`${nodeId} contains other layers. Set the text of the layer inside it: ${layers(el).map((n) => n.dataset.nodeId).join(', ')}`);
    const keep = [...el.children].filter((child) => child.matches('.ab-label, canvas, [data-shader-chip]'));
    const text = String(rawValue ?? '');
    if (isHtml && /<[a-z!/]/i.test(text)) {
      const fragment = safeFragment(this.app.scene, text);
      cleanRichTextFragment(fragment);
      el.replaceChildren(...keep, fragment);
    } else {
      el.replaceChildren(...keep, text);
    }
    this.#touch(el);
    return { nodeId, text: el.textContent };
  }

  setTextContent(args = {}) {
    const valueOf = (u) => (u.html !== undefined ? u.html : u.textContent);
    const isHtml = (u) => u.html !== undefined;
    const updated = args.updates.map((u) => this.#setTextOne(u.nodeId, valueOf(u), isHtml(u)));
    return { ok: true, updated, updates: updated };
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

  duplicateNodes(args = {}) {
    const specs = args.nodes.map((n) => ({ id: n.id, parentId: n.parentId ?? null }));
    const resolved = specs.map((spec) => ({
      ...spec,
      el: this.#find(spec.id).el,
      targetParent: spec.parentId
        ? (this.document.getPage(spec.parentId) ? this.#root(spec.parentId) : this.#container(this.#find(spec.parentId).el))
        : null
    }));
    const idMap = {};
    const nodeIds = [];
    const results = resolved.map(({ id, el, targetParent, parentId }) => {
      const { clone, ids } = copyLayer(el);
      Object.assign(idMap, ids);
      if (targetParent) {
        if (targetParent.classList.contains('canvas-world') && !isArtboard(clone)) {
          clone.style.width = px(el.offsetWidth);
          asArtboard(clone, { name: `${el.dataset.label || 'Frame'} Copy`, ...this.#freeSpot(targetParent) });
        } else if (!targetParent.classList.contains('canvas-world') && isArtboard(clone)) {
          this.#asChild(clone);
        } else if (isArtboard(clone)) {
          this.#rename(clone, `${el.dataset.label || 'Frame'} Copy`);
          const spot = this.#freeSpot(targetParent);
          clone.style.left = px(spot.x);
          clone.style.top = px(spot.y);
        }
        targetParent.append(clone);
        this.#touch(targetParent);
      } else {
        if (isArtboard(el)) {
          this.#rename(clone, `${el.dataset.label || 'Frame'} Copy`);
          clone.style.left = px((parseFloat(el.style.left) || 0) + el.offsetWidth + 40);
          clone.style.top = px(parseFloat(el.style.top) || 0);
        }
        el.after(clone);
        this.#touch(el);
      }
      nodeIds.push(clone.dataset.nodeId);
      const clonedInfo = this.#describe(clone);
      const descendantIdMap = {};
      for (const [from, to] of Object.entries(ids)) if (from !== id) descendantIdMap[from] = to;
      return {
        sourceId: id, newId: clone.dataset.nodeId, nodeId: clone.dataset.nodeId,
        name: clonedInfo.name, component: clonedInfo.component,
        x: clonedInfo.x, y: clonedInfo.y, worldX: clonedInfo.worldX, worldY: clonedInfo.worldY,
        parentId: parentId || clone.parentElement?.closest('[data-node-id]')?.dataset.nodeId || this.#pageIdOf(clone),
        descendantIdMap
      };
    });
    return { ok: true, duplicated: specs.map((s) => s.id), nodeIds, nodes: results, idMap };
  }

  #resolveMoveParent(parentId, sourceEl) {
    if (parentId === 'root') return this.#root(this.#pageIdOf(sourceEl));
    if (this.document.getPage(parentId)) return this.#root(parentId);
    return this.#container(this.#find(parentId).el);
  }

  moveNodes(args = {}) {
    const affected = new Set();
    const results = [];
    const fitToParent = (el, parent) => {
      const toPage = parent.classList.contains('canvas-world');
      if (toPage && !isArtboard(el)) {
        el.style.width = px(el.offsetWidth);
        asArtboard(el, { name: el.dataset.label || 'Frame', ...this.#freeSpot(parent) });
      } else if (!toPage && isArtboard(el)) this.#asChild(el);
    };
    for (const op of args.moves) {
      const { el } = this.#find(op.nodeId);
      const oldParent = el.parentElement;
      if (oldParent) affected.add(oldParent);
      this.#touch(el);
      let destParent;
      if (op.before || op.after) {
        const sibId = op.before || op.after;
        if (sibId === op.nodeId) throw new Error('Cannot move a node relative to itself.');
        const { el: sib } = this.#find(sibId);
        destParent = sib.parentElement;
        if (!destParent) throw new Error(`Sibling ${sibId} has no parent.`);
        if (el.contains(destParent)) throw new Error('A layer can\'t be moved into itself.');
        fitToParent(el, destParent);
        if (op.before) sib.before(el); else sib.after(el);
      } else {
        destParent = this.#resolveMoveParent(op.parentId ?? op.targetParentId ?? 'root', el);
        assertCanHoldLayers(destParent);
        if (el.contains(destParent)) throw new Error('A layer can\'t be moved into itself.');
        fitToParent(el, destParent);
        const siblings = layers(destParent).filter((s) => s !== el);
        const at = finite(op.index) ? Math.max(0, Math.min(siblings.length, Math.round(Number(op.index)))) : siblings.length;
        if (siblings[at]) siblings[at].before(el); else destParent.append(el);
      }
      this.#touch(el);
      affected.add(destParent);
      const index = layers(destParent).indexOf(el);
      const resolvedParentId = destParent.classList.contains('canvas-world') ? this.#pageIdOf(el) : destParent.dataset.nodeId;
      results.push({ nodeId: op.nodeId, parentId: resolvedParentId, index, pageId: this.#pageIdOf(el) });
    }
    const affectedParents = [...affected].map((p) => ({
      parentId: p.classList.contains('canvas-world') ? this.#pageIdOf(p) : p.dataset.nodeId,
      childIds: layers(p).map((c) => c.dataset.nodeId)
    }));
    return { ok: true, moves: results, results, moved: args.moves.map((m) => m.nodeId), affectedParents };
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

  #updatePropsOne(nodeId, props, resetProps = []) {
    const { el } = this.#find(nodeId);
    const isShader = Boolean(el.dataset.shader && !el.matches(INSTANCE));
    const merged = { ...(props || {}) };
    if (Array.isArray(resetProps)) {
      for (const key of resetProps) {
        if (!isShader) { merged[key] = null; continue; }
        if (key === 'tintHex' || key === 'tint' || key === 'color') merged.tintHex = 'default';
        else if (key === 'type' || key === 'shader' || key === 'componentName') merged.type = 'fluted-glass';
        else if (['angle', 'tilt', 'speed', 'intensity', 'scale'].includes(key)) merged[key] = shaderDefaults(el.dataset.shader)[key];
        else merged[key] = null;
      }
    }
    let result;
    if (isShader) result = this.#updateShader(el, merged);
    else {
      const instance = el.closest(INSTANCE);
      const comp = instance && this.document.getComponent(instance.dataset.componentRef);
      result = comp ? this.#updateInstance(instance, comp, merged) : this.#updateBuiltIn(el, merged);
    }
    this.#touch(this.#find(result.nodeId).el);
    return result;
  }

  updateProps(args = {}) {
    const updated = [];
    for (const item of args.updates) {
      for (const id of item.nodeIds) updated.push(this.#updatePropsOne(id, item.props, item.resetProps));
    }
    return { ok: true, updated };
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
    return { ok: true, nodeId: el.dataset.nodeId, props: { ...shaderPropsOf(el), ...live } };
  }

  #updateInstance(instance, comp, props) {
    const problem = componentPropsError(comp, Object.keys(props));
    if (problem) throw new Error(problem);
    const next = { ...ownProps(instance, comp), ...props };
    for (const key of Object.keys(next)) if (next[key] === null) delete next[key];
    recordOverrides(this.app.scene, this.document, instance);
    const el = redrawInstance(this.app.scene, this.document, instance, next);
    return { ok: true, nodeId: /** @type {HTMLElement} */ (el).dataset.nodeId, componentId: comp.id, props: { ...comp.props, ...next } };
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
  resetOverrides({ nodeIds = [] } = {}) {
    for (const id of nodeIds) {
      const instance = this.#find(id).el.closest(INSTANCE);
      this.#touch(redrawInstance(this.app.scene, this.document, instance));
    }
    return { ok: true, reset: nodeIds };
  }

  applyShader({ nodeId, shader, angle, tilt }) {
    const { el } = this.#find(nodeId);
    this.app.scene.applyShaderToNode(el, shader, angle, tilt, true);
    this.#touch(el);
    return { ok: true };
  }

  /* ─────────────────────────── code and files ─────────────────────────── */

  /**
   * The layers a read is about: the ones named, else the page named, else the selection, else the whole page
   * @param {{ nodeId?: string, nodeIds?: string[], pageId?: string }} options
   * @param {boolean} [useSelection]
   */
  #targets({ nodeId, nodeIds, pageId }, useSelection = true) {
    const ids = [...new Set([...(nodeIds || []), nodeId].filter(Boolean))];
    if (ids.length) return ids.map((id) => this.#find(id).el);
    const selected = this.app.scene.selectedEl;
    if (useSelection && !pageId && selected?.isConnected) return [selected];
    const boards = layers(this.#root(pageId));
    if (!boards.length) throw new Error('This page is empty.');
    return boards;
  }

  #inlineJsx(el, opts = {}) {
    return layerToJsx(el, {
      doc: this.document,
      scene: this.app.scene,
      includeRootPositioning: Boolean(opts.includeRootPositioning),
      expandInstances: Boolean(opts.expandInstances)
    });
  }

  getJsx(args = {}) {
    const tailwind = args.styles === 'tailwind';
    const codeOptions = { includeRootPositioning: Boolean(args.includeRootPositioning) };
    return this.#targets(args).map((el) => (tailwind ? serializeCode(el, 'tailwind', codeOptions) : this.#inlineJsx(el, args))).join('\n\n');
  }

  exportJsx(args = {}) {
    const inline = args.styles === 'inline';
    return this.#targets(args).map((el) => (inline ? this.#inlineJsx(el, args) : serializeCode(el, 'tailwind'))).join('\n\n');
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
      const [el] = this.#targets(args);
      return [{ el, format: 'png', scale: args.scale || 1, region: args.region }];
    }
    if (args.nodes === 'nodes-with-exports-only') {
      const root = this.#root(args.pageId);
      const marked = [...root.querySelectorAll('[data-export]')].filter(isLayer);
      const targets = marked.length ? marked : layers(root).filter(isArtboard);
      return targets.map((el) => ({ el, format: el.dataset.exportFormat || 'png', scale: el.dataset.exportScale || '2x' }));
    }
    return Object.entries(args.nodes).flatMap(([id, jobs]) => (Array.isArray(jobs) && jobs.length ? jobs : [{}])
      .map((job) => ({ el: this.#find(id).el, format: job.format || 'png', scale: job.scale })));
  }

  /** @returns {McpToolResult | Promise<McpToolResult>} */
  #runExport(name, args) {
    this.app.syncDocument();
    ensureIds(this.app.worldEl);
    try {
      const files = this.#exportJobs(name, args).map((job) => {
        const format = String(job.format).toLowerCase().replace('jpeg', 'jpg');
        const { el } = job;
        const file = { nodeIds: [el.dataset.nodeId], format, width: el.offsetWidth, height: el.offsetHeight };
        if (job.region) Object.assign(file, regionInside(job.region, file));
        const base = fileName(el.dataset.label);
        if (format === 'pdf') throw new Error('PDFs are made on the iPad. Pass nodeIds, or use export_combined_pdf.');
        if (!TEXT_EXPORTS[format]) {
          if (!['png', 'jpg', 'webp'].includes(format)) throw new Error(`Can't export "${job.format}".`);
          exportScale(job.scale, file.width, file.height);
          return /** @type {Record<string, any>} */ ({ ...file, fileName: `${base}.${format}`, svg: cropSvg(this.layerSvg(el), job.region && file), scale: job.scale });
        }
        const [ext, mimeType] = TEXT_EXPORTS[format];
        const text = format === 'svg' ? this.layerSvg(el).svg : serializeCode(el, format === 'jsx' ? 'tailwind' : format);
        return /** @type {Record<string, any>} */ ({ ...file, fileName: `${base}.${ext}`, mimeType, text });
      });
      this.#closePages(false);
      if (files.every((file) => file.text != null)) return this.#exportResult(files, name);
      return Promise.all(files.map(async (file) => (file.svg ? { ...file, ...(await rasterize(file.svg, file.format, file.scale)) } : file)))
        .then((done) => this.#exportResult(done, name))
        .catch((err) => errorResult(err.message));
    } catch (err) {
      this.#closePages(false);
      return errorResult(err.message);
    }
  }

  /** @param {Array<Record<string, any>>} files @param {string} name @returns {McpToolResult} */
  #exportResult(files, name) {
    const rows = files.map(({ svg, scale, text, data, ...file }) => /** @type {Record<string, any>} */ ({ ...file, bytes: text != null ? new Blob([text]).size : Math.floor(data.length * 0.75) }));
    const contents = files.map((f) => /** @type {McpContent} */ (f.text != null ? { type: 'text', text: f.text } : { type: 'image', data: f.data, mimeType: f.mimeType }));
    if (name === 'get_screenshot') {
      return { content: [{ type: 'text', text: JSON.stringify({ ok: true, ...rows[0] }) }, ...contents] };
    }
    const exports = rows.map((row) => ({
      nodeId: row.nodeIds?.[0] ?? row.nodeId,
      nodeIds: row.nodeIds,
      filePath: row.fileName,
      fileName: row.fileName,
      format: row.format,
      mimeType: row.mimeType,
      width: row.width,
      height: row.height,
      bytes: row.bytes
    }));
    const summary = { ok: true, files: rows, exports };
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
    return recordOverrides(this.app.scene, this.document, instance) > 0;
  }

  setProps(instance, props) { return this.#updateInstance(instance, this.document.getComponent(instance.dataset.componentRef), props); }

  resetInstance(instance) {
    recordOverrides(this.app.scene, this.document, instance);
    this.document.resetOverrides(instance.dataset.nodeId);
    return redrawInstance(this.app.scene, this.document, instance);
  }

  /** Puts an instance on the canvas as an artboard and returns it */
  /**
   * @param {string} componentId
   * @param {{ x?: number, y?: number }} [options]
   */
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
