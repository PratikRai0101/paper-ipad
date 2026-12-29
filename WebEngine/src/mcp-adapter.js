/**
 * What the MCP tools do on the real canvas. createMcpDispatcher() checks arguments and calls the hooks below. callTool() makes
 * each call one undo step, or no change at all when it fails. Hooks throw an Error to explain what went wrong.
 * Tools reach every page: pages that aren't on screen are opened in a hidden host for the length of one call.
 */
import {
  INSTANCE, asArtboard, copyLayer, drawInstance, ensureIds, instanceProps, isLayer, layerToJsx, nodeSelector, ownProps, recordOverrides,
  redrawInstance, safeFragment, shaderSettings, slotIsCustom, writeShaderDataset
} from './components.js';
import { camel, serializeCode, splitTopLevel, styleDeclarations } from './codegen.js';
import { exportScale, layerToSvg, rasterize } from './exporter.js';
import { fillLayers } from './fills.js';
import { jsxToSafeHtml } from './jsx-parser.js';
import { createMcpDispatcher, validateToolCall } from './mcp-registry.js';
import { applyStyles, cssProperty, detachToken, invalidStyles, unmarkWorking } from './scene.js';
import { isDerivedTokenExpr, validateTokenExpr } from './tokens-expr.js';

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
const SYSTEM_FONTS = [
  'SF Pro Text', 'SF Pro Display', 'New York', 'SF Mono', 'Helvetica Neue', 'Avenir Next',
  'Georgia', 'Menlo', 'Courier New', 'Futura', 'Didot', 'Baskerville', 'Arial', 'Times New Roman'
];
const GOOGLE_FONTS = [
  'Inter', 'Roboto', 'Open Sans', 'Lato', 'Montserrat', 'Poppins', 'Plus Jakarta Sans', 'DM Sans',
  'DM Serif Display', 'Geist', 'Geist Mono', 'Space Grotesk', 'Space Mono', 'Playfair Display',
  'Instrument Serif', 'Instrument Sans', 'Newsreader', 'Fraunces', 'Lora', 'Merriweather',
  'Source Serif 4', 'Source Sans 3', 'IBM Plex Sans', 'IBM Plex Mono', 'IBM Plex Serif',
  'JetBrains Mono', 'Fira Code', 'Sora', 'Manrope', 'Outfit', 'Syne', 'Bricolage Grotesque',
  'Work Sans', 'Rubik', 'Nunito', 'Raleway', 'Oswald', 'Bebas Neue', 'Archivo', 'Figtree',
  'Onest', 'Urbanist', 'Cormorant Garamond', 'Libre Baskerville', 'Crimson Pro', 'Bitter',
  'PT Serif', 'Karla', 'Barlow', 'Mulish', 'Quicksand', 'Inconsolata', 'Roboto Mono'
];
const GOOGLE_FONT_MAP = new Map(GOOGLE_FONTS.map((name) => [name.toLowerCase(), name]));
const LOADED_GOOGLE_FONTS = new Set();

function wildcardMatch(pattern, value) {
  const text = String(value ?? '');
  const raw = String(pattern ?? '');
  if (!raw.includes('*')) return text.toLowerCase() === raw.toLowerCase();
  const escaped = raw.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i').test(text);
}

function parsePxNumber(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const m = val.trim().match(/^(-?\d+(?:\.\d+)?)(?:px)?$/i);
    if (m) return Number(m[1]);
  }
  return NaN;
}

