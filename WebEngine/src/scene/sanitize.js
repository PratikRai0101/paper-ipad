/**
 * HTML sanitization and collision-free id remapping for the canvas scene.
 *
 * Keeps the original multi-pass parser-settling sanitizer: saved project HTML
 * may keep `<style>` blocks, node ids and shader settings, while pasted/agent
 * HTML is treated as untrusted and stripped of those privileges.
 */

import { isSafeSrcset, isSafeUrl } from '../codegen.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const idPrefix = `svg${[...crypto.getRandomValues(new Uint32Array(2))].map((n) => n.toString(36)).join('')}`;
let idCounter = 0;
const ID_LIST_ATTRS = new Set(['for', 'aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-owns', 'headers', 'list']);

/**
 * @typedef {{
 *   tags: string,
 *   attrs: Set<string>,
 *   htmlIds: boolean | ((id: string) => boolean)
 * }} SanitizePolicy
 */

/**
 * Gives every SVG id under `root` a fresh, collision-free name and rewrites the references to it, so gradients,
 * clips, masks, filters and <use> keep working while pasted ids can never shadow the app's own elements.
 * Each outer <svg> is its own scope, because separate exports often reuse ids such as "a" or "paint0_linear".
 * `htmlIds` also renames ids on HTML elements, or only those it returns true for when it is a function. Equal ones stay
 * equal, because a CSS #id rule styles all of them.
 *
 * @param {Element | DocumentFragment} root
 * @param {boolean | ((id: string) => boolean)} [htmlIds]
 * @returns {void}
 */
function remapSvgIds(root, htmlIds = false) {
  /** @type {Element[]} */
  const elements = /** @type {Element[]} */ ([root, ...root.querySelectorAll('*')].filter((el) => el instanceof Element));
  /** @param {Element} el */
  const isSvg = (el) => el.namespaceURI === SVG_NS;
  /** @type {Map<Element, Map<string, string>>} */
  const scopes = new Map();
  /** @type {Map<string, string>} */
  const firstInDocument = new Map();
  /** @param {Element} el */
  const scopeOf = (el) => {
    let top = el;
    while (top !== root) {
      const svg = top.parentElement?.closest('svg');
      if (!svg) break;
      top = svg;
    }
    let scope = scopes.get(top);
    if (!scope) {
      scope = new Map();
      scopes.set(top, scope);
    }
    return scope;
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
      el.setAttribute('id', firstInDocument.get(id) || id);
    }
  }
  if (!firstInDocument.size) return;

  // HTML can point into an SVG too, e.g. style="clip-path:url(#clip)"
  for (const el of elements) {
    if (!el.attributes) continue; // The fragment itself
    const scope = scopeOf(el);
    /** @param {string} id @returns {string | undefined} */
    const resolve = (id) => {
      /** @param {string} key @returns {string | undefined} */
      const known = (key) => scope.get(key) ?? firstInDocument.get(key);
      if (known(id)) return known(id);
      try { return known(decodeURIComponent(id)); } catch { return undefined; }
    };
    /** @param {string} css @returns {string} */
    const remapUrls = (css) => css.replace(/url\(\s*(["']?)#([^"')]+)\1\s*\)/gi, (match, _quote, id) => {
      const fresh = resolve(String(id).trim());
      return fresh ? `url(#${fresh})` : match;
    });
    if (el.localName === 'style') {
      // A #name is a selector, not a color, when a "{" comes before the next ";" or "}"
      const css = remapUrls(el.textContent || '')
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
/**
 * @param {Element} clone
 * @param {Element} source
 * @returns {void}
 */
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
/** @type {SanitizePolicy} */
const SAVED = { tags: BLOCKED_TAGS, attrs: new Set(['srcdoc', 'name']), htmlIds: true };
/** @type {SanitizePolicy} */
const UNTRUSTED = { tags: `style,${BLOCKED_TAGS}`, attrs: new Set(['srcdoc', 'name', 'id', 'data-node-id', 'data-shader-angle', 'data-shader-tilt']), htmlIds: false };

/**
 * Strips scripts, SVG SMIL, embeds, event handlers, unsafe URL schemes and whatever else `policy` blocks. Returns null if the markup never settles.
 *
 * @param {unknown} rawHtml
 * @param {SanitizePolicy} policy
 * @returns {string | null}
 */
function cleanHtml(rawHtml, policy) {
  const tpl = document.createElement('template');
  let html = String(rawHtml || '');
  // Repeat until parsing the result gives the same result, so nothing can change meaning when it is inserted
  for (let pass = 0; ; pass += 1) {
    if (pass === 6) return null;
    tpl.innerHTML = html;
    tpl.content.querySelectorAll(policy.tags).forEach((el) => el.remove());
    const walker = document.createTreeWalker(tpl.content, NodeFilter.SHOW_ELEMENT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = /** @type {Element} */ (node);
      for (const attr of [...el.attributes]) {
        const name = attr.name.toLowerCase();
        const isSvgId = name === 'id' && el.namespaceURI === SVG_NS;
        if (name.startsWith('on') || (policy.attrs.has(name) && !isSvgId)) {
          el.removeAttribute(attr.name);
        } else if ((URL_ATTRS.has(name) && !isSafeUrl(attr.value)) || (name === 'srcset' && !isSafeSrcset(attr.value))) {
          el.removeAttribute(attr.name);
        }
      }
    }
    if (tpl.innerHTML === html) break;
    html = tpl.innerHTML;
  }
  remapSvgIds(tpl.content, policy.htmlIds);
  return tpl.innerHTML;
}

/**
 * For agent and pasted HTML: also drops `<style>` blocks, ids and shader attributes that only the app may set. SVG ids are renamed, not dropped.
 *
 * @param {unknown} rawHtml
 * @returns {string}
 */
export function sanitizeHtml(rawHtml) {
  return cleanHtml(rawHtml, UNTRUSTED) ?? '';
}

/**
 * For project files, which can come from anywhere through Apple Files. Keeps `<style>` blocks, node ids and shader settings, and renames ids. Null = unusable.
 *
 * @param {unknown} savedHtml
 * @returns {string | null}
 */
export function sanitizeSavedHtml(savedHtml) {
  return cleanHtml(savedHtml, SAVED);
}
