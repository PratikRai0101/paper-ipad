/** Stacked fills and shadows as plain CSS: reading one layer of a list, and writing it back without disturbing the rest. */
import { cssColor, splitTopLevel } from './codegen.js';

const COLOR = /#[0-9a-f]{3,8}\b|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\)|\btransparent\b/gi;

/**
 * @typedef {{
 *   x: number,
 *   y: number,
 *   blur: number,
 *   spread: number,
 *   color: string,
 *   inset: boolean,
 *   rest: string[]
 * } & Record<string, any>} ShadowStyle
 */

/**
 * @param {string | null | undefined} backgroundImage
 * @returns {string[]}
 */
export const fillLayers = (backgroundImage) => (!backgroundImage || backgroundImage === 'none' ? [] : splitTopLevel(backgroundImage));

/**
 * A solid color can only be stacked as an image, so it is a gradient from a color to itself
 * @param {string} color
 * @returns {string}
 */
export const solidLayer = (color) => `linear-gradient(${color}, ${color})`;

/**
 * @param {string} from
 * @param {string} to
 * @returns {string}
 */
export const gradientLayer = (from, to) => `linear-gradient(135deg, ${from} 0%, ${to} 100%)`;

/**
 * { kind: solid | linear | radial | conic | image, colors } for one background-image layer
 * @param {string} layer
 * @returns {{ kind: string, colors: string[] }}
 */
export function describeFill(layer) {
  if (/^url\(|image-set\(/i.test(layer)) return { kind: 'image', colors: [] };
  /** @type {string[]} */
  const colors = layer.match(COLOR) || [];
  const kind = layer.match(/(linear|radial|conic)-gradient/i)?.[1].toLowerCase() || 'image';
  const solid = kind === 'linear' && colors.length > 1 && colors.every((c) => c === colors[0]);
  return { kind: solid ? 'solid' : kind, colors: solid ? [colors[0]] : colors };
}

/**
 * Changes one color of a layer. In a solid layer both ends change together.
 * @param {string} layer
 * @param {number} index
 * @param {string} color
 * @returns {string}
 */
export function recolorFill(layer, index, color) {
  if (describeFill(layer).kind === 'solid') return solidLayer(color);
  let seen = -1;
  return layer.replace(COLOR, (old) => { seen += 1; return seen === index ? color : old; });
}

/**
 * @param {string} color
 * @returns {number}
 */
const alphaOf = (color) => {
  const parts = String(color).match(/^rgba?\(([^)]*)\)$/)?.[1].split(/[\s,/]+/).filter(Boolean);
  return parts && parts.length === 4 ? parseFloat(parts[3]) / (parts[3].endsWith('%') ? 100 : 1) : 1;
};

/**
 * `hex` with the see-through amount of `previous`, because a color input can't hold one
 * @param {string} hex
 * @param {string} previous
 * @returns {string}
 */
export function keepAlpha(hex, previous) {
  const alpha = alphaOf(previous);
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return alpha < 1 ? `rgba(${r}, ${g}, ${b}, ${alpha})` : hex;
}

/**
 * @param {string} color
 * @returns {string}
 */
export const hexOf = (color) => (cssColor(color)?.match(/^#[0-9A-F]{6}/i)?.[0] || '#000000');

/**
 * The first layer of a computed box-shadow, plus the others untouched. Null when there is none.
 * @param {string | null | undefined} boxShadow
 * @returns {ShadowStyle | null}
 */
export function parseShadow(boxShadow) {
  if (!boxShadow || boxShadow === 'none') return null;
  const [first, ...rest] = splitTopLevel(boxShadow);
  const color = first.match(COLOR)?.[0] || 'rgb(0, 0, 0)';
  const lengths = first.replace(color, ' ').match(/-?[\d.]+px|\b0\b/g) || [];
  const [x = 0, y = 0, blur = 0, spread = 0] = lengths.map(parseFloat);
  return { x, y, blur, spread, color, inset: /\binset\b/.test(first), rest };
}

/**
 * @param {{ x: number, y: number, blur: number, spread: number, color: string, inset: boolean, rest?: string[] }} shadow
 * @returns {string}
 */
export function formatShadow({ x, y, blur, spread, color, inset, rest = [] }) {
  return [`${inset ? 'inset ' : ''}${x}px ${y}px ${Math.max(0, blur)}px ${spread}px ${color}`, ...rest].join(', ');
}
