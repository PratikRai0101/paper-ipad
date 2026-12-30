/**
 * Shared constants and error type for the Paper JSX parser, sanitizer and
 * component-module extractor. Pure data: no local imports beyond the shader
 * catalog, so every other JSX module can depend on this file safely.
 */

import { SHADER_CATALOG } from '../shaders/catalog.js';

export class JsxParseError extends Error {
  /**
   * @param {string} message
   * @param {number | null} [index]
   */
  constructor(message, index = null) {
    super(message);
    this.name = 'JsxParseError';
    this.index = index;
  }
}

/** Component tag name -> canonical shader id, derived from the single shader catalog. */
export const SHADER_TAGS = Object.freeze(
  Object.fromEntries(SHADER_CATALOG.map((shader) => [shader.componentName, shader.id]))
);
export const SHADER_IDS = Object.freeze(Object.values(SHADER_TAGS));

export const BLOCKED_TAGS = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'form', 'applet',
  'link', 'meta', 'base', 'template', 'noscript', 'noembed', 'noframes',
  'xmp', 'plaintext', 'mglyph', 'malignmark',
  // SVG SMIL animation / foreign content
  'animate', 'set', 'animatetransform', 'animatemotion', 'discard', 'foreignobject'
]);
export const RAW_TEXT_BLOCKED = new Set(['script', 'style']);

export const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link',
  'meta', 'param', 'source', 'track', 'wbr'
]);

export const BOOLEAN_ATTRS = new Set([
  'allowfullscreen', 'async', 'autofocus', 'autoplay', 'checked', 'controls',
  'default', 'defer', 'disabled', 'formnovalidate', 'hidden', 'inert', 'ismap',
  'itemscope', 'loop', 'multiple', 'muted', 'nomodule', 'novalidate', 'open',
  'playsinline', 'readonly', 'required', 'reversed', 'selected'
]);

export const URL_ATTRS = new Set([
  'href', 'src', 'xlink:href', 'action', 'formaction', 'poster', 'background',
  'cite', 'longdesc', 'usemap', 'manifest', 'profile'
]);

export const UNITLESS_CSS = new Set([
  'opacity', 'font-weight', 'line-height', 'z-index', 'flex', 'flex-grow',
  'flex-shrink', 'order', 'grid-column', 'grid-row', 'grid-column-start',
  'grid-column-end', 'grid-row-start', 'grid-row-end', 'column-count',
  'row-count', 'orphans', 'widows', 'tab-size', 'zoom', 'scale', 'aspect-ratio',
  'animation-iteration-count', 'font-size-adjust', 'stroke-width', 'stroke-opacity',
  'fill-opacity', 'flood-opacity', 'stop-opacity', 'stroke-miterlimit',
  'shape-image-threshold', 'math-depth', 'line-clamp', 'webkit-line-clamp'
]);

export const SVG_KEEP_CASE = new Set([
  'viewBox', 'preserveAspectRatio', 'gradientUnits', 'gradientTransform',
  'patternUnits', 'patternContentUnits', 'patternTransform', 'clipPathUnits',
  'maskUnits', 'maskContentUnits', 'filterUnits', 'primitiveUnits',
  'markerUnits', 'markerWidth', 'markerHeight', 'refX', 'refY', 'textLength',
  'lengthAdjust', 'baseFrequency', 'numOctaves', 'stitchTiles', 'tableValues',
  'xChannelSelector', 'yChannelSelector', 'stdDeviation', 'specularConstant',
  'specularExponent', 'surfaceScale', 'diffuseConstant', 'kernelMatrix',
  'kernelUnitLength', 'targetX', 'targetY', 'edges', 'feColorMatrix',
  'spreadMethod', 'startOffset', 'viewTarget', 'attributeName', 'attributeType',
  'calcMode', 'keyTimes', 'keySplines', 'repeatCount', 'repeatDur'
]);

/** @type {Readonly<Record<string, string>>} */
export const NAMED_ENTITIES = Object.freeze({
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
  copy: '\u00a9', reg: '\u00ae', trade: '\u2122', hellip: '\u2026',
  mdash: '\u2014', ndash: '\u2013', lsquo: '\u2018', rsquo: '\u2019',
  ldquo: '\u201c', rdquo: '\u201d', middot: '\u00b7', times: '\u00d7',
  divide: '\u00f7', deg: '\u00b0', plusmn: '\u00b1', frac12: '\u00bd',
  frac14: '\u00bc', frac34: '\u00be', bull: '\u2022', larr: '\u2190',
  rarr: '\u2192', uarr: '\u2191', darr: '\u2193', tab: '\t', newline: '\n', colon: ':', semi: ';'
});

export const UNRESOLVED = Symbol('unresolved');
