/**
 * MCP result formatting and adapter hook helpers.
 */

import { isPlainObject } from './validate.js';

/** @typedef {import('./types.js').McpToolResult} McpToolResult */

/** @param {any} value @returns {McpToolResult} */
export function okResult(value) {
  let text;
  if (typeof value === 'string') text = value;
  else if (value === undefined) text = 'OK';
  else {
    try { text = JSON.stringify(value, null, 2); } catch { text = String(value); }
  }
  return { content: [{ type: 'text', text }] };
}

/** @param {any} message @returns {McpToolResult} */
export function errorResult(message) {
  return { isError: true, content: [{ type: 'text', text: String(message) }] };
}

/** @param {any} result @returns {McpToolResult} */
export function formatHookOutput(result) {
  if (result === undefined) return okResult({ ok: true });
  if (result && typeof result === 'object' && Array.isArray(result.content)) return result;
  if (result && typeof result === 'object' && typeof result.base64 === 'string' && typeof result.mimeType === 'string' && result.mimeType.startsWith('image/')) {
    return {
      content: [
        { type: 'image', data: result.base64, mimeType: result.mimeType },
        { type: 'text', text: JSON.stringify({ ok: true, mimeType: result.mimeType, bytes: result.base64.length }) }
      ]
    };
  }
  return okResult(result);
}

/** An image block when the image's data is at hand, and what is known about it either way */
/** @param {any} result @returns {McpToolResult} */
export function imageResult(result) {
  const image = isPlainObject(result) ? result.image : null;
  const embedded = /^data:([^;,]+);base64,(.+)$/is.exec(image?.src ?? image?.url ?? '');
  const mimeType = image?.mimeType ?? embedded?.[1];
  const data = image?.data ?? embedded?.[2];
  if (!data || !/^image\//.test(mimeType ?? '')) return okResult(result);
  const { data: _data, src: _src, url: _url, ...about } = image;
  return {
    content: [
      { type: 'image', data, mimeType },
      { type: 'text', text: JSON.stringify({ ...result, image: { ...about, mimeType } }) }
    ]
  };
}

export function getFailure(result) {
  if (result && typeof result === 'object' && result.ok === false) {
    return String(result.error || result.message || 'Operation failed.');
  }
  return null;
}

export function mutationFailure(result) {
  return result === false || result === null ? 'Operation failed.' : getFailure(result);
}

export function nonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

export function getHook(adapter, names) {
  if (!adapter) return null;
  for (const name of names) {
    if (typeof adapter[name] === 'function') return { fn: adapter[name], thisArg: adapter, name };
  }
  return null;
}

export function invokeHook(hook, args, sessionId) {
  const result = hook.fn.call(hook.thisArg, args, sessionId);
  if (result && typeof result.then === 'function') {
    throw new Error(`Adapter hook "${hook.name}" returned a Promise; the MCP dispatcher is synchronous.`);
  }
  return result;
}

export function pageSummary(page) {
  return {
    id: page.id,
    title: page.title,
    icon: page.icon ?? null,
    divider: Boolean(page.divider),
    background: page.background ?? null
  };
}

export const uniqueIds = (ids) => [...new Set(ids.map((id) => id.trim()).filter(Boolean))];

export function wildcardMatch(pattern, value) {
  const source = String(pattern).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*+/g, '[\\s\\S]*');
  return new RegExp(`^${source}$`, 'i').test(String(value ?? ''));
}

