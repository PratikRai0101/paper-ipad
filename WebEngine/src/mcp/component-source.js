/**
 * Serialization and metadata helpers for JSX component modules.
 */

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
/** @type {Record<string, string>} */
const DEFAULT_CONTROLS = { boolean: 'toggle', number: 'text', string: 'text', color: 'color' };

/**
 * @param {Record<string, any>} object
 * @param {string} key
 * @returns {boolean}
 */
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

/**
 * Whether a component declares a prop in its parsed defaults or prop metadata.
 * @param {import('../document/components.js').ComponentRecord | null | undefined} comp
 * @param {unknown} key
 * @returns {boolean}
 */
export function hasComponentProp(comp, key) {
  if (!comp || typeof key !== 'string') return false;
  return hasOwn(comp.props || {}, key) || hasOwn(comp.propMeta || {}, key);
}

/**
 * The error for props a component doesn't declare, or null when all of them fit.
 * @param {import('../document/components.js').ComponentRecord} comp
 * @param {string[]} keys
 * @returns {string | null}
 */
export function componentPropsError(comp, keys) {
  const unknown = keys.filter((key) => !hasComponentProp(comp, key));
  if (!unknown.length) return null;
  return `${comp.name} has no "${unknown.join('", "')}". Its props: ${Object.keys(comp.props || {}).join(', ') || 'none'}`;
}

/**
 * A component as a module that can be pasted into a codebase, or back into Paper
 * @param {import('../document/components.js').ComponentRecord} comp
 * @returns {string}
 */
export function componentModule(comp) {
  const props = comp.props || {};
  /** @type {Record<string, any>} */
  const meta = comp.propMeta || {};
  const names = [...new Set([...Object.keys(props), ...Object.keys(meta)])].filter((name) => IDENTIFIER.test(name)); // Anything else can't be destructured
  /** @param {unknown} text @returns {string} */
  const comment = (text) => String(text).replace(/\*\//g, '* /').replace(/\s+/g, ' ').trim();
  const docs = names.flatMap((name) => {
    const about = meta[name] || {};
    const value = props[name] ?? about.defaultValue;
    const type = about.type || (Array.isArray(value) ? 'array' : value == null ? 'string' : typeof value);
    // The signature below holds the exact default. Here it is only shown when it can't be mistaken for the end of the tag.
    const shown = value == null || typeof value === 'object' || /[\]\n]|\*\//.test(String(value)) ? '' : `=${JSON.stringify(value)}`;
    const control = about.control || DEFAULT_CONTROLS[type];
    return [
      ` * @param {${comment(type)}} [props.${name}${shown}]${about.description ? ` - ${comment(about.description)}` : ''}`,
      ...(control ? [` * @control ${comment(control)}`] : []),
      ...(/** @type {unknown[]} */ (about.options || [])).map((option) => ` * @option ${comment(JSON.stringify(option))}`),
      ...['min', 'max', 'step'].filter((key) => about[key] != null).map((key) => ` * @${key} ${about[key]}`)
    ];
  });
  const params = names.map((name) => (props[name] === undefined ? name : `${name} = ${JSON.stringify(props[name])}`));
  const locals = (comp.declarations || []).map((item) => (item.kind === 'function'
    ? `  function ${item.name}(${(item.params || []).join(', ')}) { return ${item.expression}; }\n`
    : `  const ${item.name} = ${item.expression};\n`)).join('');
  return `${docs.length ? `/**\n${docs.join('\n')}\n */\n` : ''}export function ${comp.name}(${params.length ? `{ ${params.join(', ')} }` : ''}) {\n${locals}  return (\n    ${comp.jsx}\n  );\n}`;
}

/**
 * @param {string} source
 * @returns {boolean}
 */
export const isModuleSource = (source) => /^(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)*(?:export\s+)?(?:default\s+)?(?:(?:async\s+)?function\s+[A-Za-z_$][\w$]*\s*\(|(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*(?::[^=]+)?=)/.test(source);

/**
 * @param {import('../document/components.js').ComponentRecord} comp
 * @returns {Record<string, any>}
 */
export const componentInfo = (comp) => ({
  componentId: comp.id, id: comp.id, name: comp.name, jsx: comp.jsx, props: comp.props, slots: comp.slots,
  propMeta: comp.propMeta || {}, declarations: comp.declarations || [], link: comp.link
});
