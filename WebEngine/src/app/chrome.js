/**
 * Persistent editor chrome affordances: the draggable/flippable thumb modifier rail
 * and the Apple Pencil button click guarantee.
 * Public API: createChrome(app) -> { bindDraggableThumbRail, bindPencilButtonGuarantee }.
 */
/**
 * @typedef {Object} ChromeApp
 * @property {HTMLElement} stageEl
 * @property {{ emitAudio: (kind: string, step?: number) => void }} tools
 * @property {(message: string) => void} showToast
 * @property {() => void} syncNativeExclusions
 */

/**
 * @param {ChromeApp} app
 */
export function createChrome(app) {
  const bindDraggableThumbRail = () => {
    const rail = document.getElementById('thumbRail');
    const grip = document.getElementById('thumbRailGrip');
    if (!rail || !grip) return;
    let dragging = false, offX = 0, offY = 0;

    // Flip Vertical <-> Horizontal Thumb Modifier Rail
    const flipThumbRail = () => {
      rail.classList.toggle('horizontal');
      const sr = app.stageEl.getBoundingClientRect();
      const rr = rail.getBoundingClientRect();
      const maxX = Math.max(8, sr.width - rail.offsetWidth - 8);
      const maxY = Math.max(8, sr.height - rail.offsetHeight - 8);
      const curL = Math.min(maxX, Math.max(8, rr.left - sr.left));
      const curT = Math.min(maxY, Math.max(8, rr.top - sr.top));
      rail.style.transform = 'none';
      rail.style.left = `${Math.round(curL)}px`;
      rail.style.top = `${Math.round(curT)}px`;
      app.tools.emitAudio('snap');
      app.showToast(rail.classList.contains('horizontal') ? 'Modifier bar: Horizontal' : 'Modifier bar: Vertical');
      app.syncNativeExclusions();
    };
    document.getElementById('btnFlipThumbRail')?.addEventListener('click', (e) => {
      e.stopPropagation();
      flipThumbRail();
    });
    let lastGripTap = 0;

    grip.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      const now = performance.now();
      if (now - lastGripTap < 320) {
        lastGripTap = 0;
        flipThumbRail();
        return;
      }
      lastGripTap = now;
      dragging = true;
      rail.classList.add('dragging');
      const rr = rail.getBoundingClientRect();
      const sr = app.stageEl.getBoundingClientRect();
      // Convert from CSS transform-centered to explicit left/top on first drag
      rail.style.transform = 'none';
      rail.style.left = `${rr.left - sr.left}px`;
      rail.style.top = `${rr.top - sr.top}px`;
      offX = e.clientX - rr.left;
      offY = e.clientY - rr.top;
      grip.setPointerCapture?.(e.pointerId);
    });

    window.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const sr = app.stageEl.getBoundingClientRect();
      const maxX = Math.max(8, sr.width - rail.offsetWidth - 8);
      const maxY = Math.max(8, sr.height - rail.offsetHeight - 8);
      const nx = Math.min(maxX, Math.max(8, e.clientX - sr.left - offX));
      const ny = Math.min(maxY, Math.max(8, e.clientY - sr.top - offY));
      rail.style.left = `${Math.round(nx)}px`;
      rail.style.top = `${Math.round(ny)}px`;
    });

    window.addEventListener('pointerup', () => {
      if (!dragging) return;
      dragging = false;
      rail.classList.remove('dragging');
      app.syncNativeExclusions();
    });
  };

  /** Guarantees Apple Pencil taps fire click on every UI button (prevents iPadOS WebKit hover-swallow). */
  const bindPencilButtonGuarantee = () => {
    /** @type {HTMLButtonElement | null} */
    let penDownBtn = null;
    let penDownX = 0, penDownY = 0;
    let lastNativeClickTs = 0;

    document.addEventListener('click', () => { lastNativeClickTs = performance.now(); }, true);

    document.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'pen') { penDownBtn = null; return; }
      const btn = /** @type {HTMLButtonElement | null} */ (e.target instanceof Element ? e.target.closest('button') : null);
      if (btn && !btn.disabled && !btn.closest('.paper-artboard')) {
        penDownBtn = btn;
        penDownX = e.clientX;
        penDownY = e.clientY;
        document.getElementById('pencilTooltip')?.classList.remove('visible');
      } else {
        penDownBtn = null;
      }
    }, true);

    document.addEventListener('pointerup', (e) => {
      if (e.pointerType !== 'pen' || !penDownBtn) return;
      const btn = penDownBtn;
      penDownBtn = null;
      if (Math.hypot(e.clientX - penDownX, e.clientY - penDownY) > 16) return;
      const upTs = performance.now();
      setTimeout(() => {
        if (lastNativeClickTs < upTs - 5 && btn.isConnected) {
          btn.click();
        }
      }, 35);
    }, true);
  };

  return { bindDraggableThumbRail, bindPencilButtonGuarantee };
}
