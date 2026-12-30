/**
 * What the MCP tools do on the real canvas. createMcpDispatcher() checks arguments and calls the hooks below. callTool() makes
 * each call one undo step, or no change at all when it fails. Hooks throw an Error to explain what went wrong.
 * Tools reach every page: pages that aren't on screen are opened in a hidden host for the length of one call.
 *
 * This file is the coordinator: it owns call transactions, token/page persistence, undo steps and the dispatcher.
 * The canvas work is split into focused modules under `mcp/adapter-*.js`:
 * - `mcp/adapter-core.js`       page hosts, node lookup, geometry and layer descriptions
 * - `mcp/adapter-read.js`       inspection, search, selection telemetry and font queries
 * - `mcp/adapter-styles.js`     computed styles, style filters, style writes and Google Fonts
 * - `mcp/adapter-write.js`      artboards, markup, text, rename, delete, duplicate and move
 * - `mcp/adapter-components.js` instances, shaders, overrides and component creation
 * - `mcp/adapter-export.js`     JSX/SVG export, raster screenshots and export results
 */

import { INSTANCE, ensureIds, nodeSelector, recordOverrides } from './components.js';
import { detachToken, unmarkWorking } from './scene.js';
import { createMcpDispatcher, validateToolCall } from './mcp-registry.js';
import { PAGE_TOOLS, READ_ONLY, TOKEN_TOOLS, errorResult, tokenProblem } from './mcp/adapter-dom.js';
import { closePages, find } from './mcp/adapter-core.js';
import {
  findNodes, getBasicInfo, getChildren, getFillImage, getFontFamilyInfo, getNodeInfo, getPencilTelemetry, getSelection,
  getTreeSummary, mcpGetSelection, mcpGetTree
} from './mcp/adapter-read.js';
import { getComputedStyles, updateStyles } from './mcp/adapter-styles.js';
import {
  createArtboard, deleteNodes, renameNodes, setTextContent, writeHtml
} from './mcp/adapter-write.js';
import { duplicateNodes, moveNodes } from './mcp/adapter-arrange.js';
import {
  applyShader, collectInstances, componentFrom, hasOverrides, insertInstance, recordOverrides as recordCanvasOverrides,
  resetInstance, resetOverrides, setProps, updateProps, writeJsxComponent
} from './mcp/adapter-components.js';
import { exportJsx, getJsx, layerSvg, runExport } from './mcp/adapter-export.js';

/** @typedef {import('./mcp/types.js').McpToolName} McpToolName */
/** @typedef {import('./mcp/types.js').McpToolResult} McpToolResult */

export { isAppVariable, tokenProblem } from './mcp/adapter-dom.js';

export class McpAdapter {
  /** @param {any} app */
  constructor(app) {
    this.app = app;
    this.slotMarkers = true; // Lets a redrawn instance keep what was put in its slots
    /** @type {Map<string, { el: HTMLElement, dirty: boolean }>} */
    this.hosts = new Map(); // Page id -> hidden copy, only while a call runs
    this.tool = '';
    /** @type {Array<{ id: string, props: Record<string, any> }>} */
    this.redraws = [];
    this.dispatcher = createMcpDispatcher(this);
  }

