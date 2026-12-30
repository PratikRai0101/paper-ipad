/**
 * Paper Scene Graph & Real DOM Artboard Manager
 * Plain HTML/CSS DOM is the source of truth, supporting:
 * - Responsive Flexbox & Component Artboards (Barley, PlantCard + Slots, Shaders, Sketch Pad)
 * - Design Tokens (CSS variables) & Undo/Redo snapshots
 * - Live MCP HTML artboard ingestion (Napkin-style plain .html files)
 *
 * Implementation lives in cycle-free modules under `./scene/`:
 * - `scene/sanitize.js`      HTML sanitization and id remapping
 * - `scene/styles.js`        style-object validation and application
 * - `scene/tokens.js`        default tokens and token-value detaching
 * - `scene/comments-dom.js`  comment pin rendering
 * - `scene/nodes.js`         id counter, artboard nodes, layer tree, duplication
 * - `scene/shader.js`        shader props, canvas wiring
 * - `scene/shader-kit.js`    Shader Kit tiles and preview HTML
 * - `scene/botanical.js`     PlantCard botanical illustration
 * - `scene/seed-workspace.js` first-run workspace artboards
 * - `scene/artboard-html.js` live HTML artboard content ingestion
 * - `scene/insertions.js`    inserted component/artboard/text/image/SVG/flex DOM
 * - `scene/insert-content.js` clipboard paste and image data-URL insertion
 */

import { SHADER_CATALOG } from './shaders/gl-engine.js';
import {
  DEFAULT_TOKENS,
  applyTokenVars,
  clearTokenVars,
  createToken,
  resolveTokenValue,
  assignTokenValue,
  buildTokenRampShades,
  resolveTokenRename,
  applyTokenRename,
  replaceTokenList
} from './scene/tokens.js';
import { sanitizeHtml as cleanUntrustedHtml, sanitizeSavedHtml as cleanSavedHtml } from './scene/sanitize.js';
import { addCommentPinToScene } from './scene/comments-dom.js';
import {
  syncUidCounter as syncNodeUidCounter,
  unmarkWorking,
  buildArtboard as createArtboardElement,
  spotInView,
  nodeTree,
  duplicateNodeElement,
  reorderNodeElement
} from './scene/nodes.js';
import { shaderPropsOf, applyShaderToElement } from './scene/shader.js';
import { buildShaderTile, shaderKitHtml as buildShaderKitHtml } from './scene/shader-kit.js';
import { drawBotanical } from './scene/botanical.js';
import { buildSeedArtboards } from './scene/seed-workspace.js';
import { fillHtmlArtboard } from './scene/artboard-html.js';
import { pasteClipboardInto, insertImageDataURLInto } from './scene/insert-content.js';
import {
  buildComponentNode,
  buildArtboardAt,
  buildFrameNode,
  createTextElement,
  groupArtboardsInScene
} from './scene/insertions.js';

export { DEFAULT_TOKENS, detachToken } from './scene/tokens.js';
export { invalidStyles, applyStyles, cssProperty } from './scene/styles.js';
export { remapCloneIds } from './scene/sanitize.js';
export { renderCommentPin } from './scene/comments-dom.js';
export { nextId, unmarkWorking } from './scene/nodes.js';
export { shaderPropsOf } from './scene/shader.js';

/**
 * @typedef {import('./scene/tokens.js').DesignToken} DesignToken
 * @typedef {{ x: number, y: number }} CanvasPoint
 * @typedef {{
 *   tokens: DesignToken[],
 *   pages: Array<Record<string, unknown>>,
 *   pageSnapshots: Record<string, string>,
 *   pageColors: Record<string, string>,
 *   extras: string
 * }} SceneHistoryState
 * @typedef {{ html: string, state: SceneHistoryState | undefined }} HistoryStep
 */

export class PaperScene {
  /**
   * @param {HTMLElement} worldEl
   * @param {import('./shaders/gl-engine.js').PaperShaderEngine} shaderEngine
   * @param {(kind: string) => void} onChange
   */
  constructor(worldEl, shaderEngine, onChange) {
    this.worldEl = worldEl;
    this.shaderEngine = shaderEngine;
    this.onChange = onChange;
    /** @type {DesignToken[]} */
    this.tokens = DEFAULT_TOKENS.map((t) => ({ ...t }));
    /** @type {HTMLElement | null} */
    this.selectedEl = null;
    /** @type {HistoryStep[]} */
    this.undoStack = [];
    /** @type {HistoryStep[]} */
    this.redoStack = [];
    /** @type {(() => void) | null} */
    this.beforeSerialize = null; // Lets live gestures write their latest values into the DOM first
    /** @type {(() => CanvasPoint | null) | null} */
    this.viewCenter = null; // Where the user is looking, in canvas coordinates
    /** @type {(() => SceneHistoryState) | null} */
    this.captureState = null; // What an undo step holds besides this page's HTML: tokens, components, comments, other pages
    /** @type {((state: SceneHistoryState) => void) | null} */
    this.restoreState = null;
    /** @type {((options?: { discard?: boolean }) => void) | null} */
    this.beforeHistoryStep = null; // Lets an unfinished gesture become its own undo step first
    this.applyTokenVars();
  }

