/**
 * Paper for iPad — Main Zero-Dependency Engine Entry
 * Coordinates the Infinite Pan/Zoom Viewport, project lifecycle, 4-Column Paper Desktop panels,
 * WebGL2 Shader Loop, Dual-Metric Telemetry, and window.__paperBridge for the iPadOS Metal host.
 *
 * Feature areas live in WebEngine/src/app/*.js; this module owns the PaperApp lifecycle,
 * persistence, pages, deep links and routing between the feature controllers.
 */

import { PaperShaderEngine } from './shaders/gl-engine.js';
import { PaperScene } from './scene.js';
import { PencilTools } from './tools.js';
import { escapeHtml, serializeCode } from './codegen.js';
import { nodeSelector } from './components.js';
import { PaperDocument } from './document.js';
import { McpAdapter, isAppVariable } from './mcp-adapter.js';
import { tokenSafetyProblem } from './tokens-expr.js';
import { RENAME_TIMEOUT_MS, OPEN_TIMEOUT_MS, THEME_PAGE_HEX, DEFAULT_PAGES, projectKey } from './app/shared.js';
import { createHome } from './app/home.js';
import { createComments } from './app/comments.js';
import { bindOnboarding } from './app/onboarding.js';
import { createLibrary } from './app/library.js';
import { createInspector } from './app/inspector.js';
import { createUI } from './app/ui.js';
import { createExport } from './app/export.js';
import { createCanvasPointer } from './app/canvas-pointer.js';
import { createChrome } from './app/chrome.js';
import { createBridge } from './app/bridge.js';

/** @typedef {Window & { webkit?: { messageHandlers?: { paperNative?: { postMessage(message: any): void } } } }} WebkitWindow */
/** @typedef {Window & { __paperApp?: PaperApp }} PaperAppWindow */

/** @typedef {import('./app/home.js').HomeState} HomeState */
/** @typedef {import('./document/pages.js').Page} Page */
/** @typedef {import('./scene/tokens.js').DesignToken} DesignToken */
/** @typedef {ReturnType<typeof setTimeout>} TimerHandle */

/**
 * @typedef {Object} PendingRename
 * @property {string} from
 * @property {string | null} queued
 * @property {TimerHandle} timer
 */

/**
 * @typedef {Object} PendingDeepLink
 * @property {string} project
 * @property {string} pageId
 * @property {string} nodeId
 */

/**
 * @typedef {Object} OpeningProject
 * @property {string} name
 * @property {string | null} templateKey
 * @property {string | null} shaderId
 * @property {TimerHandle} timer
 */

/**
 * @typedef {Object} ProjectSnapshot
 * @property {string} name
 * @property {string} stateJSON
 * @property {string} plainHTML
 * @property {string} tokensCSS
 * @property {string | null} [pageBg]
 */

/**
 * @typedef {Object} UndoState
 * @property {DesignToken[]} tokens
 * @property {Page[]} pages
 * @property {Record<string, string>} pageSnapshots
 * @property {Record<string, string>} pageColors
 * @property {string} extras
 */

