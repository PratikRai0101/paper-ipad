/**
 * Read-side comment queries: node context, summaries, details, paginated
 * listing and contributor aggregation.
 */

import { isPlainObject, authorUserIdFor } from './helpers.js';

/** @typedef {import('../document.js').PaperDocument} PaperDocument */
/** @typedef {{ id: string, nodeId: string | null, pageId: string, x: number, y: number, status: string, author: string, authorUserId: string, createdAt: string, updatedAt: string, messages: any[] }} CommentThread */
/** @typedef {{ userId: string, displayName: string, threadsStarted: number, threadCount: number, messageCount: number, firstSeenAt: string | null, lastActivityAt: string | null, lastSeenAt: string | null }} CommentAuthor */

/**
 * @param {PaperDocument} doc
 * @param {unknown} pageId
 * @returns {string | null}
 */
export function commentPageName(doc, pageId) {
  const page = doc.getPage(pageId);
  return page ? page.title : null;
}

/**
 * { id, name, component } for the layer a thread is pinned to, parsed from the saved page markup.
 * @param {PaperDocument} doc
 * @param {unknown} pageId
 * @param {unknown} nodeId
 * @returns {{ id: string, name: string, component: string } | null}
 */
export function commentNodeContext(doc, pageId, nodeId) {
  if (nodeId == null || nodeId === '') return null;
  const page = doc.getPage(pageId);
  if (!page || page.divider) return null;
  const id = String(nodeId);
  if (id === page.id) return { id: page.id, name: '(page root)', component: 'PageRoot' };
  const html = typeof page.html === 'string' ? page.html : '';
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tag = new RegExp(`<([a-z][\\w:-]*)\\b[^>]*\\bdata-node-id\\s*=\\s*["']${escaped}["'][^>]*>`, 'i').exec(html);
  if (!tag) return { id, name: id, component: 'Node' };
  const attrs = tag[0];
  const label = /\bdata-label\s*=\s*"([^"]*)"|\bdata-label\s*=\s*'([^']*)'/i.exec(attrs);
  const shader = /\bdata-shader\s*=\s*["']([^"']+)["']/i.exec(attrs);
  const component = /\bdata-component-ref\s*=\s*["']([^"']+)["']/i.exec(attrs);
  const name = (label && (label[1] ?? label[2])) || id;
  let kind = 'Node';
  if (shader) kind = 'Shader';
  else if (component) kind = 'Instance';
  else if (/\bclass\s*=\s*["'][^"']*\bpaper-artboard\b/.test(attrs)) kind = 'Frame';
  else if (/^(h[1-6]|p|span|strong|em|b|i|small|a|li|label|button)$/i.test(tag[1])) kind = 'Text';
  else if (/^(img|svg)$/i.test(tag[1])) kind = tag[1].toLowerCase() === 'img' ? 'Image' : 'SVG';
  return { id, name, component: kind };
}

/**
 * @param {unknown} text
 * @param {number} max
 * @returns {{ text: string, truncated: boolean }}
 */
export function truncateMessage(text, max) {
  const value = String(text ?? '');
  if (!max || value.length <= max) return { text: value, truncated: false };
  let cut = value.slice(0, Math.max(0, max - 15));
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xD800 && last <= 0xDBFF) cut = cut.slice(0, -1);
  return { text: `${cut}... [truncated]`, truncated: true };
}

/**
 * @param {PaperDocument} doc
 * @param {Record<string, any>} msg
 * @param {number} [previewLength]
 * @returns {Record<string, any>}
 */
