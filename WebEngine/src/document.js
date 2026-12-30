/**
 * Paper for iPad — Structured Document Model (pure JS, Node + WebView)
 *
 * Holds pages, typed design tokens, JSX components + override records, comment
 * threads, and optional page backgrounds. Serializes to (and restores from) the
 * existing `project.paper.json` v1 format so older app builds keep working.
 *
 * This module is the coordinator for the pure submodules under `document/`.
 */

import { isPlainObject, checkId } from './document/helpers.js';
import { nextPageId, createPage, getPage, setPageHtml, updatePages, arrangePages } from './document/pages.js';
import {
  uniqueCssVar,
  findTokenForAlias,
  resolveAliases,
  publicToken,
  makeToken,
  createTokens,
  setTokens,
  getTokens,
  tailwindVarName,
  toCssVars,
  toTokensCss,
  getCssVarsMap
} from './document/tokens.js';
import {
  normalizeComponent,
  upsertComponent,
  getComponent,
  listComponents,
  removeComponent,
  setComponentLink,
  recordOverride,
  getOverrides,
  resetOverrides
} from './document/components.js';
import {
  nextThreadId,
  nextMessageId,
  commentTimestamp,
  resolveUserId,
  makeCommentMessage,
  addThread,
  addCommentReply,
  getCommentThread,
  setCommentThreadStatus
} from './document/comments.js';
import {
  commentPageName,
  commentNodeContext,
  truncateMessage,
  serializeCommentMessage,
  commentThreadSummary,
  commentThreadDetail,
  listCommentThreadsPage,
  listThreads,
  listCommentThreadAuthors,
  listAuthors
} from './document/comment-queries.js';
import { documentToJSON, documentFromJSON } from './document/serialization.js';

export { isReservedId } from './document/helpers.js';

/** @typedef {import('./document/pages.js').Page} Page */
/** @typedef {import('./document/tokens.js').TokenRecord} TokenRecord */
/** @typedef {import('./document/components.js').ComponentRecord} ComponentRecord */
/** @typedef {import('./document/comments.js').CommentThread} CommentThread */
/** @typedef {import('./document/comments.js').CommentMessage} CommentMessage */

