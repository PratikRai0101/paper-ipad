/**
 * Paper Scene Graph & Real DOM Artboard Manager
 * Plain HTML/CSS DOM is the source of truth, supporting:
 * - Responsive Flexbox & Component Artboards (Barley, PlantCard + Slots, Shaders, Sketch Pad)
 * - Design Tokens (CSS variables) & Undo/Redo snapshots
 * - Live MCP HTML artboard ingestion (Napkin-style plain .html files)
 */

import { buildDerivedScaleTokens, isDerivedTokenExpr, tokenSafetyProblem, validateTokenExpr } from './tokens-expr.js';
import { SHADER_CATALOG, shaderDefaults } from './shaders/gl-engine.js';
import { escapeHtml, isSafeSrcset, isSafeUrl } from './codegen.js';

/**
 * @typedef {{ group: string, name: string, cssVar: string, value: string, type: string, aliasOf?: string }} DesignToken
 */

/** @type {DesignToken[]} */
export const DEFAULT_TOKENS = [
  { group: 'Color', name: '--color-background', cssVar: '--color-background', value: '#FFFFFF', type: 'color' },
  { group: 'Color', name: '--color-surface', cssVar: '--color-surface', value: '#F7F7F6', type: 'color' },
  { group: 'Color', name: '--color-canvas', cssVar: '--color-canvas', value: '#EAE8E1', type: 'color' },
  { group: 'Color', name: '--color-foreground', cssVar: '--color-foreground', value: '#181818', type: 'color' },
  { group: 'Color', name: '--color-primary', cssVar: '--color-primary', value: '#679EEE', type: 'color' },
  { group: 'Color', name: '--color-component', cssVar: '--color-component', value: '#E052B4', type: 'color' },
  { group: 'Color', name: '--color-teal', cssVar: '--color-teal', value: '#68E5B3', type: 'color' },
  { group: 'Color', name: '--color-teal-deep', cssVar: '--color-teal-deep', value: '#268C64', type: 'color' },
  { group: 'Radius', name: '--radius-card', cssVar: '--radius-card', value: '18px', type: 'radius' },
  { group: 'Radius', name: '--radius-pill', cssVar: '--radius-pill', value: '999px', type: 'radius' },
  { group: 'Spacing', name: '--spacing-gap', cssVar: '--spacing-gap', value: '12px', type: 'spacing' },
  { group: 'Spacing', name: '--spacing-pad', cssVar: '--spacing-pad', value: '16px', type: 'spacing' }
];

let uidCounter = 100;
export function nextId(prefix = 'node') {
  uidCounter += 1;
  return `${prefix}-${uidCounter}`;
}

