/**
 * Project JSON persistence: serialize PaperDocument to the v1 format and
 * restore documents from saved JSON while preserving legacy compatibility.
 */

import {
  isPlainObject,
  groupForType,
  tokenCssVarFromName,
  inferAliasFromValue,
  isSafeTokenValue,
  clonePlain,
  cloneComponent,
  cloneThread
} from './helpers.js';

/** @typedef {import('../document.js').PaperDocument} PaperDocument */

/**
 * @param {PaperDocument} doc
 * @returns {Record<string, any>}
 */
export function documentToJSON(doc) {
  try { doc._resolveAliases(); } catch { /* never fail a save on an unresolved alias */ }
  // Older files may hold ids like "__proto__". Object.fromEntries() keeps those, assigning them would lose the page.
  const pages = Object.fromEntries(doc.pages.map((page) => [page.id, typeof page.html === 'string' ? page.html : '']));
  const pageColors = Object.fromEntries(doc.pages.filter((page) => page.background != null && page.background !== '').map((page) => [page.id, page.background]));
  const pageMeta = [];
  for (const page of doc.pages) {
    /** @type {Record<string, any>} */
    const meta = { id: page.id, title: page.title ?? page.id };
    if (page.icon != null && page.icon !== '') meta.icon = page.icon;
    if (page.divider) meta.divider = true;
    pageMeta.push(meta);
  }
  const tokens = doc.tokens.map((token) => {
    /** @type {Record<string, any>} */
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
  /** @type {Record<string, any>} */
  const json = {
    version: 1,
    name: doc.name,
    theme: doc.theme,
    activePage: doc.activePageId,
    pageMeta,
    pages,
    pageColors,
    tokens
  };

  if (doc.components.size) {
    json.components = [...doc.components.values()].map(cloneComponent);
  }
  if (doc.overrides.size) {
    const overrides = Object.fromEntries([...doc.overrides.keys()]
      .map((id) => /** @type {[string, Record<string, any>]} */ ([id, /** @type {any} */ (doc.getOverrides(id))]))
      .filter(([, parts]) => Object.keys(parts).length));
    if (Object.keys(overrides).length) json.componentOverrides = overrides;
  }
  if (doc.commentThreads.size) {
    json.commentThreads = [...doc.commentThreads.values()].map(cloneThread);
  }
  return json;
}

/**
 * @param {unknown} raw
 * @param {(options: Record<string, any>) => PaperDocument} createDocument
 * @returns {PaperDocument}
 */
export function documentFromJSON(raw, createDocument) {
  let data = raw;
  if (typeof raw === 'string') {
    try { data = JSON.parse(raw); } catch { throw new Error('Invalid project JSON.'); }
  }
  if (!isPlainObject(data)) throw new TypeError('Project JSON must be an object.');

  const doc = createDocument({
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
  if (!active) {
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
      value = value.replace(/\s+/g, ' ');
      if (!isSafeTokenValue(value)) continue;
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

  if (Array.isArray(data.components)) {
    for (const comp of data.components) {
      if (!isPlainObject(comp)) continue;
      try { doc.upsertComponent(comp, { saved: true }); } catch { /* skip malformed saved components */ }
    }
  }

  const rawOverrides = isPlainObject(data.componentOverrides) ? data.componentOverrides : null;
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

  const rawThreads = Array.isArray(data.commentThreads) ? data.commentThreads : [];
  for (const rawThread of rawThreads) {
    if (!isPlainObject(rawThread)) continue;
    const loadedMessageIds = [];
    if (rawThread.messageId != null) loadedMessageIds.push(rawThread.messageId);
    if (Array.isArray(rawThread.messages)) {
      for (const msg of rawThread.messages) {
        if (isPlainObject(msg)) loadedMessageIds.push(msg.id);
      }
    }
    for (const messageId of loadedMessageIds) {
      const match = typeof messageId === 'string' ? /^msg-(\d+)$/.exec(messageId.trim()) : null;
      if (match) doc._messageSeq = Math.max(doc._messageSeq, Number(match[1]));
    }
  }
  for (const rawThread of rawThreads) {
    if (!isPlainObject(rawThread)) continue;
    const id = typeof rawThread.id === 'string' && rawThread.id.trim() ? rawThread.id.trim() : doc._nextThreadId();
    if (doc.commentThreads.has(id)) continue;
    const thread = doc.addThread({ ...rawThread, id });
    const times = [thread.createdAt, thread.updatedAt, ...thread.messages.map((msg) => msg.createdAt)];
    const clock = /** @type {any} */ (doc);
    for (const time of times) {
      const ms = Date.parse(time);
      if (Number.isFinite(ms) && ms > (clock._commentClock || 0)) clock._commentClock = ms;
    }
  }
  return doc;
}
