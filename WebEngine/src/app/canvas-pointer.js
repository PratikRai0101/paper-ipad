/**
 * Canvas pointer gesture engine: selection, inline text editing, artboard/frame creation,
 * resize handles, sticky child drag, marquee selection, shader scrub, force-to-drill,
 * pan/zoom wheel, and pointer-cancel/blur cleanup.
 * Public API: createCanvasPointer(app, { scheduleAutoSave }) -> { bindCanvasPointer }.
 */
import { roundedOr } from '../codegen.js';

/** @typedef {{ el: HTMLElement, corner: string, startX: number, startY: number, origW: number, origH: number, origL: number, origT: number, isPositioned: boolean, moved?: boolean }} ResizeState */
/** @typedef {{ kind: string, sx: number, sy: number, wx: number, wy: number, parentAb: Element | null }} CreatingBox */

/**
 * @param {any} app
 * @param {{ scheduleAutoSave: () => void }} options
 * @returns {{ bindCanvasPointer: () => void }}
 */
export function createCanvasPointer(app, { scheduleAutoSave }) {
  const bindCanvasPointer = () => {
    let draggingPan = false;
    /** @type {HTMLElement | null} */
    let dragArtboard = null;
    /** @type {HTMLElement | null} */
    let pendingDragAb = null;
    /** @type {HTMLElement | SVGElement | null} */
    let dragChild = null;
    /** @type {HTMLElement | SVGElement | null} */
    let pendingDragChild = null;
    let dragMoved = false;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let holdDrillTimer = null;
    /** @type {HTMLElement | null} */
    let scrubShader = null;
    /** @type {{ angle: number, altitude: number } | null} */
    let scrubFrom = null;
    let scrubMoved = false;
    /** @type {ResizeState | null} */
    let resizing = null;
    /** @type {CreatingBox | null} */
    let creatingBox = null;
    /** @type {{ sx: number, sy: number, pointerId: number } | null} */
    let marqueeStart = null;
    let forceDrilling = false;
    let startX = 0, startY = 0, origTx = 0, origTy = 0;
    /** @type {Element | null} */
    let lastTapEl = null;
    let lastTapTs = 0, lastTapX = 0, lastTapY = 0;
    /** @type {HTMLElement | null} */
    let pendingEditText = null;

    /** @param {HTMLElement} el */
    const startInlineTextEdit = (el) => {
      if (!el || el.dataset.inlineEditing === 'true') return;
      app.scene.snapshot();
      el.setAttribute('contenteditable', 'true');
      el.dataset.inlineEditing = 'true';
      el.focus();
      try {
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection();
        if (sel) {
          sel.removeAllRanges();
          sel.addRange(range);
        }
      } catch {}
      /** @param {KeyboardEvent} ev */
      const onKeyDown = (ev) => {
        if (ev.key === 'Escape') {
          ev.preventDefault();
          el.blur();
        }
      };
      const finish = () => {
        el.removeAttribute('contenteditable');
        delete el.dataset.inlineEditing;
        el.removeEventListener('blur', finish);
        el.removeEventListener('keydown', onKeyDown);
        app.onSceneMutated();
      };
      el.addEventListener('blur', finish);
      el.addEventListener('keydown', onKeyDown);
    };

    /**
     * Double-tap recognizer shared by the sticky-child and normal hit branches.
     * @param {Element | null} el
     * @param {number} clientX
     * @param {number} clientY
     * @returns {boolean}
     */
    const isDoubleTap = (el, clientX, clientY) => {
      if (!el) {
        lastTapEl = null;
        return false;
      }
      const now = performance.now();
      if (lastTapEl === el && (now - lastTapTs) < 360 && Math.hypot(clientX - lastTapX, clientY - lastTapY) < 28) {
        lastTapEl = null;
        return true;
      }
      lastTapEl = el;
      lastTapTs = now;
      lastTapX = clientX;
      lastTapY = clientY;
      return false;
    };

    /**
     * Stationary 460 ms press opens the Layer Stack picker for fingers or light Pencil touches.
     * @param {number} x
     * @param {number} y
     */
    const armHoldDrill = (x, y) => {
      clearTimeout(/** @type {number} */ (holdDrillTimer));
      holdDrillTimer = setTimeout(() => {
        if (!app.tools.drillState.active && !dragArtboard && !dragChild && !resizing) {
          app._cancelPendingDrags();
          app.tools.handleForceDrill(x, y, 0.5, 'began', true);
        }
      }, 460);
    };

    // Synchronous click handler for Edit button (guarantees iPadOS WebKit keyboard activation)
    app.stageEl.addEventListener('click', (/** @type {MouseEvent} */ e) => {
      if (!(e.target instanceof Element)) return;
      const editBtn = e.target.closest('.sel-act-btn[data-sel-act="edit"]');
      if (editBtn && app.scene.selectedEl) {
        e.stopPropagation();
        startInlineTextEdit(app.scene.selectedEl);
      }
    });

    // Desktop dblclick fallback (iPad touch/Pencil double-tap is handled directly in pointerdown/pointerup)
    app.stageEl.addEventListener('dblclick', (/** @type {MouseEvent} */ e) => {
      if (!(e.target instanceof Element)) return;
      const txt = e.target.closest('h1, h2, h3, p, span, strong, button');
      if (txt && app.tools.activeTool !== 'pen' && app.worldEl.contains(txt) && !txt.closest('.ab-label, .comment-pin')) {
        e.stopPropagation();
        app.scene.select(txt);
        if (txt instanceof HTMLElement) startInlineTextEdit(txt);
      }
    });

    const resetPointerModes = () => {
      clearTimeout(/** @type {number} */ (holdDrillTimer));
      holdDrillTimer = null;
      draggingPan = false;
      dragArtboard = null;
      pendingDragAb = null;
      dragChild = null;
      pendingDragChild = null;
      if (scrubShader && scrubMoved) scheduleAutoSave();
      scrubShader = null;
      // The system can end a drag without a pointerup. The layer has already moved, so save it.
      if (resizing?.moved || dragMoved) {
        dragMoved = false;
        app.onSceneMutated();
      }
      resizing = null;
      creatingBox = null;
      marqueeStart = null;
      const endedDrill = forceDrilling || app.tools.drillState.active;
      if (forceDrilling) {
        forceDrilling = false;
        app.tools.handleForceDrill(startX, startY, 0, 'ended');
      }
      if (endedDrill) app.tools.closeDrillModal();
      pendingEditText = null;
      if (app.tools.marqueeRect || app.tools.draftRect || app.tools.snapGuides.length) {
        app.tools.marqueeRect = null;
        app.tools.draftRect = null;
        app.tools.snapGuides = [];
        app._lastSnapKey = '';
        app.tools.renderOverlay();
      }
    };
    app._cancelPendingDrags = () => {
      clearTimeout(/** @type {number} */ (holdDrillTimer));
      holdDrillTimer = null;
      pendingDragAb = null;
      pendingDragChild = null;
      dragArtboard = null;
      dragChild = null;
      dragMoved = false;
    };

    // Globally clear any stuck hover X-Ray or tooltip whenever a tap/contact starts anywhere in the app
    document.addEventListener('pointerdown', (/** @type {PointerEvent} */ e) => {
      document.getElementById('pencilTooltip')?.classList.remove('visible');
      if (app.tools.hoverState.active) {
        app.tools.hoverState.active = false;
        app.tools.hoverState.target = null;
        app.tools._lastHoverRenderKey = '';
        app.tools._lastHoverTarget = null;
        // The selection action bar is part of this overlay: repainting it on pointerdown would detach
        // the pressed button before click, losing iPadOS keyboard activation.
        if (!(e.target instanceof Element) || !e.target.closest('.sel-action-bar')) app.tools.renderOverlay();
      }
    }, true);

    app.stageEl.addEventListener('pointerdown', (/** @type {PointerEvent} */ e) => {
      // Multi-touch (2-finger pan/pinch) immediately cancels any single-pointer drag or marquee!
      if (!e.isPrimary) {
        if (app.tools.isDrawing) app.tools.endStroke();
        app.tools.penAbort();
        resetPointerModes();
        return;
      }
      if (!(e.target instanceof Element)) return;
      const target = e.target;
      if (target.closest('.thumb-rail, .desktop-sim-bar, .code-drawer, .agent-prompt-bar, .mcp-callout-card, .mcp-trace-card, .add-token-popover, .radial-palette, .radial-backdrop, .radial-editor, .drill-popover, .drill-backdrop, .canvas-top-pills, .comment-pin, .feedback-popover, .export-popover, .onboarding-backdrop, .multi-select-bar')) return;
      if (target.closest('[data-inline-editing="true"]')) return;
      resetPointerModes();
      app.tools.hideRadial();
      document.getElementById('feedbackPopover')?.classList.add('hidden');
      document.getElementById('exportPopover')?.classList.add('hidden');
      app.tools.closeDrillModal();

      // 0. Floating Selection Action Bar (Move Grip / Edit / Up / Down / Dup / Delete)
      const selAct = target.closest('.sel-act-btn[data-sel-act]');
      if (selAct) {
        if (!(selAct instanceof HTMLElement)) return;
        e.stopPropagation();
        const act = selAct.dataset.selAct;
        if (act === 'move' && app.scene.selectedEl && !app.scene.selectedEl.classList.contains('paper-artboard')) {
          const el = app.scene.selectedEl;
          app.scene.snapshot();
          if (!el.style.position || el.style.position === 'static') el.style.position = 'relative';
          startX = e.clientX; startY = e.clientY;
          origTx = parseFloat(el.style.left) || 0;
          origTy = parseFloat(el.style.top) || 0;
          dragChild = el;
          dragMoved = false;
        } else if (act === 'edit') {
          // The synchronous click handler above starts inline editing so iPadOS opens the keyboard from the click gesture.
        } else if (act === 'up' || act === 'down') {
          if (app.scene.reorderSelected(act)) app.tools.emitAudio('snap');
        } else if (act === 'dup') {
          if (app.scene.duplicateSelected()) app.tools.emitAudio('commit');
        } else if (act === 'remix') {
          app.remixSelection();
        } else if (act === 'del') {
          if (app.scene.deleteSelected()) app.tools.emitAudio('snap');
        }
        return;
      }

      // 1. Corner Resize Handle Drag
      const handleEl = target.closest('.sel-handle[data-handle]');
      if (handleEl && app.scene.selectedEl) {
        if (!(handleEl instanceof HTMLElement)) return;
        const corner = handleEl.dataset.handle;
        if (!corner) return;
        e.stopPropagation();
        const sel = app.scene.selectedEl;
        resizing = {
          el: sel,
          corner,
          startX: e.clientX,
          startY: e.clientY,
          origW: sel.offsetWidth, // Not the bounding box, which is bigger once a layer is rotated
          origH: sel.offsetHeight,
          origL: parseFloat(sel.style.left) || 0,
          origT: parseFloat(sel.style.top) || 0,
          isPositioned: sel.classList.contains('paper-artboard')
        };
        return;
      }

      const sr = app.stageEl.getBoundingClientRect();
      const wx = (e.clientX - sr.left - app.camera.tx) / app.camera.scale;
      const wy = (e.clientY - sr.top - app.camera.ty) / app.camera.scale;

      // 2. Artboard & Frame Drag-to-Create
      if (app.tools.activeTool === 'artboard' || app.tools.activeTool === 'frame') {
        const parentAb = app.tools.activeTool === 'frame' ? target.closest('.paper-artboard') : null;
        creatingBox = {
          kind: app.tools.activeTool,
          sx: e.clientX - sr.left,
          sy: e.clientY - sr.top,
          wx, wy,
          parentAb
        };
        app.tools.draftRect = { x: creatingBox.sx, y: creatingBox.sy, w: 1, h: 1 };
        app.tools.renderOverlay();
        return;
      }

      // 3. Text Creation Tool (Tap -> Place & Focus Inline Editor)
      if (app.tools.activeTool === 'text') {
        const created = app.scene.createTextAt(wx, wy, target);
        app.tools.emitAudio('commit');
        app.tools.setTool('select');
        startInlineTextEdit(created);
        return;
      }

      // 4. Comment Pin Creation Tool (delegated click/edit/history + "Apply with MCP")
      if (app.tools.activeTool === 'comment') {
        const hitTarget = target.closest('[data-node-id]') || app.scene.selectedEl || app.worldEl.querySelector('.paper-artboard');
        app.scene.addCommentPin(wx, wy, hitTarget);
        app.tools.emitAudio('snap');
        app.tools.setTool('select');
        app.syncNativeExclusions();
        return;
      }

      if (app.tools.activeTool === 'pen' && e.button === 0) {
        app.tools.penDown(e.clientX, e.clientY, e.altKey);
        return;
      }

      if (app.tools.activeTool === 'sketch' || app.tools.activeTool === 'agent' || app.tools.modifiers.agent) {
        app.tools.beginStroke(e.clientX, e.clientY);
        return;
      }

      if (app.tools.activeTool === 'shader') {
        const sh = target.closest('[data-shader]');
        if (sh instanceof HTMLElement) {
          app.scene.select(sh);
          scrubShader = sh;
          scrubMoved = false;
          startX = e.clientX; startY = e.clientY;
          return;
        }
      }

      if (app.tools.activeTool === 'hand' || e.button === 1) {
        draggingPan = true;
        startX = e.clientX; startY = e.clientY;
        origTx = app.camera.tx; origTy = app.camera.ty;
        return;
      }

      // 5. Sticky Child Layer Drag: If the user already selected an inner layer (e.g. via Layer Stack or tap),
      // pressing ANYWHERE inside its bounding box (+10px grab margin for tiny text like "Pricing") keeps THAT
      // exact layer selected and lets you drag it immediately — instead of children/parent stealing selection!
      const curSel = app.scene.selectedEl;
      if (curSel && curSel.isConnected && !curSel.classList.contains('paper-artboard') && app.tools.activeTool === 'select') {
        const srBox = curSel.getBoundingClientRect();
        const pad = 10;
        const insideSticky = e.clientX >= srBox.left - pad && e.clientX <= srBox.right + pad &&
                             e.clientY >= srBox.top - pad && e.clientY <= srBox.bottom + pad;
        if (insideSticky) {
          // Still support double-tap to edit text when curSel is a text element
          const isTxt = /^(H1|H2|H3|P|SPAN|STRONG|BUTTON)$/.test(curSel.tagName);
          if (isTxt && isDoubleTap(curSel, e.clientX, e.clientY)) {
            pendingEditText = curSel;
            return;
          }
          startX = e.clientX; startY = e.clientY;
          origTx = parseFloat(curSel.style.left) || 0;
          origTy = parseFloat(curSel.style.top) || 0;
          dragMoved = false;
          pendingDragChild = curSel;
          // Also allow stationary hold on it to reopen Layer Stack if desired
          armHoldDrill(e.clientX, e.clientY);
          return;
        }
      }

      const hit = target.closest('[data-node-id]');
      if ((hit instanceof HTMLElement || hit instanceof SVGElement) && app.worldEl.contains(hit)) {
        // Clicking any single layer immediately clears multi-select!
        if (app.tools.multiSelected.length) {
          app.tools.multiSelected = [];
          document.getElementById('multiSelectBar')?.classList.add('hidden');
        }
        // Detect double-tap on text layers (works reliably with finger AND Apple Pencil on iPadOS WKWebView!)
        const txt = target.closest('h1, h2, h3, p, span, strong, button');
        const textEl = txt instanceof HTMLElement && app.worldEl.contains(txt) && !txt.closest('.ab-label, .comment-pin') ? txt : null;
        if (textEl && isDoubleTap(textEl, e.clientX, e.clientY)) {
          app.scene.select(textEl);
          pendingEditText = textEl;
          return;
        }
        if (!textEl) lastTapEl = null;

        const wasAlreadySelected = (app.scene.selectedEl === hit);
        app.scene.select(hit);
        const parentAb = hit.closest('.paper-artboard');
        // Non-native browser fallback for stylus pressure Force-to-Drill (on iPadOS, native 240Hz PassivePencilForceObserver drives this!)
        if (!app.isNativeHost && e.pointerType === 'pen' && e.pressure >= 0.40 && parentAb) {
          const mapped = Math.min(1, Math.max(0, (e.pressure - 0.34) / 0.50));
          forceDrilling = true;
          app.tools.handleForceDrill(e.clientX, e.clientY, mapped, 'began');
          return;
        }
        if (parentAb instanceof HTMLElement) {
          startX = e.clientX; startY = e.clientY;
          dragMoved = false;
          // Stationary press-and-hold (460ms) fallback opens the Layer Stack picker for fingers or light Pencil touches
          armHoldDrill(e.clientX, e.clientY);
          // 1. Artboard title or Artboard background -> drag the whole Artboard immediately (after 5px if pen so Force-to-Drill still works!)
          if (target.classList.contains('ab-label') || hit.classList.contains('paper-artboard')) {
            origTx = parseFloat(parentAb.style.left) || 0;
            origTy = parseFloat(parentAb.style.top) || 0;
            if (e.pointerType === 'pen' && !target.classList.contains('ab-label')) {
              pendingDragAb = parentAb;
            } else {
              dragArtboard = parentAb;
            }
          // 2. Child layer ALREADY selected (via tap or Force-to-Drill) -> drag ONLY this child independently!
          } else if (wasAlreadySelected) {
            origTx = parseFloat(hit.style.left) || 0;
            origTy = parseFloat(hit.style.top) || 0;
            pendingDragChild = hit;
          // 3. Unselected card body -> dragging >6px moves the whole Artboard; tapping selects the child!
          } else {
            origTx = parseFloat(parentAb.style.left) || 0;
            origTy = parseFloat(parentAb.style.top) || 0;
            pendingDragAb = parentAb;
          }
        }
      } else {
        lastTapEl = null;
        const hadMulti = app.tools.multiSelected.length > 0;
        app.tools.multiSelected = [];
        document.getElementById('multiSelectBar')?.classList.add('hidden');
        app.scene.select(null);
        app.tools.renderOverlay();
        app.syncNativeExclusions();
        // Only start a new marquee if we didn't just tap empty canvas to dismiss an existing multi-selection
        if (!hadMulti && app.tools.activeTool === 'select' && e.isPrimary) {
          const sr2 = app.stageEl.getBoundingClientRect();
          marqueeStart = { sx: e.clientX - sr2.left, sy: e.clientY - sr2.top, pointerId: e.pointerId };
        }
      }
    });

    app.stageEl.addEventListener('pointerleave', () => app.tools.updateParticlePointer());
    app.stageEl.addEventListener('pointermove', (/** @type {PointerEvent} */ e) => {
      if (app.tools.activeTool === 'pen' && e.isPrimary) app.tools.penMove(e.clientX, e.clientY);
      // Hover goes through handleHover. This is a finger or Pencil on the glass, or a trackpad on the iPad.
      if (app.isNativeHost || e.pointerType !== 'mouse') app.tools.updateParticlePointer(e.clientX, e.clientY, e.target);
      if (resizing) {
        if (!resizing.moved) {
          if (e.clientX === resizing.startX && e.clientY === resizing.startY) return;
          resizing.moved = true;
          app.scene.snapshot();
        }
        const dx = (e.clientX - resizing.startX) / app.camera.scale;
        const dy = (e.clientY - resizing.startY) / app.camera.scale;
        let nw = resizing.origW;
        let nh = resizing.origH;
        let nl = resizing.origL;
        let nt = resizing.origT;
        if (resizing.corner.includes('e')) nw = Math.max(48, resizing.origW + dx);
        if (resizing.corner.includes('s')) nh = Math.max(28, resizing.origH + dy);
        if (resizing.corner.includes('w')) {
          nw = Math.max(48, resizing.origW - dx);
          nl = resizing.origL + (resizing.origW - nw);
        }
        if (resizing.corner.includes('n')) {
          nh = Math.max(28, resizing.origH - dy);
          nt = resizing.origT + (resizing.origH - nh);
        }
        if (app.tools.modifiers.shift) {
          const ratio = resizing.origH / Math.max(1, resizing.origW);
          nh = Math.max(28, nw * ratio);
          if (resizing.corner.includes('n')) nt = resizing.origT + (resizing.origH - nh);
        }
        resizing.el.style.width = `${Math.round(nw)}px`;
        resizing.el.style.height = `${Math.round(nh)}px`;
        if (resizing.isPositioned) {
          resizing.el.style.left = `${Math.round(nl)}px`;
          resizing.el.style.top = `${Math.round(nt)}px`;
        }
        app.onFastGeometryMove(resizing.el);
        return;
      }
      if (marqueeStart) {
        // Match active primary pointer only (do not check e.buttons === 0 since iPadOS pen can report 0!)
        if (!e.isPrimary || e.pointerId !== marqueeStart.pointerId) return;
        const sr = app.stageEl.getBoundingClientRect();
        const cx = e.clientX - sr.left;
        const cy = e.clientY - sr.top;
        const rx = Math.min(marqueeStart.sx, cx);
        const ry = Math.min(marqueeStart.sy, cy);
        const rw = Math.abs(cx - marqueeStart.sx);
        const rh = Math.abs(cy - marqueeStart.sy);
        if (rw > 10 || rh > 10) {
          app.tools.marqueeRect = { x: rx, y: ry, w: rw, h: rh };
          const hitAbs = [...app.worldEl.querySelectorAll('.paper-artboard')].filter((ab) => {
            const r = ab.getBoundingClientRect();
            const ax = r.left - sr.left, ay = r.top - sr.top;
            return ax < rx + rw && ax + r.width > rx && ay < ry + rh && ay + r.height > ry;
          });
          app.tools.multiSelected = hitAbs;
          app.tools.renderOverlay();
        }
        return;
      }
      // If native Force-to-Drill is active, never start dragging!
      if (app.tools.drillState.active) return;

      // Cancel stationary hold-to-drill timer once pointer moves >8px
      if (holdDrillTimer && Math.hypot(e.clientX - startX, e.clientY - startY) > 8) {
        clearTimeout(/** @type {number} */ (holdDrillTimer));
        holdDrillTimer = null;
      }

      // Browser-only WebKit pressure fallback (native iPadOS uses 240Hz PassivePencilForceObserver!)
      if (!app.isNativeHost && e.pointerType === 'pen' && app.tools.activeTool === 'select' && !dragArtboard && !dragChild && (pendingDragAb || pendingDragChild || forceDrilling)) {
        const movedDist = Math.hypot(e.clientX - startX, e.clientY - startY);
        if ((forceDrilling || movedDist < 14) && e.pressure >= 0.34) {
          pendingDragAb = null;
          pendingDragChild = null;
          const phase = forceDrilling ? 'moved' : 'began';
          forceDrilling = true;
          const mapped = Math.min(1, Math.max(0, (e.pressure - 0.34) / 0.50));
          app.tools.handleForceDrill(e.clientX, e.clientY, mapped, phase);
          return;
        }
      }
      if (creatingBox) {
        const sr = app.stageEl.getBoundingClientRect();
        const cx = e.clientX - sr.left;
        const cy = e.clientY - sr.top;
        app.tools.draftRect = {
          x: Math.min(creatingBox.sx, cx),
          y: Math.min(creatingBox.sy, cy),
          w: Math.max(4, Math.abs(cx - creatingBox.sx)),
          h: Math.max(4, Math.abs(cy - creatingBox.sy))
        };
        app.tools.renderOverlay();
        return;
      }
      if (app.tools.isDrawing) {
        app.tools.appendStroke(e.clientX, e.clientY);
        return;
      }
      if (scrubShader) {
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (!scrubMoved) {
          if (!dx && !dy) return;
          scrubMoved = true;
          app.tools.finishSteering();
          app.scene.snapshot();
          // Carry on from the shader's current direction instead of jumping to a fixed one
          scrubFrom = {
            angle: roundedOr(scrubShader.dataset.shaderAngle, 132),
            altitude: 90 - (roundedOr(scrubShader.dataset.shaderTilt, 58) / 100) * 80
          };
        }
        if (!scrubFrom) return;
        const deg = scrubFrom.angle + dx * 0.9;
        const alt = Math.max(15, Math.min(88, scrubFrom.altitude - dy * 0.35));
        app.tools.applyTiltAzimuthScrub(scrubShader, deg, alt);
        return;
      }
      if (draggingPan) {
        app.camera.tx = origTx + (e.clientX - startX);
        app.camera.ty = origTy + (e.clientY - startY);
        app.applyCamera();
        return;
      }
      if (pendingDragChild && Math.hypot(e.clientX - startX, e.clientY - startY) > 4) {
        dragChild = pendingDragChild;
        pendingDragChild = null;
        app.scene.snapshot();
        if (!dragChild.style.position || dragChild.style.position === 'static') {
          dragChild.style.position = 'relative';
        }
      }
      if (dragChild) {
        dragMoved = true;
        let nx = Math.round(origTx + (e.clientX - startX) / app.camera.scale);
        let ny = Math.round(origTy + (e.clientY - startY) / app.camera.scale);
        if (app.tools.modifiers.shift) {
          if (Math.abs(nx - origTx) >= Math.abs(ny - origTy)) ny = origTy;
          else nx = origTx;
        }
        // Subtle magnetic snap back to 0px flow origin (with crisp snap click on crossing into 0,0)
        const wasZero = (dragChild.style.left === '0px' && dragChild.style.top === '0px');
        if (Math.abs(nx) <= 4) nx = 0;
        if (Math.abs(ny) <= 4) ny = 0;
        if (nx === 0 && ny === 0 && !wasZero) app.tools.emitAudio('snap');
        dragChild.style.left = `${nx}px`;
        dragChild.style.top = `${ny}px`;
        app.onFastGeometryMove(dragChild);
        return;
      }
      if (pendingDragAb && Math.hypot(e.clientX - startX, e.clientY - startY) > 6) {
        dragArtboard = pendingDragAb;
        pendingDragAb = null;
        app.scene.select(dragArtboard);
      }
      if (dragArtboard) {
        if (!dragMoved) app.scene.snapshot();
        dragMoved = true;
        let nx = Math.round(origTx + (e.clientX - startX) / app.camera.scale);
        let ny = Math.round(origTy + (e.clientY - startY) / app.camera.scale);
        const w = dragArtboard.offsetWidth || parseFloat(dragArtboard.style.width) || 240;
        const h = dragArtboard.offsetHeight || 240;

        // Smart Magnetic Alignment Snapping (6px world threshold against sibling artboards)
        const snapThreshold = 6;
        const guides = [];
        const siblings = [...app.worldEl.querySelectorAll('.paper-artboard')].filter((ab) => ab !== dragArtboard);
        let snappedX = false, snappedY = false;
        for (const sib of siblings) {
          const sx = parseFloat(sib.style.left) || 0;
          const sy = parseFloat(sib.style.top) || 0;
          const sw = sib.offsetWidth || parseFloat(sib.style.width) || 240;
          const sh = sib.offsetHeight || 240;

          if (!snappedX) {
            const xPairs = [
              [nx, sx, sx], [nx, sx + sw, sx + sw], [nx + w, sx, sx - w], [nx + w, sx + sw, sx + sw - w],
              [nx + w / 2, sx + sw / 2, sx + sw / 2 - w / 2]
            ];
            for (const [edge, target, adjusted] of xPairs) {
              if (Math.abs(edge - target) <= snapThreshold) {
                nx = Math.round(adjusted);
                guides.push({ axis: 'x', pos: target });
                snappedX = true;
                break;
              }
            }
          }
          if (!snappedY) {
            const yPairs = [
              [ny, sy, sy], [ny, sy + sh, sy + sh], [ny + h, sy, sy - h], [ny + h, sy + sh, sy + sh - h],
              [ny + h / 2, sy + sh / 2, sy + sh / 2 - h / 2]
            ];
            for (const [edge, target, adjusted] of yPairs) {
              if (Math.abs(edge - target) <= snapThreshold) {
                ny = Math.round(adjusted);
                guides.push({ axis: 'y', pos: target });
                snappedY = true;
                break;
              }
            }
          }
        }

        const snapKey = guides.map((g) => `${g.axis}:${Math.round(g.pos)}`).join('|');
        if (snapKey && snapKey !== app._lastSnapKey) app.tools.emitAudio('snap');
        app._lastSnapKey = snapKey;
        app.tools.snapGuides = guides;

        dragArtboard.style.left = `${nx}px`;
        dragArtboard.style.top = `${ny}px`;
        app.onFastGeometryMove(dragArtboard);
        return;
      }
      // On iPadOS native host, UIHoverGestureRecognizer owns hover (never overwrite real M2 sensors with desktop sliders!)
      if (!app.isNativeHost && e.pointerType === 'mouse') {
        const simZ = Number(/** @type {HTMLInputElement} */ (document.getElementById('simZ')).value) / 100;
        const simAz = Number(/** @type {HTMLInputElement} */ (document.getElementById('simAz')).value);
        const simTilt = Number(/** @type {HTMLInputElement} */ (document.getElementById('simTilt')).value);
        app.tools.handleHover(e.clientX, e.clientY, simZ, simTilt, simAz, 'moved');
      }
    });

    window.addEventListener('pointerup', (/** @type {PointerEvent} */ e) => {
      clearTimeout(/** @type {number} */ (holdDrillTimer));
      holdDrillTimer = null;
      app.tools.penUp();
      if (e.pointerType !== 'mouse') app.tools.updateParticlePointer();
      if (pendingEditText) {
        const el = pendingEditText;
        pendingEditText = null;
        startInlineTextEdit(el);
      }
      const didGeomChange = Boolean(resizing?.moved || dragMoved);
      pendingDragAb = null;
      pendingDragChild = null;
      dragChild = null;
      if (forceDrilling) {
        forceDrilling = false;
        app.tools.handleForceDrill(startX, startY, 0, 'ended');
      }
      if (resizing) {
        resizing = null;
        app.tools.emitAudio('snap');
      }
      if (didGeomChange) {
        dragMoved = false;
        app.onSceneMutated();
      }
      if (creatingBox) {
        const r = app.tools.draftRect;
        app.tools.draftRect = null;
        if (r) {
          const ww = Math.max(160, r.w / app.camera.scale);
          const wh = Math.max(96, r.h / app.camera.scale);
          const wx = (r.x - app.camera.tx) / app.camera.scale;
          const wy = (r.y - app.camera.ty) / app.camera.scale;
          if (creatingBox.kind === 'frame') app.scene.createFrameAt(wx, wy, ww, wh, creatingBox.parentAb);
          else app.scene.createArtboardAt(wx, wy, ww, wh);
          app.tools.emitAudio('commit');
          app.tools.setTool('select');
        }
        creatingBox = null;
      }
      if (marqueeStart) {
        marqueeStart = null;
        app.tools.marqueeRect = null;
        const count = app.tools.multiSelected.length;
        const bar = document.getElementById('multiSelectBar');
        if (count >= 2 && bar) {
          /** @type {HTMLElement} */ (document.getElementById('msCountLbl')).textContent = `${count} selected`;
          bar.classList.remove('hidden');
          app.tools.emitAudio('snap');
        } else if (count === 1) {
          app.scene.select(app.tools.multiSelected[0]);
          app.tools.multiSelected = [];
          bar?.classList.add('hidden');
        } else {
          app.tools.multiSelected = [];
          bar?.classList.add('hidden');
        }
        app.tools.renderOverlay();
        app.syncNativeExclusions();
      }
      if (app.tools.isDrawing) app.tools.endStroke();
      if (app.tools.snapGuides.length) {
        app.tools.snapGuides = [];
        app._lastSnapKey = '';
        app.tools.renderOverlay();
      }
      if (scrubShader && scrubMoved) {
        scheduleAutoSave();
      }
      draggingPan = false;
      dragArtboard = null;
      scrubShader = null;
    });

    // CRITICAL for iPadOS: clear all active drag/marquee/stroke modes on pointercancel or window blur so nothing ever locks!
    window.addEventListener('pointercancel', () => {
      app.tools.penAbort();
      app.tools.updateParticlePointer();
      if (app.tools.isDrawing) app.tools.endStroke();
      resetPointerModes();
    });
    window.addEventListener('blur', () => {
      app.tools.penAbort();
      if (app.tools.isDrawing) app.tools.endStroke();
      resetPointerModes();
    });

    // Smooth Trackpad Pinch & Pan
    app.stageEl.addEventListener('wheel', (/** @type {WheelEvent} */ e) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const factor = Math.exp(-e.deltaY * 0.004);
        const nextScale = Math.min(3.5, Math.max(0.25, app.camera.scale * factor));
        const sr = app.stageEl.getBoundingClientRect();
        const cx = e.clientX - sr.left, cy = e.clientY - sr.top;
        app.camera.tx = cx - (cx - app.camera.tx) * (nextScale / app.camera.scale);
        app.camera.ty = cy - (cy - app.camera.ty) * (nextScale / app.camera.scale);
        app.camera.scale = nextScale;
      } else {
        app.camera.tx -= e.deltaX;
        app.camera.ty -= e.deltaY;
      }
      app.applyCamera();
    }, { passive: false });
  };

  return { bindCanvasPointer };
}
