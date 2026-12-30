/**
 * Page list management for the PaperDocument model.
 */

import { isPlainObject, checkId } from './helpers.js';

/** @typedef {import('../document.js').PaperDocument} PaperDocument */
/** @typedef {{ id: string, title: string, icon: string | null, divider: boolean, html: string, background: string | null }} Page */

/**
 * @param {PaperDocument} doc
 * @returns {string}
 */
export function nextPageId(doc) {
  let n = Math.max(1, doc._pageSeq || 1);
  while (doc.pages.some((p) => p.id === `page${n}`)) n += 1;
  doc._pageSeq = n + 1;
  return `page${n}`;
}

/**
 * @param {PaperDocument} doc
 * @param {{
 *   name?: string,
 *   title?: string,
 *   icon?: string | null,
 *   divider?: boolean,
 *   html?: string,
 *   background?: string | null,
 *   id?: string | null,
 *   index?: number | null
 * }} [options]
 * @returns {Page}
 */
export function createPage(doc, { name, title, icon, divider = false, html = '', background = null, id = null, index = null } = {}) {
  const pageId = typeof id === 'string' && id.trim() ? checkId(id.trim(), 'page') : doc._nextPageId();
  if (doc.pages.some((p) => p.id === pageId)) throw new Error(`Page already exists: ${pageId}`);
  const rawTitle = name !== undefined && name !== null ? name : title;
  let resolvedTitle = typeof rawTitle === 'string' ? rawTitle.trim() : '';
  if (!resolvedTitle) {
    let n = doc.pages.filter((p) => !p.divider).length + 1;
    while (doc.pages.some((p) => p.title === `Page ${n}`)) n += 1;
    resolvedTitle = `Page ${n}`;
  }
  const page = {
    id: pageId,
    title: resolvedTitle,
    icon: icon != null && icon !== '' ? String(icon) : null,
    divider: Boolean(divider),
    html: typeof html === 'string' && !divider ? html : '',
    background: background != null && background !== '' ? String(background) : null
  };
  // Paper Desktop adds a new page right after the page the user is viewing.
  /** @type {number | null} */
  let insertAt = null;
  if (typeof index === 'number' && Number.isInteger(index) && index >= 0) {
    insertAt = Math.min(index, doc.pages.length);
  } else {
    const activeIdx = doc.pages.findIndex((p) => p.id === doc.activePageId);
    insertAt = activeIdx === -1 ? doc.pages.length : activeIdx + 1;
  }
  doc.pages.splice(insertAt, 0, page);
  if (!doc.activePageId) doc.activePageId = page.id;
  return page;
}

/**
 * @param {PaperDocument} doc
 * @param {unknown} pageId
 * @returns {Page | null}
 */
export function getPage(doc, pageId) {
  if (pageId == null) return null;
  const id = String(pageId);
  return doc.pages.find((page) => page.id === id) || null;
}

/**
 * Edits a page's HTML without changing activePageId (works for inactive pages).
 * @param {PaperDocument} doc
 * @param {unknown} pageId
 * @param {unknown} html
 * @returns {Page | null}
 */
export function setPageHtml(doc, pageId, html) {
  const page = doc.getPage(pageId);
  if (!page) return null;
  page.html = page.divider ? '' : String(html ?? ''); // A divider is only a row in the list
  return page;
}

/**
 * @param {PaperDocument} doc
 * @param {unknown} updates
 * @returns {Page[]}
 */
export function updatePages(doc, updates) {
  if (!Array.isArray(updates)) throw new TypeError('updatePages expects an array of page updates.');
  const updated = [];
  for (const update of updates) {
    if (!isPlainObject(update)) throw new TypeError('Each page update must be an object.');
    const id = update.id ?? update.pageId;
    if (id == null || id === '') throw new Error('Each page update needs an id/pageId.');
    const page = doc.getPage(id);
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
    if ('html' in update || page.divider) doc.setPageHtml(page.id, update.html);
    updated.push(page);
  }
  return updated;
}

/**
 * @param {PaperDocument} doc
 * @param {any} [options]
 * @returns {Page[]}
 */
export function arrangePages(doc, options = {}) {
  const opts = Array.isArray(options) ? { order: options } : (isPlainObject(options) ? options : {});
  const removeIds = Array.isArray(opts.removeDividerIds) ? opts.removeDividerIds.map((id) => String(id)) : [];
  const existingById = new Map(doc.pages.map((page) => [page.id, page]));
  const removeSet = new Set();
  for (const id of removeIds) {
    const page = existingById.get(id);
    if (page && page.divider) removeSet.add(id);
  }
  const order = opts.order;
  if (!Array.isArray(order)) throw new TypeError('arrangePages order must be an array of page ids.');

  // Validate the entire order before touching the document, so errors make zero changes.
  const seen = new Set();
  for (const entry of order) {
    if (isPlainObject(entry) && entry.type === 'divider') continue;
    /** @type {string | null} */
    let id = null;
    if (typeof entry === 'string') id = entry;
    else if (isPlainObject(entry) && typeof entry.id === 'string') id = entry.id;
    else throw new Error('arrangePages order entries must be page IDs or { type: "divider" }.');
    if (!id) throw new Error('arrangePages order contains an empty page ID.');
    if (seen.has(id)) throw new Error(`arrangePages order repeats page: ${id}`);
    if (!existingById.has(id)) throw new Error(`arrangePages order contains unknown page: ${id}`);
    seen.add(id);
  }
  for (const page of doc.pages) {
    if (!page.divider && !seen.has(page.id)) {
      throw new Error(`arrangePages order is missing page: ${page.id}`);
    }
  }

  const usedIds = new Set(doc.pages.map((page) => page.id));
  const nextDividerId = () => {
    let n = 1;
    while (usedIds.has(`div-${n}`)) n += 1;
    const id = `div-${n}`;
    usedIds.add(id);
    return id;
  };

  const nextPages = [];
  for (const entry of order) {
    if (isPlainObject(entry) && entry.type === 'divider') {
      nextPages.push({
        id: nextDividerId(),
        title: 'Divider',
        icon: null,
        divider: true,
        html: '',
        background: null
      });
      continue;
    }
    const id = typeof entry === 'string' ? entry : entry.id;
    if (removeSet.has(id)) continue;
    const page = existingById.get(id);
    if (page) nextPages.push(page);
  }

  doc.pages = nextPages;
  if (!doc.pages.some((page) => page.id === doc.activePageId)) {
    const fallback = doc.pages.find((page) => !page.divider) || doc.pages[0] || null;
    doc.activePageId = fallback ? fallback.id : null;
  }
  return doc.pages;
}
