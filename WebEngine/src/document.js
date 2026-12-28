/**
 * Paper for iPad — Structured Document Model (pure JS, Node + WebView)
 *
 * Holds pages, typed design tokens, JSX components + override records, comment
 * threads, and optional page backgrounds. Serializes to (and restores from) the
 * existing `project.paper.json` v1 format so older app builds keep working.
 */

import { parseJsxComponentModule, parseJsxToAst } from './jsx-parser.js';

const TOKEN_TYPE_GROUPS = Object.freeze({
  color: 'Color',
  radius: 'Radius',
  spacing: 'Spacing',
  fontSize: 'Typography',
  fontFamily: 'Typography',
  fontWeight: 'Typography',
  lineHeight: 'Typography',
  letterSpacing: 'Typography',
  shadow: 'Effect',
  opacity: 'Effect',
  borderWidth: 'Border',
  size: 'Layout'
});

const isPlainObject = (value) =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const RESERVED_IDS = new Set(['__proto__', 'constructor', 'prototype']);

/** Ids become object keys in a saved project, where these names already mean something */
export const isReservedId = (id) => typeof id === 'string' && RESERVED_IDS.has(id.trim());

function checkId(id, kind) {
  if (isReservedId(id)) throw new Error(`"${id.trim()}" is a reserved name and can't be used as a ${kind} id.`);
  return id;
}

function groupForType(type) {
  const key = String(type ?? '').trim();
  if (Object.prototype.hasOwnProperty.call(TOKEN_TYPE_GROUPS, key)) return TOKEN_TYPE_GROUPS[key];
  const lower = key.toLowerCase();
  for (const [k, group] of Object.entries(TOKEN_TYPE_GROUPS)) {
    if (k.toLowerCase() === lower) return group;
  }
  if (!key) return 'Other';
  return key[0].toUpperCase() + key.slice(1);
}

function tokenCssVarFromName(name) {
  const slug = String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `--tok-${slug || 'token'}`;
}

function inferAliasFromValue(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const varMatch = trimmed.match(/^var\(\s*(--[A-Za-z0-9_-]+)\s*\)$/);
  if (varMatch) return { aliasOf: varMatch[1] };
  const braceMatch = trimmed.match(/^\{([A-Za-z0-9_-]+)\}$/);
  if (braceMatch) return { aliasOf: braceMatch[1] };
  return null;
}

function cloneJson(value) {
  if (value === undefined) return null;
  try { return JSON.parse(JSON.stringify(value)); } catch { return null; }
}

function clonePlain(value) {
  if (!isPlainObject(value)) return {};
  try { return JSON.parse(JSON.stringify(value)); } catch { return { ...value }; }
}

function mergePatch(base, patch) {
  const out = { ...(base || {}) };
  for (const [key, value] of Object.entries(patch)) {
    if (isPlainObject(value) && isPlainObject(out[key])) out[key] = mergePatch(out[key], value);
    else out[key] = value;
  }
  return out;
}

function cloneComponent(comp) {
  return {
    id: comp.id,
    name: comp.name,
    jsx: comp.jsx,
    props: clonePlain(comp.props || {}),
    slots: Array.isArray(comp.slots) ? [...comp.slots] : [],
    link: comp.link === undefined ? null : cloneJson(comp.link)
  };
}

function cloneMessage(msg) {
  return { id: msg.id, author: msg.author, text: msg.text, createdAt: msg.createdAt };
}

function cloneThread(thread) {
  return {
    id: thread.id,
    nodeId: thread.nodeId,
    pageId: thread.pageId,
    x: thread.x,
    y: thread.y,
    status: thread.status,
    author: thread.author,
    createdAt: thread.createdAt,
    messages: (thread.messages || []).map(cloneMessage)
  };
}

function slugifyComponentName(name) {
  const slug = String(name ?? '')
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase() || 'component';
  return isReservedId(slug) ? `${slug}-component` : slug;
}

function normalizeComponentProps(raw) {
  const out = {};
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') {
        out[item] = undefined;
      } else if (isPlainObject(item) && typeof item.name === 'string') {
        if ('defaultValue' in item) out[item.name] = item.defaultValue;
        else if ('default' in item) out[item.name] = item.default;
        else out[item.name] = undefined;
      }
    }
  } else if (isPlainObject(raw)) {
    for (const [key, value] of Object.entries(raw)) {
      if (isPlainObject(value) && ('defaultValue' in value || 'default' in value)) {
        out[key] = 'defaultValue' in value ? value.defaultValue : value.default;
      } else {
        out[key] = value;
      }
    }
  }
  return out;
}

function normalizeSlotsInput(raw) {
  const out = [];
  const add = (name) => {
    const s = String(name ?? '').trim();
    if (!s || s === 'true' || out.includes(s)) return;
    out.push(s);
  };
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') add(item);
      else if (isPlainObject(item) && typeof item.name === 'string') add(item.name);
    }
  } else if (isPlainObject(raw)) {
    for (const key of Object.keys(raw)) add(key);
  } else if (typeof raw === 'string') {
    add(raw);
  }
  return out;
}

