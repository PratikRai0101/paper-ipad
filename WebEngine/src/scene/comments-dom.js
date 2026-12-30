/**
 * Comment pin DOM rendering: the thread lives in the project document and
 * the pin only holds its presentational snapshot.
 */

import { escapeHtml } from '../codegen.js';

/**
 * @typedef {{ author: string, text: string }} CommentMessageView
 * @typedef {{ status?: string, messages?: CommentMessageView[] }} CommentThreadView
 */

/**
 * Draws a comment pin from its thread. The thread lives in the project document; what is in the pin is only its picture.
 * Keeps an open card open and a half-written reply in place.
 *
 * @param {HTMLElement} pin
 * @param {CommentThreadView | null | undefined} thread
 * @returns {void}
 */
export function renderCommentPin(pin, thread) {
  const num = escapeHtml(pin.dataset.commentPin);
  const wasClosed = pin.querySelector('.comment-card')?.classList.contains('hidden') ?? false;
  const draft = pin.querySelector('textarea')?.value || '';
  const resolved = thread?.status === 'resolved';
  pin.classList.toggle('resolved', resolved);
  pin.innerHTML = `
      <span class="comment-badge" data-toggle-comment="">${resolved ? '✓' : num}</span>
      <div class="comment-card${wasClosed ? ' hidden' : ''}">
        <div class="comment-card-head">
          <span>Comment #${num}</span>
          <span class="comment-head-actions">
            ${thread ? `<button class="comment-status" data-thread-status="${resolved ? 'resolved' : 'open'}" title="${resolved ? 'Reopen this thread' : 'Mark as resolved'}">${resolved ? 'Resolved' : 'Open'}</button>` : ''}
            <button class="p-mini-btn" data-close-comment="">×</button>
          </span>
        </div>
        <div class="comment-history">${(thread?.messages || []).map((msg) => `<div class="comment-entry${msg.text.startsWith('✓ ') ? ' mcp' : ''}"><small>${escapeHtml(msg.author)}</small>${escapeHtml(msg.text)}</div>`).join('')}</div>
        <textarea placeholder="${thread ? 'Reply...' : 'Write a comment, or a quick action like fluted glass, dark or tighter...'}"></textarea>
        <div class="comment-chips">
          <button type="button" data-chip="fluted glass">Fluted Glass</button>
          <button type="button" data-chip="dark card + rounded">Dark Card</button>
          <button type="button" data-chip="tighter">Tighter</button>
        </div>
        <div class="comment-card-actions">
          <button class="p-mini-btn" data-del-comment="" title="Delete pin" style="font-size:11px;width:auto;padding:0 6px;">Delete</button>
          <button class="p-mini-btn" data-save-comment="" style="font-size:11px;width:auto;padding:0 7px;">${thread ? 'Reply' : 'Save'}</button>
          <button class="comment-apply-btn" data-apply-comment="" title="Runs a built-in edit on this iPad. No agent is involved">Quick Action</button>
        </div>
      </div>
    `;
  const textarea = pin.querySelector('textarea');
  if (draft && textarea) textarea.value = draft;
}

/**
 * @typedef {{
 *   worldEl: HTMLElement,
 *   snapshot: () => void,
 *   onChange: (kind: string) => void
 * }} CommentPinScene
 */

/**
 * Creates a numbered comment pin at canvas coordinates, mounts it and focuses
 * its textarea.
 *
 * @param {CommentPinScene} scene
 * @param {number} worldX
 * @param {number} worldY
 * @param {string | null | undefined} targetNodeId
 * @returns {HTMLElement}
 */
export function addCommentPinToScene(scene, worldX, worldY, targetNodeId) {
  scene.snapshot();
  let maxNum = 0;
  scene.worldEl.querySelectorAll('.comment-pin').forEach((p) => {
    const pin = /** @type {HTMLElement} */ (p);
    maxNum = Math.max(maxNum, Number(pin.dataset.commentPin) || 0);
  });
  const num = maxNum + 1;
  const pin = document.createElement('div');
  pin.className = 'comment-pin';
  pin.dataset.commentPin = String(num);
  pin.dataset.targetNodeId = targetNodeId || '';
  pin.dataset.tip = `Comment #${num}`;
  pin.style.left = `${Math.round(worldX)}px`;
  pin.style.top = `${Math.round(worldY)}px`;
  renderCommentPin(pin, null);
  scene.worldEl.appendChild(pin);
  pin.querySelector('textarea')?.focus();
  scene.onChange('comment');
  return pin;
}