const INLINE_TEXT_TAGS = new Set(['b', 'strong', 'em', 'i', 'span', 'a', 'code', 'small', 'mark', 'br']);
const BOX_SIDES = ['top', 'right', 'bottom', 'left'];
const BOX_CORNERS = ['top-left', 'top-right', 'bottom-right', 'bottom-left'];
const SHORTHAND_EXPANSIONS = new Map([
  ['border', ['border', 'border-color', 'border-width', 'border-style', ...BOX_SIDES.flatMap((side) => [
    `border-${side}`, `border-${side}-color`, `border-${side}-width`, `border-${side}-style`
  ])]],
  ...BOX_SIDES.map((side) => [`border-${side}`, [`border-${side}`, `border-${side}-color`, `border-${side}-width`, `border-${side}-style`]]),
  ['border-color', ['border-color', ...BOX_SIDES.map((side) => `border-${side}-color`)]],
  ['border-width', ['border-width', ...BOX_SIDES.map((side) => `border-${side}-width`)]],
  ['border-style', ['border-style', ...BOX_SIDES.map((side) => `border-${side}-style`)]],
  ['border-radius', ['border-radius', ...BOX_CORNERS.map((corner) => `border-${corner}-radius`)]],
  ['background', ['background', 'background-color', 'background-image', 'background-position', 'background-size', 'background-repeat', 'background-attachment', 'background-origin', 'background-clip']],
  ['margin', ['margin', ...BOX_SIDES.map((side) => `margin-${side}`)]],
  ['padding', ['padding', ...BOX_SIDES.map((side) => `padding-${side}`)]],
  ['inset', ['inset', ...BOX_SIDES]],
  ['gap', ['gap', 'row-gap', 'column-gap']],
  ['outline', ['outline', 'outline-color', 'outline-width', 'outline-style', 'outline-offset']],
  ['font', ['font', 'font-family', 'font-size', 'font-weight', 'font-style', 'font-variant', 'font-stretch', 'line-height']],
  ['flex', ['flex', 'flex-grow', 'flex-shrink', 'flex-basis']],
  ['text-decoration', ['text-decoration', 'text-decoration-color', 'text-decoration-line', 'text-decoration-style', 'text-decoration-thickness']],
  ['list-style', ['list-style', 'list-style-type', 'list-style-position', 'list-style-image']],
  ['transition', ['transition', 'transition-property', 'transition-duration', 'transition-timing-function', 'transition-delay']],
  ['animation', ['animation', 'animation-name', 'animation-duration', 'animation-timing-function', 'animation-delay', 'animation-iteration-count', 'animation-direction', 'animation-fill-mode', 'animation-play-state']],
  ['grid-column', ['grid-column', 'grid-column-start', 'grid-column-end']],
  ['grid-row', ['grid-row', 'grid-row-start', 'grid-row-end']],
  ['place-items', ['place-items', 'align-items', 'justify-items']],
  ['place-content', ['place-content', 'align-content', 'justify-content']]
]);

function expandShorthandProperties(prop) {
  const raw = String(prop ?? '').trim();
  if (!raw) return [];
  if (raw.startsWith('--')) return [raw];
  const lower = raw.toLowerCase();
  return SHORTHAND_EXPANSIONS.get(lower) || [lower];
}

function shorthandCovers(rawProp, candidate) {
  const raw = String(rawProp ?? '');
  const cand = String(candidate ?? '');
  if (!raw || !cand) return false;
  if (raw === cand) return true;
  if (!raw.startsWith('--')) {
    const rawLower = raw.toLowerCase();
    const candLower = cand.startsWith('--') ? cand : cand.toLowerCase();
    if (candLower.startsWith(`${rawLower}-`)) return true;
    return Boolean(SHORTHAND_EXPANSIONS.get(rawLower)?.includes(candLower));
  }
  return false;
}

function authoredStyleMap(el) {
  const map = {};
  const raw = (typeof el.getAttribute === 'function' ? el.getAttribute('style') : '') || el.style?.cssText || '';
  for (const decl of splitTopLevel(raw, ';')) {
    const colon = decl.indexOf(':');
    if (colon <= 0) continue;
    const rawProp = decl.slice(0, colon).trim();
    const value = decl.slice(colon + 1).trim();
    if (!rawProp || !value) continue;
    map[rawProp.startsWith('--') ? rawProp : rawProp.toLowerCase()] = value;
  }
  return map;
}

const RICH_TEXT_TAGS = new Set(['b', 'strong', 'i', 'em', 'u', 's', 'span', 'a', 'code', 'small', 'sub', 'sup', 'mark', 'br', 'p']);
const RICH_TEXT_DROP = new Set([
  'img', 'svg', 'canvas', 'video', 'audio', 'iframe', 'object', 'embed', 'picture', 'source', 'input',
  'textarea', 'select', 'button', 'form', 'template', 'script', 'style', 'link', 'meta', 'hr'
]);
const RICH_TEXT_STYLES = new Set([
  'color', 'font', 'font-family', 'font-size', 'font-weight', 'font-style', 'font-variant',
  'letter-spacing', 'line-height', 'text-transform', 'text-decoration', 'text-decoration-color',
  'text-decoration-style', 'text-underline-offset', 'background-clip', '-webkit-background-clip',
  '-webkit-text-fill-color', '-webkit-text-stroke', '-webkit-text-stroke-width', '-webkit-text-stroke-color',
  'white-space', 'opacity'
]);

