/**
 * Sketch-to-Real-DOM stroke pipeline: recognizes slashes, squiggles, circles,
 * pills, cards and artboards from raw ink and turns them into real CSS layers.
 */

import { nextId } from '../scene.js';

/** @typedef {import('./types.js').ToolHost} ToolHost */
/** @typedef {import('./types.js').StrokePoint} StrokePoint */

/**
 * Starts collecting a sketch/agent ink stroke in stage coordinates.
 * @param {ToolHost} tools
 * @param {number} clientX
 * @param {number} clientY
 * @returns {void}
 */
export function beginStroke(tools, clientX, clientY) {
  tools.isDrawing = true;
  const sr = tools.app.stageEl.getBoundingClientRect();
  tools.strokePoints = [{ x: clientX - sr.left, y: clientY - sr.top, cx: clientX, cy: clientY }];
  tools.renderOverlay();
}

/**
 * Appends a point to the active sketch/agent ink stroke.
 * @param {ToolHost} tools
 * @param {number} clientX
 * @param {number} clientY
 * @returns {void}
 */
export function appendStroke(tools, clientX, clientY) {
  if (!tools.isDrawing) return;
  const sr = tools.app.stageEl.getBoundingClientRect();
  tools.strokePoints.push({ x: clientX - sr.left, y: clientY - sr.top, cx: clientX, cy: clientY });
  tools.renderOverlay();
}

/**
 * Finishes the active ink stroke and dispatches it to sketch or agent handling.
 * @param {ToolHost} tools
 * @returns {void}
 */
export function endStroke(tools) {
  if (!tools.isDrawing) return;
  tools.isDrawing = false;
  const pts = tools.strokePoints;
  tools.strokePoints = [];
  tools.renderOverlay();
  if (pts.length < 4) return;

  if (tools.activeTool === 'agent' || tools.modifiers.agent) {
    tools._finishAgentLasso(pts);
  } else if (tools.activeTool === 'sketch') {
    finishSketchToDom(tools, pts);
  }
}

/**
 * Commits a flat coordinate list delivered by the native Metal stroke host.
 * @param {ToolHost} tools
 * @param {number[] | null | undefined} flatCoords
 * @param {string} [toolOverride]
 * @returns {void}
 */
export function commitNativeStroke(tools, flatCoords, toolOverride) {
  if (!flatCoords || flatCoords.length < 8) return;
  const prev = tools.activeTool;
  if (toolOverride) tools.activeTool = toolOverride;
  const sr = tools.app.stageEl.getBoundingClientRect();
  /** @type {StrokePoint[]} */
  const pts = [];
  for (let i = 0; i < flatCoords.length; i += 2) {
    pts.push({ x: flatCoords[i] - sr.left, y: flatCoords[i + 1] - sr.top, cx: flatCoords[i], cy: flatCoords[i + 1] });
  }
  if (tools.activeTool === 'agent' || tools.modifiers.agent) tools._finishAgentLasso(pts);
  else finishSketchToDom(tools, pts);
  tools.activeTool = prev;
}

/**
 * Classifies a finished ink stroke and mutates the scene with the matching real DOM layer.
 * @param {ToolHost} tools
 * @param {StrokePoint[]} pts
 * @returns {void}
 */
