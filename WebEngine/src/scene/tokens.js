/**
 * Design tokens: defaults, CSS variable application, token value validation
 * and DOM token replacement helpers.
 */

import { buildDerivedScaleTokens, isDerivedTokenExpr, tokenSafetyProblem, validateTokenExpr } from '../tokens-expr.js';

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

/** @type {Record<string, string>} */
const TOKEN_PROPERTIES = {
  color: 'color',
  radius: 'border-radius',
  spacing: 'padding',
  fontSize: 'font-size',
  letterSpacing: 'letter-spacing'
};

/**
 * `var(--token)` replaced by the value it had
 *
 * @param {string} css
 * @param {DesignToken} token
 * @returns {string}
 */
export function detachToken(css, token) {
  return css.replace(new RegExp(`var\\(\\s*${token.cssVar}\\s*(?:,[^()]*)?\\)`, 'g'), () => token.value);
}

/**
 * @param {DesignToken[]} tokens
 * @returns {void}
 */
export function applyTokenVars(tokens) {
  const root = document.documentElement.style;
  for (const t of tokens) root.setProperty(t.cssVar, t.value);
}

/**
 * @param {DesignToken[]} tokens
 * @returns {void}
 */
export function clearTokenVars(tokens) {
  for (const t of tokens) document.documentElement.style.removeProperty(t.cssVar);
}

/**
 * Builds the next preset token for `kind`, avoiding names already in use.
 *
 * @param {string | undefined} kind
 * @param {DesignToken[]} tokens
 * @returns {DesignToken}
 */
export function createToken(kind, tokens) {
  /** @type {Record<string, { group: string, name: string, value: string, type: string }>} */
  const presets = {
    color: { group: 'Color', name: `--color-accent-${tokens.length}`, value: '#81ACEC', type: 'color' },
    radius: { group: 'Radius', name: `--radius-${tokens.length}`, value: '12px', type: 'radius' },
    spacing: { group: 'Spacing', name: `--spacing-${tokens.length}`, value: '20px', type: 'spacing' },
    fontSize: { group: 'Typography', name: `--text-display`, value: '36px', type: 'fontSize' },
    letterSpacing: { group: 'Typography', name: `--tracking-tight`, value: '-0.03em', type: 'letterSpacing' }
  };
  const p = presets[kind || 'color'] || presets.color;
  const taken = new Set(tokens.map((t) => t.cssVar));
  let name = p.name;
  for (let n = 2; taken.has(name); n += 1) name = `${p.name}-${n}`;
  return { ...p, name, cssVar: name };
}

/**
 * Whether a value uses a CSS variable, directly or through other tokens. A token that depends on itself has no value at all.
 *
 * @param {DesignToken[]} tokens
 * @param {string} value
 * @param {string} cssVar
 * @param {Set<string>} [seen]
 * @returns {boolean}
 */
function dependsOnToken(tokens, value, cssVar, seen = new Set()) {
  return [...String(value).matchAll(/var\(\s*(--[\w-]+)/g)].some(([, name]) => {
    if (name === cssVar) return true;
    if (seen.has(name)) return false;
    seen.add(name);
    const next = tokens.find((t) => t.cssVar === name);
    return next ? dependsOnToken(tokens, next.value, cssVar, seen) : false;
  });
}

/**
 * Validates a token value for its type and returns the token to update.
 *
 * @param {DesignToken[]} tokens
 * @param {string} cssVar
 * @param {unknown} rawValue
 * @returns {{ token: DesignToken, value: string } | null}
 */
export function resolveTokenValue(tokens, cssVar, rawValue) {
  const token = tokens.find((t) => t.cssVar === cssVar);
  const value = String(rawValue ?? '').trim();
  const property = token ? TOKEN_PROPERTIES[token.type] : undefined;
  if (!token || !property || !value || !CSS.supports(property, value)) return null;
  // The browser accepts anything alongside a var(), so look inside for unsafe parts and for mistakes it would only show as a blank
  if (tokenSafetyProblem(value) || dependsOnToken(tokens, value, cssVar)) return null;
  if (isDerivedTokenExpr(value) && validateTokenExpr(token.type, value)) return null;
  return { token, value };
}

/**
 * Applies a validated value to a token and all tokens aliasing it.
 *
 * @param {DesignToken[]} tokens
 * @param {DesignToken} token
 * @param {string} value
 * @returns {void}
 */
export function assignTokenValue(tokens, token, value) {
  token.value = value;
  delete token.aliasOf;
  /** @param {string} name @param {Set<DesignToken>} seen */
  const follow = (name, seen) => tokens.filter((t) => t.aliasOf === name && !seen.has(t)).forEach((t) => {
    t.value = value;
    follow(t.name, seen.add(t));
  });
  follow(token.name, new Set([token]));
}

/**
 * @param {DesignToken[]} tokens
 * @param {string} cssVar
 * @param {string} baseHex
 * @returns {{ at: number, shades: DesignToken[] } | null}
 */
export function buildTokenRampShades(tokens, cssVar, baseHex) {
  const at = tokens.findIndex((t) => t.cssVar === cssVar);
  if (at < 0) return null;
  const taken = new Set(tokens.flatMap((t) => [t.name.toLowerCase(), t.cssVar.toLowerCase()]));
  const shades = buildDerivedScaleTokens(tokens[at].cssVar, baseHex)
    .filter((t) => !taken.has(t.name.toLowerCase()))
    .map((t) => ({ ...t, group: tokens[at].group }));
  return { at, shades };
}

/**
 * @param {DesignToken[]} tokens
 * @param {string} cssVar
 * @param {unknown} rawName
 * @returns {{ token: DesignToken, name: string } | null}
 */
export function resolveTokenRename(tokens, cssVar, rawName) {
  const token = tokens.find((t) => t.cssVar === cssVar);
  const raw = String(rawName ?? '').trim();
  if (!token || !raw) return null;
  const name = raw.startsWith('--') ? raw : `--${raw.replace(/^--+/, '')}`;
  if (!/^--[A-Za-z0-9_-]+$/.test(name)) return null;
  if (tokens.some((t) => t !== token && (t.name.toLowerCase() === name.toLowerCase() || t.cssVar.toLowerCase() === name.toLowerCase()))) return null;
  return { token, name };
}

/**
 * @param {DesignToken[]} tokens
 * @param {DesignToken} token
 * @param {string} name
 * @returns {void}
 */
export function applyTokenRename(tokens, token, name) {
  for (const t of tokens) if (t.aliasOf === token.name) t.aliasOf = name;
  token.name = name;
}

/**
 * Removes document variables for tokens that are gone and detaches their
 * values from layers before the new token list is installed.
 *
 * @param {DesignToken[]} currentTokens
 * @param {DesignToken[]} nextTokens
 * @param {Element} worldEl
 * @returns {DesignToken[]}
 */
export function replaceTokenList(currentTokens, nextTokens, worldEl) {
  const kept = new Set(nextTokens.map((t) => t.cssVar));
  const removed = currentTokens.filter((t) => !kept.has(t.cssVar));
  for (const t of removed) {
    document.documentElement.style.removeProperty(t.cssVar);
    worldEl.querySelectorAll(`[style*="${t.cssVar}"]`).forEach((el) => {
      const style = /** @type {HTMLElement} */ (el).style;
      style.cssText = detachToken(style.cssText, t);
    });
  }
  return removed;
}
