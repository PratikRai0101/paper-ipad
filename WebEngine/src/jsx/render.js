/**
 * Sanitized JSX renderer: attribute safety filtering, style CSS output, shader
 * elements, slot resolution and registered custom component instances.
 */

import { escapeHtml, isSafeSrcset, isSafeUrl } from '../codegen.js';
import { shaderDefaults } from '../shaders/catalog.js';
import {
  BLOCKED_TAGS,
  BOOLEAN_ATTRS,
  URL_ATTRS,
  SVG_KEEP_CASE,
  VOID_TAGS,
  SHADER_TAGS,
  SHADER_IDS,
  UNRESOLVED,
  JsxParseError
} from './constants.js';
import { escapeSingleQuotedAttr } from './text.js';
import { evaluateStatic, isSafeHtmlValue } from './eval.js';
import { parseJsxToAst } from './ast.js';
import { resolveStyleEntries, styleEntriesToCss, styleEntriesForShader } from './styles.js';
import {
  applyPaperComponentImports,
  normalizeComponentsCollection,
  lookupComponent,
  normalizeDefaults,
  getComponentTemplate,
  evaluateComponentDeclarations
} from './components.js';

/**
 * @typedef {{
 *   name?: string,
 *   value?: unknown,
 *   raw?: string,
 *   expression?: boolean,
 *   spread?: boolean,
 *   boolean?: boolean,
 *   singleQuote?: boolean
 * }} Attribute
 */

/**
 * @typedef {{
 *   type?: string,
 *   name?: string | null,
 *   tagName?: string | null,
 *   tag?: string | null,
 *   attributes?: Attribute[] | null,
 *   children?: JsxNode[] | null,
 *   value?: unknown,
 *   text?: string,
 *   raw?: string,
 *   [key: string]: unknown
 * }} JsxNode
 */

/** @typedef {{ name: string, value: unknown, singleQuote?: boolean }} ResolvedAttr */

/**
 * @typedef {{
 *   inSvg?: boolean,
 *   omitSlotAttr?: boolean,
 *   extraAttrs?: ResolvedAttr[]
 * }} RenderAttrsOptions
 */

/** @typedef {ReturnType<typeof normalizeComponentsCollection>} ComponentMap */

/**
 * @typedef {{
 *   type: string,
 *   children: Array<object>,
 *   imports?: Record<string, unknown>
 * }} ParsedRoot
 */

/**
 * @typedef {{
 *   components?: ComponentMap | null | undefined,
 *   props?: Record<string, unknown>,
 *   locals?: Record<string, unknown>,
 *   vars?: Record<string, unknown>,
 *   slotHtml?: Record<string, string>,
 *   propSlots?: Record<string, unknown>,
 *   depth?: number,
 *   stack?: string[],
 *   inSvg?: boolean,
 *   omitSlotAttr?: boolean,
 *   slotMarkers?: boolean,
 *   lenient?: boolean
 * }} RenderContext
 */

/**
 * @param {JsxNode} el
 * @param {string} name
 * @returns {Attribute | null}
 */
function findAttribute(el, name) {
  const lower = String(name).toLowerCase();
  for (const attr of el.attributes || []) {
    if (attr && !attr.spread && String(attr.name).toLowerCase() === lower) return attr;
  }
  return null;
}

/**
 * @param {Attribute | null | undefined} attr
 * @param {RenderContext} ctx
 * @returns {unknown}
 */
function resolveAttr(attr, ctx) {
  if (!attr) return undefined;
  if (attr.expression) {
    const raw = String(attr.raw ?? '').trim();
    const evaluated = evaluateStatic(raw, {
      props: ctx.props || {},
      locals: ctx.locals || {},
      vars: ctx.vars || {},
      lenient: Boolean(ctx.lenient),
      parseJsx: parseJsxToAst
    });
    if (evaluated !== UNRESOLVED) return evaluated;
    return attr.value;
  }
  return attr.value;
}