export function serializeCommentMessage(doc, msg, previewLength = 0) {
  const raw = typeof msg.text === 'string' ? msg.text : '';
  const clipped = previewLength && raw.length > previewLength
    ? doc._truncateMessage(raw, previewLength)
    : { text: raw, truncated: false };
  // The preview path truncates to previewLength characters (including the marker), like Paper Desktop.
  const text = clipped.text;
  const author = typeof msg.author === 'string' && msg.author.trim() ? msg.author.trim() : 'You';
  return {
    messageId: msg.id,
    id: msg.id,
    authorUserId: msg.authorUserId || authorUserIdFor(author),
    authorDisplayName: author,
    author,
    text,
    ...(previewLength ? { truncated: clipped.truncated } : {}),
    mentions: Array.isArray(msg.mentions) ? msg.mentions : [],
    reactions: Array.isArray(msg.reactions) ? msg.reactions : [],
    attachments: Array.isArray(msg.attachments) ? msg.attachments : [],
    createdAt: msg.createdAt,
    updatedAt: msg.updatedAt || msg.createdAt
  };
}

/**
 * @param {PaperDocument} doc
 * @param {CommentThread} thread
 * @param {number} [previewLength]
 * @returns {Record<string, any>}
 */
export function commentThreadSummary(doc, thread, previewLength = 240) {
  const messages = Array.isArray(thread.messages) ? thread.messages : [];
  const first = messages[0];
  const preview = first ? doc._serializeCommentMessage(first, previewLength) : null;
  const author = typeof thread.author === 'string' && thread.author.trim() ? thread.author.trim() : 'You';
  const previewText = preview ? preview.text : '';
  return {
    commentThreadId: thread.id,
    id: thread.id,
    pageId: thread.pageId,
    pageName: doc.commentPageName(thread.pageId),
    nodeId: thread.nodeId,
    node: doc.commentNodeContext(thread.pageId, thread.nodeId),
    status: thread.status,
    x: thread.x,
    y: thread.y,
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt || thread.createdAt,
    messageCount: messages.length,
    replyCount: Math.max(0, messages.length - 1),
    authorUserId: thread.authorUserId || authorUserIdFor(author),
    authorDisplayName: author,
    author,
    firstMessagePreview: preview,
    preview: previewText,
    messages: preview ? [preview] : []
  };
}

/**
 * @param {PaperDocument} doc
 * @param {CommentThread} thread
 * @returns {Record<string, any>}
 */
export function commentThreadDetail(doc, thread) {
  const messages = (Array.isArray(thread.messages) ? thread.messages : []).map((msg) => doc._serializeCommentMessage(msg, 0));
  const author = typeof thread.author === 'string' && thread.author.trim() ? thread.author.trim() : 'You';
  return {
    commentThreadId: thread.id,
    id: thread.id,
    pageId: thread.pageId,
    pageName: doc.commentPageName(thread.pageId),
    nodeId: thread.nodeId,
    node: doc.commentNodeContext(thread.pageId, thread.nodeId),
    status: thread.status,
    xOffset: thread.x,
    yOffset: thread.y,
    x: thread.x,
    y: thread.y,
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt || thread.createdAt,
    authorUserId: thread.authorUserId || authorUserIdFor(author),
    authorDisplayName: author,
    author,
    messageCount: messages.length,
    replyCount: Math.max(0, messages.length - 1),
    messages
  };
}

/**
 * @param {PaperDocument} doc
 * @param {string | Record<string, any>} [options]
 * @returns {{ threads: CommentThread[], count: number, offset: number, truncated: boolean }}
 */
