/**
 * Paper for iPad — Main Zero-Dependency Engine Entry
 * Coordinates Infinite Pan/Zoom Viewport, 4-Column Paper Desktop Panels,
 * WebGL2 Shader Loop, Dual-Metric Telemetry, and window.__paperBridge for iPadOS Metal host.
 */

import { PaperShaderEngine, SHADER_CATALOG, SHADER_TYPES } from './shaders/gl-engine.js';
import { PaperScene, applyStyles, invalidStyles, nextId, renderCommentPin } from './scene.js';
import { PencilTools, canRemix } from './tools.js';
import { cssColor, escapeHtml, extractSelectionColors, rgbToHex, roundedOr, serializeCode, splitTopLevel } from './codegen.js';
import { INSTANCE, asArtboard, copyLayer, drawInstance, instanceProps, nodeSelector } from './components.js';
import { FILTER_PRESETS, applyFiltersToElement, effectiveFilters, parseFilterCss, withBackdropBlur } from './filters.js';
import { ICON_PACK, UI_KIT_COMPONENTS, renderIconSvg, searchIcons } from './kits.js';
import { applyRemixThemeToClone, pickRemixThemes } from './remix.js';
import { isDerivedTokenExpr, tokenSafetyProblem } from './tokens-expr.js';
import { parseSvgPathToPoints, pointsToSvgPath } from './vector-pen.js';
import { PaperDocument } from './document.js';
import { rasterize } from './exporter.js';
import { describeFill, fillLayers, formatShadow, gradientLayer, hexOf, keepAlpha, parseShadow, recolorFill, solidLayer } from './fills.js';
import { McpAdapter, isAppVariable } from './mcp-adapter.js';
import { getServerConfig, validateToolCall } from './mcp-registry.js';

/** Folder a project name maps to on disk. Mirrors ProjectStore.sanitizedFolderName() so names can be compared like files. */
function projectKey(name) {
  return String(name ?? '').trim().replace(/[^A-Za-z0-9._ -]/gu, '-').trim().toLowerCase();
}

const RENAME_TIMEOUT_MS = 10000;
const OPEN_TIMEOUT_MS = 8000;
/** The canvas color each theme starts with, as set in paper.css */
const THEME_PAGE_HEX = { light: 'EEEEEE', dark: '282828' };
const SHADOW_PRESETS = {
  none: 'none',
  soft: '0 8px 24px rgba(0, 0, 0, 0.10)',
  deep: '0 20px 48px rgba(0, 0, 0, 0.28)'
};

const DEFAULT_PAGES = [{ id: 'page1', title: 'Page 1' }, { id: 'page2', title: 'Shader Kit' }];
const CORNERS = { inpRadTL: 'borderTopLeftRadius', inpRadTR: 'borderTopRightRadius', inpRadBR: 'borderBottomRightRadius', inpRadBL: 'borderBottomLeftRadius' };
const SHADOW_FIELDS = { inpShadowX: 'x', inpShadowY: 'y', inpShadowBlur: 'blur', inpShadowSpread: 'spread' };

