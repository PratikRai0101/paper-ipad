/**
 * Apple Pencil 2 azimuth + tilt live shader and CSS scrubbing, including the
 * one-gesture-one-undo-step lifecycle for hover steering.
 */

/** @typedef {import('./types.js').ToolHost} ToolHost */
/** @typedef {import('./types.js').DomNode} DomNode */
/** @typedef {import('./types.js').ShaderStart} ShaderStart */

/**
 * Returns the shader canvas an element can steer, or null when it has none.
 * @param {Element | null | undefined} el
 * @returns {HTMLCanvasElement | null}
 */
export function steerableCanvas(el) {
  if (!el || !el.isConnected) return null;
  const domEl = /** @type {DomNode} */ (el);
  if (!domEl.dataset.shader) return null;
  return /** @type {HTMLCanvasElement | null} */ (domEl.querySelector(':scope > canvas.paper-gl-canvas'));
}

/**
 * Starts recording a hover steering gesture on a shader element.
 * @param {ToolHost} tools
 * @param {Element | null | undefined} el
 * @returns {void}
 */
export function beginSteering(tools, el) {
  if (!el || !steerableCanvas(el)) return;
  const domEl = /** @type {DomNode} */ (el);
  const chip = domEl.querySelector(':scope > span[data-shader-chip="true"]');
  tools._steering = {
    el: domEl,
    startedAt: performance.now(),
    start: { angle: domEl.dataset.shaderAngle, tilt: domEl.dataset.shaderTilt, chipText: chip?.textContent },
    latest: null
  };
}

/**
 * Writes angle/tilt into the DOM attributes and chip text.
 * @param {DomNode} el
 * @param {{ angle?: string | null, tilt?: string | null, chipText?: string | null }} options
 * @returns {void}
 */
function writeSteering(el, { angle, tilt, chipText }) {
  /** @param {string} key @param {string | null | undefined} value */
  const set = (key, value) => {
    if (value == null) delete el.dataset[key];
    else if (el.dataset[key] !== value) el.dataset[key] = value;
  };
  set('shaderAngle', angle);
  set('shaderTilt', tilt);
  const chip = el.querySelector(':scope > span[data-shader-chip="true"]');
  if (chip) chip.textContent = chipText ?? `${el.dataset.shader} · ${angle}° · tilt ${tilt}%`;
}

/**
 * Puts a shader element back to the state captured at gesture start.
 * @param {ToolHost} tools
 * @param {{ el: DomNode, start: ShaderStart }} state
 * @returns {void}
 */
function revertSteering(tools, { el, start }) {
  const canvas = steerableCanvas(el);
  if (!canvas) return;
  writeSteering(el, start);
  tools.app.shaderEngine.update(canvas, {
    angle: Number(start.angle ?? 132),
    tilt: Number(start.tilt ?? 58) / 100,
    instant: true
  });
}

/**
 * Maps azimuth and altitude into a shader's angle/tilt uniforms and DOM readouts.
 * @param {ToolHost} tools
 * @param {Element | null | undefined} targetEl
 * @param {number} azimuthDeg
 * @param {number} altitudeDeg
 * @param {boolean} [lightweight]
 * @returns {void}
 */
