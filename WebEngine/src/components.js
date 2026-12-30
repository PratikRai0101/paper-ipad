/**
 * Component instances on the canvas. A component is JSX in the project document; an instance is that JSX drawn as real layers.
 * Whatever differs from a fresh drawing counts as an override, so edits made by hand, with the Pencil or by an agent all survive a redraw.
 */
import { jsxToSafeHtml } from './jsx-parser.js';
import { camel, escapeJsxText, splitTopLevel } from './codegen.js';
import { nextId, remapCloneIds } from './scene.js';
import { SHADER_CATALOG, SHADER_TYPES } from './shaders/gl-engine.js';

/** @typedef {import('./document.js').PaperDocument} PaperDocument */
/** @typedef {import('./scene.js').PaperScene} PaperScene */
/** @typedef {{ id: string, name: string, jsx: string, props: Record<string, any>, slots: string[], link: any, propMeta?: Record<string, any>, declarations?: any[] }} ComponentRecord */
/**
 * @typedef {{
 *   type?: string,
 *   angle?: number,
 *   speed?: number,
 *   intensity?: number,
 *   scale?: number,
 *   tilt?: number,
 *   tintHex?: string
 * }} ShaderSettings
 */
/** @typedef {Element & ElementCSSInlineStyle & HTMLOrSVGElement} DomEl */
/**
 * @typedef {{
 *   doc?: PaperDocument | null,
 *   scene?: PaperScene | null,
 *   template?: boolean,
 *   props?: Record<string, string>,
 *   depth?: number,
 *   includeRootPositioning?: boolean,
 *   expandInstances?: boolean
 * }} LayerToJsxOptions
 */

const APP_CLASSES = ['paper-artboard', 'mcp-working', 'comment-pin', 'ab-label', 'animating-bp'];
const ROOT_PLACEMENT = ['left', 'top', 'right', 'bottom', 'position', 'z-index'];
const COMPARED_ATTRS = ['src', 'href', 'alt', 'placeholder', 'value', 'data-props', 'data-own-props', 'data-shader', 'data-shader-angle', 'data-shader-tilt', 'data-shader-speed', 'data-shader-tint', 'data-shader-intensity', 'data-shader-scale'];

export const INSTANCE = '[data-component-ref]';
/** @param {unknown} id @returns {string} */
export const nodeSelector = (id) => `[data-node-id="${CSS.escape(String(id))}"]`;
/** @param {Element} el @returns {boolean} */
export const isLayer = (el) => !el.matches('.ab-label, .comment-pin, canvas, br, style, [data-shader-chip]');
/** @param {Element} el @returns {boolean} */
const isSlot = (el) => el.hasAttribute('data-slot');
/**
 * @param {DomEl} el
 * @returns {DomEl[]}
 */
const parts = (el) => /** @type {DomEl[]} */ ([...el.children].filter((c) => !c.matches('.ab-label, .comment-pin, canvas.paper-gl-canvas')));
/**
 * @param {DomEl} el
 * @returns {string}
 */
const directText = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent ?? '').join('').replace(/\s+/g, ' ').trim();

/**
 * @param {DomEl} el
 * @returns {Record<string, any>}
 */
export function instanceProps(el) {
  try { return JSON.parse(el.dataset.props || '{}') || {}; } catch { return {}; }
}

/**
 * Only the props passed to this instance. Instances saved before these were stored count whatever differs from the defaults.
 * @param {DomEl} el
 * @param {ComponentRecord | null | undefined} [comp]
 * @returns {Record<string, any>}
 */
export function ownProps(el, comp) {
  try {
    const stored = el.dataset.ownProps;
    if (stored !== undefined) {
      const own = JSON.parse(stored);
      if (own && typeof own === 'object') return own;
    }
  } catch { /* not stored */ }
  return Object.fromEntries(Object.entries(instanceProps(el)).filter(([key, value]) => JSON.stringify(comp?.props?.[key]) !== JSON.stringify(value)));
}

