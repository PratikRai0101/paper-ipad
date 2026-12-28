/**
 * Apple Pencil 2 + M2 iPad Pro Interaction Suite
 * 1. Progressive 3D Z-Depth Hover ("CSS X-Ray")
 * 2. Force-to-Drill (Pressure-sensitive DOM tree peeling with hysteresis)
 * 3. Azimuth + Tilt Live Shader & Radius Scrubbing (45° magnetic snap + micro-audio)
 * 4. Double-Tap Spring Radial Palette
 * 5. Sketch-to-Real-DOM (240Hz ink -> Flexbox containers & splits)
 * 6. Circle-to-Prompt (Paper MCP live mutation stream)
 */

import { nextId } from './scene.js';
import { escapeHtml, rgbToOklchLabel, roundedOr } from './codegen.js';

export const RADIAL_ACTIONS = [
  { id: 'select', label: 'Select' },
  { id: 'sketch', label: 'Sketch' },
  { id: 'shader', label: 'Shader' },
  { id: 'undo', label: 'Undo' },
  { id: 'redo', label: 'Redo' },
  { id: 'agent', label: 'MCP' },
  { id: 'text', label: 'Text' },
  { id: 'frame', label: 'Frame' },
  { id: 'artboard', label: 'Board' },
  { id: 'comment', label: 'Note' },
  { id: 'hand', label: 'Hand' }
];
const QUICK_ACTION_HINTS = 'glass, metal, mesh, grain, dither, CMYK, god rays, texture, grid, compact, dark, rounded';
const DEFAULT_RADIAL_SLOTS = ['select', 'sketch', 'shader', 'undo', 'redo', 'agent'];

export class PencilTools {
  constructor(app) {
    this.app = app;
    this.activeTool = 'select';
    this.radialSlots = this.#loadRadialSlots();
    this.hoveredRadialIdx = -1;
    this.modifiers = { shift: false, alt: false, agent: false };
    this.strokePoints = [];
    this.isDrawing = false;
    this.hoverState = { x: 0, y: 0, z: 0.28, alt: 46, az: 132, active: false, target: null };
    this.smoothZ = 0.28;
    this.displayMm = 3;
    this._lastHoverRenderKey = '';
    this.drillState = { active: false, stack: [], level: 0, force: 0 };
    this.draftRect = null;
    this.marqueeRect = null;
    this.multiSelected = [];
    this.snapGuides = [];
    this.lassoTarget = null;
    this.lastSnapAngle = null;
    this.lastAngleAudioTs = 0;
    this._steering = null;
    this._steeringBlocked = false;
  }

  emitAudio(kind, step = 0) {
    window.webkit?.messageHandlers?.paperNative?.postMessage({ type: 'microAudio', kind, step });
  }

  setTool(tool) {
    if (tool !== 'shader') this.finishSteering();
    this.activeTool = tool;
    if (tool !== 'select' && this.multiSelected.length) {
      this.multiSelected = [];
      document.getElementById('multiSelectBar')?.classList.add('hidden');
    }
    document.querySelectorAll('#toolRail .rail-tool[data-tool]').forEach((b) => {
      b.classList.toggle('active', b.dataset.tool === tool);
    });
    const stage = this.app.stageEl;
    stage.style.cursor = tool === 'hand' ? 'grab' : (tool === 'sketch' || tool === 'agent' ? 'crosshair' : 'default');
    this.hideRadial();
    if (tool === 'components') this.app.setLeftTab('components');
    if (tool === 'shader') {
      const sh = this.app.scene.selectedEl?.closest('[data-shader]') || this.app.worldEl.querySelector('[data-shader="fluted-glass"]');
      if (sh) this.app.scene.select(sh);
    }
    window.webkit?.messageHandlers?.paperNative?.postMessage({ type: 'toolChanged', tool });
    this.renderOverlay();
  }

