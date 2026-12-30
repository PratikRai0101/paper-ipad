/**
 * Comment thread creation, replies, ids, timestamps and status updates.
 */

import { isPlainObject, cloneJson, authorUserIdFor } from './helpers.js';

/** @typedef {import('../document.js').PaperDocument} PaperDocument */
/** @typedef {{ id: string, author: string, authorUserId: string, text: string, createdAt: string, reactions: any[], attachments: any[] }} CommentMessage */
/** @typedef {{ id: string, nodeId: string | null, pageId: string, x: number, y: number, status: string, author: string, authorUserId: string, createdAt: string, updatedAt: string, messages: CommentMessage[] }} CommentThread */

/**
 * @param {PaperDocument} doc
 * @returns {string}
 */
export function nextThreadId(doc) {
  let n = Math.max(0, doc._threadSeq || 0) + 1;
  while (doc.commentThreads.has(`thread-${n}`)) n += 1;
  doc._threadSeq = n;
  return `thread-${n}`;
}

/**
 * @param {PaperDocument} doc
 * @returns {string}
 */
export function nextMessageId(doc) {
  doc._messageSeq = Math.max(0, doc._messageSeq || 0) + 1;
  return `msg-${doc._messageSeq}`;
}

/**
 * @param {PaperDocument} doc
 * @param {string | null} [prev]
 * @returns {string}
 */
export function commentTimestamp(doc, prev = null) {
  const prevMs = prev ? Date.parse(prev) : NaN;
  const clock = /** @type {any} */ (doc);
  const floor = Math.max(Date.now(), (clock._commentClock || 0) + 1, Number.isFinite(prevMs) ? prevMs + 1 : 0);
  clock._commentClock = floor;
  return new Date(floor).toISOString();
}

/**
 * @param {PaperDocument} doc
 * @param {unknown} userId
 * @returns {string | null}
 */
export function resolveUserId(doc, userId) {
  const raw = typeof userId === 'string' ? userId.trim() : '';
  if (!raw) return null;
  return raw === 'current-user' ? (doc.currentUserId || 'user-local') : raw;
}

/**
 * @param {PaperDocument} doc
 * @param {Record<string, any>} msg
 * @param {string} [fallbackAuthor]
 * @param {string | null} [fallbackCreatedAt]
 * @returns {CommentMessage}
 */
export function makeCommentMessage(doc, msg, fallbackAuthor = 'You', fallbackCreatedAt = null) {
  const author = typeof msg.author === 'string' && msg.author.trim() ? msg.author.trim() : fallbackAuthor;
  return {
    id: typeof msg.id === 'string' && msg.id ? msg.id : doc._nextMessageId(),
    author,
    authorUserId: authorUserIdFor(author, msg.authorUserId),
    text: typeof msg.text === 'string' ? msg.text : '',
    createdAt: typeof msg.createdAt === 'string' && msg.createdAt ? msg.createdAt : (fallbackCreatedAt || doc._commentTimestamp()),
    reactions: Array.isArray(msg.reactions) ? (cloneJson(msg.reactions) || []) : [],
    attachments: Array.isArray(msg.attachments) ? (cloneJson(msg.attachments) || []) : []
  };
}

/**
 * @param {PaperDocument} doc
 * @param {unknown} [input]
 * @returns {CommentThread}
 */