/** Accepts RGB, RRGGBB and RRGGBBAA with or without "#". Null when it isn't a hex color. */
function parseHex(text) {
  const hex = String(text).trim().replace(/^#/, '');
  return /^([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(hex) ? `#${hex.toUpperCase()}` : null;
}

/** How see-through a computed color is, for the "%" next to color fields */
function alphaLabel(color) {
  const alpha = String(color).match(/^rgba\(.*,\s*([\d.]+)\)$/);
  return `${Math.round((alpha ? Number(alpha[1]) : 1) * 100)}%`;
}

/** A kit component as the document stores it. HTML has no self-closing <span />, it would swallow whatever follows. */
const kitComponent = (kit) => ({
  id: kit.id, name: kit.name, description: kit.desc,
  jsx: kit.jsx.replace(/<(span|div)\b((?:=>|[^<>])*?)\s*\/>/g, '<$1$2></$1>')
});

/** The words on a page, for search. Artboard names count, as they do in ProjectStore.swift. */
function layerText(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script, style').forEach((el) => el.remove());
  const words = document.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const out = [];
  while (words.nextNode()) if (words.currentNode.data.trim()) out.push(words.currentNode.data.trim());
  return out.join(' ').replace(/\s+/g, ' ');
}

/** Adjustment sliders: field id, filter key, label, range and unit */
const FILTER_SLIDERS = [
  ['inpFilterBrightness', 'brightness', 'Brightness', 50, 150, '%'],
  ['inpFilterContrast', 'contrast', 'Contrast', 50, 175, '%'],
  ['inpFilterSaturate', 'saturate', 'Saturation', 0, 200, '%'],
  ['inpFilterHue', 'hue', 'Hue', -180, 180, '°'],
  ['inpFilterWarmth', 'warmth', 'Warmth', -100, 100, ''],
  ['inpBackdropBlur', 'backdropBlur', 'Backdrop blur', 0, 32, 'px']
];
const WARMTH_HUE = 0.12; // Degrees of hue-rotate() per unit of warmth, as filters.js writes it

/** A layer's adjustments. Cool tones alone are saved as a plain hue-rotate(), so the warmth it came from is kept on the layer. */
function readFilters(el) {
  const { filter, backdropFilter } = effectiveFilters(el);
  const state = parseFilterCss(filter, backdropFilter, el.dataset.filterSharpen);
  const cool = Number(el.dataset.filterWarmth);
  if (cool < 0 && !state.warmth && Math.abs(state.hue + cool * WARMTH_HUE) < 0.011) Object.assign(state, { hue: 0, warmth: cool });
  return state;
}

function writeFilters(el, state) {
  applyFiltersToElement(el, state);
  if (state.warmth < 0) el.dataset.filterWarmth = state.warmth; else delete el.dataset.filterWarmth;
  if (!Number(el.dataset.filterSharpen)) delete el.dataset.filterSharpen;
}

/** Number of tracks in a grid template, or null when the browser makes them as needed */
function gridTracks(template) {
  const repeat = template?.match(/^repeat\((\d+)/);
  if (repeat) return Number(repeat[1]);
  return !template || template === 'none' || template === 'auto' ? null : splitTopLevel(template, ' ').filter((t) => t.trim()).length;
}
/** How many tracks a grid item covers, from its computed start and end lines. Negative lines count back from the end of the grid. */
function gridSpan(start, end, template) {
  const named = `${start} ${end}`.match(/span (\d+)/);
  const tracks = gridTracks(template?.replace(/\[[^\]]*\]/g, '')) || 1;
  const line = (v) => (Number(v) < 0 ? tracks + 2 + Number(v) : Number(v));
  const span = named ? Number(named[1]) : Math.abs(line(end) - line(start));
  return clampInt(span || 1, 1, 12);
}
const equalTracks = (n) => `repeat(${n}, minmax(0, 1fr))`;
const clampInt = (v, min, max) => Math.min(max, Math.max(min, Math.round(v)));

class PaperApp {
  constructor() {
    document.body.dataset.theme = 'light';
    this.stageEl = document.getElementById('canvasStage');
    this.worldEl = document.getElementById('canvasWorld');
    this.camera = { tx: 24, ty: 20, scale: 0.92 };
    this.codeTab = 'tailwind';
    this.activePage = 'page1';
    this.pageSnapshots = {};
    this.pageColors = {}; // Page id -> background, only for pages that don't use the theme's
    this.nativeHz = 0;
    this.mcpEndpointUrl = 'http://127.0.0.1:4318/mcp';
    this.mcpSessionToken = 'paper_local';
    this.activeMcpAgent = 'claude';
    // Project lifecycle: every save goes to `_lastSavedDocName`, the project the canvas really belongs to (null = none).
    // It only changes once a rename or open is confirmed, so nothing can be written into another project.
    this._allowAutoSave = false;
    this._lastSavedDocName = null;
    this._saveTimer = null;
    this._renamingDoc = false;
    this._pendingRename = null;
    this._renameWaiters = [];
    this._opening = null;
    this._pendingDeepLink = null;
    this._remixSeed = 0;
    this._home = { tab: 'recents', folder: null, query: '', resources: null };
    this.isNativeHost = Boolean(window.webkit?.messageHandlers?.paperNative);
    // Pages, components and comment threads live here. Layers live in the DOM and tokens in the scene; syncDocument() copies them over.
    this.document = new PaperDocument({ pages: DEFAULT_PAGES });
    this.agent = new McpAdapter(this);
    this.drawnThreads = new WeakMap(); // Comment pin -> the thread it currently shows, as JSON

    if (this.isNativeHost) {
      document.body.classList.add('native-ipad');
    }

    this.shaderEngine = new PaperShaderEngine();
    this.scene = new PaperScene(this.worldEl, this.shaderEngine, () => this.onSceneMutated());
    this.scene.captureState = () => this.#captureState();
    this.scene.restoreState = (state) => this.#restoreState(state);
    this.tools = new PencilTools(this);
    this.scene.beforeSerialize = () => this.tools.syncSteering();
    this.scene.viewCenter = () => {
      const { width, height } = this.stageEl.getBoundingClientRect();
      if (width < 120) return null;
      return { x: (width / 2 - this.camera.tx) / this.camera.scale, y: (height / 2 - this.camera.ty) / this.camera.scale };
    };
    this.scene.beforeHistoryStep = (opts) => this.tools.interruptSteering(opts);

    this.#bindUI();
    this.#bindOnboarding();
    this.#bindPencilButtonGuarantee();
    this.#bindCommentDelegation();
    this.#bindCanvasPointer();
    this.#bindKeyboard();
    this.#exposeNativeBridge();

    this.scene.seedWorkspace('barley');
    this.fitWorkspace();
    this.renderThemeTokens();
    this.#bindDraggableThumbRail();
    this.#startRenderLoop();
    window.addEventListener('resize', () => {
      this.tools.renderOverlay();
      this.#syncFloatingExcludedRects();
    });
    setTimeout(() => this.#syncFloatingExcludedRects(), 120);
    // iPadOS can suspend or kill the app right after it leaves the screen: write any debounced save first
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'hidden') return;
      this.tools.finishSteering();
      this.#flushPendingSave();
    });

    if (this.isNativeHost) {
      window.webkit.messageHandlers.paperNative.postMessage({ type: 'engineReady' });
    } else {
      this.#restoreLocalFallback();
      this._allowAutoSave = true;
      this.#applyUrlLink();
    }
  }

  /** Public target for paper:// deep links and ?project=…&page=…&node=… web links. */
  openDeepLink(projectName = null, pageId = null, nodeId = null) {
    let project = null;
    let page = null;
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
        const candidates = [
          localStorage.getItem(`paperpad.project:${projectKey(projectText)}`),
          localStorage.getItem('paperpad.lastProject')
        ].filter(Boolean);
        for (const raw of candidates) {
          let data = null;
          try { data = JSON.parse(raw); } catch {}
          if (data && projectKey(data.name ?? data.fileName ?? '') === projectKey(projectText) && this.restoreProjectState(raw, projectText)) break;
        }
      } catch {}
    }
    return this.#focusDeepLink(pageText, nodeText);
  }

  /** Switches to the linked page, selects the linked layer, and brings it into view. */
  #focusDeepLink(pageId = null, nodeId = null) {
    this.#showEditor();
    const page = typeof pageId === 'string' ? pageId.trim() : '';
    if (page) {
      const targetPage = this.document.getPage(page);
      if (targetPage && !targetPage.divider && targetPage.id !== this.activePage) this.switchPage(targetPage.id);
    }
    let target = null;
    const node = typeof nodeId === 'string' ? nodeId.trim() : '';
    if (node) {
      const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(node) : node.replace(/"/g, '\\"');
      target = this.worldEl.querySelector(`[data-node-id="${esc}"]`);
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
    return { ok: true, project: this._lastSavedDocName, page: this.activePage, selected: target?.dataset?.nodeId || null };
  }

  #applyPendingDeepLink() {
    const pending = this._pendingDeepLink;
    if (!pending) return;
    this._pendingDeepLink = null;
    if (pending.project && projectKey(pending.project) !== projectKey(this._lastSavedDocName)) return;
    this.#focusDeepLink(pending.pageId, pending.nodeId);
  }

  #applyUrlLink() {
    if (this.isNativeHost || typeof window === 'undefined') return;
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
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this.#saveCurrentProjectNow({ withThumbnail: true });
    }, 450);
  }

  #cancelPendingSave() {
    clearTimeout(this._saveTimer);
    this._saveTimer = null;
  }

  /** Writes a debounced save immediately; does nothing when there are no unsaved changes. */
  #flushPendingSave() {
    if (this._saveTimer) this.#saveCurrentProjectNow();
  }

  #buildSnapshot() {
    if (!this.#canSave()) return null;
    const name = this._lastSavedDocName;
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

  /** What a project holds besides pages and tokens, in the form it is saved in. Empty for a project that uses none of it. */
  #documentExtras() {
    const { components, componentOverrides, commentThreads } = this.document.toJSON();
    return { ...(components && { components }), ...(componentOverrides && { componentOverrides }), ...(commentThreads && { commentThreads }) };
  }

  #loadExtras(extras) {
    const loaded = PaperDocument.fromJSON({ pages: {}, ...extras });
    const doc = this.document;
    doc.components = loaded.components;
    doc.overrides = loaded.overrides;
    doc.commentThreads = loaded.commentThreads;
    for (const thread of doc.commentThreads.values()) {
      for (const msg of thread.messages) doc._messageSeq = Math.max(doc._messageSeq, Number(msg.id.match(/^msg-(\d+)$/)?.[1]) || 0);
    }
  }

  /** What an undo step remembers besides the page on screen */
  #captureState() {
    return {
      tokens: this.scene.tokens.map((t) => ({ ...t })),
      pages: this.document.pages.map((p) => ({ ...p })),
      pageSnapshots: { ...this.pageSnapshots },
      pageColors: { ...this.pageColors },
      extras: JSON.stringify(this.#documentExtras())
    };
  }

  /** The page on screen keeps its color, because changing that isn't an undo step */
  #restoreState(state) {
    const here = this.activePage;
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

  /** Any page's HTML. The Shader Kit page isn't stored until someone opens or edits it. */
  pageHtml(id) {
    if (id === this.activePage) return this.scene.serialize();
    if (typeof this.pageSnapshots[id] === 'string') return this.pageSnapshots[id];
    if (id !== 'page2') return '';
    this._shaderKitHtml ||= this.scene.shaderKitHtml();
    return this._shaderKitHtml;
  }

  pagesChanged() {
    this.#rebuildPagesList();
    this.#showPageColor();
  }

  showAgentTrace(lines) {
    const card = document.getElementById('mcpTraceCard');
    card.querySelector('.mcp-trace-head span').textContent = 'PAPER MCP · LIVE STREAM';
    card.classList.remove('hidden');
    document.getElementById('mcpTraceLines').innerHTML = lines.map((line) => `<div>${escapeHtml(line)}</div>`).join('');
    this.#syncFloatingExcludedRects();
  }

  /** Returns the saved snapshot, or null when there is no project to save or a rename is still in flight. */
  #saveCurrentProjectNow({ withThumbnail = false } = {}) {
    if (!this.#canSave()) return null;
    this.#cancelPendingSave();
    // The folder is being moved: saving under the old name would recreate it. #settleRename() saves instead.
    if (this._pendingRename) return null;
    const snap = this.#buildSnapshot();
    try {
      localStorage.setItem('paperpad.lastProject', snap.stateJSON);
      localStorage.setItem(`paperpad.project:${projectKey(snap.name)}`, snap.stateJSON);
      if (!this.isNativeHost) this.#editHomeMeta((meta) => { (meta.items[projectKey(snap.name)] ||= {}).updatedAt = Date.now(); });
    } catch {}
    const sr = withThumbnail && this.#isEditorVisible() ? this.stageEl.getBoundingClientRect() : null;
    const rect = sr && sr.width > 80 && sr.height > 80 ? { x: sr.left, y: sr.top, w: sr.width, h: sr.height } : null;
    window.webkit?.messageHandlers?.paperNative?.postMessage({ type: 'saveProject', ...snap, rect });
    return snap;
  }

  #setDocTitle(name) {
    const el = document.getElementById('docName');
    if (el && !this._renamingDoc) el.textContent = name;
  }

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
      if (!this.#moveWebProject(from, next)) {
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
    window.webkit.messageHandlers.paperNative.postMessage({ type: 'renameProject', oldName: from, newName: next });
  }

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

  /** Commits a half-typed title, then runs `fn` once the project's final name is known. */
  #afterTitleCommitted(fn) {
    const titleEl = document.getElementById('docName');
    if (titleEl && document.activeElement === titleEl) titleEl.blur();
    if (this._pendingRename) this._renameWaiters.push(fn);
    else fn();
  }

  #showEditor() {
    document.getElementById('projectsHome').classList.add('hidden');
    document.getElementById('paperEditor').classList.remove('hidden');
  }

  #showHome() {
    this._goHomeTs = null;
    this.stageEl.classList.remove('capturing-thumb');
    document.getElementById('paperEditor').classList.add('hidden');
    document.getElementById('projectsHome').classList.remove('hidden');
    if (!this.isNativeHost) this.renderSavedProjectsList(JSON.stringify(this.#webProjects()));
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
      window.webkit.messageHandlers.paperNative.postMessage({
        type: 'captureThumbnailAndGoHome',
        name: '',
        ...snap,
        rect: { x: sr.left, y: sr.top, w: sr.width, h: sr.height }
      });
    }));
  }

  /** Points the app at a project whose content the caller is about to put on the canvas. */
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

  /** Opens a saved project, or creates it from its template. An existing project is never re-seeded. */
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
    window.webkit.messageHandlers.paperNative.postMessage({ type: 'openProject', name });
  }

  #finishOpening() {
    const opening = this._opening;
    if (opening) clearTimeout(opening.timer);
    this._opening = null;
    return opening;
  }

  /** Nothing was loaded, so whatever project the canvas already held stays current and the user goes back to Home. */
  #openFailed(message) {
    this.#finishOpening();
    this._pendingDeepLink = null;
    // At launch the canvas only holds the built-in demo, which must never be saved over a real "Barley"
    if (!this._allowAutoSave) this._lastSavedDocName = null;
    this._allowAutoSave = true;
    this.#showHome();
    window.webkit?.messageHandlers?.paperNative?.postMessage({ type: 'listProjects' });
    this.showToast(message);
  }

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
    const existingNames = new Set((this._savedProjectsCache || []).map((p) => String(p.name || '').toLowerCase()));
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
    this.fitWorkspace();
    this.#showEditor();
    this.#saveCurrentProjectNow();
    this.showToast(`Created "${name}"`);
  }

  /** Selects a shader from the Home gallery, switching page if that is where it lives. */
  #focusShader(shaderId) {
    if (!shaderId) return;
    const selector = `[data-shader="${CSS.escape(shaderId)}"]`;
    if (!this.worldEl.querySelector(selector)) {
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

  /** Why an agent edit can't be kept right now, or null when it is safe to apply. */
  agentEditBlocker() {
    if (this._opening) return 'A project is still opening on the iPad. Try again in a moment.';
    if (!this._allowAutoSave) return 'The canvas is still loading. Try again in a moment.';
    if (!this._lastSavedDocName) return 'No project is open on the iPad. Open or create one, then try again.';
    return null;
  }

  /** Switches pages (Page 1 <-> Shader Kit gallery <-> added pages) */
  #setTheme() {
    // The iPad app is always light mode; dark mode is never stored per project or in memory.
    if (document.body.dataset.theme !== 'light') {
      document.body.dataset.theme = 'light';
      window.webkit?.messageHandlers?.paperNative?.postMessage({ type: 'themeChanged', theme: 'light' });
    }
    document.documentElement.style.colorScheme = 'light';
    this.#showPageColor();
  }

  /** Paints the current page's own background, or leaves it to the theme */
  #showPageColor() {
    const own = this.pageColors[this.activePage];
    const hex = own || `#${THEME_PAGE_HEX.light}`;
    this.stageEl.style.backgroundColor = own || '';
    document.getElementById('inpPageBgColor').value = hex;
    document.getElementById('inpPageBgHex').value = hex.replace('#', '').toUpperCase();
  }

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
    document.querySelectorAll('#pagesList .page-row').forEach((r) => r.classList.toggle('active', r.dataset.page === pageId));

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
    if (this.isNativeHost) return; // Native host pushes Documents/PaperProjects via restoreProject()
    try {
      const raw = localStorage.getItem('paperpad.lastProject');
      if (raw) this.restoreProjectState(raw);
    } catch {}
  }

  #rebuildPagesList() {
    const pageIcon = '<svg width="12" height="12" viewBox="0 0 14 14" fill="none"><rect x="2" y="2.2" width="10" height="9.6" rx="1.6" stroke="currentColor" stroke-width="1.2" /></svg>';
    document.getElementById('pagesList').innerHTML = this.document.pages.map((p) => (p.divider ? `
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
   */
  restoreProjectState(stateJSON, diskName = null) {
    let data;
    try { data = JSON.parse(stateJSON); } catch { return false; }
    const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
    if (!isObject(data) || !isObject(data.pages)) return false;
    const name = String(diskName || data.name || '').trim();
    if (!name) return false;
    const pages = Object.fromEntries(Object.entries(data.pages)
      .filter(([, html]) => typeof html === 'string')
      .map(([id, html]) => [id, this.scene.sanitizeSavedHtml(html)]));
    if (Object.values(pages).includes(null)) return false;

    const prevAllow = this._allowAutoSave;
    this._allowAutoSave = false;
    try {
      this.#beginProject(name, typeof data.activePage === 'string' ? data.activePage : 'page1');
      this.#setTheme();
      this.pageColors = isObject(data.pageColors)
        ? Object.fromEntries(Object.entries(data.pageColors).filter(([, hex]) => /^#[0-9a-f]{6}$/i.test(hex)))
        : {};
      this.#showPageColor();
      const tokens = Array.isArray(data.tokens)
        ? data.tokens.filter((t) => isObject(t) && ['group', 'name', 'type', 'value'].every((k) => typeof t[k] === 'string') && /^--[\w-]+$/.test(t.cssVar) && !isAppVariable(t.cssVar))
          .map((t) => ({ ...t, value: t.value.replace(/\s+/g, ' ') })).filter((t) => !t.value.trim() || !tokenSafetyProblem(t.value))
        : [];
      if (tokens.length) this.scene.setTokens(tokens);
      else if (data.tokensCleared === true) this.scene.replaceTokens([]);
      this.renderThemeTokens();
      this.pageSnapshots = pages;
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

  /** Pages, components and comments of a saved project whose page HTML is already in `pageSnapshots` */
  #loadDocument(name, data) {
    const pageMeta = Array.isArray(data.pageMeta) && data.pageMeta.length ? data.pageMeta : DEFAULT_PAGES;
    this.document = PaperDocument.fromJSON({
      name,
      pages: this.pageSnapshots,
      pageMeta: pageMeta.filter(Boolean).map((p) => ({ ...p, title: String(p.title ?? p.id) })),
      activePage: this.activePage
    });
    this.#loadExtras({ components: data.components, componentOverrides: data.componentOverrides, commentThreads: data.commentThreads });
    this.document.getPage(this.activePage).divider = false; // The page on screen has to be a real one
    for (const [id, html] of Object.entries(this.pageSnapshots)) {
      if (!html.includes('comment-pin')) continue;
      const tpl = document.createElement('template');
      tpl.innerHTML = html;
      if (this.#adoptPins(tpl.content, id)) this.pageSnapshots[id] = tpl.innerHTML;
    }
    this.pagesChanged();
  }

  /** Comments saved before threads existed only had their text in the pin. Returns whether any were turned into threads. */
  #adoptPins(root, pageId) {
    let adopted = false;
    root.querySelectorAll('.comment-pin').forEach((pin) => {
      if (this.document.getThread(pin.dataset.threadId)) return;
      const messages = [...pin.querySelectorAll('.comment-entry')].map((el) => {
        el.querySelector('small')?.remove();
        return { text: el.textContent.trim() };
      }).filter((msg) => msg.text);
      delete pin.dataset.threadId;
      if (messages.length) pin.dataset.threadId = this.document.addThread({ ...this.#pinPlace(pin), pageId, messages }).id;
      adopted = true;
    });
    return adopted;
  }

  #pinPlace(pin) {
    return { nodeId: pin.dataset.targetNodeId || null, x: parseFloat(pin.style.left) || 0, y: parseFloat(pin.style.top) || 0 };
  }

  /** Makes the pins on screen match the comment threads of this page */
  syncCommentPins() {
    const pins = [...this.worldEl.querySelectorAll('.comment-pin')];
    let last = Math.max(0, ...pins.map((pin) => Number(pin.dataset.commentPin) || 0));
    const draw = (pin, thread) => {
      const shown = JSON.stringify(thread);
      if (this.drawnThreads.get(pin) === shown) return;
      renderCommentPin(pin, thread);
      this.drawnThreads.set(pin, shown);
    };
    const drawn = new Set();
    for (const pin of pins) {
      const thread = this.document.getThread(pin.dataset.threadId);
      if (thread) { draw(pin, thread); drawn.add(thread.id); }
      else if (!pin.querySelector('.comment-head-actions')) draw(pin, null); // Drawn by an older version
    }
    for (const thread of this.document.listThreads({ pageId: this.activePage })) {
      if (drawn.has(thread.id)) continue;
      last += 1;
      const pin = document.createElement('div');
      pin.className = 'comment-pin';
      Object.assign(pin.dataset, { commentPin: String(last), targetNodeId: thread.nodeId || '', threadId: thread.id, tip: `Comment #${last}` });
      pin.style.left = `${thread.x}px`;
      pin.style.top = `${thread.y}px`;
      draw(pin, thread);
      pin.querySelector('.comment-card').classList.add('hidden');
      this.worldEl.appendChild(pin);
    }
  }

  /** Adds a message to a pin's thread, which starts with the first one */
  #addComment(pin, text) {
    const doc = this.document;
    const thread = doc.getThread(pin.dataset.threadId);
    if (thread) doc.addReply(thread.id, { text });
    else pin.dataset.threadId = doc.addThread({ ...this.#pinPlace(pin), pageId: this.activePage, text }).id;
    this.syncCommentPins();
  }

  /** Fits all artboards cleanly into the visible canvas viewport on launch or ⌘0 */
  fitWorkspace(abs = [...this.worldEl.querySelectorAll('.paper-artboard')]) {
    const sr = this.stageEl.getBoundingClientRect();
    if (!abs.length || sr.width < 120) {
      this.applyCamera();
      return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const ab of abs) {
      const x = parseFloat(ab.style.left) || 0;
      const y = parseFloat(ab.style.top) || 0;
      const w = ab.offsetWidth || parseFloat(ab.style.width) || 300;
      const h = ab.offsetHeight || 360;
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

  #bindDraggableThumbRail() {
    const rail = document.getElementById('thumbRail');
    const grip = document.getElementById('thumbRailGrip');
    if (!rail || !grip) return;
    let dragging = false, offX = 0, offY = 0;

    // Flip Vertical <-> Horizontal Thumb Modifier Rail
    const flipThumbRail = () => {
      rail.classList.toggle('horizontal');
      const sr = this.stageEl.getBoundingClientRect();
      const rr = rail.getBoundingClientRect();
      const maxX = Math.max(8, sr.width - rail.offsetWidth - 8);
      const maxY = Math.max(8, sr.height - rail.offsetHeight - 8);
      const curL = Math.min(maxX, Math.max(8, rr.left - sr.left));
      const curT = Math.min(maxY, Math.max(8, rr.top - sr.top));
      rail.style.transform = 'none';
      rail.style.left = `${Math.round(curL)}px`;
      rail.style.top = `${Math.round(curT)}px`;
      this.tools.emitAudio('snap');
      this.showToast(rail.classList.contains('horizontal') ? 'Modifier bar: Horizontal' : 'Modifier bar: Vertical');
      this.#syncFloatingExcludedRects();
    };
    document.getElementById('btnFlipThumbRail')?.addEventListener('click', (e) => {
      e.stopPropagation();
      flipThumbRail();
    });
    let lastGripTap = 0;

    grip.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      const now = performance.now();
      if (now - lastGripTap < 320) {
        lastGripTap = 0;
        flipThumbRail();
        return;
      }
      lastGripTap = now;
      dragging = true;
      rail.classList.add('dragging');
      const rr = rail.getBoundingClientRect();
      const sr = this.stageEl.getBoundingClientRect();
      // Convert from CSS transform-centered to explicit left/top on first drag
      rail.style.transform = 'none';
      rail.style.left = `${rr.left - sr.left}px`;
      rail.style.top = `${rr.top - sr.top}px`;
      offX = e.clientX - rr.left;
      offY = e.clientY - rr.top;
      grip.setPointerCapture?.(e.pointerId);
    });

    window.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const sr = this.stageEl.getBoundingClientRect();
      const maxX = Math.max(8, sr.width - rail.offsetWidth - 8);
      const maxY = Math.max(8, sr.height - rail.offsetHeight - 8);
      const nx = Math.min(maxX, Math.max(8, e.clientX - sr.left - offX));
      const ny = Math.min(maxY, Math.max(8, e.clientY - sr.top - offY));
      rail.style.left = `${Math.round(nx)}px`;
      rail.style.top = `${Math.round(ny)}px`;
    });

    window.addEventListener('pointerup', () => {
      if (!dragging) return;
      dragging = false;
      rail.classList.remove('dragging');
      this.#syncFloatingExcludedRects();
    });
  }

  /** Guarantees Apple Pencil taps fire click on every UI button (prevents iPadOS WebKit hover-swallow). */
  #bindPencilButtonGuarantee() {
    let penDownBtn = null;
    let penDownX = 0, penDownY = 0;
    let lastNativeClickTs = 0;

    document.addEventListener('click', () => { lastNativeClickTs = performance.now(); }, true);

    document.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'pen') { penDownBtn = null; return; }
      const btn = e.target.closest?.('button');
      if (btn && !btn.disabled && !btn.closest('.paper-artboard')) {
        penDownBtn = btn;
        penDownX = e.clientX;
        penDownY = e.clientY;
        document.getElementById('pencilTooltip')?.classList.remove('visible');
      } else {
        penDownBtn = null;
      }
    }, true);

    document.addEventListener('pointerup', (e) => {
      if (e.pointerType !== 'pen' || !penDownBtn) return;
      const btn = penDownBtn;
      penDownBtn = null;
      if (Math.hypot(e.clientX - penDownX, e.clientY - penDownY) > 16) return;
      const upTs = performance.now();
      setTimeout(() => {
        if (lastNativeClickTs < upTs - 5 && btn.isConnected) {
          btn.click();
        }
      }, 35);
    }, true);
  }

  /** Delegated Comment Pin interactions — works for all new AND auto-saved/restored comments! */
  #bindCommentDelegation() {
    this.worldEl.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.comment-pin')) e.stopPropagation();
    });

    this.worldEl.addEventListener('click', (e) => {
      const pin = e.target.closest('.comment-pin');
      if (!pin) return;
      e.stopPropagation();

      const card = pin.querySelector('.comment-card');
      const ta = pin.querySelector('textarea');

      if (e.target.closest('[data-toggle-comment]') || e.target === pin) {
        // Close other open comment cards so canvas stays clean
        this.worldEl.querySelectorAll('.comment-card').forEach((c) => {
          if (c !== card) c.classList.add('hidden');
        });
        card?.classList.toggle('hidden');
        if (card && !card.classList.contains('hidden')) {
          ta?.focus();
        }
        this.#syncFloatingExcludedRects();
        return;
      }

      if (e.target.closest('[data-close-comment]')) {
        card?.classList.add('hidden');
        this.#syncFloatingExcludedRects();
        return;
      }

      if (e.target.closest('[data-del-comment]')) {
        this.scene.snapshot();
        this.document.commentThreads.delete(pin.dataset.threadId);
        pin.remove();
        this.onSceneMutated();
        this.#syncFloatingExcludedRects();
        this.showToast('Comment deleted');
        return;
      }

      const status = e.target.closest('[data-thread-status]');
      if (status) {
        this.scene.snapshot();
        const next = status.dataset.threadStatus === 'open' ? 'resolved' : 'open';
        this.document.setThreadStatus(pin.dataset.threadId, next);
        this.syncCommentPins();
        this.onSceneMutated();
        this.showToast(next === 'resolved' ? 'Comment resolved' : 'Comment reopened');
        return;
      }

      const chip = e.target.closest('[data-chip]');
      if (chip && ta) {
        ta.value = chip.dataset.chip;
        ta.focus();
        return;
      }

      if (e.target.closest('[data-save-comment]')) {
        const note = ta?.value.trim() || '';
        if (note) {
          this.scene.snapshot();
          pin.dataset.note = note;
          pin.dataset.tip = `Comment #${pin.dataset.commentPin}: ${note.slice(0, 48)}`;
          ta.value = '';
          this.#addComment(pin, note);
          this.tools.emitAudio('snap');
          this.showToast(`Saved Comment #${pin.dataset.commentPin}`);
          this.onSceneMutated();
        }
        pin.querySelector('.comment-card')?.classList.add('hidden');
        this.#syncFloatingExcludedRects();
        return;
      }

      if (e.target.closest('[data-apply-comment]')) {
        const prompt = ta?.value.trim() || pin.dataset.note;
        if (!prompt) { this.showToast('Write what to change first'); return; }
        pin.dataset.note = prompt;
        pin.dataset.tip = `Comment #${pin.dataset.commentPin}: ${prompt.slice(0, 48)}`;
        if (ta) ta.value = '';
        const targetNode = (pin.dataset.targetNodeId && this.worldEl.querySelector(`[data-node-id="${pin.dataset.targetNodeId}"]`))
          || this.scene.selectedEl
          || this.worldEl.querySelector('.paper-artboard');
        this.tools.lassoTarget = targetNode;
        const applied = this.tools.runAgentPrompt(prompt); // Adds its own undo step when it changes something
        if (!applied) {
          this.scene.snapshot();
          this.showToast('Saved as a comment. No quick action matches it');
        }
        this.#addComment(pin, applied ? `✓ Quick Action applied: ${prompt}` : prompt);
        this.onSceneMutated();
        pin.querySelector('.comment-card')?.classList.add('hidden');
        this.#syncFloatingExcludedRects();
        return;
      }
    });
  }

  showToast(msg) {
    const el = document.getElementById('paperToast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('visible');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => el.classList.remove('visible'), 2100);
  }

  #bindOnboarding() {
    const overlay = document.getElementById('onboardingOverlay');
    const stage = document.getElementById('obStage');
    const dots = [...document.querySelectorAll('#obDots i')];
    const btnBack = document.getElementById('btnObBack');
    const btnNext = document.getElementById('btnObNext');
    if (!overlay || !stage) return;

    let obAnimRaf = null;
    let obShaderCanvas = null;

    const cleanupObVisual = () => {
      if (obAnimRaf) {
        cancelAnimationFrame(obAnimRaf);
        obAnimRaf = null;
      }
      if (obShaderCanvas) {
        this.shaderEngine.unregister(obShaderCanvas);
        obShaderCanvas = null;
      }
    };

    // Preload real product guide screenshots so stepping through Guide is instant with zero flash
    ['./assets/guide/step-editor.jpg', './assets/guide/step-radial.jpg', './assets/guide/step-mcp.jpg'].forEach((src) => {
      const img = new Image();
      img.src = src;
    });

    const steps = [
      {
        title: 'Real HTML & CSS at 120Hz',
        body: 'The exact Paper canvas on iPadOS — real Flexbox layouts, responsive @container breakpoints, OKLCH inspection, and M2 3D Pencil hover X-Ray before touching glass.',
        mediaHTML: `<img class="ob-shot" src="./assets/guide/step-editor.jpg" alt="Paper for iPad Editor" />`
      },
      {
        title: `Steer ${SHADER_CATALOG.length} Live WebGL2 Shaders with Pencil Tilt`,
        body: 'Zero-dependency GLSL 300 es shaders built right into the canvas. Select the Shader tool and tilt or rotate Apple Pencil 2 — move your pointer or switch shaders above to try them live.',
        mediaHTML: `
          <div class="ob-shader-stage" id="obShaderStage">
            <canvas class="ob-shader-canvas" id="obShaderCanvas"></canvas>
            <div class="ob-shader-caption" id="obShaderHud">fluted-glass · 132° · Move to steer</div>
            <div class="ob-shader-pills" id="obShaderPills">
              <button class="active" data-obsh="fluted-glass">Fluted</button>
              <button data-obsh="liquid-metal">Metal</button>
              <button data-obsh="mesh-gradient">Mesh</button>
              <button data-obsh="halftone-cmyk">CMYK</button>
            </div>
          </div>
        `,
        onMount: () => {
          const canvas = document.getElementById('obShaderCanvas');
          const box = document.getElementById('obShaderStage');
          const hud = document.getElementById('obShaderHud');
          const pills = document.getElementById('obShaderPills');
          if (!canvas || !box) return;
          obShaderCanvas = canvas;
          let activeSh = 'fluted-glass';
          this.shaderEngine.register(canvas, { type: activeSh, angle: 132, tilt: 0.56, intensity: 0.64 });
          let userSteerUntil = 0;

          pills?.addEventListener('click', (e) => {
            const b = e.target.closest('[data-obsh]');
            if (!b) return;
            e.stopPropagation();
            activeSh = b.dataset.obsh;
            pills.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
            this.shaderEngine.update(canvas, { type: activeSh });
            if (hud) hud.textContent = `${activeSh} · Move to steer`;
          });

          box.addEventListener('pointermove', (e) => {
            if (e.target.closest('#obShaderPills')) return;
            const r = box.getBoundingClientRect();
            const nx = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
            const ny = Math.max(0, Math.min(1, (e.clientY - r.top) / Math.max(1, r.height)));
            const ang = Math.round(nx * 360);
            const tilt = 0.08 + ny * 0.88;
            userSteerUntil = performance.now() + 2600;
            this.shaderEngine.update(canvas, { angle: ang, tilt });
            if (hud) hud.textContent = `${activeSh} · ${ang}° · tilt ${Math.round(tilt * 100)}%`;
          });

          const tick = (now) => {
            if (!obShaderCanvas) return;
            if (now > userSteerUntil) {
              const t = now * 0.0009;
              const ang = Math.round((132 + Math.sin(t * 0.65) * 70 + 360) % 360);
              const tilt = 0.18 + (Math.sin(t * 1.05) * 0.5 + 0.5) * 0.68;
              this.shaderEngine.update(canvas, { angle: ang, tilt });
              if (hud) hud.textContent = `${activeSh} · ${ang}° · Move to steer`;
            }
            obAnimRaf = requestAnimationFrame(tick);
          };
          obAnimRaf = requestAnimationFrame(tick);
        }
      },
      {
        title: 'Mid-Air Radial Wheel, Sketch & Layer Stack',
        body: 'Double-tap Apple Pencil 2 to sweep the customizable 6-slot Radial Wheel (including Undo/Redo), draw boxes & slashes into real Flexbox columns, or press firmer to peel through nested layers.',
        mediaHTML: `<img class="ob-shot" src="./assets/guide/step-radial.jpg" alt="Paper for iPad Radial Wheel & Sketch" />`
      },
      {
        title: 'One Universal On-Device Paper MCP',
        body: 'An embedded Swift MCP server runs on your iPad at port 4318. Connect Claude Code, T3 Code, Cursor, Codex, OpenCode, or Pi over Wi-Fi to read the DOM tree and stream HTML, styles & shaders live.',
        mediaHTML: `<img class="ob-shot" src="./assets/guide/step-mcp.jpg" alt="Universal Paper MCP Server" />`
      }
    ];
    let idx = 0;

    const renderStep = () => {
      cleanupObVisual();
      const s = steps[idx];
      stage.innerHTML = `
        <div class="ob-media">${s.mediaHTML}</div>
        <div class="ob-copy">
          <h2>${s.title}</h2>
          <p>${s.body}</p>
        </div>
      `;
      dots.forEach((d, i) => d.classList.toggle('active', i === idx));
      btnBack.classList.toggle('hidden', idx === 0);
      btnNext.textContent = idx === steps.length - 1 ? 'Open Paper' : 'Next';
      s.onMount?.();
    };

    const closeOb = () => {
      cleanupObVisual();
      overlay.classList.add('hidden');
      try { localStorage.setItem('paperpad.onboarded', '1'); } catch {}
      this.#syncFloatingExcludedRects();
    };

    const openOb = () => {
      idx = 0;
      renderStep();
      // Show Onboarding over the Projects Home dashboard so finishing lands cleanly on Home
      document.getElementById('paperEditor')?.classList.add('hidden');
      document.getElementById('projectsHome')?.classList.remove('hidden');
      window.webkit?.messageHandlers?.paperNative?.postMessage({ type: 'listProjects' });
      overlay.classList.remove('hidden');
      this.#syncFloatingExcludedRects();
    };

    btnNext.addEventListener('click', () => {
      if (idx < steps.length - 1) { idx += 1; renderStep(); this.tools.emitAudio('snap'); }
      else { this.tools.emitAudio('commit'); closeOb(); }
    });
    btnBack.addEventListener('click', () => {
      if (idx > 0) { idx -= 1; renderStep(); this.tools.emitAudio('snap'); }
    });
    document.getElementById('btnSkipOnboarding')?.addEventListener('click', closeOb);
    document.getElementById('btnShowOnboarding')?.addEventListener('click', openOb);
    document.getElementById('btnHomeGuide')?.addEventListener('click', openOb);
    document.getElementById('btnProfGuide')?.addEventListener('click', () => {
      document.getElementById('profilePopover')?.classList.add('hidden');
      openOb();
    });
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeOb();
    });
    // Arrow keys & Esc navigate the Guide cleanly on Mac / iPad Magic Keyboard
    window.addEventListener('keydown', (e) => {
      if (overlay.classList.contains('hidden')) return;
      if (e.key === 'Escape') { e.preventDefault(); closeOb(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); btnNext.click(); }
      else if (e.key === 'ArrowLeft' && idx > 0) { e.preventDefault(); btnBack.click(); }
    });

    // Auto-show once on first launch
    let seen = false;
    try { seen = localStorage.getItem('paperpad.onboarded') === '1'; } catch {}
    if (!seen) openOb();
  }

  #renderMcpSnippet() {
    const url = this.mcpEndpointUrl || 'http://127.0.0.1:4318/mcp';
    const tok = this.mcpSessionToken || 'paper_local';
    const pill = document.getElementById('mcpEndpointPill');
    const tokPill = document.getElementById('mcpTokenPill');
    if (pill) pill.textContent = url;
    if (tokPill) tokPill.textContent = `Authorization: Bearer ${tok}`;
  }

  renderSavedProjectsList(listJSON) {
    const head = document.getElementById('savedProjectsHead');
    const grid = document.getElementById('savedProjectsGrid');
    const allGrid = document.getElementById('allProjectsGrid');
    const allHead = document.getElementById('allProjectsCountHead');
    if (!head || !grid) return;
    let saved = [];
    try { saved = JSON.parse(listJSON) || []; } catch {}
    this._savedProjectsCache = saved;
    const all = saved.map((p) => this.#withHomeMeta(p));
    const { query, folder } = this._home;
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    const matches = (p) => {
      const text = [p.name, ...p.tags, p.searchText].join(' ').toLowerCase();
      return terms.every((term) => text.includes(term));
    };
    const found = all.filter(matches);
    const items = found.filter((p) => !p.archived);
    const archived = found.filter((p) => p.archived);
    const inFolder = folder ? items.filter((p) => p.parentId === folder) : items;
    const folders = this.#homeFolders();

    const buildCardsHTML = (list) => list.map((p, idx) => {
      const dt = new Date(p.updatedAt || Date.now());
      const stamp = dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const safeName = escapeHtml(p.name);
      const previewMarkup = p.thumbnail
        ? `<div class="project-preview saved-thumb-wrap"><img class="saved-thumb-img" src="${escapeHtml(p.thumbnail)}" alt="${safeName}" /></div>`
        : `<div class="project-preview saved-live-wrap" data-live-prev-idx="${idx}"><div class="saved-live-world"></div></div>`;
      return `
        <div class="project-card" data-saved-project="${safeName}">
          <button class="project-del-btn" data-del-project="${safeName}" title="Delete Project">×</button>
          ${previewMarkup}
          <div class="project-meta">
            <strong>${safeName}</strong>
            <span>${this.isNativeHost ? 'On My iPad' : 'In this browser'} · ${stamp}</span>
          </div>
          ${p.id ? `<div class="card-tools" data-resource-id="${escapeHtml(p.id)}">
            ${p.tags.map((tag) => `<button class="card-chip tag" data-del-tag="${escapeHtml(tag)}" title="Remove tag" aria-label="Remove tag ${escapeHtml(tag)}">${escapeHtml(tag)}<i>×</i></button>`).join('')}
            <button class="card-chip" data-add-tag>+ tag</button>
            <span class="card-tools-end">
              ${folders.length && !p.archived ? `<select class="card-chip" data-move-folder aria-label="Folder for ${safeName}">
                <option value="">No folder</option>
                ${folders.map((f) => `<option value="${escapeHtml(f.id)}"${f.id === p.parentId ? ' selected' : ''}>${escapeHtml(f.name)}</option>`).join('')}
              </select>` : ''}
              <button class="card-chip" data-archive="${p.archived ? 'false' : 'true'}">${p.archived ? 'Restore' : 'Archive'}</button>
            </span>
          </div>` : ''}
        </div>
      `;
    }).join('');

    const hydrateSavedGrid = (container, list) => {
      list.forEach((p, idx) => {
        if (p.thumbnail || !p.previewHtml) return;
        const wrap = container.querySelector(`[data-live-prev-idx="${idx}"]`);
        const world = wrap?.querySelector('.saved-live-world');
        if (!wrap || !world) return;
        // Also renames SVG ids, so hidden previews can't capture the editor's url(#id) references
        world.innerHTML = this.scene.sanitizeSavedHtml(p.previewHtml) ?? '';
        world.querySelectorAll('.comment-pin').forEach((el) => el.remove());
        world.querySelectorAll('canvas.paper-gl-canvas').forEach((c) => {
          c.style.background = 'repeating-linear-gradient(96deg, rgba(255,255,255,0.14) 0 3px, rgba(0,0,0,0.22) 3px 9px), radial-gradient(circle at 30% 45%, #EB6B47, transparent 60%), radial-gradient(circle at 75% 58%, #4C8EEF, transparent 60%), #18181A';
        });
        world.querySelectorAll('canvas[data-botanical]').forEach((c) => {
          c.style.background = 'radial-gradient(circle at 40% 55%, #EB5E3C 0 22px, transparent 23px), radial-gradient(circle at 65% 62%, #F5B547 0 18px, transparent 19px), #F4F2E9';
        });
        const abs = [...world.querySelectorAll('.paper-artboard')];
        if (abs.length) {
          let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
          for (const ab of abs) {
            const x = parseFloat(ab.style.left) || 0;
            const y = parseFloat(ab.style.top) || 0;
            const w = parseFloat(ab.style.width) || 340;
            const h = parseFloat(ab.style.height) || 320;
            minX = Math.min(minX, x); minY = Math.min(minY, y);
            maxX = Math.max(maxX, x + w); maxY = Math.max(maxY, y + h);
          }
          const cw = Math.max(220, maxX - minX);
          const ch = Math.max(180, maxY - minY);
          const targetW = wrap.clientWidth || 256;
          const targetH = wrap.clientHeight || 152;
          const scale = Math.min(0.45, Math.min((targetW - 20) / cw, (targetH - 18) / ch));
          const tx = Math.round((targetW - cw * scale) / 2 - minX * scale);
          const ty = Math.round((targetH - ch * scale) / 2 - minY * scale);
          world.style.transform = `matrix(${scale}, 0, 0, ${scale}, ${tx}, ${ty})`;
        }
      });

      container.querySelectorAll('[data-saved-project]').forEach((card) => {
        card.addEventListener('click', (e) => {
          if (e.target.closest('.card-tools')) return;
          const del = e.target.closest('[data-del-project]');
          if (del) {
            e.stopPropagation();
            const name = del.dataset.delProject;
            // Two-tap inline confirmation prevents accidental project deletion!
            if (del.dataset.confirming !== '1') {
              del.dataset.confirming = '1';
              del.textContent = 'Del?';
              del.style.width = 'auto';
              del.style.padding = '0 8px';
              del.style.background = '#E04B4B';
              clearTimeout(del._confirmTimer);
              del._confirmTimer = setTimeout(() => {
                if (del.isConnected) {
                  del.dataset.confirming = '0';
                  del.textContent = '×';
                  del.style.width = '';
                  del.style.padding = '';
                  del.style.background = '';
                }
              }, 2600);
              return;
            }
            if (projectKey(this._lastSavedDocName) === projectKey(name)) {
              this.#cancelPendingSave();
              this._lastSavedDocName = null;
            }
            if (this.isNativeHost) window.webkit.messageHandlers.paperNative.postMessage({ type: 'deleteProject', name });
            else this.#deleteWebProject(name);
            this.showToast(`Deleted "${name}"`);
            return;
          }
          const name = card.dataset.savedProject;
          this.#openProject(name);
        });
      });
    };

    // 1. Recents view -> Saved on this iPad strip (top 4 recent)
    if (!items.length) {
      head.classList.add('hidden');
      grid.classList.add('hidden');
    } else {
      head.classList.remove('hidden');
      grid.classList.remove('hidden');
      grid.innerHTML = buildCardsHTML(items);
      hydrateSavedGrid(grid, items);
    }

    // 2. All Projects view -> User's own saved files ONLY + "+ New Blank File" card (distinct from Recents!)
    if (allGrid) {
      if (allHead) {
        const files = `${inFolder.length} ${inFolder.length === 1 ? 'file' : 'files'}`;
        const where = folders.find((f) => f.id === folder)?.name || (this.isNativeHost ? 'Saved on this iPad' : 'Saved in this browser');
        allHead.textContent = inFolder.length || folder ? `${where} · ${files}` : 'Your Workspace';
      }
      allGrid.innerHTML = buildCardsHTML(inFolder) + (terms.length ? '' : `
        <button class="new-file-card" id="btnAllProjNew">
          <span class="new-file-plus">+</span>
          <strong>New Blank File</strong>
          <span>Plain HTML &amp; CSS Flexbox</span>
        </button>
      `);
      hydrateSavedGrid(allGrid, inFolder);
      document.getElementById('btnAllProjNew')?.addEventListener('click', () => {
        document.getElementById('btnNewFile')?.click();
      });
    }

    // 3. Archive view
    const archiveGrid = document.getElementById('archivedProjectsGrid');
    archiveGrid.innerHTML = buildCardsHTML(archived);
    hydrateSavedGrid(archiveGrid, archived);

    head.textContent = this.isNativeHost ? 'Saved on this iPad' : 'Saved in this browser';
    for (const id of ['templatesHead', 'projectsGrid']) document.getElementById(id).classList.toggle('hidden', Boolean(terms.length));
    const shown = { recents: items, projects: inFolder, archive: archived }[this._home.tab];
    const empty = document.getElementById('homeEmpty');
    empty.textContent = terms.length ? `Nothing matches "${query}"` : 'Archived projects are kept here until you restore or delete them.';
    empty.classList.toggle('hidden', !shown || Boolean(shown.length) || !(terms.length || this._home.tab === 'archive'));
    this.#renderHomeFolders(folders, all);
  }

  /* ─────────────────────────── Projects Home: folders, tags, archive, search ─────────────────────────── */

  // On the iPad, Swift keeps folders, tags and the archive and sends them as `homeResourcesList`. In a browser
  // they live in localStorage under `paperpad.homeMeta`: { folders: [{ id, name }], items: { <projectKey>: { parentId, archived, tags, updatedAt } } }.

  #homeMeta() {
    let meta = null;
    try { meta = JSON.parse(localStorage.getItem('paperpad.homeMeta')); } catch {}
    return { folders: Array.isArray(meta?.folders) ? meta.folders : [], items: meta?.items && typeof meta.items === 'object' ? meta.items : {} };
  }

  #editHomeMeta(edit) {
    const meta = this.#homeMeta();
    edit(meta);
    try { localStorage.setItem('paperpad.homeMeta', JSON.stringify(meta)); } catch { this.showToast('This browser is out of storage space'); }
  }

  /** Projects saved in this browser, in the shape native sends */
  #webProjects() {
    const { items } = this.#homeMeta();
    const list = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const storageKey = localStorage.key(i);
      if (!storageKey.startsWith('paperpad.project:')) continue;
      try {
        const data = JSON.parse(localStorage.getItem(storageKey));
        const pages = Object.values(data.pages).filter((html) => typeof html === 'string');
        list.push({
          name: data.name, updatedAt: items[projectKey(data.name)]?.updatedAt || 0,
          previewHtml: data.pages[data.activePage] || pages[0] || '', searchText: pages.map(layerText).join(' ').slice(0, 20000)
        });
      } catch {} // Not a project this version can read
    }
    return list.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** Moves a project saved in this browser, with its folder, tags and archived state, to a new name. False when that name is taken. */
  #moveWebProject(from, to) {
    const [fromKey, toKey] = [projectKey(from), projectKey(to)];
    if (fromKey === toKey) return true;
    try {
      if (localStorage.getItem(`paperpad.project:${toKey}`) !== null) return false;
      const saved = localStorage.getItem(`paperpad.project:${fromKey}`);
      localStorage.removeItem(`paperpad.project:${fromKey}`); // First, since a full browser has no room for both
      if (saved !== null) localStorage.setItem(`paperpad.project:${toKey}`, JSON.stringify({ ...JSON.parse(saved), name: to }));
    } catch {} // The save that follows writes the project again
    this.#editHomeMeta(({ items }) => {
      if (items[fromKey]) items[toKey] = items[fromKey];
      delete items[fromKey];
    });
    return true;
  }

  #deleteWebProject(name) {
    try {
      localStorage.removeItem(`paperpad.project:${projectKey(name)}`);
      if (projectKey(JSON.parse(localStorage.getItem('paperpad.lastProject'))?.name ?? '') === projectKey(name)) localStorage.removeItem('paperpad.lastProject');
    } catch {}
    this.#editHomeMeta((meta) => { delete meta.items[projectKey(name)]; });
    this.renderSavedProjectsList(JSON.stringify(this.#webProjects()));
  }

  #withHomeMeta(p) {
    const known = this.isNativeHost
      ? this._home.resources?.find((r) => r.type !== 'folder' && (r.folderName ?? r.name) === p.name)
      : { id: projectKey(p.name), ...this.#homeMeta().items[projectKey(p.name)] };
    return { ...p, id: known?.id || null, parentId: known?.parentId || null, archived: Boolean(known?.archived), tags: known?.tags || [], searchText: p.searchText || known?.searchText || '' };
  }

  #homeFolders() {
    return this.isNativeHost ? (this._home.resources || []).filter((r) => r.type === 'folder' && !r.archived) : this.#homeMeta().folders;
  }

  #receiveHomeResources(json) {
    let resources;
    try { ({ resources } = typeof json === 'string' ? JSON.parse(json) : json); } catch {}
    if (!Array.isArray(resources)) return;
    this._home.resources = resources;
    // Native sends the project list on its own as well. Until it has, this one is enough to show something.
    this.renderSavedProjectsList(JSON.stringify(this._savedProjectsCache?.length ? this._savedProjectsCache : resources.filter((r) => r.type !== 'folder')));
  }

  /** Changes a folder, tag or archive state: native saves it and sends the new list back, the browser does both here */
  #homeAction(type, payload) {
    if (this.isNativeHost) {
      window.webkit.messageHandlers.paperNative.postMessage({ type, ...payload });
      return;
    }
    this.#editHomeMeta((meta) => {
      if (type === 'createHomeFolder') {
        meta.folders.push({ id: `folder-${Date.now().toString(36)}-${meta.folders.length}`, name: payload.name });
        return;
      }
      const item = meta.items[payload.resourceId] ||= {};
      if (type === 'moveHomeResource') item.parentId = payload.parentId;
      else if (type === 'archiveHomeResource') item.archived = payload.archived;
      else if (type === 'setResourceTags') item.tags = payload.tags;
    });
    this.renderSavedProjectsList(JSON.stringify(this.#webProjects()));
  }

  #renderHomeFolders(folders, projects) {
    const list = document.getElementById('homeFoldersList');
    if (list.querySelector('input')) return; // A folder is being named
    const rows = (parentId, depth) => folders
      .filter((f) => (folders.some((other) => other.id === f.parentId) ? f.parentId : null) === parentId)
      .map((f) => `
        <button class="home-nav-item home-folder${this._home.tab === 'projects' && this._home.folder === f.id ? ' active' : ''}" data-home-folder="${escapeHtml(f.id)}" style="padding-left:${9 + depth * 14}px">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M2.2 4.2C2.2 3.5 2.7 3 3.4 3H6.2L7.6 4.6H12.6C13.3 4.6 13.8 5.1 13.8 5.8V11.8C13.8 12.5 13.3 13 12.6 13H3.4C2.7 13 2.2 12.5 2.2 11.8V4.2Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" /></svg>
          <span>${escapeHtml(f.name)}</span>
          <small>${projects.filter((p) => p.parentId === f.id && !p.archived).length || ''}</small>
        </button>${depth < 6 ? rows(f.id, depth + 1) : ''}`).join('');
    list.innerHTML = rows(null, 0);
  }

  #bindHome() {
    const byId = (id) => document.getElementById(id);
    const rerender = () => this.renderSavedProjectsList(JSON.stringify(this._savedProjectsCache || []));
    byId('inpHomeSearch').addEventListener('input', (e) => {
      this._home.query = e.target.value.trim();
      rerender();
    });
    byId('btnToggleFolders').addEventListener('click', (e) => {
      const open = byId('homeFoldersList').classList.toggle('hidden');
      e.currentTarget.setAttribute('aria-expanded', String(!open));
    });
    /** Swaps in a text field, and passes on what was typed unless it was left empty or cancelled */
    const askInline = (host, attrs, done) => {
      const input = Object.assign(document.createElement('input'), { type: 'text', autocapitalize: 'off', spellcheck: false, ...attrs });
      host.append(input);
      input.focus();
      let finished = false;
      const finish = (keep) => {
        if (finished) return; // Removing the field blurs it, which ends up here again
        finished = true;
        const text = input.value.trim();
        input.remove();
        if (keep && text) done(text); else rerender();
      };
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') finish(true);
        else if (e.key === 'Escape') finish(false);
      });
      input.addEventListener('blur', () => finish(true));
    };
    byId('btnNewHomeFolder').addEventListener('click', () => {
      const list = byId('homeFoldersList');
      list.classList.remove('hidden');
      byId('btnToggleFolders').setAttribute('aria-expanded', 'true');
      list.querySelector('input')?.remove();
      askInline(list, { id: 'inpNewHomeFolder', className: 'p-text-in', placeholder: 'Folder name', maxLength: 60 }, (name) => this.#homeAction('createHomeFolder', { name }));
    });
    byId('homeFoldersList').addEventListener('click', (e) => {
      const row = e.target.closest('[data-home-folder]');
      if (row) this._setHomeTab('projects', row.dataset.homeFolder);
    });
    const tools = (e) => {
      const box = e.target.closest('.card-tools');
      return box && { box, resourceId: box.dataset.resourceId, tags: [...box.querySelectorAll('[data-del-tag]')].map((b) => b.dataset.delTag) };
    };
    const main = document.querySelector('.home-main');
    main.addEventListener('click', (e) => {
      const card = tools(e);
      const button = card && e.target.closest('button');
      if (!button) return;
      const { box, resourceId, tags } = card;
      if (button.dataset.delTag) this.#homeAction('setResourceTags', { resourceId, tags: tags.filter((t) => t !== button.dataset.delTag) });
      else if (button.dataset.archive) this.#homeAction('archiveHomeResource', { resourceId, archived: button.dataset.archive === 'true' });
      else {
        button.remove();
        askInline(box, { className: 'card-tag-input', placeholder: 'tag', maxLength: 32 }, (text) => {
          this.#homeAction('setResourceTags', { resourceId, tags: [...new Set([...tags, ...text.toLowerCase().split(',').map((t) => t.trim()).filter(Boolean)])].slice(0, 12) });
        });
      }
    });
    main.addEventListener('change', (e) => {
      if (!e.target.matches('[data-move-folder]')) return;
      this.#homeAction('moveHomeResource', { resourceId: tools(e).resourceId, parentId: e.target.value || null });
    });
  }

  syncNativeExclusions() {
    this.#syncFloatingExcludedRects();
  }

  #syncFloatingExcludedRects() {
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
    const rects = [];
    for (const s of selectors) {
      document.querySelectorAll(s).forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.width > 4 && r.height > 4) {
          rects.push({ x: r.left, y: r.top, w: r.width, h: r.height });
        }
      });
    }
    window.webkit.messageHandlers.paperNative.postMessage({ type: 'floatingRects', rects });
  }

  applyCamera() {
    const { tx, ty, scale } = this.camera;
    this.worldEl.style.transform = `matrix(${scale}, 0, 0, ${scale}, ${tx}, ${ty})`;
    document.getElementById('btnZoomReset').textContent = `${Math.round(scale * 100)}%`;
    this.tools.renderOverlay();
  }

  /** Ultra-fast 120fps update path during live resize/drag — updates only overlay + 4 numeric inputs (no Layers/OKLCH/Code DOM thrash!) */
  onFastGeometryMove(el) {
    if (el) {
      const inpX = document.getElementById('inpX');
      const inpY = document.getElementById('inpY');
      const inpW = document.getElementById('inpW');
      const inpH = document.getElementById('inpH');
      if (inpX) inpX.value = Math.round(parseFloat(el.style.left) || 0);
      if (inpY) inpY.value = Math.round(parseFloat(el.style.top) || 0);
      if (inpW) inpW.value = el.style.width ? Math.round(parseFloat(el.style.width)) : 'Fit';
      if (inpH) inpH.value = el.style.height ? Math.round(parseFloat(el.style.height)) : 'Fit';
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
    this.#notifyNativeLayoutRects();
    this.#scheduleAutoSave();
  }

  setLeftTab(tab) {
    document.querySelectorAll('#leftTabs button').forEach((b) => b.classList.toggle('active', b.dataset.ltab === tab));
    document.getElementById('paneDesign').classList.toggle('active', tab === 'design');
    document.getElementById('paneComponents').classList.toggle('active', tab === 'components');
    document.getElementById('paneTheme').classList.toggle('active', tab === 'theme');
  }

  renderLayersTree() {
    const container = document.getElementById('layersTree');
    const items = this.scene.getNodeTree();
    container.innerHTML = items.map((item) => {
      const isSel = item.el === this.scene.selectedEl;
      const cls = [
        'layer-row',
        isSel ? 'selected' : (item.depth > 0 ? 'muted' : ''),
        item.isComponent ? 'comp' : '',
        item.isSlot ? 'slot-row' : ''
      ].filter(Boolean).join(' ');
      const glyph = item.isComponent ? '◇'
        : item.isSlot ? '⌞'
        : item.isArtboard ? '▭'
        : item.isShader ? '◈'
        : item.isFlexRow ? '⫴'
        : item.isFlexCol ? '⫵'
        : item.isText ? 'Aa' : '□';
      const padLeft = 8 + item.depth * 14;
      const moveBtns = isSel
        ? `<span class="layer-row-actions"><span class="layer-mini-act" data-lmove="up" title="Move Up">↑</span><span class="layer-mini-act" data-lmove="down" title="Move Down">↓</span></span>`
        : '';
      return `<button class="${cls}" style="padding-left:${padLeft}px" data-lid="${escapeHtml(item.id)}"><span>${glyph}</span><span>${escapeHtml(item.label)}</span>${moveBtns}</button>`;
    }).join('');

    container.querySelectorAll('.layer-row').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const mv = e.target.closest?.('[data-lmove]');
        if (mv) {
          e.stopPropagation();
          if (this.scene.reorderSelected(mv.dataset.lmove)) this.tools.emitAudio('snap');
          return;
        }
        const target = this.worldEl.querySelector(`[data-node-id="${btn.dataset.lid}"]`);
        if (target) this.scene.select(target);
      });
    });
  }

  renderThemeTokens() {
    const wrap = document.getElementById('tokenGroups');
    const groups = new Map();
    for (const t of this.scene.tokens) {
      if (!groups.has(t.group)) groups.set(t.group, []);
      groups.get(t.group).push(t);
    }
    document.getElementById('tokenCountLbl').textContent = `${this.scene.tokens.length} tokens`;
    wrap.innerHTML = [...groups.entries()].map(([gName, list]) => `
      <div>
        <div class="tok-group-title">${escapeHtml(gName)}</div>
        ${list.map((t) => `
          <div class="tok-row" data-tok-val="${escapeHtml(t.value)}" data-tok-type="${escapeHtml(t.type)}">
            ${t.type === 'color' && isDerivedTokenExpr(t.value) ? `<span class="tok-swatch" data-tok-computed="${escapeHtml(t.cssVar)}" style="background:var(${escapeHtml(t.cssVar)})" title="${this.#tokenHex(t.cssVar) || ''}"></span>`
              : t.type === 'color' ? `<input type="color" class="tok-swatch" data-tok-edit="${escapeHtml(t.cssVar)}" value="${/^#[0-9a-f]{6}$/i.test(t.value) ? t.value : this.#tokenHex(t.cssVar) || '#000000'}" aria-label="${escapeHtml(t.name)} color" />` : ''}
            <input class="tok-name" data-tok-rename="${escapeHtml(t.cssVar)}" value="${escapeHtml(t.name)}" title="${escapeHtml(t.name)}" spellcheck="false" autocapitalize="off" aria-label="Token name" />
            <input class="tok-val" data-tok-edit="${escapeHtml(t.cssVar)}" value="${escapeHtml(t.value)}" title="${escapeHtml(t.value)}" spellcheck="false" autocapitalize="off" aria-label="${escapeHtml(t.name)} value" />
            ${t.type === 'color' && !/-(50|[1-9]00|950)$/.test(t.name) ? `<button class="tok-ramp" data-tok-ramp="${escapeHtml(t.cssVar)}" title="Add shades 50 to 950" aria-label="Add shades of ${escapeHtml(t.name)}">Ramp</button>` : ''}
            <button class="tok-del" data-tok-del="${escapeHtml(t.cssVar)}" title="Delete token" aria-label="Delete ${escapeHtml(t.name)}">×</button>
          </div>
        `).join('')}
      </div>
    `).join('');

    // Color Token Picker Dropdown in Right Inspector Fill section
    const drop = document.getElementById('colorTokenDropdown');
    const colorToks = this.scene.tokens.filter((t) => t.type === 'color');
    drop.innerHTML = colorToks.map((t) => `
      <button class="td-item" data-apply-token="${escapeHtml(t.cssVar)}">
        <span class="td-sw" style="background:var(${escapeHtml(t.cssVar)})"></span>
        <span>${escapeHtml(t.name.replace(/^--(color-)?/, ''))}</span>
      </button>
    `).join('');
    drop.querySelectorAll('.td-item').forEach((b) => {
      b.addEventListener('click', () => {
        const sel = this.scene.selectedEl;
        if (!sel) return;
        this.scene.snapshot();
        this.scene.applyShaderToNode(sel, 'none', 0, 0, true);
        sel.style.backgroundImage = '';
        sel.style.backgroundColor = `var(${b.dataset.applyToken})`; // Linked, so editing the token updates the layer
        drop.classList.add('hidden');
        this.onSceneMutated();
      });
    });
  }

  /** What a color token looks like on screen, as #RRGGBB. Null when its value isn't a color, for example when it uses a missing token. */
  #tokenHex(cssVar) {
    const probe = document.createElement('i');
    probe.style.cssText = `display:none;color:rgba(1, 2, 3, 0);color:var(${cssVar}, rgba(1, 2, 3, 0))`;
    document.body.append(probe);
    const { color } = getComputedStyle(probe);
    probe.remove();
    // Painting it converts any format the browser knows, such as oklch(), to plain RGB
    const ctx = (this._colorCanvas ||= Object.assign(document.createElement('canvas'), { width: 1, height: 1 })).getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    return a ? `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('').toUpperCase()}` : null;
  }

  /** Components made in this project, listed above the ones that come with the app */
  renderComponentsList() {
    const list = this.document.listComponents();
    const key = JSON.stringify(list.map((c) => [c.id, c.name, Object.keys(c.props || {}).length, c.slots.length]));
    if (key === this._shownComponents) return;
    this._shownComponents = key;
    const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    document.getElementById('userCompList').innerHTML = list.map((c) => `
      <button class="comp-item" data-insert-user-comp="${escapeHtml(c.id)}" title="Insert an instance">
        <span class="comp-thumb comp-thumb-user">◇</span>
        <span class="comp-item-meta"><strong>${escapeHtml(c.name)}</strong><small>${count(Object.keys(c.props || {}).length, 'prop')} · ${count(c.slots.length, 'slot')}</small></span>
      </button>
    `).join('');
    document.getElementById('compCountLbl').textContent = `${document.querySelectorAll('#compList .comp-item').length} components`;
  }

  #createComponent() {
    const el = this.scene.selectedEl;
    if (!el) return this.showToast('Select a layer to make a component from');
    if (el.closest(INSTANCE)) return this.showToast('This layer already belongs to a component');
    const step = this.scene.makeStep();
    try {
      const instance = this.agent.componentFrom(el);
      this.scene.pushStep(step);
      this.scene.rehydrateCanvases();
      this.scene.select(instance);
      this.showToast(`Created component "${instance.dataset.label}"`);
    } catch (err) {
      this.scene.revertTo(step);
      this.showToast(`Can't make a component from this: ${err.message}`);
    }
    return undefined;
  }

  #insertInstance(componentId, kit = null) {
    const step = this.scene.makeStep();
    try {
      if (kit && !this.document.getComponent(kit.name)) this.document.upsertComponent(kitComponent(kit));
      const { x, y } = this.scene.viewCenter() || { x: 300, y: 240 };
      const el = this.agent.insertInstance(componentId, { x: x - 100, y: y - 80 });
      while ([...this.worldEl.children].some((n) => n.style.left === el.style.left && n.style.top === el.style.top)) {
        el.style.left = `${parseFloat(el.style.left) + 24}px`;
        el.style.top = `${parseFloat(el.style.top) + 24}px`;
      }
      this.worldEl.appendChild(el);
      if (kit) this.#sizeKitInstance(el);
      this.scene.pushStep(step);
      this.scene.rehydrateCanvases();
      this.scene.select(el);
    } catch (err) {
      this.scene.revertTo(step);
      this.showToast(err.message);
    }
  }

  /** Artboards stack their layers and ignore them when working out a width. Kit components are made to sit in a row and hug or fill. */
  #sizeKitInstance(el) {
    const { style } = el;
    if (/flex/.test(style.display)) style.flexDirection ||= 'row';
    if (style.width.endsWith('px')) return;
    const fills = style.width === '100%';
    style.containerType = 'normal';
    style.width = '';
    const hugged = el.offsetWidth;
    style.width = 'max-content';
    const natural = Math.ceil(el.getBoundingClientRect().width / this.camera.scale);
    style.width = !fills && Math.abs(hugged - natural) <= 1 ? '' : `${fills ? Math.min(320, Math.max(240, natural)) : natural}px`;
  }

  #bindLibrary() {
    const byId = (id) => document.getElementById(id);
    const chip = (attr, value, label, active) => `<button class="pill${active ? ' active' : ''}" ${attr}="${escapeHtml(value)}">${escapeHtml(label)}</button>`;
    byId('compLibraryTabs').addEventListener('click', (e) => {
      const tab = e.target.closest('[data-lib]')?.dataset.lib;
      if (!tab) return;
      byId('compLibraryTabs').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.lib === tab));
      byId('compList').classList.toggle('hidden', tab !== 'local');
      byId('uiKitGrid').classList.toggle('hidden', tab !== 'kit');
      byId('iconPackPanel').classList.toggle('hidden', tab !== 'icons');
      if (tab === 'kit') this.#renderUiKit();
      if (tab === 'icons' && !byId('iconGrid').children.length) renderIcons();
    });
    byId('uiKitGrid').addEventListener('click', (e) => {
      const kit = UI_KIT_COMPONENTS.find((c) => c.id === e.target.closest('[data-kit]')?.dataset.kit);
      if (kit) this.#insertInstance(kit.name, kit);
    });

    const categories = [...new Set(ICON_PACK.map((icon) => icon.category))];
    let category = '';
    const renderIcons = () => {
      const icons = searchIcons(byId('inpIconSearch').value, category);
      byId('iconCategories').innerHTML = ['', ...categories].map((c) => chip('data-icon-cat', c, c || 'All', c === category)).join('');
      byId('iconGrid').innerHTML = icons.map((icon) => `<button data-icon-id="${icon.id}" title="${escapeHtml(icon.name)}" aria-label="${escapeHtml(icon.name)}">${renderIconSvg(icon.id, { size: 18, strokeWidth: 1.6 })}</button>`).join('')
        || '<p class="home-empty">No icons found</p>';
    };
    byId('inpIconSearch').addEventListener('input', renderIcons);
    byId('iconCategories').addEventListener('click', (e) => {
      const b = e.target.closest('[data-icon-cat]');
      if (!b) return;
      category = b.dataset.iconCat;
      renderIcons();
    });
    byId('iconGrid').addEventListener('click', (e) => {
      const id = e.target.closest('[data-icon-id]')?.dataset.iconId;
      if (id) this.#insertIcon(id);
    });

    byId('filterPresets').innerHTML = FILTER_PRESETS.map((p) => chip('data-filter-preset', p.id, p.label.split(' ')[0])).join('');
    byId('filterSliders').innerHTML = FILTER_SLIDERS.map(([id, , label, min, max]) => `
      <label class="adj-row"><span class="prop-lbl">${label}</span><input type="range" class="p-slider" id="${id}" min="${min}" max="${max}" step="1" /><span class="unit" id="${id}Lbl"></span></label>`).join('');
  }

  /** The kit list shows each component as it really draws, scaled down. Built the first time it is opened. */
  #renderUiKit() {
    const grid = document.getElementById('uiKitGrid');
    if (grid.children.length) return;
    const doc = new PaperDocument();
    grid.innerHTML = UI_KIT_COMPONENTS.map((c) => `
      <button class="kit-item" data-kit="${c.id}" title="${escapeHtml(c.desc)}">
        <span class="kit-preview" inert></span>
        <span class="kit-name">${escapeHtml(c.name.replace(/^Kit/, ''))}</span>
      </button>`).join('');
    UI_KIT_COMPONENTS.forEach((kit, i) => {
      const box = grid.children[i].firstElementChild;
      const el = drawInstance(this.scene, doc, doc.upsertComponent(kitComponent(kit)), {});
      // Only a picture: without ids, nothing can mistake it for a layer
      for (const node of [el, ...el.querySelectorAll('*')]) for (const { name } of [...node.attributes]) if (name.startsWith('data-')) node.removeAttribute(name);
      box.append(el);
      // At its own size first, not squeezed into the thumbnail
      Object.assign(el.style, { position: 'relative', left: '0', top: '0', flexShrink: '0', maxWidth: '280px' });
      if (!el.style.width.endsWith('px')) el.style.width = 'max-content';
      el.style.transform = `scale(${Math.min(1, (box.clientWidth - 16) / el.offsetWidth, (box.clientHeight - 12) / el.offsetHeight) || 1})`;
    });
  }

  #insertIcon(iconId) {
    const icon = ICON_PACK.find((i) => i.id === iconId);
    let host = this.scene.selectedEl;
    // A component instance is drawn from its component, so new layers go next to it instead of inside
    while (host && host !== this.worldEl && (host.closest(INSTANCE) || host.closest('svg') || !/^(ARTICLE|DIV|SECTION|MAIN|HEADER|FOOTER|NAV|ASIDE|FORM|LI|UL|OL)$/.test(host.tagName) || host.dataset.shader)) host = host.parentElement;
    const step = this.scene.makeStep();
    if (!host || host === this.worldEl) {
      const { x, y } = this.scene.viewCenter() || { x: 300, y: 240 };
      host = this.scene.buildArtboard({ name: icon.name, x: Math.round(x - 44), y: Math.round(y - 44), w: 88, bg: '#FFFFFF', radius: 14, padX: 32, padY: 32 });
      host.style.color = '#181818';
      this.worldEl.append(host);
    }
    const holder = document.createElement('div');
    holder.innerHTML = renderIconSvg(icon.id, { size: 24 });
    const svg = holder.firstElementChild;
    Object.assign(svg.dataset, { icon: icon.id, nodeId: nextId('icon'), label: icon.name });
    svg.style.flexShrink = '0';
    host.append(svg);
    this.scene.pushStep(step);
    this.scene.select(svg);
    this.onSceneMutated();
    this.tools.emitAudio('commit');
  }

  /** Puts three restyled copies of the selected artboard or frame beside it */
  remixSelection() {
    const source = this.scene.selectedEl;
    if (!canRemix(source)) {
      this.showToast('Select an artboard or frame to remix');
      return;
    }
    const GAP = 60;
    const board = source.closest('.paper-artboard') || source;
    const box = (el) => ({ x: parseFloat(el.style.left) || 0, y: parseFloat(el.style.top) || 0, w: el.offsetWidth, h: el.offsetHeight });
    const from = box(board);
    const [w, h] = [source.offsetWidth, source.offsetHeight];
    const row = w * 3 + GAP * 2;
    // The first gap to the right that holds all three
    let left = from.x + from.w + GAP;
    const others = [...this.worldEl.querySelectorAll('.paper-artboard')].map(box).filter((b) => b.y < from.y + h + GAP && b.y + b.h > from.y - GAP).sort((a, b) => a.x - b.x);
    for (const b of others) if (b.x < left + row + GAP && b.x + b.w > left - GAP) left = b.x + b.w + GAP;

    // See-through frames take the color behind them along, or a dark theme's light text would land on nothing
    let behind = source;
    while (behind !== board && !cssColor(getComputedStyle(behind).backgroundColor)) behind = behind.parentElement;
    const themes = pickRemixThemes(3, this._remixSeed);
    this._remixSeed += 1;
    const step = this.scene.makeStep();
    try {
      const clones = themes.map((theme, i) => {
        const { clone } = copyLayer(source);
        const name = `${source.dataset.label || 'Frame'} · ${theme.label}`;
        const label = clone.querySelector(':scope > .ab-label');
        label?.remove(); // Not part of the design, so it isn't restyled
        if (!fillLayers(clone.style.backgroundImage).length && !clone.dataset.shader && !cssColor(getComputedStyle(source).backgroundColor)) {
          clone.style.backgroundColor = cssColor(getComputedStyle(behind).backgroundColor) || '#FFFFFF';
        }
        for (const prop of ['position', 'right', 'bottom', 'margin', 'grid-column', 'grid-row', 'flex']) clone.style.removeProperty(prop);
        if (source !== board) clone.style.height = clone.style.height && `${h}px`;
        clone.style.width = `${w}px`;
        applyRemixThemeToClone(clone, theme);
        asArtboard(clone, { name, x: Math.round(left + i * (w + GAP)), y: from.y });
        this.worldEl.append(clone);
        return clone;
      });
      this.scene.pushStep(step);
      this.scene.rehydrateCanvases();
      this.scene.select(clones[0]);
      this.onSceneMutated();
      this.fitWorkspace([board, ...clones]);
      this.tools.emitAudio('commit');
      this.showToast(`Remixed as ${themes.map((t) => t.label).join(', ')}`);
    } catch (err) {
      this.scene.revertTo(step);
      this.showToast(`Can't remix this: ${err.message}`);
    }
  }

  /** Runs an edit that draws the selected component instance again, and selects the new drawing */
  #redrawSelected(edit) {
    const instance = this.scene.selectedEl?.closest(INSTANCE);
    if (!instance) return;
    const step = this.scene.makeStep();
    const { nodeId } = instance.dataset;
    try {
      edit(instance);
      this.scene.pushStep(step);
      this.scene.rehydrateCanvases();
      this.scene.select(this.worldEl.querySelector(nodeSelector(nodeId)));
    } catch (err) {
      this.scene.revertTo(step);
      this.showToast(err.message);
    }
  }

  #syncInstanceProps(instance, show) {
    const box = document.getElementById('instanceProps');
    const reset = document.getElementById('btnResetOverrides');
    const comp = instance && this.document.getComponent(instance.dataset.componentRef);
    box.classList.toggle('hidden', !comp);
    reset.classList.toggle('hidden', !comp);
    document.getElementById('propCompactRow').classList.toggle('hidden', Boolean(comp));
    if (!comp) return;
    reset.disabled = !this.agent.hasOverrides(instance);
    const values = { ...comp.props, ...instanceProps(instance) };
    const fields = Object.entries(values).filter(([key, v]) => key !== 'children' && (v === null || typeof v !== 'object'));
    const key = JSON.stringify([comp.id, fields.map(([name, v]) => [name, typeof v])]);
    if (box.dataset.key !== key) {
      box.dataset.key = key;
      box.innerHTML = fields.map(([name, v], i) => (typeof v === 'boolean'
        ? `<label class="clip-row"><input type="checkbox" id="instProp${i}" data-inst-prop="${escapeHtml(name)}" /><span>${escapeHtml(name)}</span></label>`
        : `<label class="prop-lbl" for="instProp${i}">${escapeHtml(name)}</label><input class="p-text-in" type="${typeof v === 'number' ? 'number' : 'text'}" step="any" id="instProp${i}" data-inst-prop="${escapeHtml(name)}" />`)).join('')
        || '<span class="prop-lbl">This component has no props</span>';
    }
    fields.forEach(([, v], i) => {
      if (typeof v === 'boolean') document.getElementById(`instProp${i}`).checked = v;
      else show(`instProp${i}`, v ?? '');
    });
  }

  /** One row per fill stacked above the base color. Rows stay in place while their color picker is open. */
  #syncFillStack(layers) {
    const box = document.getElementById('fillStack');
    const fills = layers.map(describeFill);
    const key = JSON.stringify(fills.map((f) => [f.kind, f.colors.length]));
    if (box.dataset.key !== key) {
      box.dataset.key = key;
      box.innerHTML = fills.map((f, i) => `
        <div class="p-field full fill-layer" data-fill="${i}">
          ${f.colors.slice(0, 4).map((c, n) => `<input type="color" class="swatch-in" data-fill-color="${n}" aria-label="Color ${n + 1} of fill ${i + 1}" />`).join('')}
          <span class="fill-kind">${f.kind[0].toUpperCase()}${f.kind.slice(1)}</span>
          <span class="unit"></span>
          <button class="p-mini-btn" data-fill-del="${i}" title="Remove fill" aria-label="Remove fill ${i + 1}">×</button>
        </div>
      `).join('');
    }
    box.querySelectorAll('.fill-layer').forEach((row, i) => {
      row.querySelectorAll('[data-fill-color]').forEach((input, n) => { if (input !== document.activeElement) input.value = hexOf(fills[i].colors[n]); });
      row.querySelector('.unit').textContent = fills[i].kind === 'solid' ? alphaLabel(fills[i].colors[0]) : '';
    });
  }

  syncInspectorValues() {
    const sel = this.scene.selectedEl;
    const unEl = document.getElementById('inspUnselected');
    const selEl = document.getElementById('inspSelected');
    const headerLeft = document.getElementById('inspHeaderLeft');

    if (!sel) {
      unEl.classList.remove('hidden');
      selEl.classList.add('hidden');
      headerLeft.innerHTML = `<img class="avatar-img" src="./assets/avatar.jpg" alt="Pratik Rai" style="width:20px;height:20px;" />`;
      return;
    }

    unEl.classList.add('hidden');
    selEl.classList.remove('hidden');
    headerLeft.innerHTML = `<span class="insp-doc-label">${escapeHtml(sel.dataset.label || 'Document')}</span>`;

    const cs = getComputedStyle(sel);
    // A field being typed in keeps its text ("0." on the way to "0.05"), unless the selection moved to another layer
    const typing = this._inspectedEl === sel ? document.activeElement : null;
    this._inspectedEl = sel;
    const show = (id, value) => {
      const field = document.getElementById(id);
      if (field !== typing) field.value = value;
    };
    const mark = (segId, isActive) => document.querySelectorAll(`#${segId} button`).forEach((b) => b.classList.toggle('active', isActive(b.dataset)));
    show('inpRot', Math.round(parseFloat(cs.rotate) || 0));
    show('inpX', Math.round(parseFloat(sel.style.left) || 0));
    show('inpY', Math.round(parseFloat(sel.style.top) || 0));
    show('inpW', sel.style.width ? Math.round(parseFloat(sel.style.width)) : 'Fit');
    show('inpH', sel.style.height ? Math.round(parseFloat(sel.style.height)) : 'Fit');
    show('inpGap', Math.round(parseFloat(cs.gap) || 0));
    show('inpPadX', Math.round(parseFloat(cs.paddingLeft) || 0));
    show('inpPadY', Math.round(parseFloat(cs.paddingTop) || 0));
    document.getElementById('inpClip').checked = cs.overflow === 'hidden';

    const rad = Math.round(parseFloat(cs.borderRadius) || 0);
    show('inpRadius', rad);
    show('inpRadiusSlider', Math.min(48, rad));
    const radii = Object.entries(CORNERS).map(([id, prop]) => {
      const corner = Math.round(parseFloat(cs[prop]) || 0);
      show(id, corner);
      return corner;
    });
    const showCorners = this._cornersOpen || radii.some((corner) => corner !== radii[0]);
    document.getElementById('cornerGrid').classList.toggle('hidden', !showCorners);
    document.getElementById('btnCorners').classList.toggle('active', showCorners);
    const rawOp = parseFloat(cs.opacity);
    show('inpOpacity', Math.round((Number.isFinite(rawOp) ? rawOp : 1) * 100));
    show('inpOutlineW', Math.round(parseFloat(cs.borderWidth) || 0));

    show('inpOutlineHex', (cssColor(cs.borderTopWidth === '0px' ? 'rgba(0, 0, 0, 0.12)' : cs.borderTopColor) || '').replace('#', ''));
    document.getElementById('inpOutlineAlpha').textContent = alphaLabel(cs.borderTopWidth === '0px' ? 'rgba(0, 0, 0, 0.12)' : cs.borderTopColor);
    show('inpBlend', cs.mixBlendMode);
    // Presets are matched by their computed form, which the browser writes in its own order
    const probe = document.createElement('i').style;
    const normalized = (shadow) => { probe.boxShadow = ''; probe.boxShadow = shadow; return probe.boxShadow; };
    const shadow = sel.style.boxShadow || 'none';
    mark('shadowPresetSeg', (d) => normalized(SHADOW_PRESETS[d.shadow]) === normalized(shadow));
    const custom = parseShadow(cs.boxShadow);
    document.getElementById('shadowCustom').classList.toggle('hidden', !custom);
    if (custom) {
      for (const [id, key] of Object.entries(SHADOW_FIELDS)) show(id, Math.round(custom[key] * 10) / 10);
      show('inpShadowColor', hexOf(custom.color));
      document.getElementById('lblShadowAlpha').textContent = alphaLabel(custom.color);
    }
    const blur = Math.round(parseFloat((cs.backdropFilter || '').match(/blur\(([\d.]+)px\)/)?.[1]) || 0);
    show('inpBlur', blur);
    show('inpBlurSlider', Math.min(32, blur));
    const filters = { ...readFilters(sel), backdropBlur: blur };
    for (const [id, key, , min, max, unit] of FILTER_SLIDERS) {
      show(id, Math.min(max, Math.max(min, filters[key])));
      document.getElementById(`${id}Lbl`).textContent = `${Math.round(filters[key])}${unit}`;
    }
    mark('filterPresets', (d) => Object.entries(FILTER_PRESETS.find((p) => p.id === d.filterPreset).values).every(([key, v]) => Math.abs(filters[key] - v) < 0.6));

    const isGrid = cs.display.endsWith('grid');
    mark('layoutModeSeg', (d) => (d.lmode === 'grid' ? isGrid : cs.display.endsWith('flex')));
    document.getElementById('gridControls').classList.toggle('hidden', !isGrid);
    document.getElementById('flexControls').classList.toggle('hidden', isGrid);
    if (isGrid) {
      show('inpGridCols', gridTracks(sel.style.gridTemplateColumns) || 1);
      show('inpGridRows', gridTracks(sel.style.gridTemplateRows) || 'auto');
      show('inpGridColGap', Math.round(parseFloat(cs.columnGap) || 0));
      show('inpGridRowGap', Math.round(parseFloat(cs.rowGap) || 0));
    }
    const inGrid = Boolean(sel.parentElement) && !sel.classList.contains('paper-artboard') && getComputedStyle(sel.parentElement).display.endsWith('grid');
    document.getElementById('gridItemControls').classList.toggle('hidden', !inGrid);
    if (inGrid) {
      const grid = getComputedStyle(sel.parentElement);
      const own = sel.parentElement.style; // The computed template also lists tracks the browser added
      show('inpGridColSpan', gridSpan(cs.gridColumnStart, cs.gridColumnEnd, own.gridTemplateColumns || grid.gridTemplateColumns));
      show('inpGridRowSpan', gridSpan(cs.gridRowStart, cs.gridRowEnd, own.gridTemplateRows || grid.gridTemplateRows));
    }

    const vector = sel.matches('svg[data-vector="true"]') ? sel.querySelector('path') : null;
    document.getElementById('vectorSection').classList.toggle('hidden', !vector);
    if (vector) {
      const vs = getComputedStyle(vector);
      const noFill = vs.fill === 'none';
      show('inpVecStroke', (rgbToHex(vs.stroke) || '#000000').toLowerCase());
      show('inpVecWidth', Math.round(parseFloat(vs.strokeWidth) * 10) / 10 || 0);
      show('inpVecFill', ((!noFill && rgbToHex(vs.fill)) || '#ffffff').toLowerCase());
      document.getElementById('btnVecNoFill').classList.toggle('active', noFill);
      document.getElementById('inpVecClosed').checked = /z\s*$/i.test(vector.getAttribute('d') || '');
    }

    mark('flexDirSeg', (d) => d.dir === cs.flexDirection);
    const cell = this.#alignmentCell(cs);
    document.querySelectorAll('#alignMatrix button').forEach((b, i) => b.classList.toggle('active', i === cell));

    // Component Props section
    const instance = sel.closest(INSTANCE);
    const compRoot = sel.closest('[data-component="true"]');
    const propsSec = document.getElementById('propsSection');
    if (compRoot) {
      propsSec.classList.remove('hidden');
      const nameNode = compRoot.querySelector('[data-prop-bind="name"]');
      const latinNode = compRoot.querySelector('[data-prop-bind="latin"]');
      if (nameNode) show('propName', nameNode.textContent);
      if (latinNode) show('propLatin', latinNode.textContent);
      document.querySelectorAll('[data-prop-for]').forEach((n) => n.classList.toggle('hidden', !(n.dataset.propFor === 'name' ? nameNode : latinNode)));
      const dynHost = document.getElementById('legacyDynamicProps');
      if (dynHost) {
        const extraNodes = [...compRoot.querySelectorAll('[data-prop-bind]')].filter((n) => n.dataset.propBind !== 'name' && n.dataset.propBind !== 'latin');
        dynHost.classList.toggle('hidden', !extraNodes.length);
        const key = extraNodes.map((n) => n.dataset.propBind).join(',');
        if (dynHost.dataset.keys !== key || dynHost.dataset.compId !== (compRoot.dataset.nodeId || '')) {
          dynHost.dataset.keys = key;
          dynHost.dataset.compId = compRoot.dataset.nodeId || '';
          dynHost.innerHTML = extraNodes.map((n) => {
            const prop = n.dataset.propBind;
            return `<label class="prop-lbl">${escapeHtml(prop)}</label><input class="p-text-in" type="text" data-legacy-bind="${escapeHtml(prop)}" value="${escapeHtml(n.textContent)}" />`;
          }).join('');
        } else {
          extraNodes.forEach((n) => {
            const inp = dynHost.querySelector(`[data-legacy-bind="${CSS.escape(n.dataset.propBind)}"]`);
            if (inp && document.activeElement !== inp) inp.value = n.textContent;
          });
        }
      }
      mark('propCompact', (d) => d.val === (compRoot.style.padding === '8px' ? 'on' : 'off'));
    } else {
      propsSec.classList.add('hidden');
      document.getElementById('legacyDynamicProps')?.classList.add('hidden');
    }
    this.#syncInstanceProps(instance, show);

    // Typography section (shown whenever a text node is selected)
    const isTextNode = ['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'P', 'SPAN', 'STRONG', 'EM', 'B', 'I', 'SMALL', 'A', 'LI', 'LABEL', 'BUTTON'].includes(sel.tagName);
    const typoSec = document.getElementById('typoSection');
    if (isTextNode) {
      typoSec.classList.remove('hidden');
      show('inpFontSize', Math.round(parseFloat(cs.fontSize) || 14));
      show('inpFontWeight', String(Math.round((parseInt(cs.fontWeight, 10) || 400) / 100) * 100));
      const face = (stack) => stack.replace(/["'\s]/g, '').toLowerCase();
      const fontSelect = document.getElementById('inpFontFamily');
      const rootStyle = getComputedStyle(document.documentElement);
      fontSelect.selectedIndex = [...fontSelect.options].findIndex((o) => face(rootStyle.getPropertyValue(o.value.slice(4, -1))) === face(cs.fontFamily));
      show('inpLetterSpacing', Number(((parseFloat(cs.letterSpacing) || 0) / (parseFloat(cs.fontSize) || 14)).toFixed(3)));
      const tHex = rgbToHex(cs.color) || '#181818';
      show('inpTextColor', tHex);
      show('inpTextHex', tHex.replace('#', ''));
      document.querySelectorAll('#textAlignSeg button').forEach((b) => {
        b.classList.toggle('active', cs.textAlign.startsWith(b.dataset.talign));
      });
    } else {
      typoSec.classList.add('hidden');
    }

    // Fill & Shader mode
    const hex = rgbToHex(cs.backgroundColor) || '#FFFFFF';
    show('inpFillColor', hex);
    show('inpFillHex', hex.replace('#', ''));
    const hasShader = Boolean(sel.dataset.shader);
    const layers = fillLayers(cs.backgroundImage);
    const mode = hasShader ? 'shader' : layers.some((layer) => /^(linear|radial|conic)$/.test(describeFill(layer).kind)) ? 'gradient' : 'solid';
    this.#syncFillStack(layers);
    // Under a lone gradient the base color can't be seen, so it only shows once there is one, or in a stack
    document.getElementById('fillColorField').classList.toggle('hidden', mode === 'gradient' && layers.length < 2 && !cssColor(cs.backgroundColor));
    document.getElementById('inpFillAlpha').textContent = alphaLabel(cs.backgroundColor);
    document.getElementById('shaderUniformBox').classList.toggle('hidden', !hasShader);
    document.querySelectorAll('#fillModeSeg button').forEach((b) => {
      b.classList.toggle('active', b.dataset.fmode === mode);
    });
    if (hasShader) {
      show('inpShaderAngle', sel.dataset.shaderAngle || 132);
      show('inpShaderTilt', sel.dataset.shaderTilt || 58);
      const live = this.shaderEngine.getProps(sel.querySelector(':scope > canvas.paper-gl-canvas'));
      const speed = Number(sel.dataset.shaderSpeed ?? live?.speed ?? 1);
      show('inpShaderSpeed', Math.round(speed * 100));
      document.getElementById('lblShaderSpeed').textContent = `${speed.toFixed(1)}×`;
      document.querySelectorAll('#shaderTintRow .tint-dot').forEach((d) => d.classList.toggle('active', d.dataset.stint === (sel.dataset.shaderTint || 'default')));
      document.querySelectorAll('#shaderTypeGrid button').forEach((b) => {
        b.classList.toggle('active', b.dataset.stype === sel.dataset.shader);
      });
    }

    // Selection Colors (OKLCH + counts)
    const colors = extractSelectionColors(sel);
    document.getElementById('selectionColorsList').innerHTML = colors.map((c) => `
      <div class="sel-color-item">
        <span class="sel-color-left"><span class="sel-sw" style="background:${c.hex}"></span><span>${c.oklch}</span></span>
        <span>⊙ ${c.count}</span>
      </div>
    `).join('');
  }

  /** Which cell of the 3×3 alignment grid matches, as seen on screen: in a row, "justify" runs left to right. -1 when none does. */
  #alignmentCell(cs) {
    const place = (value) => (/end$/.test(value) ? 2 : value === 'center' ? 1 : /^(normal|stretch|((flex|flow)-)?start)$/.test(value) ? 0 : -1);
    const align = place(cs.alignItems);
    const justify = place(cs.justifyContent);
    if (!cs.display.includes('flex') || align < 0 || justify < 0) return -1;
    return cs.flexDirection.startsWith('column') ? justify * 3 + align : align * 3 + justify;
  }

  renderCodeDrawer() {
    const drawer = document.getElementById('codeDrawer');
    if (drawer.classList.contains('hidden')) return;
    document.getElementById('codeOutput').textContent = serializeCode(this.scene.selectedEl, this.codeTab);
  }

  /** Opens the browser's print dialog, where "Save as PDF" is, with one artboard per page and nothing else */
  #printBoards(boards, name) {
    try {
      const sheets = boards.map((el) => this.agent.layerSvg(el));
      const frame = document.createElement('iframe');
      frame.id = 'printFrame';
      frame.style.cssText = 'position:fixed;left:-10000px;width:1px;height:1px;border:0;';
      document.getElementById('printFrame')?.remove();
      document.body.appendChild(frame);
      const doc = frame.contentDocument;
      doc.title = name;
      doc.head.innerHTML = `<style>*{-webkit-print-color-adjust:exact;print-color-adjust:exact}body{margin:0}section{break-after:page;overflow:hidden}section:last-child{break-after:auto}svg{display:block}
        ${sheets.map(({ width, height }, i) => `@page sheet${i}{size:${width}px ${height}px;margin:0}section:nth-child(${i + 1}){page:sheet${i};width:${width}px;height:${height}px}`).join('')}</style>`;
      doc.body.innerHTML = sheets.map(({ svg }) => `<section>${svg}</section>`).join('');
      frame.contentWindow.addEventListener('afterprint', () => setTimeout(() => frame.remove(), 0));
      Promise.all([...doc.images].map((img) => img.decode().catch(() => {}))).then(() => frame.contentWindow.print());
    } catch (err) {
      this.showToast(`Could not export PDF: ${err.message}`);
    }
  }

  #bindUI() {
    // Home Sidebar Navigation: Recents | All Projects (your files only) | Shader Kit (real WebGL2 art captures, 0ms switch!)
    let homeShadersRendered = false;
    const ensureHomeShaderKit = () => {
      if (homeShadersRendered) return;
      homeShadersRendered = true;
      const grid = document.getElementById('homeShadersGrid');
      if (!grid) return;
      grid.innerHTML = SHADER_CATALOG.map((sh) => `
        <button class="project-card" data-launch-shader="${sh.id}">
          <div class="project-preview shader-prev">
            <img class="sh-prev-img" src="./assets/shaders/${sh.id}.jpg" alt="${sh.label}" loading="lazy" decoding="async" />
            <span class="prev-tag" style="position:absolute;bottom:8px;left:8px;">${sh.id}</span>
          </div>
          <div class="project-meta">
            <strong>${sh.componentName}</strong>
            <span>${sh.desc} · WebGL2</span>
          </div>
        </button>
      `).join('');

      grid.querySelectorAll('[data-launch-shader]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.#openProject('Shader Kit', { templateKey: 'shaders', shaderId: btn.dataset.launchShader });
        });
      });
    };

    const setHomeTab = (tab, folder = null) => {
      Object.assign(this._home, { tab, folder });
      if (this.isNativeHost && !this._home.resources) window.webkit.messageHandlers.paperNative.postMessage({ type: 'listHomeResources' });
      document.querySelectorAll('.home-nav-item[data-hnav]').forEach((b) => {
        b.classList.toggle('active', b.dataset.hnav === tab && !folder);
      });
      const titleEl = document.getElementById('homeTitle');
      const subEl = document.getElementById('homeSubtitle');
      const recentsSec = document.getElementById('homeProjectsSection');
      const allSec = document.getElementById('homeAllProjectsSection');
      const shSec = document.getElementById('homeShadersSection');

      recentsSec?.classList.toggle('hidden', tab !== 'recents');
      allSec?.classList.toggle('hidden', tab !== 'projects');
      shSec?.classList.toggle('hidden', tab !== 'shaders');
      document.getElementById('homeArchiveSection').classList.toggle('hidden', tab !== 'archive');
      document.getElementById('homeSearchRow').classList.toggle('hidden', tab === 'shaders');
      this.renderSavedProjectsList(JSON.stringify(this._savedProjectsCache || []));

      if (tab === 'shaders') {
        if (titleEl) titleEl.textContent = 'Shader Kit';
        if (subEl) subEl.textContent = `${SHADER_CATALOG.length} zero-dependency GLSL 300 es shaders — tap any card to open and steer with Apple Pencil tilt.`;
        ensureHomeShaderKit();
      } else if (tab === 'projects') {
        if (titleEl) titleEl.textContent = this.#homeFolders().find((f) => f.id === folder)?.name || 'All Projects';
        if (subEl) subEl.textContent = 'Documents saved on this device as plain HTML, CSS & WebGL2.';
      } else if (tab === 'archive') {
        if (titleEl) titleEl.textContent = 'Archive';
        if (subEl) subEl.textContent = 'Projects you have put away. Restore one to see it in Recents again.';
      } else {
        if (titleEl) titleEl.textContent = 'Recents';
        if (subEl) subEl.textContent = 'Plain HTML, CSS & WebGL2 canvases — synced live over local Paper MCP.';
      }
    };
    this._setHomeTab = setHomeTab;
    this.#bindHome();
    this.#bindLibrary();
    document.querySelectorAll('.home-nav-item[data-hnav]').forEach((btn) => {
      btn.addEventListener('click', () => setHomeTab(btn.dataset.hnav));
    });

    // Bottom-Left Minimal Account Menu (Pratik Rai)
    const profPop = document.getElementById('profilePopover');
    document.getElementById('btnHomeProfile')?.addEventListener('click', (e) => {
      e.stopPropagation();
      profPop?.classList.toggle('hidden');
    });
    document.getElementById('btnProfMcp')?.addEventListener('click', () => {
      profPop?.classList.add('hidden');
      document.getElementById('btnHomeMcp')?.click();
    });
    document.getElementById('projectsHome')?.addEventListener('click', (e) => {
      if (!e.target.closest('.home-foot')) profPop?.classList.add('hidden');
    });

    // Home / Editor navigation + Multi-Project Disk Switcher (captures clean canvas snapshot first!)
    document.getElementById('btnGoHome').addEventListener('click', () => this.#afterTitleCommitted(() => this.#goHome()));
    document.querySelectorAll('[data-open-project]').forEach((card) => {
      card.addEventListener('click', () => {
        const key = card.dataset.openProject;
        const name = key === 'sunlight' ? 'Sunlight App' : (key === 'shaders' ? 'Shader Kit' : 'Barley');
        this.#openProject(name, { templateKey: key });
      });
    });
    document.getElementById('btnNewFile').addEventListener('click', () => this.#createNewFile());

    // Rename project in-place on disk (reverts on collision/invalid name)
    const docNameEl = document.getElementById('docName');
    if (docNameEl) {
      this._lastSavedDocName = docNameEl.textContent?.trim() || 'Barley';
      docNameEl.addEventListener('focus', () => { this._renamingDoc = true; });
      docNameEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          docNameEl.blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          docNameEl.textContent = this._lastSavedDocName || '';
          docNameEl.blur();
        }
      });
      docNameEl.addEventListener('blur', () => {
        if (!this._renamingDoc) return;
        this._renamingDoc = false;
        const next = (docNameEl.textContent || '').replace(/\s+/g, ' ').trim();
        // Reject blank, ".", "..", or dot-only names locally before sending to native (allow legacy "/" which native maps to "-")
        if (!next || /^\.+$/.test(next)) {
          this.#setDocTitle(this._lastSavedDocName || '');
          if (next) this.showToast(`Invalid project name "${next}"`);
          return;
        }
        this.#setDocTitle(next);
        this.#requestRename(next);
      });
    }

    // Export & Native iPadOS Share Sheet Popover
    const exportPop = document.getElementById('exportPopover');
    document.getElementById('btnOpenExport')?.addEventListener('click', (e) => {
      e.stopPropagation();
      exportPop.classList.toggle('hidden');
      this.#syncFloatingExcludedRects();
    });
    document.getElementById('btnCloseExport')?.addEventListener('click', () => {
      exportPop.classList.add('hidden');
      this.#syncFloatingExcludedRects();
    });
    const closeExport = () => {
      exportPop.classList.add('hidden');
      this.#syncFloatingExcludedRects();
    };
    const postNative = (message) => window.webkit.messageHandlers.paperNative.postMessage(message);
    const exportName = (el) => (el?.dataset.label || this._lastSavedDocName || 'Paper').replace(/[^\w .-]+/g, '-').trim() || 'Paper';
    const download = (blob, filename) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      this.showToast(`Downloaded ${filename}`);
    };
    /** The selected artboard, or the first one */
    const exportTarget = () => {
      const board = this.scene.selectedEl?.closest('.paper-artboard') || this.worldEl.querySelector('.paper-artboard');
      if (!board) this.showToast('There is nothing on this page to export');
      return board;
    };
    const shareImage = async (format) => {
      closeExport();
      if (!this.isNativeHost) {
        const board = exportTarget();
        if (!board) return;
        try {
          const { data, mimeType } = await rasterize(this.agent.layerSvg(board), format, '2x');
          download(await (await fetch(`data:${mimeType};base64,${data}`)).blob(), `${exportName(board)}.${format}`);
        } catch (err) {
          this.showToast(`Could not export ${format.toUpperCase()}: ${err.message}`);
        }
        return;
      }
      // Hide all transient UI chrome (selection handles, 120Hz pill, thumb rail, popovers) for a pure export!
      this.stageEl.classList.add('capturing-thumb');
      const selAb = this.scene.selectedEl?.closest('.paper-artboard');
      const sr = this.stageEl.getBoundingClientRect();
      let targetRect = { x: sr.left, y: sr.top, w: sr.width, h: sr.height };
      if (selAb) {
        const ar = selAb.getBoundingClientRect();
        // Intersect selected artboard with visible canvas stage (+ subtle 12px breathing room)
        const pad = 12;
        const x1 = Math.max(sr.left, ar.left - pad);
        const y1 = Math.max(sr.top, ar.top - pad);
        const x2 = Math.min(sr.right, ar.right + pad);
        const y2 = Math.min(sr.bottom, ar.bottom + pad);
        if ((x2 - x1) > 60 && (y2 - y1) > 60) targetRect = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
      }
      requestAnimationFrame(() => requestAnimationFrame(() => {
        postNative({ type: 'shareSnapshot', rect: targetRect, ...(format === 'jpg' && { format, name: exportName(selAb) }) });
      }));
    };
    document.getElementById('btnSharePng')?.addEventListener('click', () => shareImage('png'));
    document.getElementById('btnExportJpg').addEventListener('click', () => shareImage('jpg'));
    document.getElementById('btnExportSvg').addEventListener('click', () => {
      closeExport();
      const board = exportTarget();
      if (!board) return;
      try {
        const { svg } = this.agent.layerSvg(board);
        const name = `${exportName(board)}.svg`;
        if (!this.isNativeHost) {
          download(new Blob([svg], { type: 'image/svg+xml' }), name);
          return;
        }
        const bytes = new TextEncoder().encode(svg);
        let binary = '';
        for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        postNative({ type: 'shareFile', name, mimeType: 'image/svg+xml', base64: btoa(binary) });
      } catch (err) {
        this.showToast(`Could not export SVG: ${err.message}`);
      }
    });
    document.getElementById('btnExportPdf').addEventListener('click', () => {
      closeExport();
      const selAb = this.scene.selectedEl?.closest('.paper-artboard');
      const boards = selAb ? [selAb] : [...this.worldEl.querySelectorAll('.paper-artboard')];
      if (!boards.length) {
        this.showToast('There is nothing on this page to export');
        return;
      }
      const name = selAb ? exportName(selAb) : this._lastSavedDocName || 'Paper';
      if (this.isNativeHost) postNative({ type: 'exportPDF', name, ...(selAb && { nodeIds: [selAb.dataset.nodeId] }) });
      else this.#printBoards(boards, name);
    });
    document.getElementById('btnShareHtml')?.addEventListener('click', () => {
      exportPop.classList.add('hidden');
      this.#afterTitleCommitted(() => {
        const snap = this.#saveCurrentProjectNow();
        if (!snap) {
          this.showToast('Project is still loading. Try again in a moment');
          return;
        }
        if (this.isNativeHost) {
          window.webkit.messageHandlers.paperNative.postMessage({ type: 'shareHTML', ...snap });
          return;
        }
        const bg = snap.pageBg || '#EEEEEE';
        const fg = '#181818';
        const safeCss = (snap.tokensCSS || '').replace(/<\//g, '<\\/');
        const docHtml = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(snap.name)} — Paper for iPad</title><style>*{box-sizing:border-box;margin:0;padding:0;}body{background:${bg};color:${fg};font-family:-apple-system,BlinkMacSystemFont,'SF Pro Text',sans-serif;min-height:100vh;padding:40px;position:relative;}.paper-artboard{position:absolute;box-shadow:0 12px 32px rgba(0,0,0,0.08);}.ab-label{display:none;}[data-shader]{background:linear-gradient(135deg,#243b6b 0%,#81ACEC 48%,#e6a17a 100%) !important;}[data-shader] canvas.paper-gl-canvas{display:none;}</style><style id="paper-tokens">${safeCss}</style></head><body>${snap.plainHTML}</body></html>`;
        const blob = new Blob([docHtml], { type: 'text/html' });
        download(blob, `${snap.name}.html`);
      });
    });
    document.getElementById('btnExportCopyJsx')?.addEventListener('click', () => {
      exportPop.classList.add('hidden');
      const code = serializeCode(this.scene.selectedEl, 'tailwind');
      navigator.clipboard?.writeText(code);
      this.tools.emitAudio('commit');
      this.showToast('Copied JSX + Tailwind to clipboard');
    });

    // Focus Mode (Collapse / Restore Sidebars)
    const toggleFocus = () => {
      const ed = document.getElementById('paperEditor');
      const isFocus = ed.classList.toggle('focus-mode');
      document.getElementById('btnRestorePanels').classList.toggle('hidden', !isFocus);
      window.webkit?.messageHandlers?.paperNative?.postMessage({ type: 'panelsChanged', hidden: isFocus });
      setTimeout(() => this.tools.renderOverlay(), 190);
    };
    document.getElementById('btnCollapsePanels').addEventListener('click', toggleFocus);
    document.getElementById('btnRestorePanels').addEventListener('click', toggleFocus);

    // Pages Switcher (Page 1 <-> Shader Kit gallery + Add Blank Page)
    document.getElementById('pagesList').addEventListener('click', (e) => {
      const row = e.target.closest('.page-row[data-page]');
      if (row) this.switchPage(row.dataset.page);
    });
    document.getElementById('btnAddPage').addEventListener('click', () => {
      const doc = this.document;
      const number = doc.pages.filter((p) => !p.divider).length + 1;
      let n = number;
      while (n === 2 || doc.getPage(`page${n}`)) n += 1; // An unopened page2 is the Shader Kit
      doc.createPage({ id: `page${n}`, title: `Page ${number}` });
      this.pagesChanged();
      this.switchPage(`page${n}`);
    });

    // Editable Page Background Color (Unselected State)
    const setPageCanvasColor = (hexStr) => {
      const clean = parseHex(hexStr);
      if (clean?.length === 7) {
        // Picking the theme's own color goes back to following the theme
        if (clean === `#${THEME_PAGE_HEX.light}`) delete this.pageColors[this.activePage];
        else this.pageColors[this.activePage] = clean;
        this.#scheduleAutoSave();
      }
      this.#showPageColor();
    };
    document.getElementById('inpPageBgColor').addEventListener('input', (e) => setPageCanvasColor(e.target.value));
    document.getElementById('inpPageBgHex').addEventListener('change', (e) => setPageCanvasColor(e.target.value));

    // Left Tabs
    document.getElementById('leftTabs').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-ltab]');
      if (b) this.setLeftTab(b.dataset.ltab);
    });

    // Components Insert
    document.getElementById('compList').addEventListener('click', (e) => {
      const b = e.target.closest('[data-insert-comp]');
      if (b) this.scene.insertComponent(b.dataset.insertComp);
      const own = e.target.closest('[data-insert-user-comp]');
      if (own) this.#insertInstance(own.dataset.insertUserComp);
    });
    document.getElementById('btnCreateComponent').addEventListener('click', () => this.#createComponent());
    document.getElementById('btnResetOverrides').addEventListener('click', () => {
      this.#redrawSelected((instance) => this.agent.resetInstance(instance));
      this.showToast('Overrides reset');
    });
    document.getElementById('instanceProps').addEventListener('change', (e) => {
      const { instProp } = e.target.dataset;
      if (!instProp) return;
      const v = e.target.type === 'checkbox' ? e.target.checked : e.target.type === 'number' ? Number(e.target.value) || 0 : e.target.value;
      this.#redrawSelected((instance) => this.agent.setProps(instance, { [instProp]: v }));
    });

    // Editing a token's value updates every layer that uses it
    const tokenGroups = document.getElementById('tokenGroups');
    tokenGroups.addEventListener('input', (e) => {
      // Live preview while the color picker is open. Re-rendering the rows here would close it.
      if (e.target.type === 'color') document.documentElement.style.setProperty(e.target.dataset.tokEdit, e.target.value);
    });
    tokenGroups.addEventListener('click', (e) => {
      const ramp = e.target.closest('[data-tok-ramp]')?.dataset.tokRamp;
      if (ramp) {
        const { name } = this.scene.tokens.find((t) => t.cssVar === ramp);
        const hex = this.#tokenHex(ramp);
        const added = hex ? this.scene.addTokenRamp(ramp, hex) : 0;
        this.renderThemeTokens();
        this.showToast(added ? `Added ${added} shades of ${name}` : hex ? `${name} already has all its shades` : `${name} has no color to build on`);
        return;
      }
      const cssVar = e.target.closest('[data-tok-del]')?.dataset.tokDel;
      const token = this.scene.tokens.find((t) => t.cssVar === cssVar);
      if (!token) return;
      this.scene.snapshot();
      this.agent.replaceTokens(this.scene.tokens.filter((t) => t !== token)
        .map(({ aliasOf, ...t }) => (aliasOf && aliasOf !== token.name ? { ...t, aliasOf } : t)));
      this.onSceneMutated();
      this.showToast(`Deleted "${token.name}". Layers that used it keep their look`);
    });
    tokenGroups.addEventListener('change', (e) => {
      const { tokRename } = e.target.dataset;
      if (tokRename) {
        if (!this.scene.renameToken(tokRename, e.target.value)) this.showToast(e.target.value.trim() ? `"${e.target.value.trim()}" is already taken` : 'A token needs a name');
        this.renderThemeTokens();
        return;
      }
      const cssVar = e.target.dataset.tokEdit;
      if (!cssVar) return;
      if (!this.scene.setTokenValue(cssVar, e.target.value)) this.showToast(`"${e.target.value}" isn't a valid value here`);
      this.renderThemeTokens();
    });

    // Add Token Popover
    const tokPop = document.getElementById('addTokenPopover');
    document.getElementById('btnAddTokenMenu').addEventListener('click', () => {
      tokPop.classList.toggle('hidden');
      this.#syncFloatingExcludedRects();
    });
    tokPop.addEventListener('click', (e) => {
      const b = e.target.closest('[data-newtok]');
      if (!b) return;
      this.scene.addToken(b.dataset.newtok);
      this.renderThemeTokens();
      tokPop.classList.add('hidden');
      this.#syncFloatingExcludedRects();
    });

    // Vertical Tool Rail
    document.getElementById('toolRail').addEventListener('click', (e) => {
      const b = e.target.closest('[data-tool]');
      if (b) this.tools.setTool(b.dataset.tool);
    });
    document.getElementById('btnRailCode').addEventListener('click', () => {
      document.getElementById('codeDrawer').classList.toggle('hidden');
      this.renderCodeDrawer();
      this.#syncFloatingExcludedRects();
    });

    // Native Photo Picker (iPadOS PHPickerViewController) + Web File Input Fallback
    document.getElementById('btnRailImage').addEventListener('click', () => {
      if (this.isNativeHost) {
        window.webkit.messageHandlers.paperNative.postMessage({ type: 'pickPhoto' });
      } else {
        document.getElementById('webPhotoInput').click();
      }
    });
    document.getElementById('webPhotoInput').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') this.scene.insertImageDataURL(reader.result);
      };
      reader.readAsDataURL(file);
      e.target.value = '';
    });

    // Paste HTML / SVG / Text from iPadOS UIPasteboard or Browser Clipboard
    document.getElementById('btnRailPaste').addEventListener('click', async () => {
      if (this.isNativeHost) {
        window.webkit.messageHandlers.paperNative.postMessage({ type: 'pasteClipboard' });
      } else {
        try {
          const txt = await navigator.clipboard.readText();
          if (txt) this.scene.pasteClipboardText(txt);
        } catch {}
      }
    });

    // Universal Single-Protocol MCP Connect Card (1 URL -> Claude Code, T3 Code, Codex, OpenCode, Pi, Cursor, Any MCP)
    const toggleMcpCard = () => {
      document.getElementById('mcpCalloutCard').classList.toggle('hidden');
      this.#renderMcpSnippet();
      this.#syncFloatingExcludedRects();
    };
    document.getElementById('btnOpenMcpModal').addEventListener('click', toggleMcpCard);
    document.getElementById('btnInspConnectAgent').addEventListener('click', toggleMcpCard);
    document.getElementById('btnHomeMcp').addEventListener('click', () => {
      // Without an open project (it was deleted or couldn't be read) nothing drawn here, by hand or by an agent, would be saved
      if (this._allowAutoSave && !this._lastSavedDocName) this.#createNewFile();
      this.#showEditor();
      document.getElementById('mcpCalloutCard').classList.remove('hidden');
      this.#renderMcpSnippet();
      this.#syncFloatingExcludedRects();
    });
    document.getElementById('btnDismissMcp').addEventListener('click', () => {
      document.getElementById('mcpCalloutCard').classList.add('hidden');
      this.#syncFloatingExcludedRects();
    });
    document.getElementById('btnCopyMcpUrl').addEventListener('click', () => {
      const url = this.mcpEndpointUrl || 'http://127.0.0.1:4318/mcp';
      navigator.clipboard?.writeText(url);
      document.getElementById('btnCopyMcpUrl').textContent = 'Copied!';
      this.showToast(`Copied universal MCP URL: ${url}`);
      setTimeout(() => { document.getElementById('btnCopyMcpUrl').textContent = 'Copy URL'; }, 1200);
    });
    document.getElementById('btnCopyMcpJson')?.addEventListener('click', () => {
      const url = this.mcpEndpointUrl || 'http://127.0.0.1:4318/mcp';
      const tok = this.mcpSessionToken || 'paper_local';
      const jsonCfg = JSON.stringify({
        mcpServers: {
          'paper-ipad': {
            type: 'http',
            url,
            headers: { Authorization: `Bearer ${tok}` }
          }
        }
      }, null, 2);
      navigator.clipboard?.writeText(jsonCfg);
      document.getElementById('btnCopyMcpJson').textContent = 'Copied!';
      this.showToast('Copied MCP JSON config with session token');
      setTimeout(() => { document.getElementById('btnCopyMcpJson').textContent = 'Copy Config'; }, 1200);
    });

    // Left Thumb Modifier Rail
    document.getElementById('thumbRail').addEventListener('click', (e) => {
      const modBtn = e.target.closest('[data-mod]');
      if (modBtn) {
        const m = modBtn.dataset.mod;
        if (m === 'alt') {
          const dup = this.scene.duplicateSelected();
          if (dup) this.tools.emitAudio('commit');
          return;
        }
        this.tools.modifiers[m] = !this.tools.modifiers[m];
        modBtn.classList.toggle('active', this.tools.modifiers[m]);
        if (m === 'agent' && this.tools.modifiers[m]) this.tools.setTool('agent');
      }
    });
    document.getElementById('btnUndo').addEventListener('click', () => this.scene.undo());
    document.getElementById('btnRedo').addEventListener('click', () => this.scene.redo());
    document.getElementById('btnRailRadial').addEventListener('click', () => this.tools.toggleRadial());

    // Tactile Feedback & Pencil Sensor Popover (default: authentic Apple iOS 1157 picker-wheel micro-tick!)
    const fbPop = document.getElementById('feedbackPopover');
    let soundProfile = 'system';

    const pushAudioSettings = (previewKind = null) => {
      window.webkit?.messageHandlers?.paperNative?.postMessage({
        type: 'audioSettings',
        enabled: soundProfile !== 'off',
        profile: soundProfile,
        previewKind
      });
    };
    document.getElementById('btnTelemetry').addEventListener('click', (e) => {
      e.stopPropagation();
      fbPop.classList.toggle('hidden');
      this.#syncFloatingExcludedRects();
    });
    document.getElementById('btnCloseFeedback').addEventListener('click', () => {
      fbPop.classList.add('hidden');
      this.#syncFloatingExcludedRects();
    });
    document.getElementById('soundProfileSeg')?.addEventListener('click', (e) => {
      const b = e.target.closest('[data-sprof]');
      if (!b) return;
      soundProfile = b.dataset.sprof;
      document.querySelectorAll('#soundProfileSeg button').forEach((x) => x.classList.toggle('active', x === b));
      pushAudioSettings(soundProfile === 'system' ? 'snap' : null);
    });

    // Delegated Layer Stack / Force-to-Drill Modal Interactions (instant on first Pencil OR finger tap!)
    const drillPopEl = document.getElementById('drillPopover');
    const drillBackdropEl = document.getElementById('drillBackdrop');
    const selectDrillRow = (row) => {
      const idx = Number(row.dataset.didx);
      const target = this.tools.drillState.stack?.[idx];
      if (target && target.isConnected) {
        this.scene.select(target);
        this.tools.emitAudio('commit');
        this.showToast(`Selected ${target.dataset.label || target.tagName.toLowerCase()}`);
      }
      this.tools.closeDrillModal();
      this.#syncFloatingExcludedRects();
    };
    drillPopEl?.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      const row = e.target.closest('.drill-row[data-didx]');
      if (row) {
        e.preventDefault();
        selectDrillRow(row);
      }
    });
    drillBackdropEl?.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      this.tools.closeDrillModal();
      this.#syncFloatingExcludedRects();
    });

    // Desktop mouse-only hover tooltips (on iPadOS native UIHoverGestureRecognizer handles tooltips)
    document.addEventListener('pointerover', (e) => {
      if (this.isNativeHost || e.pointerType !== 'mouse') return;
      const target = e.target.closest?.('[data-tip]');
      if (!target) return;
      const tip = document.getElementById('pencilTooltip');
      const r = target.getBoundingClientRect();
      tip.textContent = target.dataset.tip;
      const placeRight = r.left < window.innerWidth - 240;
      tip.style.left = placeRight ? `${Math.round(r.right + 10)}px` : `${Math.round(Math.max(12, r.left - (tip.offsetWidth || 120) - 10))}px`;
      tip.style.top = `${Math.round(r.top + r.height / 2)}px`;
      tip.classList.add('visible');
    });
    document.addEventListener('pointerout', (e) => {
      if (this.isNativeHost || e.pointerType !== 'mouse') return;
      if (e.target.closest?.('[data-tip]')) {
        document.getElementById('pencilTooltip')?.classList.remove('visible');
      }
    });

    // Radial Palette Modal Interactions (instant Pencil/finger tap + customizable 6 slots!)
    const radialPalEl = document.getElementById('radialPalette');
    const radialBackdropEl = document.getElementById('radialBackdrop');
    radialPalEl?.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      const item = e.target.closest('.radial-item[data-rtool]');
      if (item) {
        e.preventDefault();
        this.tools.executeRadialAction(item.dataset.rtool);
        return;
      }
      if (e.target.closest('#btnEditRadial')) {
        e.preventDefault();
        this.tools.openRadialEditor();
        this.#syncFloatingExcludedRects();
        return;
      }
      // Tapping anywhere inside a wedge slice (even outside the label text!) activates that slice cleanly
      const r = radialPalEl.getBoundingClientRect();
      const dx = e.clientX - (r.left + r.width / 2);
      const dy = e.clientY - (r.top + r.height / 2);
      const dist = Math.hypot(dx, dy);
      if (dist >= 32 && dist <= 106) {
        e.preventDefault();
        const n = this.tools.radialSlots.length;
        const deg = ((Math.atan2(dy, dx) * 180 / Math.PI) + 90 + 360) % 360;
        const idx = Math.floor(((deg + 180 / n) % 360) / (360 / n)) % n;
        const actionId = this.tools.radialSlots[idx];
        if (actionId) this.tools.executeRadialAction(actionId);
      }
    });
    radialBackdropEl?.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      this.tools.hideRadial();
    });
    document.getElementById('radialSlotList')?.addEventListener('change', (e) => {
      const sel = e.target.closest('select[data-slot-idx]');
      if (!sel) return;
      const idx = Number(sel.dataset.slotIdx);
      const next = [...this.tools.radialSlots];
      next[idx] = sel.value;
      this.tools.saveRadialSlots(next);
    });
    document.getElementById('btnResetRadialSlots')?.addEventListener('click', () => {
      this.tools.resetRadialSlots();
      this.showToast('Radial wheel reset to defaults');
    });
    document.getElementById('btnDoneRadialEditor')?.addEventListener('click', () => {
      this.tools.hideRadial();
      this.showToast('Saved Radial Wheel slots');
    });
    document.getElementById('btnCloseRadialEditor')?.addEventListener('click', () => {
      this.tools.hideRadial();
    });

    // Circle-to-Prompt Send
    const sendPrompt = () => this.tools.runAgentPrompt(document.getElementById('agentPromptInput').value);
    document.getElementById('btnAgentSend').addEventListener('click', sendPrompt);
    document.getElementById('agentPromptInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') sendPrompt();
      if (e.key === 'Escape') {
        document.getElementById('agentPromptBar').classList.add('hidden');
        this.#syncFloatingExcludedRects();
      }
    });
    document.getElementById('btnCloseTrace').addEventListener('click', () => {
      document.getElementById('mcpTraceCard').classList.add('hidden');
      this.#syncFloatingExcludedRects();
    });

    // Code Drawer
    document.getElementById('codeTabs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-ctab]');
      if (!b) return;
      this.codeTab = b.dataset.ctab;
      document.querySelectorAll('#codeTabs .code-tab').forEach((t) => t.classList.toggle('active', t === b));
      this.renderCodeDrawer();
    });
    document.getElementById('btnCloseCode').addEventListener('click', () => {
      document.getElementById('codeDrawer').classList.add('hidden');
      this.#syncFloatingExcludedRects();
    });
    document.getElementById('btnCopyCode').addEventListener('click', () => {
      navigator.clipboard?.writeText(document.getElementById('codeOutput').textContent);
      document.getElementById('btnCopyCode').textContent = 'Copied';
      setTimeout(() => { document.getElementById('btnCopyCode').textContent = 'Copy'; }, 1000);
    });

    // Inspector Bindings (records one undo snapshot per editing gesture!)
    let inspSnapKey = '';
    const bindStyle = (id, fn) => {
      const inp = document.getElementById(id);
      if (!inp) return;
      inp.addEventListener('change', () => { inspSnapKey = ''; });
      inp.addEventListener('blur', () => { inspSnapKey = ''; });
      inp.addEventListener('input', (e) => {
        const sel = this.scene.selectedEl;
        if (!sel) return;
        snapOncePerEdit(id, sel);
        fn(sel, e.target.value, e.target.checked);
        this.onSceneMutated();
      });
    };
    const snapOncePerEdit = (id, sel) => {
      const key = `${id}:${sel.dataset.nodeId || ''}`;
      if (inspSnapKey === key) return;
      inspSnapKey = key;
      this.scene.snapshot();
    };
    /** Hex fields apply when finished, not per keystroke, since "FF0" on the way to "FF0000" is a color too */
    const bindHex = (id, fn) => {
      document.getElementById(id).addEventListener('change', (e) => {
        const sel = this.scene.selectedEl;
        if (!sel) return;
        const hex = parseHex(e.target.value);
        if (hex) {
          this.scene.snapshot();
          fn(sel, hex);
        }
        this._inspectedEl = null; // Rewrites the field, so a rejected value doesn't stay on screen
        this.onSceneMutated();
      });
    };
    bindStyle('inpX', (el, v) => {
      if (!el.classList.contains('paper-artboard') && (!el.style.position || el.style.position === 'static')) el.style.position = 'relative';
      el.style.left = `${v}px`;
    });
    bindStyle('inpY', (el, v) => {
      if (!el.classList.contains('paper-artboard') && (!el.style.position || el.style.position === 'static')) el.style.position = 'relative';
      el.style.top = `${v}px`;
    });
    bindStyle('inpW', (el, v) => { el.style.width = v === 'Fit' ? '' : `${parseFloat(v)}px`; });
    bindStyle('inpH', (el, v) => { el.style.height = v === 'Fit' ? '' : `${parseFloat(v)}px`; });
    bindStyle('inpGap', (el, v) => { el.style.gap = `${v}px`; });
    bindStyle('inpPadX', (el, v) => { el.style.paddingLeft = `${v}px`; el.style.paddingRight = `${v}px`; });
    bindStyle('inpPadY', (el, v) => { el.style.paddingTop = `${v}px`; el.style.paddingBottom = `${v}px`; });
    bindStyle('inpClip', (el, _, chk) => { el.style.overflow = chk ? 'hidden' : 'visible'; });
    bindStyle('inpRadius', (el, v) => { el.style.borderRadius = `${v}px`; document.getElementById('inpRadiusSlider').value = Math.min(48, v); });
    bindStyle('inpRadiusSlider', (el, v) => { el.style.borderRadius = `${v}px`; document.getElementById('inpRadius').value = v; });
    for (const [id, prop] of Object.entries(CORNERS)) bindStyle(id, (el, v) => { el.style[prop] = `${Math.max(0, Number(v) || 0)}px`; });
    document.getElementById('btnCorners').addEventListener('click', () => {
      this._cornersOpen = document.getElementById('cornerGrid').classList.contains('hidden');
      this.syncInspectorValues();
      if (!this._cornersOpen && !document.getElementById('cornerGrid').classList.contains('hidden')) this.showToast('Corners stay open while they differ');
    });
    bindStyle('inpOpacity', (el, v) => { el.style.opacity = `${Math.max(0, Math.min(100, v)) / 100}`; });
    bindStyle('inpBlend', (el, v) => { el.style.mixBlendMode = v; });
    bindStyle('inpFillColor', (el, v) => { el.style.backgroundColor = v; });
    bindHex('inpFillHex', (el, hex) => { el.style.backgroundColor = hex; });
    bindHex('inpTextHex', (el, hex) => { el.style.color = hex; });
    bindStyle('inpRot', (el, v) => { el.style.rotate = Number(v) ? `${Number(v)}deg` : ''; });
    const setOutline = (el, width, color) => {
      const had = getComputedStyle(el);
      const keep = had.borderTopStyle !== 'none' && had.borderTopWidth !== '0px';
      el.style.border = width > 0 ? `${width}px ${keep ? had.borderTopStyle : 'solid'} ${color || (keep ? had.borderTopColor : 'rgba(0, 0, 0, 0.12)')}` : 'none';
    };
    bindStyle('inpOutlineW', (el, v) => setOutline(el, Number(v)));
    bindHex('inpOutlineHex', (el, hex) => setOutline(el, parseFloat(getComputedStyle(el).borderTopWidth) || 1, hex));

    // Typography Inspector Bindings
    bindStyle('inpFontFamily', (el, v) => { el.style.fontFamily = v; });
    bindStyle('inpFontWeight', (el, v) => { el.style.fontWeight = v; });
    bindStyle('inpFontSize', (el, v) => { el.style.fontSize = `${v}px`; });
    bindStyle('inpLetterSpacing', (el, v) => { el.style.letterSpacing = `${v}em`; });
    bindStyle('inpTextColor', (el, v) => { el.style.color = v; document.getElementById('inpTextHex').value = v.replace('#', '').toUpperCase(); });
    document.getElementById('textAlignSeg').addEventListener('click', (e) => {
      const b = e.target.closest('[data-talign]');
      if (!b || !this.scene.selectedEl) return;
      this.scene.snapshot();
      document.querySelectorAll('#textAlignSeg button').forEach((x) => x.classList.toggle('active', x === b));
      this.scene.selectedEl.style.textAlign = b.dataset.talign;
      this.onSceneMutated();
    });

    // Shadow & Blur Filters Bindings
    document.getElementById('shadowPresetSeg').addEventListener('click', (e) => {
      const b = e.target.closest('[data-shadow]');
      if (!b || !this.scene.selectedEl) return;
      this.scene.snapshot();
      document.querySelectorAll('#shadowPresetSeg button').forEach((x) => x.classList.toggle('active', x === b));
      this.scene.selectedEl.style.boxShadow = SHADOW_PRESETS[b.dataset.shadow] || 'none';
      this.onSceneMutated();
    });
    const editShadow = (el, change) => {
      const shadow = parseShadow(getComputedStyle(el).boxShadow);
      if (shadow) el.style.boxShadow = formatShadow({ ...shadow, ...change(shadow) });
    };
    for (const [id, key] of Object.entries(SHADOW_FIELDS)) bindStyle(id, (el, v) => editShadow(el, () => ({ [key]: Number(v) || 0 })));
    bindStyle('inpShadowColor', (el, v) => editShadow(el, (shadow) => ({ color: keepAlpha(v, shadow.color) })));
    const setBlur = (el, v) => {
      const n = Math.max(0, Math.min(48, Number(v) || 0));
      const list = withBackdropBlur(effectiveFilters(el).backdropFilter, n) || 'none';
      el.style.backdropFilter = list;
      el.style.webkitBackdropFilter = list;
      document.getElementById('inpBlur').value = n;
      document.getElementById('inpBlurSlider').value = Math.min(32, n);
    };
    for (const [id, key] of FILTER_SLIDERS) {
      if (key === 'backdropBlur') bindStyle(id, setBlur);
      else {
        bindStyle(id, (el, v) => {
          const { backdropFilter } = el.style; // May hold more than a blur, and isn't what this slider changes
          writeFilters(el, { ...readFilters(el), [key]: Number(v) });
          el.style.backdropFilter = backdropFilter;
          el.style.webkitBackdropFilter = backdropFilter;
        });
      }
    }
    document.getElementById('filterPresets').addEventListener('click', (e) => {
      const preset = FILTER_PRESETS.find((p) => p.id === e.target.closest('[data-filter-preset]')?.dataset.filterPreset);
      const sel = this.scene.selectedEl;
      if (!preset || !sel) return;
      this.scene.snapshot();
      writeFilters(sel, preset.values);
      this.onSceneMutated();
    });

    // Vector (drawings made with the pen)
    const bindVector = (id, fn) => bindStyle(id, (el, ...args) => el.querySelectorAll('path').forEach((path) => fn(path, ...args)));
    bindVector('inpVecStroke', (path, v) => path.setAttribute('stroke', v));
    bindVector('inpVecWidth', (path, v) => { if (v !== '') path.setAttribute('stroke-width', Math.min(64, Math.max(0, Number(v) || 0))); });
    bindVector('inpVecFill', (path, v) => path.setAttribute('fill', v));
    bindVector('inpVecClosed', (path, v, closed) => {
      path.setAttribute('d', pointsToSvgPath(parseSvgPathToPoints(path.getAttribute('d')).points, { closed, precision: 2 }));
      path.ownerSVGElement.dataset.vectorClosed = String(closed);
    });
    document.getElementById('btnVecNoFill').addEventListener('click', () => {
      const paths = this.scene.selectedEl?.querySelectorAll('path') || [];
      if (!paths.length) return;
      this.scene.snapshot();
      paths.forEach((path) => path.setAttribute('fill', 'none'));
      this.onSceneMutated();
    });
    document.getElementById('btnEditPath').addEventListener('click', () => {
      const svg = this.scene.selectedEl;
      this.tools.setTool('pen');
      this.tools.editSelectedPath(svg);
    });
    document.getElementById('btnPenDone').addEventListener('click', () => this.tools.finishPen());
    document.getElementById('btnPenCancel').addEventListener('click', () => this.tools.cancelPen());
    bindStyle('inpBlurSlider', setBlur);
    bindStyle('inpBlur', setBlur);

    // Responsive Breakpoint Preview Strip (Desktop 640 / Tablet 440 / Mobile 310 — live CSS reflow!)
    document.getElementById('breakpointStrip')?.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-bp]');
      if (!b) return;
      const targetAb = this.scene.selectedEl?.closest('.paper-artboard') || this.worldEl.querySelector('.paper-artboard');
      if (!targetAb) return;
      const bp = Number(b.dataset.bp);
      this.scene.snapshot();
      document.querySelectorAll('#breakpointStrip button').forEach((x) => x.classList.toggle('active', x === b));
      targetAb.classList.add('animating-bp');
      targetAb.style.width = `${bp}px`;
      this.scene.select(targetAb);
      this.tools.emitAudio('snap');
      this.showToast(`Responsive reflow: ${b.textContent} (${bp}px)`);
      setTimeout(() => {
        targetAb.classList.remove('animating-bp');
        this.tools.renderOverlay();
      }, 260);
    });

    // Multi-Select Action Bar (Group Flex Row / Col, Align Top, Delete All)
    const clearMultiSelect = () => {
      this.tools.multiSelected = [];
      document.getElementById('multiSelectBar')?.classList.add('hidden');
      this.tools.renderOverlay();
      this.#syncFloatingExcludedRects();
    };
    document.getElementById('btnGroupRow')?.addEventListener('click', () => {
      const g = this.scene.groupArtboardsIntoFlex(this.tools.multiSelected, 'row');
      clearMultiSelect();
      if (g) { this.tools.emitAudio('commit'); this.showToast('Grouped into Flex Row'); }
    });
    document.getElementById('btnGroupCol')?.addEventListener('click', () => {
      const g = this.scene.groupArtboardsIntoFlex(this.tools.multiSelected, 'column');
      clearMultiSelect();
      if (g) { this.tools.emitAudio('commit'); this.showToast('Grouped into Flex Column'); }
    });
    document.getElementById('btnAlignTop')?.addEventListener('click', () => {
      const items = this.tools.multiSelected.filter((el) => el.isConnected && el.classList.contains('paper-artboard'));
      if (items.length < 2) return;
      this.scene.snapshot();
      const minY = Math.min(...items.map((el) => parseFloat(el.style.top) || 0));
      items.forEach((el) => { el.style.top = `${Math.round(minY)}px`; });
      this.tools.emitAudio('snap');
      this.onSceneMutated();
      this.showToast('Aligned top edges');
    });
    document.getElementById('btnClearMulti')?.addEventListener('click', clearMultiSelect);
    document.getElementById('btnMultiDelete')?.addEventListener('click', () => {
      const items = this.tools.multiSelected.filter((el) => el.isConnected);
      if (!items.length) return;
      this.scene.snapshot();
      items.forEach((el) => el.remove());
      clearMultiSelect();
      this.scene.select(this.worldEl.querySelector('.paper-artboard'));
      this.tools.emitAudio('snap');
      this.showToast(`Deleted ${items.length} items`);
    });

    // Flex or Grid
    document.getElementById('layoutModeSeg').addEventListener('click', (e) => {
      const mode = e.target.closest('[data-lmode]')?.dataset.lmode;
      const sel = this.scene.selectedEl;
      if (!mode || !sel || getComputedStyle(sel).display.endsWith(mode)) return;
      this.scene.snapshot();
      sel.style.display = mode;
      if (mode === 'grid') {
        sel.style.gridTemplateColumns ||= equalTracks(2);
        if (!(parseFloat(getComputedStyle(sel).columnGap) > 0)) sel.style.gap = '12px';
      } else {
        sel.style.gridTemplateColumns = '';
        sel.style.gridTemplateRows = '';
      }
      if (sel.dataset.splitDir) sel.dataset.splitDir = mode === 'grid' ? 'grid' : getComputedStyle(sel).flexDirection;
      this.onSceneMutated();
    });
    bindStyle('inpGridCols', (el, v) => { if (Number(v) >= 1) el.style.gridTemplateColumns = equalTracks(clampInt(v, 1, 12)); });
    bindStyle('inpGridRows', (el, v) => {
      if (Number(v) >= 1) el.style.gridTemplateRows = equalTracks(clampInt(v, 1, 12));
      else if (/^\s*(auto)?\s*$/i.test(v)) el.style.gridTemplateRows = '';
    });
    bindStyle('inpGridColGap', (el, v) => { el.style.columnGap = `${Math.max(0, Number(v) || 0)}px`; });
    bindStyle('inpGridRowGap', (el, v) => { el.style.rowGap = `${Math.max(0, Number(v) || 0)}px`; });
    for (const [id, prop] of [['inpGridColSpan', 'gridColumn'], ['inpGridRowSpan', 'gridRow']]) {
      bindStyle(id, (el, v) => { if (Number(v) >= 1) el.style[prop] = Number(v) > 1 ? `span ${clampInt(v, 1, 12)}` : ''; });
    }

    // Flex Direction & 3x3 Matrix
    document.getElementById('flexDirSeg').addEventListener('click', (e) => {
      const b = e.target.closest('[data-dir]');
      const sel = this.scene.selectedEl;
      if (!b || !sel) return;
      this.scene.snapshot();
      sel.style.display = 'flex';
      sel.style.flexDirection = b.dataset.dir;
      this.onSceneMutated();
    });
    document.getElementById('alignMatrix').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      const sel = this.scene.selectedEl;
      if (!b || !sel) return;
      this.scene.snapshot();
      const cell = [...b.parentElement.children].indexOf(b);
      const place = ['flex-start', 'center', 'flex-end'];
      const across = place[cell % 3];
      const down = place[Math.floor(cell / 3)];
      sel.style.display = 'flex';
      const isColumn = getComputedStyle(sel).flexDirection.startsWith('column');
      sel.style.alignItems = isColumn ? across : down;
      sel.style.justifyContent = isColumn ? down : across;
      this.onSceneMutated();
    });

    // Component Props live binding (including dynamic data-prop-bind inputs)
    for (const [id, bind] of [['propName', 'name'], ['propLatin', 'latin']]) {
      bindStyle(id, (el, v) => {
        const node = el.closest('[data-component="true"]')?.querySelector(`[data-prop-bind="${bind}"]`);
        if (node) node.textContent = v;
      });
    }
    document.getElementById('legacyDynamicProps')?.addEventListener('input', (e) => {
      const prop = e.target.dataset?.legacyBind;
      const comp = this.scene.selectedEl?.closest('[data-component="true"]');
      if (!prop || !comp) return;
      snapOncePerEdit(`legacyProp.${prop}`, comp);
      const target = comp.querySelector(`[data-prop-bind="${CSS.escape(prop)}"]`);
      if (target) {
        target.textContent = e.target.value;
        this.onSceneMutated();
      }
    });
    document.getElementById('legacyDynamicProps')?.addEventListener('change', () => { inspSnapKey = ''; });
    document.getElementById('propCompact').addEventListener('click', (e) => {
      const b = e.target.closest('[data-val]');
      const comp = this.scene.selectedEl?.closest('[data-component="true"]');
      if (!b || !comp) return;
      this.scene.snapshot();
      comp.style.padding = b.dataset.val === 'on' ? '8px' : '14px';
      comp.style.gap = b.dataset.val === 'on' ? '5px' : '10px';
      this.onSceneMutated();
    });

    // Fill Mode & Paper Shader Picker
    document.getElementById('btnToggleTokenDrop').addEventListener('click', () => {
      document.getElementById('colorTokenDropdown').classList.toggle('hidden');
    });
    document.getElementById('fillModeSeg').addEventListener('click', (e) => {
      const b = e.target.closest('[data-fmode]');
      const sel = this.scene.selectedEl;
      if (!b || !sel) return;
      if (b.classList.contains('active')) return; // Already this kind of fill, so nothing to replace
      if (b.dataset.fmode === 'shader') {
        this.scene.applyShaderToNode(sel, 'fluted-glass', 132, 58);
        return;
      }
      this.scene.snapshot();
      this.scene.applyShaderToNode(sel, 'none', 0, 0, true);
      if (b.dataset.fmode === 'gradient') {
        const solids = fillLayers(getComputedStyle(sel).backgroundImage).filter((layer) => describeFill(layer).kind === 'solid');
        sel.style.backgroundImage = [...solids, gradientLayer('#81ACEC', '#EFEFE4')].join(', ');
      } else {
        sel.style.backgroundImage = 'none';
        if (!cssColor(getComputedStyle(sel).backgroundColor)) sel.style.backgroundColor = '#FFFFFF';
      }
      this.onSceneMutated();
    });
    // Fills stacked above the base color, topmost first. Written as authored, so links to tokens in the other layers survive.
    const writtenFills = (el) => {
      const shown = fillLayers(getComputedStyle(el).backgroundImage);
      const written = fillLayers(el.style.backgroundImage);
      return written.length === shown.length ? written : shown;
    };
    const addFill = (layer) => {
      const sel = this.scene.selectedEl;
      if (!sel) return;
      this.scene.snapshot();
      sel.style.backgroundImage = [layer, ...writtenFills(sel)].join(', ');
      this.onSceneMutated();
    };
    document.getElementById('btnAddSolidFill').addEventListener('click', () => addFill(solidLayer('rgba(103, 158, 238, 0.4)')));
    document.getElementById('btnAddGradientFill').addEventListener('click', () => addFill(gradientLayer('rgba(129, 172, 236, 0.7)', 'rgba(239, 239, 228, 0.2)')));
    const fillStack = document.getElementById('fillStack');
    fillStack.addEventListener('click', (e) => {
      const del = e.target.closest('[data-fill-del]');
      const sel = this.scene.selectedEl;
      if (!del || !sel) return;
      this.scene.snapshot();
      sel.style.backgroundImage = writtenFills(sel).filter((_, i) => i !== Number(del.dataset.fillDel)).join(', ') || 'none';
      this.onSceneMutated();
    });
    fillStack.addEventListener('input', (e) => {
      const sel = this.scene.selectedEl;
      if (e.target.dataset.fillColor === undefined || !sel) return;
      const index = Number(e.target.closest('[data-fill]').dataset.fill);
      const n = Number(e.target.dataset.fillColor);
      snapOncePerEdit(`fill${index}.${n}`, sel);
      const shown = fillLayers(getComputedStyle(sel).backgroundImage)[index];
      const next = writtenFills(sel);
      next[index] = recolorFill(shown, n, keepAlpha(e.target.value, describeFill(shown).colors[n]));
      sel.style.backgroundImage = next.join(', ');
      this.onSceneMutated();
    });
    fillStack.addEventListener('change', () => { inspSnapKey = ''; });
    document.getElementById('shaderTypeGrid').innerHTML = SHADER_CATALOG.map((sh) => `<button data-stype="${sh.id}" title="${escapeHtml(sh.desc)}">${escapeHtml(sh.label)}</button>`).join('');
    document.getElementById('shaderTypeGrid').addEventListener('click', (e) => {
      const b = e.target.closest('[data-stype]');
      if (b && this.scene.selectedEl) {
        this.scene.applyShaderToNode(this.scene.selectedEl, b.dataset.stype, Number(document.getElementById('inpShaderAngle').value || 132), Number(document.getElementById('inpShaderTilt').value || 58));
      }
    });
    let shaderUndoTimer = null;
    let shaderUndoNodeId = null;
    const snapShaderOnce = (node) => {
      const nid = node?.dataset?.nodeId || '';
      if (!shaderUndoTimer || shaderUndoNodeId !== nid) {
        this.scene.snapshot();
        shaderUndoNodeId = nid;
      }
      clearTimeout(shaderUndoTimer);
      shaderUndoTimer = setTimeout(() => { shaderUndoTimer = null; shaderUndoNodeId = null; }, 500);
    };
    document.getElementById('inpShaderAngle').addEventListener('input', (e) => {
      if (!this.scene.selectedEl) return;
      snapShaderOnce(this.scene.selectedEl);
      const tiltPct = Number(document.getElementById('inpShaderTilt').value || 58);
      this.tools.applyTiltAzimuthScrub(this.scene.selectedEl, Number(e.target.value), 90 - (tiltPct / 100) * 80);
      this.#scheduleAutoSave();
    });
    document.getElementById('inpShaderTilt').addEventListener('input', (e) => {
      if (!this.scene.selectedEl) return;
      snapShaderOnce(this.scene.selectedEl);
      const tiltPct = Number(e.target.value);
      this.tools.applyTiltAzimuthScrub(this.scene.selectedEl, Number(document.getElementById('inpShaderAngle').value || 132), 90 - (tiltPct / 100) * 80);
      this.#scheduleAutoSave();
    });
    // Custom Shader Speed (0.0x paused -> 2.5x turbo) & Color Tint Swatches
    const getActiveShaderWrap = () => this.scene.selectedEl?.closest('[data-shader]') || this.worldEl.querySelector('[data-shader]');
    document.getElementById('inpShaderSpeed')?.addEventListener('input', (e) => {
      const spd = Number(e.target.value) / 100;
      document.getElementById('lblShaderSpeed').textContent = `${spd.toFixed(1)}×`;
      const wrap = getActiveShaderWrap();
      const canvas = wrap?.querySelector(':scope > canvas.paper-gl-canvas');
      if (wrap && canvas) {
        snapShaderOnce(wrap);
        wrap.dataset.shaderSpeed = String(spd);
        this.shaderEngine.updateProps(canvas, { speed: spd });
        this.#scheduleAutoSave();
      }
    });
    const applyShaderTint = (hex) => {
      const wrap = getActiveShaderWrap();
      const canvas = wrap?.querySelector(':scope > canvas.paper-gl-canvas');
      if (!wrap || !canvas) return;
      snapShaderOnce(wrap);
      wrap.dataset.shaderTint = hex === 'default' ? '' : hex;
      this.shaderEngine.updateProps(canvas, { tintHex: hex });
      this.tools.emitAudio('snap');
      this.#scheduleAutoSave();
    };
    document.getElementById('shaderTintRow')?.addEventListener('click', (e) => {
      const dot = e.target.closest('[data-stint]');
      if (!dot) return;
      document.querySelectorAll('#shaderTintRow .tint-dot').forEach((d) => d.classList.toggle('active', d === dot));
      applyShaderTint(dot.dataset.stint);
    });
    document.getElementById('inpShaderTintColor')?.addEventListener('input', (e) => {
      document.querySelectorAll('#shaderTintRow .tint-dot').forEach((d) => d.classList.remove('active'));
      applyShaderTint(e.target.value);
    });

    // Zoom Reset (fits all artboards cleanly) & Copy Link
    document.getElementById('btnZoomReset').addEventListener('click', () => this.fitWorkspace());
    document.getElementById('btnCopyLink').addEventListener('click', () => {
      const docName = this._lastSavedDocName || document.getElementById('docName')?.textContent?.trim() || 'Untitled';
      const selId = this.scene.selectedEl?.dataset?.nodeId || '';
      const params = new URLSearchParams({ page: this.activePage });
      if (selId) params.set('node', selId);
      const isAppOrigin = this.isNativeHost || window.location.protocol === 'paper-app:' || window.location.protocol === 'file:';
      const link = isAppOrigin
        ? `paper://open/${encodeURIComponent(docName)}?${params.toString()}`
        : `${window.location.origin}${window.location.pathname}?project=${encodeURIComponent(docName)}&${params.toString()}`;
      navigator.clipboard?.writeText(link);
      const btn = document.getElementById('btnCopyLink');
      btn.innerHTML = '<span>Copied link</span>';
      setTimeout(() => { btn.innerHTML = '<span>Copy link</span><span class="kbd">⌘L</span>'; }, 1000);
    });

    // Desktop M2 Pencil Simulator Controls
    const simZ = document.getElementById('simZ');
    const simAz = document.getElementById('simAz');
    const simTilt = document.getElementById('simTilt');
    simZ.addEventListener('input', () => {
      const z = Number(simZ.value) / 100;
      document.getElementById('simZVal').textContent = `${(z * 12).toFixed(1)}mm`;
      this.tools.hoverState.z = z;
      this.tools.renderOverlay();
    });
    simAz.addEventListener('input', () => {
      document.getElementById('simAzVal').textContent = `${simAz.value}°`;
      const target = this.scene.selectedEl?.closest('[data-shader]') || this.worldEl.querySelector('[data-shader]');
      if (!target) return;
      snapShaderOnce(target);
      this.tools.applyTiltAzimuthScrub(target, Number(simAz.value), Number(simTilt.value));
      this.#scheduleAutoSave();
    });
    simTilt.addEventListener('input', () => {
      document.getElementById('simTiltVal').textContent = `${simTilt.value}°`;
      const target = this.scene.selectedEl?.closest('[data-shader]') || this.worldEl.querySelector('[data-shader]');
      if (!target) return;
      snapShaderOnce(target);
      this.tools.applyTiltAzimuthScrub(target, Number(simAz.value), Number(simTilt.value));
      this.#scheduleAutoSave();
    });
    document.getElementById('btnSimRadial').addEventListener('click', () => this.tools.toggleRadial());
    document.getElementById('btnSimDrill').addEventListener('click', () => {
      const target = this.worldEl.querySelector('[data-node-id="plant-more"]') || this.scene.selectedEl;
      if (!target) return;
      const r = target.getBoundingClientRect();
      this.tools.handleForceDrill(r.left + r.width / 2, r.top + r.height / 2, 0.76, 'began');
    });
  }

  #bindCanvasPointer() {
    let draggingPan = false;
    let dragArtboard = null;
    let pendingDragAb = null;
    let dragChild = null;
    let pendingDragChild = null;
    let dragMoved = false;
    let holdDrillTimer = null;
    let scrubShader = null;
    let scrubFrom = null;
    let scrubMoved = false;
    let resizing = null;
    let creatingBox = null;
    let marqueeStart = null;
    let forceDrilling = false;
    let startX = 0, startY = 0, origTx = 0, origTy = 0;
    let lastTapEl = null, lastTapTs = 0, lastTapX = 0, lastTapY = 0;
    let pendingEditText = null;

    const startInlineTextEdit = (el) => {
      if (!el || el.dataset.inlineEditing === 'true') return;
      this.scene.snapshot();
      el.setAttribute('contenteditable', 'true');
      el.dataset.inlineEditing = 'true';
      el.focus();
      try {
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      } catch {}
      const onKeyDown = (ev) => {
        if (ev.key === 'Escape') {
          ev.preventDefault();
          el.blur();
        }
      };
      const finish = () => {
        el.removeAttribute('contenteditable');
        delete el.dataset.inlineEditing;
        el.removeEventListener('blur', finish);
        el.removeEventListener('keydown', onKeyDown);
        this.onSceneMutated();
      };
      el.addEventListener('blur', finish);
      el.addEventListener('keydown', onKeyDown);
    };

    // Synchronous click handler for Edit button (guarantees iPadOS WebKit keyboard activation)
    this.stageEl.addEventListener('click', (e) => {
      const editBtn = e.target.closest('.sel-act-btn[data-sel-act="edit"]');
      if (editBtn && this.scene.selectedEl) {
        e.stopPropagation();
        startInlineTextEdit(this.scene.selectedEl);
      }
    });

    // Desktop dblclick fallback (iPad touch/Pencil double-tap is handled directly in pointerdown/pointerup)
    this.stageEl.addEventListener('dblclick', (e) => {
      const txt = e.target.closest('h1, h2, h3, p, span, strong, button');
      if (txt && this.tools.activeTool !== 'pen' && this.worldEl.contains(txt) && !txt.closest('.ab-label, .comment-pin')) {
        e.stopPropagation();
        this.scene.select(txt);
        startInlineTextEdit(txt);
      }
    });

    const resetPointerModes = () => {
      clearTimeout(holdDrillTimer);
      holdDrillTimer = null;
      draggingPan = false;
      dragArtboard = null;
      pendingDragAb = null;
      dragChild = null;
      pendingDragChild = null;
      if (scrubShader && scrubMoved) this.#scheduleAutoSave();
      scrubShader = null;
      // The system can end a drag without a pointerup. The layer has already moved, so save it.
      if (resizing?.moved || dragMoved) {
        dragMoved = false;
        resizing = null;
        this.onSceneMutated();
      }
      resizing = null;
      creatingBox = null;
      marqueeStart = null;
      forceDrilling = false;
      if (this.tools.marqueeRect || this.tools.draftRect || this.tools.snapGuides.length) {
        this.tools.marqueeRect = null;
        this.tools.draftRect = null;
        this.tools.snapGuides = [];
        this._lastSnapKey = '';
        this.tools.renderOverlay();
      }
    };
    this._cancelPendingDrags = () => {
      clearTimeout(holdDrillTimer);
      holdDrillTimer = null;
      pendingDragAb = null;
      pendingDragChild = null;
      dragArtboard = null;
      dragChild = null;
      dragMoved = false;
    };

    // Globally clear any stuck hover X-Ray or tooltip whenever a tap/contact starts anywhere in the app
    document.addEventListener('pointerdown', () => {
      document.getElementById('pencilTooltip')?.classList.remove('visible');
      if (this.tools.hoverState.active) {
        this.tools.hoverState.active = false;
        this.tools.hoverState.target = null;
        this.tools._lastHoverRenderKey = '';
        this.tools._lastHoverTarget = null;
        this.tools.renderOverlay();
      }
    }, true);

    this.stageEl.addEventListener('pointerdown', (e) => {
      // Multi-touch (2-finger pan/pinch) immediately cancels any single-pointer drag or marquee!
      if (!e.isPrimary) {
        if (this.tools.isDrawing) this.tools.endStroke();
        this.tools.penAbort();
        resetPointerModes();
        return;
      }
      if (e.target.closest('.thumb-rail, .desktop-sim-bar, .code-drawer, .agent-prompt-bar, .mcp-callout-card, .mcp-trace-card, .add-token-popover, .radial-palette, .radial-backdrop, .radial-editor, .drill-popover, .drill-backdrop, .canvas-top-pills, .comment-pin, .feedback-popover, .export-popover, .onboarding-backdrop, .multi-select-bar')) return;
      if (e.target.closest('[data-inline-editing="true"]')) return;
      resetPointerModes();
      this.tools.hideRadial();
      document.getElementById('feedbackPopover')?.classList.add('hidden');
      document.getElementById('exportPopover')?.classList.add('hidden');
      this.tools.closeDrillModal();
      this.tools.hoverState.active = false;
      document.getElementById('pencilTooltip')?.classList.remove('visible');

      // 0. Floating Selection Action Bar (Move Grip / Edit / Up / Down / Dup / Delete)
      const selAct = e.target.closest('.sel-act-btn[data-sel-act]');
      if (selAct) {
        e.stopPropagation();
        const act = selAct.dataset.selAct;
        if (act === 'move' && this.scene.selectedEl && !this.scene.selectedEl.classList.contains('paper-artboard')) {
          const el = this.scene.selectedEl;
          this.scene.snapshot();
          if (!el.style.position || el.style.position === 'static') el.style.position = 'relative';
          startX = e.clientX; startY = e.clientY;
          origTx = parseFloat(el.style.left) || 0;
          origTy = parseFloat(el.style.top) || 0;
          dragChild = el;
          dragMoved = false;
        } else if (act === 'edit' && this.scene.selectedEl) {
          pendingEditText = this.scene.selectedEl;
        } else if (act === 'up' || act === 'down') {
          if (this.scene.reorderSelected(act)) this.tools.emitAudio('snap');
        } else if (act === 'dup') {
          if (this.scene.duplicateSelected()) this.tools.emitAudio('commit');
        } else if (act === 'remix') {
          this.remixSelection();
        } else if (act === 'del') {
          if (this.scene.deleteSelected()) this.tools.emitAudio('snap');
        }
        return;
      }

      // 1. Corner Resize Handle Drag
      const handleEl = e.target.closest('.sel-handle[data-handle]');
      if (handleEl && this.scene.selectedEl) {
        e.stopPropagation();
        const sel = this.scene.selectedEl;
        resizing = {
          el: sel,
          corner: handleEl.dataset.handle,
          startX: e.clientX,
          startY: e.clientY,
          origW: sel.offsetWidth, // Not the bounding box, which is bigger once a layer is rotated
          origH: sel.offsetHeight,
          origL: parseFloat(sel.style.left) || 0,
          origT: parseFloat(sel.style.top) || 0,
          isPositioned: sel.classList.contains('paper-artboard')
        };
        return;
      }

      const sr = this.stageEl.getBoundingClientRect();
      const wx = (e.clientX - sr.left - this.camera.tx) / this.camera.scale;
      const wy = (e.clientY - sr.top - this.camera.ty) / this.camera.scale;

      // 2. Artboard & Frame Drag-to-Create
      if (this.tools.activeTool === 'artboard' || this.tools.activeTool === 'frame') {
        const parentAb = this.tools.activeTool === 'frame' ? e.target.closest('.paper-artboard') : null;
        creatingBox = {
          kind: this.tools.activeTool,
          sx: e.clientX - sr.left,
          sy: e.clientY - sr.top,
          wx, wy,
          parentAb
        };
        this.tools.draftRect = { x: creatingBox.sx, y: creatingBox.sy, w: 1, h: 1 };
        this.tools.renderOverlay();
        return;
      }

      // 3. Text Creation Tool (Tap -> Place & Focus Inline Editor)
      if (this.tools.activeTool === 'text') {
        const created = this.scene.createTextAt(wx, wy, e.target);
        this.tools.emitAudio('commit');
        this.tools.setTool('select');
        startInlineTextEdit(created);
        return;
      }

      // 4. Comment Pin Creation Tool (delegated click/edit/history + "Apply with MCP")
      if (this.tools.activeTool === 'comment') {
        const hitTarget = e.target.closest('[data-node-id]') || this.scene.selectedEl || this.worldEl.querySelector('.paper-artboard');
        this.scene.addCommentPin(wx, wy, hitTarget);
        this.tools.emitAudio('snap');
        this.tools.setTool('select');
        this.#syncFloatingExcludedRects();
        return;
      }

      if (this.tools.activeTool === 'pen' && e.button === 0) {
        this.tools.penDown(e.clientX, e.clientY, e.altKey);
        return;
      }

      if (this.tools.activeTool === 'sketch' || this.tools.activeTool === 'agent' || this.tools.modifiers.agent) {
        this.tools.beginStroke(e.clientX, e.clientY);
        return;
      }

      if (this.tools.activeTool === 'shader') {
        const sh = e.target.closest('[data-shader]');
        if (sh) {
          this.scene.select(sh);
          scrubShader = sh;
          scrubMoved = false;
          startX = e.clientX; startY = e.clientY;
          return;
        }
      }

      if (this.tools.activeTool === 'hand' || e.button === 1) {
        draggingPan = true;
        startX = e.clientX; startY = e.clientY;
        origTx = this.camera.tx; origTy = this.camera.ty;
        return;
      }

      // 5. Sticky Child Layer Drag: If the user already selected an inner layer (e.g. via Layer Stack or tap),
      // pressing ANYWHERE inside its bounding box (+10px grab margin for tiny text like "Pricing") keeps THAT
      // exact layer selected and lets you drag it immediately — instead of children/parent stealing selection!
      const curSel = this.scene.selectedEl;
      if (curSel && curSel.isConnected && !curSel.classList.contains('paper-artboard') && this.tools.activeTool === 'select') {
        const srBox = curSel.getBoundingClientRect();
        const pad = 10;
        const insideSticky = e.clientX >= srBox.left - pad && e.clientX <= srBox.right + pad &&
                             e.clientY >= srBox.top - pad && e.clientY <= srBox.bottom + pad;
        if (insideSticky) {
          // Still support double-tap to edit text when curSel is a text element
          const isTxt = /^(H1|H2|H3|P|SPAN|STRONG|BUTTON)$/.test(curSel.tagName);
          const now = performance.now();
          if (isTxt && lastTapEl === curSel && (now - lastTapTs) < 360 && Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY) < 28) {
            lastTapEl = null;
            pendingEditText = curSel;
            return;
          }
          if (isTxt) {
            lastTapEl = curSel; lastTapTs = now; lastTapX = e.clientX; lastTapY = e.clientY;
          }
          startX = e.clientX; startY = e.clientY;
          origTx = parseFloat(curSel.style.left) || 0;
          origTy = parseFloat(curSel.style.top) || 0;
          dragMoved = false;
          pendingDragChild = curSel;
          // Also allow stationary hold on it to reopen Layer Stack if desired
          const holdX = e.clientX, holdY = e.clientY;
          holdDrillTimer = setTimeout(() => {
            if (!this.tools.drillState.active && !dragArtboard && !dragChild && !resizing) {
              this._cancelPendingDrags();
              this.tools.handleForceDrill(holdX, holdY, 0.5, 'began', true);
            }
          }, 460);
          return;
        }
      }

      const hit = e.target.closest('[data-node-id]');
      if (hit && this.worldEl.contains(hit)) {
        // Clicking any single layer immediately clears multi-select!
        if (this.tools.multiSelected.length) {
          this.tools.multiSelected = [];
          document.getElementById('multiSelectBar')?.classList.add('hidden');
        }
        // Detect double-tap on text layers (works reliably with finger AND Apple Pencil on iPadOS WKWebView!)
        const txt = e.target.closest('h1, h2, h3, p, span, strong, button');
        const now = performance.now();
        if (txt && this.worldEl.contains(txt) && !txt.closest('.ab-label, .comment-pin')) {
          if (lastTapEl === txt && (now - lastTapTs) < 360 && Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY) < 28) {
            lastTapEl = null;
            this.scene.select(txt);
            pendingEditText = txt;
            return;
          }
          lastTapEl = txt;
          lastTapTs = now;
          lastTapX = e.clientX;
          lastTapY = e.clientY;
        } else {
          lastTapEl = null;
        }

        const wasAlreadySelected = (this.scene.selectedEl === hit);
        this.scene.select(hit);
        const parentAb = hit.closest('.paper-artboard');
        // Non-native browser fallback for stylus pressure Force-to-Drill (on iPadOS, native 240Hz PassivePencilForceObserver drives this!)
        if (!this.isNativeHost && e.pointerType === 'pen' && e.pressure >= 0.40 && parentAb) {
          const mapped = Math.min(1, Math.max(0, (e.pressure - 0.34) / 0.50));
          forceDrilling = true;
          this.tools.handleForceDrill(e.clientX, e.clientY, mapped, 'began');
          return;
        }
        if (parentAb) {
          startX = e.clientX; startY = e.clientY;
          dragMoved = false;
          // Stationary press-and-hold (460ms) fallback opens the Layer Stack picker for fingers or light Pencil touches
          const holdX = e.clientX, holdY = e.clientY;
          holdDrillTimer = setTimeout(() => {
            if (!this.tools.drillState.active && !dragArtboard && !dragChild && !resizing) {
              this._cancelPendingDrags();
              this.tools.handleForceDrill(holdX, holdY, 0.5, 'began', true);
            }
          }, 460);
          // 1. Artboard title or Artboard background -> drag the whole Artboard immediately (after 5px if pen so Force-to-Drill still works!)
          if (e.target.classList.contains('ab-label') || hit.classList.contains('paper-artboard')) {
            origTx = parseFloat(parentAb.style.left) || 0;
            origTy = parseFloat(parentAb.style.top) || 0;
            if (e.pointerType === 'pen' && !e.target.classList.contains('ab-label')) {
              pendingDragAb = parentAb;
            } else {
              dragArtboard = parentAb;
            }
          // 2. Child layer ALREADY selected (via tap or Force-to-Drill) -> drag ONLY this child independently!
          } else if (wasAlreadySelected) {
            origTx = parseFloat(hit.style.left) || 0;
            origTy = parseFloat(hit.style.top) || 0;
            pendingDragChild = hit;
          // 3. Unselected card body -> dragging >6px moves the whole Artboard; tapping selects the child!
          } else {
            origTx = parseFloat(parentAb.style.left) || 0;
            origTy = parseFloat(parentAb.style.top) || 0;
            pendingDragAb = parentAb;
          }
        }
      } else {
        lastTapEl = null;
        const hadMulti = this.tools.multiSelected.length > 0;
        this.tools.multiSelected = [];
        document.getElementById('multiSelectBar')?.classList.add('hidden');
        this.scene.select(null);
        this.tools.renderOverlay();
        this.#syncFloatingExcludedRects();
        // Only start a new marquee if we didn't just tap empty canvas to dismiss an existing multi-selection
        if (!hadMulti && this.tools.activeTool === 'select' && e.isPrimary) {
          const sr2 = this.stageEl.getBoundingClientRect();
          marqueeStart = { sx: e.clientX - sr2.left, sy: e.clientY - sr2.top, pointerId: e.pointerId };
        }
      }
    });

    this.stageEl.addEventListener('pointerleave', () => this.tools.updateParticlePointer());
    this.stageEl.addEventListener('pointermove', (e) => {
      if (this.tools.activeTool === 'pen' && e.isPrimary) this.tools.penMove(e.clientX, e.clientY);
      // Hover goes through handleHover. This is a finger or Pencil on the glass, or a trackpad on the iPad.
      if (this.isNativeHost || e.pointerType !== 'mouse') this.tools.updateParticlePointer(e.clientX, e.clientY, e.target);
      if (resizing) {
        if (!resizing.moved) {
          if (e.clientX === resizing.startX && e.clientY === resizing.startY) return;
          resizing.moved = true;
          this.scene.snapshot();
        }
        const dx = (e.clientX - resizing.startX) / this.camera.scale;
        const dy = (e.clientY - resizing.startY) / this.camera.scale;
        let nw = resizing.origW;
        let nh = resizing.origH;
        let nl = resizing.origL;
        let nt = resizing.origT;
        if (resizing.corner.includes('e')) nw = Math.max(48, resizing.origW + dx);
        if (resizing.corner.includes('s')) nh = Math.max(28, resizing.origH + dy);
        if (resizing.corner.includes('w')) {
          nw = Math.max(48, resizing.origW - dx);
          nl = resizing.origL + (resizing.origW - nw);
        }
        if (resizing.corner.includes('n')) {
          nh = Math.max(28, resizing.origH - dy);
          nt = resizing.origT + (resizing.origH - nh);
        }
        if (this.tools.modifiers.shift) {
          const ratio = resizing.origH / Math.max(1, resizing.origW);
          nh = Math.max(28, nw * ratio);
          if (resizing.corner.includes('n')) nt = resizing.origT + (resizing.origH - nh);
        }
        resizing.el.style.width = `${Math.round(nw)}px`;
        resizing.el.style.height = `${Math.round(nh)}px`;
        if (resizing.isPositioned) {
          resizing.el.style.left = `${Math.round(nl)}px`;
          resizing.el.style.top = `${Math.round(nt)}px`;
        }
        this.onFastGeometryMove(resizing.el);
        return;
      }
      if (marqueeStart) {
        // Match active primary pointer only (do not check e.buttons === 0 since iPadOS pen can report 0!)
        if (!e.isPrimary || e.pointerId !== marqueeStart.pointerId) return;
        const sr = this.stageEl.getBoundingClientRect();
        const cx = e.clientX - sr.left;
        const cy = e.clientY - sr.top;
        const rx = Math.min(marqueeStart.sx, cx);
        const ry = Math.min(marqueeStart.sy, cy);
        const rw = Math.abs(cx - marqueeStart.sx);
        const rh = Math.abs(cy - marqueeStart.sy);
        if (rw > 10 || rh > 10) {
          this.tools.marqueeRect = { x: rx, y: ry, w: rw, h: rh };
          const hitAbs = [...this.worldEl.querySelectorAll('.paper-artboard')].filter((ab) => {
            const r = ab.getBoundingClientRect();
            const ax = r.left - sr.left, ay = r.top - sr.top;
            return ax < rx + rw && ax + r.width > rx && ay < ry + rh && ay + r.height > ry;
          });
          this.tools.multiSelected = hitAbs;
          this.tools.renderOverlay();
        }
        return;
      }
      // If native Force-to-Drill is active, never start dragging!
      if (this.tools.drillState.active) return;

      // Cancel stationary hold-to-drill timer once pointer moves >8px
      if (holdDrillTimer && Math.hypot(e.clientX - startX, e.clientY - startY) > 8) {
        clearTimeout(holdDrillTimer);
        holdDrillTimer = null;
      }

      // Browser-only WebKit pressure fallback (native iPadOS uses 240Hz PassivePencilForceObserver!)
      if (!this.isNativeHost && e.pointerType === 'pen' && this.tools.activeTool === 'select' && !dragArtboard && !dragChild && (pendingDragAb || pendingDragChild || forceDrilling)) {
        const movedDist = Math.hypot(e.clientX - startX, e.clientY - startY);
        if ((forceDrilling || movedDist < 14) && e.pressure >= 0.34) {
          pendingDragAb = null;
          pendingDragChild = null;
          const phase = forceDrilling ? 'moved' : 'began';
          forceDrilling = true;
          const mapped = Math.min(1, Math.max(0, (e.pressure - 0.34) / 0.50));
          this.tools.handleForceDrill(e.clientX, e.clientY, mapped, phase);
          return;
        }
      }
      if (creatingBox) {
        const sr = this.stageEl.getBoundingClientRect();
        const cx = e.clientX - sr.left;
        const cy = e.clientY - sr.top;
        this.tools.draftRect = {
          x: Math.min(creatingBox.sx, cx),
          y: Math.min(creatingBox.sy, cy),
          w: Math.max(4, Math.abs(cx - creatingBox.sx)),
          h: Math.max(4, Math.abs(cy - creatingBox.sy))
        };
        this.tools.renderOverlay();
        return;
      }
      if (this.tools.isDrawing) {
        this.tools.appendStroke(e.clientX, e.clientY);
        return;
      }
      if (scrubShader) {
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (!scrubMoved) {
          if (!dx && !dy) return;
          scrubMoved = true;
          this.tools.finishSteering();
          this.scene.snapshot();
          // Carry on from the shader's current direction instead of jumping to a fixed one
          scrubFrom = {
            angle: roundedOr(scrubShader.dataset.shaderAngle, 132),
            altitude: 90 - (roundedOr(scrubShader.dataset.shaderTilt, 58) / 100) * 80
          };
        }
        const deg = scrubFrom.angle + dx * 0.9;
        const alt = Math.max(15, Math.min(88, scrubFrom.altitude - dy * 0.35));
        this.tools.applyTiltAzimuthScrub(scrubShader, deg, alt);
        return;
      }
      if (draggingPan) {
        this.camera.tx = origTx + (e.clientX - startX);
        this.camera.ty = origTy + (e.clientY - startY);
        this.applyCamera();
        return;
      }
      if (pendingDragChild && Math.hypot(e.clientX - startX, e.clientY - startY) > 4) {
        dragChild = pendingDragChild;
        pendingDragChild = null;
        this.scene.snapshot();
        if (!dragChild.style.position || dragChild.style.position === 'static') {
          dragChild.style.position = 'relative';
        }
      }
      if (dragChild) {
        dragMoved = true;
        let nx = Math.round(origTx + (e.clientX - startX) / this.camera.scale);
        let ny = Math.round(origTy + (e.clientY - startY) / this.camera.scale);
        if (this.tools.modifiers.shift) {
          if (Math.abs(nx - origTx) >= Math.abs(ny - origTy)) ny = origTy;
          else nx = origTx;
        }
        // Subtle magnetic snap back to 0px flow origin (with crisp snap click on crossing into 0,0)
        const wasZero = (dragChild.style.left === '0px' && dragChild.style.top === '0px');
        if (Math.abs(nx) <= 4) nx = 0;
        if (Math.abs(ny) <= 4) ny = 0;
        if (nx === 0 && ny === 0 && !wasZero) this.tools.emitAudio('snap');
        dragChild.style.left = `${nx}px`;
        dragChild.style.top = `${ny}px`;
        this.onFastGeometryMove(dragChild);
        return;
      }
      if (pendingDragAb && Math.hypot(e.clientX - startX, e.clientY - startY) > 6) {
        dragArtboard = pendingDragAb;
        pendingDragAb = null;
        this.scene.select(dragArtboard);
      }
      if (dragArtboard) {
        if (!dragMoved) this.scene.snapshot();
        dragMoved = true;
        let nx = Math.round(origTx + (e.clientX - startX) / this.camera.scale);
        let ny = Math.round(origTy + (e.clientY - startY) / this.camera.scale);
        const w = dragArtboard.offsetWidth || parseFloat(dragArtboard.style.width) || 240;
        const h = dragArtboard.offsetHeight || 240;

        // Smart Magnetic Alignment Snapping (6px world threshold against sibling artboards)
        const snapThreshold = 6;
        const guides = [];
        const siblings = [...this.worldEl.querySelectorAll('.paper-artboard')].filter((ab) => ab !== dragArtboard);
        let snappedX = false, snappedY = false;
        for (const sib of siblings) {
          const sx = parseFloat(sib.style.left) || 0;
          const sy = parseFloat(sib.style.top) || 0;
          const sw = sib.offsetWidth || parseFloat(sib.style.width) || 240;
          const sh = sib.offsetHeight || 240;

          if (!snappedX) {
            const xPairs = [
              [nx, sx, sx], [nx, sx + sw, sx + sw], [nx + w, sx, sx - w], [nx + w, sx + sw, sx + sw - w],
              [nx + w / 2, sx + sw / 2, sx + sw / 2 - w / 2]
            ];
            for (const [edge, target, adjusted] of xPairs) {
              if (Math.abs(edge - target) <= snapThreshold) {
                nx = Math.round(adjusted);
                guides.push({ axis: 'x', pos: target });
                snappedX = true;
                break;
              }
            }
          }
          if (!snappedY) {
            const yPairs = [
              [ny, sy, sy], [ny, sy + sh, sy + sh], [ny + h, sy, sy - h], [ny + h, sy + sh, sy + sh - h],
              [ny + h / 2, sy + sh / 2, sy + sh / 2 - h / 2]
            ];
            for (const [edge, target, adjusted] of yPairs) {
              if (Math.abs(edge - target) <= snapThreshold) {
                ny = Math.round(adjusted);
                guides.push({ axis: 'y', pos: target });
                snappedY = true;
                break;
              }
            }
          }
        }

        const snapKey = guides.map((g) => `${g.axis}:${Math.round(g.pos)}`).join('|');
        if (snapKey && snapKey !== this._lastSnapKey) this.tools.emitAudio('snap');
        this._lastSnapKey = snapKey;
        this.tools.snapGuides = guides;

        dragArtboard.style.left = `${nx}px`;
        dragArtboard.style.top = `${ny}px`;
        this.onFastGeometryMove(dragArtboard);
        return;
      }
      // On iPadOS native host, UIHoverGestureRecognizer owns hover (never overwrite real M2 sensors with desktop sliders!)
      if (!this.isNativeHost && e.pointerType === 'mouse') {
        const simZ = Number(document.getElementById('simZ').value) / 100;
        const simAz = Number(document.getElementById('simAz').value);
        const simTilt = Number(document.getElementById('simTilt').value);
        this.tools.handleHover(e.clientX, e.clientY, simZ, simTilt, simAz, 'moved');
      }
    });

    window.addEventListener('pointerup', (e) => {
      clearTimeout(holdDrillTimer);
      holdDrillTimer = null;
      this.tools.penUp();
      if (e.pointerType !== 'mouse') this.tools.updateParticlePointer();
      if (pendingEditText) {
        const el = pendingEditText;
        pendingEditText = null;
        startInlineTextEdit(el);
      }
      const didGeomChange = Boolean(resizing?.moved || dragMoved);
      pendingDragAb = null;
      pendingDragChild = null;
      dragChild = null;
      if (forceDrilling) {
        forceDrilling = false;
        this.tools.handleForceDrill(startX, startY, 0, 'ended');
      }
      if (resizing) {
        resizing = null;
        this.tools.emitAudio('snap');
      }
      if (didGeomChange) {
        dragMoved = false;
        this.onSceneMutated();
      }
      if (creatingBox) {
        const r = this.tools.draftRect;
        this.tools.draftRect = null;
        if (r) {
          const ww = Math.max(160, r.w / this.camera.scale);
          const wh = Math.max(96, r.h / this.camera.scale);
          const wx = (r.x - this.camera.tx) / this.camera.scale;
          const wy = (r.y - this.camera.ty) / this.camera.scale;
          if (creatingBox.kind === 'frame') this.scene.createFrameAt(wx, wy, ww, wh, creatingBox.parentAb);
          else this.scene.createArtboardAt(wx, wy, ww, wh);
          this.tools.emitAudio('commit');
          this.tools.setTool('select');
        }
        creatingBox = null;
      }
      if (marqueeStart) {
        marqueeStart = null;
        this.tools.marqueeRect = null;
        const count = this.tools.multiSelected.length;
        const bar = document.getElementById('multiSelectBar');
        if (count >= 2 && bar) {
          document.getElementById('msCountLbl').textContent = `${count} selected`;
          bar.classList.remove('hidden');
          this.tools.emitAudio('snap');
        } else if (count === 1) {
          this.scene.select(this.tools.multiSelected[0]);
          this.tools.multiSelected = [];
          bar?.classList.add('hidden');
        } else {
          this.tools.multiSelected = [];
          bar?.classList.add('hidden');
        }
        this.tools.renderOverlay();
        this.#syncFloatingExcludedRects();
      }
      if (this.tools.isDrawing) this.tools.endStroke();
      if (this.tools.snapGuides.length) {
        this.tools.snapGuides = [];
        this._lastSnapKey = '';
        this.tools.renderOverlay();
      }
      if (scrubShader && scrubMoved) {
        this.#scheduleAutoSave();
      }
      draggingPan = false;
      dragArtboard = null;
      scrubShader = null;
    });

    // CRITICAL for iPadOS: clear all active drag/marquee/stroke modes on pointercancel or window blur so nothing ever locks!
    window.addEventListener('pointercancel', () => {
      this.tools.penAbort();
      this.tools.updateParticlePointer();
      if (this.tools.isDrawing) this.tools.endStroke();
      resetPointerModes();
    });
    window.addEventListener('blur', () => {
      this.tools.penAbort();
      if (this.tools.isDrawing) this.tools.endStroke();
      resetPointerModes();
    });

    // Smooth Trackpad Pinch & Pan
    this.stageEl.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const factor = Math.exp(-e.deltaY * 0.004);
        const nextScale = Math.min(3.5, Math.max(0.25, this.camera.scale * factor));
        const sr = this.stageEl.getBoundingClientRect();
        const cx = e.clientX - sr.left, cy = e.clientY - sr.top;
        this.camera.tx = cx - (cx - this.camera.tx) * (nextScale / this.camera.scale);
        this.camera.ty = cy - (cy - this.camera.ty) * (nextScale / this.camera.scale);
        this.camera.scale = nextScale;
      } else {
        this.camera.tx -= e.deltaX;
        this.camera.ty -= e.deltaY;
      }
      this.applyCamera();
    }, { passive: false });
  }

  #bindKeyboard() {
    window.addEventListener('keydown', (e) => {
      if (e.target.matches('input, textarea, select, button, a, [role="button"], [contenteditable="true"]')) return;
      if (this.tools.penKey(e)) {
        e.preventDefault();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === '.') {
        e.preventDefault();
        document.getElementById('btnCollapsePanels').click();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) this.scene.redo(); else this.scene.undo();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        document.getElementById('btnRailCode').click();
      } else if ((e.metaKey || e.ctrlKey) && e.key === '0') {
        e.preventDefault();
        this.fitWorkspace();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'l' && !this.isNativeHost) {
        e.preventDefault();
        document.getElementById('btnCopyLink').click();
      } else if (e.altKey && !e.metaKey && !e.ctrlKey && e.code === 'KeyC') { // Option+C types "ç", so look at the key itself
        e.preventDefault();
        if (this.scene.selectedEl) document.getElementById('inpClip').click();
      } else if (e.metaKey || e.ctrlKey || e.altKey) {
        return;
      } else if (e.key === 'Backspace' || e.key === 'Delete') {
        if (this.tools.multiSelected.length > 1) { e.preventDefault(); document.getElementById('btnMultiDelete').click(); }
        else if (this.scene.deleteSelected()) { e.preventDefault(); this.tools.emitAudio('snap'); }
      } else if (e.key === 'v') this.tools.setTool('select');
      else if (e.key === 'h') this.tools.setTool('hand');
      else if (e.key === 'p') this.tools.setTool('pen');
      else if (e.key === 'k') this.tools.setTool('sketch');
      else if (e.key === 's') this.tools.setTool('shader');
      else if (e.key === 'm') this.tools.setTool('agent');
    });
  }

  /** Native Swift + Metal 120Hz Bridge Contract */
  #exposeNativeBridge() {
    window.__paperBridge = {
      setNativeMetrics: (hz, mcpUrl, mcpToken, mcpLive = true) => {
        this.nativeHz = hz;
        document.getElementById('hudHz').textContent = `${Math.round(hz)}Hz`;
        if (mcpToken) this.mcpSessionToken = mcpToken;
        if (mcpUrl) {
          this.mcpEndpointUrl = mcpUrl;
          this.#renderMcpSnippet();
          document.getElementById('mcpFootLabel').textContent = mcpLive ? 'MCP live' : 'MCP offline';
        }
      },
      receiveProjectsList: (listJSON) => this.renderSavedProjectsList(listJSON),
      homeResourcesList: (json) => this.#receiveHomeResources(json),
      enterProjectsHome: (listJSON) => {
        this.#showHome();
        if (listJSON) this.renderSavedProjectsList(listJSON);
      },
      finishCapture: () => {
        this.stageEl.classList.remove('capturing-thumb');
      },
      renameSucceeded: (newName) => this.#settleRename(newName),
      renameFailed: (oldName, err) => this.#settleRename(oldName, err || 'Rename failed'),
      openNewProject: (name) => {
        const opening = this.#finishOpening();
        this._allowAutoSave = true;
        this.#seedProject(name, opening?.templateKey, opening?.shaderId);
        this.#focusShader(opening?.shaderId);
        this.#saveCurrentProjectNow();
        this.#applyPendingDeepLink();
      },
      openProjectFailed: (message) => this.#openFailed(message),
      camera: (tx, ty, scale) => {
        this.camera.tx = tx; this.camera.ty = ty; this.camera.scale = scale;
        this.applyCamera();
      },
      panZoom: (dx, dy, scaleFactor, clientX, clientY) => {
        const sr = this.stageEl.getBoundingClientRect();
        const cx = clientX - sr.left;
        const cy = clientY - sr.top;
        const nextScale = Math.min(3.5, Math.max(0.25, this.camera.scale * scaleFactor));
        if (scaleFactor !== 1.0) {
          this.camera.tx = cx - (cx - this.camera.tx) * (nextScale / this.camera.scale);
          this.camera.ty = cy - (cy - this.camera.ty) * (nextScale / this.camera.scale);
          this.camera.scale = nextScale;
        }
        this.camera.tx += dx;
        this.camera.ty += dy;
        this.applyCamera();
      },
      hover: (x, y, z, altDeg, azDeg, phase) => this.tools.handleHover(x, y, z, altDeg, azDeg, phase),
      forceDrill: (x, y, normForce, phase) => {
        if (phase === 'began' || phase === 'moved') {
          this._cancelPendingDrags?.();
          const sensorEl = document.getElementById('pencilSensorLive');
          if (sensorEl) sensorEl.textContent = `force ${Math.round(normForce * 100)}% · drilling layers`;
        }
        this.tools.handleForceDrill(x, y, normForce, phase, false);
      },
      forceTelemetry: (normForce, rawForce) => {
        const sensorEl = document.getElementById('pencilSensorLive');
        if (sensorEl) sensorEl.textContent = `force ${Math.round(normForce * 100)}% (${rawForce.toFixed(2)}) · press ≥28% to drill`;
      },
      doubleTap: (x, y) => this.tools.toggleRadial(x, y),
      commitStroke: (flatCoords, tool) => this.tools.commitNativeStroke(flatCoords, tool),
      // The iPad's tap gestures also fire on Projects Home, where the canvas is out of sight
      undo: () => this.#isEditorVisible() && this.scene.undo(),
      redo: () => this.#isEditorVisible() && this.scene.redo(),
      restoreProject: (stateJSON, diskName) => {
        const opening = this.#finishOpening();
        this.#flushPendingSave();
        if (!this.restoreProjectState(stateJSON, diskName)) {
          this.#openFailed(`Could not read "${diskName || 'project'}". Its files were left unchanged`);
          return;
        }
        this._allowAutoSave = true;
        this.#focusShader(opening?.shaderId);
        this.#applyPendingDeepLink();
      },
      enableAutoSave: () => { this._allowAutoSave = true; },
      saveNow: () => { this.#saveCurrentProjectNow(); return true; },
      insertImage: (dataURL) => {
        this.scene.insertImageDataURL(dataURL);
        this.showToast('Photo imported onto canvas');
      },
      pasteContent: (rawText) => {
        this.scene.pasteClipboardText(rawText);
        this.showToast('Pasted from clipboard onto canvas');
      },
      showToast: (msg) => this.showToast(msg),
      // Agent writes return true, false (node not found), or a string explaining why nothing was changed
      mcpUpsertHtml: (id, name, html) => {
        const blocked = this.agentEditBlocker();
        if (blocked) return blocked;
        const t0 = performance.now();
        this.scene.upsertHtmlArtboard(id, name, html);
        const ms = (performance.now() - t0).toFixed(1);
        this.showAgentTrace([`✓ mcp.write_html("${name}") · ${ms}ms`, `✓ sanitized DOM live`]);
        return true;
      },
      mcpUpdateStyles: (nodeId, styles) => {
        const blocked = this.agentEditBlocker();
        if (blocked) return blocked;
        if (!nodeId || !styles) return false;
        const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(String(nodeId)) : String(nodeId).replace(/"/g, '\\"');
        const el = this.worldEl.querySelector(`[data-node-id="${esc}"]`);
        if (!el) return false;
        if (!Object.keys(styles).length) return 'Nothing was changed. No styles were given.';
        const invalid = invalidStyles(styles);
        if (invalid.length) return `Nothing was changed. Not valid CSS here: ${invalid.join('; ')}`;
        this.scene.snapshot();
        applyStyles(el, styles);
        this.scene.select(el);
        this.showAgentTrace([`✓ mcp.update_styles("${el.dataset.label || nodeId}")`, `✓ keys: ${Object.keys(styles).join(', ')}`]);
        return true;
      },
      mcpApplyShader: (nodeId, shader, angle = 132, tilt = 58) => {
        const blocked = this.agentEditBlocker();
        if (blocked) return blocked;
        if (!nodeId) return false;
        const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(String(nodeId)) : String(nodeId).replace(/"/g, '\\"');
        const el = this.worldEl.querySelector(`[data-node-id="${esc}"]`);
        if (!el) return false;
        if (shader !== 'none' && !SHADER_TYPES.includes(shader)) {
          return `Nothing was changed. Unknown shader "${shader}". Use one of: ${SHADER_TYPES.join(', ')}, none`;
        }
        this.scene.applyShaderToNode(el, shader, angle, tilt);
        this.scene.select(el);
        this.showAgentTrace([`✓ mcp.apply_shader("${shader}", { angle: ${Math.round(angle)} })`, `✓ WebGL2 live on iPad Pro`]);
        return true;
      },
      mcpGetServerConfig: () => getServerConfig(),
      mcpValidateTool: (name, argsJSON) => {
        let args = argsJSON ?? {};
        if (typeof args === 'string') {
          try { args = args.trim() ? JSON.parse(args) : {}; } catch { return 'Arguments are not valid JSON.'; }
        }
        if (!args || typeof args !== 'object' || Array.isArray(args)) return 'Arguments must be a JSON object.';
        try {
          return validateToolCall(String(name), args);
        } catch (err) {
          return err?.message || String(err);
        }
      },
      /** `argsJSON` is a JSON string or an object. Returns an MCP result, or a Promise of one when an image has to be drawn. */
      mcpCallTool: (sessionId, name, argsJSON) => this.agent.callTool(sessionId, name, argsJSON),
      openDeepLink: (...args) => this.openDeepLink(...args),
      mcpRemoveSession: (sessionId) => {
        this.agent.removeSession(sessionId);
        return true;
      },
      /** Where a layer is on screen, and in `world` on the canvas. Null when it isn't on the page being shown. */
      mcpGetNodeRect: (nodeId) => {
        const el = this.worldEl.querySelector(nodeSelector(nodeId));
        if (!el) return null;
        const r = el.getBoundingClientRect();
        const base = this.worldEl.getBoundingClientRect();
        const { scale } = this.camera;
        return {
          x: r.left, y: r.top, width: r.width, height: r.height, left: r.left, top: r.top, w: r.width, h: r.height,
          world: { x: (r.left - base.left) / scale, y: (r.top - base.top) / scale, width: r.width / scale, height: r.height / scale }
        };
      },
      mcpGetTree: () => {
        const nodes = this.scene.getNodeTree().map((n) => {
          const r = n.el.getBoundingClientRect();
          return {
            nodeId: n.id,
            label: n.label,
            depth: n.depth,
            tag: n.el.tagName.toLowerCase(),
            isArtboard: n.isArtboard,
            isComponent: n.isComponent,
            shader: n.el.dataset.shader || null,
            width: Math.round(r.width / this.camera.scale),
            height: Math.round(r.height / this.camera.scale)
          };
        });
        return JSON.stringify({ ok: true, page: this.activePage, count: nodes.length, nodes });
      },
      mcpGetSelection: () => {
        const sel = this.scene.selectedEl;
        const hv = this.tools.hoverState;
        const describe = (el) => {
          if (!el || !el.isConnected) return null;
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          return {
            nodeId: el.dataset.nodeId || null,
            label: el.dataset.label || el.tagName.toLowerCase(),
            tag: el.tagName.toLowerCase(),
            text: (el.children.length === 0 ? el.textContent?.trim()?.slice(0, 140) : null) || null,
            width: Math.round(r.width / this.camera.scale),
            height: Math.round(r.height / this.camera.scale),
            shader: el.dataset.shader || null,
            computedStyles: {
              display: cs.display,
              flexDirection: cs.flexDirection,
              gap: cs.gap,
              padding: cs.padding,
              backgroundColor: cs.backgroundColor,
              color: cs.color,
              borderRadius: cs.borderRadius,
              fontSize: cs.fontSize
            }
          };
        };
        return JSON.stringify({
          ok: true,
          page: this.activePage,
          activeTool: this.tools.activeTool,
          selected: describe(sel),
          pencilHover: {
            active: Boolean(hv?.active),
            zMm: this.tools.displayMm,
            tiltDeg: Math.round(hv?.alt || 0),
            azimuthDeg: Math.round((((hv?.az || 0) % 360) + 360) % 360),
            hoveredNodeId: hv?.target?.dataset?.nodeId || null,
            hoveredLabel: hv?.target?.dataset?.label || null
          }
        });
      }
    };
  }

  #notifyNativeLayoutRects() {
    this.#syncFloatingExcludedRects();
    const sel = this.scene.selectedEl;
    if (!sel || !window.webkit?.messageHandlers?.paperNative) return;
    const r = sel.getBoundingClientRect();
    window.webkit.messageHandlers.paperNative.postMessage({
      type: 'selectionRect',
      x: r.left, y: r.top, w: r.width, h: r.height,
      isComponent: sel.dataset.component === 'true'
    });
  }

  #startRenderLoop() {
    let lastTs = performance.now();
    let frameAvg = 8.3;
    let tickCount = 0;

    const frame = (now) => {
      const dt = Math.min(50, now - lastTs);
      lastTs = now;
      frameAvg = frameAvg * 0.9 + dt * 0.1;

      const glMs = this.shaderEngine.renderAll(now);
      tickCount += 1;
      if (tickCount % 15 === 0) {
        const displayHz = this.nativeHz > 0 ? Math.round(this.nativeHz) : Math.min(120, Math.round(1000 / Math.max(4, frameAvg)));
        document.getElementById('hudHz').textContent = `${displayHz}Hz`;
        document.getElementById('hudMs').textContent = `${glMs.toFixed(1)}ms`;
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.__paperApp = new PaperApp();
});