/**
 * @param {unknown} value
 * @param {number} min
 * @param {number} max
 * @returns {number | null}
 */
const number = (value, min, max) => (value != null && value !== '' && Number.isFinite(Number(value)) ? Math.max(min, Math.min(max, Number(value))) : null);

/**
 * Shader settings from outside the app, checked and limited. `tilt` may be 0–1 or a percentage. Throws on a value that means nothing.
 * @param {Record<string, unknown>} props
 * @returns {ShaderSettings}
 */
export function shaderSettings(props) {
  /** @type {ShaderSettings} */
  const out = {};
  const type = props.type ?? props.shader ?? props.componentName;
  if (type != null) {
    const found = SHADER_CATALOG.find((sh) => [sh.id, sh.componentName, sh.label].some((n) => n.toLowerCase() === String(type).trim().toLowerCase()));
    if (!found) throw new Error(`Unknown shader "${type}". Use one of: ${SHADER_TYPES.join(', ')}`);
    out.type = found.id;
  }
  /** @type {Array<['angle' | 'speed' | 'intensity' | 'scale' | 'tilt', number, number]>} */
  const numericRanges = [['angle', -3600, 3600], ['speed', 0, 3], ['intensity', 0, 1], ['scale', 0.25, 4], ['tilt', 0, 100]];
  for (const [key, min, max] of numericRanges) {
    if (props[key] == null) continue;
    const value = number(props[key], min, max);
    if (value == null) throw new Error(`"${key}" must be a number.`);
    out[key] = value;
  }
  if (out.angle != null) out.angle = ((out.angle % 360) + 360) % 360;
  if (out.tilt != null && out.tilt > 1) out.tilt /= 100;
  const tint = props.tintHex ?? props.tint ?? props.color;
  if (tint !== undefined) {
    const clear = tint == null || tint === '' || tint === 'default';
    if (!clear && !/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.test(String(tint).trim())) throw new Error(`"${tint}" is not a hex color.`);
    out.tintHex = clear ? 'default' : `#${String(tint).trim().replace('#', '')}`;
  }
  return out;
}

/**
 * @param {DomEl} el
 * @param {ShaderSettings} settings
 * @returns {void}
 */
export function writeShaderDataset(el, settings) {
  if (settings.type) el.dataset.shader = settings.type;
  if (settings.angle != null) el.dataset.shaderAngle = String(Math.round(settings.angle));
  if (settings.tilt != null) el.dataset.shaderTilt = String(Math.round(settings.tilt * 100));
  if (settings.speed != null) el.dataset.shaderSpeed = String(settings.speed);
  if (settings.intensity != null) el.dataset.shaderIntensity = String(settings.intensity);
  if (settings.scale != null) el.dataset.shaderScale = String(settings.scale);
  if (settings.tintHex === 'default') delete el.dataset.shaderTint;
  else if (settings.tintHex) el.dataset.shaderTint = settings.tintHex;
}

/**
 * Gives every layer inside `root` an id, and a readable name when `label` is set. Returns whether anything was added.
 * @param {ParentNode} root
 * @param {{ label?: boolean }} [options]
 * @returns {boolean}
 */
export function ensureIds(root, { label = false } = {}) {
  let changed = false;
  /** @param {DomEl} el @returns {void} */
  const visit = (el) => {
    if (!isLayer(el)) return;
    if (!el.dataset.nodeId) { el.dataset.nodeId = nextId(el.tagName.toLowerCase()); changed = true; }
    if (label && !el.dataset.label) {
      const text = el.children.length ? '' : (el.textContent || '').trim().replace(/\s+/g, ' ');
      const name = /** @type {Record<string, string>} */ ({ img: 'Image', svg: 'SVG', button: 'Button', p: 'Text', a: 'Link', ul: 'List', section: 'Section', nav: 'Nav' })[el.tagName.toLowerCase()];
      el.dataset.label = isSlot(el) ? `${el.dataset.slot} slot` : text ? text.slice(0, 28) : name || (/^h\d$/i.test(el.tagName) ? 'Heading' : 'Frame');
      changed = true;
    }
    if (el.tagName.toLowerCase() !== 'svg') for (const child of el.children) visit(/** @type {DomEl} */ (child));
  };
  for (const child of root.children) visit(/** @type {DomEl} */ (child));
  return changed;
}

