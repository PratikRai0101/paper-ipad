/**
 * Canvas overlay renderer: selection chrome, smart snap guides, marquee/draft
 * boxes, 3D Z-Depth X-Ray, shader readout, live ink strokes, and pen handles.
 */

import { rgbToOklchLabel, roundedOr } from '../codegen.js';
import { createAnchor, pointsToSvgPath } from '../vector-pen.js';
import { mapPoints } from './vector-geometry.js';
import { penTarget } from './pen.js';

/** @typedef {import('./types.js').ToolHost} ToolHost */
/** @typedef {import('./types.js').PenPoint} PenPoint */

/**
 * Artboards and boxes that hold other layers can be remixed. Text, drawings and shader surfaces on their own can't.
 * @param {Element | null | undefined} el
 * @returns {boolean}
 */
export const canRemix = (el) => {
  if (!el) return false;
  return el.classList.contains('paper-artboard')
    || (/^(DIV|SECTION|ARTICLE|MAIN|HEADER|FOOTER|NAV|ASIDE|FORM|UL|OL)$/.test(el.tagName) && Boolean(el.children.length));
};

/**
 * Renders selection handles, 3D Z-Depth X-Ray guides, and live ink strokes.
 * @param {ToolHost} tools
 * @returns {void}
 */
export function renderOverlay(tools) {
  const svg = document.getElementById('overlaySvg');
  const hud = document.getElementById('overlayHud');
  if (!svg || !hud) return;
  const sr = tools.app.stageEl.getBoundingClientRect();
  svg.setAttribute('viewBox', `0 0 ${Math.max(1, sr.width)} ${Math.max(1, sr.height)}`);

  let svgMarkup = '';
  let hudMarkup = '';

  // 1. Selected Element Bounds (Paper Blue or Component Magenta)
  const sel = tools.app.scene.selectedEl;
  if (sel && sel.isConnected && tools.activeTool !== 'pen') { // Its handles would sit on top of the anchors
    const r = sel.getBoundingClientRect();
    const x = r.left - sr.left, y = r.top - sr.top, w = r.width, h = r.height;
    const isComp = sel.dataset.component === 'true';
    const isTextNode = /^(H1|H2|H3|P|SPAN|STRONG|BUTTON)$/.test(sel.tagName) && !sel.classList.contains('paper-artboard');
    const isChildLayer = !sel.classList.contains('paper-artboard');
    const moveGrip = isChildLayer ? `<button class="sel-act-btn primary" data-sel-act="move" title="Drag to Move Layer">Move</button>` : '';
    const editBtn = isTextNode ? `<button class="sel-act-btn primary" data-sel-act="edit" title="Edit Text">Edit</button>` : '';
    const dimTxt = `${Math.round(w / tools.app.camera.scale)} × ${sel.style.height ? Math.round(h / tools.app.camera.scale) : `Fit ${Math.round(h / tools.app.camera.scale)}`}`;
    hudMarkup += `
        <div class="sel-outline ${isComp ? 'component' : ''}" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px;">
          <div class="sel-action-bar" id="selectionBar">
            ${moveGrip}
            ${editBtn}
            <button class="sel-act-btn" data-sel-act="up" title="Move Up / Earlier">↑</button>
            <button class="sel-act-btn" data-sel-act="down" title="Move Down / Later">↓</button>
            <button class="sel-act-btn" data-sel-act="dup" title="Duplicate">Dup</button>
            ${canRemix(sel) ? '<button class="sel-act-btn" id="btnSelRemix" data-sel-act="remix" title="Make 3 variations">Remix</button>' : ''}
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
  for (const g of tools.snapGuides) {
    if (g.axis === 'x') {
      const sx = g.pos * tools.app.camera.scale + tools.app.camera.tx;
      svgMarkup += `<line x1="${sx}" y1="0" x2="${sx}" y2="${sr.height}" stroke="#E052B4" stroke-width="1" stroke-dasharray="4 3" />`;
    } else {
      const sy = g.pos * tools.app.camera.scale + tools.app.camera.ty;
      svgMarkup += `<line x1="0" y1="${sy}" x2="${sr.width}" y2="${sy}" stroke="#E052B4" stroke-width="1" stroke-dasharray="4 3" />`;
    }
  }

  // 1b. Live Artboard / Frame creation marquee draft box
  if (tools.draftRect) {
    const { x, y, w, h } = tools.draftRect;
    svgMarkup += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="rgba(103,158,238,0.10)" stroke="#4C8EEF" stroke-width="1.5" stroke-dasharray="4 3" rx="6" />`;
    hudMarkup += `<div class="xray-pill blue" style="left:${x + w / 2 - 34}px;top:${y + h + 8}px;">${Math.round(w / tools.app.camera.scale)} × ${Math.round(h / tools.app.camera.scale)}</div>`;
  }

  // 1c. Rubber-band Marquee Selection Box + Multi-Selected Artboard Outlines
  if (tools.marqueeRect) {
    const { x, y, w, h } = tools.marqueeRect;
    svgMarkup += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="rgba(76,142,239,0.12)" stroke="#4C8EEF" stroke-width="1.25" rx="4" />`;
  }
  if (tools.multiSelected.length > 1) {
    for (const el of tools.multiSelected) {
      if (!el.isConnected) continue;
      const r = el.getBoundingClientRect();
      svgMarkup += `<rect x="${r.left - sr.left}" y="${r.top - sr.top}" width="${r.width}" height="${r.height}" fill="rgba(76,142,239,0.06)" stroke="#4C8EEF" stroke-width="1.5" stroke-dasharray="5 3" rx="8" />`;
    }
  }

  // 2. Shader Tilt/Azimuth Live Feedback Pill (when Shader tool active — coerced to safe integers)
  if (tools.activeTool === 'shader' && sel && sel.dataset.shader) {
    const r = sel.getBoundingClientRect();
    const x = r.left - sr.left, y = r.top - sr.top;
    const deg = roundedOr(sel.dataset.shaderAngle, 132);
    const tilt = roundedOr(sel.dataset.shaderTilt, 58);
    hudMarkup += `<div class="xray-pill blue" id="shaderTiltHud" style="left:${x}px;top:${Math.max(8, y - 26)}px;">Hover &amp; tilt Pencil 2 · ${deg}° · tilt ${tilt}%</div>`;
  }

  // 3. Progressive 3D Z-Depth Hover ("CSS X-Ray") — rock-steady rounded mm readout, no jitter!
  const hv = tools.hoverState;
  const hoverTarget = hv.target;
  if (hv.active && hoverTarget && hoverTarget.isConnected && tools.activeTool === 'select') {
    const r = hoverTarget.getBoundingClientRect();
    const x = r.left - sr.left, y = r.top - sr.top, w = r.width, h = r.height;
    const zMm = `${tools.displayMm}`;
    const cs = getComputedStyle(hoverTarget);

    // L1 (always on hover): hairline outline
    svgMarkup += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="#4C8EEF" stroke-width="1" stroke-dasharray="3 2" opacity="${(1 - hv.z * 0.45).toFixed(2)}" />`;

    // L2 (closer than 8mm): fade in padding & flex gap bands
    if (hv.z < 0.72) {
      const pt = (parseFloat(cs.paddingTop) || 0) * tools.app.camera.scale;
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
  if (tools.strokePoints.length > 1) {
    const d = tools.strokePoints.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
    const isAgent = tools.activeTool === 'agent' || tools.modifiers.agent;
    svgMarkup += `<path d="${d}" fill="${isAgent ? 'rgba(103,158,238,0.10)' : 'none'}" stroke="#4C8EEF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" ${isAgent ? 'stroke-dasharray="5 4"' : ''} />`;
  }

  svgMarkup += tools._penOverlay(sr);

  svg.innerHTML = svgMarkup;
  hud.innerHTML = hudMarkup;
  tools._syncPenBar();
}

/**
 * Builds the SVG markup for the pen path, handles, anchors, and next-segment preview.
 * @param {ToolHost} tools
 * @param {DOMRect} sr
 * @returns {string}
 */
export function penOverlay(tools, sr) {
  if (!tools.pen) return '';
  /** @type {PenPoint[]} */
  let points;
  if (tools.pen.mode === 'draw') {
    const { tx, ty, scale } = tools.app.camera;
    points = mapPoints(tools.pen.points, new DOMMatrix([scale, 0, 0, scale, tx, ty]));
  } else {
    const target = penTarget(tools);
    if (!target) return '';
    const { pen } = tools;
    if (!pen) return '';
    points = mapPoints(pen.points, new DOMMatrix().translate(-sr.left, -sr.top).multiply(target.matrix));
  }
  const pen = tools.pen;
  if (!pen) return '';
  /** @param {number} v @returns {string} */
  const n = (v) => v.toFixed(1);
  let out = `<path class="pen-line" d="${pointsToSvgPath(points, { closed: Boolean(pen.closed) })}" />`;
  const last = points.at(-1);
  if (pen.mode === 'draw' && pen.cursor && !pen.drag && last) {
    const { tx, ty, scale } = tools.app.camera;
    const next = createAnchor(pen.cursor.x * scale + tx, pen.cursor.y * scale + ty);
    out += `<path class="pen-line pen-next" d="${pointsToSvgPath([last, next])}" />`;
  }
  const handles = points.map((p, i) => {
    /** @type {Array<{ which: 'in' | 'out', x: number, y: number }>} */
    const arms = [
      { which: 'in', x: p.inX, y: p.inY },
      { which: 'out', x: p.outX, y: p.outY }
    ];
    return arms
      .filter(({ x, y }) => Math.hypot(x - p.x, y - p.y) > 0.5)
      .map(({ which, x, y }) => `<line class="pen-arm" x1="${n(p.x)}" y1="${n(p.y)}" x2="${n(x)}" y2="${n(y)}" /><circle class="pen-handle" data-pen-handle="${i}-${which}" cx="${n(x)}" cy="${n(y)}" r="4" />`)
      .join('');
  }).join('');
  const active = pen.mode === 'draw' ? points.length - 1 : pen.selected;
  return out + handles + points.map((p, i) => `<rect class="pen-anchor${i === active ? ' active' : ''}" data-pen-anchor="${i}" x="${n(p.x - 4)}" y="${n(p.y - 4)}" width="8" height="8" rx="1" />`).join('');
}

/**
 * Shows or hides the bottom pen bar according to the current pen mode.
 * @param {ToolHost} tools
 * @returns {void}
 */
export function syncPenBar(tools) {
  const bar = document.getElementById('penBar');
  const mode = tools.pen?.mode || '';
  if (!bar || bar.dataset.mode === mode) return;
  bar.dataset.mode = mode;
  bar.classList.toggle('hidden', !mode);
  const lbl = document.getElementById('penBarLbl');
  if (lbl) lbl.textContent = mode === 'edit' ? 'Drag points or handles, tap the line to add one' : 'Tap to add points, drag to curve';
  document.getElementById('btnPenCancel')?.classList.toggle('hidden', mode === 'edit');
  tools.app.syncNativeExclusions();
}