function extractSlotsFromJsx(jsx) {
  const found = [];
  const add = (name) => {
    const s = String(name ?? '').trim();
    if (!s || s === 'true' || found.includes(s)) return;
    found.push(s);
  };
  const src = String(jsx ?? '');
  const slotTagRe = /<(?:slot|Slot)\b[^>]*\bname\s*=\s*["']([^"']+)["'][^>]*>/g;
  let match;
  while ((match = slotTagRe.exec(src))) add(match[1]);
  const dataSlotRe = /\bdata-slot\s*=\s*["']([^"']+)["']/g;
  while ((match = dataSlotRe.exec(src))) add(match[1]);
  const dataSlotNameRe = /\bdata-slot-name\s*=\s*["']([^"']+)["']/g;
  while ((match = dataSlotNameRe.exec(src))) add(match[1]);
  return found;
}

function buildNameMatcher(pattern) {
  if (pattern == null || pattern === '') return null;
  if (pattern instanceof RegExp) return pattern;
  const text = String(pattern);
  if (/[*?]/.test(text)) {
    const escaped = text.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    return new RegExp(`^${escaped}$`);
  }
  try { return new RegExp(text); } catch {
    return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  }
}

export class PaperDocument {
  constructor(options = {}) {
    const opts = isPlainObject(options) ? options : {};
    this.name = typeof opts.name === 'string' && opts.name.trim() ? opts.name.trim() : 'Untitled';
    this.theme = opts.theme === 'dark' ? 'dark' : 'light';
    this.pages = [];
    this.activePageId = 'page1';
    this.tokens = [];
    this.components = new Map();
    this.commentThreads = new Map();
    this.overrides = new Map();
    this._pageSeq = 1;
    this._threadSeq = 0;
    this._messageSeq = 0;

    if (Array.isArray(opts.pages) && opts.pages.length) {
      for (const rawPage of opts.pages) {
        if (!isPlainObject(rawPage) || typeof rawPage.id !== 'string' || !rawPage.id) continue;
        checkId(rawPage.id, 'page');
        this.pages.push({
          id: rawPage.id,
          title: typeof rawPage.title === 'string' && rawPage.title ? rawPage.title : rawPage.id,
          icon: rawPage.icon != null ? String(rawPage.icon) : null,
          divider: Boolean(rawPage.divider),
          html: typeof rawPage.html === 'string' ? rawPage.html : '',
          background: rawPage.background != null ? String(rawPage.background) : null
        });
      }
      if (this.pages.length) {
        this.activePageId = typeof opts.activePageId === 'string' && this.pages.some((p) => p.id === opts.activePageId)
          ? opts.activePageId
          : this.pages[0].id;
      }
    }

    if (!this.pages.length && !opts.empty) {
      this.pages.push({
        id: 'page1',
        title: 'Page 1',
        icon: null,
        divider: false,
        html: '',
        background: null
      });
      this.activePageId = 'page1';
    }

    const maxPageNum = this.pages.reduce((max, page) => {
      const match = /^page(\d+)$/.exec(page.id);
      return match ? Math.max(max, Number(match[1])) : max;
    }, 0);
    this._pageSeq = Math.max(maxPageNum + 1, 1);
  }

  /* ───────────────────────────── pages ───────────────────────────── */

  get activePage() {
    return this.activePageId;
  }

  set activePage(value) {
    if (typeof value === 'string' && this.pages.some((p) => p.id === value)) {
      this.activePageId = value;
    }
  }

  _nextPageId() {
    let n = Math.max(1, this._pageSeq || 1);
    while (this.pages.some((p) => p.id === `page${n}`)) n += 1;
    this._pageSeq = n + 1;
    return `page${n}`;
  }

  createPage({ name, title, icon, divider = false, html = '', background = null, id = null } = {}) {
    const pageId = typeof id === 'string' && id.trim() ? checkId(id.trim(), 'page') : this._nextPageId();
    if (this.pages.some((p) => p.id === pageId)) throw new Error(`Page already exists: ${pageId}`);
    const page = {
      id: pageId,
      title: String(name ?? title ?? `Page ${this.pages.length + 1}`),
      icon: icon != null && icon !== '' ? String(icon) : null,
      divider: Boolean(divider),
      html: typeof html === 'string' && !divider ? html : '',
      background: background != null && background !== '' ? String(background) : null
    };
    this.pages.push(page);
    if (!this.activePageId) this.activePageId = page.id;
    return page;
  }

  getPage(pageId) {
    if (pageId == null) return null;
    const id = String(pageId);
    return this.pages.find((page) => page.id === id) || null;
  }

  setActivePage(pageId) {
    const page = this.getPage(pageId);
    if (!page) return null;
    this.activePageId = page.id;
    return page;
  }

  /** Edits a page's HTML without changing activePageId (works for inactive pages). */
  setPageHtml(pageId, html) {
    const page = this.getPage(pageId);
    if (!page) return null;
    page.html = page.divider ? '' : String(html ?? ''); // A divider is only a row in the list
    return page;
  }

  updatePages(updates) {
    if (!Array.isArray(updates)) throw new TypeError('updatePages expects an array of page updates.');
    const updated = [];
    for (const update of updates) {
      if (!isPlainObject(update)) throw new TypeError('Each page update must be an object.');
      const id = update.id ?? update.pageId;
      if (id == null || id === '') throw new Error('Each page update needs an id/pageId.');
      const page = this.getPage(id);
      if (!page) throw new Error(`Unknown page: ${id}`);
      if ('name' in update || 'title' in update) {
        const nextTitle = update.name !== undefined ? update.name : update.title;
        if (nextTitle != null) page.title = String(nextTitle);
      }
      if ('icon' in update) page.icon = update.icon == null || update.icon === '' ? null : String(update.icon);
      if ('background' in update) {
        page.background = update.background == null || update.background === '' ? null : String(update.background);
      }
      if ('divider' in update) page.divider = Boolean(update.divider);
      if ('html' in update || page.divider) this.setPageHtml(page.id, update.html);
      updated.push(page);
    }
    return updated;
  }