function finishSketchToDom(tools, pts) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let pathLen = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
    if (i > 0) pathLen += Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y);
  }
  const w = maxX - minX, h = maxY - minY;
  const sr = tools.app.stageEl.getBoundingClientRect();
  const midClientX = sr.left + (minX + maxX) / 2;
  const midClientY = sr.top + (minY + maxY) / 2;

  // Ignore accidental taps / tiny jitters (<34px stroke or <24px span) — select the tapped node instead!
  if (pathLen < 34 || Math.max(w, h) < 24) {
    const tapped = tools._hitNode(midClientX, midClientY);
    if (tapped) tools.app.scene.select(tapped);
    return;
  }

  const hitEl = tools._hitNode(midClientX, midClientY);
  const existing = /** @type {HTMLElement | null} */ (hitEl?.closest('.paper-artboard'));
  // If drawing inside a Flex Column / Row cell, nest directly into that cell!
  const dropTarget = hitEl?.closest('[data-label^="Col "], [data-label^="Row "], [data-grid-cell]') || existing;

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
    const crossed = crossedSplit(tools, existing, isVerticalSlash, { minX, minY, maxX, maxY });
    if (crossed) {
      growGrid(tools, crossed, isVerticalSlash);
      return;
    }
    tools.app.scene.snapshot();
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
      tools.app.scene.select(existingSplit);
      tools.app.showToast(`Sketch → ${nextNum}-${isVerticalSlash ? 'Col' : 'Row'} Flex`);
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
      tools.app.scene.select(splitWrap);
      tools.app.showToast(`Sketch → 2-${isVerticalSlash ? 'Col' : 'Row'} Flex`);
    }
    tools.emitAudio('commit');
    return;
  }

  // 2. WAVY HORIZONTAL SQUIGGLE inside an artboard -> Real Text Block!
  if (dropTarget && !isClosed && !isStraightLine && w >= 46 && h < 72 && yFlips >= 2) {
    tools.app.scene.snapshot();
    const p = document.createElement('p');
    p.dataset.nodeId = nextId('txt');
    p.dataset.label = 'Sketched Text';
    p.style.cssText = 'font-size:12.5px;line-height:1.45;color:#444;';
    p.textContent = 'Double-tap to edit this sketched text block.';
    dropTarget.appendChild(p);
    tools.app.scene.select(p);
    tools.app.showToast('Sketch → Text');
    tools.emitAudio('commit');
    return;
  }

  // 3. CLOSED CIRCLE / ELLIPSE (low corner energy + low radial variance + ~360° wrap) -> Circle / Avatar!
  // Works reliably inside any artboard/column OR on empty canvas!
  const isCircle = isClosed && aspect >= 0.62 && aspect <= 1.60 && absTurnDeg >= 245 && stdR < 0.22 && cornerRatio < 0.14;
  if (isCircle) {
    tools.app.scene.snapshot();
    const size = Math.max(36, Math.min(240, Math.round((w + h) / (2 * tools.app.camera.scale))));
    if (dropTarget) {
      const av = document.createElement('div');
      av.dataset.nodeId = nextId('circle');
      av.dataset.label = 'Circle';
      av.style.cssText = `width:${size}px;height:${size}px;flex-shrink:0;border-radius:999px;background:#81ACEC;color:#FFFFFF;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:${Math.round(size * 0.34)}px;`;
      av.textContent = 'P';
      dropTarget.appendChild(av);
      tools.app.scene.select(av);
    } else {
      const cam = tools.app.camera;
      const wx = Math.round((minX - cam.tx) / cam.scale);
      const wy = Math.round((minY - cam.ty) / cam.scale);
      const ab = document.createElement('article');
      ab.className = 'paper-artboard';
      ab.dataset.nodeId = nextId('circle-ab');
      ab.dataset.label = 'Circle';
      ab.style.cssText = `left:${wx}px;top:${wy}px;width:${size}px;height:${size}px;border-radius:999px;background:#81ACEC;color:#FFFFFF;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:${Math.round(size * 0.3)}px;`;
      ab.innerHTML = `<div class="ab-label">Circle</div><span>P</span>`;
      tools.app.worldEl.appendChild(ab);
      tools.app.scene.select(ab);
    }
    tools.app.showToast('Sketch → Circle');
    tools.emitAudio('commit');
    return;
  }

  // 4. CLOSED HORIZONTAL PILL inside an artboard -> Crisp Button!
  const isClosedPill = Boolean(dropTarget) && isClosed && h <= 82 && aspect >= 1.85 && w < 290;
  if (isClosedPill && dropTarget) {
    tools.app.scene.snapshot();
    const btn = document.createElement('button');
    btn.dataset.nodeId = nextId('btn');
    btn.dataset.label = 'Sketched Button';
    btn.style.cssText = 'align-self:flex-start;border:none;padding:8px 16px;border-radius:999px;background:#1C1C1A;color:#F4F3EE;font-size:11.5px;font-weight:600;cursor:pointer;';
    btn.textContent = 'Continue →';
    dropTarget.appendChild(btn);
    tools.app.scene.select(btn);
    tools.app.showToast('Sketch → Button');
    tools.emitAudio('commit');
    return;
  }

  // 5. RECTANGLE / BOX drawn INSIDE an existing artboard -> Nested Flex Card!
  if (dropTarget && w > 52 && h > 40 && w < (existing?.getBoundingClientRect().width || 9999) * 0.92) {
    tools.app.scene.snapshot();
    const card = document.createElement('div');
    card.dataset.nodeId = nextId('card');
    card.dataset.label = 'Nested Flex Card';
    card.style.cssText = 'width:100%;display:flex;flex-direction:column;gap:6px;padding:12px;border-radius:10px;background:#F5F5F2;border:1px solid #E3E3E0;';
    card.innerHTML = `<strong data-node-id="${nextId('h')}" data-label="Title" style="font-size:13px;color:#181818;">Nested Card</strong><span data-node-id="${nextId('s')}" data-label="Caption" style="font-size:11px;color:#666;">Auto-nested Flexbox child.</span>`;
    dropTarget.appendChild(card);
    tools.app.scene.select(card);
    tools.app.showToast('Sketch → Flex Card');
    tools.emitAudio('commit');
    return;
  }

  // 6. RECTANGLE / BOX on empty canvas -> Crisp Real CSS Flexbox Artboard!
  const cam = tools.app.camera;
  const wx = Math.round((minX - cam.tx) / cam.scale);
  const wy = Math.round((minY - cam.ty) / cam.scale);
  const ww = Math.max(160, Math.round(w / cam.scale));
  const wh = Math.max(110, Math.round(h / cam.scale));

  tools.app.scene.snapshot();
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
  tools.app.worldEl.appendChild(ab);
  tools.app.scene.select(ab);
  tools.app.showToast('Sketch → Artboard');
  tools.emitAudio('commit');
}