export function addThread(doc, input = {}) {
  if (!isPlainObject(input)) throw new TypeError('addThread expects an object.');
  const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : doc._nextThreadId();
  if (doc.commentThreads.has(id)) throw new Error(`Comment thread already exists: ${id}`);
  const author = typeof input.author === 'string' && input.author.trim() ? input.author.trim() : 'You';
  const authorUserId = authorUserIdFor(author, input.authorUserId);
  const createdAt = typeof input.createdAt === 'string' && input.createdAt ? input.createdAt : doc._commentTimestamp();
  const pageId = typeof input.pageId === 'string' && input.pageId ? input.pageId : (doc.activePageId || 'page1');
  const messages = [];
  if (Array.isArray(input.messages)) {
    for (const msg of input.messages) {
      if (!isPlainObject(msg) || typeof msg.text !== 'string') continue;
      const msgAuthor = typeof msg.author === 'string' && msg.author.trim() ? msg.author.trim() : author;
      const msgFallbackId = msgAuthor === author ? authorUserId : undefined;
      messages.push(doc._makeCommentMessage({
        ...msg,
        author: msgAuthor,
        authorUserId: msg.authorUserId != null ? msg.authorUserId : msgFallbackId,
        createdAt: typeof msg.createdAt === 'string' && msg.createdAt ? msg.createdAt : createdAt
      }, author, createdAt));
    }
  } else {
    const initialText = typeof input.text === 'string'
      ? input.text
      : (typeof input.message === 'string' ? input.message : '');
    if (initialText.trim()) {
      messages.push(doc._makeCommentMessage({
        id: input.messageId,
        author,
        authorUserId,
        text: initialText,
        createdAt,
        reactions: input.reactions,
        attachments: input.attachments
      }, author, createdAt));
    }
  }
  let updatedAt = typeof input.updatedAt === 'string' && input.updatedAt ? input.updatedAt : createdAt;
  for (const msg of messages) {
    if (msg.createdAt && msg.createdAt > updatedAt) updatedAt = msg.createdAt;
  }
  const thread = {
    id,
    nodeId: input.nodeId != null && input.nodeId !== '' ? String(input.nodeId) : null,
    pageId,
    x: Number.isFinite(Number(input.x)) ? Number(input.x) : 0,
    y: Number.isFinite(Number(input.y)) ? Number(input.y) : 0,
    status: input.status === 'resolved' ? 'resolved' : 'open',
    author,
    authorUserId,
    createdAt,
    updatedAt,
    messages
  };
  doc.commentThreads.set(id, thread);
  return thread;
}

/**
 * @param {PaperDocument} doc
 * @param {any} threadId
 * @param {any} [input]
 * @param {any} [maybeText]
 * @returns {CommentMessage | null}
 */
export function addCommentReply(doc, threadId, input, maybeText) {
  if (isPlainObject(threadId) && (threadId.threadId != null || threadId.commentThreadId != null)) {
    const box = threadId;
    const targetId = box.threadId != null ? box.threadId : box.commentThreadId;
    const rest = { ...box };
    delete rest.threadId;
    delete rest.commentThreadId;
    return doc.addCommentReply(targetId, rest, input);
  }
  const thread = doc.commentThreads.get(String(threadId ?? ''));
  if (!thread) return null;
  let reply;
  if (typeof input === 'string') {
    reply = typeof maybeText === 'string' ? { author: input, text: maybeText } : { text: input };
  } else if (isPlainObject(input)) {
    reply = input;
  } else {
    throw new TypeError('addCommentReply expects a reply object or string.');
  }
  const text = typeof reply.text === 'string' ? reply.text : '';
  if (!text.trim()) throw new Error('Reply text is required.');
  const author = typeof reply.author === 'string' && reply.author.trim() ? reply.author.trim() : 'You';
  const createdAt = typeof reply.createdAt === 'string' && reply.createdAt
    ? reply.createdAt
    : doc._commentTimestamp(thread.updatedAt);
  const message = doc._makeCommentMessage({
    id: reply.id,
    author,
    authorUserId: reply.authorUserId,
    text,
    createdAt,
    reactions: reply.reactions,
    attachments: reply.attachments
  }, author, createdAt);
  thread.messages.push(message);
  if (!thread.updatedAt || message.createdAt > thread.updatedAt) thread.updatedAt = message.createdAt;
  return message;
}

/**
 * @param {PaperDocument} doc
 * @param {unknown} threadId
 * @returns {CommentThread | null}
 */
export function getCommentThread(doc, threadId) {
  if (threadId == null) return null;
  return doc.commentThreads.get(String(threadId)) || null;
}

/**
 * @param {PaperDocument} doc
 * @param {unknown} threadId
 * @param {string} status
 * @returns {CommentThread | null}
 */
export function setCommentThreadStatus(doc, threadId, status) {
  if (status !== 'open' && status !== 'resolved') {
    throw new Error(`Invalid comment thread status: ${status}. Use "open" or "resolved".`);
  }
  const thread = doc.getCommentThread(threadId);
  if (!thread) return null;
  if (thread.status !== status) {
    thread.status = status;
    thread.updatedAt = doc._commentTimestamp(thread.updatedAt);
  }
  return thread;
}
