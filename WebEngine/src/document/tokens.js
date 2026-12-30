/**
 * Typed design tokens: creation, upsert/delete updates, alias resolution,
 * JSON/CSS/Tailwind output and stylesheet helpers.
 */

import {
  isPlainObject,
  groupForType,
  tokenCssVarFromName,
  inferAliasFromValue,
  isSafeTokenValue,
  checkTokenValue,
  buildNameMatcher
} from './helpers.js';

/** @typedef {import('../document.js').PaperDocument} PaperDocument */
/** @typedef {{ name: string, cssVar: string, type: string, value: string, description?: string, aliasOf?: string | null, group: string }} TokenRecord */
/** @typedef {{ name: string, cssVar: string, type: string, value: string, description: string, aliasOf: string | null }} PublicToken */

/**
 * @param {PaperDocument} doc
 * @param {string} base
 * @param {TokenRecord | null} [exclude]
 * @returns {string}
 */
export function uniqueCssVar(doc, base, exclude = null) {
  let candidate = base;
  let suffix = 2;
  while (doc.tokens.some((token) => token !== exclude && token.cssVar === candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

/**
 * @param {PaperDocument} doc
 * @param {unknown} aliasOf
 * @returns {TokenRecord | null}
 */
export function findTokenForAlias(doc, aliasOf) {
  const target = String(aliasOf ?? '').trim();
  if (!target) return null;
  const lower = target.toLowerCase();
  const bare = lower.replace(/^--/, '');
  const legacyBare = lower.startsWith('--tok-') ? lower.slice(6) : null;
  return doc.tokens.find((token) => token.cssVar === target)
    || doc.tokens.find((token) => token.name === target)
    || doc.tokens.find((token) => token.cssVar.toLowerCase() === lower)
    || doc.tokens.find((token) => token.name.toLowerCase() === lower)
    || doc.tokens.find((token) => token.cssVar.toLowerCase() === `--${bare}`)
    || doc.tokens.find((token) => token.name.toLowerCase() === bare)
    || (legacyBare ? doc.tokens.find((token) => token.cssVar.toLowerCase() === `--${legacyBare}`) : null)
    || (legacyBare ? doc.tokens.find((token) => token.name.toLowerCase() === legacyBare) : null)
    || doc.tokens.find((token) => token.cssVar.toLowerCase() === `--tok-${bare}`)
    || doc.tokens.find((token) => token.name.toLowerCase() === `--tok-${bare}`)
    || null;
}

/**
 * @param {PaperDocument} doc
 */
export function resolveAliases(doc) {
  const resolved = new Map();
  /**
   * @param {TokenRecord} token
   * @param {Set<TokenRecord>} stack
   * @returns {string}
   */
  const resolve = (token, stack) => {
    if (resolved.has(token)) return resolved.get(token);
    if (!token.aliasOf) {
      resolved.set(token, token.value);
      return token.value;
    }
    if (stack.has(token)) throw new Error(`Circular token alias involving "${token.name}"`);
    stack.add(token);
    const target = doc._findTokenForAlias(token.aliasOf);
    if (!target) {
      stack.delete(token);
      throw new Error(`Unknown token alias target "${token.aliasOf}" for "${token.name}"`);
    }
    if (target === token) {
      stack.delete(token);
      throw new Error(`Token "${token.name}" cannot alias itself`);
    }
    const value = resolve(target, stack);
    stack.delete(token);
    token.aliasOf = target.name;
    token.value = value;
    resolved.set(token, value);
    return value;
  };
  for (const token of doc.tokens) resolve(token, new Set());
}

/**
 * @param {TokenRecord} token
 * @returns {PublicToken}
 */
export function publicToken(token) {
  return {
    name: token.name,
    cssVar: token.cssVar,
    type: token.type,
    value: token.value,
    description: token.description || '',
    aliasOf: token.aliasOf || null
  };
}

/**
 * @param {PaperDocument} doc
 * @param {Record<string, any>} raw
 * @param {string} name
 * @param {string} [requestedCssVar]
 * @returns {TokenRecord}
 */
export function makeToken(doc, raw, name, requestedCssVar = '') {
  const type = typeof raw.type === 'string' && raw.type.trim() ? raw.type.trim() : 'color';
  let valueRaw = raw.value;
  let aliasOf = raw.aliasOf != null && String(raw.aliasOf).trim() ? String(raw.aliasOf).trim() : null;
  if (!aliasOf && typeof valueRaw === 'string') {
    const inferred = inferAliasFromValue(valueRaw);
    if (inferred) {
      aliasOf = inferred.aliasOf;
      valueRaw = undefined;
    }
  }
  if (!aliasOf && (valueRaw === undefined || valueRaw === null || String(valueRaw).trim() === '')) {
    throw new Error(`Token value is required for "${name}".`);
  }
  if (!aliasOf) checkTokenValue(type, valueRaw, name);
  let cssVar = requestedCssVar;
  if (cssVar) {
    if (!/^--[A-Za-z0-9_-]+$/.test(cssVar)) throw new Error(`Invalid token cssVar: ${cssVar}`);
    if (doc.tokens.some((token) => token.cssVar === cssVar)) {
      throw new Error(`Token cssVar already exists: ${cssVar}`);
    }
  } else {
    cssVar = doc._uniqueCssVar(tokenCssVarFromName(name));
  }
  return {
    name,
    cssVar,
    type,
    value: aliasOf ? (valueRaw == null ? '' : String(valueRaw).trim()) : String(valueRaw).trim(),
    description: typeof raw.description === 'string' ? raw.description : '',
    aliasOf,
    group: typeof raw.group === 'string' && raw.group.trim() ? raw.group.trim() : groupForType(type)
  };
}

/**
 * @param {PaperDocument} doc
 * @param {unknown} list
 * @returns {ReturnType<typeof publicToken>[]}
 */
export function createTokens(doc, list) {
  if (!Array.isArray(list)) throw new TypeError('createTokens expects an array of token objects.');
  const created = [];
  for (const raw of list) {
    if (!isPlainObject(raw)) throw new TypeError('Each token must be an object.');
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    if (!name) throw new Error('Token name is required.');
    if (doc.tokens.some((token) => token.name === name)) {
      throw new Error(`Token already exists: ${name}`);
    }
    const requestedCssVar = raw.cssVar != null && String(raw.cssVar).trim() ? String(raw.cssVar).trim() : '';
    const token = doc._makeToken(raw, name, requestedCssVar);
    doc.tokens.push(token);
    created.push(token);
  }
  try {
    doc._resolveAliases();
  } catch (err) {
    const createdSet = new Set(created);
    doc.tokens = doc.tokens.filter((token) => !createdSet.has(token));
    throw err;
  }
  return created.map((token) => doc._publicToken(token));
}

/**
 * Updates, creates (upsert), and deletes tokens.
 * A token whose `value` is null or an empty string (or `delete: true`) is deleted unless `aliasOf` is supplied.
 * Alias targets may be token names or cssVars, including aliases created in the same call.
 * Supports Paper Desktop's full CSS variable names (for example `--color-primary`) and `newName` renames.
 *
 * @param {PaperDocument} doc
 * @param {unknown} updates
 * @returns {{ created: string[], updated: string[], deleted: string[], tokens: ReturnType<typeof publicToken>[] }}
 */
export function setTokens(doc, updates) {
  if (!Array.isArray(updates)) throw new TypeError('setTokens expects an array of token updates.');
  const snapshot = doc.tokens.map((token) => ({ ...token }));
  const created = [];
  const updated = [];
  const deleted = [];
  const deletedTokens = new Set();

  try {
    for (const raw of updates) {
      if (!isPlainObject(raw)) throw new TypeError('Each token update must be an object.');
      const rawName = typeof raw.name === 'string' ? raw.name.trim() : '';
      const rawCssVar = typeof raw.cssVar === 'string' ? raw.cssVar.trim() : '';
      const rawNewName = typeof raw.newName === 'string' ? raw.newName.trim() : '';
      /** @type {TokenRecord | null} */
      let existing = null;
      if (rawCssVar) existing = doc.tokens.find((token) => token.cssVar === rawCssVar) || null;
      if (!existing && rawName) {
        existing = doc.tokens.find((token) => token.name === rawName)
          || doc.tokens.find((token) => token.cssVar === rawName)
          || doc.tokens.find((token) => token.cssVar === tokenCssVarFromName(rawName))
          || doc.tokens.find((token) => token.name.toLowerCase() === rawName.toLowerCase())
          || doc.tokens.find((token) => token.cssVar.toLowerCase() === tokenCssVarFromName(rawName).toLowerCase())
          || null;
      }
      const matchedByCssVar = Boolean(existing && rawName && existing.cssVar === rawName && existing.name !== rawName);

      const hasValue = Object.prototype.hasOwnProperty.call(raw, 'value');
      const hasAlias = Object.prototype.hasOwnProperty.call(raw, 'aliasOf');
      const explicitAlias = hasAlias && raw.aliasOf != null && String(raw.aliasOf).trim()
        ? String(raw.aliasOf).trim()
        : null;
      const deleting = raw.delete === true || (hasValue && !explicitAlias
        && (raw.value === null || raw.value === undefined || (typeof raw.value === 'string' && raw.value.trim() === '')));

      if (existing) {
        if (deleting) {
          deletedTokens.add(existing);
          doc.tokens = doc.tokens.filter((token) => token !== existing);
          deleted.push(existing.name);
          continue;
        }
        if (hasAlias) {
          existing.aliasOf = explicitAlias;
          if (explicitAlias) existing.value = '';
        }
        if (hasValue && !explicitAlias) {
          const valueStr = raw.value == null ? '' : String(raw.value).trim();
          const inferred = inferAliasFromValue(valueStr);
          if (inferred) {
            existing.aliasOf = inferred.aliasOf;
            existing.value = '';
          } else {
            const nextType = typeof raw.type === 'string' && raw.type.trim() ? raw.type.trim() : existing.type;
            checkTokenValue(nextType, valueStr, existing.name);
            existing.aliasOf = null;
            existing.value = valueStr;
          }
        }
        if (typeof raw.type === 'string' && raw.type.trim()) {
          existing.type = raw.type.trim();
          if (typeof raw.group !== 'string' || !raw.group.trim()) existing.group = groupForType(existing.type);
        }
        if (typeof raw.description === 'string') existing.description = raw.description;
        if (typeof raw.group === 'string' && raw.group.trim()) existing.group = raw.group.trim();

        const oldName = existing.name;
        const oldCssVar = existing.cssVar;
        let nextName = oldName;
        let nextCssVar = oldCssVar;
        if (rawNewName) {
          nextName = rawNewName;
          nextCssVar = tokenCssVarFromName(rawNewName);
        } else if (rawName && rawName !== existing.name && (rawCssVar || !matchedByCssVar)) {
          // Legacy rename: an update identified by cssVar may rename its token name.
          nextName = rawName;
        }
        if (rawCssVar && rawCssVar !== existing.cssVar) {
          // Legacy rename: updating cssVar directly.
          if (!/^--[A-Za-z0-9_-]+$/.test(rawCssVar)) throw new Error(`Invalid token cssVar: ${rawCssVar}`);
          nextCssVar = rawCssVar;
        }
        if (nextName !== existing.name) {
          if (doc.tokens.some((token) => token !== existing && token.name === nextName)) {
            throw new Error(`Token already exists: ${nextName}`);
          }
          existing.name = nextName;
        }
        if (nextCssVar !== existing.cssVar) {
          if (doc.tokens.some((token) => token !== existing && token.cssVar === nextCssVar)) {
            throw new Error(`Token cssVar already exists: ${nextCssVar}`);
          }
          existing.cssVar = nextCssVar;
        }
        if (oldName !== existing.name || oldCssVar !== existing.cssVar) {
          for (const token of doc.tokens) {
            if (token.aliasOf === oldName || token.aliasOf === oldCssVar) token.aliasOf = existing.name;
          }
        }
        updated.push(existing.name);
        continue;
      }

      if (deleting) continue; // Deleting a token that does not exist is a no-op.
      if (!rawName) throw new Error('Token name is required when creating a token.');
      const token = doc._makeToken(raw, rawName, rawCssVar);
      doc.tokens.push(token);
      created.push(token.name);
    }
  } catch (err) {
    doc.tokens = snapshot;
    throw err;
  }

  // Whatever pointed at a deleted token keeps the value it had, unless that token was made again in the same call
  /**
   * @param {TokenRecord} token
   * @param {string | null | undefined} alias
   * @returns {boolean}
   */
  const isTarget = (token, alias) => token.name === alias || token.cssVar === alias;
  for (const token of doc.tokens) {
    if (!token.aliasOf || !token.value) continue;
    /** @param {TokenRecord} other @returns {boolean} */
    const names = (other) => isTarget(other, token.aliasOf);
    if ([...deletedTokens].some(names) && !doc.tokens.some(names)) token.aliasOf = null;
  }
  try {
    doc._resolveAliases();
  } catch (err) {
    doc.tokens = snapshot;
    throw err;
  }
  return {
    created,
    updated,
    deleted,
    tokens: doc.getTokens({ format: 'json' })
  };
}

/**
 * @param {PaperDocument} doc
 * @param {string | Record<string, any>} [options]
 * @returns {any}
 */
export function getTokens(doc, options = {}) {
  const opts = typeof options === 'string' ? { format: options } : (isPlainObject(options) ? options : {});
  const format = opts.format || 'json';
  if (!['json', 'css', 'tailwind'].includes(format)) {
    throw new Error(`Unknown token format: ${format}. Use json, css, or tailwind.`);
  }
  try { doc._resolveAliases(); } catch { /* keep last resolved values for inspection */ }

  let list = format === 'json' ? doc.tokens : doc.tokens.filter((token) => isSafeTokenValue(token.value));
  if (opts.types != null) {
    const wanted = (Array.isArray(opts.types) ? opts.types : [opts.types]).map((t) => String(t).toLowerCase());
    list = list.filter((token) => wanted.includes(String(token.type).toLowerCase()));
  }
  const matcher = buildNameMatcher(opts.namePattern);
  if (matcher) {
    list = list.filter((token) => {
      matcher.lastIndex = 0;
      const bareCssVar = String(token.cssVar || '').replace(/^--/, '');
      return matcher.test(token.cssVar)
        || matcher.test(bareCssVar)
        || matcher.test(token.name)
        || matcher.test(String(token.name).replace(/^--/, ''));
    });
  }

  if (format === 'json') return list.map((token) => doc._publicToken(token));

  if (format === 'css') {
    if (!list.length) return ':root {\n}';
    return `:root {\n${list.map((token) => `  ${token.cssVar}: ${token.value};`).join('\n')}\n}`;
  }

  if (!list.length) return '@theme {\n}';
  const lines = list.map((token) => `  ${doc._tailwindVarName(token)}: ${token.value};`);
  return `@theme {\n${lines.join('\n')}\n}`;
}

/**
 * @param {TokenRecord} token
 * @returns {string}
 */
export function tailwindVarName(token) {
  let name = String(token.name || '').replace(/^--/, '');
  const type = String(token.type || '').toLowerCase();
  if (type === 'color') {
    if (!/^color-/.test(name)) name = `color-${name}`;
  } else if (type === 'radius') {
    if (!/^radius-/.test(name)) name = `radius-${name}`;
  } else if (type === 'spacing') {
    if (/^space-/.test(name)) name = `spacing-${name.slice(6)}`;
    else if (!/^spacing-/.test(name)) name = `spacing-${name}`;
  } else if (type === 'fontsize') {
    if (!/^text-/.test(name)) name = /^font-size-/.test(name) ? `text-${name.slice(10)}` : `text-${name}`;
  } else if (type === 'letterspacing') {
    if (!/^tracking-/.test(name)) name = /^letter-spacing-/.test(name) ? `tracking-${name.slice(15)}` : `tracking-${name}`;
  } else if (type === 'lineheight') {
    if (!/^leading-/.test(name)) name = /^line-height-/.test(name) ? `leading-${name.slice(12)}` : `leading-${name}`;
  } else if (type === 'fontfamily') {
    if (!/^font-/.test(name)) name = `font-${name}`;
  } else if (type === 'fontweight') {
    if (!/^font-weight-/.test(name)) name = /^weight-/.test(name) ? `font-weight-${name.slice(7)}` : `font-weight-${name}`;
  } else if (type === 'shadow') {
    if (!/^shadow-/.test(name)) name = `shadow-${name}`;
  }
  return `--${name.replace(/[^A-Za-z0-9_-]+/g, '-')}`;
}

/**
 * CSS custom-property declarations, one per line: `--color-primary: #ff0000;`
 * @param {PaperDocument} doc
 * @returns {string}
 */
export function toCssVars(doc) {
  try { doc._resolveAliases(); } catch { /* keep last values */ }
  return doc.tokens.filter((token) => isSafeTokenValue(token.value)).map((token) => `${token.cssVar}: ${token.value};`).join('\n');
}

/**
 * A full `:root { ... }` stylesheet for standalone index.html exports.
 * @param {PaperDocument} doc
 * @param {Record<string, any>} [options]
 * @returns {string}
 */
export function toTokensCss(doc, options = {}) {
  const opts = isPlainObject(options) ? options : {};
  return doc.getTokens({ ...opts, format: 'css' });
}

/**
 * @param {PaperDocument} doc
 * @returns {Record<string, string>}
 */
export function getCssVarsMap(doc) {
  try { doc._resolveAliases(); } catch { /* keep last values */ }
  /** @type {Record<string, string>} */
  const out = {};
  for (const token of doc.tokens) if (isSafeTokenValue(token.value)) out[token.cssVar] = token.value;
  return out;
}