  arrangePages({ order = [], removeDividerIds = [] } = {}) {
    const removeSet = new Set((Array.isArray(removeDividerIds) ? removeDividerIds : []).map((id) => String(id)));
    if (removeSet.size) {
      this.pages = this.pages.filter((page) => {
        if (!removeSet.has(page.id)) return true;
        return !page.divider; // Never remove content pages via removeDividerIds.
      });
    }
    if (!Array.isArray(order)) throw new TypeError('arrangePages order must be an array of page ids.');
    if (order.length) {
      const byId = new Map(this.pages.map((page) => [page.id, page]));
      const arranged = [];
      const seen = new Set();
      for (const entry of order) {
        const id = typeof entry === 'string'
          ? entry
          : (isPlainObject(entry) && typeof entry.id === 'string' ? entry.id : null);
        if (id && byId.has(id) && !seen.has(id)) {
          arranged.push(byId.get(id));
          seen.add(id);
        }
      }
      for (const page of this.pages) {
        if (!seen.has(page.id)) arranged.push(page);
      }
      this.pages = arranged;
    }
    if (!this.pages.some((page) => page.id === this.activePageId)) {
      const fallback = this.pages.find((page) => !page.divider) || this.pages[0] || null;
      this.activePageId = fallback ? fallback.id : null;
    }
    return this.pages;
  }

  deletePage(pageId) {
    const idx = this.pages.findIndex((page) => page.id === String(pageId));
    if (idx === -1) return false;
    this.pages.splice(idx, 1);
    if (!this.pages.some((page) => page.id === this.activePageId)) {
      const fallback = this.pages.find((page) => !page.divider) || this.pages[0] || null;
      this.activePageId = fallback ? fallback.id : null;
    }
    return true;
  }

  /* ───────────────────────────── tokens ───────────────────────────── */

  _uniqueCssVar(base, exclude = null) {
    let candidate = base;
    let suffix = 2;
    while (this.tokens.some((token) => token !== exclude && token.cssVar === candidate)) {
      candidate = `${base}-${suffix}`;
      suffix += 1;
    }
    return candidate;
  }

  _findTokenForAlias(aliasOf) {
    const target = String(aliasOf ?? '').trim();
    if (!target) return null;
    return this.tokens.find((token) => token.cssVar === target)
      || this.tokens.find((token) => token.name === target)
      || this.tokens.find((token) => token.name.toLowerCase() === target.toLowerCase())
      || null;
  }