/** Names from a spread can be any string, so one with a space or quote in it could become a different attribute once parsed */
/** @param {string} name @returns {boolean} */
const isAttrName = (name) => /^[A-Za-z_][A-Za-z0-9_.:-]*$/.test(name);
/** @param {string} lower @returns {boolean} */
const isBlockedAttr = (lower) => lower.startsWith('on') || lower === 'srcdoc' || lower === 'dangerouslysetinnerhtml';

/**
 * @param {string} name
 * @param {boolean} inSvg
 * @returns {string}
 */
function mapAttrName(name, inSvg) {
  if (inSvg) {
    if (name === 'className') return 'class';
    if (name === 'htmlFor') return 'for';
    if (SVG_KEEP_CASE.has(name)) return name;
    if (/^(?:data|aria)-/i.test(name)) return name;
    if (/[A-Z]/.test(name)) {
      return name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
    }
    return name;
  }
  if (name === 'className') return 'class';
  if (name === 'htmlFor') return 'for';
  return name.toLowerCase();
}

/**
 * @param {JsxNode} el
 * @param {RenderContext} ctx
 * @param {RenderAttrsOptions} [opts]
 * @returns {ResolvedAttr[]}
 */
function collectStandardAttrs(el, ctx, opts = {}) {
  const inSvg = Boolean(opts.inSvg);
  const omitSlotAttr = Boolean(opts.omitSlotAttr || ctx.omitSlotAttr);
  /** @type {ResolvedAttr[]} */
  const out = [];
  let className = '';
  /** @type {Array<[string, string]>} */
  const styleParts = [];

  /** @param {string} rawName @param {unknown} value */
  const addSimple = (rawName, value) => {
    if (!isAttrName(rawName) || value === undefined || value === null) return;
    const lowerRaw = rawName.toLowerCase();
    if (isBlockedAttr(lowerRaw) || lowerRaw === 'key' || lowerRaw === 'ref') return;
    if (lowerRaw === 'slot' && omitSlotAttr) return;
    if (rawName === 'className' || rawName === 'class') {
      if (value === true || value === false || typeof value === 'object') return;
      const text = String(value).trim();
      if (text) className = className ? `${className} ${text}` : text;
      return;
    }
    if (lowerRaw === 'style') {
      for (const entry of resolveStyleEntries(value)) styleParts.push(entry);
      return;
    }
    const mappedName = mapAttrName(rawName, inSvg);
    const lowerName = mappedName.toLowerCase();
    if (!isAttrName(mappedName) || isBlockedAttr(lowerName)) return;
    if (typeof value === 'boolean') {
      if (BOOLEAN_ATTRS.has(lowerName)) {
        if (value) out.push({ name: mappedName, value: true });
        return;
      }
      value = value ? 'true' : 'false';
    } else if (typeof value === 'object') {
      return;
    } else {
      value = String(value);
    }
    if (URL_ATTRS.has(lowerName) && !isSafeUrl(value)) return;
    if (lowerName === 'srcset' && !isSafeSrcset(value)) return;
    out.push({ name: mappedName, value });
  };

  for (const attr of el.attributes || []) {
    if (!attr) continue;
    if (attr.spread) {
      const spread = evaluateStatic(attr.raw || '', {
        props: ctx.props || {},
        locals: ctx.locals || {},
        vars: ctx.vars || {},
        lenient: Boolean(ctx.lenient),
        parseJsx: parseJsxToAst
      });
      if (spread && typeof spread === 'object' && !Array.isArray(spread)) {
        for (const [k, v] of Object.entries(spread)) addSimple(k, v);
      }
      continue;
    }
    const rawName = String(attr.name || '');
    /** @type {unknown} */
    let value;
    if (attr.expression) {
      const raw = String(attr.raw ?? '').trim();
      if (raw.startsWith('<')) continue;
      const evaluated = evaluateStatic(raw, {
        props: ctx.props || {},
        locals: ctx.locals || {},
        vars: ctx.vars || {},
        lenient: Boolean(ctx.lenient),
        parseJsx: parseJsxToAst
      });
      if (evaluated === UNRESOLVED) continue;
      value = evaluated;
    } else {
      value = attr.value;
    }
    addSimple(rawName, value);
  }

  if (className) out.push({ name: 'class', value: className });
  const styleCss = styleEntriesToCss(styleParts);
  if (styleCss) out.push({ name: 'style', value: styleCss });

  const extra = opts.extraAttrs || [];
  if (extra.length) {
    const extraNames = new Set(extra.map((a) => a.name));
    const filtered = out.filter((a) => !extraNames.has(a.name));
    filtered.push(...extra);
    return filtered;
  }
  return out;
}