/**
 * Agent HTML as a fragment that is safe to insert. Shader settings survive as checked numbers; the app's own classes don't.
 * @param {PaperScene} scene
 * @param {string} html
 * @returns {DocumentFragment}
 */
export function safeFragment(scene, html) {
  const staged = document.createElement('template');
  staged.innerHTML = html;
  /** @type {Array<[string, string]>} */
  const hidden = [['data-shader-angle', 'data-in-angle'], ['data-shader-tilt', 'data-in-tilt']];
  staged.content.querySelectorAll('[data-shader]').forEach((node) => {
    const el = /** @type {DomEl} */ (node);
    hidden.forEach(([name, temp]) => {
      if (el.hasAttribute(name)) {
        const value = el.getAttribute(name);
        if (value != null) el.setAttribute(temp, value);
      }
    });
  });
  const tpl = document.createElement('template');
  tpl.innerHTML = scene.sanitizeHtml(staged.innerHTML);
  /** @type {NodeListOf<HTMLElement>} */ (tpl.content.querySelectorAll('*')).forEach((el) => {
    if (el.matches('.comment-pin, .ab-label')) { el.remove(); return; }
    APP_CLASSES.forEach((name) => el.classList.remove(name));
    if (el.getAttribute('class') === '') el.removeAttribute('class');
    for (const name of ['data-comment-pin', 'data-thread-id', 'data-toggle-comment', 'data-component']) el.removeAttribute(name);
    if (el.dataset?.shader !== undefined) {
      const raw = { type: el.dataset.shader, angle: el.getAttribute('data-in-angle'), tilt: el.getAttribute('data-in-tilt'), speed: el.dataset.shaderSpeed, intensity: el.dataset.shaderIntensity, scale: el.dataset.shaderScale, tint: el.dataset.shaderTint };
      for (const name of Object.keys(el.dataset)) if (/^shader/.test(name)) delete el.dataset[name];
      try { writeShaderDataset(el, shaderSettings(raw)); } catch { /* not one of ours, so it stays a plain box */ }
      if (el.dataset.shader && !el.querySelector(':scope > canvas.paper-gl-canvas')) {
        const canvas = document.createElement('canvas');
        canvas.className = 'paper-gl-canvas';
        canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;z-index:0;pointer-events:none;';
        el.prepend(canvas);
      }
    }
    el.removeAttribute('data-in-angle');
    el.removeAttribute('data-in-tilt');
    if (el.matches(INSTANCE)) el.dataset.component = 'true';
  });
  return tpl.content;
}

/* ─────────────────────────── instances ─────────────────────────── */

/**
 * @param {PaperScene} scene
 * @param {PaperDocument} doc
 * @param {Partial<ComponentRecord> & { name: string }} comp
 * @param {Record<string, any>} props
 * @returns {HTMLElement}
 */
export function drawInstance(scene, doc, comp, props) {
  const html = jsxToSafeHtml('<PaperInstance {...p} />', {
    components: [...doc.listComponents(), { ...comp, name: 'PaperInstance' }],
    locals: { p: props },
    slotMarkers: true
  });
  const root = /** @type {HTMLElement} */ (safeFragment(scene, html).firstElementChild);
  if (!root) throw new Error(`Component "${comp.name}" draws nothing.`);
  root.dataset.label = comp.name;
  return root;
}

/**
 * Calls `fn(a, b)` for every fixed part two drawings share. Slots are included, what's in them isn't.
 * @param {DomEl} a
 * @param {DomEl} b
 * @param {(now: DomEl, pristine: DomEl) => void} fn
 * @returns {void}
 */