/**
 * The split a slash cuts across: one that runs the other way, or a grid, which can grow either way.
 * @param {ToolHost} tools
 * @param {HTMLElement} artboard
 * @param {boolean} isVertical
 * @param {{ minX: number, minY: number, maxX: number, maxY: number }} bounds
 * @returns {HTMLElement | null}
 */
function crossedSplit(tools, artboard, isVertical, { minX, minY, maxX, maxY }) {
  const sr = tools.app.stageEl.getBoundingClientRect();
  const dirs = [isVertical ? 'column' : 'row', 'grid'];
  const wraps = /** @type {HTMLElement[]} */ ([...artboard.querySelectorAll(':scope > [data-split-dir]')]);
  return wraps.find((wrap) => {
    const splitDir = wrap.dataset.splitDir;
    if (!splitDir || !dirs.includes(splitDir) || !wrap.children.length) return false;
    const r = wrap.getBoundingClientRect();
    return maxX >= r.left - sr.left && minX <= r.right - sr.left && maxY >= r.top - sr.top && minY <= r.bottom - sr.top;
  }) || null;
}

/**
 * Adds a column (vertical slash) or a row to a split, turning a one-way split into a grid. Existing cells keep their content.
 * @param {ToolHost} tools
 * @param {HTMLElement} wrap
 * @param {boolean} isVertical
 * @returns {void}
 */
function growGrid(tools, wrap, isVertical) {
  const cells = /** @type {HTMLElement[]} */ ([...wrap.children]);
  const was = wrap.dataset.splitDir;
  /**
   * @param {'gridTemplateColumns' | 'gridTemplateRows'} prop
   * @returns {number}
   */
  const count = (prop) => Number(wrap.style[prop].match(/^repeat\((\d+)/)?.[1]) || 1;
  let cols = was === 'grid' ? count('gridTemplateColumns') : was === 'row' ? cells.length : 1;
  let rows = was === 'grid' ? Math.max(count('gridTemplateRows'), Math.ceil(cells.length / cols)) : was === 'row' ? 1 : cells.length;
  if ((isVertical ? cols : rows) >= 4) {
    tools.app.showToast(`A sketched grid stops at 4 ${isVertical ? 'columns' : 'rows'}`);
    return;
  }
  tools.app.scene.snapshot();
  /** @returns {HTMLDivElement} */
  const makeCell = () => {
    const cell = document.createElement('div');
    cell.dataset.nodeId = nextId('cell');
    cell.style.cssText = cells[0].style.cssText;
    return cell;
  };
  if (isVertical) {
    for (let r = 0; r < rows; r += 1) {
      const next = cells[(r + 1) * cols];
      if (next) next.before(makeCell()); else wrap.append(makeCell());
    }
    cols += 1;
  } else {
    for (let c = 0; c < cols; c += 1) wrap.append(makeCell());
    rows += 1;
  }
  Object.assign(wrap.style, {
    display: 'grid', flexDirection: '', alignItems: 'stretch',
    gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
    gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`
  });
  wrap.dataset.splitDir = 'grid';
  wrap.dataset.label = 'Grid';
  /** @type {HTMLElement[]} */ ([...wrap.children]).forEach((cell, i) => {
    const name = `Cell ${Math.floor(i / cols) + 1}.${(i % cols) + 1}`;
    // Only names and text the sketch tool wrote itself: anything the user typed stays
    if (!cell.dataset.label || /^(Col|Row) \d+$|^Cell \d+\.\d+$/.test(cell.dataset.label)) cell.dataset.label = name;
    if (!cell.children.length && (!cell.textContent || /^Flex (Column|Row) \d+$|^Cell \d+\.\d+$/.test(cell.textContent))) cell.textContent = name;
    cell.dataset.gridCell = 'true';
  });
  tools.app.scene.select(wrap);
  tools.app.onSceneMutated();
  tools.app.showToast(`Sketch → ${cols} × ${rows} Grid`);
  tools.emitAudio('commit');
}