  /** 1. Progressive 3D Z-Depth Hover ("CSS X-Ray") + M2 Pencil Hover Tooltips */
  handleHover(clientX, clientY, zOffset, altitudeDeg, azimuthDeg, phase = 'moved') {
    const tipEl = document.getElementById('pencilTooltip');
    if (phase === 'ended') {
      const wasActive = this.hoverState.active;
      this.hoverState.active = false;
      this.hoverState.target = null;
      this._lastHoverRenderKey = '';
      this._lastHoverTarget = null;
      this.finishSteering({ passingBy: this.#isOverControl(clientX, clientY) });
      this._steeringBlocked = false;
      tipEl?.classList.remove('visible');
      if (wasActive) this.renderOverlay();
      return;
    }

    // Fast, responsive EMA + deadband hysteresis so mm readout is snappy yet never jitters
    this.smoothZ = phase === 'began' ? zOffset : (this.smoothZ * 0.55 + zOffset * 0.45);
    const rawMm = this.smoothZ * 12;
    if (Math.abs(rawMm - this.displayMm) >= 0.6) {
      this.displayMm = Math.max(0, Math.min(12, Math.round(rawMm)));
    }

    // Only update live M2 Pencil sensor readout DOM when the Tactile popover is actually open!
    const feedbackPop = document.getElementById('feedbackPopover');
    if (feedbackPop && !feedbackPop.classList.contains('hidden')) {
      const sensorEl = document.getElementById('pencilSensorLive');
      if (sensorEl) {
        sensorEl.textContent = `z ${this.displayMm}mm · tilt ${Math.round(altitudeDeg)}° · az ${Math.round(((azimuthDeg % 360) + 360) % 360)}°`;
      }
    }

    // Check if the Radial Tool Wheel (or its customizer) is open!
    // When open: NEVER hover canvas or shaders behind it; ONLY sweep the wheel's blue wedge!
    const radialPal = document.getElementById('radialPalette');
    const radialEd = document.getElementById('radialEditor');
    if ((radialPal && !radialPal.classList.contains('hidden')) || (radialEd && !radialEd.classList.contains('hidden'))) {
      tipEl?.classList.remove('visible');
      if (this.hoverState.active) {
        this.hoverState.active = false;
        this.hoverState.target = null;
        this._lastHoverRenderKey = '';
        this.renderOverlay();
      }
      if (radialPal && !radialPal.classList.contains('hidden')) {
        this.#updateRadialHover(clientX, clientY);
      }
      return;
    }

    // Check if the Layer Stack / Force-to-Drill modal is currently open!
    // When open: NEVER hover canvas elements underneath; ONLY highlight rows inside #drillPopover!
    const drillPop = document.getElementById('drillPopover');
    if (drillPop && !drillPop.classList.contains('hidden')) {
      tipEl?.classList.remove('visible');
      if (this.hoverState.active) {
        this.hoverState.active = false;
        this.hoverState.target = null;
        this._lastHoverRenderKey = '';
        this.renderOverlay();
      }
      const hoveredEl = document.elementFromPoint(clientX, clientY);
      const hoveredRow = hoveredEl?.closest?.('#drillPopover .drill-row');
      drillPop.querySelectorAll('.drill-row').forEach((row) => {
        row.classList.toggle('hovered', row === hoveredRow);
      });
      return;
    }

    // FAST PATH: When Shader tool is active & Pencil is inside the canvas, bypass ALL DOM layout reads
    // (cached stage bounds + zero elementFromPoint!) and feed WebGL2 uniforms directly!
    if (this.activeTool === 'shader') {
      const nowMs = performance.now();
      if (!this._cachedStageRect || (nowMs - (this._stageRectTs || 0)) > 600 || phase === 'began') {
        this._cachedStageRect = this.app.stageEl.getBoundingClientRect();
        this._stageRectTs = nowMs;
      }
      const sr = this._cachedStageRect;
      const insideCanvas = clientX >= sr.left && clientX <= sr.right && clientY >= sr.top && clientY <= sr.bottom;
      if (insideCanvas) {
        if (tipEl && tipEl.classList.contains('visible')) tipEl.classList.remove('visible');
        if (phase === 'began') this._steeringBlocked = false;
        if (this._steeringBlocked) return;
        if (phase === 'began' || !this.#steerableCanvas(this._steering?.el)) {
          this.finishSteering();
          // A hover that starts on a floating button is about to tap it, not to steer the shader underneath
          if (this.#isOverControl(clientX, clientY)) {
            this._steeringBlocked = phase === 'began';
            return;
          }
          const hitSh = this.#hitNode(clientX, clientY)?.closest('[data-shader]');
          this.#beginSteering(hitSh
            || this.app.scene.selectedEl?.closest('[data-shader]')
            || this.app.worldEl.querySelector('[data-shader]'));
        }
        if (this._steering) {
          this.hoverState = {
            x: clientX, y: clientY, z: this.smoothZ,
            alt: altitudeDeg, az: azimuthDeg,
            active: true, target: this._steering.el
          };
          this.applyTiltAzimuthScrub(this._steering.el, azimuthDeg, altitudeDeg, true);
        }
        return;
      }
      this.finishSteering({ passingBy: true });
      this._steeringBlocked = false;
    }

    // Check for any UI icon button with [data-tip] under the hovered Apple Pencil 2 nib
    // Uses compositor-only opacity (.visible) — never display:none — so iPadOS WebKit never swallows taps!
    const topEl = document.elementFromPoint(clientX, clientY);
    const tipTarget = topEl?.closest?.('[data-tip]');
    if (tipTarget && tipEl) {
      const r = tipTarget.getBoundingClientRect();
      tipEl.textContent = tipTarget.dataset.tip;
      const placeRight = r.left < window.innerWidth - 240;
      tipEl.style.left = placeRight ? `${Math.round(r.right + 10)}px` : `${Math.round(Math.max(12, r.left - (tipEl.offsetWidth || 120) - 10))}px`;
      tipEl.style.top = `${Math.round(r.top + r.height / 2)}px`;
      tipEl.classList.add('visible');
      if (this.hoverState.active) {
        this.hoverState.active = false;
        this.hoverState.target = null;
        this._lastHoverRenderKey = '';
        this.renderOverlay();
      }
      return;
    } else if (tipEl) {
      tipEl.classList.remove('visible');
    }

    const hit = this.#hitNode(clientX, clientY);
    this.hoverState = {
      x: clientX,
      y: clientY,
      z: this.smoothZ,
      alt: altitudeDeg,
      az: azimuthDeg,
      active: true,
      target: hit
    };

    // (Shader tool is already handled by the zero-layout-thrash fast path above!)

    // Only re-render X-Ray overlay when hovered element identity, displayMm, or Z-tier actually changes
    const tier = this.smoothZ < 0.42 ? 3 : (this.smoothZ < 0.72 ? 2 : 1);
    const hoverKey = `${hit?.dataset?.nodeId || ''}|${this.displayMm}|${tier}`;
    if (hoverKey !== this._lastHoverRenderKey || hit !== this._lastHoverTarget) {
      this._lastHoverRenderKey = hoverKey;
      this._lastHoverTarget = hit;
      this.renderOverlay();
    }
  }

  /** Closes the Layer Stack / Force-to-Drill popup and modal backdrop cleanly */
  closeDrillModal() {
    clearTimeout(this._drillHideTimer);
    document.getElementById('drillPopover')?.classList.add('hidden');
    document.getElementById('drillBackdrop')?.classList.add('hidden');
    this.drillState.active = false;
    this.drillState.modalOpen = false;
    this.drillState.stack = [];
    this.app.syncNativeExclusions?.();
  }

  /** 2. Force-to-Drill (240Hz Native Pressure-Sensitive DOM Tree Peeling + Modal Layer Stack Picker) */
  handleForceDrill(clientX, clientY, normForce, phase, isManualHold = false) {
    const popover = document.getElementById('drillPopover');
    const backdrop = document.getElementById('drillBackdrop');
    if (!popover) return;

    // Never let a trailing native force event overwrite an open manual Layer Stack modal!
    if (this.drillState.modalOpen && !isManualHold) return;

    if (phase === 'ended') {
      if (!this.drillState.active || this.drillState.modalOpen) return;
      const locked = this.drillState.stack[this.drillState.level];
      if (locked && locked.isConnected) {
        this.app.scene.select(locked);
        this.emitAudio('commit');
      }
      this.drillState.active = false;
      clearTimeout(this._drillHideTimer);
      this._drillHideTimer = setTimeout(() => {
        if (!this.drillState.active && !this.drillState.modalOpen) {
          popover.classList.add('hidden');
          backdrop?.classList.add('hidden');
        }
      }, 240);
      return;
    }

    clearTimeout(this._drillHideTimer);

    if (phase === 'began' || !this.drillState.active) {
      // Collect only named scene nodes (Artboard -> Container -> Row -> Leaf) so every step is meaningful!
      const raw = document.elementsFromPoint(clientX, clientY)
        .filter((el) =>
          this.app.worldEl.contains(el) &&
          Boolean(el.dataset?.nodeId) &&
          !el.classList.contains('ab-label') &&
          el.tagName !== 'CANVAS'
        )
        .reverse(); // Outer Artboard -> Deepest Child
      if (raw.length < 2) return;

      const curIdx = raw.indexOf(this.app.scene.selectedEl);
      const initialLevel = isManualHold
        ? (curIdx >= 0 ? curIdx : raw.length - 1)
        : Math.min(raw.length - 1, Math.floor(normForce * raw.length));

      this.drillState = {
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
      if (this.hoverState.active) {
        this.hoverState.active = false;
        this.hoverState.target = null;
        this._lastHoverRenderKey = '';
      }
      this.emitAudio('drillStep', initialLevel);
      if (!isManualHold && raw[initialLevel]) this.app.scene.select(raw[initialLevel]);
    } else {
      const { stack } = this.drillState;
      const clamped = Math.max(0, Math.min(0.999, normForce));
      const exactPos = clamped * stack.length;
      let targetLevel = this.drillState.level;
      if (exactPos > targetLevel + 1.07 || exactPos < targetLevel - 0.07) {
        targetLevel = Math.min(stack.length - 1, Math.max(0, Math.floor(exactPos)));
      }
      if (targetLevel !== this.drillState.level) {
        this.drillState.level = targetLevel;
        this.emitAudio('drillStep', targetLevel);
        if (stack[targetLevel]) this.app.scene.select(stack[targetLevel]);
      }
      this.drillState.force = normForce;
    }

    const { stack, level } = this.drillState;
    const ax = this.drillState.anchorX ?? clientX;
    const ay = this.drillState.anchorY ?? clientY;
    const sr = this.app.stageEl.getBoundingClientRect();
    const pct = Math.round(Math.max(0, Math.min(1, normForce)) * 100);
    const placeLeft = (ax - sr.left + 260) > sr.width;
    const leftPos = placeLeft
      ? Math.max(12, ax - sr.left - 252)
      : Math.min(sr.width - 244, Math.max(16, ax - sr.left + 24));

    backdrop?.classList.remove('hidden');
    popover.classList.remove('hidden');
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
      <div class="drill-hint">${isManualHold ? 'Tap a layer · Tap outside to close' : 'Press firmer to drill · Lift to lock'}</div>
    `;
  }

  /** 3. Azimuth + Tilt Live Shader & CSS Scrubbing (100% continuous unless Lock is active!) */
  applyTiltAzimuthScrub(targetEl, azimuthDeg, altitudeDeg, lightweight = false) {
    if (!targetEl) return;
    let deg = ((azimuthDeg % 360) + 360) % 360;

    // Only snap to 45° notches when the user explicitly toggles Lock (Shift) — never stick during free rotation!
    if (this.modifiers.shift) {
      const nearest45 = Math.round(deg / 45) * 45;
      deg = nearest45 % 360;
      const now = performance.now();
      if (this.lastSnapAngle !== deg && (now - this.lastAngleAudioTs) > 220) {
        this.lastSnapAngle = deg;
        this.lastAngleAudioTs = now;
        this.emitAudio('angleLock');
      }
    } else {
      this.lastSnapAngle = null;
    }

    // Map full Apple Pencil 2 altitude range (90° upright -> 0.04, 10° flat -> 1.0) with no early flat plateau
    const tiltNorm = Math.max(0.04, Math.min(1.0, (90 - altitudeDeg) / 80));
    const tiltPct = Math.round(tiltNorm * 100);

    const canvas = targetEl.querySelector(':scope > canvas.paper-gl-canvas');
    if (canvas && targetEl.dataset.shader) {
      // Feed WebGL2 uniforms immediately (zero DOM mutation!)
      this.app.shaderEngine.update(canvas, { angle: deg, tilt: tiltNorm, instant: lightweight });

      if (lightweight) {
        // The DOM gets the final value once, when the gesture ends (or earlier if something serializes the canvas)
        if (this._steering?.el === targetEl) this._steering.latest = { angle: String(Math.round(deg) % 360), tilt: String(tiltPct) };
        // Throttle non-essential DOM text/input readout updates to 5Hz (200ms) so WebKit never stalls painting mid-tilt!
        const now = performance.now();
        if (!this._lastShaderHudTs || (now - this._lastShaderHudTs) > 200) {
          this._lastShaderHudTs = now;
          const chip = targetEl.querySelector(':scope > span[data-shader-chip="true"]');
          if (chip) chip.textContent = `${targetEl.dataset.shader} · ${Math.round(deg)}° · tilt ${tiltPct}%`;
          const hudPill = document.getElementById('shaderTiltHud');
          if (hudPill) hudPill.textContent = `Hover & tilt Pencil 2 · ${Math.round(deg)}° · tilt ${tiltPct}%`;
        }
      } else {
        this.#writeSteering(targetEl, { angle: String(Math.round(deg) % 360), tilt: String(tiltPct) });
        this.app.syncInspectorValues();
      }
    }
  }

  // Hover steering is one gesture = one undo step. While it runs only WebGL uniforms change; these methods own the DOM side.

  #steerableCanvas(el) {
    return el?.isConnected && el.dataset.shader ? el.querySelector(':scope > canvas.paper-gl-canvas') : null;
  }

  #beginSteering(el) {
    if (!this.#steerableCanvas(el)) return;
    const chip = el.querySelector(':scope > span[data-shader-chip="true"]');
    this._steering = {
      el,
      startedAt: performance.now(),
      start: { angle: el.dataset.shaderAngle, tilt: el.dataset.shaderTilt, chipText: chip?.textContent },
      latest: null
    };
  }

  #writeSteering(el, { angle, tilt, chipText }) {
    const set = (key, value) => {
      if (value == null) delete el.dataset[key];
      else if (el.dataset[key] !== value) el.dataset[key] = value;
    };
    set('shaderAngle', angle);
    set('shaderTilt', tilt);
    const chip = el.querySelector(':scope > span[data-shader-chip="true"]');
    if (chip) chip.textContent = chipText ?? `${el.dataset.shader} · ${angle}° · tilt ${tilt}%`;
  }

  /** Writes the live angle/tilt into the DOM without ending the gesture, so a save mid-tilt stores what is on screen */
  syncSteering() {
    const s = this._steering;
    if (s?.latest && this.#steerableCanvas(s.el)) this.#writeSteering(s.el, s.latest);
  }

  /** Puts the shader back where the gesture found it */
  #revertSteering({ el, start }) {
    this.#writeSteering(el, start);
    this.app.shaderEngine.update(this.#steerableCanvas(el), {
      angle: Number(start.angle ?? 132),
      tilt: Number(start.tilt ?? 58) / 100,
      instant: true
    });
  }

  /**
   * Ends the gesture: saves the final value and records one undo step. A brief hover that was only `passingBy` on its
   * way to a control is reverted instead, otherwise tapping Undo with the Pencil would keep undoing its own approach.
   */
  finishSteering({ passingBy = false } = {}) {
    const s = this._steering;
    this._steering = null;
    if (!s?.latest || !this.#steerableCanvas(s.el)) return;
    if (passingBy && performance.now() - s.startedAt < 800) {
      this.#revertSteering(s);
      return;
    }
    if (s.latest.angle === s.start.angle && s.latest.tilt === s.start.tilt) {
      this.#writeSteering(s.el, s.start);
      return;
    }
    this.#writeSteering(s.el, s.start);
    this.app.scene.snapshot();
    this.#writeSteering(s.el, s.latest);
    this.app.onSceneMutated();
  }

  /** Undo/redo mid-gesture: settle it first, then ignore the still-hovering Pencil until it hovers afresh */
  interruptSteering({ discard = false } = {}) {
    const s = this._steering;
    if (!s) return;
    if (discard) {
      this._steering = null;
      if (s.latest && this.#steerableCanvas(s.el)) this.#revertSteering(s);
    } else {
      this.finishSteering();
    }
    this._steeringBlocked = true;
  }

  /** Drops the gesture without touching the canvas (it is about to be replaced by another project) */
  cancelSteering() {
    this._steering = null;
    this._steeringBlocked = false;
  }

  #isOverControl(clientX, clientY) {
    const top = document.elementFromPoint(clientX, clientY);
    return Boolean(top) && !this.app.worldEl.contains(top)
      && Boolean(top.closest('button, a, input, select, textarea, [role="button"], .thumb-rail, .canvas-top-pills'));
  }

  /** 4. Double-Tap Spring Radial Palette (True Modal + Customizable 6-Slot Ring) */
  #loadRadialSlots() {
    try {
      const saved = JSON.parse(localStorage.getItem('paperpad.radialSlots') || 'null');
      const validIds = new Set(RADIAL_ACTIONS.map((a) => a.id));
      if (Array.isArray(saved) && saved.length === 6 && saved.every((id) => validIds.has(id))) {
        return saved;
      }
    } catch {}
    return [...DEFAULT_RADIAL_SLOTS];
  }

  saveRadialSlots(slots) {
    this.radialSlots = [...slots];
    try { localStorage.setItem('paperpad.radialSlots', JSON.stringify(this.radialSlots)); } catch {}
    this.renderRadialItems();
  }

  resetRadialSlots() {
    this.saveRadialSlots(DEFAULT_RADIAL_SLOTS);
    this.renderRadialEditor();
  }

  renderRadialItems() {
    const layer = document.getElementById('radialItemsLayer');
    if (!layer) return;
    const n = this.radialSlots.length;
    const radiusPct = 33.5;
    layer.innerHTML = this.radialSlots.map((actionId, idx) => {
      const meta = RADIAL_ACTIONS.find((a) => a.id === actionId) || { id: actionId, label: actionId };
      const deg = -90 + (idx * 360) / n;
      const rad = (deg * Math.PI) / 180;
      const left = 50 + Math.cos(rad) * radiusPct;
      const top = 50 + Math.sin(rad) * radiusPct;
      const isAct = actionId === this.activeTool;
      return `<button type="button" class="radial-item ${isAct ? 'active' : ''}" data-ridx="${idx}" data-rtool="${meta.id}" style="left:${left.toFixed(1)}%;top:${top.toFixed(1)}%;">${meta.label}</button>`;
    }).join('');
  }

  #setRadialWedge(idx) {
    const wedge = document.getElementById('radialWedge');
    const lbl = document.getElementById('radialLbl');
    const kicker = document.getElementById('radialKicker');
    if (!wedge) return;
    document.querySelectorAll('#radialItemsLayer .radial-item').forEach((btn, i) => {
      btn.classList.toggle('hovered', i === idx);
    });
    if (idx < 0 || idx >= this.radialSlots.length) {
      wedge.setAttribute('d', '');
      if (kicker) kicker.textContent = '2× TAP';
      if (lbl) lbl.textContent = 'Edit';
      return;
    }
    const n = this.radialSlots.length;
    const span = 360 / n;
    const mid = -90 + idx * span;
    const a1 = ((mid - span / 2) * Math.PI) / 180;
    const a2 = ((mid + span / 2) * Math.PI) / 180;
    const cx = 106, cy = 106, rIn = 34, rOut = 96;
    const x1o = cx + Math.cos(a1) * rOut, y1o = cy + Math.sin(a1) * rOut;
    const x2o = cx + Math.cos(a2) * rOut, y2o = cy + Math.sin(a2) * rOut;
    const x2i = cx + Math.cos(a2) * rIn,  y2i = cy + Math.sin(a2) * rIn;
    const x1i = cx + Math.cos(a1) * rIn,  y1i = cy + Math.sin(a1) * rIn;
    wedge.setAttribute('d', `M ${x1o.toFixed(1)} ${y1o.toFixed(1)} A ${rOut} ${rOut} 0 0 1 ${x2o.toFixed(1)} ${y2o.toFixed(1)} L ${x2i.toFixed(1)} ${y2i.toFixed(1)} A ${rIn} ${rIn} 0 0 0 ${x1i.toFixed(1)} ${y1i.toFixed(1)} Z`);
    const meta = RADIAL_ACTIONS.find((a) => a.id === this.radialSlots[idx]);
    if (kicker) kicker.textContent = 'TAP · 2×';
    if (lbl) lbl.textContent = meta?.label || '';
  }

  #updateRadialHover(clientX, clientY) {
    const pal = document.getElementById('radialPalette');
    if (!pal) return;
    const r = pal.getBoundingClientRect();
    const dx = clientX - (r.left + r.width / 2);
    const dy = clientY - (r.top + r.height / 2);
    const dist = Math.hypot(dx, dy);
    if (dist < 32 || dist > 112) {
      if (this.hoveredRadialIdx !== -1) {
        this.hoveredRadialIdx = -1;
        this.#setRadialWedge(-1);
      }
      return;
    }
    const n = this.radialSlots.length;
    const deg = ((Math.atan2(dy, dx) * 180 / Math.PI) + 90 + 360) % 360;
    const idx = Math.floor(((deg + 180 / n) % 360) / (360 / n)) % n;
    if (idx !== this.hoveredRadialIdx) {
      this.hoveredRadialIdx = idx;
      this.#setRadialWedge(idx);
    }
  }

  executeRadialAction(actionId) {
    this.hideRadial();
    if (actionId === 'undo') {
      if (this.app.scene.undo()) {
        this.emitAudio('snap');
        this.app.showToast('Undo');
      }
      return;
    }
    if (actionId === 'redo') {
      if (this.app.scene.redo()) {
        this.emitAudio('snap');
        this.app.showToast('Redo');
      }
      return;
    }
    this.setTool(actionId);
    this.emitAudio('snap');
  }

  renderRadialEditor() {
    const list = document.getElementById('radialSlotList');
    if (!list) return;
    const posNames = ['Top', 'Top Right', 'Bottom Right', 'Bottom', 'Bottom Left', 'Top Left'];
    list.innerHTML = this.radialSlots.map((curId, idx) => `
      <label class="radial-slot-row">
        <span>${posNames[idx] || `Slot ${idx + 1}`}</span>
        <select data-slot-idx="${idx}">
          ${RADIAL_ACTIONS.map((a) => `<option value="${a.id}" ${a.id === curId ? 'selected' : ''}>${a.label}</option>`).join('')}
        </select>
      </label>
    `).join('');
  }

  openRadialEditor() {
    document.getElementById('radialPalette')?.classList.add('hidden');
    document.getElementById('radialBackdrop')?.classList.remove('hidden');
    this.renderRadialEditor();
    document.getElementById('radialEditor')?.classList.remove('hidden');
  }

  toggleRadial(clientX, clientY) {
    const pal = document.getElementById('radialPalette');
    const backdrop = document.getElementById('radialBackdrop');
    const editor = document.getElementById('radialEditor');
    if (!pal.classList.contains('hidden')) {
      // Mid-air Pencil 2 double-tap confirm: if hovering a wedge, select it without touching glass!
      if (clientX != null && clientY != null) this.#updateRadialHover(clientX, clientY);
      if (this.hoveredRadialIdx >= 0 && this.radialSlots[this.hoveredRadialIdx]) {
        this.executeRadialAction(this.radialSlots[this.hoveredRadialIdx]);
      } else {
        this.hideRadial();
      }
      return;
    }
    if (editor && !editor.classList.contains('hidden')) {
      this.hideRadial();
      return;
    }
    this.closeDrillModal();
    this.renderRadialItems();
    this.hoveredRadialIdx = -1;
    this.#setRadialWedge(-1);

    // Clear any active canvas hover X-Ray immediately
    if (this.hoverState.active) {
      this.hoverState.active = false;
      this.hoverState.target = null;
      this._lastHoverRenderKey = '';
      this.renderOverlay();
    }

    const sr = this.app.stageEl.getBoundingClientRect();
    const x = Math.min(sr.width - 114, Math.max(114, (clientX || sr.left + sr.width / 2) - sr.left));
    const y = Math.min(sr.height - 114, Math.max(114, (clientY || sr.top + sr.height / 2) - sr.top));
    pal.style.left = `${x}px`;
    pal.style.top = `${y}px`;
    backdrop?.classList.remove('hidden');
    pal.classList.remove('hidden');
    this.emitAudio('radialTick');
    this.app.syncNativeExclusions?.();
  }

  hideRadial() {
    document.getElementById('radialPalette')?.classList.add('hidden');
    document.getElementById('radialEditor')?.classList.add('hidden');
    document.getElementById('radialBackdrop')?.classList.add('hidden');
    this.hoveredRadialIdx = -1;
    this.app.syncNativeExclusions?.();
  }

  /** 5. Sketch-to-Real-DOM & 6. Circle-to-Prompt Stroke Pipeline */
  beginStroke(clientX, clientY) {
    this.isDrawing = true;
    const sr = this.app.stageEl.getBoundingClientRect();
    this.strokePoints = [{ x: clientX - sr.left, y: clientY - sr.top, cx: clientX, cy: clientY }];
    this.renderOverlay();
  }

  appendStroke(clientX, clientY) {
    if (!this.isDrawing) return;
    const sr = this.app.stageEl.getBoundingClientRect();
    this.strokePoints.push({ x: clientX - sr.left, y: clientY - sr.top, cx: clientX, cy: clientY });
    this.renderOverlay();
  }

  endStroke() {
    if (!this.isDrawing) return;
    this.isDrawing = false;
    const pts = this.strokePoints;
    this.strokePoints = [];
    this.renderOverlay();
    if (pts.length < 4) return;

    if (this.activeTool === 'agent' || this.modifiers.agent) {
      this.#finishAgentLasso(pts);
    } else if (this.activeTool === 'sketch') {
      this.#finishSketchToDom(pts);
    }
  }

  commitNativeStroke(flatCoords, toolOverride) {
    if (!flatCoords || flatCoords.length < 8) return;
    const prev = this.activeTool;
    if (toolOverride) this.activeTool = toolOverride;
    const sr = this.app.stageEl.getBoundingClientRect();
    const pts = [];
    for (let i = 0; i < flatCoords.length; i += 2) {
      pts.push({ x: flatCoords[i] - sr.left, y: flatCoords[i + 1] - sr.top, cx: flatCoords[i], cy: flatCoords[i + 1] });
    }
    if (this.activeTool === 'agent' || this.modifiers.agent) this.#finishAgentLasso(pts);
    else this.#finishSketchToDom(pts);
    this.activeTool = prev;
  }

  #finishSketchToDom(pts) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    let pathLen = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
      if (i > 0) pathLen += Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y);
    }
    const w = maxX - minX, h = maxY - minY;
    const sr = this.app.stageEl.getBoundingClientRect();
    const midClientX = sr.left + (minX + maxX) / 2;
    const midClientY = sr.top + (minY + maxY) / 2;

    // Ignore accidental taps / tiny jitters (<34px stroke or <24px span) — select the tapped node instead!
    if (pathLen < 34 || Math.max(w, h) < 24) {
      const tapped = this.#hitNode(midClientX, midClientY);
      if (tapped) this.app.scene.select(tapped);
      return;
    }

    const hitEl = this.#hitNode(midClientX, midClientY);
    const existing = hitEl?.closest('.paper-artboard');
    // If drawing inside a Flex Column / Row cell, nest directly into that cell!
    const dropTarget = hitEl?.closest('[data-label^="Col "], [data-label^="Row "]') || existing;

    // Resample & compute clean geometric invariants (invariant to Pencil 240Hz point density!)
    const first = pts[0], last = pts[pts.length - 1];
    const startEndDist = Math.hypot(last.x - first.x, last.y - first.y);
    const diag = Math.hypot(w, h) || 1;
    const straightness = startEndDist / Math.max(1, pathLen); // ~0.95+ for straight slash, <0.30 for closed loop
    const aspect = w / Math.max(1, h);

    // Compute total winding angle around bounding-box center & normalized ellipse radius stats
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const rx = Math.max(1, w / 2);
    const ry = Math.max(1, h / 2);
    let totalTurn = 0;
    let sumR = 0, sumR2 = 0, cornerPts = 0;
    let prevAng = Math.atan2(pts[0].y - cy, pts[0].x - cx);
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const ang = Math.atan2(p.y - cy, p.x - cx);
      let dAng = ang - prevAng;
      if (dAng > Math.PI) dAng -= 2 * Math.PI;
      if (dAng < -Math.PI) dAng += 2 * Math.PI;
      totalTurn += dAng;
      prevAng = ang;

      const nr = Math.hypot((p.x - cx) / rx, (p.y - cy) / ry);
      sumR += nr;
      sumR2 += nr * nr;
      if (nr > 1.19) cornerPts += 1; // Rectangle corners poke out to sqrt(2) ~= 1.414; circles stay ~1.0!
    }
    const meanR = sumR / pts.length;
    const stdR = Math.sqrt(Math.max(0, sumR2 / pts.length - meanR * meanR));
    const cornerRatio = cornerPts / pts.length;
    const absTurnDeg = Math.abs(totalTurn) * 180 / Math.PI;

    // A stroke is closed if start & end meet OR it wraps >= 250° around its center
    const isClosed = (startEndDist < diag * 0.44 && pathLen > diag * 1.6) || absTurnDeg >= 250;
    const isStraightLine = !isClosed && straightness >= 0.78;

    // Count significant Y-direction reversals (for wavy text squiggles, immune to 240Hz micro-jitter)
    let yFlips = 0, lastDir = 0, anchorY = pts[0].y;
    for (let i = 1; i < pts.length; i++) {
      const dy = pts[i].y - anchorY;
      if (Math.abs(dy) >= 6) {
        const dir = Math.sign(dy);
        if (lastDir && dir !== lastDir) yFlips += 1;
        lastDir = dir;
        anchorY = pts[i].y;
      }
    }

    // 1. STRAIGHT DIVIDER SLASH inside an artboard (checked FIRST so horizontal slashes NEVER turn into buttons!)
    const isVerticalSlash = isStraightLine && h >= 52 && w < h * 0.42;
    const isHorizontalSlash = isStraightLine && w >= 52 && h < w * 0.42;
    if (existing && (isVerticalSlash || isHorizontalSlash)) {
      this.app.scene.snapshot();
      existing.style.display = 'flex';
      existing.style.flexDirection = 'column';
      existing.style.alignItems = 'stretch';
      existing.querySelectorAll('[data-label="Body"]').forEach((el) => {
        if (el.textContent?.includes('Slash vertically')) el.remove();
      });

      const targetDir = isVerticalSlash ? 'row' : 'column';
      const existingSplit = existing.querySelector(`:scope > [data-split-dir="${targetDir}"]`);
      const boxCss = 'flex:1;min-height:140px;border-radius:10px;background:#F5F5F2;border:1px solid #E3E3E0;padding:14px;font-size:12px;font-weight:500;color:#444;display:flex;flex-direction:column;gap:8px;align-items:flex-start;';

      if (existingSplit && existingSplit.children.length < 4) {
        const nextNum = existingSplit.children.length + 1;
        const c = document.createElement('div');
        c.dataset.nodeId = nextId('flex');
        c.dataset.label = isVerticalSlash ? `Col ${nextNum}` : `Row ${nextNum}`;
        c.style.cssText = boxCss;
        c.textContent = isVerticalSlash ? `Flex Column ${nextNum}` : `Flex Row ${nextNum}`;
        existingSplit.appendChild(c);
        this.app.scene.select(existingSplit);
        this.app.showToast(`Sketch → ${nextNum}-${isVerticalSlash ? 'Col' : 'Row'} Flex`);
      } else {
        const splitWrap = document.createElement('div');
        splitWrap.dataset.nodeId = nextId('split');
        splitWrap.dataset.label = isVerticalSlash ? 'Flex Split Row' : 'Flex Split Col';
        splitWrap.dataset.splitDir = targetDir;
        splitWrap.style.cssText = `display:flex;flex:1 1 auto;flex-direction:${targetDir};align-items:stretch;gap:12px;width:100%;`;
        const c1 = document.createElement('div');
        const c2 = document.createElement('div');
        c1.dataset.nodeId = nextId('flex'); c1.dataset.label = isVerticalSlash ? 'Col 1' : 'Row 1';
        c2.dataset.nodeId = nextId('flex'); c2.dataset.label = isVerticalSlash ? 'Col 2' : 'Row 2';
        c1.style.cssText = boxCss; c1.textContent = isVerticalSlash ? 'Flex Column 1' : 'Flex Row 1';
        c2.style.cssText = boxCss; c2.textContent = isVerticalSlash ? 'Flex Column 2' : 'Flex Row 2';
        splitWrap.append(c1, c2);
        existing.appendChild(splitWrap);
        this.app.scene.select(splitWrap);
        this.app.showToast(`Sketch → 2-${isVerticalSlash ? 'Col' : 'Row'} Flex`);
      }
      this.emitAudio('commit');
      return;
    }

    // 2. WAVY HORIZONTAL SQUIGGLE inside an artboard -> Real Text Block!
    if (dropTarget && !isClosed && !isStraightLine && w >= 46 && h < 72 && yFlips >= 2) {
      this.app.scene.snapshot();
      const p = document.createElement('p');
      p.dataset.nodeId = nextId('txt');
      p.dataset.label = 'Sketched Text';
      p.style.cssText = 'font-size:12.5px;line-height:1.45;color:#444;';
      p.textContent = 'Double-tap to edit this sketched text block.';
      dropTarget.appendChild(p);
      this.app.scene.select(p);
      this.app.showToast('Sketch → Text');
      this.emitAudio('commit');
      return;
    }

    // 3. CLOSED CIRCLE / ELLIPSE (low corner energy + low radial variance + ~360° wrap) -> Circle / Avatar!
    // Works reliably inside any artboard/column OR on empty canvas!
    const isCircle = isClosed && aspect >= 0.62 && aspect <= 1.60 && absTurnDeg >= 245 && stdR < 0.22 && cornerRatio < 0.14;
    if (isCircle) {
      this.app.scene.snapshot();
      const size = Math.max(36, Math.min(240, Math.round((w + h) / (2 * this.app.camera.scale))));
      if (dropTarget) {
        const av = document.createElement('div');
        av.dataset.nodeId = nextId('circle');
        av.dataset.label = 'Circle';
        av.style.cssText = `width:${size}px;height:${size}px;flex-shrink:0;border-radius:999px;background:#81ACEC;color:#FFFFFF;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:${Math.round(size * 0.34)}px;`;
        av.textContent = 'P';
        dropTarget.appendChild(av);
        this.app.scene.select(av);
      } else {
        const cam = this.app.camera;
        const wx = Math.round((minX - cam.tx) / cam.scale);
        const wy = Math.round((minY - cam.ty) / cam.scale);
        const ab = document.createElement('article');
        ab.className = 'paper-artboard';
        ab.dataset.nodeId = nextId('circle-ab');
        ab.dataset.label = 'Circle';
        ab.style.cssText = `left:${wx}px;top:${wy}px;width:${size}px;height:${size}px;border-radius:999px;background:#81ACEC;color:#FFFFFF;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:${Math.round(size * 0.3)}px;`;
        ab.innerHTML = `<div class="ab-label">Circle</div><span>P</span>`;
        this.app.worldEl.appendChild(ab);
        this.app.scene.select(ab);
      }
      this.app.showToast('Sketch → Circle');
      this.emitAudio('commit');
      return;
    }

    // 4. CLOSED HORIZONTAL PILL inside an artboard -> Crisp Button!
    const isClosedPill = dropTarget && isClosed && h <= 82 && aspect >= 1.85 && w < 290;
    if (isClosedPill) {
      this.app.scene.snapshot();
      const btn = document.createElement('button');
      btn.dataset.nodeId = nextId('btn');
      btn.dataset.label = 'Sketched Button';
      btn.style.cssText = 'align-self:flex-start;border:none;padding:8px 16px;border-radius:999px;background:#1C1C1A;color:#F4F3EE;font-size:11.5px;font-weight:600;cursor:pointer;';
      btn.textContent = 'Continue →';
      dropTarget.appendChild(btn);
      this.app.scene.select(btn);
      this.app.showToast('Sketch → Button');
      this.emitAudio('commit');
      return;
    }

    // 5. RECTANGLE / BOX drawn INSIDE an existing artboard -> Nested Flex Card!
    if (dropTarget && w > 52 && h > 40 && w < (existing?.getBoundingClientRect().width || 9999) * 0.92) {
      this.app.scene.snapshot();
      const card = document.createElement('div');
      card.dataset.nodeId = nextId('card');
      card.dataset.label = 'Nested Flex Card';
      card.style.cssText = 'width:100%;display:flex;flex-direction:column;gap:6px;padding:12px;border-radius:10px;background:#F5F5F2;border:1px solid #E3E3E0;';
      card.innerHTML = `<strong data-node-id="${nextId('h')}" data-label="Title" style="font-size:13px;color:#181818;">Nested Card</strong><span data-node-id="${nextId('s')}" data-label="Caption" style="font-size:11px;color:#666;">Auto-nested Flexbox child.</span>`;
      dropTarget.appendChild(card);
      this.app.scene.select(card);
      this.app.showToast('Sketch → Flex Card');
      this.emitAudio('commit');
      return;
    }

    // 6. RECTANGLE / BOX on empty canvas -> Crisp Real CSS Flexbox Artboard!
    const cam = this.app.camera;
    const wx = Math.round((minX - cam.tx) / cam.scale);
    const wy = Math.round((minY - cam.ty) / cam.scale);
    const ww = Math.max(160, Math.round(w / cam.scale));
    const wh = Math.max(110, Math.round(h / cam.scale));

    this.app.scene.snapshot();
    const ab = document.createElement('article');
    ab.className = 'paper-artboard';
    ab.dataset.nodeId = nextId('sketch-ab');
    ab.dataset.label = 'Sketched Flex';
    ab.style.cssText = `left:${wx}px;top:${wy}px;width:${ww}px;min-height:${wh}px;background:#FFFFFF;border-radius:14px;padding:14px;display:flex;flex-direction:column;gap:10px;`;
    ab.innerHTML = `
      <div class="ab-label">Sketched Flex</div>
      <div data-node-id="${nextId('sk-h')}" data-label="Heading" style="font-size:16px;font-weight:600;letter-spacing:-0.02em;color:#181818;">Flex Container</div>
      <div data-node-id="${nextId('sk-p')}" data-label="Body" style="font-size:11.5px;color:#666;">Slash vertically or horizontally inside to split into real CSS Flexbox columns.</div>
    `;
    this.app.worldEl.appendChild(ab);
    this.app.scene.select(ab);
    this.app.showToast('Sketch → Artboard');
    this.emitAudio('commit');
  }