function zip(a, b, fn) {
  if (a.tagName !== b.tagName) return;
  fn(a, b);
  if (isSlot(a) || a.tagName.toLowerCase() === 'svg') return;
  const [as, bs] = [parts(a), parts(b)];
  for (let i = 0; i < Math.min(as.length, bs.length); i += 1) zip(as[i], bs[i], fn);
}

/** @param {DomEl} el @returns {Map<string, string>} */
const styleMap = (el) => new Map([...el.style].map((prop) => /** @type {[string, string]} */ ([prop, el.style.getPropertyValue(prop)])));
/**
 * Markup without the ids and names the editor adds, so two drawings can be compared
 * @param {DomEl} el
 * @returns {string}
 */
function plainMarkup(el) {
  const copy = /** @type {DomEl} */ (el.cloneNode(true));
  copy.querySelectorAll('*').forEach((n) => { n.removeAttribute('data-node-id'); n.removeAttribute('data-label'); });
  return copy.innerHTML.trim();
}

/**
 * @param {DomEl} now
 * @param {DomEl} fresh
 * @param {boolean} isRoot
 * @returns {Record<string, any>}
 */
function diffPart(now, fresh, isRoot) {
  /** @type {Record<string, any>} */
  const patch = {};
  const [mine, theirs] = [styleMap(now), styleMap(fresh)];
  /** @type {Record<string, string>} */
  const styles = {};
  for (const prop of new Set([...mine.keys(), ...theirs.keys()])) {
    if (isRoot && ROOT_PLACEMENT.includes(prop)) continue;
    if ((mine.get(prop) ?? '') !== (theirs.get(prop) ?? '')) styles[prop] = mine.get(prop) ?? '';
  }
  if (Object.keys(styles).length) patch.styles = styles;
  /** @type {Record<string, string | null>} */
  const attrs = {};
  for (const name of COMPARED_ATTRS) {
    if (isRoot && (name === 'data-props' || name === 'data-own-props')) continue;
    if (name === 'data-own-props' && !now.hasAttribute(name)) continue; // Saved before these were stored
    if (now.getAttribute(name) !== fresh.getAttribute(name)) attrs[name] = now.getAttribute(name);
  }
  if (Object.keys(attrs).length) patch.attrs = attrs;
  if (isSlot(now)) return patch;
  const [mineParts, freshParts] = [parts(now), parts(fresh)];
  const sameShape = mineParts.length === freshParts.length && mineParts.every((p, i) => p.tagName === freshParts[i].tagName);
  if (now.tagName.toLowerCase() === 'svg') {
    if (now.innerHTML !== fresh.innerHTML) patch.html = now.innerHTML;
  } else if (!sameShape || (mineParts.length && directText(now) !== directText(fresh))) {
    const copy = /** @type {DomEl} */ (now.cloneNode(true));
    copy.querySelectorAll(':scope > .ab-label').forEach((n) => n.remove());
    patch.html = copy.innerHTML;
  } else if (!mineParts.length && directText(now) !== directText(fresh)) patch.text = directText(now);
  return patch;
}

/** @type {WeakMap<DomEl, Set<string>>} */
const customSlots = new WeakMap(); // Instance -> names of the slots that no longer hold the component's own fallback

/**
 * @param {DomEl} instance
 * @param {string} name
 * @returns {boolean}
 */
export const slotIsCustom = (instance, name) => Boolean(customSlots.get(instance)?.has(name));

/**
 * Records what was changed on an instance in the document. Returns how many parts differ.
 * @param {PaperScene} scene
 * @param {PaperDocument} doc
 * @param {Element} instance
 * @returns {number}
 */