class PaperApp {
  constructor() {
    document.body.dataset.theme = 'light';
    const stageEl = document.getElementById('canvasStage');
    const worldEl = document.getElementById('canvasWorld');
    if (!stageEl || !worldEl) throw new Error('Missing canvas stage or world');
    /** @type {HTMLElement} */
    this.stageEl = stageEl;
    /** @type {HTMLElement} */
    this.worldEl = worldEl;
    /** @type {{ tx: number, ty: number, scale: number }} */
    this.camera = { tx: 24, ty: 20, scale: 0.92 };
    this.codeTab = 'tailwind';
    this.activePage = 'page1';
    /** @type {Record<string, string>} */
    this.pageSnapshots = {};
    /** @type {Record<string, string>} */
    this.pageColors = {}; // Page id -> background, only for pages that don't use the theme's
    this.nativeHz = 0;
    this.mcpEndpointUrl = 'http://127.0.0.1:4318/mcp';
    this.mcpSessionToken = 'paper_local';
    // Project lifecycle: every save goes to `_lastSavedDocName`, the project the canvas really belongs to (null = none).
    // It only changes once a rename or open is confirmed, so nothing can be written into another project.
    this._allowAutoSave = false;
    /** @type {string | null} */
    this._lastSavedDocName = null;
    /** @type {TimerHandle | null} */
    this._saveTimer = null;
    this._renamingDoc = false;
    /** @type {PendingRename | null} */
    this._pendingRename = null;
    /** @type {Array<() => void>} */
    this._renameWaiters = [];
    /** @type {OpeningProject | null} */
    this._opening = null;
    /** @type {PendingDeepLink | null} */
    this._pendingDeepLink = null;
    /** @type {TimerHandle | null} */
    this._toastTimer = null;
    /** @type {number | null} */
    this._goHomeTs = null;
    this._remixSeed = 0;
    /** @type {HomeState} */
    this._home = { tab: 'recents', folder: null, query: '', resources: null };
    this.isNativeHost = Boolean(/** @type {WebkitWindow} */ (window).webkit?.messageHandlers?.paperNative);
    // Pages, components and comment threads live here. Layers live in the DOM and tokens in the scene; syncDocument() copies them over.
    this.document = new PaperDocument({ pages: DEFAULT_PAGES });
    this.agent = new McpAdapter(this);
    /** @type {WeakMap<Element, string>} */
    this.drawnThreads = new WeakMap(); // Comment pin -> the thread it currently shows, as JSON

    if (this.isNativeHost) {
      document.body.classList.add('native-ipad');
    }

    this.shaderEngine = new PaperShaderEngine();
    this.scene = new PaperScene(this.worldEl, this.shaderEngine, () => this.onSceneMutated());
    this.scene.captureState = () => this.#captureState();
    this.scene.restoreState = (state) => this.#restoreState(/** @type {UndoState} */ (state));
    this.tools = new PencilTools(/** @type {import('./tools/types.js').ToolApp} */ (/** @type {unknown} */ (this)));
    this.scene.beforeSerialize = () => this.tools.syncSteering();
    this.scene.viewCenter = () => {
      const { width, height } = this.stageEl.getBoundingClientRect();
      if (width < 120) return null;
      return { x: (width / 2 - this.camera.tx) / this.camera.scale, y: (height / 2 - this.camera.ty) / this.camera.scale };
    };
    this.scene.beforeHistoryStep = (opts) => this.tools.interruptSteering(opts ?? undefined);

    this._homeCtl = createHome(this, {
      openProject: (name, opts) => this.#openProject(name, opts),
      cancelPendingSave: () => this.#cancelPendingSave(),
      createNewFile: () => this.#createNewFile()
    });
    this._comments = createComments(this);
    this._library = createLibrary(this);
    this._inspector = createInspector(this, { scheduleAutoSave: () => this.#scheduleAutoSave() });
    this._export = createExport(this, {
      afterTitleCommitted: (fn) => this.#afterTitleCommitted(fn),
      saveCurrentProjectNow: (opts) => this.#saveCurrentProjectNow(opts)
    });
    this._ui = createUI(this, {
      afterTitleCommitted: (fn) => this.#afterTitleCommitted(fn),
      goHome: () => this.#goHome(),
      showEditor: () => this.#showEditor(),
      createNewFile: () => this.#createNewFile(),
      setDocTitle: (name) => this.#setDocTitle(name),
      requestRename: (next) => this.#requestRename(next),
      scheduleAutoSave: () => this.#scheduleAutoSave(),
      showPageColor: () => this.#showPageColor(),
      library: this._library,
      inspector: this._inspector
    });
    this._canvas = createCanvasPointer(this, { scheduleAutoSave: () => this.#scheduleAutoSave() });
    this._chrome = createChrome(this);
    this._bridge = createBridge(this, {
      receiveHomeResources: (json) => this._homeCtl.receiveHomeResources(json),
      showHome: () => this.#showHome(),
      settleRename: (name, err) => this.#settleRename(name, err),
      finishOpening: () => this.#finishOpening(),
      seedProject: (name, templateKey, shaderId) => this.#seedProject(name, templateKey, shaderId),
      focusShader: (id) => this.#focusShader(id),
      saveCurrentProjectNow: (opts) => this.#saveCurrentProjectNow(opts),
      applyPendingDeepLink: () => this.#applyPendingDeepLink(),
      openFailed: (message) => this.#openFailed(message),
      isEditorVisible: () => this.#isEditorVisible(),
      flushPendingSave: () => this.#flushPendingSave()
    });

    this._homeCtl.bindHomeShell();
    this._library.bindLibrary();
    this._ui.bindUI();
    this._export.bindExport();
    this._inspector.bindInspectorBindings();
    bindOnboarding(this);
    this._chrome.bindPencilButtonGuarantee();
    this._comments.bindCommentDelegation();
    this._canvas.bindCanvasPointer();
    this.#bindKeyboard();
    this._bridge.exposeNativeBridge();

    this.scene.seedWorkspace('barley');
    this.fitWorkspace();
    this.renderThemeTokens();
    this._chrome.bindDraggableThumbRail();
    this.#startRenderLoop();
    window.addEventListener('resize', () => {
      this.tools.renderOverlay();
      this.syncNativeExclusions();
    });
    setTimeout(() => this.syncNativeExclusions(), 120);
    // iPadOS can suspend or kill the app right after it leaves the screen: write any debounced save first
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'hidden') return;
      this.tools.finishSteering();
      this.#flushPendingSave();
    });

    if (this.isNativeHost) {
      /** @type {WebkitWindow} */ (window).webkit?.messageHandlers?.paperNative?.postMessage({ type: 'engineReady' });
    } else {
      this.#restoreLocalFallback();
      this._allowAutoSave = true;
      this.#applyUrlLink();
    }
  }

  /**
   * Public target for paper:// deep links and ?project=…&page=…&node=… web links.
   * @param {string | null} [projectName]
   * @param {string | null} [pageId]
   * @param {string | null} [nodeId]
   * @returns {{ ok: boolean, project: string | null, page: string, selected: string | null, pending?: boolean }}
   */
  openDeepLink(projectName = null, pageId = null, nodeId = null) {
    /** @type {string | null} */
    let project = null;
    /** @type {string | null} */
    let page = null;
    /** @type {string | null} */
    let node = null;
    if (arguments.length >= 3) {
      project = projectName;
      page = pageId;
      node = nodeId;
    } else if (arguments.length === 2) {
      const first = projectName;
      const looksLikePage = typeof first === 'string' && Boolean(this.document.getPage(first) || /^page\d+$/.test(first));
      if (looksLikePage || first == null) { page = first; node = pageId; }
      else { project = first; page = pageId; }
    } else {
      page = projectName;
    }
    const projectText = typeof project === 'string' ? project.trim() : '';
    const pageText = typeof page === 'string' ? page.trim() : '';
    const nodeText = typeof node === 'string' ? node.trim() : '';
    if (projectText && projectKey(projectText) !== projectKey(this._lastSavedDocName)) {
      if (this.isNativeHost) {
        this._pendingDeepLink = { project: projectText, pageId: pageText, nodeId: nodeText };
        this.#openProject(projectText);
        return { ok: true, project: this._lastSavedDocName, page: this.activePage, selected: null, pending: true };
      }
      try {
        /** @type {string[]} */
        const candidates = [];
        const stored = localStorage.getItem(`paperpad.project:${projectKey(projectText)}`);
        if (stored) candidates.push(stored);
        const lastProject = localStorage.getItem('paperpad.lastProject');
        if (lastProject) candidates.push(lastProject);
        for (const raw of candidates) {
          /** @type {Record<string, unknown> | null} */
          let data = null;
          try { data = JSON.parse(raw); } catch {}
          if (data && projectKey(data.name ?? data.fileName ?? '') === projectKey(projectText) && this.restoreProjectState(raw, projectText)) break;
        }
      } catch {}
    }
    return this.#focusDeepLink(pageText, nodeText);
  }

  /**
   * Switches to the linked page, selects the linked layer, and brings it into view.
   * @param {string | null} [pageId]
   * @param {string | null} [nodeId]
   * @returns {{ ok: boolean, project: string | null, page: string, selected: string | null }}
   */
  #focusDeepLink(pageId = null, nodeId = null) {
    this.#showEditor();
    const page = typeof pageId === 'string' ? pageId.trim() : '';
    if (page) {
      const targetPage = this.document.getPage(page);
      if (targetPage && !targetPage.divider && targetPage.id !== this.activePage) this.switchPage(targetPage.id);
    }
    /** @type {Element | null} */
    let target = null;
    const node = typeof nodeId === 'string' ? nodeId.trim() : '';
    if (node) {
      target = this.worldEl.querySelector(nodeSelector(node));
    }
    if (target) {
      this.scene.select(target);
      const sr = this.stageEl.getBoundingClientRect();
      const r = target.getBoundingClientRect();
      if (sr.width > 40 && sr.height > 40 && r.width > 0 && r.height > 0) {
        const cx = (r.left + r.width / 2 - sr.left - this.camera.tx) / this.camera.scale;
        const cy = (r.top + r.height / 2 - sr.top - this.camera.ty) / this.camera.scale;
        this.camera.tx = Math.round(sr.width / 2 - cx * this.camera.scale);
        this.camera.ty = Math.round(sr.height / 2 - cy * this.camera.scale);
        this.applyCamera();
      }
    }
    this.tools.renderOverlay();
    const selected = target instanceof HTMLElement || target instanceof SVGElement ? target.dataset.nodeId || null : null;
    return { ok: true, project: this._lastSavedDocName, page: this.activePage, selected };
  }

