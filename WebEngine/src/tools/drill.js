/**
 * Force-to-Drill: pressure-sensitive DOM tree peeling with hysteresis, plus
 * the manual Layer Stack picker used by touch and light Pencil presses.
 */

import { escapeHtml } from '../codegen.js';

/** @typedef {import('./types.js').ToolHost} ToolHost */
/** @typedef {import('./types.js').DomNode} DomNode */

/**
 * Closes the Layer Stack / Force-to-Drill popup and modal backdrop cleanly.
 * @param {ToolHost} tools
 * @returns {void}
 */
export function closeDrillModal(tools) {
  clearTimeout(tools._drillHideTimer);
  document.getElementById('drillPopover')?.classList.add('hidden');
  document.getElementById('drillBackdrop')?.classList.add('hidden');
  tools.drillState.active = false;
  tools.drillState.modalOpen = false;
  tools.drillState.stack = [];
  tools.app.syncNativeExclusions?.();
}

/**
 * Starts, updates, or finishes a force-drill / manual layer stack gesture.
 * @param {ToolHost} tools
 * @param {number} clientX
 * @param {number} clientY
 * @param {number} normForce
 * @param {string} phase
 * @param {boolean} [isManualHold]
 * @returns {void}
 */
export function handleForceDrill(tools, clientX, clientY, normForce, phase, isManualHold = false) {
  const popover = document.getElementById('drillPopover');
  const backdrop = document.getElementById('drillBackdrop');
  if (!popover) return;

  // Never let a trailing native force event overwrite an open manual Layer Stack modal!
  if (tools.drillState.modalOpen && !isManualHold) return;

  if (phase === 'ended') {
    if (!tools.drillState.active || tools.drillState.modalOpen) return;
    const locked = tools.drillState.stack[tools.drillState.level];
    if (locked && locked.isConnected) {
      tools.app.scene.select(locked);
      tools.emitAudio('commit');
    }
    tools.drillState.active = false;
    clearTimeout(tools._drillHideTimer);
    tools._drillHideTimer = setTimeout(() => {
      if (!tools.drillState.active && !tools.drillState.modalOpen) {
        popover.classList.add('hidden');
        backdrop?.classList.add('hidden');
        tools.app.syncNativeExclusions?.();
      }
    }, 240);
    return;
  }

  clearTimeout(tools._drillHideTimer);

  if (phase === 'began' || !tools.drillState.active) {
    // Collect only named scene nodes (Artboard -> Container -> Row -> Leaf) so every step is meaningful!
    const raw = /** @type {DomNode[]} */ (document.elementsFromPoint(clientX, clientY)
      .filter((el) => {
        const domEl = /** @type {DomNode} */ (el);
        return tools.app.worldEl.contains(el) &&
          Boolean(domEl.dataset?.nodeId) &&
          !el.classList.contains('ab-label') &&
          el.tagName !== 'CANVAS';
      })
      .reverse()); // Outer Artboard -> Deepest Child
    if (raw.length < 2) return;

    const selected = tools.app.scene.selectedEl;
    const curIdx = selected ? raw.indexOf(selected) : -1;
    const initialLevel = isManualHold
      ? (curIdx >= 0 ? curIdx : raw.length - 1)
      : Math.min(raw.length - 1, Math.floor(normForce * raw.length));

    tools.drillState = {
      active: true,
      modalOpen: isManualHold,
      stack: raw,
      level: initialLevel,
      force: normForce,
      anchorX: clientX,
      anchorY: clientY,
      isManualHold
    };
    // Immediately clear canvas hover X-Ray while popup is open
    tools._clearHoverXRay();
    tools.emitAudio('drillStep', initialLevel);
    if (!isManualHold && raw[initialLevel]) tools.app.scene.select(raw[initialLevel]);
  } else {
    const { stack } = tools.drillState;
    const clamped = Math.max(0, Math.min(0.999, normForce));
    const exactPos = clamped * stack.length;
    let targetLevel = tools.drillState.level;
    if (exactPos > targetLevel + 1.07 || exactPos < targetLevel - 0.07) {
      targetLevel = Math.min(stack.length - 1, Math.max(0, Math.floor(exactPos)));
    }
    if (targetLevel !== tools.drillState.level) {
      tools.drillState.level = targetLevel;
      tools.emitAudio('drillStep', targetLevel);
      if (stack[targetLevel]) tools.app.scene.select(stack[targetLevel]);
    }
    tools.drillState.force = normForce;
  }

  const { stack, level } = tools.drillState;
  const ax = tools.drillState.anchorX ?? clientX;
  const ay = tools.drillState.anchorY ?? clientY;
  const sr = tools.app.stageEl.getBoundingClientRect();
  const pct = Math.round(Math.max(0, Math.min(1, normForce)) * 100);
  const placeLeft = (ax - sr.left + 260) > sr.width;
  const leftPos = placeLeft
    ? Math.max(12, ax - sr.left - 252)
    : Math.min(sr.width - 244, Math.max(16, ax - sr.left + 24));

  const wasHidden = popover.classList.contains('hidden');
  backdrop?.classList.remove('hidden');
  popover.classList.remove('hidden');
  if (wasHidden) tools.app.syncNativeExclusions?.();
  popover.style.left = `${Math.round(leftPos)}px`;
  popover.style.top = `${Math.round(Math.min(sr.height - 220, Math.max(16, ay - sr.top - 54)))}px`;
  popover.innerHTML = `
      <div class="drill-head">
        <span>${isManualHold ? 'LAYER STACK' : 'FORCE-TO-DRILL'}</span>
        <span>${isManualHold ? `${stack.length} layers` : `${pct}% · L${level}`}</span>
      </div>
      ${stack.map((el, idx) => `
        <button type="button" class="drill-row ${idx === level ? 'active' : ''}" data-didx="${idx}" style="padding-left:${8 + idx * 8}px;">
          <span>${idx === 0 ? '▭' : '↳'} ${escapeHtml(el.dataset.label || el.tagName.toLowerCase())}</span>
          <span>L${idx}</span>
        </button>
      `).join('')}
      <div class="drill-bar"><div style="width:${isManualHold ? Math.round(((level + 1) / stack.length) * 100) : pct}%"></div></div>
      <div class="drill-hint">${isManualHold ? 'Tap a layer to select' : 'Press firmer to drill, lift to select'}</div>
    `;
}