export function recordOverrides(scene, doc, instance) {
  const domInstance = /** @type {DomEl} */ (instance);
  const comp = doc.getComponent(domInstance.dataset.componentRef);
  const id = domInstance.dataset.nodeId;
  if (!comp || !id) return 0;
  const fresh = drawInstance(scene, doc, comp, instanceProps(domInstance));
  /** @type {Map<string, Record<string, any>>} */
  const changed = new Map();
  /** @type {Set<string>} */
  const slots = new Set();
  /** @type {DomEl | null} */
  let replaced = null; // Inside a part whose layers were swapped out, single differences mean nothing
  zip(domInstance, fresh, (now, pristine) => {
    if (replaced?.contains(now) && replaced !== now) return;
    const patch = diffPart(now, pristine, now === domInstance);
    if (Object.keys(patch).length) changed.set(now.dataset.nodeId || (now.dataset.nodeId = nextId('part')), patch);
    if (patch.html != null) replaced = now;
    if (isSlot(now) && plainMarkup(now) !== plainMarkup(pristine)) slots.add(/** @type {string} */ (now.dataset.slot));
  });
  if (changed.size) doc.overrides.set(id, changed);
  else doc.overrides.delete(id);
  customSlots.set(domInstance, slots);
  return changed.size;
}

/**
 * @param {PaperScene} scene
 * @param {DomEl} el
 * @param {Record<string, any>} patch
 * @returns {void}
 */
function applyPatch(scene, el, patch) {
  for (const [prop, value] of Object.entries(patch.styles || {})) {
    if (value === '') el.style.removeProperty(prop);
    else el.style.setProperty(prop, value);
  }
  for (const [name, value] of Object.entries(patch.attrs || {})) {
    if (!COMPARED_ATTRS.includes(name)) continue;
    if (value == null) el.removeAttribute(name);
    else el.setAttribute(name, value);
  }
  if (patch.attrs?.['data-props'] != null && !('data-own-props' in patch.attrs)) el.removeAttribute('data-own-props'); // An older override
  if (patch.html != null) {
    const label = el.querySelector(':scope > .ab-label');
    el.innerHTML = scene.sanitizeSavedHtml(patch.html) ?? '';
    if (label) el.prepend(label);
  } else if (patch.text != null) {
    const chrome = [...el.children].filter((n) => n.matches('.ab-label, .comment-pin, canvas, [data-shader-chip]'));
    el.textContent = patch.text;
    if (chrome.length) el.prepend(...chrome);
  }
  if (el.dataset.shader && !el.querySelector(':scope > canvas.paper-gl-canvas')) {
    el.insertAdjacentHTML('afterbegin', '<canvas class="paper-gl-canvas" style="position:absolute;inset:0;width:100%;height:100%;z-index:0;pointer-events:none;"></canvas>');
  }
}

/**
 * Draws an instance again with `props` (by default the ones it was given), keeping its place, its layer ids, what was put in its slots, and the overrides
 * recorded in the document. Call recordOverrides() first, while the component is still the one the instance was drawn from.
 * @param {PaperScene} scene
 * @param {PaperDocument} doc
 * @param {DomEl} instance
 * @param {Record<string, any> | null} [props]
 * @returns {HTMLElement}
 */
export function redrawInstance(scene, doc, instance, props = null) {
  const comp = doc.getComponent(instance.dataset.componentRef);
  if (!comp) throw new Error(`The component "${instance.dataset.componentRef}" is no longer in this project.`);
  const fresh = drawInstance(scene, doc, comp, props || ownProps(instance, comp));
  /** @type {Set<string>} */
  const mine = customSlots.get(instance) || new Set();
  zip(instance, fresh, (now, next) => {
    if (now.dataset.nodeId) next.dataset.nodeId = now.dataset.nodeId;
    if (now.dataset.label) next.dataset.label = now.dataset.label;
    if (isSlot(now) && isSlot(next) && mine.has(/** @type {string} */ (now.dataset.slot))) next.replaceChildren(...now.childNodes);
  });
  for (const prop of ROOT_PLACEMENT) {
    if (instance.style.getPropertyValue(prop)) fresh.style.setProperty(prop, instance.style.getPropertyValue(prop));
  }
  if (instance.classList.contains('paper-artboard')) {
    fresh.classList.add('paper-artboard');
    const label = instance.querySelector(':scope > .ab-label');
    if (label) fresh.prepend(label);
  }
  const nodeId = instance.dataset.nodeId;
  const overrides = nodeId ? doc.overrides.get(nodeId) : undefined;
  const byId = new Map([fresh, .../** @type {NodeListOf<HTMLElement>} */ (fresh.querySelectorAll('[data-node-id]'))].map((el) => /** @type {[string | undefined, HTMLElement]} */ ([el.dataset.nodeId, el])));
  for (const [partId, patch] of overrides || []) {
    const part = byId.get(partId);
    if (part) applyPatch(scene, part, patch);
    else overrides?.delete(partId); // The component no longer has this part
  }
  instance.replaceWith(fresh);
  ensureIds(fresh, { label: true });
  customSlots.set(fresh, mine);
  return fresh;
}