  #applyPendingDeepLink() {
    const pending = this._pendingDeepLink;
    if (!pending) return;
    this._pendingDeepLink = null;
    if (pending.project && projectKey(pending.project) !== projectKey(this._lastSavedDocName)) return;
    this.#focusDeepLink(pending.pageId, pending.nodeId);
  }

  #applyUrlLink() {
    let params;
    try { params = new URLSearchParams(window.location.search); } catch { return; }
    const project = params.get('project');
    const page = params.get('page');
    const node = params.get('node');
    if (!project && !page && !node) return;
    this.openDeepLink(project, page, node);
  }

  #canSave() {
    return Boolean(this._allowAutoSave && this._lastSavedDocName && !this._opening);
  }

  #isEditorVisible() {
    return !document.getElementById('paperEditor')?.classList.contains('hidden');
  }

  /** Debounced save. Also runs on Projects Home, because agents can keep editing the last open project from there. */
  #scheduleAutoSave() {
    if (!this.#canSave()) return;
    clearTimeout(this._saveTimer ?? undefined);
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this.#saveCurrentProjectNow({ withThumbnail: true });
    }, 450);
  }

  #cancelPendingSave() {
    clearTimeout(this._saveTimer ?? undefined);
    this._saveTimer = null;
  }

  /** Writes a debounced save immediately; does nothing when there are no unsaved changes. */
  #flushPendingSave() {
    if (this._saveTimer) this.#saveCurrentProjectNow();
  }

  /** @returns {ProjectSnapshot | null} */
  #buildSnapshot() {
    if (!this.#canSave()) return null;
    const name = this._lastSavedDocName;
    if (!name) return null;
    this.#recordOverrides();
    const plainHTML = this.scene.serialize();
    this.pageSnapshots[this.activePage] = plainHTML;
    const pages = this.document.pages.filter((p) => !p.divider && typeof this.pageSnapshots[p.id] === 'string');
    const pageBg = this.pageColors[this.activePage] || null;
    this.document.tokens = this.scene.tokens.map((t) => ({ ...t }));
    const tokensCSS = this.document.toTokensCss();
    const stateJSON = JSON.stringify({
      version: 1,
      name,
      activePage: this.activePage,
      pageMeta: this.document.pages.map(({ id, title, icon, divider }) => ({ id, title, ...(icon && { icon }), ...(divider && { divider }) })),
      pages: Object.fromEntries(pages.map((p) => [p.id, this.pageSnapshots[p.id]])),
      pageColors: this.pageColors,
      tokens: this.scene.tokens,
      ...(!this.scene.tokens.length && { tokensCleared: true }), // Without this, no tokens means "use the defaults"
      ...this.#documentExtras()
    });
    return { name, stateJSON, plainHTML, tokensCSS, ...(pageBg && { pageBg }) };
  }

  /** A component that can't be drawn must never stop a project from being saved */
  #recordOverrides() {
    try { this.agent.recordOverrides(); } catch (err) { console.error('recordOverrides', err); }
  }

  /**
   * What a project holds besides pages and tokens, in the form it is saved in. Empty for a project that uses none of it.
   * @returns {Record<string, unknown>}
   */
  #documentExtras() {
    const { components, componentOverrides, commentThreads } = this.document.toJSON();
    return { ...(components && { components }), ...(componentOverrides && { componentOverrides }), ...(commentThreads && { commentThreads }) };
  }

  /** @param {Record<string, unknown>} extras @returns {void} */
  #loadExtras(extras) {
    const loaded = PaperDocument.fromJSON({ pages: {}, ...extras });
    const doc = this.document;
    doc.components = loaded.components;
    doc.overrides = loaded.overrides;
    doc.commentThreads = loaded.commentThreads;
    doc._messageSeq = Math.max(doc._messageSeq, loaded._messageSeq);
  }

  /**
   * What an undo step remembers besides the page on screen
   * @returns {UndoState}
   */
  #captureState() {
    return {
      tokens: this.scene.tokens.map((t) => ({ ...t })),
      pages: this.document.pages.map((p) => ({ ...p })),
      pageSnapshots: { ...this.pageSnapshots },
      pageColors: { ...this.pageColors },
      extras: JSON.stringify(this.#documentExtras())
    };
  }

  /**
   * The page on screen keeps its color, because changing that isn't an undo step
   * @param {UndoState} state
   * @returns {void}
   */
  #restoreState(state) {
    const here = this.activePage;
    /** @param {Record<string, string>} now @param {Record<string, string>} then @returns {Record<string, string>} */
    const keepHere = (now, then) => {
      const next = { ...then };
      if (here in now) next[here] = now[here];
      else delete next[here];
      return next;
    };
    if (JSON.stringify(state.tokens) !== JSON.stringify(this.scene.tokens)) this.scene.replaceTokens(state.tokens);
    this.pageSnapshots = keepHere(this.pageSnapshots, state.pageSnapshots);
    this.pageColors = keepHere(this.pageColors, state.pageColors);
    this.document.pages = state.pages.map((p) => ({ ...p }));
    this.document.activePageId = here;
    if (state.extras !== JSON.stringify(this.#documentExtras())) this.#loadExtras(JSON.parse(state.extras));
    this.renderThemeTokens();
    this.pagesChanged();
  }

  /** Brings the document up to date with the canvas, so agents read and edit what is really there */
  syncDocument() {
    const doc = this.document;
    doc.name = this._lastSavedDocName || 'Untitled';
    doc.theme = 'light';
    doc.activePageId = this.activePage;
    for (const page of doc.pages) {
      if (!page.divider) page.html = this.pageHtml(page.id);
      page.background = this.pageColors[page.id] || null;
    }
    doc.tokens = this.scene.tokens.map((t) => ({ description: '', aliasOf: null, ...t }));
  }

  /**
   * Any page's HTML. The Shader Kit page isn't stored until someone opens or edits it.
   * @param {string} id
   * @returns {string}
   */
  pageHtml(id) {
    if (id === this.activePage) return this.scene.serialize();
    if (typeof this.pageSnapshots[id] === 'string') return this.pageSnapshots[id];
    if (id !== 'page2') return '';
    const self = /** @type {{ _shaderKitHtml?: string }} */ (/** @type {unknown} */ (this));
    self._shaderKitHtml ||= this.scene.shaderKitHtml();
    return self._shaderKitHtml ?? '';
  }

  pagesChanged() {
    this.#rebuildPagesList();
    this.#showPageColor();
  }

  /** @param {string[]} lines @returns {void} */
  showAgentTrace(lines) {
    const card = document.getElementById('mcpTraceCard');
    if (!card) return;
    const head = card.querySelector('.mcp-trace-head span');
    if (head) head.textContent = 'PAPER MCP · LIVE STREAM';
    card.classList.remove('hidden');
    const traceLines = document.getElementById('mcpTraceLines');
    if (traceLines) traceLines.innerHTML = lines.map((line) => `<div>${escapeHtml(line)}</div>`).join('');
    this.syncNativeExclusions();
  }

  /**
   * Returns the saved snapshot, or null when there is no project to save or a rename is still in flight.
   * @param {{ withThumbnail?: boolean }} [options]
   * @returns {ProjectSnapshot | null}
   */
  #saveCurrentProjectNow({ withThumbnail = false } = {}) {
    if (!this.#canSave()) return null;
    this.#cancelPendingSave();
    // The folder is being moved: saving under the old name would recreate it. #settleRename() saves instead.
    if (this._pendingRename) return null;
    const snap = this.#buildSnapshot();
    if (!snap) return null;
    try {
      localStorage.setItem('paperpad.lastProject', snap.stateJSON);
      localStorage.setItem(`paperpad.project:${projectKey(snap.name)}`, snap.stateJSON);
      if (!this.isNativeHost) this._homeCtl.editHomeMeta((meta) => { (meta.items[projectKey(snap.name)] ||= {}).updatedAt = Date.now(); });
    } catch {}
    const sr = withThumbnail && this.#isEditorVisible() ? this.stageEl.getBoundingClientRect() : null;
    const rect = sr && sr.width > 80 && sr.height > 80 ? { x: sr.left, y: sr.top, w: sr.width, h: sr.height } : null;
    /** @type {WebkitWindow} */ (window).webkit?.messageHandlers?.paperNative?.postMessage({ type: 'saveProject', ...snap, rect });
    return snap;
  }

  /** @param {string} name @returns {void} */
  #setDocTitle(name) {
    const el = document.getElementById('docName');
    if (el && !this._renamingDoc) el.textContent = name;
  }

  /** @param {string} next @returns {void} */
  #requestRename(next) {
    // One rename at a time: a newer title replaces whatever was queued behind the one in flight
    if (this._pendingRename) {
      this._pendingRename.queued = next;
      return;
    }
    const from = this._lastSavedDocName;
    if (!from || next === from) {
      this.#scheduleAutoSave();
      return;
    }
    if (!this.isNativeHost) {
      if (!this._homeCtl.moveWebProject(from, next)) {
        this.#setDocTitle(from);
        this.showToast(`A project named "${next}" already exists.`);
        return;
      }
      this._lastSavedDocName = next;
      this.#saveCurrentProjectNow();
      return;
    }
    this._pendingRename = {
      from,
      queued: null,
      timer: setTimeout(() => {
        if (this._pendingRename) this.#settleRename(from, 'Rename timed out, so the old name was kept');
      }, RENAME_TIMEOUT_MS)
    };
    /** @type {WebkitWindow} */ (window).webkit?.messageHandlers?.paperNative?.postMessage({ type: 'renameProject', oldName: from, newName: next });
  }

  /**
   * @param {string} name
   * @param {string | null} [err]
   * @returns {void}
   */
  #settleRename(name, err = null) {
    const rename = this._pendingRename;
    if (!rename) return; // Late or unsolicited reply: the canvas has already moved on
    clearTimeout(rename.timer);
    this._pendingRename = null;
    this._lastSavedDocName = name;
    this.#setDocTitle(name);
    if (err) this.showToast(err);
    if (rename.queued && rename.queued !== name) {
      this.#requestRename(rename.queued);
      return;
    }
    this.#saveCurrentProjectNow();
    const waiters = this._renameWaiters;
    this._renameWaiters = [];
    waiters.forEach((fn) => fn());
  }

  /**
   * Commits a half-typed title, then runs `fn` once the project's final name is known.
   * @param {() => void} fn
   * @returns {void}
   */
  #afterTitleCommitted(fn) {
    const titleEl = document.getElementById('docName');
    if (titleEl && document.activeElement === titleEl) titleEl.blur();
    if (this._pendingRename) this._renameWaiters.push(fn);
    else fn();
  }

  #showEditor() {
    document.getElementById('projectsHome')?.classList.add('hidden');
    document.getElementById('paperEditor')?.classList.remove('hidden');
  }

  #showHome() {
    this._goHomeTs = null;
    this.stageEl.classList.remove('capturing-thumb');
    document.getElementById('paperEditor')?.classList.add('hidden');
    document.getElementById('projectsHome')?.classList.remove('hidden');
    if (!this.isNativeHost) this.renderSavedProjectsList(JSON.stringify(this._homeCtl.webProjects()));
  }

  #goHome() {
    // A double tap would send a second reply that pulls the user back Home out of the project they just opened
    if (performance.now() - (this._goHomeTs ?? -Infinity) < 1500) return;
    this._goHomeTs = performance.now();
    this.tools.finishSteering();
    this.tools.finishPen();
    this.#saveCurrentProjectNow();
    if (!this.isNativeHost) {
      this.#showHome();
      return;
    }
    // Hide selection chrome & floating pills for 1 frame so thumbnail is pure, crisp artboards!
    this.stageEl.classList.add('capturing-thumb');
    const sr = this.stageEl.getBoundingClientRect();
    requestAnimationFrame(() => requestAnimationFrame(() => {
      // Built now, not on tap: an agent may have edited the canvas in between. Without a snapshot, native only navigates.
      const snap = this._pendingRename ? null : this.#buildSnapshot();
      /** @type {WebkitWindow} */ (window).webkit?.messageHandlers?.paperNative?.postMessage({
        type: 'captureThumbnailAndGoHome',
        name: '',
        ...(snap ?? {}),
        rect: { x: sr.left, y: sr.top, w: sr.width, h: sr.height }
      });
    }));
  }

  /**
   * Points the app at a project whose content the caller is about to put on the canvas.
   * @param {string} name
   * @param {string} [activePage]
   * @returns {void}
   */
  #beginProject(name, activePage = 'page1') {
    this.#cancelPendingSave();
    clearTimeout(this._pendingRename?.timer);
    this._pendingRename = null; // A late reply belongs to the previous project
    this._renameWaiters = [];
    this.tools.cancelSteering();
    this.tools.cancelPen();
    this.scene.clearHistory();
    this.tools.multiSelected = [];
    document.getElementById('multiSelectBar')?.classList.add('hidden');
    this._lastSavedDocName = name;
    this.#setDocTitle(name);
    this.scene.setTokens();
    this.document = new PaperDocument({ name, pages: DEFAULT_PAGES, activePageId: activePage });
    this.agent = new McpAdapter(this); // Layers an agent was working on belong to the previous project
    this.renderThemeTokens();
    this.pageSnapshots = {};
    this.pageColors = {};
    this.activePage = activePage;
    this.pagesChanged();
  }

  /**
   * Opens a saved project, or creates it from its template. An existing project is never re-seeded.
   * @param {string} name
   * @param {{ templateKey?: string | null, shaderId?: string | null }} [options]
   * @returns {void}
   */
  #openProject(name, { templateKey = null, shaderId = null } = {}) {
    if (this._opening) return;
    this.#flushPendingSave(); // Must reach disk before native reads the project back
    this.#showEditor();
    if (!this.isNativeHost) {
      if (projectKey(this._lastSavedDocName) !== projectKey(name)) {
        let saved = null;
        try { saved = localStorage.getItem(`paperpad.project:${projectKey(name)}`); } catch {}
        if (!saved || !this.restoreProjectState(saved)) this.#seedProject(name, templateKey, shaderId);
      }
      this.#focusShader(shaderId);
      return;
    }
    this._opening = {
      name,
      templateKey,
      shaderId,
      timer: setTimeout(() => this.#openFailed(`Could not open "${name}"`), OPEN_TIMEOUT_MS)
    };
    /** @type {WebkitWindow} */ (window).webkit?.messageHandlers?.paperNative?.postMessage({ type: 'openProject', name });
  }

  /** @returns {OpeningProject | null} */
  #finishOpening() {
    const opening = this._opening;
    if (opening) clearTimeout(opening.timer);
    this._opening = null;
    return opening;
  }

  /**
   * Nothing was loaded, so whatever project the canvas already held stays current and the user goes back to Home.
   * @param {string} message
   * @returns {void}
   */
  #openFailed(message) {
    this.#finishOpening();
    this._pendingDeepLink = null;
    // At launch the canvas only holds the built-in demo, which must never be saved over a real "Barley"
    if (!this._allowAutoSave) this._lastSavedDocName = null;
    this._allowAutoSave = true;
    this.#showHome();
    /** @type {WebkitWindow} */ (window).webkit?.messageHandlers?.paperNative?.postMessage({ type: 'listProjects' });
    this.showToast(message);
  }

  /**
   * @param {string} name
   * @param {string | null | undefined} templateKey
   * @param {string | null} [shaderId]
   * @returns {void}
   */
  #seedProject(name, templateKey, shaderId = null) {
    if (shaderId) {
      this.#beginProject(name, 'page2');
      this.scene.seedShaderKitPage();
    } else {
      this.#beginProject(name);
      this.scene.seedWorkspace(templateKey || 'barley');
    }
    this.shaderEngine.pruneDisconnected();
    this.fitWorkspace();
    this.onSceneMutated();
  }

  #createNewFile() {
    // Pick guaranteed-unique sequential name so new files NEVER overwrite existing projects
    const existingNames = new Set((/** @type {{ _savedProjectsCache?: Array<{ name?: string }> }} */ (this)._savedProjectsCache || []).map((p) => String(p.name || '').toLowerCase()));
    if (this._lastSavedDocName) existingNames.add(this._lastSavedDocName.toLowerCase());
    let idx = 1;
    while (existingNames.has(`untitled ${idx}`)) idx += 1;
    const name = `Untitled ${idx}`;

    this.#flushPendingSave();
    this.#beginProject(name);
    this.worldEl.innerHTML = '';
    this.shaderEngine.pruneDisconnected();
    this.scene.createArtboardAt(120, 80, 420, 320, name);
    this.scene.clearHistory(); // New file starts with a clean undo stack
    this.#showEditor();
    this.fitWorkspace();
    this.#saveCurrentProjectNow();
    this.showToast(`Created "${name}"`);
  }

  /**
   * Selects a shader from the Home gallery, switching page if that is where it lives.
   * @param {string | null} [shaderId]
   * @returns {void}
   */
  #focusShader(shaderId) {
    if (!shaderId) return;
    const selector = `[data-shader="${CSS.escape(shaderId)}"]`;
    if (!this.worldEl.querySelector(selector)) {
      /** @param {string} id @param {string} wanted @returns {boolean} */
      const holds = (id, wanted) => {
        const tpl = document.createElement('template');
        tpl.innerHTML = this.pageSnapshots[id] || '';
        return Boolean(tpl.content.querySelector(wanted));
      };
      const pages = this.document.pages.filter((p) => !p.divider);
      const page = pages.find((p) => p.id !== this.activePage && holds(p.id, selector))
        || pages.find((p) => p.title === 'Shader Kit')
        || pages.find((p) => holds(p.id, '[data-node-id^="kit-"]'))
        || pages.find((p) => p.id === 'page2');
      if (page) this.switchPage(page.id);
    }
    // Shader Kits saved before a shader existed get its tile added, on the kit's own page
    const el = this.worldEl.querySelector(selector) || this.scene.addShaderTile(shaderId)?.querySelector(selector);
    if (!el) {
      this.showToast(`"${shaderId}" is no longer in this project`);
      return;
    }
    this.scene.select(el);
    this.tools.setTool('shader');
  }

  /**
   * Why an agent edit can't be kept right now, or null when it is safe to apply.
   * @returns {string | null}
   */
  agentEditBlocker() {
    if (this._opening) return 'A project is still opening on the iPad. Try again in a moment.';
    if (!this._allowAutoSave) return 'The canvas is still loading. Try again in a moment.';
    if (!this._lastSavedDocName) return 'No project is open on the iPad. Open or create one, then try again.';
    return null;
  }

  /** Paints the current page's own background, or leaves it to the theme */
  #showPageColor() {
    const own = this.pageColors[this.activePage];
    const hex = own || `#${THEME_PAGE_HEX.light}`;
    this.stageEl.style.backgroundColor = own || '';
    /** @type {HTMLInputElement} */ (document.getElementById('inpPageBgColor')).value = hex;
    /** @type {HTMLInputElement} */ (document.getElementById('inpPageBgHex')).value = hex.replace('#', '').toUpperCase();
  }

  /**
   * Switches pages (Page 1 <-> Shader Kit gallery <-> added pages)
   * @param {string} pageId
   * @returns {void}
   */
  switchPage(pageId) {
    if (pageId === this.activePage) return;
    this.tools.finishSteering();
    this.tools.finishPen();
    this.#recordOverrides(); // Only the page on screen can be compared with its components
    this.pageSnapshots[this.activePage] = this.scene.serialize();
    this.scene.clearHistory(); // Keep per-page undo isolated (prevents cross-page undo leaks)
    this.activePage = pageId;
    this.document.activePageId = pageId;
    this.#showPageColor();
    /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('#pagesList .page-row')).forEach((r) => r.classList.toggle('active', r.dataset.page === pageId));

    if (typeof this.pageSnapshots[pageId] === 'string') {
      this.worldEl.innerHTML = this.pageSnapshots[pageId];
      this.scene.rehydrateCanvases();
      this.scene.select(this.worldEl.querySelector('.paper-artboard'));
    } else if (pageId === 'page2') {
      this.scene.seedShaderKitPage();
    } else {
      this.worldEl.innerHTML = '';
      this.scene.createArtboardAt(120, 80, 380, 280, 'Artboard');
    }
    this.syncCommentPins();
    this.fitWorkspace();
    this.onSceneMutated();
  }

  #restoreLocalFallback() {
    try {
      const raw = localStorage.getItem('paperpad.lastProject');
      if (raw) this.restoreProjectState(raw);
    } catch {}
  }

  #rebuildPagesList() {
    const pageIcon = '<svg width="12" height="12" viewBox="0 0 14 14" fill="none"><rect x="2" y="2.2" width="10" height="9.6" rx="1.6" stroke="currentColor" stroke-width="1.2" /></svg>';
    const list = document.getElementById('pagesList');
    if (!list) return;
    list.innerHTML = this.document.pages.map((p) => (p.divider ? `
      <div class="page-divider" role="separator">${escapeHtml(p.title)}</div>
    ` : `
      <button class="page-row ${p.id === this.activePage ? 'active' : ''}" data-page="${escapeHtml(p.id)}">
        <span class="row-left">
          ${p.icon ? `<i class="page-icon">${escapeHtml(p.icon)}</i>` : pageIcon}
          <span>${escapeHtml(p.title)}</span>
        </span>
        <svg class="page-check" width="11" height="11" viewBox="0 0 12 12" fill="none"><path d="M2.5 6.2L5 8.6L9.6 3.5" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" /></svg>
      </button>
    `)).join('');
  }

  /**
   * Loads a saved project onto the canvas. `diskName` is the folder it came from and wins over the name stored
   * inside the file, so a folder copied or renamed in Apple Files never saves over the original.
   * Returns false, leaving the current project untouched, when the file isn't a readable project.
   * @param {string} stateJSON
   * @param {string | null} [diskName]
   * @returns {boolean}
   */
  restoreProjectState(stateJSON, diskName = null) {
    /** @type {Record<string, any>} */
    let data;
    try { data = JSON.parse(stateJSON); } catch { return false; }
    /** @param {unknown} v @returns {v is Record<string, any>} */
    const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
    if (!isObject(data) || !isObject(data.pages)) return false;
    const name = String(diskName || data.name || '').trim();
    if (!name) return false;
    /** @type {Record<string, string | null>} */
    const pages = Object.fromEntries(Object.entries(data.pages)
      .filter(([, html]) => typeof html === 'string')
      .map(([id, html]) => /** @type {[string, string | null]} */ ([id, this.scene.sanitizeSavedHtml(html)])));
    if (Object.values(pages).includes(null)) return false;

    const prevAllow = this._allowAutoSave;
    this._allowAutoSave = false;
    try {
      this.#beginProject(name, typeof data.activePage === 'string' ? data.activePage : 'page1');
      this.pageColors = isObject(data.pageColors)
        ? Object.fromEntries(Object.entries(data.pageColors).filter(([, hex]) => /^#[0-9a-f]{6}$/i.test(hex)))
        : {};
      this.#showPageColor();
      /** @param {unknown} t @returns {t is { group: string, name: string, type: string, value: string, cssVar: string }} */
      const isToken = (t) => isObject(t) && ['group', 'name', 'type', 'value'].every((k) => typeof t[k] === 'string')
        && typeof t.cssVar === 'string' && /^--[\w-]+$/.test(t.cssVar) && !isAppVariable(t.cssVar);
      const rawTokens = Array.isArray(data.tokens) ? /** @type {unknown[]} */ (data.tokens) : [];
      const tokens = rawTokens.filter(isToken)
        .map((t) => ({ ...t, value: t.value.replace(/\s+/g, ' ') }))
        .filter((t) => !t.value.trim() || !tokenSafetyProblem(t.value));
      if (tokens.length) this.scene.setTokens(tokens);
      else if (data.tokensCleared === true) this.scene.replaceTokens([]);
      this.renderThemeTokens();
      this.pageSnapshots = /** @type {Record<string, string>} */ (/** @type {unknown} */ (pages));
      this.#loadDocument(name, data);
      // Explicitly allow empty-string pages AND clear stale DOM if activePage key is missing
      if (typeof this.pageSnapshots[this.activePage] !== 'string') this.pageSnapshots[this.activePage] = '';
      this.worldEl.innerHTML = this.pageSnapshots[this.activePage];
      this.scene.syncUidCounter(Object.values(this.pageSnapshots));
      this.scene.rehydrateCanvases();
      this.syncCommentPins();
      this.scene.select(this.worldEl.querySelector('.paper-artboard'));
      this.fitWorkspace();
      this.onSceneMutated();
      return true;
    } catch (err) {
      console.error('restoreProjectState', err);
      this._lastSavedDocName = null; // Half-loaded canvas: make sure it is never saved over the real project
      return false;
    } finally {
      this._allowAutoSave = prevAllow;
    }
  }

  /**
   * Pages, components and comments of a saved project whose page HTML is already in `pageSnapshots`
   * @param {string} name
   * @param {Record<string, any>} data
   * @returns {void}
   */
  #loadDocument(name, data) {
    /** @type {Array<Record<string, any>>} */
    const pageMeta = Array.isArray(data.pageMeta) && data.pageMeta.length ? data.pageMeta : DEFAULT_PAGES;
    this.document = PaperDocument.fromJSON({
      name,
      pages: this.pageSnapshots,
      pageMeta: pageMeta.filter(Boolean).map((p) => ({ ...p, title: String(p.title ?? p.id) })),
      activePage: this.activePage
    });
    this.#loadExtras({ components: data.components, componentOverrides: data.componentOverrides, commentThreads: data.commentThreads });
    const active = this.document.getPage(this.activePage);
    if (active) active.divider = false; // The page on screen has to be a real one
    for (const [id, html] of Object.entries(this.pageSnapshots)) {
      if (!html.includes('comment-pin')) continue;
      const tpl = document.createElement('template');
      tpl.innerHTML = html;
      if (this._comments.adoptPins(tpl.content, id)) this.pageSnapshots[id] = tpl.innerHTML;
    }
    this.pagesChanged();
  }

  /** Makes the pins on screen match the comment threads of this page */
  syncCommentPins() {
    this._comments?.syncCommentPins();
  }

  /**
   * Fits all artboards cleanly into the visible canvas viewport on launch or ⌘0
   * @param {Element[]} [abs]
   * @returns {void}
   */
  fitWorkspace(abs = [...this.worldEl.querySelectorAll('.paper-artboard')]) {
    const sr = this.stageEl.getBoundingClientRect();
    if (!abs.length || sr.width < 120) {
      this.applyCamera();
      return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const ab of abs) {
      const box = /** @type {HTMLElement} */ (ab);
      const x = parseFloat(box.style.left) || 0;
      const y = parseFloat(box.style.top) || 0;
      const w = box.offsetWidth || parseFloat(box.style.width) || 300;
      const h = box.offsetHeight || 360;
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + w); maxY = Math.max(maxY, y + h);
    }
    const contentW = Math.max(100, maxX - minX);
    const contentH = Math.max(100, maxY - minY);
    const padLeft = 74, padRight = 28, padY = 64;
    const availW = Math.max(140, sr.width - padLeft - padRight);
    const availH = Math.max(140, sr.height - padY * 2);
    const scale = Math.min(1.0, Math.max(0.28, Math.min(availW / contentW, availH / contentH)));
    this.camera.scale = scale;
    this.camera.tx = Math.round(padLeft + (availW - contentW * scale) / 2 - minX * scale);
    this.camera.ty = Math.round(Math.max(44, padY + (availH - contentH * scale) / 2 - minY * scale));
    this.applyCamera();
  }

  /** @param {string} msg @returns {void} */
  showToast(msg) {
    const el = document.getElementById('paperToast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('visible');
    clearTimeout(this._toastTimer ?? undefined);
    this._toastTimer = setTimeout(() => el.classList.remove('visible'), 2100);
  }

  /** @param {string} listJSON @returns {void} */
  renderSavedProjectsList(listJSON) {
    this._homeCtl?.renderSavedProjectsList(listJSON);
  }

  /** Sends the current native overlay exclusion rectangles to Swift. */
  syncNativeExclusions() {
    if (!this.isNativeHost) return;
    const selectors = [
      '#thumbRail', '.canvas-top-pills', '#feedbackPopover:not(.hidden)',
      '#exportPopover:not(.hidden)', '#onboardingOverlay:not(.hidden)',
      '#multiSelectBar:not(.hidden)', '#penBar:not(.hidden)', '#drillPopover:not(.hidden)', '#drillBackdrop:not(.hidden)',
      '#radialPalette:not(.hidden)', '#radialBackdrop:not(.hidden)', '#radialEditor:not(.hidden)',
      '#codeDrawer:not(.hidden)', '#agentPromptBar:not(.hidden)', '#mcpCalloutCard:not(.hidden)',
      '#mcpTraceCard:not(.hidden)', '#addTokenPopover:not(.hidden)',
      '.sel-action-bar', '.comment-pin', '.comment-card:not(.hidden)'
    ];
    /** @type {Array<{ x: number, y: number, w: number, h: number }>} */
    const rects = [];
    for (const s of selectors) {
      document.querySelectorAll(s).forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.width > 4 && r.height > 4) {
          rects.push({ x: r.left, y: r.top, w: r.width, h: r.height });
        }
      });
    }
    /** @type {WebkitWindow} */ (window).webkit?.messageHandlers?.paperNative?.postMessage({ type: 'floatingRects', rects });
  }

  applyCamera() {
    const { tx, ty, scale } = this.camera;
    this.worldEl.style.transform = `matrix(${scale}, 0, 0, ${scale}, ${tx}, ${ty})`;
    const zoomReset = document.getElementById('btnZoomReset');
    if (zoomReset) zoomReset.textContent = `${Math.round(scale * 100)}%`;
    this.tools.renderOverlay();
  }

  /**
   * Ultra-fast 120fps update path during live resize/drag — updates only overlay + 4 numeric inputs (no Layers/OKLCH/Code DOM thrash!)
   * @param {HTMLElement | SVGElement | null} [el]
   * @returns {void}
   */
  onFastGeometryMove(el) {
    if (el) {
      const inpX = /** @type {HTMLInputElement} */ (document.getElementById('inpX'));
      const inpY = /** @type {HTMLInputElement} */ (document.getElementById('inpY'));
      const inpW = /** @type {HTMLInputElement} */ (document.getElementById('inpW'));
      const inpH = /** @type {HTMLInputElement} */ (document.getElementById('inpH'));
      if (inpX) inpX.value = String(Math.round(parseFloat(el.style.left) || 0));
      if (inpY) inpY.value = String(Math.round(parseFloat(el.style.top) || 0));
      if (inpW) inpW.value = el.style.width ? String(Math.round(parseFloat(el.style.width))) : 'Fit';
      if (inpH) inpH.value = el.style.height ? String(Math.round(parseFloat(el.style.height))) : 'Fit';
    }
    this.tools.renderOverlay();
  }

  onSceneMutated() {
    this.agent.refreshWorkingMarks();
    this.renderLayersTree();
    this.renderComponentsList();
    this.syncInspectorValues();
    this.renderCodeDrawer();
    this.tools.renderOverlay();
    this.syncNativeExclusions();
    this.#scheduleAutoSave();
  }

  /** @param {string} tab @returns {void} */
  setLeftTab(tab) {
    this._library?.setLeftTab(tab);
  }

  renderLayersTree() {
    this._library?.renderLayersTree();
  }

  renderThemeTokens() {
    this._library?.renderThemeTokens();
  }

  renderComponentsList() {
    this._library?.renderComponentsList();
  }

  remixSelection() {
    this._library?.remixSelection();
  }

  syncInspectorValues() {
    this._inspector?.syncInspectorValues();
  }

  renderCodeDrawer() {
    const drawer = document.getElementById('codeDrawer');
    if (!drawer || drawer.classList.contains('hidden')) return;
    const output = document.getElementById('codeOutput');
    if (output) output.textContent = serializeCode(this.scene.selectedEl, this.codeTab);
  }

  #bindKeyboard() {
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof Element && e.target.matches('input, textarea, select, button, a, [role="button"], [contenteditable="true"]')) return;
      if (this.tools.penKey(e)) {
        e.preventDefault();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === '.') {
        e.preventDefault();
        document.getElementById('btnCollapsePanels')?.click();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) this.scene.redo(); else this.scene.undo();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        document.getElementById('btnRailCode')?.click();
      } else if ((e.metaKey || e.ctrlKey) && e.key === '0') {
        e.preventDefault();
        this.fitWorkspace();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'l' && !this.isNativeHost) {
        e.preventDefault();
        document.getElementById('btnCopyLink')?.click();
      } else if (e.altKey && !e.metaKey && !e.ctrlKey && e.code === 'KeyC') { // Option+C types "ç", so look at the key itself
        e.preventDefault();
        if (this.scene.selectedEl) document.getElementById('inpClip')?.click();
      } else if (e.metaKey || e.ctrlKey || e.altKey) {
        return;
      } else if (e.key === 'Backspace' || e.key === 'Delete') {
        if (this.tools.multiSelected.length > 1) { e.preventDefault(); document.getElementById('btnMultiDelete')?.click(); }
        else if (this.scene.deleteSelected()) { e.preventDefault(); this.tools.emitAudio('snap'); }
      } else if (e.key === 'v') this.tools.setTool('select');
      else if (e.key === 'h') this.tools.setTool('hand');
      else if (e.key === 'p') this.tools.setTool('pen');
      else if (e.key === 'k') this.tools.setTool('sketch');
      else if (e.key === 's') this.tools.setTool('shader');
      else if (e.key === 'm') this.tools.setTool('agent');
    });
  }

  #startRenderLoop() {
    let lastTs = performance.now();
    let frameAvg = 8.3;
    let tickCount = 0;

    /** @param {number} now @returns {void} */
    const frame = (now) => {
      const dt = Math.min(50, now - lastTs);
      lastTs = now;
      frameAvg = frameAvg * 0.9 + dt * 0.1;

      const glMs = this.shaderEngine.renderAll(now);
      tickCount += 1;
      if (tickCount % 15 === 0) {
        const displayHz = this.nativeHz > 0 ? Math.round(this.nativeHz) : Math.min(120, Math.round(1000 / Math.max(4, frameAvg)));
        const hudHz = document.getElementById('hudHz');
        const hudMs = document.getElementById('hudMs');
        if (hudHz) hudHz.textContent = `${displayHz}Hz`;
        if (hudMs) hudMs.textContent = `${glMs.toFixed(1)}ms`;
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  /** @type {PaperAppWindow} */ (window).__paperApp = new PaperApp();
});
