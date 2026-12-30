/**
 * Apple Pencil 2 hover: progressive 3D Z-Depth X-Ray, M2 Pencil tooltips,
 * live shader tilt/azimuth steering, and particle pointer hand-off.
 */

/** @typedef {import('./types.js').ToolHost} ToolHost */

/**
 * Clears the canvas hover X-Ray and redraws the overlay if it was showing.
 * @param {ToolHost} tools
 * @returns {void}
 */
export function clearHoverXRay(tools) {
  if (!tools.hoverState.active) return;
  tools.hoverState.active = false;
  tools.hoverState.target = null;
  tools._lastHoverRenderKey = '';
  tools.renderOverlay();
}

/**
 * Whether the pointer is over app chrome/controls instead of the canvas world.
 * @param {ToolHost} tools
 * @param {number} clientX
 * @param {number} clientY
 * @returns {boolean}
 */
function isOverControl(tools, clientX, clientY) {
  const top = document.elementFromPoint(clientX, clientY);
  if (!top) return false;
  return !tools.app.worldEl.contains(top)
    && Boolean(top.closest('button, a, input, select, textarea, [role="button"], .thumb-rail, .canvas-top-pills'));
}

/**
 * Progressive 3D Z-Depth hover ("CSS X-Ray") plus M2 Pencil tooltips and shader steering.
 * @param {ToolHost} tools
 * @param {number} clientX
 * @param {number} clientY
 * @param {number} zOffset
 * @param {number} altitudeDeg
 * @param {number} azimuthDeg
 * @param {string} [phase]
 * @returns {void}
 */