  /** @returns {void} */
  applyTokenVars() {
    applyTokenVars(this.tokens);
  }

  /**
   * Tokens belong to a project, so opening one without its own starts from the defaults instead of the last project's.
   * @param {DesignToken[]} [tokens]
   * @returns {void}
   */
  setTokens(tokens = []) {
    clearTokenVars(this.tokens);
    this.tokens = (tokens.length ? tokens : DEFAULT_TOKENS).map((t) => ({ ...t }));
    this.applyTokenVars();
  }

  /**
   * @param {string} [kind]
   * @returns {void}
   */
  addToken(kind) {
    const token = createToken(kind, this.tokens);
    this.snapshot();
    this.tokens.push(token);
    this.applyTokenVars();
    this.onChange('tokens');
  }

  /** Changes a token everywhere it is used. Returns false, changing nothing, when the value doesn't fit the token's type. */
  /**
   * @param {string} cssVar
   * @param {unknown} rawValue
   * @returns {boolean}
   */
  setTokenValue(cssVar, rawValue) {
    const resolved = resolveTokenValue(this.tokens, cssVar, rawValue);
    if (!resolved) return false;
    if (resolved.token.value === resolved.value) return true;
    this.snapshot();
    assignTokenValue(this.tokens, resolved.token, resolved.value);
    this.applyTokenVars();
    this.onChange('tokens');
    return true;
  }

  /** Adds the shades of a color token right after it, skipping names already in use. Returns how many were added. */
  /**
   * @param {string} cssVar
   * @param {string} baseHex
   * @returns {number}
   */
  addTokenRamp(cssVar, baseHex) {
    const ramp = buildTokenRampShades(this.tokens, cssVar, baseHex);
    if (!ramp || !ramp.shades.length) return 0;
    this.snapshot();
    this.tokens.splice(ramp.at + 1, 0, ...ramp.shades);
    this.applyTokenVars();
    this.onChange('tokens');
    return ramp.shades.length;
  }

  /** Renames a token. Its CSS variable stays, so layers already using it stay linked. False when the name is empty or taken. */
  /**
   * @param {string} cssVar
   * @param {unknown} rawName
   * @returns {boolean}
   */
  renameToken(cssVar, rawName) {
    const rename = resolveTokenRename(this.tokens, cssVar, rawName);
    if (!rename) return false;
    if (rename.token.name === rename.name) return true;
    this.snapshot();
    applyTokenRename(this.tokens, rename.token, rename.name);
    this.onChange('tokens');
    return true;
  }

  /** Puts a changed token list in place. Layers that used a removed token keep the value it had. */
  /**
   * @param {DesignToken[]} tokens
   * @returns {DesignToken[]}
   */
  replaceTokens(tokens) {
    const removed = replaceTokenList(this.tokens, tokens, this.worldEl);
    this.tokens = tokens.map((t) => ({ ...t }));
    this.applyTokenVars();
    return removed;
  }

  /** @returns {void} */
  clearHistory() {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }

  /** Advances uidCounter past all existing [data-node-id] suffixes so reload/restore NEVER creates duplicate IDs! */
  /**
   * @param {string[]} [otherPages]
   * @returns {void}
   */
  syncUidCounter(otherPages = []) {
    syncNodeUidCounter(this.worldEl, otherPages);
  }

  /** The canvas as HTML, including the current values of any gesture still in progress */
  /** @returns {string} */
  serialize() {
    this.beforeSerialize?.();
    return this.#html();
  }

