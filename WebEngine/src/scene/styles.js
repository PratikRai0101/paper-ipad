/**
 * Style-object helpers shared by the scene, bridge and MCP adapter.
 */

/**
 * The entries of `styles` the browser would ignore, e.g. a unitless "gap" or a misspelled property.
 *
 * @param {Record<string, unknown>} styles
 * @returns {string[]}
 */
export function invalidStyles(styles) {
  return Object.entries(styles).filter(([key, value]) => !CSS.supports(cssProperty(key), cssValue(value)))
    .map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
}

/**
 * Applies a style object to an element, removing properties whose value is empty.
 *
 * @param {Element} el
 * @param {Record<string, unknown>} styles
 * @returns {void}
 */
export function applyStyles(el, styles) {
  const style = /** @type {HTMLElement} */ (el).style;
  for (const [key, value] of Object.entries(styles)) {
    if (value == null || value === '') style.removeProperty(cssProperty(key));
    else style.setProperty(cssProperty(key), cssValue(value));
  }
}

/**
 * Accepts backgroundColor, background-color, webkitMaskImage, cssFloat and --custom-props.
 *
 * @param {string} key
 * @returns {string}
 */
export function cssProperty(key) {
  if (key.startsWith('--')) return key;
  if (key === 'cssFloat') return 'float';
  return key.replace(/^(webkit|moz|ms)(?=[A-Z])/, '-$1').replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

/**
 * Empty means "remove this style", which is valid for any property that exists.
 *
 * @param {unknown} value
 * @returns {string}
 */
function cssValue(value) {
  return value == null || value === '' ? 'initial' : String(value).trim();
}