export function handleHover(tools, clientX, clientY, zOffset, altitudeDeg, azimuthDeg, phase = 'moved') {
  const tipEl = document.getElementById('pencilTooltip');
  if (phase === 'ended') {
    tools.updateParticlePointer();
    const wasActive = tools.hoverState.active;
    tools.hoverState.active = false;
    tools.hoverState.target = null;
    tools._lastHoverRenderKey = '';
    tools._lastHoverTarget = null;
    tools.finishSteering({ passingBy: isOverControl(tools, clientX, clientY) });
    tools._steeringBlocked = false;
    tipEl?.classList.remove('visible');
    if (wasActive) tools.renderOverlay();
    return;
  }

  // Fast, responsive EMA + deadband hysteresis so mm readout is snappy yet never jitters
  tools.smoothZ = phase === 'began' ? zOffset : (tools.smoothZ * 0.55 + zOffset * 0.45);
  const rawMm = tools.smoothZ * 12;
  if (Math.abs(rawMm - tools.displayMm) >= 0.6) {
    tools.displayMm = Math.max(0, Math.min(12, Math.round(rawMm)));
  }

  // Only update live M2 Pencil sensor readout DOM when the Tactile popover is actually open!
  const feedbackPop = document.getElementById('feedbackPopover');
  if (feedbackPop && !feedbackPop.classList.contains('hidden')) {
    const sensorEl = document.getElementById('pencilSensorLive');
    if (sensorEl) {
      sensorEl.textContent = `z ${tools.displayMm}mm · tilt ${Math.round(altitudeDeg)}° · az ${Math.round(((azimuthDeg % 360) + 360) % 360)}°`;
    }
  }

  // Check if the Radial Tool Wheel (or its customizer) is open!
  // When open: NEVER hover canvas or shaders behind it; ONLY sweep the wheel's blue wedge!
  const radialPal = document.getElementById('radialPalette');
  const radialEd = document.getElementById('radialEditor');
  if ((radialPal && !radialPal.classList.contains('hidden')) || (radialEd && !radialEd.classList.contains('hidden'))) {
    tools.updateParticlePointer();
    tipEl?.classList.remove('visible');
    tools._clearHoverXRay();
    if (radialPal && !radialPal.classList.contains('hidden')) {
      tools._updateRadialHover(clientX, clientY);
    }
    return;
  }

  // Check if the Layer Stack / Force-to-Drill modal is currently open!
  // When open: NEVER hover canvas elements underneath; ONLY highlight rows inside #drillPopover!
  const drillPop = document.getElementById('drillPopover');
  if (drillPop && !drillPop.classList.contains('hidden')) {
    tools.updateParticlePointer();
    tipEl?.classList.remove('visible');
    tools._clearHoverXRay();
    const hoveredEl = document.elementFromPoint(clientX, clientY);
    const hoveredRow = hoveredEl?.closest?.('#drillPopover .drill-row');
    drillPop.querySelectorAll('.drill-row').forEach((row) => {
      row.classList.toggle('hovered', row === hoveredRow);
    });
    return;
  }

  // FAST PATH: When Shader tool is active & Pencil is inside the canvas, bypass ALL DOM layout reads
  // (cached stage bounds + zero elementFromPoint!) and feed WebGL2 uniforms directly!
  if (tools.activeTool === 'shader') {
    const nowMs = performance.now();
    if (!tools._cachedStageRect || (nowMs - (tools._stageRectTs || 0)) > 600 || phase === 'began') {
      tools._cachedStageRect = tools.app.stageEl.getBoundingClientRect();
      tools._stageRectTs = nowMs;
    }
    const sr = /** @type {DOMRect} */ (tools._cachedStageRect);
    const insideCanvas = clientX >= sr.left && clientX <= sr.right && clientY >= sr.top && clientY <= sr.bottom;
    if (insideCanvas) {
      if (tipEl && tipEl.classList.contains('visible')) tipEl.classList.remove('visible');
      if (phase === 'began') tools._steeringBlocked = false;
      if (tools._steeringBlocked) {
        tools.updateParticlePointer();
        return;
      }
      if (phase === 'began' || !tools._steerableCanvas(tools._steering?.el)) {
        tools.finishSteering();
        // A hover that starts on a floating button is about to tap it, not to steer the shader underneath
        if (isOverControl(tools, clientX, clientY)) {
          tools._steeringBlocked = phase === 'began';
          tools.updateParticlePointer();
          return;
        }
        const hitSh = tools._hitNode(clientX, clientY)?.closest('[data-shader]');
        tools._beginSteering(hitSh
          || tools.app.scene.selectedEl?.closest('[data-shader]')
          || tools.app.worldEl.querySelector('[data-shader]'));
      }
      if (tools._steering) {
        tools.hoverState = {
          x: clientX, y: clientY, z: tools.smoothZ,
          alt: altitudeDeg, az: azimuthDeg,
          active: true, target: tools._steering.el
        };
        tools.applyTiltAzimuthScrub(tools._steering.el, azimuthDeg, altitudeDeg, true);
      }
      tools.updateParticlePointer(clientX, clientY, tools._steering?.el);
      return;
    }
    tools.finishSteering({ passingBy: true });
    tools._steeringBlocked = false;
  }

  // Check for any UI icon button with [data-tip] under the hovered Apple Pencil 2 nib
  // Uses compositor-only opacity (.visible) — never display:none — so iPadOS WebKit never swallows taps!
  const topEl = document.elementFromPoint(clientX, clientY);
  tools.updateParticlePointer(clientX, clientY, topEl);
  const tipTarget = topEl?.closest?.('[data-tip]');
  if (tipTarget && tipEl) {
    const r = tipTarget.getBoundingClientRect();
    const tipText = /** @type {HTMLElement} */ (tipTarget).dataset.tip;
    tipEl.textContent = tipText ?? '';
    const placeRight = r.left < window.innerWidth - 240;
    tipEl.style.left = placeRight ? `${Math.round(r.right + 10)}px` : `${Math.round(Math.max(12, r.left - (tipEl.offsetWidth || 120) - 10))}px`;
    tipEl.style.top = `${Math.round(r.top + r.height / 2)}px`;
    tipEl.classList.add('visible');
    tools._clearHoverXRay();
    return;
  } else if (tipEl) {
    tipEl.classList.remove('visible');
  }

  const hit = tools._hitNode(clientX, clientY);
  tools.hoverState = {
    x: clientX,
    y: clientY,
    z: tools.smoothZ,
    alt: altitudeDeg,
    az: azimuthDeg,
    active: true,
    target: hit
  };

  // Only re-render X-Ray overlay when hovered element identity, displayMm, or Z-tier actually changes
  const tier = tools.smoothZ < 0.42 ? 3 : (tools.smoothZ < 0.72 ? 2 : 1);
  const hoverKey = `${hit?.dataset?.nodeId || ''}|${tools.displayMm}|${tier}`;
  if (hoverKey !== tools._lastHoverRenderKey || hit !== tools._lastHoverTarget) {
    tools._lastHoverRenderKey = hoverKey;
    tools._lastHoverTarget = hit;
    tools.renderOverlay();
  }
}

/**
 * Lets the particle shader under the pointer follow it, and lets go of the last one. Without arguments, only lets go.
 * @param {ToolHost} tools
 * @param {number} [clientX]
 * @param {number} [clientY]
 * @param {Element | null} [overEl]
 * @returns {void}
 */
export function updateParticlePointer(tools, clientX, clientY, overEl = null) {
  const shaderEl = overEl?.closest?.('[data-shader="particle-system"]');
  const canvas = /** @type {HTMLCanvasElement | null} */ (shaderEl?.querySelector(':scope > canvas.paper-gl-canvas') || null);
  if (tools._particleCanvas && tools._particleCanvas !== canvas) {
    tools.app.shaderEngine.setPointer(tools._particleCanvas, 0.5, 0.5, 0);
  }
  tools._particleCanvas = canvas;
  if (!canvas) return;
  const r = canvas.getBoundingClientRect();
  // From the top left: the engine flips y for WebGL itself
  tools.app.shaderEngine.setPointer(
    canvas,
    ((clientX ?? 0) - r.left) / Math.max(1, r.width),
    ((clientY ?? 0) - r.top) / Math.max(1, r.height),
    1
  );
}