/**
 * Turns a layer into an artboard, so it can stand on the canvas by itself
 * @param {HTMLElement} el
 * @param {{ name: string, x: number, y: number }} options
 * @returns {HTMLElement}
 */
export function asArtboard(el, { name, x, y }) {
  el.classList.add('paper-artboard');
  el.dataset.label = name;
  el.style.left = `${Math.round(x)}px`;
  el.style.top = `${Math.round(y)}px`;
  el.style.removeProperty('position');
  if (!el.querySelector(':scope > .ab-label')) {
    const label = document.createElement('div');
    label.className = 'ab-label';
    label.textContent = el.dataset.component === 'true' ? `◇ ${name}` : name;
    el.prepend(label);
  }
  return el;
}

/**
 * @param {HTMLElement} el
 * @returns {{ clone: HTMLElement, ids: Record<string, string> }}
 */
export function copyLayer(el) {
  const clone = /** @type {HTMLElement} */ (el.cloneNode(true));
  /** @type {Record<string, string>} */
  const ids = {};
  const idNodes = /** @type {HTMLElement[]} */ ([clone, ...clone.querySelectorAll('[data-node-id]')]);
  for (const node of idNodes) {
    node.classList.remove('mcp-working');
    const oldId = node.dataset.nodeId;
    if (!oldId) continue;
    const id = nextId('dup');
    ids[oldId] = id;
    node.dataset.nodeId = id;
  }
  remapCloneIds(clone, el);
  return { clone, ids };
}

/* ─────────────────────────── layers as JSX ─────────────────────────── */

/**
 * @param {DomEl} el
 * @param {string[]} skip
 * @returns {string[]}
 */
const cssObject = (el, skip) => splitTopLevel(el.style?.cssText || '', ';').map((decl) => {
  const at = decl.indexOf(':');
  return /** @type {[string, string]} */ ([decl.slice(0, at).trim(), decl.slice(at + 1).trim()]);
}).filter(([prop]) => prop && !skip.includes(prop))
  .map(([prop, value]) => `${prop.startsWith('--') ? JSON.stringify(prop) : prop.startsWith('-') ? camel(prop).replace(/^./, (c) => c.toUpperCase()) : camel(prop)}: ${JSON.stringify(value)}`);

/**
 * JSX with inline styles, which write_jsx can read back without losing anything.
 * As a component template, slots become <slot> and text bound to a prop becomes that prop, collected in `props`.
 * @param {DomEl} el
 * @param {LayerToJsxOptions} [options]
 * @returns {string}
 */