export function listCommentThreadsPage(doc, options = {}) {
  const opts = typeof options === 'string' ? { pageId: options } : (isPlainObject(options) ? options : {});
  const status = opts.status == null || opts.status === '' ? 'open' : opts.status;
  const statusList = Array.isArray(status) ? status.map((value) => String(value)) : null;
  if (statusList) {
    for (const value of statusList) {
      if (value !== 'open' && value !== 'resolved' && value !== 'all') {
        throw new Error(`Unknown comment thread status: ${value}. Use "open", "resolved", or "all".`);
      }
    }
  } else if (status !== 'open' && status !== 'resolved' && status !== 'all') {
    throw new Error(`Unknown comment thread status: ${status}. Use "open", "resolved", or "all".`);
  }
  const pageId = opts.pageId != null && opts.pageId !== '' ? String(opts.pageId) : null;
  const currentPageOnly = !pageId && opts.currentPageOnly === true;
  const nodeId = opts.nodeId != null && opts.nodeId !== '' ? String(opts.nodeId) : null;
  const threadAuthorUserId = doc._resolveUserId(opts.threadAuthorUserId);
  const participantUserId = doc._resolveUserId(opts.participantUserId);
  const search = typeof opts.search === 'string' ? opts.search.trim().toLowerCase() : '';
  const searchScope = opts.searchScope === 'first-message' ? 'first-message' : 'all-messages';
  const legacyAuthor = opts.author != null && opts.author !== '' ? String(opts.author) : null;

  const sortField = opts.sortField == null || opts.sortField === '' ? 'page' : String(opts.sortField);
  if (sortField !== 'page' && sortField !== 'createdAt' && sortField !== 'updatedAt') {
    throw new Error(`Unknown comment sort field: ${sortField}. Use "page", "createdAt", or "updatedAt".`);
  }
  const sortDirection = opts.sortDirection == null || opts.sortDirection === '' ? 'asc' : String(opts.sortDirection);
  if (sortDirection !== 'asc' && sortDirection !== 'desc') {
    throw new Error(`Unknown comment sort direction: ${sortDirection}. Use "asc" or "desc".`);
  }

  let limit = opts.limit == null ? 50 : Math.floor(Number(opts.limit));
  if (!Number.isFinite(limit)) limit = 50;
  limit = Math.min(200, Math.max(1, limit));
  let offset = opts.offset == null ? 0 : Math.floor(Number(opts.offset));
  if (!Number.isFinite(offset)) offset = 0;
  offset = Math.max(0, offset);

  const threads = [...doc.commentThreads.values()];
  const filtered = [];
  for (let idx = 0; idx < threads.length; idx += 1) {
    const thread = threads[idx];
    if (pageId) {
      if (thread.pageId !== pageId) continue;
    } else if (currentPageOnly && thread.pageId !== doc.activePageId) {
      continue;
    }
    if (nodeId && thread.nodeId !== nodeId) continue;
    if (statusList) {
      if (!statusList.includes('all') && !statusList.includes(thread.status)) continue;
    } else if (status !== 'all' && thread.status !== status) {
      continue;
    }
    const threadAuthor = thread.authorUserId || authorUserIdFor(thread.author);
    const messages = Array.isArray(thread.messages) ? thread.messages : [];
    if (threadAuthorUserId && threadAuthor !== threadAuthorUserId) continue;
    if (participantUserId) {
      const isParticipant = threadAuthor === participantUserId
        || messages.some((msg) => (msg.authorUserId || authorUserIdFor(msg.author)) === participantUserId);
      if (!isParticipant) continue;
    }
    if (legacyAuthor) {
      const matchesAuthor = thread.author === legacyAuthor || messages.some((msg) => msg.author === legacyAuthor);
      if (!matchesAuthor) continue;
    }
    if (search) {
      const scopedMessages = searchScope === 'first-message' ? messages.slice(0, 1) : messages;
      const names = [thread.author];
      if (searchScope === 'first-message') {
        if (messages[0]) names.push(messages[0].author);
      } else {
        for (const msg of messages) names.push(msg.author);
      }
      const haystack = [...names.filter(Boolean).map(String), ...scopedMessages.map((msg) => String(msg.text ?? ''))]
        .join('\n')
        .toLowerCase();
      if (!haystack.includes(search)) continue;
    }
    filtered.push({ thread, idx });
  }

  const pageOrder = new Map(doc.pages.map((page, idx) => [page.id, idx]));
  /** @param {string} value @returns {number} */
  const timeValue = (value) => {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : 0;
  };
  filtered.sort((a, b) => {
    let diff = 0;
    if (sortField === 'page') {
      const av = pageOrder.get(a.thread.pageId) ?? Number.MAX_SAFE_INTEGER;
      const bv = pageOrder.get(b.thread.pageId) ?? Number.MAX_SAFE_INTEGER;
      diff = av === bv ? 0 : (av < bv ? -1 : 1);
    } else if (sortField === 'createdAt') {
      const av = timeValue(a.thread.createdAt);
      const bv = timeValue(b.thread.createdAt);
      diff = av === bv ? 0 : (av < bv ? -1 : 1);
    } else {
      const av = timeValue(a.thread.updatedAt || a.thread.createdAt);
      const bv = timeValue(b.thread.updatedAt || b.thread.createdAt);
      diff = av === bv ? 0 : (av < bv ? -1 : 1);
    }
    if (diff === 0) diff = a.idx - b.idx;
    return sortDirection === 'desc' ? -diff : diff;
  });

  const page = filtered.slice(offset, offset + limit).map(({ thread }) => thread);
  return {
    threads: page,
    count: filtered.length,
    offset,
    truncated: offset + page.length < filtered.length
  };
}