export class PaperDocument {
  /**
   * @param {Record<string, any>} [options]
   */
  constructor(options = {}) {
    const opts = isPlainObject(options) ? options : {};
    this.name = typeof opts.name === 'string' && opts.name.trim() ? opts.name.trim() : 'Untitled';
    this.theme = opts.theme === 'dark' ? 'dark' : 'light';
    /** @type {Page[]} */
    this.pages = [];
    /** @type {string | null} */
    this.activePageId = 'page1';
    /** @type {TokenRecord[]} */
    this.tokens = [];
    /** @type {Map<string, ComponentRecord>} */
    this.components = new Map();
    /** @type {Map<string, CommentThread>} */
    this.commentThreads = new Map();
    /** @type {Map<string, Map<string, Record<string, any>>>} */
    this.overrides = new Map();
    this._pageSeq = 1;
    this._threadSeq = 0;
    this._messageSeq = 0;
    const initialUserId = typeof opts.currentUserId === 'string' && opts.currentUserId.trim()
      ? opts.currentUserId
      : (typeof opts.userId === 'string' && opts.userId.trim() ? opts.userId : '');
    this.currentUserId = initialUserId.trim() || 'user-local';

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

  _nextPageId() { return nextPageId(this); }

  /**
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
   */
  createPage(options = {}) { return createPage(this, options); }

  getPage(pageId) { return getPage(this, pageId); }

  /** Edits a page's HTML without changing activePageId (works for inactive pages). */
  setPageHtml(pageId, html) { return setPageHtml(this, pageId, html); }

  updatePages(updates) { return updatePages(this, updates); }

  arrangePages(options = {}) { return arrangePages(this, options); }

  /* ───────────────────────────── tokens ───────────────────────────── */

  _uniqueCssVar(base, exclude = null) { return uniqueCssVar(this, base, exclude); }

  _findTokenForAlias(aliasOf) { return findTokenForAlias(this, aliasOf); }

  _resolveAliases() { return resolveAliases(this); }

  _publicToken(token) { return publicToken(token); }

  _makeToken(raw, name, requestedCssVar = '') { return makeToken(this, raw, name, requestedCssVar); }

  createTokens(list) { return createTokens(this, list); }

  /**
   * Updates, creates (upsert), and deletes tokens.
   * A token whose `value` is null or an empty string (or `delete: true`) is deleted unless `aliasOf` is supplied.
   * Alias targets may be token names or cssVars, including aliases created in the same call.
   * Supports Paper Desktop's full CSS variable names (for example `--color-primary`) and `newName` renames.
   */
  setTokens(updates) { return setTokens(this, updates); }

  getTokens(options = {}) { return getTokens(this, options); }

  _tailwindVarName(token) { return tailwindVarName(token); }

  /** CSS custom-property declarations, one per line: `--color-primary: #ff0000;` */
  toCssVars() { return toCssVars(this); }

  /** A full `:root { ... }` stylesheet for standalone index.html exports. */
  toTokensCss(options = {}) { return toTokensCss(this, options); }

  getCssVarsMap() { return getCssVarsMap(this); }

  /* ───────────────────────────── components ───────────────────────────── */

  /**
   * @param {unknown} input
   * @param {ComponentRecord | null} [existing]
   * @param {boolean} [saved]
   */
  _normalizeComponent(input, existing = null, saved = false) {
    return normalizeComponent(input, existing, saved);
  }

  /** `saved` is for components read from a file: those keep the id they have, whatever it is */
  upsertComponent(input, { saved = false } = {}) {
    return upsertComponent(this, input, { saved });
  }

  getComponent(identifier) { return getComponent(this, identifier); }

  listComponents() { return listComponents(this); }

  removeComponent(identifier) { return removeComponent(this, identifier); }

  setComponentLink(identifier, link) { return setComponentLink(this, identifier, link); }

  recordOverride(instanceId, partId, patch) {
    return recordOverride(this, instanceId, partId, patch);
  }

  getOverrides(instanceId) { return getOverrides(this, instanceId); }

  resetOverrides(nodeId) { return resetOverrides(this, nodeId); }

  /* ───────────────────────────── comments ───────────────────────────── */

  _nextThreadId() { return nextThreadId(this); }

  _nextMessageId() { return nextMessageId(this); }

  /** @param {string | null} [prev] */
  _commentTimestamp(prev = null) { return commentTimestamp(this, prev); }

  _resolveUserId(userId) { return resolveUserId(this, userId); }

  /**
   * @param {Record<string, any>} msg
   * @param {string} [fallbackAuthor]
   * @param {string | null} [fallbackCreatedAt]
   */
  _makeCommentMessage(msg, fallbackAuthor = 'You', fallbackCreatedAt = null) {
    return makeCommentMessage(this, msg, fallbackAuthor, fallbackCreatedAt);
  }

  addThread(input = {}) { return addThread(this, input); }

  addCommentReply(threadId, input, maybeText) {
    return addCommentReply(this, threadId, input, maybeText);
  }

  addReply(threadId, input, maybeText) {
    return this.addCommentReply(threadId, input, maybeText);
  }

  commentPageName(pageId) { return commentPageName(this, pageId); }

  /** { id, name, component } for the layer a thread is pinned to, parsed from the saved page markup. */
  commentNodeContext(pageId, nodeId) { return commentNodeContext(this, pageId, nodeId); }

  _truncateMessage(text, max) { return truncateMessage(text, max); }

  _serializeCommentMessage(msg, previewLength = 0) {
    return serializeCommentMessage(this, msg, previewLength);
  }

  commentThreadSummary(thread, previewLength = 240) {
    return commentThreadSummary(this, thread, previewLength);
  }

  commentThreadDetail(thread) { return commentThreadDetail(this, thread); }

  listCommentThreadsPage(options = {}) { return listCommentThreadsPage(this, options); }

  /** Legacy alias; keeps historical default of listing every status. */
  listThreads(filters = {}) { return listThreads(this, filters); }

  getCommentThread(threadId) { return getCommentThread(this, threadId); }

  getThread(threadId) { return this.getCommentThread(threadId); }

  /** @param {unknown} [options] */
  listCommentThreadAuthors(options = {}) { return listCommentThreadAuthors(this, options); }

  listAuthors(pageId) { return listAuthors(this, pageId); }

  setCommentThreadStatus(threadId, status) {
    return setCommentThreadStatus(this, threadId, status);
  }

  setThreadStatus(threadId, status) {
    return this.setCommentThreadStatus(threadId, status);
  }

  /* ───────────────────────────── persistence ───────────────────────────── */

  toJSON() { return documentToJSON(this); }

  static fromJSON(raw) {
    return documentFromJSON(raw, (options) => new PaperDocument(options));
  }
}