export function layerToJsx(el, { doc = null, scene = null, template = false, props = {}, depth = 0, includeRootPositioning = false, expandInstances = false } = {}) {
  const pad = '  '.repeat(depth);
  /** @type {LayerToJsxOptions} */
  const next = { doc, scene, template, props, depth: depth + 1, includeRootPositioning, expandInstances };
  const inSvg = el.namespaceURI === 'http://www.w3.org/2000/svg';
  let tag = inSvg ? el.localName : el.tagName.toLowerCase();
  /** @type {string[]} */
  const attrs = [];

  const comp = (depth || !template) && !expandInstances ? doc?.getComponent(el.dataset?.componentRef || '') : null;
  if (comp && /^[A-Z][\w$]*$/.test(comp.name) && !recordOverrides(/** @type {PaperScene} */ (scene), /** @type {PaperDocument} */ (doc), el)) {
    for (const [key, value] of Object.entries(ownProps(el, comp))) {
      attrs.push(typeof value === 'string' && !/["\\\n{}<>&]/.test(value) ? `${key}="${value}"` : `${key}={${JSON.stringify(value)}}`);
    }
    const slots = /** @type {DomEl[]} */ ([...el.querySelectorAll('[data-slot]')]).filter((slot) => slot.closest(INSTANCE) === el && customSlots.get(el)?.has(/** @type {string} */ (slot.dataset.slot)));
    const inner = slots.flatMap((slot) => parts(slot).map((child) => layerToJsx(child, next).replace(/^(\s*<[\w.]+)/, slot.dataset.slot === 'default' ? '$1' : `$1 slot="${slot.dataset.slot}"`)));
    const open = `${pad}<${comp.name}${attrs.length ? ` ${attrs.join(' ')}` : ''}`;
    return inner.length ? `${open}>\n${inner.join('\n')}\n${pad}</${comp.name}>` : `${open} />`;
  }

  const slotName = template && isSlot(el) && el.style.display === 'contents' ? el.dataset.slot : null;
  if (slotName) {
    tag = 'slot';
    attrs.push(`name="${slotName}"`);
  } else {
    const classes = [...el.classList].filter((name) => !APP_CLASSES.includes(name));
    if (classes.length) attrs.push(`className="${classes.join(' ').replace(/"/g, '&quot;')}"`);
    for (const { name, value } of el.attributes) {
      if (/^(on|class$|style$|xmlns|data-(node-id|component|component-ref|props|own-props)$|contenteditable$|spellcheck$)/i.test(name)) continue;
      if (name === 'data-label' && !template) continue;
      const jsxName = /^(data|aria)-/.test(name) ? name : name === 'for' ? 'htmlFor' : /[-:]/.test(name) ? camel(name) : name;
      attrs.push(/["&{}<>\n]/.test(value) ? `${jsxName}={${JSON.stringify(value)}}` : `${jsxName}="${value}"`);
    }
    const style = cssObject(el, depth === 0 && !includeRootPositioning ? ROOT_PLACEMENT : []);
    if (style.length) attrs.push(`style={{ ${style.join(', ')} }}`);
  }

  const open = `${pad}<${tag}${attrs.length ? ` ${attrs.join(' ')}` : ''}`;
  const bound = template && !el.children.length ? el.dataset?.propBind : null;
  if (bound && /^[A-Za-z_$][\w$]*$/.test(bound)) {
    props[bound] = (el.textContent ?? '').trim();
    return `${open}>{${bound}}</${tag}>`;
  }
  /** @type {string[]} */
  const inner = [];
  const nodes = [...el.childNodes].filter((n) => {
    if (n.nodeType === 1) return !/** @type {Element} */ (n).matches('.ab-label, .comment-pin, canvas, [data-shader-chip]');
    return n.nodeType === 3 && Boolean((n.textContent ?? '').trim());
  });
  nodes.forEach((node, i) => {
    if (node.nodeType === 1) { inner.push(layerToJsx(/** @type {DomEl} */ (node), next)); return; }
    const raw = node.textContent ?? '';
    const lead = i > 0 && /^\s/.test(raw) ? "{' '}" : '';
    const trail = i < nodes.length - 1 && /\s$/.test(raw) ? "{' '}" : '';
    inner.push(`${pad}  ${lead}${escapeJsxText(raw.replace(/\s+/g, ' ').trim())}${trail}`);
  });
  if (!inner.length) return `${open} />`;
  if (nodes.length === 1 && nodes[0].nodeType === 3) return `${open}>${inner[0].trim()}</${tag}>`;
  return `${open}>\n${inner.join('\n')}\n${pad}</${tag}>`;
}