/**
 * Legacy alias; keeps historical default of listing every status.
 * @param {PaperDocument} doc
 * @param {string | Record<string, any>} [filters]
 * @returns {CommentThread[]}
 */
export function listThreads(doc, filters = {}) {
  const f = typeof filters === 'string' ? { pageId: filters } : (isPlainObject(filters) ? filters : {});
  const opts = { ...f };
  if (opts.status == null || opts.status === '') opts.status = 'all';
  if (opts.limit == null) opts.limit = 200;
  return doc.listCommentThreadsPage(opts).threads;
}

/**
 * @param {PaperDocument} doc
 * @param {unknown} [options]
 * @returns {CommentAuthor[]}
 */
export function listCommentThreadAuthors(doc, options = {}) {
  const opts = typeof options === 'string' ? { pageId: options } : (isPlainObject(options) ? options : {});
  const pageId = opts.pageId != null && opts.pageId !== '' ? String(opts.pageId) : null;
  /** @type {Map<string, CommentAuthor>} */
  const authors = new Map();
  /**
   * @param {unknown} author
   * @param {unknown} explicitUserId
   * @param {string | null | undefined} time
   * @param {'thread' | 'message'} kind
   */
  const touch = (author, explicitUserId, time, kind) => {
    const displayName = typeof author === 'string' && author.trim() ? author.trim() : 'You';
    const userId = authorUserIdFor(displayName, explicitUserId);
    let entry = authors.get(userId);
    if (!entry) {
      entry = {
        userId,
        displayName,
        threadsStarted: 0,
        threadCount: 0,
        messageCount: 0,
        firstSeenAt: null,
        lastActivityAt: null,
        lastSeenAt: null
      };
      authors.set(userId, entry);
    }
    if (kind === 'thread') { entry.threadCount += 1; entry.threadsStarted += 1; }
    else entry.messageCount += 1;
    if (time) {
      if (!entry.firstSeenAt || time < entry.firstSeenAt) entry.firstSeenAt = time;
      if (!entry.lastSeenAt || time > entry.lastSeenAt) {
        entry.lastSeenAt = time;
        entry.lastActivityAt = time;
      }
    }
  };
  for (const thread of doc.commentThreads.values()) {
    if (pageId && thread.pageId !== pageId) continue;
    touch(thread.author, thread.authorUserId, thread.createdAt, 'thread');
    for (const msg of thread.messages || []) {
      touch(msg.author, msg.authorUserId, msg.createdAt, 'message');
    }
  }
  return [...authors.values()];
}

/**
 * @param {PaperDocument} doc
 * @param {unknown} pageId
 * @returns {string[]}
 */
export function listAuthors(doc, pageId) {
  return doc.listCommentThreadAuthors(pageId).map((author) => author.displayName);
}