export function applyTiltAzimuthScrub(tools, targetEl, azimuthDeg, altitudeDeg, lightweight = false) {
  if (!targetEl) return;
  const el = /** @type {DomNode} */ (targetEl);
  let deg = ((azimuthDeg % 360) + 360) % 360;

  // Only snap to 45° notches when the user explicitly toggles Lock (Shift) — never stick during free rotation!
  if (tools.modifiers.shift) {
    const nearest45 = Math.round(deg / 45) * 45;
    deg = nearest45 % 360;
    const now = performance.now();
    if (tools.lastSnapAngle !== deg && (now - tools.lastAngleAudioTs) > 220) {
      tools.lastSnapAngle = deg;
      tools.lastAngleAudioTs = now;
      tools.emitAudio('angleLock');
    }
  } else {
    tools.lastSnapAngle = null;
  }

  // Map full Apple Pencil 2 altitude range (90° upright -> 0.04, 10° flat -> 1.0) with no early flat plateau
  const tiltNorm = Math.max(0.04, Math.min(1.0, (90 - altitudeDeg) / 80));
  const tiltPct = Math.round(tiltNorm * 100);

  const canvas = /** @type {HTMLCanvasElement | null} */ (el.querySelector(':scope > canvas.paper-gl-canvas'));
  if (canvas && el.dataset.shader) {
    // Feed WebGL2 uniforms immediately (zero DOM mutation!)
    tools.app.shaderEngine.update(canvas, { angle: deg, tilt: tiltNorm, instant: lightweight });

    if (lightweight) {
      // The DOM gets the final value once, when the gesture ends (or earlier if something serializes the canvas)
      const steering = tools._steering;
      if (steering && steering.el === el) steering.latest = { angle: String(Math.round(deg) % 360), tilt: String(tiltPct) };
      // Throttle non-essential DOM text/input readout updates to 5Hz (200ms) so WebKit never stalls painting mid-tilt!
      const now = performance.now();
      if (!tools._lastShaderHudTs || (now - tools._lastShaderHudTs) > 200) {
        tools._lastShaderHudTs = now;
        const chip = el.querySelector(':scope > span[data-shader-chip="true"]');
        if (chip) chip.textContent = `${el.dataset.shader} · ${Math.round(deg)}° · tilt ${tiltPct}%`;
        const hudPill = document.getElementById('shaderTiltHud');
        if (hudPill) hudPill.textContent = `Hover & tilt Pencil 2 · ${Math.round(deg)}° · tilt ${tiltPct}%`;
      }
    } else {
      writeSteering(el, { angle: String(Math.round(deg) % 360), tilt: String(tiltPct) });
      tools.app.syncInspectorValues();
    }
  }
}

/**
 * Writes the live angle/tilt into the DOM without ending the gesture, so a save mid-tilt stores what is on screen.
 * @param {ToolHost} tools
 * @returns {void}
 */
export function syncSteering(tools) {
  const s = tools._steering;
  if (s?.latest && steerableCanvas(s.el)) writeSteering(s.el, s.latest);
}

/**
 * Ends the hover steering gesture, saving the final value and recording one undo step.
 * @param {ToolHost} tools
 * @param {{ passingBy?: boolean }} [options]
 * @returns {void}
 */
export function finishSteering(tools, { passingBy = false } = {}) {
  const s = tools._steering;
  tools._steering = null;
  if (!s?.latest || !steerableCanvas(s.el)) return;
  if (passingBy && performance.now() - s.startedAt < 800) {
    revertSteering(tools, s);
    return;
  }
  if (s.latest.angle === s.start.angle && s.latest.tilt === s.start.tilt) {
    writeSteering(s.el, s.start);
    return;
  }
  writeSteering(s.el, s.start);
  tools.app.scene.snapshot();
  writeSteering(s.el, s.latest);
  tools.app.onSceneMutated();
}

/**
 * Undo/redo mid-gesture: settle it first, then ignore the still-hovering Pencil until it hovers afresh.
 * @param {ToolHost} tools
 * @param {{ discard?: boolean }} [options]
 * @returns {void}
 */
export function interruptSteering(tools, { discard = false } = {}) {
  const s = tools._steering;
  if (!s) return;
  if (discard) {
    tools._steering = null;
    if (s.latest && steerableCanvas(s.el)) revertSteering(tools, s);
  } else {
    tools.finishSteering();
  }
  tools._steeringBlocked = true;
}

/**
 * Drops the gesture without touching the canvas (it is about to be replaced by another project).
 * @param {ToolHost} tools
 * @returns {void}
 */
export function cancelSteering(tools) {
  tools._steering = null;
  tools._steeringBlocked = false;
}