/**
 * @param {ResolvedAttr[] | null | undefined} attrs
 * @returns {string}
 */
function formatAttrs(attrs) {
  if (!attrs || !attrs.length) return '';
  return attrs.map((attr) => {
    if (attr.value === true) return ` ${attr.name}`;
    if (attr.singleQuote) return ` ${attr.name}='${escapeSingleQuotedAttr(attr.value)}'`;
    return ` ${attr.name}="${escapeHtml(attr.value)}"`;
  }).join('');
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function normalizeSlotKey(value) {
  return String(value ?? '').trim().toLowerCase();
}

/**
 * @template T
 * @param {Record<string, T> | null | undefined} slots
 * @param {string} key
 * @returns {{ value: T } | null}
 */
function findSlotEntry(slots, key) {
  if (!slots) return null;
  if (Object.prototype.hasOwnProperty.call(slots, key)) return { value: slots[key] };
  for (const [slotKey, value] of Object.entries(slots)) {
    if (normalizeSlotKey(slotKey) === key) return { value };
  }
  return null;
}

/**
 * @param {RenderContext} ctx
 * @param {string} key
 * @returns {{ found: true, html: string } | { found: false, html: null }}
 */
function resolveSlotContent(ctx, key) {
  const htmlEntry = findSlotEntry(ctx.slotHtml, key);
  if (htmlEntry) return { found: true, html: htmlEntry.value };
  const propEntry = findSlotEntry(ctx.propSlots, key);
  if (propEntry && propEntry.value != null && typeof propEntry.value !== 'object') {
    return { found: true, html: escapeHtml(String(propEntry.value)) };
  }
  return { found: false, html: null };
}

/**
 * @param {JsxNode} el
 * @param {RenderContext} ctx
 * @returns {string | null}
 */
function getSlotOverride(el, ctx) {
  const slotAttr = findAttribute(el, 'data-slot');
  if (!slotAttr) return null;
  const rawSlot = resolveAttr(slotAttr, ctx);
  let key = normalizeSlotKey(rawSlot);
  if (!key || key === 'true') {
    const nameAttr = findAttribute(el, 'data-slot-name') || findAttribute(el, 'data-label');
    const label = nameAttr ? resolveAttr(nameAttr, ctx) : '';
    key = normalizeSlotKey(label) || 'default';
  }
  const slot = resolveSlotContent(ctx, key);
  return slot.found ? slot.html : null;
}

/** With `slotMarkers`, slot content keeps a layout-neutral wrapper so an editor can tell it from the component's fixed parts. */
/**
 * @param {string} key
 * @param {string} html
 * @param {RenderContext} ctx
 * @returns {string}
 */
function markSlot(key, html, ctx) {
  if (!ctx.slotMarkers || ctx.inSvg) return html;
  return `<div data-slot="${escapeHtml(key)}" style="display: contents;">${html}</div>`;
}

/**
 * @param {JsxNode} el
 * @param {RenderContext} ctx
 * @returns {string}
 */
function renderSlotPlaceholder(el, ctx) {
  const nameAttr = findAttribute(el, 'name');
  const rawName = nameAttr ? resolveAttr(nameAttr, ctx) : 'default';
  const key = normalizeSlotKey(rawName) || 'default';
  const slot = resolveSlotContent(ctx, key);
  if (slot.found) return markSlot(key, slot.html, ctx);
  return markSlot(key, renderNodes(el.children || [], ctx, {}), ctx);
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function renderExpressionValue(value) {
  if (value === UNRESOLVED || value === undefined || value === null || typeof value === 'boolean') return '';
  if (isSafeHtmlValue(value)) return value.html;
  if (Array.isArray(value)) return value.map(renderExpressionValue).join('');
  if (typeof value === 'object') return escapeHtml(JSON.stringify(value));
  return escapeHtml(String(value));
}

/**
 * @param {JsxNode} node
 * @param {RenderContext} ctx
 * @returns {string}
 */
function renderExpressionNode(node, ctx) {
  const raw = String(node.raw ?? '').trim();
  if (!raw) return '';
  if (raw === 'children' || raw === 'props.children') {
    const defaultSlot = findSlotEntry(ctx.slotHtml, 'default');
    if (defaultSlot) return markSlot('default', defaultSlot.value, ctx);
    return markSlot('default', '', ctx);
  }
  if (raw.startsWith('<')) {
    try {
      const ast = parseJsxToAst(raw);
      return renderNodes(ast.children, ctx, {});
    } catch {
      return '';
    }
  }
  /** @param {any} ast @param {Record<string, unknown>} [extraLocals] @returns {string} */
  const renderJsx = (ast, extraLocals) => renderNodes(ast.children || [], {
    ...ctx,
    locals: { ...(ctx.locals || {}), ...(extraLocals || {}) }
  }, {});
  const evaluated = evaluateStatic(raw, {
    props: ctx.props || {},
    locals: ctx.locals || {},
    vars: ctx.vars || {},
    lenient: true,
    renderJsx,
    parseJsx: parseJsxToAst
  });
  const value = evaluated === UNRESOLVED ? node.value : evaluated;
  return renderExpressionValue(value);
}

/**
 * @param {JsxNode} el
 * @param {string} shaderId
 * @param {RenderContext} ctx
 * @param {RenderAttrsOptions} [opts]
 * @returns {string}
 */
function renderShaderElement(el, shaderId, ctx, opts = {}) {
  /** @type {ResolvedAttr[]} */
  const resolved = [];
  const extra = opts.extraAttrs || [];
  const extraNames = new Set(extra.map((a) => a.name));
  let className = '';
  /** @type {unknown} */
  let styleValue = null;
  /** @type {unknown} */
  let id = null;
  /** @type {ResolvedAttr[]} */
  const passthrough = [];

  for (const attr of el.attributes || []) {
    if (!attr || attr.spread) continue;
    const rawName = String(attr.name || '');
    if (!isAttrName(rawName) || /^on/i.test(rawName)) continue;
    if (['angle', 'tilt', 'speed', 'tint', 'intensity', 'scale', 'type'].includes(rawName)) continue;
    const value = attr.expression
      ? evaluateStatic(attr.raw || '', {
        props: ctx.props || {},
        locals: ctx.locals || {},
        vars: ctx.vars || {},
        lenient: Boolean(ctx.lenient),
        parseJsx: parseJsxToAst
      })
      : attr.value;
    if (value === UNRESOLVED || value === undefined) continue;
    const lower = rawName.toLowerCase();
    if (rawName === 'className' || rawName === 'class') {
      if (value != null && typeof value !== 'object') className = String(value).trim();
      continue;
    }
    if (lower === 'style') { styleValue = value; continue; }
    if (lower === 'id') { id = value; continue; }
    if (lower.startsWith('data-') || lower.startsWith('aria-')) {
      if (value != null && typeof value !== 'object') passthrough.push({ name: rawName, value: String(value) });
    }
  }

  /** @param {string} name @returns {unknown} */
  const getProp = (name) => {
    const attr = findAttribute(el, name);
    return attr ? resolveAttr(attr, ctx) : undefined;
  };
  /**
   * @template T
   * @param {unknown} value
   * @param {T} fallback
   * @returns {number | T}
   */
  const numberOr = (value, fallback) => {
    const n = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(n) ? n : fallback;
  };
  const defaults = shaderDefaults(shaderId);
  const angle = numberOr(getProp('angle'), defaults.angle);
  const tilt = numberOr(getProp('tilt'), defaults.tilt);
  const speedRaw = getProp('speed');
  const speed = speedRaw == null ? defaults.speed : numberOr(speedRaw, null);
  const tint = getProp('tint');
  const intensityRaw = getProp('intensity');
  const intensity = intensityRaw == null ? defaults.intensity : numberOr(intensityRaw, null);
  const scaleRaw = getProp('scale');
  const scale = scaleRaw == null ? defaults.scale : numberOr(scaleRaw, null);

  resolved.push({ name: 'data-shader', value: shaderId });
  resolved.push({ name: 'data-shader-angle', value: String(angle) });
  resolved.push({ name: 'data-shader-tilt', value: String(tilt) });
  if (speed != null) resolved.push({ name: 'data-shader-speed', value: String(speed) });
  if (tint != null && String(tint).trim()) resolved.push({ name: 'data-shader-tint', value: String(tint).trim() });
  if (intensity != null) resolved.push({ name: 'data-shader-intensity', value: String(intensity) });
  if (scale != null) resolved.push({ name: 'data-shader-scale', value: String(scale) });
  if (id != null) resolved.push({ name: 'id', value: String(id) });
  if (className) resolved.push({ name: 'class', value: className });
  const styleCss = styleEntriesForShader(styleValue);
  if (styleCss) resolved.push({ name: 'style', value: styleCss });
  for (const attr of passthrough) resolved.push(attr);

  const finalAttrs = resolved.filter((a) => !extraNames.has(a.name));
  finalAttrs.push(...extra);

  const childrenHtml = renderNodes(el.children || [], ctx, {});
  return `<div${formatAttrs(finalAttrs)}><canvas class="paper-gl-canvas" style="width: 100%; height: 100%; display: block;"></canvas>${childrenHtml}</div>`;
}

/**
 * @param {JsxNode} el
 * @param {NonNullable<ReturnType<typeof lookupComponent>>} def
 * @param {RenderContext} ctx
 * @param {RenderAttrsOptions} [opts]
 * @returns {string}
 */
function renderComponentInstance(el, def, ctx, opts = {}) {
  const componentId = String(def.id || def.name || 'component');
  if ((ctx.stack || []).includes(componentId)) {
    throw new Error(`Cyclic component reference: ${componentId}`);
  }
  if ((ctx.depth || 0) >= 12) {
    throw new Error('Component expansion depth exceeded');
  }

  /** @type {Record<string, unknown>} */
  const props = {};
  /** @type {Record<string, ParsedRoot>} */
  const slotPropAsts = {};
  for (const attr of el.attributes || []) {
    if (!attr) continue;
    if (attr.spread) {
      const spread = evaluateStatic(attr.raw || '', {
        props: ctx.props || {},
        locals: ctx.locals || {},
        vars: ctx.vars || {},
        lenient: Boolean(ctx.lenient),
        parseJsx: parseJsxToAst
      });
      if (spread && typeof spread === 'object' && !Array.isArray(spread)) {
        for (const [k, v] of Object.entries(spread)) {
          if (!/^on/i.test(k) && k !== 'slot' && k !== 'key' && k !== 'ref') props[k] = v;
        }
      }
      continue;
    }
    const rawName = String(attr.name || '');
    if (!rawName || rawName === 'slot' || rawName === 'key' || rawName === 'ref') continue;
    if (/^on/i.test(rawName)) continue;
    if (attr.expression) {
      const raw = String(attr.raw ?? '').trim();
      if (raw.startsWith('<')) {
        try {
          const ast = parseJsxToAst(raw);
          slotPropAsts[rawName] = ast;
        } catch {
          // Keep the raw source as a string prop when it is not valid JSX.
        }
        props[rawName] = raw;
        continue;
      }
      const evaluated = evaluateStatic(raw, {
        props: ctx.props || {},
        locals: ctx.locals || {},
        vars: ctx.vars || {},
        lenient: Boolean(ctx.lenient),
        parseJsx: parseJsxToAst
      });
      if (evaluated === UNRESOLVED) continue;
      props[rawName] = evaluated;
    } else {
      props[rawName] = attr.value;
    }
  }

  const template = getComponentTemplate(def);
  /** @type {Record<string, unknown>} */
  const defaults = {
    ...template.defaults,
    ...normalizeDefaults(def.defaults),
    ...normalizeDefaults(def.props)
  };
  /** @type {Record<string, unknown>} */
  const mergedProps = { ...defaults, ...props };

  /** @type {Map<string, JsxNode[]>} */
  const slotNodes = new Map();
  /** @type {JsxNode[]} */
  const defaultChildren = [];
  for (const child of el.children || []) {
    if (child.type === 'text' && !String(child.value ?? '').trim()) continue;
    if (child.type === 'element') {
      const slotAttr = findAttribute(child, 'slot');
      if (slotAttr) {
        const rawSlot = resolveAttr(slotAttr, ctx);
        if (rawSlot !== undefined && rawSlot !== null && String(rawSlot).trim()) {
          const key = normalizeSlotKey(rawSlot);
          const keyNodes = slotNodes.get(key);
          if (keyNodes) keyNodes.push(child);
          else slotNodes.set(key, [child]);
          continue;
        }
      }
    }
    defaultChildren.push(child);
  }

  /** @type {Record<string, string>} */
  const slotHtml = {};
  if (defaultChildren.length) {
    slotHtml.default = renderNodes(defaultChildren, ctx, { omitSlotAttr: true });
  }
  for (const [key, nodes] of slotNodes) {
    slotHtml[key] = renderNodes(nodes, ctx, { omitSlotAttr: true });
  }
  for (const [propName, ast] of Object.entries(slotPropAsts)) {
    const key = normalizeSlotKey(propName);
    if (!Object.prototype.hasOwnProperty.call(slotHtml, key)) {
      slotHtml[key] = renderNodes(ast.children, ctx, { omitSlotAttr: true });
    }
  }

  const propsJson = JSON.stringify(mergedProps);
  const ownPropsJson = JSON.stringify(props); // Without the defaults, so a changed default never replaces a prop that was passed
  /** @type {ResolvedAttr[]} */
  const componentExtra = [
    { name: 'data-component-ref', value: componentId },
    { name: 'data-props', value: propsJson, singleQuote: true },
    { name: 'data-own-props', value: ownPropsJson, singleQuote: true }
  ];

  const declarations = Array.isArray(def.declarations) && def.declarations.length
    ? def.declarations
    : (template.declarations || []);
  const templateComponents = template.ast?.imports && Object.keys(template.ast.imports).length
    ? applyPaperComponentImports(new Map(ctx.components || []), template.ast.imports)
    : ctx.components;
  /** @type {Record<string, unknown>} */
  const propSlots = {};
  for (const [propName, value] of Object.entries(mergedProps)) {
    propSlots[normalizeSlotKey(propName)] = value;
  }
  const templateCtx = {
    ...ctx,
    components: templateComponents,
    props: mergedProps,
    locals: ctx.locals || {},
    depth: (ctx.depth || 0) + 1,
    stack: [...(ctx.stack || []), componentId],
    slotHtml,
    propSlots,
    omitSlotAttr: false,
    inSvg: false,
    lenient: true
  };
  /** @param {any} ast @param {Record<string, unknown>} [extraLocals] @returns {string} */
  const renderJsxForComponent = (ast, extraLocals) => {
    const innerCtx = {
      ...templateCtx,
      locals: { ...(templateCtx.locals || {}), ...(extraLocals || {}) }
    };
    return renderNodes(ast.children || [], innerCtx, {});
  };
  const moduleLocals = evaluateComponentDeclarations(declarations, {
    props: mergedProps,
    locals: ctx.locals || {},
    vars: ctx.vars || {},
    lenient: true,
    renderJsx: renderJsxForComponent
  });
  templateCtx.locals = moduleLocals;

  const children = /** @type {JsxNode[]} */ (template.ast.children || []);
  const meaningful = children.filter((node) => !(node.type === 'text' && !String(node.value ?? '').trim()));

  if (meaningful.length === 1 && meaningful[0].type === 'element') {
    const root = meaningful[0];
    const rootName = root.name || root.tagName || '';
    const rootLower = rootName.toLowerCase();
    const isSlotTag = rootLower === 'slot';
    const isShaderTag = Boolean(SHADER_TAGS[rootName]) || rootName === 'PaperShader';
    const isComponentTag = !isShaderTag && Boolean(lookupComponent(templateComponents, rootName));
    const isUnknownUpper = !isShaderTag && !isComponentTag && /^[A-Z]/.test(rootName);
    if (!isSlotTag && !isShaderTag && !isComponentTag && !isUnknownUpper && !BLOCKED_TAGS.has(rootLower)) {
      return renderElementNode(root, templateCtx, { ...opts, extraAttrs: componentExtra });
    }
  }

  return `<div data-component-ref="${escapeHtml(componentId)}" data-props='${escapeSingleQuotedAttr(propsJson)}' data-own-props='${escapeSingleQuotedAttr(ownPropsJson)}'>${renderNodes(children, templateCtx, {})}</div>`;
}

/**
 * @param {JsxNode} el
 * @param {RenderContext} ctx
 * @param {RenderAttrsOptions} [opts]
 * @returns {string}
 */
function renderElementNode(el, ctx, opts = {}) {
  const name = el.name || el.tagName || el.tag || '';
  if (!name) return renderNodes(el.children || [], ctx, opts);
  const lower = name.toLowerCase();

  if (BLOCKED_TAGS.has(lower)) return '';
  if (lower === 'slot') return renderSlotPlaceholder(el, ctx);

  if (SHADER_TAGS[name]) {
    return renderShaderElement(el, SHADER_TAGS[name], ctx, opts);
  }
  if (name === 'PaperShader') {
    const typeAttr = findAttribute(el, 'type');
    const rawType = typeAttr ? resolveAttr(typeAttr, ctx) : '';
    let shaderId = String(rawType ?? '').trim();
    if (SHADER_TAGS[shaderId]) shaderId = SHADER_TAGS[shaderId];
    else if (SHADER_IDS.includes(shaderId.toLowerCase())) shaderId = shaderId.toLowerCase();
    if (!SHADER_IDS.includes(shaderId)) {
      throw new Error(`Unknown PaperShader type "${String(rawType ?? '')}"`);
    }
    return renderShaderElement(el, shaderId, ctx, opts);
  }

  const compDef = lookupComponent(ctx.components, name);
  if (compDef) return renderComponentInstance(el, compDef, ctx, opts);

  if (/^[A-Z]/.test(name)) {
    // Unregistered custom component: keep its sanitized children, drop the unknown tag.
    return renderNodes(el.children || [], ctx, opts);
  }

  const inSvgHere = Boolean(ctx.inSvg) || lower === 'svg';
  const finalAttrs = collectStandardAttrs(el, ctx, {
    ...opts,
    inSvg: inSvgHere
  });
  const attrs = formatAttrs(finalAttrs);

  const isVoid = VOID_TAGS.has(lower);
  if (isVoid) return `<${lower}${attrs} />`;

  let childrenHtml;
  const bindAttr = findAttribute(el, 'data-prop-bind');
  const boundName = bindAttr ? String(resolveAttr(bindAttr, ctx) ?? '') : '';
  if (boundName && ctx.props && Object.prototype.hasOwnProperty.call(ctx.props, boundName)) {
    const boundValue = ctx.props[boundName];
    if (boundValue !== undefined && boundValue !== null && typeof boundValue !== 'object') {
      childrenHtml = escapeHtml(String(boundValue));
    } else if (boundValue === null) {
      childrenHtml = '';
    } else {
      childrenHtml = renderNodes(el.children || [], { ...ctx, inSvg: inSvgHere }, {});
    }
  } else {
    const slotOverride = getSlotOverride(el, ctx);
    if (slotOverride !== null) {
      childrenHtml = slotOverride;
    } else {
      childrenHtml = renderNodes(el.children || [], { ...ctx, inSvg: inSvgHere }, {});
    }
  }

  if (!childrenHtml && inSvgHere && lower !== 'svg' && lower !== 'g') {
    return `<${name}${attrs} />`;
  }
  const tagOut = inSvgHere ? name : lower;
  return `<${tagOut}${attrs}>${childrenHtml}</${tagOut}>`;
}

/**
 * @param {unknown} node
 * @param {RenderContext} ctx
 * @param {RenderAttrsOptions} [opts]
 * @returns {string}
 */
function renderNode(node, ctx, opts = {}) {
  if (!node) return '';
  if (typeof node === 'string') return escapeHtml(node);
  const n = /** @type {JsxNode} */ (node);
  if (n.type === 'root') return renderNodes(/** @type {JsxNode[]} */ (n.children || []), ctx, opts);
  if (n.type === 'fragment') return renderNodes(/** @type {JsxNode[]} */ (n.children || []), ctx, opts);
  if (n.type === 'text') return escapeHtml(n.value ?? n.text ?? '');
  if (n.type === 'expression') return renderExpressionNode(n, ctx);
  if (n.type === 'element') return renderElementNode(n, ctx, opts);
  return '';
}

/**
 * @param {unknown[] | null | undefined} nodes
 * @param {RenderContext} ctx
 * @param {RenderAttrsOptions} [opts]
 * @returns {string}
 */
function renderNodes(nodes, ctx, opts = {}) {
  if (!Array.isArray(nodes)) return '';
  let out = '';
  for (const node of nodes) out += renderNode(node, ctx, opts);
  return out;
}

/**
 * Convert JSX (or HTML-like JSX) source or a parsed AST into sanitized HTML.
 * @param {string | { type?: string, children?: Array<object>, imports?: Record<string, unknown> }} input JSX source or a parsed AST from `parseJsxToAst`.
 * @param {{
 *   components?: unknown,
 *   imports?: Record<string, unknown>,
 *   props?: Record<string, unknown>,
 *   locals?: Record<string, unknown>,
 *   vars?: Record<string, unknown>,
 *   slotHtml?: Record<string, string>,
 *   propSlots?: Record<string, unknown>,
 *   slotMarkers?: boolean
 * }} [options]
 * @returns {string}
 */
export function jsxToSafeHtml(input, options = {}) {
  const ast = typeof input === 'string' ? parseJsxToAst(input) : input;
  if (!ast || typeof ast !== 'object') throw new JsxParseError('Expected JSX source or AST');
  const components = normalizeComponentsCollection(options.components);
  const imports = { ...(options.imports && typeof options.imports === 'object' ? options.imports : {}), ...(ast.imports && typeof ast.imports === 'object' ? ast.imports : {}) };
  if (Object.keys(imports).length) applyPaperComponentImports(components, imports);
  /** @type {RenderContext} */
  const ctx = {
    components,
    props: options.props && typeof options.props === 'object' ? options.props : {},
    locals: options.locals && typeof options.locals === 'object' ? options.locals : {},
    vars: options.vars && typeof options.vars === 'object' ? options.vars : {},
    slotHtml: options.slotHtml || {},
    propSlots: options.propSlots || {},
    depth: 0,
    stack: [],
    inSvg: false,
    omitSlotAttr: false,
    slotMarkers: Boolean(options.slotMarkers)
  };
  return renderNode(ast, ctx, {});
}
