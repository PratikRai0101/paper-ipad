/**
 * DOM helpers for the Remix engine. Work with real DOM nodes as well as the
 * minimal mock nodes used by unit tests.
 */

/**
 * @typedef {{
 *   tagName?: string,
 *   localName?: string,
 *   nodeType?: number,
 *   namespaceURI?: string,
 *   className?: unknown,
 *   classList?: { contains?: (name: string) => boolean, value?: string },
 *   style?: Record<string, any>,
 *   dataset?: Record<string, any>,
 *   attrs?: Record<string, string>,
 *   children?: ArrayLike<RemixNode>,
 *   childNodes?: ArrayLike<RemixNode>,
 *   getAttribute?: (name: string) => string | null,
 *   setAttribute?: (name: string, value: string) => void,
 *   [key: string]: unknown
 * }} RemixNode
 */

/**
 * @param {RemixNode} el
 * @returns {string}
 */
export function getClassName(el) {
  if (typeof el.className === 'string') return el.className;
  const classObj = /** @type {{ baseVal?: string }} */ (el.className);
  if (classObj && typeof classObj.baseVal === 'string') return classObj.baseVal;
  if (el.classList && typeof el.classList.value === 'string') return el.classList.value;
  if (typeof el.getAttribute === 'function') {
    try {
      return el.getAttribute('class') || '';
    } catch {
      return '';
    }
  }
  return '';
}

/**
 * @param {RemixNode} el
 * @param {string} name
 * @returns {boolean}
 */
export function hasClass(el, name) {
  if (new RegExp(`(?:^|\\s)${name}(?:\\s|$)`).test(getClassName(el))) return true;
  if (el.classList && typeof el.classList.contains === 'function') {
    try {
      return el.classList.contains(name);
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * @param {RemixNode} el
 * @param {string} name
 * @returns {string | null}
 */
export function getAttr(el, name) {
  if (typeof el.getAttribute === 'function') {
    try {
      const value = el.getAttribute(name);
      if (value != null) return value;
    } catch {
      // Fall through to dataset/attrs.
    }
  }
  if (name.startsWith('data-') && el.dataset) {
    const key = name
      .slice(5)
      .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
    if (el.dataset[key] != null) return String(el.dataset[key]);
  }
  if (el.attrs && typeof el.attrs === 'object' && el.attrs[name] != null) return String(el.attrs[name]);
  return null;
}

/**
 * @param {RemixNode} el
 * @param {string} name
 * @param {string} value
 * @returns {void}
 */
export function setAttr(el, name, value) {
  if (typeof el.setAttribute === 'function') {
    try {
      el.setAttribute(name, value);
      return;
    } catch {
      // Fall through to attrs map.
    }
  }
  if (!el.attrs || typeof el.attrs !== 'object') {
    try {
      el.attrs = {};
    } catch {
      return;
    }
  }
  if (el.attrs) el.attrs[name] = value;
}

/**
 * @param {string} prop
 * @returns {string}
 */
function camelProp(prop) {
  return prop.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

/**
 * @param {RemixNode | null | undefined} el
 * @param {string} prop
 * @returns {string}
 */
export function getStyleProp(el, prop) {
  const style = el && el.style;
  if (!style) return '';
  if (typeof style.getPropertyValue === 'function') {
    try {
      const value = style.getPropertyValue(prop);
      if (value) return String(value).trim();
    } catch {
      // Fall through to camelCase lookup.
    }
  }
  const camel = camelProp(prop);
  const value = style[camel] != null ? style[camel] : style[prop];
  return value == null ? '' : String(value).trim();
}

/**
 * @param {RemixNode | null | undefined} el
 * @param {string} prop
 * @param {string} value
 * @returns {void}
 */
export function setStyleProp(el, prop, value) {
  const style = el && el.style;
  if (!style) return;
  if (typeof style.setProperty === 'function') {
    try {
      style.setProperty(prop, value);
    } catch {
      // Still populate camelCase for mock styles.
    }
  }
  const camel = camelProp(prop);
  try {
    style[camel] = value;
    if (camel !== prop) style[prop] = value;
  } catch {
    // Best effort for read-only style hosts.
  }
}

/**
 * @param {RemixNode} el
 * @returns {boolean}
 */
export function isShaderNode(el) {
  if (!el) return false;
  if (getAttr(el, 'data-shader') != null) return true;
  if (hasClass(el, 'paper-gl-canvas') || hasClass(el, 'shader-host') || hasClass(el, 'shader-layer')) return true;
  const classes = getClassName(el);
  if (/(?:^|\s)(?:[\w-]*shader[\w-]*|[\w-]*gl-canvas[\w-]*)(?:\s|$)/i.test(classes)) return true;
  return false;
}

/**
 * @param {RemixNode | null | undefined} el
 * @returns {RemixNode[]}
 */
export function childElements(el) {
  /** @type {RemixNode[]} */
  const result = [];
  if (!el) return result;
  const children = el.children || el.childNodes;
  if (!children) return result;
  if (typeof children.length === 'number') {
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i] || (typeof (/** @type {any} */ (children)).item === 'function' ? /** @type {any} */ (children).item(i) : null);
      if (!child) continue;
      if (child.nodeType == null || child.nodeType === 1) result.push(child);
    }
  }
  return result;
}