function cleanRichTextStyle(el) {
  const raw = el.getAttribute('style');
  if (raw == null) return;
  const kept = [];
  for (const decl of splitTopLevel(raw, ';')) {
    const colon = decl.indexOf(':');
    if (colon <= 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const value = decl.slice(colon + 1).trim();
    if (!value || !RICH_TEXT_STYLES.has(prop)) continue;
    if (/url\s*\(|expression\s*\(|javascript:|vbscript:|@import|-moz-binding|behavior\s*:/i.test(value)) continue;
    kept.push(`${prop}: ${value}`);
  }
  if (kept.length) el.setAttribute('style', `${kept.join('; ')};`);
  else el.removeAttribute('style');
}

function cleanRichTextFragment(fragment) {
  const cleanChildren = (parent) => {
    for (const child of [...parent.childNodes]) {
      if (child.nodeType === 8) { child.remove(); continue; }
      if (child.nodeType !== 1) continue;
      const tag = child.tagName.toLowerCase();
      if (!RICH_TEXT_TAGS.has(tag)) {
        if (RICH_TEXT_DROP.has(tag)) { child.remove(); continue; }
        cleanChildren(child);
        child.replaceWith(...[...child.childNodes]);
        continue;
      }
      cleanRichTextStyle(child);
      cleanChildren(child);
    }
  };
  cleanChildren(fragment);
}

/** CSS variables the app draws itself with. A project's tokens may not replace them. */
export const isAppVariable = (cssVar) => /^--(?:(?:c|paper)-|font-(?:sans|display|serif|mono)$)/.test(cssVar);

function hasBalancedParens(value) {
  let depth = 0;
  let quote = '';
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0 && quote === '';
}

export function tokenProblem({ name, cssVar, type, value }) {
  if (isAppVariable(cssVar)) return `"${cssVar}" is a variable the app itself uses. Choose another cssVar.`;
  const text = typeof value === 'string' ? value : value == null ? '' : String(value);
  const property = TOKEN_PROPERTY[type];
  const invalid = () => `"${value}" isn't a valid ${type} value for "${name}".`;
  if (/[;{}<>]/.test(text)
    || /\burl\s*\(/i.test(text)
    || /\bexpression\s*\(/i.test(text)
    || !hasBalancedParens(text)) {
    return invalid();
  }
  if (/^(?:color-mix|calc|min|max|clamp)\s*\(/i.test(text) || isDerivedTokenExpr(text)) {
    return validateTokenExpr(type, text) === null ? null : invalid();
  }
  if (property && typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && !CSS.supports(property, text)) return invalid();
  return null;
}

const errorResult = (message) => ({ content: [{ type: 'text', text: message }], isError: true });
const finite = (value) => value != null && value !== '' && Number.isFinite(Number(value));
const px = (value) => `${Math.round(Number(value) * 100) / 100}px`;
const isArtboard = (el) => el.classList.contains('paper-artboard');
const layers = (el) => [...el.children].filter(isLayer);
const fileName = (text) => String(text || 'layer').replace(/[^\w .-]+/g, '-').trim().slice(0, 60) || 'layer';

/** The part of a region that lies on a layer of this size */
function regionInside({ x, y, width, height }, layer) {
  const inside = { x, y, width: Math.min(width, layer.width - x), height: Math.min(height, layer.height - y) };
  if (inside.width <= 0 || inside.height <= 0) throw new Error(`That region is outside the node, which is ${layer.width} × ${layer.height} px.`);
  return inside;
}

function cropSvg(drawing, region) {
  if (!region) return drawing;
  const { x, y, width, height } = region;
  const size = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${x} ${y} ${width} ${height}">`;
  const svg = drawing.svg.replace(/^<svg[^>]*>/, size).replace('<foreignObject width="100%" height="100%">', `<foreignObject width="${drawing.width}" height="${drawing.height}">`);
  return { svg, width, height };
}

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
      const ids = Array.isArray(args.nodeIds) && args.nodeIds.length
        ? args.nodeIds.filter((id) => typeof id === 'string' && id.trim())
        : [args.nodeId, args.instanceId].filter((id) => typeof id === 'string' && id.trim());
      if (!ids.length) throw new Error('reset_overrides requires nodeIds (or nodeId/instanceId).');
      for (const nodeId of ids) {
        const instance = this.#find(nodeId).el.closest(INSTANCE);
        if (!instance) throw new Error(`${nodeId} is not part of a component instance.`);
        recordOverrides(this.app.scene, doc, instance);
      }
    }
    if (name === 'write_jsx_component') {
      const comp = doc.getComponent(args.id || args.componentId || args.name || args.jsx?.match(/(?:function|const|let|var)\s+([A-Z][\w$]*)/)?.[1]);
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

  #subtreeSummary(el, maxDepth = 3, depth = 0, remaining = null) {
    const info = this.#describe(el);
    const kids = el.tagName.toLowerCase() === 'svg' ? [] : layers(el);
    const limit = remaining == null ? Math.max(0, maxDepth - depth) : remaining;
    const summary = this.#summaryText(el, 0, limit);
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

  #describeNodeDetailed(el, pageId, includeStyles) {
    const comp = el.matches(INSTANCE) ? this.document.getComponent(el.dataset.componentRef) : null;
    if (comp) recordOverrides(this.app.scene, this.document, el);
    const artboard = el.closest('.paper-artboard');
    return {
      ...this.#describe(el),
      pageId,
      parentId: el.parentElement?.closest('[data-node-id]')?.dataset.nodeId || pageId,
      childIds: layers(el).map((child) => child.dataset.nodeId),
      artboardId: artboard ? artboard.dataset.nodeId || null : (isArtboard(el) ? el.dataset.nodeId : pageId),
      ...(comp && { props: { ...comp.props, ...instanceProps(el) }, overrides: this.document.getOverrides(el.dataset.nodeId) || {} }),
      ...(el.dataset.shader && { shaderProps: this.#shaderProps(el) }),
      ...(includeStyles && { styles: this.#styles(el) })
    };
  }

  getNodeInfo(args = {}) {
    const { nodeId, nodeIds, includeStyles } = args;
    if (Array.isArray(nodeIds)) {
      const nodes = [];
      const notFound = [];
      for (const id of nodeIds) {
        const found = this.#lookup(String(id ?? '').trim());
        if (!found) { notFound.push(id); continue; }
        nodes.push(this.#describeNodeDetailed(found.el, found.pageId, includeStyles));
      }
      return { ok: true, nodes, notFound };
    }
    const { el, pageId } = this.#find(nodeId);
    return { ok: true, ...this.#describeNodeDetailed(el, pageId, includeStyles) };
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

  getChildren(args = {}) {
    const { nodeId, nodeIds, depth } = args;
    const maxDepth = finite(depth) ? Math.max(1, Number(depth)) : 1;
    if (Array.isArray(nodeIds)) {
      const parents = [];
      const notFound = [];
      for (const id of nodeIds) {
        const key = String(id ?? '').trim();
        const page = this.document.getPage(key);
        if (page && !page.divider) {
          const root = this.#root(page.id);
          parents.push({ nodeId: page.id, pageId: page.id, children: this.#list(root, maxDepth) });
          continue;
        }
        const found = this.#lookup(key);
        if (!found) { notFound.push(id); continue; }
        parents.push({ nodeId: found.el.dataset.nodeId, pageId: found.pageId, children: this.#list(found.el, maxDepth) });
      }
      if (!parents.length && notFound.length) throw new Error(`Node not found: ${notFound.join(', ')}`);
      return { ok: true, parents, notFound };
    }
    const { el, pageId } = this.#find(nodeId);
    return { ok: true, nodeId, pageId, children: this.#list(el, maxDepth) };
  }

  getTreeSummary(args = {}) {
    const { nodeIds, pageId, maxDepth, depth } = args;
    const limitDepth = finite(depth) ? Math.max(0, Math.min(10, Number(depth)))
      : finite(maxDepth) ? Math.max(1, Number(maxDepth)) : 3;
    if (Array.isArray(nodeIds) && nodeIds.length) {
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
    const root = this.#root(pageId);
    const resolvedPage = this.#pageIdOf(root);
    const nodes = this.#list(root, finite(maxDepth) ? Math.max(1, Number(maxDepth)) : Infinity);
    const summaries = layers(root).map((child) => this.#subtreeSummary(child, limitDepth, 0));
    const summary = summaries.map((item) => item.summary).join('\n');
    return { ok: true, pageId: resolvedPage, count: nodes.length, truncated: nodes.length >= MAX_LISTED, nodes, summaries, summary, notFound: [] };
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
    for (const [prop] of rawDecls) {
      candidates.add(prop);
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
    const { name, textValue, filters, componentId, nodeId, pageId, query, tag, type, shader, limit } = args;
    const same = (value, filter) => !filter || String(value || '').toLowerCase() === String(filter).trim().toLowerCase();
    const wantedQuery = typeof query === 'string' && query.trim() ? query.trim().toLowerCase() : null;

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
        if (!same(el.tagName, tag) || !same(this.#type(el), type) || !same(el.dataset.shader, shader)) continue;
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
        if (wantedQuery && wantedQuery !== '*') {
          const hay = [desc.nodeId, desc.name, desc.text, desc.tag, desc.type, desc.shader, desc.component].join(' ').toLowerCase();
          if (!hay.includes(wantedQuery)) continue;
        }
        const matched = [];
        if (textValue !== undefined) matched.push({ textValue });
        if (componentId !== undefined) matched.push({ componentId });
        for (const f of filterHits) matched.push({ styleName: f.styleName, styleValue: f.styleValue });
        const board = el.closest('.paper-artboard');
        matches.push({
          ...desc,
          component: desc.component,
          matched,
          parentId: el.parentElement?.closest('[data-node-id]')?.dataset.nodeId || scope.pageId,
          artboardId: board ? board.dataset.nodeId || null : (isArtboard(el) ? el.dataset.nodeId : scope.pageId),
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
      ...(wantedQuery && { query }),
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

  mcpGetSelection() { return JSON.parse(window.__paperBridge.mcpGetSelection()); }

  mcpGetTree() { return JSON.parse(window.__paperBridge.mcpGetTree()); }

  getPencilTelemetry() { return this.mcpGetSelection().pencilHover; }

  #stylesForEl(el, properties) {
    const cs = getComputedStyle(el);
    const linked = [...el.style].filter((prop) => el.style.getPropertyValue(prop).includes('var('));
    return {
      nodeId: el.dataset.nodeId,
      styles: properties?.length ? Object.fromEntries(properties.map((p) => [p, cs.getPropertyValue(cssProperty(String(p)))])) : this.#styles(el),
      ...(linked.length && { tokens: Object.fromEntries(linked.map((prop) => [camel(prop), el.style.getPropertyValue(prop)])) })
    };
  }

  getComputedStyles(args = {}) {
    const { nodeId, nodeIds, properties } = args;
    if (Array.isArray(nodeIds)) {
      const nodes = [];
      const notFound = [];
      const styles = {};
      for (const id of nodeIds) {
        const key = String(id ?? '').trim();
        const found = this.#lookup(key);
        if (!found) { notFound.push(id); styles[key] = null; continue; }
        const entry = this.#stylesForEl(found.el, properties);
        nodes.push(entry);
        styles[key] = entry.styles;
      }
      return { ok: true, nodes, notFound, styles };
    }
    const { el } = this.#find(nodeId);
    const entry = this.#stylesForEl(el, properties);
    return { ok: true, ...entry, styles: { [entry.nodeId]: entry.styles } };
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
    if (typeof document === 'undefined' || !fontFamilyValue) return;
    if (window.location.protocol === 'paper-app:') return; // Keep offline WKWebView strictly self-contained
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
    const names = Array.isArray(args.familyNames)
      ? args.familyNames.map((n) => String(n || '').trim().replace(/["\\]/g, '')).filter(Boolean)
      : [args.fontFamily || args.family].map((n) => String(n || '').trim().replace(/["\\]/g, '')).filter(Boolean);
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
      const found = this.#lookup(id);
      if (!found) return { id, nodeId: id, name: id, component: 'Frame', x: null, y: null, worldX: null, worldY: null };
      const info = this.#describe(found.el);
      return {
        id, nodeId: id, name: info.name, component: info.component,
        x: info.x, y: info.y, worldX: info.worldX, worldY: info.worldY, width: info.width, height: info.height
      };
    });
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

  createArtboard(args = {}) {
    const root = this.#root(args.pageId);
    const { name, html, parentId, styles } = args;
    const styleObj = styles && typeof styles === 'object' && !Array.isArray(styles) ? styles : null;
    const width = args.width ?? (styleObj ? parsePxNumber(styleObj.width) : undefined);
    const height = args.height ?? (styleObj ? parsePxNumber(styleObj.height) : undefined);
    const bg = args.background ?? styleObj?.backgroundColor ?? styleObj?.background;
    if (args.width != null && !(Number(args.width) > 0)) throw new Error('width must be more than 0.');
    if (args.height != null && !(Number(args.height) > 0)) throw new Error('height must be more than 0.');
    if (styleObj?.width != null && Number.isFinite(width) && width <= 0) throw new Error('width must be more than 0.');
    if (styleObj?.height != null && Number.isFinite(height) && height <= 0) throw new Error('height must be more than 0.');
    const id = this.#newId(args.id);
    const fragment = html ? this.#fragment(jsxToSafeHtml(html, { components: this.document.listComponents(), slotMarkers: true })) : null;
    const el = this.#newArtboard(root, {
      ...args,
      id,
      ...(Number.isFinite(width) && { width }),
      ...(Number.isFinite(height) && { height }),
      ...(typeof bg === 'string' && CSS.supports('background-color', bg) && { background: bg })
    }, fragment);
    if (styleObj) {
      const normalized = { display: 'flex', flexDirection: 'column', ...Object.fromEntries(Object.entries(styleObj).map(([k, v]) => (
        typeof v === 'number' && !CSS.supports(cssProperty(k), String(v)) ? [k, `${v}px`] : [k, v]
      ))) };
      const invalid = invalidStyles(normalized);
      if (invalid.length) throw new Error(`Nothing was changed. Not valid CSS here: ${invalid.join('; ')}`);
      applyStyles(el, normalized);
      if (normalized.height && !('minHeight' in normalized) && !('min-height' in normalized)) el.style.removeProperty('min-height');
      if (normalized.fontFamily) this.#ensureGoogleFont(normalized.fontFamily);
    }
    if (parentId) {
      const parent = this.#find(parentId).el;
      this.#asChild(el);
      if (finite(args.x) || finite(args.y)) Object.assign(el.style, { position: 'relative', left: px(args.x || 0), top: px(args.y || 0) });
      parent.append(el);
      el.dataset.label = name || 'Artboard';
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

  writeJsx(args) { return this.writeHtml(args); }

  writeHtml(args = {}) {
    const { targetNodeId, mode, slot, nodeId, parentId, name, id } = args;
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
        const made = [ab.dataset.nodeId, ...layers(ab).map((n) => n.dataset.nodeId)];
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
        if (!parent) throw new Error(`Cannot replace detached node ${targetNodeId}.`);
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
          asArtboard(added[0], { name: name || added[0].dataset.label || prevLabel || 'Artboard', x: at.x, y: at.y });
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
        const primary = added[0]?.dataset.nodeId || targetNodeId;
        const made = this.#idsWithin(added);
        return { ok: true, replacedNodeId: targetNodeId, nodeId: primary, nodeIds: made, createdNodes: this.#createdNodeRows(made), pageId };
      }
      if (/^(img|input|svg|hr|video)$/i.test(found.tagName)) throw new Error(`A <${found.tagName.toLowerCase()}> can't hold other layers.`);
      const container = this.#container(found);
      container.append(fragment);
      if (name) this.#rename(found, name);
      this.#touch(found);
      const made = this.#idsWithin(added);
      return { ok: true, nodeId: added[0]?.dataset.nodeId || found.dataset.nodeId, nodeIds: made, createdNodes: this.#createdNodeRows(made), parentId: found.dataset.nodeId, pageId };
    }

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
      const made = this.#idsWithin(added);
      return { ok: true, nodeId: target ? found.dataset.nodeId : added[0]?.dataset.nodeId || found.dataset.nodeId, nodeIds: made, createdNodes: this.#createdNodeRows(made), parentId: el.dataset.nodeId, pageId: this.#pageIdOf(found) };
    }
    const root = this.#root(args.pageId);
    el = this.#newArtboard(root, { ...args, id: this.#newId(id) }, fragment);
    root.append(el);
    this.#touch(el);
    const made = this.#idsWithin([el]);
    return { ok: true, ...this.#describe(el), id: el.dataset.nodeId, nodeIds: made, createdNodes: this.#createdNodeRows(made), pageId: this.#pageIdOf(el) };
  }

  #toHtml(fragment) {
    const holder = document.createElement('div');
    holder.append(fragment);
    return holder.innerHTML;
  }

  #applyStylesOne(nodeId, styles) {
    const { el } = this.#find(nodeId);
    const wanted = Object.fromEntries(Object.entries(styles).map(([key, value]) => (
      typeof value === 'number' && !CSS.supports(cssProperty(key), String(value)) ? [key, `${value}px`] : [key, value])));
    const invalid = invalidStyles(wanted);
    if (invalid.length) throw new Error(`Nothing was changed. Not valid CSS here: ${invalid.join('; ')}`);
    applyStyles(el, wanted);
    if (wanted.fontFamily || wanted['font-family']) this.#ensureGoogleFont(wanted.fontFamily || wanted['font-family']);
    if (isArtboard(el) && 'height' in wanted && !('minHeight' in wanted) && !('min-height' in wanted)) el.style.removeProperty('min-height');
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
    const valueOf = (u) => (u.html !== undefined ? u.html : (u.textContent !== undefined ? u.textContent : u.text));
    const isHtml = (u) => u.html !== undefined;
    if (Array.isArray(args.updates)) {
      const updated = args.updates.map((u) => ({ ...this.#setTextOne(u.nodeId, valueOf(u), isHtml(u)), nodeId: u.nodeId }));
      return { ok: true, updated, updates: updated };
    }
    return { ok: true, ...this.#setTextOne(args.nodeId, valueOf(args), isHtml(args)), updates: [{ nodeId: args.nodeId }] };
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
    const dx = args.offsetX ?? args.dx;
    const dy = args.offsetY ?? args.dy;
    const specs = Array.isArray(args.nodes)
      ? args.nodes.map((n) => ({ id: n.id ?? n.nodeId, parentId: n.parentId ?? n.targetParentId ?? null }))
      : (args.nodeIds || []).map((id) => ({ id, parentId: null }));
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
          clone.style.left = px((parseFloat(el.style.left) || 0) + (finite(dx) ? Number(dx) : finite(dy) ? 0 : el.offsetWidth + 40));
          clone.style.top = px((parseFloat(el.style.top) || 0) + (finite(dy) ? Number(dy) : 0));
        } else if (finite(dx) || finite(dy)) this.#shift(clone, el, Number(dx) || 0, Number(dy) || 0);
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

  #shift(el, from, dx, dy) {
    if (!isArtboard(el) && getComputedStyle(from).position === 'static') el.style.position = 'relative';
    el.style.left = px((parseFloat(from.style.left) || 0) + dx);
    el.style.top = px((parseFloat(from.style.top) || 0) + dy);
  }

  #resolveMoveParent(parentId, sourceEl) {
    if (parentId === 'root') return this.#root(this.#pageIdOf(sourceEl));
    if (this.document.getPage(parentId)) return this.#root(parentId);
    return this.#container(this.#find(parentId).el);
  }

  moveNodes(args = {}) {
    if (Array.isArray(args.moves)) {
      const affected = new Set();
      const results = [];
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
          const toPage = destParent.classList.contains('canvas-world');
          if (toPage && !isArtboard(el)) { el.style.width = px(el.offsetWidth); asArtboard(el, { name: el.dataset.label || 'Frame', ...this.#freeSpot(destParent) }); }
          else if (!toPage && isArtboard(el)) this.#asChild(el);
          if (op.before) sib.before(el); else sib.after(el);
        } else {
          destParent = this.#resolveMoveParent(op.parentId ?? op.targetParentId ?? 'root', el);
          if (/^(img|input|svg|hr|video)$/i.test(destParent.tagName)) throw new Error(`A <${destParent.tagName.toLowerCase()}> can't hold other layers.`);
          if (el.contains(destParent)) throw new Error('A layer can\'t be moved into itself.');
          const toPage = destParent.classList.contains('canvas-world');
          if (toPage && !isArtboard(el)) { el.style.width = px(el.offsetWidth); asArtboard(el, { name: el.dataset.label || 'Frame', ...this.#freeSpot(destParent) }); }
          else if (!toPage && isArtboard(el)) this.#asChild(el);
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
    const legacyMoves = found.map((el) => {
      const parent = el.parentElement;
      return {
        nodeId: el.dataset.nodeId,
        parentId: parent?.classList.contains('canvas-world') ? this.#pageIdOf(el) : parent?.dataset.nodeId,
        index: parent ? layers(parent).indexOf(el) : 0,
        pageId: this.#pageIdOf(el)
      };
    });
    return { ok: true, moves: legacyMoves, moved: args.nodeIds, nodes: found.map((el) => ({ ...this.#describe(el), pageId: this.#pageIdOf(el) })) };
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
    const merged = { ...(props || {}) };
    if (Array.isArray(resetProps)) for (const key of resetProps) merged[key] = null;
    const { el } = this.#find(nodeId);
    let result;
    if (el.dataset.shader && !el.matches(INSTANCE)) result = this.#updateShader(el, merged);
    else {
      const instance = el.closest(INSTANCE);
      const comp = instance && this.document.getComponent(instance.dataset.componentRef);
      result = comp ? this.#updateInstance(instance, comp, merged) : this.#updateBuiltIn(el, merged);
    }
    this.#touch(this.#find(result.nodeId).el);
    return result;
  }

  updateProps(args = {}) {
    if (Array.isArray(args.updates)) {
      const updated = [];
      for (const item of args.updates) {
        const ids = Array.isArray(item.nodeIds) ? item.nodeIds : [item.nodeId].filter(Boolean);
        for (const id of ids) updated.push(this.#updatePropsOne(id, item.props, item.resetProps));
      }
      return { ok: true, updated };
    }
    return this.#updatePropsOne(args.nodeId, args.props || {}, args.resetProps || []);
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
  resetOverrides(args = {}) {
    const ids = Array.isArray(args.nodeIds) && args.nodeIds.length
      ? args.nodeIds
      : [args.nodeId || args.instanceId].filter(Boolean);
    for (const id of ids) {
      const instance = this.#find(id).el.closest(INSTANCE);
      this.#touch(redrawInstance(this.app.scene, this.document, instance));
    }
    return { ok: true, reset: ids };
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
    const inline = args.styles === 'inline' || /^inline/.test(args.format || '');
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
      const [el] = args.nodeId ? this.#targets(args) : [this.app.scene.selectedEl?.closest('.paper-artboard') || this.#targets(args, false)[0]];
      return [{ el, format: args.format || 'png', scale: args.scale || 1, region: args.region }];
    }
    if (args.nodes === 'nodes-with-exports-only') {
      const root = this.#root(args.pageId);
      const marked = [...root.querySelectorAll('[data-export]')].filter(isLayer);
      const targets = marked.length ? marked : layers(root).filter(isArtboard);
      return targets.map((el) => ({ el, format: el.dataset.exportFormat || 'png', scale: el.dataset.exportScale || '2x' }));
    }
    if (args.nodes && typeof args.nodes === 'object') {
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
        if (job.region) Object.assign(file, regionInside(job.region, file));
        const base = fileName(args.filename?.replace(/\.\w+$/, '') || el.dataset.label);
        if (format === 'pdf') throw new Error('PDFs are made on the iPad. Pass nodeIds, or use export_combined_pdf.');
        if (!TEXT_EXPORTS[format]) {
          if (!['png', 'jpg', 'webp'].includes(format)) throw new Error(`Can't export "${job.format}".`);
          exportScale(job.scale, file.width, file.height);
          return { ...file, fileName: `${base}.${format}`, svg: cropSvg(this.layerSvg(el), job.region && file), scale: job.scale };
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