  /** The "agent is working here" outline is live status, not part of the design */
  /** @returns {string} */
  #html() {
    const working = [...this.worldEl.querySelectorAll('.mcp-working')];
    working.forEach((el) => unmarkWorking(el));
    const html = this.worldEl.innerHTML;
    working.forEach((el) => el.classList.add('mcp-working'));
    return html;
  }

  /**
   * @param {string} html
   * @returns {HistoryStep}
   */
  #historyStep(html) {
    return { html, state: this.captureState?.() };
  }

  /** @returns {void} */
  snapshot() {
    this.pushStep(this.makeStep());
  }

  /**
   * The canvas as it is now, to push as an undo step once an edit is known to have worked
   * @returns {HistoryStep}
   */
  makeStep() {
    return this.#historyStep(this.serialize());
  }

  /**
   * @param {HistoryStep} step
   * @returns {void}
   */
  pushStep(step) {
    this.undoStack.push(step);
    if (this.undoStack.length > 40) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  /**
   * Puts the canvas back after an edit that failed partway, without adding history
   * @param {HistoryStep} step
   * @returns {void}
   */
  revertTo(step) {
    if (this.#html() === step.html) this.restoreState?.(/** @type {SceneHistoryState} */ (step.state));
    else this.#loadHistoryStep(step);
  }

  /**
   * Swaps the canvas for a history step, keeping the same layer selected when it still exists
   * @param {HistoryStep} step
   * @returns {void}
   */
  #loadHistoryStep({ html, state }) {
    const selectedId = this.selectedEl?.dataset.nodeId;
    if (state) this.restoreState?.(state);
    this.worldEl.innerHTML = html;
    this.rehydrateCanvases();
    this.select((selectedId && this.worldEl.querySelector(`[data-node-id="${CSS.escape(selectedId)}"]`)) || this.worldEl.querySelector('.paper-artboard'));
  }

  /** @returns {boolean} */
  undo() {
    this.beforeHistoryStep?.();
    if (!this.undoStack.length) return false;
    this.redoStack.push(this.#historyStep(this.#html()));
    this.#loadHistoryStep(/** @type {HistoryStep} */ (this.undoStack.pop()));
    this.onChange('undo');
    return true;
  }

  /** @returns {boolean} */
  redo() {
    if (!this.redoStack.length) return false;
    this.beforeHistoryStep?.({ discard: true }); // Committing a new step here would wipe the redo stack
    this.undoStack.push(this.#historyStep(this.#html()));
    this.#loadHistoryStep(/** @type {HistoryStep} */ (this.redoStack.pop()));
    this.onChange('redo');
    return true;
  }

  /**
   * @param {string} [preset]
   * @returns {void}
   */
  seedWorkspace(preset = 'barley') {
    this.worldEl.innerHTML = '';
    this.shaderEngine.pruneDisconnected(); // Only a few canvases get their own WebGL context, so free the old page's first
    const { barley, plant, shaders } = buildSeedArtboards((options) => this.buildArtboard(options));
    this.worldEl.append(barley, plant, shaders);
    this.#hydrateCanvases();

    if (preset === 'sunlight') this.select(plant);
    else if (preset === 'shaders') this.select(shaders.querySelector('[data-shader="fluted-glass"]'));
    else this.select(barley.querySelector('[data-node-id="barley-hero"]'));
  }

  /** Page 2: every shader in the catalog, live */
  /** @returns {void} */
  seedShaderKitPage() {
    this.worldEl.innerHTML = '';
    this.shaderEngine.pruneDisconnected();
    this.worldEl.append(...SHADER_CATALOG.map((sh, idx) => this.#shaderTile(sh, idx)));
    this.#hydrateCanvases();
    this.select(this.worldEl.querySelector('[data-shader="fluted-glass"]'));
  }

  /** The Shader Kit page as HTML, for reading or editing it before anyone has opened it */
  /** @returns {string} */
  shaderKitHtml() {
    return buildShaderKitHtml((options) => this.buildArtboard(options));
  }

  /** Adds one shader's tile below everything else, e.g. to a Shader Kit saved before that shader existed */
  /**
   * @param {string} shaderId
   * @returns {HTMLElement | null}
   */
  addShaderTile(shaderId) {
    const sh = SHADER_CATALOG.find((entry) => entry.id === shaderId);
    if (!sh) return null;
    this.snapshot();
    const tile = this.#shaderTile(sh, 0);
    const added = this.worldEl.querySelectorAll('[data-node-id^="kit-added-"]').length;
    const bottom = Math.max(0, ...[...this.worldEl.querySelectorAll('.paper-artboard:not([data-node-id^="kit-added-"])')]
      .map((ab) => (parseFloat(/** @type {HTMLElement} */ (ab).style.top) || 0) + /** @type {HTMLElement} */ (ab).offsetHeight));
    tile.dataset.nodeId = `kit-added-${sh.id}`;
    tile.style.left = `${42 + (added % 4) * 246}px`;
    tile.style.top = `${Math.round(bottom + 40 + Math.floor(added / 4) * 244)}px`;
    this.worldEl.appendChild(tile);
    this.#hydrateCanvases();
    this.onChange('insert');
    return tile;
  }

  /**
   * @param {(typeof SHADER_CATALOG)[number]} sh
   * @param {number} idx
   * @returns {HTMLElement}
   */
  #shaderTile(sh, idx) {
    return buildShaderTile((options) => this.buildArtboard(options), sh, idx);
  }

  /**
   * An empty artboard element, not yet on the canvas
   * @param {import('./scene/nodes.js').ArtboardOptions} options
   * @returns {HTMLElement}
   */
  buildArtboard(options) {
    return createArtboardElement(options);
  }

  /** Top left for something about `w` × `h` in the middle of the view, stepped aside from anything already exactly there */
  /**
   * @param {number} w
   * @param {number} h
   * @returns {CanvasPoint}
   */
  #spotInView(w, h) {
    return spotInView(this.worldEl, this.viewCenter?.() || null, w, h);
  }

  /**
   * @param {string} kind
   * @returns {HTMLElement}
   */
  insertComponent(kind) {
    this.snapshot();
    const { x, y } = this.#spotInView(240, 160);
    const node = buildComponentNode(kind, x, y);
    this.worldEl.appendChild(node);
    this.#hydrateCanvases();
    this.select(node);
    this.onChange('insert');
    return node;
  }

  /** For agent and pasted HTML: also drops <style> blocks, ids and shader attributes that only the app may set. SVG ids are renamed, not dropped. */
  /**
   * @param {string} rawHtml
   * @returns {string}
   */
  sanitizeHtml(rawHtml) {
    return cleanUntrustedHtml(rawHtml);
  }

  /** For project files, which can come from anywhere through Apple Files. Keeps <style> blocks, node ids and shader settings, and renames ids. Null = unusable. */
  /**
   * @param {string} savedHtml
   * @returns {string | null}
   */
  sanitizeSavedHtml(savedHtml) {
    return cleanSavedHtml(savedHtml);
  }

  /** Napkin-inspired MCP live HTML artboard ingestion (sanitized) */
  /**
   * @param {string} id
   * @param {string} name
   * @param {string} htmlString
   * @param {{ skipSnapshot?: boolean, trusted?: boolean }} [options]
   * @returns {HTMLElement}
   */
  upsertHtmlArtboard(id, name, htmlString, { skipSnapshot = false, trusted = false } = {}) {
    if (!skipSnapshot) this.snapshot();
    const ab = fillHtmlArtboard(this.worldEl, {
      id,
      name,
      html: htmlString,
      trusted,
      sanitize: (raw) => this.sanitizeHtml(raw),
      buildArtboard: (options) => this.buildArtboard(options)
    });
    this.#hydrateCanvases();
    this.select(ab);
    this.onChange('mcp-upsert');
    return ab;
  }

  /**
   * @param {Element | null | undefined} el
   * @param {string} shaderType
   * @param {number} [angle]
   * @param {number} [tilt]
   * @param {boolean} [skipSnapshot]
   * @returns {void}
   */
  applyShaderToNode(el, shaderType, angle = 132, tilt = 58, skipSnapshot = false) {
    if (!el) return;
    if (!skipSnapshot) this.snapshot();
    applyShaderToElement(/** @type {HTMLElement} */ (el), this.shaderEngine, shaderType, angle, tilt);
    this.onChange('shader');
  }

  /**
   * @param {Element | null} el
   * @returns {void}
   */
  select(el) {
    this.selectedEl = el && el.isConnected ? /** @type {HTMLElement} */ (el) : null;
    this.onChange('select');
  }

  /**
   * @param {number} x
   * @param {number} y
   * @param {number} [w]
   * @param {number} [h]
   * @param {string} [name]
   * @returns {HTMLElement}
   */
  createArtboardAt(x, y, w = 320, h = 240, name = 'Artboard') {
    this.snapshot();
    const ab = buildArtboardAt(this.worldEl, x, y, w, h, name);
    this.worldEl.appendChild(ab);
    this.select(ab);
    this.onChange('create-artboard');
    return ab;
  }

  /** @param {number} x @param {number} y @param {number} [w] @param {number} [h] @param {HTMLElement | null} [parentArtboard] */
  createFrameAt(x, y, w = 180, h = 100, parentArtboard = null) {
    if (parentArtboard && parentArtboard.classList.contains('paper-artboard')) {
      this.snapshot();
      const frame = buildFrameNode(h);
      parentArtboard.appendChild(frame);
      this.select(frame);
      this.onChange('create-frame');
      return frame;
    }
    return this.createArtboardAt(x, y, w, h, 'Frame');
  }

  /** @param {number} x @param {number} y @param {Element | null} [parentEl] @returns {HTMLElement} */
  /**
   * @param {number} x
   * @param {number} y
   * @param {Element | null} [parentEl]
   * @returns {HTMLElement}
   */
  createTextAt(x, y, parentEl = null) {
    this.snapshot();
    const span = createTextElement(this.worldEl, x, y, parentEl);
    this.select(span);
    this.onChange('create-text');
    return span;
  }

  /** @returns {HTMLElement | null} */
  duplicateSelected() {
    const sel = this.selectedEl;
    if (!sel || !sel.isConnected) return null;
    this.snapshot();
    const clone = duplicateNodeElement(sel, this.worldEl);
    this.#hydrateCanvases();
    this.select(clone);
    this.onChange('duplicate');
    return clone;
  }

  /** @returns {boolean} */
  deleteSelected() {
    const sel = this.selectedEl;
    if (!sel || !sel.isConnected) return false;
    this.snapshot();
    sel.remove();
    this.select(null);
    this.onChange('delete');
    return true;
  }

  /** Reorders selected Flex child earlier/later, or moves Artboard forward/back in DOM order */
  /**
   * @param {string} direction
   * @returns {boolean}
   */
  reorderSelected(direction) {
    const sel = this.selectedEl;
    if (!sel || !sel.parentElement) return false;
    if (!reorderNodeElement(sel, direction, () => this.snapshot())) return false;
    this.onChange('reorder');
    return true;
  }

  /**
   * @param {number} worldX
   * @param {number} worldY
   * @param {Element | null | undefined} targetNode
   * @returns {HTMLElement}
   */
  addCommentPin(worldX, worldY, targetNode) {
    return addCommentPinToScene(this, worldX, worldY, /** @type {HTMLElement | null | undefined} */ (targetNode)?.dataset?.nodeId || '');
  }

  /** @returns {import('./scene/nodes.js').NodeTreeEntry[]} */
  getNodeTree() {
    return nodeTree(this.worldEl);
  }

  /** @returns {void} */
  rehydrateCanvases() {
    this.shaderEngine.pruneDisconnected();
    this.#hydrateCanvases();
    this.syncUidCounter();
  }

  /**
   * @param {string} dataURL
   * @returns {HTMLElement | null}
   */
  insertImageDataURL(dataURL) {
    return insertImageDataURLInto(this, dataURL);
  }

  /**
   * @param {string} rawText
   * @returns {HTMLElement | null}
   */
  pasteClipboardText(rawText) {
    return pasteClipboardInto(this, rawText);
  }

  /**
   * @param {Array<Element | null | undefined>} elements
   * @param {string} [direction]
   * @returns {HTMLElement | null}
   */
  groupArtboardsIntoFlex(elements, direction = 'row') {
    return groupArtboardsInScene(this, elements, direction);
  }

  /** @returns {void} */
  #hydrateCanvases() {
    this.worldEl.querySelectorAll('[data-shader]').forEach((wrap) => {
      const canvas = wrap.querySelector(':scope > canvas.paper-gl-canvas');
      if (!canvas) return;
      this.shaderEngine.register(/** @type {HTMLCanvasElement} */ (canvas), shaderPropsOf(/** @type {HTMLElement} */ (wrap)));
    });
    this.worldEl.querySelectorAll('canvas[data-botanical="true"]').forEach((c) => drawBotanical(/** @type {HTMLCanvasElement} */ (c)));
  }

  /** Draws one frame of every shader and illustration under `root`, for pages the live engine isn't running */
  /**
   * @param {Element} root
   * @returns {void}
   */
  paintStills(root) {
    root.querySelectorAll('[data-shader] > canvas.paper-gl-canvas').forEach((canvas) => {
      const still = this.shaderEngine.renderStill(shaderPropsOf(/** @type {HTMLElement} */ (canvas.parentElement)), Math.max(1, /** @type {HTMLElement} */ (canvas).offsetWidth) * 2, Math.max(1, /** @type {HTMLElement} */ (canvas).offsetHeight) * 2);
      if (!still) return;
      const target = /** @type {HTMLCanvasElement} */ (canvas);
      target.width = still.width;
      target.height = still.height;
      target.getContext('2d')?.drawImage(still, 0, 0);
    });
    root.querySelectorAll('canvas[data-botanical="true"]').forEach((c) => drawBotanical(/** @type {HTMLCanvasElement} */ (c)));
  }
}