  _resolveAliases() {
    const resolved = new Map();
    const resolve = (token, stack) => {
      if (resolved.has(token)) return resolved.get(token);
      if (!token.aliasOf) {
        resolved.set(token, token.value);
        return token.value;
      }
      if (stack.has(token)) throw new Error(`Circular token alias involving "${token.name}"`);
      stack.add(token);
      const target = this._findTokenForAlias(token.aliasOf);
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
    for (const token of this.tokens) resolve(token, new Set());
  }

  _publicToken(token) {
    return {
      name: token.name,
      cssVar: token.cssVar,
      type: token.type,
      value: token.value,
      description: token.description || '',
      aliasOf: token.aliasOf || null
    };
  }

  createTokens(list) {
    if (!Array.isArray(list)) throw new TypeError('createTokens expects an array of token objects.');
    const created = [];
    for (const raw of list) {
      if (!isPlainObject(raw)) throw new TypeError('Each token must be an object.');
      const name = typeof raw.name === 'string' ? raw.name.trim() : '';
      if (!name) throw new Error('Token name is required.');
      if (this.tokens.some((token) => token.name === name)) {
        throw new Error(`Token already exists: ${name}`);
      }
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
      let cssVar = null;
      if (raw.cssVar != null && String(raw.cssVar).trim()) {
        cssVar = String(raw.cssVar).trim();
        if (!/^--[A-Za-z0-9_-]+$/.test(cssVar)) throw new Error(`Invalid token cssVar: ${cssVar}`);
        if (this.tokens.some((token) => token.cssVar === cssVar)) {
          throw new Error(`Token cssVar already exists: ${cssVar}`);
        }
      } else {
        cssVar = this._uniqueCssVar(tokenCssVarFromName(name));
      }
      const token = {
        name,
        cssVar,
        type,
        value: aliasOf ? (valueRaw == null ? '' : String(valueRaw).trim()) : String(valueRaw).trim(),
        description: typeof raw.description === 'string' ? raw.description : '',
        aliasOf,
        group: typeof raw.group === 'string' && raw.group.trim() ? raw.group.trim() : groupForType(type)
      };
      this.tokens.push(token);
      created.push(token);
    }
    try {
      this._resolveAliases();
    } catch (err) {
      const createdSet = new Set(created);
      this.tokens = this.tokens.filter((token) => !createdSet.has(token));
      throw err;
    }
    return created.map((token) => this._publicToken(token));
  }

  /**
   * Updates, creates (upsert), and deletes tokens.
   * A token whose `value` is null or an empty string is deleted unless `aliasOf` is supplied.
   * Alias targets may be token names or cssVars, including aliases created in the same call.
   */
  setTokens(updates) {
    if (!Array.isArray(updates)) throw new TypeError('setTokens expects an array of token updates.');
    const snapshot = this.tokens.map((token) => ({ ...token }));
    const created = [];
    const updated = [];
    const deleted = [];
    const deletedTokens = new Set();

    for (const raw of updates) {
      if (!isPlainObject(raw)) throw new TypeError('Each token update must be an object.');
      const rawName = typeof raw.name === 'string' ? raw.name.trim() : '';
      const rawCssVar = typeof raw.cssVar === 'string' ? raw.cssVar.trim() : '';
      let existing = null;
      if (rawCssVar) existing = this.tokens.find((token) => token.cssVar === rawCssVar) || null;
      if (!existing && rawName) existing = this.tokens.find((token) => token.name === rawName) || null;

      const hasValue = Object.prototype.hasOwnProperty.call(raw, 'value');
      const hasAlias = Object.prototype.hasOwnProperty.call(raw, 'aliasOf');
      const explicitAlias = hasAlias && raw.aliasOf != null && String(raw.aliasOf).trim()
        ? String(raw.aliasOf).trim()
        : null;
      const deleting = hasValue && !explicitAlias
        && (raw.value === null || raw.value === undefined || (typeof raw.value === 'string' && raw.value.trim() === ''));

      if (existing) {
        if (deleting) {
          deletedTokens.add(existing);
          this.tokens = this.tokens.filter((token) => token !== existing);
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
        if (rawName && rawName !== existing.name) {
          // Allow an update identified by cssVar to rename its token name.
          if (this.tokens.some((token) => token !== existing && token.name === rawName)) {
            throw new Error(`Token already exists: ${rawName}`);
          }
          for (const token of this.tokens) if (token.aliasOf === existing.name) token.aliasOf = rawName;
          existing.name = rawName;
        }
        if (rawCssVar && rawCssVar !== existing.cssVar) {
          // Renaming cssVar is allowed only when updating via explicit name and unused.
          if (!/^--[A-Za-z0-9_-]+$/.test(rawCssVar)) throw new Error(`Invalid token cssVar: ${rawCssVar}`);
          if (this.tokens.some((token) => token !== existing && token.cssVar === rawCssVar)) {
            throw new Error(`Token cssVar already exists: ${rawCssVar}`);
          }
          existing.cssVar = rawCssVar;
        }
        updated.push(existing.name);
        continue;
      }

      if (deleting) continue; // Deleting a token that does not exist is a no-op.
      if (!rawName) throw new Error('Token name is required when creating a token.');
      if (this.tokens.some((token) => token.name === rawName)) {
        throw new Error(`Token already exists: ${rawName}`);
      }
      const type = typeof raw.type === 'string' && raw.type.trim() ? raw.type.trim() : 'color';
      let valueRaw = raw.value;
      let aliasOf = explicitAlias;
      if (!aliasOf && typeof valueRaw === 'string') {
        const inferred = inferAliasFromValue(valueRaw);
        if (inferred) {
          aliasOf = inferred.aliasOf;
          valueRaw = undefined;
        }
      }
      if (!aliasOf && (valueRaw === undefined || valueRaw === null || String(valueRaw).trim() === '')) {
        throw new Error(`Token value is required for "${rawName}".`);
      }
      let cssVar = null;
      if (rawCssVar) {
        if (!/^--[A-Za-z0-9_-]+$/.test(rawCssVar)) throw new Error(`Invalid token cssVar: ${rawCssVar}`);
        if (this.tokens.some((token) => token.cssVar === rawCssVar)) {
          throw new Error(`Token cssVar already exists: ${rawCssVar}`);
        }
        cssVar = rawCssVar;
      } else {
        cssVar = this._uniqueCssVar(tokenCssVarFromName(rawName));
      }
      const token = {
        name: rawName,
        cssVar,
        type,
        value: aliasOf ? (valueRaw == null ? '' : String(valueRaw).trim()) : String(valueRaw).trim(),
        description: typeof raw.description === 'string' ? raw.description : '',
        aliasOf,
        group: typeof raw.group === 'string' && raw.group.trim() ? raw.group.trim() : groupForType(type)
      };
      this.tokens.push(token);
      created.push(token.name);
    }

    // Whatever pointed at a deleted token keeps the value it had, unless that token was made again in the same call
    const isTarget = (token, alias) => token.name === alias || token.cssVar === alias;
    for (const token of this.tokens) {
      if (!token.aliasOf || !token.value) continue;
      const names = (other) => isTarget(other, token.aliasOf);
      if ([...deletedTokens].some(names) && !this.tokens.some(names)) token.aliasOf = null;
    }
    try {
      this._resolveAliases();
    } catch (err) {
      this.tokens = snapshot;
      throw err;
    }
    return {
      created,
      updated,
      deleted,
      tokens: this.getTokens({ format: 'json' })
    };
  }

  getTokens(options = {}) {
    const opts = typeof options === 'string' ? { format: options } : (isPlainObject(options) ? options : {});
    const format = opts.format || 'json';
    if (!['json', 'css', 'tailwind'].includes(format)) {
      throw new Error(`Unknown token format: ${format}. Use json, css, or tailwind.`);
    }
    try { this._resolveAliases(); } catch { /* keep last resolved values for inspection */ }

    let list = this.tokens;
    if (opts.types != null) {
      const wanted = (Array.isArray(opts.types) ? opts.types : [opts.types]).map((t) => String(t).toLowerCase());
      list = list.filter((token) => wanted.includes(String(token.type).toLowerCase()));
    }
    const matcher = buildNameMatcher(opts.namePattern);
    if (matcher) {
      list = list.filter((token) => {
        matcher.lastIndex = 0;
        return matcher.test(token.name);
      });
    } else if (typeof opts.namePattern === 'string' && opts.namePattern.trim()) {
      const needle = opts.namePattern.trim().toLowerCase();
      list = list.filter((token) => token.name.toLowerCase().includes(needle));
    }

    if (format === 'json') return list.map((token) => this._publicToken(token));

    if (format === 'css') {
      if (!list.length) return ':root {\n}';
      return `:root {\n${list.map((token) => `  ${token.cssVar}: ${token.value};`).join('\n')}\n}`;
    }

    if (!list.length) return '@theme {\n}';
    const lines = list.map((token) => `  ${this._tailwindVarName(token)}: ${token.value};`);
    return `@theme {\n${lines.join('\n')}\n}`;
  }

  _tailwindVarName(token) {
    let name = token.name;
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

  /** CSS custom-property declarations, one per line: `--tok-x: value;` */
  toCssVars() {
    try { this._resolveAliases(); } catch { /* keep last values */ }
    return this.tokens.map((token) => `${token.cssVar}: ${token.value};`).join('\n');
  }

  getCssVarsMap() {
    try { this._resolveAliases(); } catch { /* keep last values */ }
    const out = {};
    for (const token of this.tokens) out[token.cssVar] = token.value;
    return out;
  }

  /* ───────────────────────────── components ───────────────────────────── */

  _normalizeComponent(input, existing = null, saved = false) {
    if (!isPlainObject(input)) throw new TypeError('Component must be an object.');
    let rawJsx = input.jsx !== undefined ? input.jsx : (existing ? existing.jsx : undefined);
    if (typeof rawJsx !== 'string' || !rawJsx.trim()) throw new Error('Component jsx source is required.');
    let jsxBody = rawJsx.trim();
    let parsedModule = null;
    const moduleLike = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+[A-Za-z_$][\w$]*\s*\(/.test(jsxBody)
      || /^(?:export\s+)?(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=/.test(jsxBody);
    if (moduleLike) {
      parsedModule = parseJsxComponentModule(jsxBody);
      jsxBody = parsedModule.jsx.trim();
    } else {
      parseJsxToAst(jsxBody); // Validate direct template markup memory-safely.
    }

    const name = (typeof input.name === 'string' && input.name.trim())
      || (existing && existing.name)
      || (parsedModule && parsedModule.name)
      || '';
    if (!name) throw new Error('Component name is required.');

    if (!existing && !saved) checkId(input.id ?? input.componentId, 'component');
    const id = (typeof input.id === 'string' && input.id.trim())
      || (typeof input.componentId === 'string' && input.componentId.trim())
      || (existing && existing.id)
      || slugifyComponentName(name);

    const props = {};
    if (existing) {
      Object.assign(props, normalizeComponentProps(existing.props || {}));
    }
    if (parsedModule) {
      for (const def of parsedModule.propDefs || []) {
        if (def.hasDefault) props[def.name] = def.defaultValue;
        else if (!(def.name in props)) props[def.name] = undefined;
      }
    }
    if (input.props !== undefined) {
      Object.assign(props, normalizeComponentProps(input.props));
    }

    const slots = normalizeSlotsInput(input.slots);
    if (existing && input.slots === undefined) {
      for (const s of normalizeSlotsInput(existing.slots || [])) {
        if (!slots.includes(s)) slots.push(s);
      }
    }
    for (const s of extractSlotsFromJsx(jsxBody)) {
      if (!slots.includes(s)) slots.push(s);
    }

    const link = input.link !== undefined ? cloneJson(input.link) : (existing && existing.link !== undefined ? cloneJson(existing.link) : null);
    return { id, name: String(name), jsx: jsxBody, props, slots, link };
  }

  /** `saved` is for components read from a file: those keep the id they have, whatever it is */
  upsertComponent(input, { saved = false } = {}) {
    if (!isPlainObject(input)) throw new TypeError('upsertComponent expects a component object.');
    let existing = null;
    if (typeof input.id === 'string' && input.id.trim()) existing = this.getComponent(input.id.trim());
    else if (typeof input.componentId === 'string' && input.componentId.trim()) existing = this.getComponent(input.componentId.trim());
    if (!existing && typeof input.name === 'string' && input.name.trim()) existing = this.getComponent(input.name.trim());
    const comp = this._normalizeComponent(input, existing, saved);
    if (!existing && this.components.has(comp.id)) {
      let suffix = 2;
      const base = comp.id;
      while (this.components.has(`${base}-${suffix}`)) suffix += 1;
      comp.id = `${base}-${suffix}`;
    }
    this.components.set(comp.id, comp);
    return comp;
  }

  getComponent(identifier) {
    if (identifier == null) return null;
    const key = String(identifier);
    if (this.components.has(key)) return this.components.get(key);
    for (const comp of this.components.values()) {
      if (comp.name === key || comp.id === key) return comp;
    }
    const lower = key.toLowerCase();
    for (const comp of this.components.values()) {
      if (comp.name.toLowerCase() === lower || comp.id.toLowerCase() === lower) return comp;
    }
    return null;
  }

  listComponents() {
    return [...this.components.values()];
  }

  removeComponent(identifier) {
    const comp = this.getComponent(identifier);
    if (!comp) return false;
    return this.components.delete(comp.id);
  }

  setComponentLink(identifier, link) {
    const comp = this.getComponent(identifier);
    if (!comp) return null;
    comp.link = link === undefined ? null : cloneJson(link);
    return comp;
  }

  recordOverride(instanceId, partId, patch) {
    const instance = String(instanceId ?? '').trim();
    const part = String(partId ?? '').trim();
    if (!instance) throw new Error('instanceId is required to record an override.');
    if (!part) throw new Error('partId is required to record an override.');
    checkId(instance, 'instance');
    checkId(part, 'part');
    if (!isPlainObject(patch)) throw new TypeError('Override patch must be an object.');
    let parts = this.overrides.get(instance);
    if (!parts) {
      parts = new Map();
      this.overrides.set(instance, parts);
    }
    const merged = mergePatch(parts.get(part), patch);
    parts.set(part, merged);
    return merged;
  }

  getOverrides(instanceId) {
    const parts = this.overrides.get(String(instanceId ?? ''));
    if (!parts) return null;
    return Object.fromEntries([...parts].map(([partId, patch]) => [partId, clonePlain(patch)]));
  }

  resetOverrides(nodeId) {
    const key = String(nodeId ?? '');
    if (!key) return false;
    if (this.overrides.has(key)) {
      this.overrides.delete(key);
      return true;
    }
    let changed = false;
    for (const parts of this.overrides.values()) {
      if (parts.has(key)) {
        parts.delete(key);
        changed = true;
      }
    }
    for (const [instanceId, parts] of [...this.overrides.entries()]) {
      if (!parts.size) this.overrides.delete(instanceId);
    }
    return changed;
  }

  /* ───────────────────────────── comments ───────────────────────────── */

  _nextThreadId() {
    let n = Math.max(0, this._threadSeq || 0) + 1;
    while (this.commentThreads.has(`thread-${n}`)) n += 1;
    this._threadSeq = n;
    return `thread-${n}`;
  }

  _nextMessageId() {
    this._messageSeq = Math.max(0, this._messageSeq || 0) + 1;
    return `msg-${this._messageSeq}`;
  }

  addThread(input = {}) {
    if (!isPlainObject(input)) throw new TypeError('addThread expects an object.');
    const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : this._nextThreadId();
    if (this.commentThreads.has(id)) throw new Error(`Comment thread already exists: ${id}`);
    const author = typeof input.author === 'string' && input.author.trim() ? input.author.trim() : 'You';
    const createdAt = typeof input.createdAt === 'string' && input.createdAt ? input.createdAt : new Date().toISOString();
    const pageId = typeof input.pageId === 'string' && input.pageId ? input.pageId : (this.activePageId || 'page1');
    const messages = [];
    if (Array.isArray(input.messages)) {
      for (const msg of input.messages) {
        if (!isPlainObject(msg) || typeof msg.text !== 'string') continue;
        messages.push({
          id: typeof msg.id === 'string' && msg.id ? msg.id : this._nextMessageId(),
          author: typeof msg.author === 'string' && msg.author.trim() ? msg.author.trim() : author,
          text: msg.text,
          createdAt: typeof msg.createdAt === 'string' && msg.createdAt ? msg.createdAt : createdAt
        });
      }
    } else {
      const initialText = typeof input.text === 'string'
        ? input.text
        : (typeof input.message === 'string' ? input.message : '');
      if (initialText.trim()) {
        messages.push({ id: this._nextMessageId(), author, text: initialText, createdAt });
      }
    }
    const thread = {
      id,
      nodeId: input.nodeId != null && input.nodeId !== '' ? String(input.nodeId) : null,
      pageId,
      x: Number.isFinite(Number(input.x)) ? Number(input.x) : 0,
      y: Number.isFinite(Number(input.y)) ? Number(input.y) : 0,
      status: input.status === 'resolved' ? 'resolved' : 'open',
      author,
      createdAt,
      messages
    };
    this.commentThreads.set(id, thread);
    return thread;
  }

  addReply(threadId, input, maybeText) {
    const thread = this.commentThreads.get(String(threadId ?? ''));
    if (!thread) return null;
    let reply;
    if (typeof input === 'string') {
      reply = typeof maybeText === 'string' ? { author: input, text: maybeText } : { text: input };
    } else if (isPlainObject(input)) {
      reply = input;
    } else {
      throw new TypeError('addReply expects a reply object or string.');
    }
    const text = typeof reply.text === 'string' ? reply.text : '';
    if (!text.trim()) throw new Error('Reply text is required.');
    const author = typeof reply.author === 'string' && reply.author.trim() ? reply.author.trim() : 'You';
    const createdAt = typeof reply.createdAt === 'string' && reply.createdAt ? reply.createdAt : new Date().toISOString();
    const message = {
      id: typeof reply.id === 'string' && reply.id ? reply.id : this._nextMessageId(),
      author,
      text,
      createdAt
    };
    thread.messages.push(message);
    return message;
  }

  listThreads(filters = {}) {
    const f = typeof filters === 'string' ? { pageId: filters } : (isPlainObject(filters) ? filters : {});
    const threads = [...this.commentThreads.values()];
    return threads.filter((thread) => {
      if (f.pageId != null && f.pageId !== '' && thread.pageId !== String(f.pageId)) return false;
      if (f.nodeId != null && f.nodeId !== '' && thread.nodeId !== String(f.nodeId)) return false;
      if (f.status != null && f.status !== '' && f.status !== 'all') {
        if (Array.isArray(f.status)) {
          if (!f.status.includes(thread.status)) return false;
        } else if (thread.status !== String(f.status)) return false;
      }
      if (f.author != null && f.author !== '') {
        const author = String(f.author);
        const matches = thread.author === author || thread.messages.some((msg) => msg.author === author);
        if (!matches) return false;
      }
      return true;
    });
  }

  getThread(threadId) {
    if (threadId == null) return null;
    return this.commentThreads.get(String(threadId)) || null;
  }

  listAuthors(pageId) {
    const seen = new Set();
    const authors = [];
    const add = (name) => {
      if (typeof name !== 'string') return;
      const trimmed = name.trim();
      if (!trimmed || seen.has(trimmed)) return;
      seen.add(trimmed);
      authors.push(trimmed);
    };
    for (const thread of this.commentThreads.values()) {
      if (pageId != null && pageId !== '' && thread.pageId !== String(pageId)) continue;
      add(thread.author);
      for (const msg of thread.messages) add(msg.author);
    }
    return authors;
  }

  setThreadStatus(threadId, status) {
    if (status !== 'open' && status !== 'resolved') {
      throw new Error(`Invalid comment thread status: ${status}. Use "open" or "resolved".`);
    }
    const thread = this.getThread(threadId);
    if (!thread) return null;
    thread.status = status;
    return thread;
  }

  /* ───────────────────────────── persistence ───────────────────────────── */

  toJSON() {
    try { this._resolveAliases(); } catch { /* never fail a save on an unresolved alias */ }
    // Older files may hold ids like "__proto__". Object.fromEntries() keeps those, assigning them would lose the page.
    const pages = Object.fromEntries(this.pages.map((page) => [page.id, typeof page.html === 'string' ? page.html : '']));
    const pageColors = Object.fromEntries(this.pages.filter((page) => page.background != null && page.background !== '').map((page) => [page.id, page.background]));
    const pageMeta = [];
    for (const page of this.pages) {
      const meta = { id: page.id, title: page.title ?? page.id };
      if (page.icon != null && page.icon !== '') meta.icon = page.icon;
      if (page.divider) meta.divider = true;
      pageMeta.push(meta);
    }
    const tokens = this.tokens.map((token) => {
      const out = {
        group: token.group || groupForType(token.type),
        name: token.name,
        cssVar: token.cssVar,
        type: token.type,
        value: token.value
      };
      if (token.description) out.description = token.description;
      if (token.aliasOf) out.aliasOf = token.aliasOf;
      return out;
    });
    const json = {
      version: 1,
      name: this.name,
      theme: this.theme,
      activePage: this.activePageId,
      pageMeta,
      pages,
      pageColors,
      tokens
    };

    if (this.components.size) {
      json.components = [...this.components.values()].map(cloneComponent);
    }
    if (this.overrides.size) {
      const overrides = Object.fromEntries([...this.overrides.keys()].map((id) => [id, this.getOverrides(id)])
        .filter(([, parts]) => Object.keys(parts).length));
      if (Object.keys(overrides).length) json.componentOverrides = overrides;
    }
    if (this.commentThreads.size) {
      json.commentThreads = [...this.commentThreads.values()].map(cloneThread);
    }
    return json;
  }

  static fromJSON(raw) {
    let data = raw;
    if (typeof raw === 'string') {
      try { data = JSON.parse(raw); } catch { throw new Error('Invalid project JSON.'); }
    }
    if (!isPlainObject(data)) throw new TypeError('Project JSON must be an object.');

    const doc = new PaperDocument({
      name: typeof data.name === 'string' && data.name.trim() ? data.name : 'Untitled',
      theme: data.theme === 'dark' ? 'dark' : 'light',
      empty: true
    });

    const pagesObj = isPlainObject(data.pages) ? data.pages : {};
    const pageColors = isPlainObject(data.pageColors) ? data.pageColors : {};
    const seenIds = new Set();

    if (Array.isArray(data.pageMeta)) {
      for (const meta of data.pageMeta) {
        if (!isPlainObject(meta) || typeof meta.id !== 'string' || !meta.id) continue;
        if (seenIds.has(meta.id)) continue;
        seenIds.add(meta.id);
        const id = meta.id;
        const html = typeof pagesObj[id] === 'string' ? pagesObj[id] : '';
        const background = typeof meta.background === 'string' && meta.background
          ? meta.background
          : (typeof pageColors[id] === 'string' && pageColors[id] ? pageColors[id] : null);
        doc.pages.push({
          id,
          title: typeof meta.title === 'string' && meta.title
            ? meta.title
            : (typeof meta.name === 'string' && meta.name ? meta.name : id),
          icon: meta.icon != null && meta.icon !== '' ? String(meta.icon) : null,
          divider: Boolean(meta.divider),
          html,
          background
        });
      }
    }
    for (const id of Object.keys(pagesObj)) {
      if (seenIds.has(id)) continue;
      if (typeof pagesObj[id] !== 'string') continue;
      seenIds.add(id);
      const background = typeof pageColors[id] === 'string' && pageColors[id] ? pageColors[id] : null;
      doc.pages.push({
        id,
        title: id,
        icon: null,
        divider: false,
        html: pagesObj[id],
        background
      });
    }

    let active = typeof data.activePage === 'string' && data.activePage ? data.activePage : null;
    if (active && !doc.pages.some((page) => page.id === active)) {
      doc.pages.push({
        id: active,
        title: active,
        icon: null,
        divider: false,
        html: '',
        background: typeof pageColors[active] === 'string' ? pageColors[active] : null
      });
    }
    if (!doc.pages.length) {
      doc.pages.push({ id: 'page1', title: 'Page 1', icon: null, divider: false, html: '', background: null });
      active = 'page1';
    }
    if (!active || !doc.pages.some((page) => page.id === active)) {
      const fallback = doc.pages.find((page) => !page.divider) || doc.pages[0];
      active = fallback.id;
    }
    doc.activePageId = active;
    const maxPageNum = doc.pages.reduce((max, page) => {
      const match = /^page(\d+)$/.exec(page.id);
      return match ? Math.max(max, Number(match[1])) : max;
    }, 0);
    doc._pageSeq = Math.max(maxPageNum + 1, 1);

    if (Array.isArray(data.tokens)) {
      for (const token of data.tokens) {
        if (!isPlainObject(token)) continue;
        const name = typeof token.name === 'string' ? token.name.trim() : '';
        if (!name) continue;
        const type = typeof token.type === 'string' && token.type.trim() ? token.type.trim() : 'color';
        const cssVar = typeof token.cssVar === 'string' && /^--[A-Za-z0-9_-]+$/.test(token.cssVar)
          ? token.cssVar
          : tokenCssVarFromName(name);
        if (doc.tokens.some((existing) => existing.name === name || existing.cssVar === cssVar)) continue;
        let value = typeof token.value === 'string' ? token.value : (token.value == null ? '' : String(token.value));
        let aliasOf = typeof token.aliasOf === 'string' && token.aliasOf.trim() ? token.aliasOf.trim() : null;
        if (!aliasOf) {
          const inferred = inferAliasFromValue(value);
          if (inferred) {
            aliasOf = inferred.aliasOf;
            value = '';
          }
        }
        doc.tokens.push({
          name,
          cssVar,
          type,
          value,
          description: typeof token.description === 'string' ? token.description : '',
          aliasOf,
          group: typeof token.group === 'string' && token.group.trim() ? token.group.trim() : groupForType(type)
        });
      }
      try { doc._resolveAliases(); } catch { /* keep stored values if a saved file has a broken alias */ }
    }

    const rawComponents = data.components;
    if (Array.isArray(rawComponents)) {
      for (const comp of rawComponents) {
        if (!isPlainObject(comp)) continue;
        try { doc.upsertComponent(comp, { saved: true }); } catch { /* skip malformed saved components */ }
      }
    } else if (isPlainObject(rawComponents)) {
      for (const [key, value] of Object.entries(rawComponents)) {
        try {
          if (typeof value === 'string') doc.upsertComponent({ id: key, jsx: value }, { saved: true });
          else if (isPlainObject(value)) doc.upsertComponent({ ...value, id: value.id || key }, { saved: true });
        } catch { /* skip malformed saved components */ }
      }
    }

    const rawOverrides = isPlainObject(data.componentOverrides)
      ? data.componentOverrides
      : (isPlainObject(data.overrides) ? data.overrides : null);
    if (rawOverrides) {
      for (const [instanceId, parts] of Object.entries(rawOverrides)) {
        if (!isPlainObject(parts)) continue;
        const map = new Map();
        for (const [partId, patch] of Object.entries(parts)) {
          if (isPlainObject(patch)) map.set(partId, clonePlain(patch));
        }
        if (map.size) doc.overrides.set(String(instanceId), map);
      }
    }

    const rawThreads = Array.isArray(data.commentThreads)
      ? data.commentThreads
      : (Array.isArray(data.comments) ? data.comments : (Array.isArray(data.threads) ? data.threads : []));
    for (const rawThread of rawThreads) {
      if (!isPlainObject(rawThread)) continue;
      const id = typeof rawThread.id === 'string' && rawThread.id.trim() ? rawThread.id.trim() : doc._nextThreadId();
      if (doc.commentThreads.has(id)) continue;
      const createdAt = typeof rawThread.createdAt === 'string' && rawThread.createdAt
        ? rawThread.createdAt
        : new Date().toISOString();
      const author = typeof rawThread.author === 'string' && rawThread.author.trim() ? rawThread.author.trim() : 'You';
      const messages = [];
      if (Array.isArray(rawThread.messages)) {
        for (const msg of rawThread.messages) {
          if (!isPlainObject(msg) || typeof msg.text !== 'string') continue;
          messages.push({
            id: typeof msg.id === 'string' && msg.id ? msg.id : doc._nextMessageId(),
            author: typeof msg.author === 'string' && msg.author.trim() ? msg.author.trim() : author,
            text: msg.text,
            createdAt: typeof msg.createdAt === 'string' && msg.createdAt ? msg.createdAt : createdAt
          });
        }
      } else if (typeof rawThread.text === 'string' && rawThread.text.trim()) {
        messages.push({
          id: doc._nextMessageId(),
          author,
          text: rawThread.text,
          createdAt
        });
      }
      doc.commentThreads.set(id, {
        id,
        nodeId: rawThread.nodeId != null && rawThread.nodeId !== '' ? String(rawThread.nodeId) : null,
        pageId: typeof rawThread.pageId === 'string' && rawThread.pageId ? rawThread.pageId : doc.activePageId,
        x: Number.isFinite(Number(rawThread.x)) ? Number(rawThread.x) : 0,
        y: Number.isFinite(Number(rawThread.y)) ? Number(rawThread.y) : 0,
        status: rawThread.status === 'resolved' ? 'resolved' : 'open',
        author,
        createdAt,
        messages
      });
    }
    return doc;
  }
}
