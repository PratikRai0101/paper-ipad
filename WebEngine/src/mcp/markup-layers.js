/**
 * DOM-free page markup model used by the MCP dispatcher when no canvas adapter is attached.
 * Also contains the no-DOM rich-text sanitizer for set_text_content's fallback path.
 */

import { camel, escapeHtml, splitTopLevel } from '../codegen.js';
import { isReservedId } from '../document.js';
import { jsxToSafeHtml, SHADER_IDS, SHADER_TAGS } from '../jsx-parser.js';
import { componentPropsError } from './component-source.js';
import { wildcardMatch } from './results.js';
import { has } from './validate.js';

/** @typedef {import('../document.js').PaperDocument} PaperDocument */
/** @typedef {import('../document/pages.js').Page} Page */
/** @typedef {import('../document/components.js').ComponentRecord} ComponentRecord */
/**
 * @typedef {Object} MarkupNode
 * @property {string} tag
 * @property {string} [name]
 * @property {Map<string, string>} attrs
 * @property {MarkupNode[]} children
 * @property {MarkupNode | null} parent
 * @property {number} start
 * @property {number} openEnd
 * @property {number} closeStart
 * @property {number} end
 * @property {boolean} [selfClosed]
 */
/** @typedef {{ page: Page, node: MarkupNode, isPage?: boolean }} NodeTarget */
/** @typedef {{ styleName?: string, styleValue?: string }} StyleFilter */

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const CHILDLESS_TAGS = new Set([...VOID_TAGS, 'svg', 'video', 'canvas']);
/** @type {Record<string, string>} */
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: '\u00A0' };
const UNITLESS = /^(?:opacity|z-index|flex|flex-grow|flex-shrink|order|font-weight|line-height|zoom|scale|aspect-ratio|column-count|orphans|widows|grid-(?:row|column|area).*|(?:fill|stroke|stop|flood)-opacity|animation-iteration-count|-webkit-line-clamp|--.*)$/;
/** @param {string} prop @returns {string} */
const kebab = (prop) => (prop.startsWith('--') ? prop : prop.replace(/^(webkit|moz)(?=[A-Z])/i, '-$1').replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`).toLowerCase());

/** @param {unknown} text @returns {string} */
const decodeHtml = (text) => String(text ?? '').replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => {
  if (name) return ENTITIES[name.toLowerCase()] ?? all;
  const code = parseInt(hex ?? dec, hex ? 16 : 10);
  return code <= 0x10FFFF ? String.fromCodePoint(code) : all;
});
/** @param {unknown} html @returns {string} */
export const plainText = (html) => decodeHtml(String(html ?? '').replace(/<!--[\s\S]*?-->|<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

/**
 * Where every element of some markup starts and ends. `attrs` holds the attributes as they are written, still encoded.
 * @param {string} html
 * @returns {MarkupNode}
 */
function parseMarkup(html) {
  /** @type {MarkupNode} */
  const root = { tag: '', attrs: new Map(), children: [], parent: null, start: 0, openEnd: 0, closeStart: html.length, end: html.length };
  /** @type {MarkupNode} */
  let open = root;
  for (const match of html.matchAll(/<!--[\s\S]*?-->|<(\/?)([a-z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/gi)) {
    const [text, closing, name, rest] = match;
    if (!name) continue;
    const tag = name.toLowerCase();
    const index = /** @type {number} */ (match.index);
    const end = index + text.length;
    if (closing) {
      let target = open;
      while (target !== root && target.tag !== tag) target = /** @type {MarkupNode} */ (target.parent);
      if (target === root) continue;
      for (; open !== target; open = /** @type {MarkupNode} */ (open.parent)) open.closeStart = open.end = index;
      target.closeStart = index;
      target.end = end;
      open = /** @type {MarkupNode} */ (target.parent);
      continue;
    }
    /** @type {Map<string, string>} */
    const attrs = new Map();
    for (const [, key, double, single, bare] of rest.matchAll(/([^\s=/"'>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) attrs.set(key, double ?? single ?? bare ?? '');
    /** @type {MarkupNode} */
    const node = { tag, name, attrs, children: [], parent: open, start: index, openEnd: end, closeStart: end, end };
    open.children.push(node);
    node.selfClosed = /\/\s*$/.test(rest);
    if (!VOID_TAGS.has(tag) && !node.selfClosed) open = node;
  }
  for (; open !== root; open = /** @type {MarkupNode} */ (open.parent)) open.closeStart = open.end = html.length;
  return root;
}

/**
 * @param {MarkupNode} node
 * @param {string} name
 * @returns {string | null}
 */
const attr = (node, name) => (node.attrs.has(name) ? decodeHtml(node.attrs.get(name)) : null);
/** @param {MarkupNode} node @returns {string | null} */
export const nodeIdOf = (node) => attr(node, 'data-node-id');
/** @param {MarkupNode} node @returns {string[]} */
const classesOf = (node) => (attr(node, 'class') || '').split(/\s+/).filter(Boolean);
/** @param {MarkupNode} node @returns {boolean} */
export const isBoard = (node) => classesOf(node).includes('paper-artboard');
/**
 * Parts of the app that sit between the layers
 * @param {MarkupNode} node
 * @returns {boolean}
 */
const isChrome = (node) => node.tag === 'canvas' || node.attrs.has('data-shader-chip') || classesOf(node).some((name) => name === 'ab-label' || name === 'comment-pin');

/**
 * @param {MarkupNode} node
 * @returns {Generator<MarkupNode>}
 */
function* descendants(node) {
  for (const child of node.children) {
    if (isChrome(child)) continue;
    yield child;
    if (child.tag !== 'svg') yield* descendants(child);
  }
}

/**
 * The nearest elements below a node that have an id
 * @param {MarkupNode} node
 * @returns {MarkupNode[]}
 */
export const layersOf = (node) => (node.tag === 'svg' ? [] : node.children.filter((child) => !isChrome(child))
  .flatMap((child) => (nodeIdOf(child) ? [child] : layersOf(child))));

/**
 * The opening tag again, with some attributes changed. null removes one.
 * @param {MarkupNode} node
 * @param {Record<string, string | null>} changes
 * @returns {string}
 */
function openingTag(node, changes) {
  const attrs = new Map(node.attrs);
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) attrs.delete(key);
    else attrs.set(key, escapeHtml(value));
  }
  const written = [...attrs].map(([key, value]) => ` ${key}="${value.replace(/"/g, '&quot;')}"`).join('');
  return `<${node.name}${written}${node.selfClosed ? ' /' : ''}>`;
}