  /** @returns {any} */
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
    if (name === 'export' || name === 'get_screenshot') return runExport(this, name, args);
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
      result = errorResult(/** @type {any} */ (err)?.message || String(err));
    }
    closePages(this, !result.isError);
    if (edits) {
      if (result.isError) app.scene.revertTo(step);
      else if (app.document.activePageId === app.activePage) this.#finishEdit(name, step, performance.now() - started);
      else app.switchPage(app.document.activePageId); // Undo doesn't cross pages, so there is no step to keep
    }
    this.refreshWorkingMarks();
    return result;
  }

  /**
   * Records a successful edit as one undo step and refreshes selection, pins and traces.
   * @param {string} name
   * @param {any} step
   * @param {number} ms
   */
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

  /**
   * Drops the working-node state for a session.
   * @param {string | null | undefined} sessionId
   */
  removeSession(sessionId) {
    this.dispatcher.removeSession(sessionId);
    this.refreshWorkingMarks();
  }

  /** Outlines the layers agents say they are working on */
  refreshWorkingMarks() {
    const ids = this.dispatcher.getWorkingNodes();
    const marked = new Set(ids.map((id) => this.app.worldEl.querySelector(nodeSelector(id))).filter(Boolean));
    /** @type {NodeListOf<HTMLElement>} */ (this.app.worldEl.querySelectorAll('.mcp-working')).forEach((el) => { if (!marked.has(el)) unmarkWorking(el); });
    marked.forEach((el) => { if (!el.classList.contains('mcp-working')) el.classList.add('mcp-working'); });
  }

  /**
   * What has to happen before the dispatcher touches the document. Returns the arguments to use.
   * @param {string} name
   * @param {Record<string, any>} args
   * @returns {Record<string, any>}
   */
  #prepare(name, args) {
    const doc = this.document;
    if (name === 'reset_overrides') {
      const ids = Array.isArray(args.nodeIds) ? args.nodeIds.filter((id) => typeof id === 'string' && id.trim()) : [];
      if (!ids.length) throw new Error('reset_overrides requires nodeIds.');
      for (const nodeId of ids) {
        const instance = find(this, nodeId).el.closest(INSTANCE);
        if (!instance) throw new Error(`${nodeId} is not part of a component instance.`);
        recordOverrides(this.app.scene, doc, instance);
      }
    }
    if (name === 'write_jsx_component') {
      const comp = doc.getComponent(args.componentId || args.jsx?.match(/(?:function|const|let|var)\s+([A-Z][\w$]*)/)?.[1]);
      this.redraws = comp ? collectInstances(this) : [];
    }
    return args;
  }

  /** Validates and applies the document's token list after a token tool changed it */
  #applyTokens() {
    const { app, document: doc } = this;
    const tokens = /** @type {Array<{ cssVar: string, type: string, value: string }>} */ (app.scene.tokens);
    const before = new Map(tokens.map((t) => /** @type {[string, { cssVar: string, type: string, value: string }]} */ ([t.cssVar, t])));
    for (const token of doc.tokens) {
      const old = before.get(token.cssVar);
      const problem = old && old.value === token.value && old.type === token.type ? null : tokenProblem(token);
      if (problem) throw new Error(`Nothing was changed. ${problem}`);
    }
    this.replaceTokens(doc.tokens);
  }

  /**
   * Puts a changed token list in place. Whatever used a removed token, on any page or in a component, keeps the value it had.
   * @param {any[]} tokens
   */
  replaceTokens(tokens) {
    const { app, document: doc } = this;
    for (const token of app.scene.replaceTokens(tokens)) {
      for (const [id, html] of Object.entries(app.pageSnapshots)) if (id !== app.activePage) app.pageSnapshots[id] = detachToken(html, token);
      for (const comp of doc.components.values()) comp.jsx = detachToken(comp.jsx, token);
    }
    app.renderThemeTokens();
  }

  /**
   * Persists page backgrounds and markup changes after a page tool.
   * @param {any} step
   */
  #applyPages(step) {
    const { app, document: doc } = this;
    const stepPages = /** @type {Array<{ id: string, html: string }>} */ (step.state.pages);
    for (const page of doc.pages) {
      const before = stepPages.find((p) => p.id === page.id);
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

  /* ─────────────────────────── reading ─────────────────────────── */

  /**
   * Document, page, artboard, component, token and font overview.
   * @param {Record<string, any>} [args]
   * @returns {Record<string, any>}
   */
  getBasicInfo(args = {}) { return getBasicInfo(this, args); }

  /**
   * Detailed info for one or more nodes.
   * @param {Record<string, any>} [args]
   * @returns {Record<string, any>}
   */
  getNodeInfo(args = {}) { return getNodeInfo(this, args); }

  /**
   * Direct children of nodes or pages.
   * @param {Record<string, any>} [args]
   * @returns {Record<string, any>}
   */
  getChildren(args = {}) { return getChildren(this, args); }

  /**
   * Text tree summaries for nodes or pages.
   * @param {Record<string, any>} [args]
   * @returns {Record<string, any>}
   */
  getTreeSummary(args = {}) { return getTreeSummary(this, args); }

  /**
   * Searches layers by name, text, component and style filters.
   * @param {Record<string, any>} [args]
   * @returns {Record<string, any>}
   */
  findNodes(args = {}) { return findNodes(this, args); }

  /**
   * Current selection plus bridge telemetry.
   * @returns {Record<string, any>}
   */
  getSelection() { return getSelection(this); }

  /** @returns {any} */
  mcpGetSelection() { return mcpGetSelection(); }

  /** @returns {any} */
  mcpGetTree() { return mcpGetTree(); }

  /** @returns {any} */
  getPencilTelemetry() { return getPencilTelemetry(); }

  /**
   * Composed styles for several nodes.
   * @param {Record<string, any>} [args]
   * @returns {Record<string, any>}
   */
  getComputedStyles(args = {}) { return getComputedStyles(this, args); }

  /**
   * The image fill or `<img>` source of a node.
   * @param {Record<string, any>} args
   * @returns {Record<string, any>}
   */
  getFillImage(args) { return getFillImage(this, args); }

  /**
   * Availability of requested font families.
   * @param {Record<string, any>} [args]
   * @returns {Record<string, any>}
   */
  getFontFamilyInfo(args = {}) { return getFontFamilyInfo(this, args); }

  /* ─────────────────────────── writing ─────────────────────────── */

  /**
   * Creates an artboard on a page.
   * @param {Record<string, any>} [args]
   * @returns {Record<string, any>}
   */
  createArtboard(args = {}) { return createArtboard(this, args); }

  /**
   * Writes sanitised HTML/JSX markup into a page or node.
   * @param {Record<string, any>} [args]
   * @returns {Record<string, any>}
   */
  writeHtml(args = {}) { return writeHtml(this, args); }

  /**
   * Applies style updates to nodes.
   * @param {Record<string, any>} [args]
   * @returns {Record<string, any>}
   */
  updateStyles(args = {}) { return updateStyles(this, args); }

  /**
   * Sets plain or rich text on nodes.
   * @param {Record<string, any>} [args]
   * @returns {Record<string, any>}
   */
  setTextContent(args = {}) { return setTextContent(this, args); }

  /**
   * Renames layers by node id.
   * @param {Record<string, any>} args
   * @returns {Record<string, any>}
   */
  renameNodes(args) { return renameNodes(this, args); }

  /**
   * Deletes layers by node id.
   * @param {Record<string, any>} args
   * @returns {Record<string, any>}
   */
  deleteNodes(args) { return deleteNodes(this, args); }

  /**
   * Duplicates layers with remapped ids.
   * @param {Record<string, any>} [args]
   * @returns {Record<string, any>}
   */
  duplicateNodes(args = {}) { return duplicateNodes(this, args); }

  /**
   * Moves layers before/after siblings or into a parent.
   * @param {Record<string, any>} [args]
   * @returns {Record<string, any>}
   */
  moveNodes(args = {}) { return moveNodes(this, args); }

  /* ─────────────────────────── components and shaders ─────────────────────────── */

  /**
   * Redraws instances collected before a component rewrite.
   * @param {{ id: string }} comp
   * @returns {boolean}
   */
  writeJsxComponent(comp) { return writeJsxComponent(this, comp); }

  /**
   * Updates props on component instances, shaders or built-in components.
   * @param {Record<string, any>} [args]
   * @returns {Record<string, any>}
   */
  updateProps(args = {}) { return updateProps(this, args); }

  /**
   * Drops overrides from component instances and redraws them.
   * @param {Record<string, any>} [args]
   * @returns {Record<string, any>}
   */
  resetOverrides(args = {}) { return resetOverrides(this, args); }

  /**
   * Applies a shader to a node.
   * @param {Record<string, any>} args
   * @returns {Record<string, any>}
   */
  applyShader(args) { return applyShader(this, args); }

  /* ─────────────────────────── code and files ─────────────────────────── */

  /**
   * JSX for the target layers.
   * @param {Record<string, any>} [args]
   * @returns {string}
   */
  getJsx(args = {}) { return getJsx(this, args); }

  /**
   * Exported JSX for the target layers.
   * @param {Record<string, any>} [args]
   * @returns {string}
   */
  exportJsx(args = {}) { return exportJsx(this, args); }

  /**
   * An SVG of any layer. Shaders are drawn as they look right now.
   * @param {HTMLElement} el
   * @returns {{ svg: string, width: number, height: number }}
   */
  layerSvg(el) { return layerSvg(this, el); }

  /* ─────────────────────────── for the app itself ─────────────────────────── */

  /**
   * Brings the saved overrides up to date with the page on screen, and drops those of instances that are gone.
   */
  recordOverrides() { return recordCanvasOverrides(this); }

  /**
   * Whether an instance has any recorded overrides.
   * @param {HTMLElement} instance
   * @returns {boolean}
   */
  hasOverrides(instance) { return hasOverrides(this, instance); }

  /**
   * Sets props on an existing component instance.
   * @param {HTMLElement} instance
   * @param {Record<string, any>} props
   * @returns {Record<string, any>}
   */
  setProps(instance, props) { return setProps(this, instance, props); }

  /**
   * Resets an instance to its component's default props and redraws it.
   * @param {HTMLElement} instance
   * @returns {HTMLElement}
   */
  resetInstance(instance) { return resetInstance(this, instance); }

  /**
   * Puts an instance on the canvas as an artboard and returns it.
   * @param {string} componentId
   * @param {{ x?: number, y?: number }} [options]
   * @returns {HTMLElement}
   */
  insertInstance(componentId, options = {}) { return insertInstance(this, componentId, options); }

  /**
   * Makes a component from a layer, which becomes its first instance. Returns the instance.
   * @param {HTMLElement} el
   * @returns {HTMLElement}
   */
  componentFrom(el) { return componentFrom(this, el); }
}