/** A layer's shader settings, with the shader's own defaults for whatever its attributes leave out */
export function shaderPropsOf(el) {
  const d = el.dataset;
  const { speed, intensity, scale } = shaderDefaults(d.shader);
  return {
    type: d.shader, angle: Number(d.shaderAngle || 132), tilt: Number(d.shaderTilt || 58) / 100, speed: Number(d.shaderSpeed ?? speed),
    intensity: Number(d.shaderIntensity ?? intensity), scale: Number(d.shaderScale ?? scale), tintHex: d.shaderTint || null
  };
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const idPrefix = `svg${[...crypto.getRandomValues(new Uint32Array(2))].map((n) => n.toString(36)).join('')}`;
let idCounter = 0;
const ID_LIST_ATTRS = new Set(['for', 'aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-owns', 'headers', 'list']);

/**
 * Gives every SVG id under `root` a fresh, collision-free name and rewrites the references to it, so gradients,
 * clips, masks, filters and <use> keep working while pasted ids can never shadow the app's own elements.
 * Each outer <svg> is its own scope, because separate exports often reuse ids such as "a" or "paint0_linear".
 * `htmlIds` also renames ids on HTML elements, or only those it returns true for when it is a function. Equal ones stay
 * equal, because a CSS #id rule styles all of them.
 */
/**
 * @param {Element | DocumentFragment} root
 * @param {boolean | ((id: string) => boolean)} [htmlIds]
 */
function remapSvgIds(root, htmlIds = false) {
  const elements = [root, ...root.querySelectorAll('*')].filter((el) => el instanceof Element);
  const isSvg = (el) => el.namespaceURI === SVG_NS;
  const scopes = new Map();
  const firstInDocument = new Map();
  const scopeOf = (el) => {
    let top = el;
    while (top !== root && top.parentElement?.closest('svg')) top = top.parentElement.closest('svg');
    if (!scopes.has(top)) scopes.set(top, new Map());
    return scopes.get(top);
  };
  for (const el of elements.filter(isSvg)) {
    const id = el.getAttribute('id');
    if (id == null) continue;
    const scope = scopeOf(el);
    idCounter += 1;
    const fresh = `${idPrefix}-${idCounter}`;
    if (!scope.has(id)) scope.set(id, fresh);
    if (!firstInDocument.has(id)) firstInDocument.set(id, fresh);
    el.setAttribute('id', fresh);
  }
  if (htmlIds) {
    for (const el of elements) {
      const id = !isSvg(el) && el.getAttribute?.('id');
      if (!id || (typeof htmlIds === 'function' && !htmlIds(id))) continue;
      if (!firstInDocument.has(id)) firstInDocument.set(id, `${idPrefix}-${idCounter += 1}`);
      el.setAttribute('id', firstInDocument.get(id));
    }
  }
  if (!firstInDocument.size) return;

  // HTML can point into an SVG too, e.g. style="clip-path:url(#clip)"
  for (const el of elements) {
    if (!el.attributes) continue; // The fragment itself
    const scope = scopeOf(el);
    const resolve = (id) => {
      const known = (key) => scope.get(key) ?? firstInDocument.get(key);
      if (known(id)) return known(id);
      try { return known(decodeURIComponent(id)); } catch { return undefined; }
    };
    const remapUrls = (css) => css.replace(/url\(\s*(["']?)#([^"')]+)\1\s*\)/gi, (match, _quote, id) => {
      const fresh = resolve(id.trim());
      return fresh ? `url(#${fresh})` : match;
    });
    if (el.localName === 'style') {
      // A #name is a selector, not a color, when a "{" comes before the next ";" or "}"
      const css = remapUrls(el.textContent)
        .replace(/#((?:[\w-]|[^\x00-\x7F])+)(?=[^{};]*\{)/g, (match, id) => (resolve(id) ? `#${resolve(id)}` : match));
      if (css !== el.textContent) el.textContent = css;
    }
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      let value = attr.value;
      if (name === 'id') continue;
      if (name === 'href' || name === 'xlink:href') {
        const target = value.trim();
        const fresh = target.startsWith('#') && resolve(target.slice(1));
        if (fresh) value = `#${fresh}`;
      } else if (ID_LIST_ATTRS.has(name)) {
        value = value.split(/\s+/).map((id) => resolve(id) ?? id).join(' ');
      } else if (/url\(/i.test(value)) {
        value = remapUrls(value);
      }
      if (value !== attr.value) attr.value = value;
    }
  }
}

/** Gives a copy of `source` its own ids. An id styled by a <style> outside the copy is kept, or the copy would lose that styling. */
export function remapCloneIds(clone, source) {
  const css = [...(source.closest('.canvas-world')?.querySelectorAll('style') || [])]
    .filter((style) => !source.contains(style)).map((style) => style.textContent).join('\n');
  const styled = new Set([...css.matchAll(/#((?:[\w-]|[^\x00-\x7F])+)(?=[^{};]*\{)/g)].map(([, id]) => id));
  remapSvgIds(clone, (id) => !styled.has(id));
}

const BLOCKED_TAGS = [
  'script,iframe,object,embed,applet,link,meta,base,form,animate,set,animateTransform,animateMotion,discard,foreignObject',
  // Parsed differently here than on the live page, so markup hidden in an attribute could turn into real elements there
  'noscript,noembed,noframes,xmp,plaintext,template,mglyph,malignmark'
].join(',');
const URL_ATTRS = new Set(['href', 'src', 'xlink:href', 'action', 'formaction', 'poster', 'background']);
// Saved designs can get their whole layout from a <style> block, and dropping it would be saved back over the file
const SAVED = { tags: BLOCKED_TAGS, attrs: new Set(['srcdoc', 'name']), htmlIds: true };
const UNTRUSTED = { tags: `style,${BLOCKED_TAGS}`, attrs: new Set(['srcdoc', 'name', 'id', 'data-node-id', 'data-shader-angle', 'data-shader-tilt']), htmlIds: false };

/** Strips scripts, SVG SMIL, embeds, event handlers, unsafe URL schemes and whatever else `policy` blocks. Returns null if the markup never settles. */
function cleanHtml(rawHtml, policy) {
  const tpl = document.createElement('template');
  let html = String(rawHtml || '');
  // Repeat until parsing the result gives the same result, so nothing can change meaning when it is inserted
  for (let pass = 0; ; pass += 1) {
    if (pass === 6) return null;
    tpl.innerHTML = html;
    tpl.content.querySelectorAll(policy.tags).forEach((el) => el.remove());
    const walker = document.createTreeWalker(tpl.content, NodeFilter.SHOW_ELEMENT);
    let node;
    while ((node = walker.nextNode())) {
      for (const attr of [...node.attributes]) {
        const name = attr.name.toLowerCase();
        const isSvgId = name === 'id' && node.namespaceURI === SVG_NS;
        if (name.startsWith('on') || (policy.attrs.has(name) && !isSvgId)) {
          node.removeAttribute(attr.name);
        } else if ((URL_ATTRS.has(name) && !isSafeUrl(attr.value)) || (name === 'srcset' && !isSafeSrcset(attr.value))) {
          node.removeAttribute(attr.name);
        }
      }
    }
    if (tpl.innerHTML === html) break;
    html = tpl.innerHTML;
  }
  remapSvgIds(tpl.content, policy.htmlIds);
  return tpl.innerHTML;
}

/** The entries of `styles` the browser would ignore, e.g. a unitless "gap" or a misspelled property. */
export function invalidStyles(styles) {
  return Object.entries(styles).filter(([key, value]) => !CSS.supports(cssProperty(key), cssValue(value)))
    .map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
}

export function applyStyles(el, styles) {
  for (const [key, value] of Object.entries(styles)) {
    if (value == null || value === '') el.style.removeProperty(cssProperty(key));
    else el.style.setProperty(cssProperty(key), cssValue(value));
  }
}

/** Accepts backgroundColor, background-color, webkitMaskImage, cssFloat and --custom-props. */
export function cssProperty(key) {
  if (key.startsWith('--')) return key;
  if (key === 'cssFloat') return 'float';
  return key.replace(/^(webkit|moz|ms)(?=[A-Z])/, '-$1').replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

/** Empty means "remove this style", which is valid for any property that exists. */
function cssValue(value) {
  return value == null || value === '' ? 'initial' : String(value).trim();
}

/**
 * Draws a comment pin from its thread. The thread lives in the project document; what is in the pin is only its picture.
 * Keeps an open card open and a half-written reply in place.
 */
export function renderCommentPin(pin, thread) {
  const num = escapeHtml(pin.dataset.commentPin);
  const wasClosed = pin.querySelector('.comment-card')?.classList.contains('hidden') ?? false;
  const draft = pin.querySelector('textarea')?.value || '';
  const resolved = thread?.status === 'resolved';
  pin.classList.toggle('resolved', resolved);
  pin.innerHTML = `
      <span class="comment-badge" data-toggle-comment="">${resolved ? '✓' : num}</span>
      <div class="comment-card${wasClosed ? ' hidden' : ''}">
        <div class="comment-card-head">
          <span>Comment #${num}</span>
          <span class="comment-head-actions">
            ${thread ? `<button class="comment-status" data-thread-status="${resolved ? 'resolved' : 'open'}" title="${resolved ? 'Reopen this thread' : 'Mark as resolved'}">${resolved ? 'Resolved' : 'Open'}</button>` : ''}
            <button class="p-mini-btn" data-close-comment="">×</button>
          </span>
        </div>
        <div class="comment-history">${(thread?.messages || []).map((msg) => `<div class="comment-entry${msg.text.startsWith('✓ ') ? ' mcp' : ''}"><small>${escapeHtml(msg.author)}</small>${escapeHtml(msg.text)}</div>`).join('')}</div>
        <textarea placeholder="${thread ? 'Reply...' : 'Write a comment, or a quick action like fluted glass, dark or tighter...'}"></textarea>
        <div class="comment-chips">
          <button type="button" data-chip="fluted glass">Fluted Glass</button>
          <button type="button" data-chip="dark card + rounded">Dark Card</button>
          <button type="button" data-chip="tighter">Tighter</button>
        </div>
        <div class="comment-card-actions">
          <button class="p-mini-btn" data-del-comment="" title="Delete pin" style="font-size:11px;width:auto;padding:0 6px;">Delete</button>
          <button class="p-mini-btn" data-save-comment="" style="font-size:11px;width:auto;padding:0 7px;">${thread ? 'Reply' : 'Save'}</button>
          <button class="comment-apply-btn" data-apply-comment="" title="Runs a built-in edit on this iPad. No agent is involved">Quick Action</button>
        </div>
      </div>
    `;
  if (draft) pin.querySelector('textarea').value = draft;
}

/** `var(--token)` replaced by the value it had */
export function detachToken(css, token) {
  return css.replace(new RegExp(`var\\(\\s*${token.cssVar}\\s*(?:,[^()]*)?\\)`, 'g'), () => token.value);
}

export function unmarkWorking(el) {
  el.classList.remove('mcp-working');
  if (!el.getAttribute('class')) el.removeAttribute('class');
}

export class PaperScene {
  constructor(worldEl, shaderEngine, onChange) {
    this.worldEl = worldEl;
    this.shaderEngine = shaderEngine;
    this.onChange = onChange;
    this.tokens = DEFAULT_TOKENS.map((t) => ({ ...t }));
    this.selectedEl = null;
    this.undoStack = [];
    this.redoStack = [];
    this.beforeSerialize = null; // Lets live gestures write their latest values into the DOM first
    this.viewCenter = null; // Where the user is looking, in canvas coordinates
    this.captureState = null; // What an undo step holds besides this page's HTML: tokens, components, comments, other pages
    this.restoreState = null;
    this.beforeHistoryStep = null; // Lets an unfinished gesture become its own undo step first
    this.applyTokenVars();
  }

  applyTokenVars() {
    const root = document.documentElement.style;
    for (const t of this.tokens) root.setProperty(t.cssVar, t.value);
  }

  /** Tokens belong to a project, so opening one without its own starts from the defaults instead of the last project's. */
  setTokens(tokens = []) {
    for (const t of this.tokens) document.documentElement.style.removeProperty(t.cssVar);
    this.tokens = (tokens.length ? tokens : DEFAULT_TOKENS).map((t) => ({ ...t }));
    this.applyTokenVars();
  }

  addToken(kind) {
    const presets = {
      color: { group: 'Color', name: `--color-accent-${this.tokens.length}`, value: '#81ACEC', type: 'color' },
      radius: { group: 'Radius', name: `--radius-${this.tokens.length}`, value: '12px', type: 'radius' },
      spacing: { group: 'Spacing', name: `--spacing-${this.tokens.length}`, value: '20px', type: 'spacing' },
      fontSize: { group: 'Typography', name: `--text-display`, value: '36px', type: 'fontSize' },
      letterSpacing: { group: 'Typography', name: `--tracking-tight`, value: '-0.03em', type: 'letterSpacing' }
    };
    const p = presets[kind] || presets.color;
    const taken = new Set(this.tokens.map((t) => t.cssVar));
    let name = p.name;
    for (let n = 2; taken.has(name); n += 1) name = `${p.name}-${n}`;
    this.snapshot();
    this.tokens.push({ ...p, name, cssVar: name });
    this.applyTokenVars();
    this.onChange('tokens');
  }

  /** Changes a token everywhere it is used. Returns false, changing nothing, when the value doesn't fit the token's type. */
  setTokenValue(cssVar, rawValue) {
    const token = this.tokens.find((t) => t.cssVar === cssVar);
    const value = String(rawValue ?? '').trim();
    const property = { color: 'color', radius: 'border-radius', spacing: 'padding', fontSize: 'font-size', letterSpacing: 'letter-spacing' }[token?.type];
    if (!property || !value || !CSS.supports(property, value)) return false;
    // The browser accepts anything alongside a var(), so look inside for unsafe parts and for mistakes it would only show as a blank
    if (tokenSafetyProblem(value) || this.#dependsOn(value, cssVar)) return false;
    if (isDerivedTokenExpr(value) && validateTokenExpr(token.type, value)) return false;
    if (token.value === value) return true;
    this.snapshot();
    token.value = value;
    delete token.aliasOf;
    const follow = (name, seen) => this.tokens.filter((t) => t.aliasOf === name && !seen.has(t)).forEach((t) => {
      t.value = value;
      follow(t.name, seen.add(t));
    });
    follow(token.name, new Set([token]));
    this.applyTokenVars();
    this.onChange('tokens');
    return true;
  }

  /** Whether a value uses a CSS variable, directly or through other tokens. A token that depends on itself has no value at all. */
  #dependsOn(value, cssVar, seen = new Set()) {
    return [...String(value).matchAll(/var\(\s*(--[\w-]+)/g)].some(([, name]) => {
      if (name === cssVar) return true;
      if (seen.has(name)) return false;
      seen.add(name);
      const next = this.tokens.find((t) => t.cssVar === name);
      return Boolean(next) && this.#dependsOn(next.value, cssVar, seen);
    });
  }

  /** Adds the shades of a color token right after it, skipping names already in use. Returns how many were added. */
  addTokenRamp(cssVar, baseHex) {
    const at = this.tokens.findIndex((t) => t.cssVar === cssVar);
    if (at < 0) return 0;
    const taken = new Set(this.tokens.flatMap((t) => [t.name.toLowerCase(), t.cssVar.toLowerCase()]));
    const shades = buildDerivedScaleTokens(this.tokens[at].cssVar, baseHex)
      .filter((t) => !taken.has(t.name.toLowerCase()))
      .map((t) => ({ ...t, group: this.tokens[at].group }));
    if (!shades.length) return 0;
    this.snapshot();
    this.tokens.splice(at + 1, 0, ...shades);
    this.applyTokenVars();
    this.onChange('tokens');
    return shades.length;
  }

  /** Renames a token. Its CSS variable stays, so layers already using it stay linked. False when the name is empty or taken. */
  renameToken(cssVar, rawName) {
    const token = this.tokens.find((t) => t.cssVar === cssVar);
    const raw = String(rawName ?? '').trim();
    if (!token || !raw) return false;
    const name = raw.startsWith('--') ? raw : `--${raw.replace(/^--+/, '')}`;
    if (!/^--[A-Za-z0-9_-]+$/.test(name)) return false;
    if (this.tokens.some((t) => t !== token && (t.name.toLowerCase() === name.toLowerCase() || t.cssVar.toLowerCase() === name.toLowerCase()))) return false;
    if (token.name === name) return true;
    this.snapshot();
    for (const t of this.tokens) if (t.aliasOf === token.name) t.aliasOf = name;
    token.name = name;
    this.onChange('tokens');
    return true;
  }

  /** Puts a changed token list in place. Layers that used a removed token keep the value it had. */
  replaceTokens(tokens) {
    const kept = new Set(tokens.map((t) => t.cssVar));
    const removed = this.tokens.filter((t) => !kept.has(t.cssVar));
    for (const t of removed) {
      document.documentElement.style.removeProperty(t.cssVar);
      this.worldEl.querySelectorAll(`[style*="${t.cssVar}"]`).forEach((el) => {
        el.style.cssText = detachToken(el.style.cssText, t);
      });
    }
    this.tokens = tokens.map((t) => ({ ...t }));
    this.applyTokenVars();
    return removed;
  }

  clearHistory() {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }

  /** Advances uidCounter past all existing [data-node-id] suffixes so reload/restore NEVER creates duplicate IDs! */
  syncUidCounter(otherPages = []) {
    let maxSeen = uidCounter;
    for (const html of otherPages) {
      for (const m of String(html).matchAll(/data-node-id="[^"]*-(\d{1,9})"/g)) maxSeen = Math.max(maxSeen, Number(m[1]));
    }
    this.worldEl.querySelectorAll('[data-node-id]').forEach((el) => {
      const m = String(el.dataset.nodeId || '').match(/-(\d+)$/);
      if (m) {
        const n = Number(m[1]);
        if (Number.isFinite(n) && n > maxSeen) maxSeen = n;
      }
    });
    uidCounter = maxSeen + 1;
  }

  /** The canvas as HTML, including the current values of any gesture still in progress */
  serialize() {
    this.beforeSerialize?.();
    return this.#html();
  }

  /** The "agent is working here" outline is live status, not part of the design */
  #html() {
    const working = [...this.worldEl.querySelectorAll('.mcp-working')];
    working.forEach((el) => unmarkWorking(el));
    const html = this.worldEl.innerHTML;
    working.forEach((el) => el.classList.add('mcp-working'));
    return html;
  }

  #historyStep(html) {
    return { html, state: this.captureState?.() };
  }

  snapshot() {
    this.pushStep(this.makeStep());
  }

  /** The canvas as it is now, to push as an undo step once an edit is known to have worked */
  makeStep() {
    return this.#historyStep(this.serialize());
  }

  pushStep(step) {
    this.undoStack.push(step);
    if (this.undoStack.length > 40) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  /** Puts the canvas back after an edit that failed partway, without adding history */
  revertTo(step) {
    if (this.#html() === step.html) this.restoreState?.(step.state);
    else this.#loadHistoryStep(step);
  }

  /** Swaps the canvas for a history step, keeping the same layer selected when it still exists */
  #loadHistoryStep({ html, state }) {
    const selectedId = this.selectedEl?.dataset.nodeId;
    if (state) this.restoreState?.(state);
    this.worldEl.innerHTML = html;
    this.rehydrateCanvases();
    this.select((selectedId && this.worldEl.querySelector(`[data-node-id="${CSS.escape(selectedId)}"]`)) || this.worldEl.querySelector('.paper-artboard'));
  }

  undo() {
    this.beforeHistoryStep?.();
    if (!this.undoStack.length) return false;
    this.redoStack.push(this.#historyStep(this.#html()));
    this.#loadHistoryStep(this.undoStack.pop());
    this.onChange('undo');
    return true;
  }

  redo() {
    if (!this.redoStack.length) return false;
    this.beforeHistoryStep?.({ discard: true }); // Committing a new step here would wipe the redo stack
    this.undoStack.push(this.#historyStep(this.#html()));
    this.#loadHistoryStep(this.redoStack.pop());
    this.onChange('redo');
    return true;
  }

  seedWorkspace(preset = 'barley') {
    this.worldEl.innerHTML = '';
    this.shaderEngine.pruneDisconnected(); // Only a few canvases get their own WebGL context, so free the old page's first

    // 1. Barley Editorial Landing Artboard (Exact homage to barley-layout.png)
    const barley = this.buildArtboard({
      id: 'ab-barley',
      name: 'Barley',
      x: 46,
      y: 54,
      w: 440,
      bg: '#EAE8E1',
      radius: 0,
      padX: 20,
      padY: 18,
      gap: 14,
      innerHTML: `
        <nav class="barley-nav" data-node-id="barley-nav" data-label="Nav Row" style="display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:11px;color:#44423C;">
          <div data-node-id="barley-links" data-label="Links" style="display:flex;gap:14px;">
            <span data-node-id="nav-pricing" data-label="Pricing">Pricing</span>
            <span data-node-id="nav-about" data-label="About">About</span>
            <span data-node-id="nav-docs" data-label="Docs">Docs</span>
          </div>
          <strong data-node-id="barley-logo" data-label="Barley" style="font-family:var(--font-serif);font-size:14px;color:#181816;">Barley</strong>
          <div data-node-id="barley-auth" data-label="Actions" style="display:flex;align-items:center;gap:10px;">
            <span data-node-id="nav-login" data-label="Log in">Log in</span>
            <span data-node-id="nav-cta" data-label="Get started" style="padding:5px 12px;border-radius:999px;background:#1C1C1A;color:#F4F3EE;font-weight:600;font-size:10.5px;">Get started</span>
          </div>
        </nav>

        <section data-node-id="barley-hero" data-label="Hero" style="display:flex;flex-direction:column;align-items:center;text-align:center;gap:10px;padding:18px 16px;border-radius:10px;">
          <span data-node-id="hero-eyebrow" data-label="Announcement" style="font-size:10.5px;padding:3px 10px;border-radius:999px;border:1px solid rgba(0,0,0,0.12);background:rgba(255,255,255,0.55);color:#363530;">Introducing Barley Agents · Learn more ›</span>
          <h1 class="barley-h1" data-node-id="hero-title" data-label="Heading" style="font-family:var(--font-serif);font-size:32px;font-weight:400;letter-spacing:-0.025em;line-height:1.06;color:#161614;">Writing that feels like thinking.</h1>
          <p data-node-id="hero-sub" data-label="Subtitle" style="font-size:12px;color:#525049;max-width:320px;line-height:1.45;">A non-linear writing tool where AI is your personal editor. Explore ideas with branches and refine prose.</p>
          <div class="barley-cta-row" data-node-id="hero-cta-row" data-label="CTA Row" style="display:flex;align-items:center;gap:10px;margin-top:4px;">
            <button data-node-id="hero-primary-btn" data-label="Start free trial" style="border:none;padding:8px 16px;border-radius:999px;background:#1C1C1A;color:#F4F3EE;font-size:11.5px;font-weight:600;cursor:pointer;">Start free trial</button>
            <button data-node-id="hero-sec-btn" data-label="See how it works" style="border:1px solid rgba(0,0,0,0.18);padding:8px 14px;border-radius:999px;background:transparent;color:#1C1C1A;font-size:11.5px;font-weight:500;cursor:pointer;">See how it works →</button>
          </div>
        </section>

        <div class="barley-cols" data-node-id="barley-sheet" data-label="Editor Preview" style="display:grid;grid-template-columns:1fr 1.2fr 0.85fr;gap:12px;padding:14px 16px;border-radius:10px;background:linear-gradient(180deg,#FBFBF8 0%,#F2F0E8 100%);border:1px solid rgba(0,0,0,0.08);font-size:10px;color:#5E5C54;line-height:1.45;">
          <div data-node-id="sheet-col-1" data-label="Essay" style="display:flex;flex-direction:column;gap:4px;">
            <strong style="color:#1C1C1A;font-size:10.5px;">Keep your identity small</strong>
            <span>Real HTML, CSS Flexbox &amp; typography rendered natively on the canvas with zero translation loss.</span>
          </div>
          <div data-node-id="sheet-col-2" data-label="Draft" style="display:flex;flex-direction:column;gap:4px;">
            <strong style="color:#1C1C1A;font-size:10.5px;">Draft</strong>
            <span>Hover Apple Pencil 2 between 2–12mm to fade in Flexbox gaps and padding before glass contact.</span>
          </div>
          <div data-node-id="sheet-col-3" data-label="Outline" style="display:flex;flex-direction:column;gap:3px;">
            <strong style="color:#1C1C1A;font-size:10.5px;">Outline</strong>
            <span>• DOM Parity<br/>• 120Hz Metal<br/>• Paper MCP</span>
          </div>
        </div>
      `
    });

    // 2. PlantCard Component (1:1 homage to paper-ui-props.png & components-slots.png!)
    const plant = this.buildArtboard({
      id: 'ab-plant-card',
      name: 'PlantCard',
      isComponent: true,
      x: 522,
      y: 54,
      w: 224,
      bg: '#FFFFFF',
      radius: 20,
      padX: 14,
      padY: 14,
      gap: 10,
      innerHTML: `
        <div data-node-id="plant-media" data-label="Image" style="height:122px;border-radius:12px;overflow:hidden;background:#F4F2E9;position:relative;">
          <canvas data-botanical="true" width="280" height="170" style="width:100%;height:100%;display:block;"></canvas>
        </div>
        <h2 data-node-id="plant-title" data-label="Tomato" data-prop-bind="name" style="font-size:22px;font-weight:700;letter-spacing:-0.03em;line-height:1.05;color:#1A1C16;">Tomato</h2>
        <span data-node-id="plant-latin" data-label="Latin Pill" data-prop-bind="latin" style="align-self:flex-start;padding:4px 10px;border-radius:999px;background:#E8EFE6;color:#253625;font-size:11px;font-weight:500;">Solanum lycopersicum</span>
        <div data-node-id="plant-footer" data-label="footer" data-slot="true" style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:4px;">
          <span data-node-id="plant-loc" data-label="Location" style="font-size:11.5px;color:#42443E;display:inline-flex;align-items:center;gap:4px;">⌖ London</span>
          <button data-node-id="plant-more" data-label="More Button" style="border:none;padding:6px 13px;border-radius:999px;background:#1D2E22;color:#F4F4EE;font-size:11px;font-weight:600;cursor:pointer;">More ›</button>
        </div>
      `
    });

    // 3. Paper Shaders · WebGL2 Artboard (Fluted Glass + Liquid Metal + Mesh + Dither)
    const shaders = this.buildArtboard({
      id: 'ab-shaders',
      name: 'Shaders · WebGL2',
      x: 782,
      y: 54,
      w: 256,
      bg: '#161618',
      radius: 18,
      padX: 12,
      padY: 12,
      gap: 10,
      innerHTML: `
        <div data-node-id="shader-fluted-wrap" data-label="FlutedGlass" data-shader="fluted-glass" data-shader-angle="132" data-shader-tilt="58" style="position:relative;height:152px;border-radius:11px;overflow:hidden;background:#111;">
          <canvas class="paper-gl-canvas" style="width:100%;height:100%;display:block;"></canvas>
          <span data-shader-chip="true" style="position:absolute;top:8px;left:8px;padding:3px 7px;border-radius:5px;background:rgba(16,16,18,0.72);color:#EFEFE4;font-family:var(--font-mono);font-size:9.5px;pointer-events:none;">fluted-glass · 132°</span>
        </div>
        <div data-node-id="shader-meta" data-label="Shader Row" style="display:flex;align-items:center;justify-content:space-between;gap:8px;color:#EFEFE4;font-size:11.5px;">
          <strong>Optical Ribs</strong>
          <span style="font-family:var(--font-mono);font-size:10px;color:#9A9AA0;">WebGL2 · 0 deps</span>
        </div>
        <div data-node-id="shader-pair" data-label="Mini Shaders" style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          <div data-node-id="shader-metal-wrap" data-label="LiquidMetal" data-shader="liquid-metal" data-shader-angle="42" data-shader-tilt="64" style="position:relative;height:78px;border-radius:9px;overflow:hidden;">
            <canvas class="paper-gl-canvas" style="width:100%;height:100%;display:block;"></canvas>
            <span data-shader-chip="true" style="position:absolute;bottom:5px;left:6px;padding:2px 5px;border-radius:4px;background:rgba(16,16,18,0.72);color:#EFEFE4;font-family:var(--font-mono);font-size:8.5px;pointer-events:none;">liquid-metal</span>
          </div>
          <div data-node-id="shader-mesh-wrap" data-label="MeshGradient" data-shader="mesh-gradient" data-shader-angle="110" data-shader-tilt="48" style="position:relative;height:78px;border-radius:9px;overflow:hidden;">
            <canvas class="paper-gl-canvas" style="width:100%;height:100%;display:block;"></canvas>
            <span data-shader-chip="true" style="position:absolute;bottom:5px;left:6px;padding:2px 5px;border-radius:4px;background:rgba(16,16,18,0.72);color:#EFEFE4;font-family:var(--font-mono);font-size:8.5px;pointer-events:none;">mesh-p3</span>
          </div>
        </div>
      `
    });

    this.worldEl.append(barley, plant, shaders);
    this.#hydrateCanvases();

    if (preset === 'sunlight') this.select(plant);
    else if (preset === 'shaders') this.select(shaders.querySelector('[data-shader="fluted-glass"]'));
    else this.select(barley.querySelector('[data-node-id="barley-hero"]'));
  }

  /** Page 2: every shader in the catalog, live */
  seedShaderKitPage() {
    this.worldEl.innerHTML = '';
    this.shaderEngine.pruneDisconnected();
    this.worldEl.append(...SHADER_CATALOG.map((sh, idx) => this.#shaderTile(sh, idx)));
    this.#hydrateCanvases();
    this.select(this.worldEl.querySelector('[data-shader="fluted-glass"]'));
  }

  /** The Shader Kit page as HTML, for reading or editing it before anyone has opened it */
  shaderKitHtml() {
    const tmp = document.createElement('div');
    tmp.append(...SHADER_CATALOG.map((sh, idx) => this.#shaderTile(sh, idx)));
    return tmp.innerHTML;
  }

  /** Adds one shader's tile below everything else, e.g. to a Shader Kit saved before that shader existed */
  addShaderTile(shaderId) {
    const sh = SHADER_CATALOG.find((entry) => entry.id === shaderId);
    if (!sh) return null;
    this.snapshot();
    const tile = this.#shaderTile(sh, 0);
    const added = this.worldEl.querySelectorAll('[data-node-id^="kit-added-"]').length;
    const bottom = Math.max(0, ...[...this.worldEl.querySelectorAll('.paper-artboard:not([data-node-id^="kit-added-"])')]
      .map((ab) => (parseFloat(ab.style.top) || 0) + ab.offsetHeight));
    tile.dataset.nodeId = `kit-added-${sh.id}`;
    tile.style.left = `${42 + (added % 4) * 246}px`;
    tile.style.top = `${Math.round(bottom + 40 + Math.floor(added / 4) * 244)}px`;
    this.worldEl.appendChild(tile);
    this.#hydrateCanvases();
    this.onChange('insert');
    return tile;
  }

  #shaderTile(sh, idx) {
    const { angle, tilt } = sh.defaults;
    const pct = Math.round(tilt * 100);
    const name = sh.componentName;
    return this.buildArtboard({
      id: `kit-${sh.id}`,
      name,
      x: 42 + (idx % 4) * 246,
      y: 52 + Math.floor(idx / 4) * 244,
      w: 222,
      bg: '#161618',
      radius: 16,
      padX: 10,
      padY: 10,
      gap: 8,
      innerHTML: `
          <div data-node-id="kit-sh-${sh.id}" data-label="${name}" data-shader="${sh.id}" data-shader-angle="${angle}" data-shader-tilt="${pct}" style="position:relative;height:148px;border-radius:10px;overflow:hidden;background:#111;">
            <canvas class="paper-gl-canvas" style="width:100%;height:100%;display:block;"></canvas>
            <span data-shader-chip="true" style="position:absolute;top:7px;left:7px;padding:2.5px 6px;border-radius:5px;background:rgba(16,16,18,0.72);color:#EFEFE4;font-family:var(--font-mono);font-size:9px;pointer-events:none;">${sh.id} · ${angle}°</span>
          </div>
          <div data-node-id="kit-meta-${sh.id}" data-label="Caption" style="display:flex;justify-content:space-between;align-items:center;color:#EFEFE4;font-size:10.5px;">
            <strong>${name}</strong>
            <span style="color:#9A9AA0;font-size:9.5px;">${sh.desc}</span>
          </div>
        `
    });
  }

  /**
   * An empty artboard element, not yet on the canvas
   * @param {{ id?: string, name: string, isComponent?: boolean, x: number, y: number, w: number, bg: string, radius?: number, padX?: number, padY?: number, gap?: number, innerHTML?: string }} options
   */
  buildArtboard({ id, name, isComponent = false, x, y, w, bg, radius = 0, padX = 16, padY = 16, gap = 12, innerHTML = '' }) {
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

  /** Top left for something about `w` × `h` in the middle of the view, stepped aside from anything already exactly there */
  #spotInView(w, h) {
    const center = this.viewCenter?.() || { x: 300, y: 240 };
    let x = Math.round(center.x - w / 2);
    let y = Math.round(center.y - h / 2);
    const taken = new Set([...this.worldEl.children].map((el) => `${parseFloat(el.style.left)},${parseFloat(el.style.top)}`));
    while (taken.has(`${x},${y}`)) { x += 24; y += 24; }
    return { x, y };
  }

  insertComponent(kind) {
    this.snapshot();
    const { x, y } = this.#spotInView(240, 160);
    let node;
    if (kind === 'plant-card') {
      node = this.buildArtboard({
        name: 'PlantCard', isComponent: true, x, y, w: 224, bg: '#FFFFFF', radius: 20, padX: 14, padY: 14, gap: 10,
        innerHTML: `
          <div data-node-id="${nextId('media')}" data-label="Image" style="height:104px;border-radius:12px;overflow:hidden;background:#F4F2E9;">
            <canvas data-botanical="true" width="280" height="170" style="width:100%;height:100%;display:block;"></canvas>
          </div>
          <h2 data-node-id="${nextId('h')}" data-label="Title" data-prop-bind="name" style="font-size:20px;font-weight:700;letter-spacing:-0.03em;color:#1A1C16;">Garlic</h2>
          <span data-node-id="${nextId('lat')}" data-label="Latin Pill" data-prop-bind="latin" style="align-self:flex-start;padding:4px 10px;border-radius:999px;background:#EAEAF6;color:#2E2B48;font-size:11px;font-weight:500;">Allium sativum</span>
        `
      });
    } else if (kind === 'shader-tile') {
      node = this.buildArtboard({
        name: 'FlutedShader', x, y, w: 240, bg: '#161618', radius: 16, padX: 12, padY: 12, gap: 8,
        innerHTML: `
          <div data-node-id="${nextId('sh')}" data-label="FlutedGlass" data-shader="fluted-glass" data-shader-angle="132" data-shader-tilt="58" style="height:150px;border-radius:10px;overflow:hidden;">
            <canvas class="paper-gl-canvas" style="width:100%;height:100%;display:block;"></canvas>
          </div>
          <span style="color:#EFEFE4;font-family:var(--font-mono);font-size:10px;">FlutedGlass · WebGL2</span>
        `
      });
    } else if (kind === 'button-pill') {
      node = this.buildArtboard({
        name: 'Button', isComponent: true, x, y, w: 180, bg: '#1D2E22', radius: 999, padX: 18, padY: 10, gap: 6,
        innerHTML: `<span data-node-id="${nextId('lbl')}" data-label="Label" style="color:#F4F4EE;font-size:13px;font-weight:600;text-align:center;">Add to garden</span>`
      });
    } else {
      node = this.buildArtboard({
        name: 'FlexRow', x, y, w: 280, bg: '#FFFFFF', radius: 14, padX: 14, padY: 14, gap: 10,
        innerHTML: `
          <div data-node-id="${nextId('row')}" data-label="Row" style="display:flex;gap:10px;">
            <div data-node-id="${nextId('c')}" data-label="Col A" style="flex:1;height:68px;border-radius:9px;background:#F5F5F2;border:1px solid #E3E3E0;padding:10px;font-size:11px;color:#444;">Flex 1</div>
            <div data-node-id="${nextId('c')}" data-label="Col B" style="flex:1;height:68px;border-radius:9px;background:#F5F5F2;border:1px solid #E3E3E0;padding:10px;font-size:11px;color:#444;">Flex 2</div>
          </div>
        `
      });
    }
    this.worldEl.appendChild(node);
    this.#hydrateCanvases();
    this.select(node);
    this.onChange('insert');
    return node;
  }

  /** For agent and pasted HTML: also drops <style> blocks, ids and shader attributes that only the app may set. SVG ids are renamed, not dropped. */
  sanitizeHtml(rawHtml) {
    return cleanHtml(rawHtml, UNTRUSTED) ?? '';
  }

  /** For project files, which can come from anywhere through Apple Files. Keeps <style> blocks, node ids and shader settings, and renames ids. Null = unusable. */
  sanitizeSavedHtml(savedHtml) {
    return cleanHtml(savedHtml, SAVED);
  }

  /** Napkin-inspired MCP live HTML artboard ingestion (sanitized) */
  upsertHtmlArtboard(id, name, htmlString, { skipSnapshot = false, trusted = false } = {}) {
    if (!skipSnapshot) this.snapshot();
    const safeSelectorId = CSS.escape(String(id));
    let ab = this.worldEl.querySelector(`[data-node-id="${safeSelectorId}"]`);
    if (!ab) {
      const count = this.worldEl.querySelectorAll('.paper-artboard').length;
      ab = this.buildArtboard({
        id, name: name || 'MCP Artboard',
        x: 60 + (count % 3) * 320, y: 450, w: 340, bg: '#FFFFFF', radius: 16, padX: 16, padY: 16, gap: 10
      });
      this.worldEl.appendChild(ab);
    }
    const labelEl = ab.querySelector(':scope > .ab-label');
    if (name) {
      ab.dataset.label = name;
      if (labelEl) labelEl.textContent = ab.dataset.component === 'true' ? `◇ ${name}` : name;
    }
    // The shader is the artboard's fill, not its content, so it stays
    const shaderCanvas = ab.dataset.shader ? ab.querySelector(':scope > canvas.paper-gl-canvas') : null;
    ab.replaceChildren(...[shaderCanvas, labelEl].filter(Boolean));
    const wrap = document.createElement('div');
    wrap.dataset.nodeId = `${id}-body`;
    wrap.dataset.label = 'MCP Content';
    wrap.style.display = 'flex';
    wrap.style.flexDirection = 'column';
    wrap.style.gap = '10px';
    if (shaderCanvas) { wrap.style.position = 'relative'; wrap.style.zIndex = '1'; }
    wrap.innerHTML = trusted ? htmlString : this.sanitizeHtml(htmlString);
    ab.appendChild(wrap);
    this.#hydrateCanvases();
    this.select(ab);
    this.onChange('mcp-upsert');
    return ab;
  }

  applyShaderToNode(el, shaderType, angle = 132, tilt = 58, skipSnapshot = false) {
    if (!el) return;
    if (!skipSnapshot) this.snapshot();
    let canvas = el.querySelector(':scope > canvas.paper-gl-canvas');
    if (shaderType === 'none') {
      if (canvas) {
        this.shaderEngine.unregister(canvas);
        canvas.remove();
      }
      delete el.dataset.shader;
      delete el.dataset.shaderAngle;
      delete el.dataset.shaderTilt;
      this.onChange('shader');
      return;
    }
    el.dataset.shader = shaderType;
    el.dataset.shaderAngle = String(Math.round(angle));
    el.dataset.shaderTilt = String(Math.round(tilt));
    if (!canvas) {
      if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
      el.style.overflow = 'hidden';
      canvas = document.createElement('canvas');
      canvas.className = 'paper-gl-canvas';
      canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;z-index:0;pointer-events:none;';
      el.prepend(canvas);
      for (const ch of el.children) {
        if (ch !== canvas && !ch.classList.contains('ab-label')) {
          if (getComputedStyle(ch).position === 'static') ch.style.position = 'relative';
          ch.style.zIndex = '1';
        }
      }
    }
    this.shaderEngine.register(canvas, {
      type: shaderType,
      angle,
      tilt: tilt / 100,
      intensity: el.dataset.shaderIntensity != null ? Number(el.dataset.shaderIntensity) : shaderDefaults(shaderType).intensity
    });
    this.onChange('shader');
  }

  select(el) {
    this.selectedEl = el && el.isConnected ? el : null;
    this.onChange('select');
  }

  createArtboardAt(x, y, w = 320, h = 240, name = 'Artboard') {
    this.snapshot();
    const count = this.worldEl.querySelectorAll('.paper-artboard').length + 1;
    const ab = this.buildArtboard({
      name: `${name} ${count}`,
      x: Math.round(x),
      y: Math.round(y),
      w: Math.max(160, Math.round(w)),
      bg: '#FFFFFF',
      radius: 14,
      padX: 16,
      padY: 16,
      gap: 10,
      innerHTML: `
        <h3 data-node-id="${nextId('txt')}" data-label="Heading" style="font-size:18px;font-weight:600;letter-spacing:-0.02em;color:#181818;">New Artboard</h3>
        <p data-node-id="${nextId('txt')}" data-label="Description" style="font-size:12px;color:#666;line-height:1.45;">Double-tap any text to edit inline, or drag corners to resize.</p>
      `
    });
    if (h >= 120) ab.style.minHeight = `${Math.round(h)}px`;
    this.worldEl.appendChild(ab);
    this.select(ab);
    this.onChange('create-artboard');
    return ab;
  }

  createFrameAt(x, y, w = 180, h = 100, parentArtboard = null) {
    if (parentArtboard && parentArtboard.classList.contains('paper-artboard')) {
      this.snapshot();
      const frame = document.createElement('div');
      frame.dataset.nodeId = nextId('frame');
      frame.dataset.label = 'Flex Frame';
      frame.style.cssText = `display:flex;flex-direction:row;align-items:center;gap:10px;padding:12px;min-height:${Math.max(56, Math.round(h))}px;border-radius:10px;background:#F5F5F2;border:1px solid #E3E3E0;`;
      frame.innerHTML = `<span data-node-id="${nextId('txt')}" data-label="Label" style="font-size:12px;color:#444;">Flex Frame</span>`;
      parentArtboard.appendChild(frame);
      this.select(frame);
      this.onChange('create-frame');
      return frame;
    }
    return this.createArtboardAt(x, y, w, h, 'Frame');
  }

  createTextAt(x, y, parentEl = null) {
    this.snapshot();
    const span = document.createElement('p');
    span.dataset.nodeId = nextId('text');
    span.dataset.label = 'Text';
    span.textContent = 'Type something...';
    if (parentEl && parentEl.closest('.paper-artboard')) {
      const host = parentEl.closest('.paper-artboard');
      span.style.cssText = 'font-size:15px;font-weight:500;color:#181818;line-height:1.4;';
      host.appendChild(span);
    } else {
      const ab = this.buildArtboard({
        name: 'Text Frame', x: Math.round(x), y: Math.round(y), w: 220, bg: 'transparent', radius: 6, padX: 8, padY: 6, gap: 4
      });
      ab.style.boxShadow = 'none';
      span.style.cssText = 'font-size:20px;font-weight:600;letter-spacing:-0.02em;color:var(--c-ink);';
      ab.appendChild(span);
      this.worldEl.appendChild(ab);
    }
    this.select(span);
    this.onChange('create-text');
    return span;
  }

  duplicateSelected() {
    const sel = this.selectedEl;
    if (!sel || !sel.isConnected) return null;
    this.snapshot();
    const clone = sel.cloneNode(true);
    [clone, ...clone.querySelectorAll('.mcp-working')].forEach(unmarkWorking);
    const reassign = (node) => {
      if (node.dataset?.nodeId) node.dataset.nodeId = nextId('dup');
      for (const ch of node.children) reassign(ch);
    };
    reassign(clone);
    remapCloneIds(clone, sel);

    if (clone.classList.contains('paper-artboard')) {
      const left = (parseFloat(sel.style.left) || 0) + 28;
      const top = (parseFloat(sel.style.top) || 0) + 28;
      clone.style.left = `${Math.round(left)}px`;
      clone.style.top = `${Math.round(top)}px`;
      const lbl = clone.querySelector(':scope > .ab-label');
      if (lbl) lbl.textContent = `${sel.dataset.label || 'Frame'} Copy`;
      clone.dataset.label = `${sel.dataset.label || 'Frame'} Copy`;
      this.worldEl.appendChild(clone);
    } else if (sel.parentElement) {
      sel.parentElement.insertBefore(clone, sel.nextSibling);
    }
    this.#hydrateCanvases();
    this.select(clone);
    this.onChange('duplicate');
    return clone;
  }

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
  reorderSelected(direction) {
    const sel = this.selectedEl;
    if (!sel || !sel.parentElement) return false;
    const parent = sel.parentElement;
    const siblings = [...parent.children].filter((c) => !c.classList.contains('ab-label') && c.tagName !== 'CANVAS');
    const idx = siblings.indexOf(sel);
    if (idx < 0) return false;

    if (direction === 'up' && idx > 0) {
      this.snapshot();
      parent.insertBefore(sel, siblings[idx - 1]);
      this.onChange('reorder');
      return true;
    }
    if (direction === 'down' && idx < siblings.length - 1) {
      this.snapshot();
      parent.insertBefore(siblings[idx + 1], sel);
      this.onChange('reorder');
      return true;
    }
    return false;
  }

  addCommentPin(worldX, worldY, targetNode) {
    this.snapshot();
    let maxNum = 0;
    this.worldEl.querySelectorAll('.comment-pin').forEach((p) => {
      maxNum = Math.max(maxNum, Number(p.dataset.commentPin) || 0);
    });
    const num = maxNum + 1;
    const pin = document.createElement('div');
    pin.className = 'comment-pin';
    pin.dataset.commentPin = String(num);
    pin.dataset.targetNodeId = targetNode?.dataset?.nodeId || '';
    pin.dataset.tip = `Comment #${num}`;
    pin.style.left = `${Math.round(worldX)}px`;
    pin.style.top = `${Math.round(worldY)}px`;
    renderCommentPin(pin, null);
    this.worldEl.appendChild(pin);
    pin.querySelector('textarea')?.focus();
    this.onChange('comment');
    return pin;
  }

  getNodeTree() {
    const walk = (el, depth = 0) => {
      const out = [];
      for (const child of el.children) {
        if (child.classList.contains('ab-label') || child.classList.contains('comment-pin') || child.tagName === 'CANVAS' || child.tagName === 'BR') continue;
        if (!child.dataset.label && !child.classList.contains('paper-artboard') && child.children.length === 0) continue;
        if (!child.dataset.nodeId) child.dataset.nodeId = nextId(child.tagName.toLowerCase());
        const cs = getComputedStyle(child);
        out.push({
          el: child,
          id: child.dataset.nodeId,
          label: child.dataset.label || child.tagName.toLowerCase(),
          depth,
          isArtboard: child.classList.contains('paper-artboard'),
          isComponent: child.dataset.component === 'true',
          isSlot: child.dataset.slot === 'true',
          isShader: Boolean(child.dataset.shader),
          isFlexRow: cs.display === 'flex' && cs.flexDirection === 'row',
          isFlexCol: cs.display === 'flex' && cs.flexDirection === 'column',
          isText: ['H1', 'H2', 'H3', 'P', 'SPAN', 'STRONG', 'BUTTON'].includes(child.tagName)
        });
        out.push(...walk(child, depth + 1));
      }
      return out;
    };
    return walk(this.worldEl, 0);
  }

  rehydrateCanvases() {
    this.shaderEngine.pruneDisconnected();
    this.#hydrateCanvases();
    this.syncUidCounter();
  }

  insertImageDataURL(dataURL) {
    if (!isSafeUrl(dataURL)) return null;
    this.snapshot();
    const hostAb = this.selectedEl?.closest('.paper-artboard');
    const imgWrap = document.createElement('div');
    imgWrap.dataset.nodeId = nextId('img');
    imgWrap.dataset.label = 'Photo';
    imgWrap.style.cssText = 'border-radius:10px;overflow:hidden;background:#F2F2EE;';
    const img = document.createElement('img');
    img.src = dataURL;
    img.alt = 'Imported photo';
    img.style.cssText = 'width:100%;height:180px;object-fit:cover;display:block;';
    imgWrap.appendChild(img);

    if (hostAb) {
      hostAb.appendChild(imgWrap);
      this.select(imgWrap);
    } else {
      const ab = this.buildArtboard({
        name: 'Photo Frame', ...this.#spotInView(280, 200), w: 280, bg: '#FFFFFF', radius: 14, padX: 10, padY: 10, gap: 8
      });
      ab.appendChild(imgWrap);
      this.worldEl.appendChild(ab);
      this.select(ab);
    }
    this.onChange('insert-image');
    return imgWrap;
  }

  pasteClipboardText(rawText) {
    const text = (rawText || '').trim();
    if (!text) return null;
    if (/^(<\?xml[\s\S]*?\?>\s*|<!--[\s\S]*?-->\s*|<!doctype svg[^>]*>\s*)*<svg[\s>][\s\S]*<\/svg>$/i.test(text)) {
      this.snapshot();
      const wrap = document.createElement('div');
      wrap.dataset.nodeId = nextId('svg');
      wrap.dataset.label = 'Pasted SVG';
      wrap.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;padding:8px;';
      wrap.innerHTML = this.sanitizeHtml(text);
      const host = this.selectedEl?.closest('.paper-artboard');
      if (host) host.appendChild(wrap);
      else {
        const ab = this.buildArtboard({ name: 'SVG Artboard', ...this.#spotInView(240, 160), w: 240, bg: '#FFFFFF', radius: 14, padX: 16, padY: 16, gap: 8 });
        ab.appendChild(wrap);
        this.worldEl.appendChild(ab);
      }
      this.select(wrap);
      this.onChange('paste-svg');
      return wrap;
    }
    if (/<[a-z][\s\S]*>/i.test(text)) {
      return this.upsertHtmlArtboard(nextId('pasted'), 'Pasted HTML', text);
    }
    const spot = this.#spotInView(240, 60);
    const created = this.createTextAt(spot.x, spot.y, this.selectedEl);
    created.textContent = text;
    if (text.includes('\n')) created.style.whiteSpace = 'pre-wrap';
    this.onChange('paste-text');
    return created;
  }

  groupArtboardsIntoFlex(elements, direction = 'row') {
    const valid = elements.filter((el) => el && el.isConnected && el.classList.contains('paper-artboard'));
    if (valid.length < 2) return null;
    this.snapshot();
    let minX = Infinity, minY = Infinity;
    for (const el of valid) {
      minX = Math.min(minX, parseFloat(el.style.left) || 0);
      minY = Math.min(minY, parseFloat(el.style.top) || 0);
    }
    const group = document.createElement('article');
    group.className = 'paper-artboard';
    group.dataset.nodeId = nextId('flex-group');
    group.dataset.label = direction === 'row' ? 'Flex Row Group' : 'Flex Column Group';
    group.style.cssText = `left:${Math.round(minX)}px;top:${Math.round(minY)}px;background:#FFFFFF;border-radius:16px;padding:16px;display:flex;flex-direction:${direction};gap:16px;align-items:flex-start;`;
    group.innerHTML = `<div class="ab-label">${group.dataset.label}</div>`;
    for (const el of valid) {
      el.classList.remove('paper-artboard');
      el.style.position = 'relative';
      el.style.left = '';
      el.style.top = '';
      el.style.flexShrink = '0';
      el.querySelector(':scope > .ab-label')?.remove();
      group.appendChild(el);
    }
    this.worldEl.appendChild(group);
    this.rehydrateCanvases();
    this.select(group);
    this.onChange('group-flex');
    return group;
  }

  #hydrateCanvases() {
    this.worldEl.querySelectorAll('[data-shader]').forEach((wrap) => {
      const canvas = wrap.querySelector(':scope > canvas.paper-gl-canvas');
      if (!canvas) return;
      this.shaderEngine.register(canvas, shaderPropsOf(wrap));
    });
    this.worldEl.querySelectorAll('canvas[data-botanical="true"]').forEach((c) => this.#drawBotanical(c));
  }

  /** Draws one frame of every shader and illustration under `root`, for pages the live engine isn't running */
  paintStills(root) {
    root.querySelectorAll('[data-shader] > canvas.paper-gl-canvas').forEach((canvas) => {
      const still = this.shaderEngine.renderStill(shaderPropsOf(canvas.parentElement), Math.max(1, canvas.offsetWidth) * 2, Math.max(1, canvas.offsetHeight) * 2);
      if (!still) return;
      canvas.width = still.width;
      canvas.height = still.height;
      canvas.getContext('2d')?.drawImage(still, 0, 0);
    });
    root.querySelectorAll('canvas[data-botanical="true"]').forEach((c) => this.#drawBotanical(c));
  }

  #drawBotanical(canvas) {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width, h = canvas.height;
    ctx.fillStyle = '#F4F2E9';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#4A6942';
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(w * 0.56, h * 0.08);
    ctx.quadraticCurveTo(w * 0.48, h * 0.36, w * 0.50, h * 0.56);
    ctx.stroke();

    const leaf = (x, y, rx, ry, rot) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rot);
      ctx.fillStyle = '#587A4C';
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };
    leaf(w * 0.42, h * 0.25, 16, 6, -0.4);
    leaf(w * 0.62, h * 0.24, 15, 5.5, 0.35);

    const fruit = (x, y, r, c1, c2) => {
      const g = ctx.createRadialGradient(x - r * 0.3, y - r * 0.3, r * 0.1, x, y, r);
      g.addColorStop(0, c1);
      g.addColorStop(1, c2);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.34)';
      ctx.beginPath();
      ctx.ellipse(x - r * 0.3, y - r * 0.3, r * 0.22, r * 0.12, -0.6, 0, Math.PI * 2);
      ctx.fill();
    };
    fruit(w * 0.39, h * 0.61, 27, '#F2744B', '#C93A1E');
    fruit(w * 0.63, h * 0.69, 23, '#F5B547', '#D67C1A');
    fruit(w * 0.60, h * 0.44, 18, '#EB5E3C', '#BA2F16');
  }
}
