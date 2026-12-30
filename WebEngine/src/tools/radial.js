/**
 * Double-Tap Spring Radial Palette: a modal 6-slot ring with customizable slots
 * and a live SVG wedge that follows Pencil hover.
 */

/** @typedef {import('./types.js').ToolHost} ToolHost */

/** @type {{ id: string, label: string }[]} */
export const RADIAL_ACTIONS = [
  { id: 'select', label: 'Select' },
  { id: 'sketch', label: 'Sketch' },
  { id: 'pen', label: 'Pen' },
  { id: 'remix', label: 'Remix' },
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

/** @type {string[]} */
const DEFAULT_RADIAL_SLOTS = ['select', 'sketch', 'shader', 'undo', 'redo', 'agent'];

/**
 * Reads the user's saved 6-slot ring, falling back to the default layout.
 * @returns {string[]}
 */
export function loadRadialSlots() {
  try {
    const saved = JSON.parse(localStorage.getItem('paperpad.radialSlots') || 'null');
    const validIds = new Set(RADIAL_ACTIONS.map((a) => a.id));
    if (Array.isArray(saved) && saved.length === 6 && saved.every((id) => typeof id === 'string' && validIds.has(id))) {
      return /** @type {string[]} */ (saved);
    }
  } catch {}
  return [...DEFAULT_RADIAL_SLOTS];
}

/**
 * Persists a new 6-slot ring and redraws the radial items.
 * @param {ToolHost} tools
 * @param {string[]} slots
 * @returns {void}
 */
export function saveRadialSlots(tools, slots) {
  tools.radialSlots = [...slots];
  try { localStorage.setItem('paperpad.radialSlots', JSON.stringify(tools.radialSlots)); } catch {}
  tools.renderRadialItems();
}

/**
 * Restores the default 6-slot ring and redraws the editor.
 * @param {ToolHost} tools
 * @returns {void}
 */
export function resetRadialSlots(tools) {
  tools.saveRadialSlots(DEFAULT_RADIAL_SLOTS);
  tools.renderRadialEditor();
}

/**
 * Renders the radial palette's action buttons around the ring.
 * @param {ToolHost} tools
 * @returns {void}
 */
export function renderRadialItems(tools) {
  const layer = document.getElementById('radialItemsLayer');
  if (!layer) return;
  const n = tools.radialSlots.length;
  const radiusPct = 33.5;
  layer.innerHTML = tools.radialSlots.map((actionId, idx) => {
    const meta = RADIAL_ACTIONS.find((a) => a.id === actionId) || { id: actionId, label: actionId };
    const deg = -90 + (idx * 360) / n;
    const rad = (deg * Math.PI) / 180;
    const left = 50 + Math.cos(rad) * radiusPct;
    const top = 50 + Math.sin(rad) * radiusPct;
    const isAct = actionId === tools.activeTool;
    return `<button type="button" class="radial-item ${isAct ? 'active' : ''}" data-ridx="${idx}" data-rtool="${meta.id}" style="left:${left.toFixed(1)}%;top:${top.toFixed(1)}%;">${meta.label}</button>`;
  }).join('');
}

/**
 * Draws the highlighted wedge in the radial SVG dial.
 * @param {ToolHost} tools
 * @param {number} idx
 * @returns {void}
 */
function setRadialWedge(tools, idx) {
  const wedge = document.getElementById('radialWedge');
  const lbl = document.getElementById('radialLbl');
  const kicker = document.getElementById('radialKicker');
  if (!wedge) return;
  document.querySelectorAll('#radialItemsLayer .radial-item').forEach((btn, i) => {
    btn.classList.toggle('hovered', i === idx);
  });
  if (idx < 0 || idx >= tools.radialSlots.length) {
    wedge.setAttribute('d', '');
    if (kicker) kicker.textContent = '2× TAP';
    if (lbl) lbl.textContent = 'Edit';
    return;
  }
  const n = tools.radialSlots.length;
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
  const meta = RADIAL_ACTIONS.find((a) => a.id === tools.radialSlots[idx]);
  if (kicker) kicker.textContent = 'TAP · 2×';
  if (lbl) lbl.textContent = meta?.label || '';
}

/**
 * Sweeps the radial selection wedge based on the Pencil's position around the palette.
 * @param {ToolHost} tools
 * @param {number} clientX
 * @param {number} clientY
 * @returns {void}
 */
export function updateRadialHover(tools, clientX, clientY) {
  const pal = document.getElementById('radialPalette');
  if (!pal) return;
  const r = pal.getBoundingClientRect();
  const dx = clientX - (r.left + r.width / 2);
  const dy = clientY - (r.top + r.height / 2);
  const dist = Math.hypot(dx, dy);
  if (dist < 32 || dist > 112) {
    if (tools.hoveredRadialIdx !== -1) {
      tools.hoveredRadialIdx = -1;
      setRadialWedge(tools, -1);
    }
    return;
  }
  const n = tools.radialSlots.length;
  const deg = ((Math.atan2(dy, dx) * 180 / Math.PI) + 90 + 360) % 360;
  const idx = Math.floor(((deg + 180 / n) % 360) / (360 / n)) % n;
  if (idx !== tools.hoveredRadialIdx) {
    tools.hoveredRadialIdx = idx;
    setRadialWedge(tools, idx);
  }
}

/**
 * Runs the selected radial action, closing the palette first.
 * @param {ToolHost} tools
 * @param {string} actionId
 * @returns {void}
 */
export function executeRadialAction(tools, actionId) {
  tools.hideRadial();
  if (actionId === 'undo') {
    if (tools.app.scene.undo()) {
      tools.emitAudio('snap');
      tools.app.showToast('Undo');
    }
    return;
  }
  if (actionId === 'redo') {
    if (tools.app.scene.redo()) {
      tools.emitAudio('snap');
      tools.app.showToast('Redo');
    }
    return;
  }
  if (actionId === 'remix') {
    tools.app.remixSelection();
    return;
  }
  tools.setTool(actionId);
  tools.emitAudio('snap');
}

/**
 * Renders the six slot selectors in the radial customizer.
 * @param {ToolHost} tools
 * @returns {void}
 */
export function renderRadialEditor(tools) {
  const list = document.getElementById('radialSlotList');
  if (!list) return;
  const posNames = ['Top', 'Top Right', 'Bottom Right', 'Bottom', 'Bottom Left', 'Top Left'];
  list.innerHTML = tools.radialSlots.map((curId, idx) => `
      <label class="radial-slot-row">
        <span>${posNames[idx] || `Slot ${idx + 1}`}</span>
        <select data-slot-idx="${idx}">
          ${RADIAL_ACTIONS.map((a) => `<option value="${a.id}" ${a.id === curId ? 'selected' : ''}>${a.label}</option>`).join('')}
        </select>
      </label>
    `).join('');
}

/**
 * Switches the radial palette to its slot customizer.
 * @param {ToolHost} tools
 * @returns {void}
 */
export function openRadialEditor(tools) {
  document.getElementById('radialPalette')?.classList.add('hidden');
  document.getElementById('radialBackdrop')?.classList.remove('hidden');
  tools.renderRadialEditor();
  document.getElementById('radialEditor')?.classList.remove('hidden');
}

/**
 * Opens or closes the radial palette, or confirms the hovered wedge on a second double-tap.
 * @param {ToolHost} tools
 * @param {number} [clientX]
 * @param {number} [clientY]
 * @returns {void}
 */
export function toggleRadial(tools, clientX, clientY) {
  const pal = document.getElementById('radialPalette');
  const backdrop = document.getElementById('radialBackdrop');
  const editor = document.getElementById('radialEditor');
  if (!pal) return;
  if (!pal.classList.contains('hidden')) {
    // Mid-air Pencil 2 double-tap confirm: if hovering a wedge, select it without touching glass!
    if (clientX != null && clientY != null) updateRadialHover(tools, clientX, clientY);
    if (tools.hoveredRadialIdx >= 0 && tools.radialSlots[tools.hoveredRadialIdx]) {
      tools.executeRadialAction(tools.radialSlots[tools.hoveredRadialIdx]);
    } else {
      tools.hideRadial();
    }
    return;
  }
  if (editor && !editor.classList.contains('hidden')) {
    tools.hideRadial();
    return;
  }
  tools.closeDrillModal();
  tools.renderRadialItems();
  tools.hoveredRadialIdx = -1;
  setRadialWedge(tools, -1);

  // Clear any active canvas hover X-Ray immediately
  tools._clearHoverXRay();

  const sr = tools.app.stageEl.getBoundingClientRect();
  const x = Math.min(sr.width - 114, Math.max(114, (clientX || sr.left + sr.width / 2) - sr.left));
  const y = Math.min(sr.height - 114, Math.max(114, (clientY || sr.top + sr.height / 2) - sr.top));
  pal.style.left = `${x}px`;
  pal.style.top = `${y}px`;
  backdrop?.classList.remove('hidden');
  pal.classList.remove('hidden');
  tools.emitAudio('radialTick');
  tools.app.syncNativeExclusions?.();
}

/**
 * Hides the radial palette, its customizer, and backdrop.
 * @param {ToolHost} tools
 * @returns {void}
 */
export function hideRadial(tools) {
  document.getElementById('radialPalette')?.classList.add('hidden');
  document.getElementById('radialEditor')?.classList.add('hidden');
  document.getElementById('radialBackdrop')?.classList.add('hidden');
  tools.hoveredRadialIdx = -1;
  tools.app.syncNativeExclusions?.();
}