/**
 * @param {string | null | undefined} css
 * @returns {Map<string, string>}
 */
const readStyle = (css) => new Map(/** @type {Array<[string, string]>} */ (splitTopLevel(css || '', ';').map((part) => {
  const colon = part.indexOf(':');
  return [part.slice(0, colon).trim(), part.slice(colon + 1).trim()];
}).filter(([prop, value]) => prop && value)));
/**
 * @param {Map<string, string>} style
 * @returns {string | null}
 */
const writeStyle = (style) => [...style].map(([prop, value]) => `${prop}: ${value};`).join(' ') || null;

/**
 * Styles from an agent as CSS declarations. Refuses what the sanitizer would drop.
 * @param {Record<string, any>} styles
 * @returns {Array<[string, string | null]>}
 */
export function cleanStyles(styles) {
  return Object.entries(styles).map(([key, value]) => {
    const prop = kebab(key);
    const text = typeof value === 'number' && value !== 0 && !UNITLESS.test(prop) ? `${value}px` : String(value).trim();
    if (!text) return /** @type {[string, string | null]} */ ([prop, null]);
    const kept = /^(?:--)?[\w-]+$/.test(prop)
      ? readStyle(attr(parseMarkup(jsxToSafeHtml(`<i style="${escapeHtml(`${prop}: ${text}`)}"></i>`)).children[0], 'style'))
      : new Map();
    if (kept.size !== 1 || !kept.has(prop)) throw new Error(`Nothing was changed. Not valid CSS here: ${key}: ${value}`);
    return /** @type {[string, string | null]} */ ([prop, /** @type {string} */ (kept.get(prop))]);
  });
}

/**
 * @param {Map<string, string>} style
 * @param {Array<[string, string | null]>} declarations
 * @returns {Map<string, string>}
 */
function applyCss(style, declarations) {
  for (const [prop, value] of declarations) {
    if (value === null) style.delete(prop);
    else style.set(prop, value);
  }
  return style;
}

export const INLINE_TEXT_TAGS = new Set(['b', 'strong', 'em', 'i', 'span', 'a', 'code', 'small', 'mark', 'br']);
export const RICH_TEXT_TAGS = new Set(['b', 'strong', 'i', 'em', 'u', 's', 'span', 'a', 'code', 'small', 'sub', 'sup', 'mark', 'br', 'p']);
export const RICH_TEXT_DROP = new Set([
  'img', 'svg', 'canvas', 'video', 'audio', 'iframe', 'object', 'embed', 'picture', 'source', 'input',
  'textarea', 'select', 'button', 'form', 'template', 'script', 'style', 'link', 'meta', 'hr'
]);
export const RICH_TEXT_STYLES = new Set([
  'color', 'font', 'font-family', 'font-size', 'font-weight', 'font-style', 'font-variant',
  'letter-spacing', 'line-height', 'text-transform', 'text-decoration', 'text-decoration-color',
  'text-decoration-style', 'text-underline-offset', 'background-clip', '-webkit-background-clip',
  '-webkit-text-fill-color', '-webkit-text-stroke', '-webkit-text-stroke-width', '-webkit-text-stroke-color',
  'white-space', 'opacity'
]);

/**
 * Keeps only rich-text-safe CSS declarations, as a style attribute value, or null when none are left.
 * @param {string | null | undefined} raw
 * @returns {string | null}
 */
