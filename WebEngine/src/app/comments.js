/**
 * Comment pins and threads: legacy pin adoption, syncing DOM pins with document threads,
 * and delegated pointer/click interactions for the comment card (replies, resolve, delete,
 * quick actions).
 * Public API: createComments(app) -> { syncCommentPins, adoptPins, bindCommentDelegation }.
 */
import { renderCommentPin } from '../scene.js';
import { nodeSelector } from '../components.js';

/** @typedef {import('../document.js').PaperDocument} PaperDocument */
/** @typedef {import('../scene.js').PaperScene} PaperScene */
/** @typedef {import('../tools.js').PencilTools} PencilTools */
/** @typedef {import('../document/comments.js').CommentThread} CommentThread */

/**
 * @typedef {Object} CommentsApp
 * @property {PaperDocument} document
 * @property {string} activePage
 * @property {HTMLElement} worldEl
 * @property {WeakMap<Element, string>} drawnThreads
 * @property {PaperScene} scene
 * @property {PencilTools} tools
 * @property {() => void} onSceneMutated
 * @property {() => void} syncNativeExclusions
 * @property {(message: string) => void} showToast
 */

/**
 * @param {CommentsApp} app
 */
export function createComments(app) {
  /** @param {HTMLElement} pin @returns {{ nodeId: string | null, x: number, y: number }} */
  const pinPlace = (pin) => ({
    nodeId: pin.dataset.targetNodeId || null,
    x: parseFloat(pin.style.left) || 0,
    y: parseFloat(pin.style.top) || 0
  });

  /**
   * Adds a message to a pin's thread, which starts with the first one
   * @param {HTMLElement} pin
   * @param {string} text
   * @returns {void}
   */
  const addComment = (pin, text) => {
    const doc = app.document;
    const thread = doc.getThread(pin.dataset.threadId);
    if (thread) doc.addReply(thread.id, { text });
    else pin.dataset.threadId = doc.addThread({ ...pinPlace(pin), pageId: app.activePage, text }).id;
    syncCommentPins();
  };

  /** Makes the pins on screen match the comment threads of this page */
  const syncCommentPins = () => {
    const pins = [...app.worldEl.querySelectorAll('.comment-pin')].filter((el) => el instanceof HTMLElement);
    let last = Math.max(0, ...pins.map((pin) => Number(pin.dataset.commentPin) || 0));
    /**
     * @param {HTMLElement} pin
     * @param {CommentThread | null} thread
     * @returns {void}
     */
    const draw = (pin, thread) => {
      const shown = JSON.stringify(thread);
      if (app.drawnThreads.get(pin) === shown) return;
      renderCommentPin(pin, thread);
      app.drawnThreads.set(pin, shown);
    };
    const drawn = new Set();
    for (const pin of pins) {
      const thread = app.document.getThread(pin.dataset.threadId);
      if (thread) { draw(pin, thread); drawn.add(thread.id); }
      else if (!pin.querySelector('.comment-head-actions')) draw(pin, null); // Drawn by an older version
    }
    for (const thread of app.document.listThreads({ pageId: app.activePage })) {
      if (drawn.has(thread.id)) continue;
      last += 1;
      const pin = document.createElement('div');
      pin.className = 'comment-pin';
      Object.assign(pin.dataset, { commentPin: String(last), targetNodeId: thread.nodeId || '', threadId: thread.id, tip: `Comment #${last}` });
      pin.style.left = `${thread.x}px`;
      pin.style.top = `${thread.y}px`;
      draw(pin, thread);
      pin.querySelector('.comment-card')?.classList.add('hidden');
      app.worldEl.appendChild(pin);
    }
  };

  /**
   * Comments saved before threads existed only had their text in the pin. Returns whether any were turned into threads.
   * @param {ParentNode} root
   * @param {string} pageId
   * @returns {boolean}
   */
  const adoptPins = (root, pageId) => {
    let adopted = false;
    root.querySelectorAll('.comment-pin').forEach((pin) => {
      if (!(pin instanceof HTMLElement)) return;
      if (app.document.getThread(pin.dataset.threadId)) return;
      const messages = [...pin.querySelectorAll('.comment-entry')].map((el) => {
        el.querySelector('small')?.remove();
        return { text: (el.textContent || '').trim() };
      }).filter((msg) => msg.text);
      delete pin.dataset.threadId;
      if (messages.length) pin.dataset.threadId = app.document.addThread({ ...pinPlace(pin), pageId, messages }).id;
      adopted = true;
    });
    return adopted;
  };

  /** Delegated Comment Pin interactions — works for all new AND auto-saved/restored comments! */
  const bindCommentDelegation = () => {
    app.worldEl.addEventListener('pointerdown', (e) => {
      if (e.target instanceof Element && e.target.closest('.comment-pin')) e.stopPropagation();
    });

    app.worldEl.addEventListener('click', (e) => {
      const target = e.target instanceof Element ? e.target : null;
      const pin = target?.closest('.comment-pin');
      if (!target || !(pin instanceof HTMLElement)) return;
      e.stopPropagation();

      const card = pin.querySelector('.comment-card');
      const ta = pin.querySelector('textarea');

      if (target.closest('[data-toggle-comment]') || target === pin) {
        // Close other open comment cards so canvas stays clean
        app.worldEl.querySelectorAll('.comment-card').forEach((c) => {
          if (c !== card) c.classList.add('hidden');
        });
        card?.classList.toggle('hidden');
        if (card && !card.classList.contains('hidden')) {
          ta?.focus();
        }
        app.syncNativeExclusions();
        return;
      }

      if (target.closest('[data-close-comment]')) {
        card?.classList.add('hidden');
        app.syncNativeExclusions();
        return;
      }

      if (target.closest('[data-del-comment]')) {
        app.scene.snapshot();
        if (pin.dataset.threadId) app.document.commentThreads.delete(pin.dataset.threadId);
        pin.remove();
        app.onSceneMutated();
        app.syncNativeExclusions();
        app.showToast('Comment deleted');
        return;
      }

      const status = target.closest('[data-thread-status]');
      if (status instanceof HTMLElement) {
        app.scene.snapshot();
        const next = status.dataset.threadStatus === 'open' ? 'resolved' : 'open';
        app.document.setThreadStatus(pin.dataset.threadId, next);
        syncCommentPins();
        app.onSceneMutated();
        app.showToast(next === 'resolved' ? 'Comment resolved' : 'Comment reopened');
        return;
      }

      const chip = target.closest('[data-chip]');
      if (chip instanceof HTMLElement && ta) {
        ta.value = chip.dataset.chip ?? '';
        ta.focus();
        return;
      }

      if (target.closest('[data-save-comment]')) {
        const note = ta?.value.trim() || '';
        if (note && ta) {
          app.scene.snapshot();
          pin.dataset.note = note;
          pin.dataset.tip = `Comment #${pin.dataset.commentPin}: ${note.slice(0, 48)}`;
          ta.value = '';
          addComment(pin, note);
          app.tools.emitAudio('snap');
          app.showToast(`Saved Comment #${pin.dataset.commentPin}`);
          app.onSceneMutated();
        }
        pin.querySelector('.comment-card')?.classList.add('hidden');
        app.syncNativeExclusions();
        return;
      }

      if (target.closest('[data-apply-comment]')) {
        const prompt = ta?.value.trim() || pin.dataset.note;
        if (!prompt) { app.showToast('Write what to change first'); return; }
        pin.dataset.note = prompt;
        pin.dataset.tip = `Comment #${pin.dataset.commentPin}: ${prompt.slice(0, 48)}`;
        if (ta) ta.value = '';
        const foundNode = (pin.dataset.targetNodeId && app.worldEl.querySelector(nodeSelector(pin.dataset.targetNodeId)))
          || app.scene.selectedEl
          || app.worldEl.querySelector('.paper-artboard');
        const targetNode = foundNode instanceof HTMLElement || foundNode instanceof SVGElement ? foundNode : null;
        app.tools.lassoTarget = targetNode;
        const applied = app.tools.runAgentPrompt(prompt); // Adds its own undo step when it changes something
        if (!applied) {
          app.scene.snapshot();
          app.showToast('Saved as a comment. No quick action matches it');
        }
        addComment(pin, applied ? `✓ Quick Action applied: ${prompt}` : prompt);
        app.onSceneMutated();
        pin.querySelector('.comment-card')?.classList.add('hidden');
        app.syncNativeExclusions();
        return;
      }
    });
  };

  return { syncCommentPins, adoptPins, bindCommentDelegation };
}