  #finishAgentLasso(pts) {
    // Use lasso centroid (interior of the drawn circle) instead of a boundary point
    const cx = pts.reduce((s, p) => s + p.cx, 0) / Math.max(1, pts.length);
    const cy = pts.reduce((s, p) => s + p.cy, 0) / Math.max(1, pts.length);
    const hit = this.#hitNode(cx, cy) || this.app.scene.selectedEl;
    if (!hit) return;
    this.lassoTarget = hit;
    this.app.scene.select(hit);
    const bar = document.getElementById('agentPromptBar');
    const inp = document.getElementById('agentPromptInput');
    bar.classList.remove('hidden');
    inp.value = '';
    inp.focus();
    this.app.syncNativeExclusions?.();
    this.emitAudio('snap');
  }

  /** Executes a local keyword quick-action mutation with real measured duration */
  /** Runs a built-in quick action on the target. No model involved: it looks for the words below. Returns whether anything changed. */
  runAgentPrompt(promptText) {
    const target = this.lassoTarget || this.app.scene.selectedEl;
    if (!target || !promptText.trim()) return false;
    const t0 = performance.now();
    const p = promptText.toLowerCase();
    // Whole words, so "gray" isn't "ray" and "background" isn't "round". Endings like "rays" and "tighter" still count.
    const says = (...words) => new RegExp(`\\b(${words.join('|')})`).test(p);

    const traceCard = document.getElementById('mcpTraceCard');
    const traceHead = traceCard?.querySelector('.mcp-trace-head span');
    const traceLines = document.getElementById('mcpTraceLines');
    traceCard.classList.remove('hidden');
    if (traceHead) traceHead.textContent = 'LOCAL QUICK ACTION';
    const label = target.dataset.label || target.dataset.nodeId;
    const steps = [];
    const edits = [];
    const shade = (...args) => edits.push(() => this.app.scene.applyShaderToNode(target, ...args, true));
    const restyle = (styles) => edits.push(() => Object.assign(target.style, styles));

    if (says('fluted', 'glass')) {
      shade('fluted-glass', 132, 58);
      steps.push(`✓ apply_shader("fluted-glass", { angle: 132 })`);
    } else if (says('metal', 'chrome')) {
      shade('liquid-metal', 45, 65);
      steps.push(`✓ apply_shader("liquid-metal", { angle: 45 })`);
    } else if (says('cmyk')) {
      shade('halftone-cmyk', 90, 55);
      steps.push(`✓ apply_shader("halftone-cmyk")`);
    } else if (says('dither', 'halftone')) {
      shade('halftone-dither', 90, 55);
      steps.push(`✓ apply_shader("halftone-dither")`);
    } else if (says('grain')) {
      shade('grain-gradient', 120, 52);
      steps.push(`✓ apply_shader("grain-gradient")`);
    } else if (says('god ?ray', 'rays?\\b')) {
      shade('god-rays', 110, 58);
      steps.push(`✓ apply_shader("god-rays")`);
    } else if (says('paper', 'texture')) {
      shade('paper-texture', 45, 50);
      steps.push(`✓ apply_shader("paper-texture")`);
    } else if (says('mesh', 'gradient')) {
      shade('mesh-gradient', 110, 50);
      steps.push(`✓ apply_shader("mesh-gradient")`);
    }

    if (says('3-col', 'bento', 'grid')) {
      restyle({ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '12px' });
      steps.push(`✓ update_styles({ display: "grid", cols: 3, gap: "12px" })`);
    }
    if (says('tight', 'compact')) {
      restyle({ gap: '6px', padding: '10px' });
      steps.push(`✓ update_styles({ gap: "6px", padding: "10px" })`);
    }
    if (says('dark')) {
      restyle({ backgroundColor: '#18181A', color: '#EFEFE4' });
      steps.push(`✓ update_styles({ bg: "#18181A", color: "#EFEFE4" })`);
    }
    if (says('round', 'pill')) {
      restyle({ borderRadius: '24px' });
      steps.push(`✓ update_styles({ borderRadius: "24px" })`);
    }
    if (!edits.length) {
      traceLines.innerHTML = `<div>Nothing changed. No quick action matches that.</div>
        <div>Try: ${QUICK_ACTION_HINTS}</div>`;
      return false;
    }
    this.app.scene.snapshot();
    edits.forEach((edit) => edit());

    const elapsedMs = (performance.now() - t0).toFixed(1);
    steps.unshift(`✓ target("${label}") · ${elapsedMs}ms`);
    traceLines.innerHTML = steps.map((s) => `<div>${escapeHtml(s)}</div>`).join('');
    document.getElementById('agentPromptBar').classList.add('hidden');
    this.app.onSceneMutated();
    this.emitAudio('commit');
    return true;
  }

  /** Renders selection handles, 3D Z-Depth X-Ray guides, and live ink strokes */
  renderOverlay() {
    const svg = document.getElementById('overlaySvg');
    const hud = document.getElementById('overlayHud');
    const sr = this.app.stageEl.getBoundingClientRect();
    svg.setAttribute('viewBox', `0 0 ${Math.max(1, sr.width)} ${Math.max(1, sr.height)}`);

    let svgMarkup = '';
    let hudMarkup = '';

    // 1. Selected Element Bounds (Paper Blue or Component Magenta)
    const sel = this.app.scene.selectedEl;
    if (sel && sel.isConnected) {
      const r = sel.getBoundingClientRect();
      const x = r.left - sr.left, y = r.top - sr.top, w = r.width, h = r.height;
      const isComp = sel.dataset.component === 'true';
      const isTextNode = /^(H1|H2|H3|P|SPAN|STRONG|BUTTON)$/.test(sel.tagName) && !sel.classList.contains('paper-artboard');
      const isChildLayer = !sel.classList.contains('paper-artboard');
      const moveGrip = isChildLayer ? `<button class="sel-act-btn primary" data-sel-act="move" title="Drag to Move Layer">✥ Move</button>` : '';
      const editBtn = isTextNode ? `<button class="sel-act-btn primary" data-sel-act="edit" title="Edit Text">Edit</button>` : '';
      const dimTxt = `${Math.round(w / this.app.camera.scale)} × ${sel.style.height ? Math.round(h / this.app.camera.scale) : `Fit ${Math.round(h / this.app.camera.scale)}`}`;
      hudMarkup += `
        <div class="sel-outline ${isComp ? 'component' : ''}" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px;">
          <div class="sel-action-bar">
            ${moveGrip}
            ${editBtn}
            <button class="sel-act-btn" data-sel-act="up" title="Move Up / Earlier">↑</button>
            <button class="sel-act-btn" data-sel-act="down" title="Move Down / Later">↓</button>
            <button class="sel-act-btn" data-sel-act="dup" title="Duplicate">Dup</button>
            <button class="sel-act-btn danger" data-sel-act="del" title="Delete">Delete</button>
          </div>
          <span class="sel-handle" data-handle="nw" style="top:-4.5px;left:-4.5px;"></span>
          <span class="sel-handle" data-handle="ne" style="top:-4.5px;right:-4.5px;"></span>
          <span class="sel-handle" data-handle="sw" style="bottom:-4.5px;left:-4.5px;"></span>
          <span class="sel-handle" data-handle="se" style="bottom:-4.5px;right:-4.5px;"></span>
          <span class="sel-dim-pill">${dimTxt}</span>
        </div>
      `;
    }

    // 1a. Smart Magnetic Alignment Snap Guides (magenta hairlines while dragging artboards)
    for (const g of this.snapGuides) {
      if (g.axis === 'x') {
        const sx = g.pos * this.app.camera.scale + this.app.camera.tx;
        svgMarkup += `<line x1="${sx}" y1="0" x2="${sx}" y2="${sr.height}" stroke="#E052B4" stroke-width="1" stroke-dasharray="4 3" />`;
      } else {
        const sy = g.pos * this.app.camera.scale + this.app.camera.ty;
        svgMarkup += `<line x1="0" y1="${sy}" x2="${sr.width}" y2="${sy}" stroke="#E052B4" stroke-width="1" stroke-dasharray="4 3" />`;
      }
    }

    // 1b. Live Artboard / Frame creation marquee draft box
    if (this.draftRect) {
      const { x, y, w, h } = this.draftRect;
      svgMarkup += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="rgba(103,158,238,0.10)" stroke="#4C8EEF" stroke-width="1.5" stroke-dasharray="4 3" rx="6" />`;
      hudMarkup += `<div class="xray-pill blue" style="left:${x + w / 2 - 34}px;top:${y + h + 8}px;">${Math.round(w / this.app.camera.scale)} × ${Math.round(h / this.app.camera.scale)}</div>`;
    }

    // 1c. Rubber-band Marquee Selection Box + Multi-Selected Artboard Outlines
    if (this.marqueeRect) {
      const { x, y, w, h } = this.marqueeRect;
      svgMarkup += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="rgba(76,142,239,0.12)" stroke="#4C8EEF" stroke-width="1.25" rx="4" />`;
    }
    if (this.multiSelected.length > 1) {
      for (const el of this.multiSelected) {
        if (!el.isConnected) continue;
        const r = el.getBoundingClientRect();
        svgMarkup += `<rect x="${r.left - sr.left}" y="${r.top - sr.top}" width="${r.width}" height="${r.height}" fill="rgba(76,142,239,0.06)" stroke="#4C8EEF" stroke-width="1.5" stroke-dasharray="5 3" rx="8" />`;
      }
    }

    // 2. Shader Tilt/Azimuth Live Feedback Pill (when Shader tool active — coerced to safe integers)
    if (this.activeTool === 'shader' && sel && sel.dataset.shader) {
      const r = sel.getBoundingClientRect();
      const x = r.left - sr.left, y = r.top - sr.top;
      const deg = roundedOr(sel.dataset.shaderAngle, 132);
      const tilt = roundedOr(sel.dataset.shaderTilt, 58);
      hudMarkup += `<div class="xray-pill blue" id="shaderTiltHud" style="left:${x}px;top:${Math.max(8, y - 26)}px;">Hover &amp; tilt Pencil 2 · ${deg}° · tilt ${tilt}%</div>`;
    }

    // 3. Progressive 3D Z-Depth Hover ("CSS X-Ray") — rock-steady rounded mm readout, no jitter!
    const hv = this.hoverState;
    if (hv.active && hv.target && hv.target.isConnected && this.activeTool === 'select') {
      const r = hv.target.getBoundingClientRect();
      const x = r.left - sr.left, y = r.top - sr.top, w = r.width, h = r.height;
      const zMm = `${this.displayMm}`;
      const cs = getComputedStyle(hv.target);

      // L1 (always on hover): hairline outline
      svgMarkup += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="#4C8EEF" stroke-width="1" stroke-dasharray="3 2" opacity="${(1 - hv.z * 0.45).toFixed(2)}" />`;

      // L2 (closer than 8mm): fade in padding & flex gap bands
      if (hv.z < 0.72) {
        const pt = (parseFloat(cs.paddingTop) || 0) * this.app.camera.scale;
        if (pt > 2) {
          svgMarkup += `<rect x="${x}" y="${y}" width="${w}" height="${pt}" fill="rgba(76,142,239,0.18)" stroke="rgba(76,142,239,0.55)" stroke-width="0.8" />`;
        }
        const gapVal = Math.round(parseFloat(cs.gap) || 0);
        if (gapVal > 0) {
          hudMarkup += `<div class="xray-pill blue" style="left:${x + w + 8}px;top:${y}px;">gap: ${gapVal}px · ${cs.flexDirection}</div>`;
        }
      }

      // L3 (close hover < 4.5mm): OKLCH token + Z-depth pill
      if (hv.z < 0.42) {
        const oklch = rgbToOklchLabel(cs.backgroundColor);
        hudMarkup += `<div class="xray-pill paper" style="left:${x}px;top:${Math.max(8, y - 24)}px;">z ${zMm}mm · ${oklch}</div>`;
      }
    }

    // 3. Live Pencil Ink / Agent Lasso Preview (Standalone Web fallback; Native Metal renders at 120Hz on iPadOS)
    if (this.strokePoints.length > 1) {
      const d = this.strokePoints.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
      const isAgent = this.activeTool === 'agent' || this.modifiers.agent;
      svgMarkup += `<path d="${d}" fill="${isAgent ? 'rgba(103,158,238,0.10)' : 'none'}" stroke="#4C8EEF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" ${isAgent ? 'stroke-dasharray="5 4"' : ''} />`;
    }

    svg.innerHTML = svgMarkup;
    hud.innerHTML = hudMarkup;
  }

  #hitNode(clientX, clientY) {
    const els = document.elementsFromPoint(clientX, clientY);
    return els.find((el) =>
      this.app.worldEl.contains(el) &&
      !el.classList.contains('ab-label') &&
      el.tagName !== 'CANVAS'
    ) || null;
  }
}