export function filterRichTextStyle(raw) {
  /** @type {string[]} */
  const kept = [];
  for (const decl of splitTopLevel(raw || '', ';')) {
    const colon = decl.indexOf(':');
    if (colon <= 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const value = decl.slice(colon + 1).trim();
    if (!value || !RICH_TEXT_STYLES.has(prop)) continue;
    if (/url\s*\(|expression\s*\(|javascript:|vbscript:|@import|-moz-binding|behavior\s*:/i.test(value)) continue;
    kept.push(`${prop}: ${value}`);
  }
  return kept.length ? `${kept.join('; ')};` : null;
}

/**
 * Strips block tags and non-text CSS from rich HTML sent to set_text_content, without a DOM.
 * @param {unknown} html
 * @returns {string}
 */
export function sanitizeRichTextHtml(html) {
  const source = String(html ?? '');
  const root = parseMarkup(source);
  /** @param {MarkupNode} container @returns {string} */
  const childrenHtml = (container) => {
    let out = '';
    let cursor = container.openEnd;
    for (const child of container.children) {
      out += source.slice(cursor, child.start);
      out += nodeHtml(child);
      cursor = child.end;
    }
    out += source.slice(cursor, container.closeStart);
    return out;
  };
  /** @param {MarkupNode} node @returns {string} */
  const nodeHtml = (node) => {
    if (RICH_TEXT_DROP.has(node.tag)) return '';
    const inner = childrenHtml(node);
    if (!RICH_TEXT_TAGS.has(node.tag)) return inner;
    /** @type {string[]} */
    const attrs = [];
    if (node.tag === 'a') {
      for (const name of ['href', 'target', 'rel']) {
        const value = attr(node, name);
        if (value != null) attrs.push(`${name}="${escapeHtml(value)}"`);
      }
    }
    const style = filterRichTextStyle(attr(node, 'style'));
    if (style) attrs.push(`style="${escapeHtml(style)}"`);
    const joined = attrs.length ? ` ${attrs.join(' ')}` : '';
    if (VOID_TAGS.has(node.tag)) return `<${node.tag}${joined} />`;
    return `<${node.tag}${joined}>${inner}</${node.tag}>`;
  };
  return childrenHtml(root);
}

/**
 * @param {string} html
 * @param {MarkupNode} node
 * @returns {boolean}
 */
function hasDirectTextNode(html, node) {
  let cursor = node.openEnd;
  /** @param {unknown} chunk @returns {boolean} */
  const isText = (chunk) => Boolean(decodeHtml(String(chunk).replace(/<!--[\s\S]*?-->/g, '')).trim());
  for (const child of node.children) {
    if (isText(html.slice(cursor, child.start))) return true;
    cursor = child.end;
  }
  return isText(html.slice(cursor, node.closeStart));
}

/**
 * The node's text with app chrome, such as artboard labels and shader chips, left out.
 * @param {string} html
 * @param {MarkupNode} container
 * @returns {string}
 */
function contentText(html, container) {
  let out = '';
  let cursor = container.openEnd;
  for (const child of container.children) {
    out += html.slice(cursor, child.start);
    cursor = child.end;
    if (!isChrome(child) && !VOID_TAGS.has(child.tag) && !CHILDLESS_TAGS.has(child.tag)) out += contentText(html, child);
  }
  out += html.slice(cursor, container.closeStart);
  return out;
}

/**
 * @param {string | null | undefined} value
 * @returns {number | null}
 */
const pxOf = (value) => (/^-?[\d.]+(?:px)?$/.test(value ?? '') ? parseFloat(/** @type {string} */ (value)) : null);

/** Layers of a document that has no canvas: reads and edits the markup of its pages */
export class MarkupLayers {
  /** @param {PaperDocument} doc */
  constructor(doc) { this.doc = doc; }

  /** @returns {Page[]} */
  pages() { return this.doc.pages.filter((page) => !page.divider); }

  /** @param {unknown} [pageId] @returns {Page} */
  page(pageId) {
    const page = this.doc.getPage(pageId ?? this.doc.activePageId);
    if (!page) throw new Error(`Page not found: ${pageId}`);
    if (page.divider) throw new Error(`"${page.title}" is a divider, not a page.`);
    return page;
  }

  /** @param {Page} page @returns {MarkupNode} */
  root(page) { return parseMarkup(page.html || ''); }

  /** @param {string} nodeId @returns {NodeTarget | null} */
  lookup(nodeId) {
    for (const page of this.pages()) {
      if (!page.html?.includes('data-node-id')) continue;
      for (const node of descendants(this.root(page))) if (nodeIdOf(node) === nodeId) return { page, node };
    }
    return null;
  }

  /** @param {string} nodeId @returns {NodeTarget} */
  find(nodeId) {
    const found = this.lookup(nodeId.trim());
    if (!found) throw new Error(`Node not found: ${nodeId}`);
    return found;
  }

  /** @returns {Set<string>} */
  ids() {
    return new Set(/** @type {string[]} */ (this.pages().flatMap((page) => [...descendants(this.root(page))].map(nodeIdOf).filter(Boolean))));
  }

  /**
   * Replaces part of a page's markup
   * @param {Page} page
   * @param {number} start
   * @param {number} end
   * @param {string} text
   * @returns {void}
   */
  splice(page, start, end, text) {
    this.doc.setPageHtml(page.id, page.html.slice(0, start) + text + page.html.slice(end));
  }

  /**
   * @param {NodeTarget} target
   * @param {Record<string, string | null>} changes
   * @returns {void}
   */
  setAttrs({ page, node }, changes) { this.splice(page, node.start, node.openEnd, openingTag(node, changes)); }

  /** @param {NodeTarget} target @returns {string} */
  outer({ page, node }) { return page.html.slice(node.start, node.end); }

  /** @param {NodeTarget} target @returns {string} */
  inner({ page, node }) { return page.html.slice(node.openEnd, node.closeStart); }

  /**
   * Gives every layer in some new markup an id no other layer has. `fresh` renews the ones it came with.
   * @param {string} html
   * @param {boolean} [fresh]
   * @returns {{ html: string, idMap: Record<string, string>, roots: Array<string | null> }}
   */
  withIds(html, fresh = false) {
    const used = this.ids();
    /** @type {Record<string, string>} */
    const idMap = {};
    let n = 0;
    let out = html;
    /** @type {Array<[MarkupNode, string]>} */
    const renamed = [];
    for (const node of descendants(parseMarkup(html))) {
      const id = nodeIdOf(node);
      if (id && !fresh && !used.has(id) && !isReservedId(id)) { used.add(id); continue; }
      do n += 1; while (used.has(`mcp-${n}`));
      const nextId = `mcp-${n}`;
      used.add(nextId);
      if (id) idMap[id] = nextId;
      renamed.push([node, nextId]);
    }
    for (const [node, id] of renamed.reverse()) out = out.slice(0, node.start) + openingTag(node, { 'data-node-id': id }) + out.slice(node.openEnd);
    return { html: out, idMap, roots: layersOf(parseMarkup(out)).map(nodeIdOf) };
  }

  /** @param {NodeTarget} target @returns {Record<string, any>} */
  describe({ page, node }) {
    const ref = attr(node, 'data-component-ref');
    const comp = ref ? this.doc.getComponent(ref) : null;
    const kids = layersOf(node);
    const style = readStyle(attr(node, 'style'));
    const label = attr(node, 'data-label') || comp?.name || node.tag;
    const contentChildren = node.children.filter((child) => !isChrome(child));
    const mixedInlineText = kids.length > 0 && hasDirectTextNode(page.html, node) && contentChildren.length > 0
      && contentChildren.every((child) => INLINE_TEXT_TAGS.has(child.tag));
    const text = CHILDLESS_TAGS.has(node.tag) || (kids.length && !mixedInlineText) ? '' : plainText(contentText(page.html, node));
    const shader = attr(node, 'data-shader');
    let parent = /** @type {MarkupNode} */ (node.parent);
    while (parent.parent && !nodeIdOf(parent)) parent = /** @type {MarkupNode} */ (parent.parent);
    const type = attr(node, 'data-slot') ? 'slot' : comp ? 'component-instance' : isBoard(node) ? 'artboard' : shader ? 'shader'
      : node.tag === 'img' ? 'image' : node.tag === 'svg' ? 'svg' : text ? 'text' : 'frame';
    const size = Object.fromEntries([['x', 'left'], ['y', 'top'], ['width', 'width'], ['height', 'height']]
      .map(([key, prop]) => [key, pxOf(style.get(prop))]).filter(([, value]) => value !== null));
    return {
      nodeId: nodeIdOf(node), name: label, label, type, tag: node.tag, pageId: page.id, parentId: nodeIdOf(parent) || page.id,
      ...size,
      ...(text && { text: text.slice(0, 200), textContent: text.slice(0, 200) }),
      ...(shader && { shader }),
      ...(comp && { componentId: comp.id, component: comp.name, props: this.instanceProps(node, 'data-props') }),
      childCount: kids.length, childIds: kids.map(nodeIdOf)
    };
  }

  /** @param {MarkupNode} node @param {string} name @returns {any} */
  instanceProps(node, name) {
    try { return JSON.parse(attr(node, name) || '{}'); } catch { return {}; }
  }

  /** @param {{ node: MarkupNode }} target @returns {Record<string, string>} */
  styles({ node }) {
    return Object.fromEntries([...readStyle(attr(node, 'style'))].map(([prop, value]) => [prop.startsWith('--') ? prop : camel(prop), value]));
  }

  /**
   * A node, or a whole page as if it were one
   * @param {string} id
   * @returns {NodeTarget | null}
   */
  target(id) {
    const page = this.doc.getPage(id);
    return page && !page.divider ? { page, node: this.root(page), isPage: true } : this.lookup(id);
  }

  /**
   * @param {NodeTarget} target
   * @param {number} depth
   * @returns {Record<string, any>}
   */
  summary({ page, node, isPage }, depth) {
    const kids = layersOf(node);
    /** @type {Record<string, any>} */
    const about = isPage ? { nodeId: page.id, name: page.title, type: 'page', pageId: page.id } : this.describe({ page, node });
    delete about.childIds;
    return depth <= 0
      ? { ...about, ...(kids.length && { truncatedChildrenCount: kids.length }) }
      : { ...about, children: kids.map((kid) => this.summary({ page, node: kid }, depth - 1)) };
  }

  /**
   * @param {{
   *   name?: string,
   *   textValue?: string,
   *   filters?: StyleFilter[],
   *   componentId?: string,
   *   nodeId?: string,
   *   pageId?: string
   * }} options
   * @returns {Array<Record<string, any>>}
   */
  search({ name, textValue, filters = [], componentId, nodeId, pageId }) {
    const scopes = nodeId ? [this.target(nodeId) ?? this.find(nodeId)] : (pageId ? [this.page(pageId)] : this.pages()).map((page) => ({ page, node: this.root(page) }));
    const nodes = scopes.flatMap(({ page, node }) => [...(nodeIdOf(node) ? [node] : []), ...descendants(node)].map((item) => ({ page, node: item })));
    return nodes.filter((item) => nodeIdOf(item.node)).map((item) => ({ item, info: this.describe(item) })).filter(({ item, info }) => {
      if (name && !wildcardMatch(name, info.name)) return false;
      if (textValue && !(info.text && wildcardMatch(textValue, info.text))) return false;
      if (componentId && info.componentId !== componentId && info.component !== componentId) return false;
      const style = [...readStyle(attr(item.node, 'style'))];
      /** @param {string | undefined} styleName @param {string} prop @returns {boolean} */
      const nameMatch = (styleName, prop) => {
        if (!styleName) return true;
        if (wildcardMatch(styleName, prop) || wildcardMatch(styleName, camel(prop))) return true;
        const wanted = kebab(styleName);
        if (!styleName.includes('*') && wanted.startsWith(`${prop}-`)) return true;
        return false;
      };
      /** @param {unknown} styleValue @returns {string} */
      const tokenOf = (styleValue) => {
        const raw = String(styleValue ?? '').trim();
        const match = raw.match(/^var\(\s*(--[\w-]+)\s*\)$/);
        return match ? match[1] : raw;
      };
      return filters.every(({ styleName, styleValue }) => {
        const token = styleValue != null && tokenOf(styleValue).startsWith('--') ? tokenOf(styleValue) : null;
        return style.some(([prop, value]) => {
          if (!nameMatch(styleName, prop)) return false;
          if (!styleValue) return true;
          if (token) return value.includes(token);
          return wildcardMatch(styleValue, value);
        });
      });
    }).map(({ info }) => info);
  }

  /* ── editing ── */

  /** @param {Page} page @returns {{ left: number, top: number }} */
  freeSpot(page) {
    const boards = this.root(page).children.filter(isBoard).map((node) => readStyle(attr(node, 'style')));
    if (!boards.length) return { left: 60, top: 60 };
    return {
      left: Math.max(...boards.map((style) => (pxOf(style.get('left')) || 0) + (pxOf(style.get('width')) || 390))) + 40,
      top: Math.min(...boards.map((style) => pxOf(style.get('top')) || 0))
    };
  }

  /**
   * @param {Page} page
   * @param {{ id?: string, name?: string, x?: number, y?: number, declarations?: Array<[string, string | null]>, html?: string }} options
   * @returns {{ nodeId: string, html: string }}
   */
  addBoard(page, { id, name = 'Artboard', x, y, declarations = [], html = '' }) {
    if (id && this.ids().has(id)) throw new Error(`A node with id "${id}" already exists.`);
    const spot = this.freeSpot(page);
    const style = applyCss(new Map([
      ['left', `${x ?? spot.left}px`], ['top', `${y ?? spot.top}px`], ['width', '390px'], ['background-color', '#FFFFFF'], ['display', 'flex'], ['flex-direction', 'column']
    ]), declarations);
    const shell = `<article class="paper-artboard"${id ? ` data-node-id="${escapeHtml(id)}"` : ''} data-label="${escapeHtml(name)}" style="${escapeHtml(writeStyle(style))}">${html}</article>`;
    const made = this.withIds(shell);
    const before = page.html?.trim() ? `${page.html}\n` : '';
    this.doc.setPageHtml(page.id, before + made.html);
    return { nodeId: /** @type {string} */ (made.roots[0]), html: made.html };
  }

  /** @param {string} nodeId @param {Record<string, any>} styles @returns {Record<string, any>} */
  setStyles(nodeId, styles) {
    const declarations = cleanStyles(styles);
    const found = this.find(nodeId);
    this.setAttrs(found, { style: writeStyle(applyCss(readStyle(attr(found.node, 'style')), declarations)) });
    return { nodeId, styles };
  }

  /**
   * What an element holds besides layers, which stays when its content is replaced
   * @param {NodeTarget} target
   * @returns {string}
   */
  chromeOf({ page, node }) { return node.children.filter(isChrome).map((child) => page.html.slice(child.start, child.end)).join(''); }

  /** @param {string} nodeId @param {unknown} html @returns {{ nodeId: string, text: string }} */
  setText(nodeId, html) {
    const found = this.find(nodeId);
    if (CHILDLESS_TAGS.has(found.node.tag)) throw new Error(`${nodeId} is a <${found.node.tag}>, which has no text.`);
    const source = html == null ? '' : String(html);
    const markup = /<[a-z!/]/i.test(source);
    if (layersOf(found.node).length && !markup) throw new Error(`${nodeId} contains other layers. Set the text of the layer inside it: ${layersOf(found.node).map(nodeIdOf).join(', ')}`);
    const content = markup ? this.withIds(sanitizeRichTextHtml(jsxToSafeHtml(source))).html : escapeHtml(source);
    this.splice(found.page, found.node.openEnd, found.node.closeStart, this.chromeOf(found) + content);
    return { nodeId, text: plainText(content) };
  }

  /** @param {string} nodeId @param {string} name @returns {void} */
  rename(nodeId, name) {
    if (!name.trim()) throw new Error('A layer name can\'t be empty.');
    const found = this.find(nodeId);
    const tab = found.node.children.find((child) => classesOf(child).includes('ab-label'));
    if (tab) this.splice(found.page, tab.openEnd, tab.closeStart, escapeHtml(name.trim()));
    this.setAttrs(found, { 'data-label': name.trim() });
  }

  /** @param {string} nodeId @returns {void} */
  remove(nodeId) {
    const { page, node } = this.find(nodeId);
    this.splice(page, node.start, node.end, '');
  }

  /**
   * Where children of a node go: into the slot, for a component instance
   * @param {NodeTarget} target
   * @param {string | null} [slot]
   * @returns {NodeTarget}
   */
  container(target, slot) {
    if (target.isPage) return target;
    const { page, node } = target;
    if (CHILDLESS_TAGS.has(node.tag)) throw new Error(`A <${node.tag}> can't hold other layers.`);
    if (!attr(node, 'data-component-ref')) {
      if (slot) throw new Error(`Slot "${slot}" not found: target ${nodeIdOf(node)} is not a component instance.`);
      return target;
    }
    const slots = [...descendants(node)].filter((item) => attr(item, 'data-slot'));
    /** @param {string[]} names @returns {MarkupNode | undefined} */
    const named = (names) => slots.find((item) => names.includes(/** @type {string} */ (attr(item, 'data-slot'))));
    const wanted = slot ? named(/^(?:default|children)$/.test(slot) ? ['default', 'children'] : [slot]) : named(['default', 'children']) ?? (slots.length === 1 ? slots[0] : null);
    if (slot && !wanted) throw new Error(`Slot "${slot}" not found on component instance ${nodeIdOf(node)}.`);
    return wanted ? { page, node: wanted } : target;
  }

  /** Markup of a layer for its new place: artboards have a position on the page, other layers don't */
  /**
   * @param {string} html
   * @param {Page} page
   * @param {{ onPage: boolean, name?: string | null }} options
   * @returns {string}
   */
  fitted(html, page, { onPage, name }) {
    const [node] = parseMarkup(html).children;
    if (!node || onPage === isBoard(node)) return html;
    const style = readStyle(attr(node, 'style'));
    for (const prop of ['left', 'top', 'position']) style.delete(prop);
    if (onPage) {
      const { left, top } = this.freeSpot(page);
      applyCss(style, [['left', `${left}px`], ['top', `${top}px`]]);
    }
    const classes = classesOf(node).filter((item) => item !== 'paper-artboard').concat(onPage ? 'paper-artboard' : []);
    /** @type {Record<string, string | null>} */
    const changes = { class: classes.join(' ') || null, style: writeStyle(style) };
    if (onPage) changes['data-label'] = attr(node, 'data-label') || name || 'Frame';
    return openingTag(node, changes) + html.slice(node.openEnd);
  }

  /**
   * @param {NodeTarget} target
   * @param {string} html
   * @param {number} [index]
   * @returns {void}
   */
  insert(target, html, index = Infinity) {
    const kids = layersOf(target.node);
    const at = index < kids.length ? kids[index].start : target.node.closeStart;
    this.splice(target.page, at, at, html);
  }

  /**
   * @param {{ targetNodeId: string, mode?: string, slot?: string | null }} options
   * @param {string} safeHtml
   * @returns {Record<string, any>}
   */
  write({ targetNodeId, mode, slot }, safeHtml) {
    const target = this.target(targetNodeId.trim()) ?? this.find(targetNodeId);
    const { page, node, isPage } = target;
    if (!safeHtml.trim()) throw new Error('There was nothing to draw in that markup.');
    if (isPage) {
      const made = this.withIds(safeHtml);
      const [only] = parseMarkup(made.html).children;
      if (made.roots.length === 1 && only.attrs.has('data-component-ref') && only.end - only.start === made.html.trim().length) {
        const html = this.fitted(made.html, page, { onPage: true, name: this.doc.getComponent(attr(only, 'data-component-ref'))?.name });
        this.doc.setPageHtml(page.id, page.html?.trim() ? `${page.html}\n${html}` : html);
        return { nodeId: made.roots[0], nodeIds: made.roots, pageId: page.id, html };
      }
      const board = this.addBoard(page, { html: safeHtml });
      return { nodeId: board.nodeId, nodeIds: [board.nodeId], pageId: page.id, html: board.html };
    }
    const about = { pageId: page.id };
    if (slot || mode !== 'replace') {
      const place = this.container(target, slot);
      const made = this.withIds(safeHtml);
      // Whatever a slot shows by default makes way for the first thing written into it
      if (place.node !== node && (mode === 'replace' || !this.customSlots(target).has(attr(place.node, 'data-slot')))) {
        this.splice(page, place.node.openEnd, place.node.closeStart, made.html);
      } else this.insert(place, made.html);
      return { nodeId: made.roots[0] ?? targetNodeId, nodeIds: made.roots, parentId: targetNodeId, ...(slot && { slot }), ...about, html: made.html };
    }
    this.splice(page, node.start, node.end, '');
    const made = this.withIds(safeHtml);
    let html = made.html;
    let ids = made.roots;
    if (isBoard(node)) {
      // An artboard's place is taken by another artboard, at the same spot
      const style = readStyle(attr(node, 'style'));
      const single = ids.length === 1 && parseMarkup(html).children.length === 1;
      if (single) {
        html = this.fitted(html, page, { onPage: true, name: attr(node, 'data-label') });
        const [board] = parseMarkup(html).children;
        const kept = readStyle(attr(board, 'style'));
        for (const prop of ['width', 'height', 'min-height', 'background-color', 'background']) {
          if (style.get(prop) && !kept.get(prop)) kept.set(prop, /** @type {string} */ (style.get(prop)));
        }
        html = openingTag(board, { style: writeStyle(kept) }) + html.slice(board.openEnd);
      } else html = `${openingTag(node, {})}${html}</${node.name}>`;
      const [board] = parseMarkup(html).children;
      const next = applyCss(readStyle(attr(board, 'style')), ['left', 'top'].map((prop) => [prop, style.get(prop) ?? null]));
      html = openingTag(board, { style: writeStyle(next) }) + html.slice(board.openEnd);
      ids = [nodeIdOf(board)];
    }
    this.splice(page, node.start, node.start, html);
    return { nodeId: ids[0] ?? null, nodeIds: ids, replacedNodeId: targetNodeId, ...about, html };
  }

  /**
   * @param {{ id: string, parentId?: string | null }} options
   * @returns {Record<string, any>}
   */
  duplicate({ id, parentId }) {
    const source = this.find(id);
    const copy = this.withIds(this.outer(source), true);
    const parent = parentId ? this.target(parentId.trim()) ?? this.find(parentId) : null;
    let { html } = copy;
    if (isBoard(source.node) && (!parent || parent.isPage)) {
      const page = parent?.page ?? source.page;
      const { left, top } = this.freeSpot(page);
      const [node] = parseMarkup(html).children;
      html = openingTag(node, {
        'data-label': `${attr(node, 'data-label') || 'Frame'} Copy`,
        style: writeStyle(applyCss(readStyle(attr(node, 'style')), [['left', `${left}px`], ['top', `${top}px`]]))
      }) + html.slice(node.openEnd);
    } else if (parent) html = this.fitted(html, parent.page, { onPage: Boolean(parent.isPage) });
    if (parent) this.insert(this.container(parent), html);
    else this.splice(source.page, source.node.end, source.node.end, html);
    const nodeId = copy.idMap[id];
    return { result: { sourceId: id, nodeId, parentId: this.describe(this.find(nodeId)).parentId }, idMap: copy.idMap };
  }

  /**
   * @param {{ nodeId: string, before?: string | null, after?: string | null, parentId?: string | null, index?: number }} options
   * @returns {Record<string, any>}
   */
  move({ nodeId, before, after, parentId, index }) {
    const source = this.find(nodeId);
    const anchorId = /** @type {string} */ (before ?? after ?? parentId);
    const anchor = before ?? after ? this.find(anchorId) : this.target(anchorId.trim()) ?? this.find(anchorId);
    if (before === nodeId || after === nodeId) throw new Error('Cannot move a node relative to itself.');
    if (anchor.page === source.page && !anchor.isPage && anchor.node.start >= source.node.start && anchor.node.end <= source.node.end) {
      throw new Error('A layer can\'t be moved into itself.');
    }
    if (parentId && !anchor.isPage) this.container(anchor);
    const oldParent = this.describe(source).parentId;
    const html = this.outer(source);
    this.splice(source.page, source.node.start, source.node.end, '');
    // Offsets have shifted, so the destination is looked up again
    const place = parentId ? this.container(/** @type {NodeTarget} */ (this.target(anchorId.trim()))) : this.find(anchorId);
    const onPage = parentId ? Boolean(place.isPage) : !(/** @type {MarkupNode} */ (place.node.parent)).parent;
    const fitted = this.fitted(html, place.page, { onPage });
    if (parentId) this.insert(place, fitted, index);
    else {
      const offset = before ? place.node.start : place.node.end;
      this.splice(place.page, offset, offset, fitted);
    }
    const now = this.describe(this.find(nodeId));
    const parentTarget = /** @type {NodeTarget} */ (this.target(now.parentId));
    const siblings = layersOf(parentTarget.node).map(nodeIdOf);
    return { result: { nodeId, parentId: now.parentId, index: siblings.indexOf(nodeId), pageId: now.pageId }, parents: [oldParent, now.parentId] };
  }

  /**
   * @param {string} nodeId
   * @param {Record<string, any>} props
   * @param {string[]} [resetProps]
   * @returns {Record<string, any>}
   */
  setShader(nodeId, props, resetProps = []) {
    const found = this.find(nodeId);
    /** @type {Record<string, string>} */
    const names = {
      type: 'data-shader', angle: 'data-shader-angle', tilt: 'data-shader-tilt', speed: 'data-shader-speed', intensity: 'data-shader-intensity',
      scale: 'data-shader-scale', tintHex: 'data-shader-tint'
    };
    const unknown = [...Object.keys(props), ...resetProps].filter((key) => !has(names, key));
    if (unknown.length) throw new Error(`Shaders have no "${unknown.join('", "')}". Use ${Object.keys(names).join(', ')}.`);
    const id = props.type ? SHADER_TAGS[props.type] ?? props.type : attr(found.node, 'data-shader');
    const tag = Object.keys(SHADER_TAGS).find((name) => SHADER_TAGS[name] === id);
    if (!tag) throw new Error(`Unknown shader "${id}". Use one of: ${SHADER_IDS.join(', ')}`);
    const [drawn] = parseMarkup(jsxToSafeHtml(`<${tag} {...${JSON.stringify(props)}} />`)).children;
    this.setAttrs(found, Object.fromEntries([...Object.keys(props), ...resetProps].map((key) => [names[key], attr(drawn, names[key])])));
    return { nodeId, props };
  }

  /**
   * @param {string} nodeId
   * @param {Record<string, any>} [props]
   * @param {string[]} [resetProps]
   * @returns {Record<string, any>}
   */
  setProps(nodeId, props = {}, resetProps = []) {
    const { node } = this.find(nodeId);
    const comp = this.doc.getComponent(attr(node, 'data-component-ref'));
    if (!comp) {
      if (!attr(node, 'data-shader')) throw new Error(`${nodeId} is not a component instance or a shader.`);
      return this.setShader(nodeId, props, resetProps);
    }
    const problem = componentPropsError(comp, [...Object.keys(props), ...resetProps]);
    if (problem) throw new Error(problem);
    const own = { ...this.instanceProps(node, 'data-own-props'), ...props };
    for (const key of resetProps) delete own[key];
    this.redraw(nodeId, comp, own);
    return { nodeId, componentId: comp.id, props: { ...comp.props, ...own } };
  }

  /**
   * @param {ComponentRecord} comp
   * @param {Record<string, any>} own
   * @returns {string}
   */
  draw(comp, own) {
    return jsxToSafeHtml(`<${comp.name} {...${JSON.stringify(own)}} />`, { components: this.doc.listComponents(), slotMarkers: true });
  }

  /**
   * The slots of an instance that hold something else than the component puts there, with their content
   * @param {{ page: Page, node: MarkupNode }} target
   * @returns {Map<string | null, string>}
   */
  customSlots({ page, node }) {
    const comp = this.doc.getComponent(attr(node, 'data-component-ref'));
    if (!comp) return new Map();
    /**
     * @param {string} html
     * @param {MarkupNode} root
     * @returns {Map<string | null, string>}
     */
    const slots = (html, root) => new Map([...descendants(root)].filter((item) => attr(item, 'data-slot'))
      .map((item) => [attr(item, 'data-slot'), html.slice(item.openEnd, item.closeStart)]));
    /** @param {string} html @returns {string} */
    const bare = (html) => [...descendants(parseMarkup(html))].reverse()
      .reduce((out, item) => out.slice(0, item.start) + openingTag(item, { 'data-node-id': null }) + out.slice(item.openEnd), html);
    const html = this.draw(comp, this.instanceProps(node, 'data-own-props'));
    const plain = slots(html, parseMarkup(html));
    return new Map([...slots(page.html, node)].filter(([name, content]) => bare(content) !== bare(plain.get(name) ?? '')));
  }

  /**
   * Instances of a component that are drawn on their own, so not the fixed parts of other instances
   * @param {ComponentRecord} comp
   * @returns {Array<{ nodeId: string, own: any, filled: Map<string | null, string> }>}
   */
  instancesOf(comp) {
    return this.pages().flatMap((page) => [...descendants(this.root(page))].filter((node) => {
      if (!nodeIdOf(node) || this.doc.getComponent(attr(node, 'data-component-ref')) !== comp) return false;
      let up = /** @type {MarkupNode} */ (node.parent);
      while (up.parent && !up.attrs.has('data-slot') && !up.attrs.has('data-component-ref')) up = /** @type {MarkupNode} */ (up.parent);
      return !up.attrs.has('data-component-ref') || up.attrs.has('data-slot');
    }).map((node) => ({ nodeId: /** @type {string} */ (nodeIdOf(node)), own: this.instanceProps(node, 'data-own-props'), filled: this.customSlots({ page, node }) })));
  }

  /**
   * Draws an instance again from its component. What was put in its slots stays.
   * @param {string} nodeId
   * @param {ComponentRecord} comp
   * @param {Record<string, any>} own
   * @param {Map<string | null, string>} [filled]
   * @returns {void}
   */
  redraw(nodeId, comp, own, filled = this.customSlots(this.find(nodeId))) {
    const found = this.find(nodeId);
    let html = this.draw(comp, own);
    for (const [name, content] of filled) {
      const slot = [...descendants(parseMarkup(html))].find((item) => attr(item, 'data-slot') === name);
      if (slot) html = html.slice(0, slot.start) + html.slice(slot.start, slot.openEnd) + content + html.slice(slot.closeStart);
    }
    this.splice(found.page, found.node.start, found.node.end, '');
    const [drawn] = parseMarkup(html).children;
    const old = readStyle(attr(found.node, 'style'));
    const kept = ['left', 'top'].filter((prop) => old.has(prop)).map((prop) => /** @type {[string, string]} */ ([prop, /** @type {string} */ (old.get(prop))]));
    const style = applyCss(readStyle(attr(drawn, 'style')), kept);
    const { html: next } = this.withIds(openingTag(drawn, {
      'data-node-id': nodeId, class: attr(found.node, 'class'), 'data-label': attr(found.node, 'data-label'), style: writeStyle(style)
    }) + html.slice(drawn.openEnd));
    this.splice(found.page, found.node.start, found.node.start, next);
  }

  /** @param {string} nodeId @returns {void} */
  resetInstance(nodeId) {
    const { node } = this.find(nodeId);
    const comp = this.doc.getComponent(attr(node, 'data-component-ref'));
    if (!comp) throw new Error(`${nodeId} is not a component instance.`);
    this.redraw(nodeId, comp, this.instanceProps(node, 'data-own-props'));
  }

  /**
   * A node as JSX with inline styles
   * @param {string} nodeId
   * @param {{ includeRootPositioning?: boolean, expandInstances?: boolean }} [options]
   * @returns {string}
   */
  jsx(nodeId, { includeRootPositioning = false, expandInstances = false } = {}) {
    const { page, node } = this.find(nodeId);
    /** @param {number} from @param {number} to @returns {string} */
    const text = (from, to) => decodeHtml(page.html.slice(from, to).replace(/<!--[\s\S]*?-->/g, '')).replace(/[{}<>]/g, (c) => `{'${c}'}`);
    /** @param {MarkupNode} item @param {boolean} isRoot @returns {string} */
    const write = (item, isRoot) => {
      const comp = expandInstances ? null : this.doc.getComponent(attr(item, 'data-component-ref'));
      if (comp && !this.customSlots({ page, node: item }).size) {
        const props = Object.entries(this.instanceProps(item, 'data-own-props')).map(([key, value]) => ` ${key}=${typeof value === 'string' && !/["\\\n&]/.test(value) ? `"${value}"` : `{${JSON.stringify(value)}}`}`);
        return `<${comp.name}${props.join('')} />`;
      }
      const attrs = [...item.attrs.keys()].filter((key) => !/^data-(?:node-id|own-props|props|component-ref)$/.test(key)).map((key) => {
        if (key === 'style') {
          const style = [...readStyle(attr(item, key))].filter(([prop]) => !isRoot || includeRootPositioning || !/^(?:left|top|position)$/.test(prop));
          return style.length ? ` style={${JSON.stringify(Object.fromEntries(style.map(([prop, value]) => [prop.startsWith('--') ? prop : camel(prop), value])))}}` : '';
        }
        return ` ${{ class: 'className', for: 'htmlFor' }[/** @type {'class' | 'for'} */ (key)] ?? key}={${JSON.stringify(attr(item, key))}}`;
      }).join('');
      let inner = '';
      let from = item.openEnd;
      for (const child of item.children) {
        inner += text(from, child.start) + (isChrome(child) ? '' : write(child, false));
        from = child.end;
      }
      inner += text(from, item.closeStart);
      return inner ? `<${item.name}${attrs}>${inner}</${item.name}>` : `<${item.name}${attrs} />`;
    };
    return write(node, true);
  }

  /**
   * @param {NodeTarget} target
   * @returns {Record<string, any>}
   */
  fillImage({ page, node }) {
    const nodeId = nodeIdOf(node);
    const src = node.tag === 'img' ? attr(node, 'src') : /url\(\s*["']?(.*?)["']?\s*\)/.exec(attr(node, 'style') || '')?.[1];
    if (!src) return { ok: true, nodeId, pageId: page.id, image: null };
    const embedded = /^data:([^;,]+);base64,(.+)$/s.exec(src);
    return { ok: true, nodeId, pageId: page.id, image: embedded ? { embedded: true, mimeType: embedded[1], data: embedded[2] } : { embedded: false, src } };
  }
}

