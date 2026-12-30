/**
 * Pen tool: drawing and editing Bézier paths, anchor/handle hit testing,
 * path commits, vector refitting, and the live pen overlay/bar.
 */

import { nextId } from '../scene.js';
import {
  buildVectorSvgMarkup, computeVectorBounds, createAnchor, hitTestVector, insertAnchorOnSegment,
  moveAnchor, moveHandle, parseSvgPathToPoints, pointsToSvgPath
} from '../vector-pen.js';
import { boxMatrix, mapPoints, pathMatrix, toWorld } from './vector-geometry.js';

/** @typedef {import('./types.js').ToolHost} ToolHost */
/** @typedef {import('./types.js').PenPoint} PenPoint */

const PEN_HIT = 12; // Screen px around an anchor, handle or segment that still counts as touching it

/**
 * Begins or extends a pen path, or grabs a point/handle while editing.
 * @param {ToolHost} tools
 * @param {number} clientX
 * @param {number} clientY
 * @param {boolean} [breakSymmetry]
 * @returns {void}
 */
export function penDown(tools, clientX, clientY, breakSymmetry = false) {
  const at = toWorld(tools, clientX, clientY);
  if (tools.pen?.mode === 'edit') {
    if (grabPathPart(tools, clientX, clientY, breakSymmetry)) return;
    const current = tools.pen;
    if (!current || current.mode !== 'edit') return;
    const { nodeId, index } = current;
    tools.finishPen();
    const other = vectorAt(tools, clientX, clientY);
    // A tap away from the line leaves the path, even when it lands on the path's own fill
    const same = Boolean(other && other.svg.dataset.nodeId === nodeId && [...other.svg.querySelectorAll('path')].indexOf(other.path) === index);
    if (other && !same) editPath(tools, other, clientX, clientY);
    return;
  }
  let pen = tools.pen;
  if (!pen) {
    const existing = vectorAt(tools, clientX, clientY);
    if (existing) {
      editPath(tools, existing, clientX, clientY);
      return;
    }
    const parent = /** @type {HTMLElement | null} */ (tools._hitNode(clientX, clientY)?.closest('.paper-artboard'));
    pen = { mode: 'draw', points: [], parentId: parent?.dataset.nodeId };
    tools.pen = pen;
    tools.app.scene.select(null);
  }
  const { points } = pen;
  /**
   * @param {PenPoint | undefined} p
   * @param {number} px
   * @returns {boolean}
   */
  const near = (p, px) => {
    if (!p) return false;
    return Math.hypot(p.x - at.x, p.y - at.y) * tools.app.camera.scale <= px;
  };
  const now = performance.now();
  if (points.length > 1 && near(points[0], PEN_HIT)) pen.drag = { kind: 'close', x: clientX, y: clientY };
  else if (near(points.at(-1), 8) && pen.downAt != null && now - pen.downAt < 400) pen.drag = { kind: 'finish', x: clientX, y: clientY };
  else {
    points.push(createAnchor(at.x, at.y));
    pen.drag = { kind: 'new', x: clientX, y: clientY };
    tools.emitAudio('snap');
  }
  pen.downAt = now;
  tools.renderOverlay();
}

/**
 * Moves the pen cursor, stretches the newest handle while drawing, or drags a selected anchor/handle.
 * @param {ToolHost} tools
 * @param {number} clientX
 * @param {number} clientY
 * @returns {void}
 */
export function penMove(tools, clientX, clientY) {
  const { pen } = tools;
  if (!pen) return;
  const { drag } = pen;
  if (pen.mode === 'draw') {
    const at = toWorld(tools, clientX, clientY);
    pen.cursor = at;
    if (drag?.kind === 'new') {
      if (!drag.moved) drag.moved = Math.hypot(clientX - drag.x, clientY - drag.y) > 3;
      if (drag.moved) {
        const p = pen.points.at(-1);
        if (p) pen.points[pen.points.length - 1] = createAnchor(p.x, p.y, at.x - p.x, at.y - p.y);
      }
    }
    tools.renderOverlay();
    return;
  }
  if (!drag) return;
  const index = drag.index;
  if (index == null) return;
  const target = penTarget(tools);
  if (!target) return;
  if (!drag.moved && Math.hypot(clientX - drag.x, clientY - drag.y) < 2) return;
  if (drag.step) tools.app.scene.pushStep(drag.step); // One undo step per drag, and none for a plain tap
  drag.step = null;
  drag.moved = true;
  const at = new DOMPoint(clientX, clientY).matrixTransform(target.matrix.inverse());
  const p = pen.points[index];
  if (!p) return;
  pen.points[index] = drag.kind === 'anchor' ? moveAnchor(p, at.x, at.y) : moveHandle(p, drag.kind, at.x, at.y, { breakSymmetry: drag.breakSymmetry });
  writePath(tools, target.path);
  tools.renderOverlay();
}

/**
 * Releases the current pen drag, committing a closed/finished path or refitting an edited vector.
 * @param {ToolHost} tools
 * @returns {void}
 */
export function penUp(tools) {
  const { pen } = tools;
  const drag = pen?.drag;
  if (!drag || !pen) return;
  pen.drag = null;
  if (drag.kind === 'close') commitPath(tools, true);
  else if (drag.kind === 'finish') commitPath(tools, false);
  else if (pen.mode === 'edit' && drag.moved) {
    refitVector(tools);
    tools.app.onSceneMutated();
  }
  tools.renderOverlay();
}

/**
 * A second finger landed: the first one was the start of a pan or pinch, not an anchor.
 * @param {ToolHost} tools
 * @returns {void}
 */
export function penAbort(tools) {
  const pen = tools.pen;
  if (pen?.mode === 'draw') {
    if (pen.drag?.kind === 'new') pen.points.pop();
    pen.drag = null;
    if (!pen.points.length) tools.pen = null;
    tools.renderOverlay();
    return;
  }
  tools.penUp();
}

/**
 * Keeps what has been drawn as an open path and stops editing.
 * @param {ToolHost} tools
 * @returns {void}
 */
export function finishPen(tools) {
  if (!tools.pen) return;
  if (tools.pen.mode === 'draw') commitPath(tools, false);
  else tools.penUp();
  tools.pen = null;
  tools.renderOverlay();
}

/**
 * Cancels the in-progress pen path or edit without committing it.
 * @param {ToolHost} tools
 * @returns {void}
 */
export function cancelPen(tools) {
  tools.pen = null;
  tools.renderOverlay();
}

/**
 * Takes back the last anchor of the path being drawn. False when there is none.
 * @param {ToolHost} tools
 * @returns {boolean}
 */
export function undoPenPoint(tools) {
  if (tools.pen?.mode !== 'draw') return false;
  const pen = tools.pen;
  pen.points.pop();
  if (!pen.points.length) tools.pen = null;
  tools.renderOverlay();
  return true;
}

/**
 * True when the key belonged to the path being drawn or edited.
 * @param {ToolHost} tools
 * @param {KeyboardEvent} e
 * @returns {boolean}
 */
export function penKey(tools, e) {
  if (!tools.pen) return false;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') return !e.shiftKey && tools.undoPenPoint();
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  if (e.key === 'Enter') tools.finishPen();
  else if (e.key === 'Escape') {
    if (tools.pen?.mode === 'draw') tools.cancelPen(); else tools.finishPen();
  } else if (e.key === 'Backspace' || e.key === 'Delete') {
    if (!tools.undoPenPoint()) deleteAnchor(tools);
  } else return false;
  return true;
}

/**
 * Commits the in-progress pen path as an SVG vector layer.
 * @param {ToolHost} tools
 * @param {boolean} closed
 * @returns {void}
 */
function commitPath(tools, closed) {
  const current = tools.pen;
  if (!current) return;
  const { parentId } = current;
  let { points } = current; // On the canvas, until they are put in their parent's own coordinates
  tools.pen = null;
  if (points.length < 2) return;
  const { scene, worldEl, camera, stageEl } = tools.app;
  scene.snapshot();
  /** @type {Element | null} */
  let parent = parentId ? worldEl.querySelector(`[data-node-id="${CSS.escape(parentId)}"]`) : null;
  let origin = { x: 0, y: 0 };
  let bounds = computeVectorBounds(points, 16);
  const boardMatrix = parent && boxMatrix(tools, parent);
  if (parent && boardMatrix && Math.abs(boardMatrix.a * boardMatrix.d - boardMatrix.b * boardMatrix.c) > 1e-6) {
    const sr = stageEl.getBoundingClientRect();
    const toScreen = new DOMMatrix([camera.scale, 0, 0, camera.scale, sr.left + camera.tx, sr.top + camera.ty]);
    points = mapPoints(points, boardMatrix.translate(parent.clientLeft, parent.clientTop).inverse().multiply(toScreen));
    bounds = computeVectorBounds(points, 16);
  } else {
    origin = { x: Math.round(bounds.minX), y: Math.round(bounds.minY) };
    const article = document.createElement('article');
    article.className = 'paper-artboard';
    article.dataset.nodeId = nextId('vector-ab');
    article.dataset.label = 'Vector';
    article.style.cssText = `left:${origin.x}px;top:${origin.y}px;width:${Math.ceil(bounds.width)}px;height:${Math.ceil(bounds.height)}px;background:transparent;box-shadow:none;`;
    article.innerHTML = '<div class="ab-label">Vector</div>';
    worldEl.appendChild(article);
    parent = article;
  }
  const holder = document.createElement('div');
  // vector-pen.js has no JSDoc parameter types, so its inferred default `points = []` narrows to never[].
  const svgOptions = /** @type {Parameters<typeof buildVectorSvgMarkup>[0]} */ (/** @type {unknown} */ ({
    points: points.map((p) => moveAnchor(p, p.x - origin.x, p.y - origin.y)),
    closed,
    nodeId: nextId('vector')
  }));
  holder.innerHTML = buildVectorSvgMarkup(svgOptions);
  const svg = /** @type {SVGElement} */ (holder.firstElementChild);
  svg.style.cssText = `position:absolute;left:${(bounds.minX - origin.x).toFixed(2)}px;top:${(bounds.minY - origin.y).toFixed(2)}px;overflow:visible;`;
  parent.appendChild(svg);
  scene.select(svg);
  tools.app.onSceneMutated();
  tools.app.showToast(closed ? 'Closed path' : 'Open path');
  tools.emitAudio('commit');
}

/**
 * The path at a point, if the point is on its line or painted fill. The empty part of a drawing's box doesn't count.
 * @param {ToolHost} tools
 * @param {number} clientX
 * @param {number} clientY
 * @returns {{ svg: SVGSVGElement, path: SVGPathElement } | null}
 */
function vectorAt(tools, clientX, clientY) {
  let svg = /** @type {SVGSVGElement | null} */ (tools._hitNode(clientX, clientY)?.closest('svg'));
  if (!svg) return null;
  while (svg.ownerSVGElement) svg = /** @type {SVGSVGElement} */ (svg.ownerSVGElement);
  const paths = [...svg.querySelectorAll('path')].filter((path) => !path.closest('defs, clipPath, mask, symbol, pattern, marker'));
  if (!paths.length) return null;
  const under = document.elementsFromPoint(clientX, clientY).find((el) => /** @type {Element[]} */ (paths).includes(el));
  if (under) return { svg, path: /** @type {SVGPathElement} */ (under) };
  /** @type {{ path: SVGPathElement, distance: number } | null} */
  let best = null;
  for (const path of paths) {
    const matrix = pathMatrix(tools, svg, path);
    const length = path.getTotalLength();
    const zoom = Math.max(Math.hypot(matrix.a, matrix.b), Math.hypot(matrix.c, matrix.d));
    const steps = Math.min(2000, Math.max(1, Math.ceil((length * zoom) / 4))); // A sample every 4 px on screen
    for (let i = 0; i <= steps; i += 1) {
      const { x, y } = path.getPointAtLength((length * i) / steps);
      const p = new DOMPoint(x, y).matrixTransform(matrix);
      const distance = Math.hypot(p.x - clientX, p.y - clientY);
      if (distance <= PEN_HIT && (!best || distance < best.distance)) best = { path, distance };
    }
  }
  return best && { svg, path: best.path };
}

/**
 * Enters edit mode for the selected SVG path, if it has one.
 * @param {ToolHost} tools
 * @param {Element | null | undefined} svg
 * @returns {void}
 */
export function editSelectedPath(tools, svg) {
  const path = svg?.querySelector('path');
  if (path) editPath(tools, { svg: /** @type {SVGSVGElement} */ (svg), path }, -1e6, -1e6); // Nothing is grabbed yet
}

/**
 * Parses a path into editable anchors and enters edit mode on it.
 * @param {ToolHost} tools
 * @param {{ svg: SVGSVGElement, path: SVGPathElement }} target
 * @param {number} clientX
 * @param {number} clientY
 * @returns {void}
 */
function editPath(tools, { svg, path }, clientX, clientY) {
  const d = path.getAttribute('d') || '';
  /** @type {{ points: PenPoint[], closed: boolean } | null} */
  let parsed = null;
  try {
    // Points from separate outlines would be joined into one
    if ((d.match(/m/gi) || []).length > 1) throw new Error('This path has several outlines, so its points can\'t be edited');
    parsed = parseSvgPathToPoints(d);
    if (!parsed.points.length) throw new Error('This path is empty');
  } catch (err) {
    tools.app.scene.select(svg);
    const message = err instanceof Error ? err.message : String(err);
    tools.app.showToast(/^Unsupported/.test(message) ? 'This path uses arcs, so its points can\'t be edited' : message);
    return;
  }
  if (!parsed) return;
  svg.dataset.nodeId ||= nextId('vector');
  tools.pen = { mode: 'edit', nodeId: svg.dataset.nodeId, index: [...svg.querySelectorAll('path')].indexOf(path), d, ...parsed };
  tools.app.scene.select(svg);
  grabPathPart(tools, clientX, clientY, false, false);
  tools.renderOverlay();
}

/**
 * The path being edited as it is in the DOM now: undo replaces the elements, and may change the path.
 * @param {ToolHost} tools
 * @returns {{ svg: SVGSVGElement, path: SVGPathElement, matrix: DOMMatrix } | null}
 */
export function penTarget(tools) {
  const { pen } = tools;
  if (pen?.mode !== 'edit') return null;
  if (!pen.nodeId) {
    tools.pen = null;
    return null;
  }
  const svg = tools.app.worldEl.querySelector(`svg[data-node-id="${CSS.escape(pen.nodeId)}"]`);
  const paths = svg?.querySelectorAll('path');
  const index = pen.index ?? -1;
  const path = paths && paths[index] ? /** @type {SVGPathElement} */ (paths[index]) : null;
  if (!svg || !path) {
    tools.pen = null;
    return null;
  }
  const d = path.getAttribute('d');
  if (d !== pen.d) {
    try { Object.assign(pen, parseSvgPathToPoints(d), { d, selected: null }); } catch { tools.pen = null; return null; }
  }
  return { svg: /** @type {SVGSVGElement} */ (svg), path, matrix: pathMatrix(tools, svg, path) };
}

/**
 * Grabs an anchor, handle, or segment (inserting an anchor there) under the pointer.
 * @param {ToolHost} tools
 * @param {number} clientX
 * @param {number} clientY
 * @param {boolean} breakSymmetry
 * @param {boolean} [canInsert]
 * @returns {boolean}
 */
function grabPathPart(tools, clientX, clientY, breakSymmetry, canInsert = true) {
  const target = penTarget(tools);
  if (!target) return false;
  const { pen } = tools;
  if (!pen) return false;
  const { scene } = tools.app;
  const hit = hitTestVector(mapPoints(pen.points, target.matrix), clientX, clientY, { closed: pen.closed, radius: PEN_HIT });
  if (!hit) return false;
  const typedHit = /** @type {{ kind: 'anchor' | 'in' | 'out' | 'segment', index: number, t?: number }} */ (hit);
  let kind = typedHit.kind;
  let index = typedHit.index;
  let step = scene.makeStep();
  if (kind === 'segment') {
    if (!canInsert) return true;
    scene.pushStep(step);
    step = null;
    pen.points = insertAnchorOnSegment(pen.points, index, typedHit.t, pen.closed);
    writePath(tools, target.path);
    tools.app.onSceneMutated();
    tools.emitAudio('snap');
    kind = 'anchor';
    index += 1;
  }
  pen.selected = index;
  pen.drag = { kind, index, x: clientX, y: clientY, step, breakSymmetry };
  tools.renderOverlay();
  return true;
}

/**
 * Deletes the currently selected anchor when the path has more than two anchors.
 * @param {ToolHost} tools
 * @returns {void}
 */
function deleteAnchor(tools) {
  const target = penTarget(tools);
  const pen = tools.pen;
  if (!target || !pen || pen.selected == null || pen.points.length <= 2) return;
  tools.app.scene.snapshot();
  pen.points.splice(pen.selected, 1);
  pen.selected = null;
  writePath(tools, target.path);
  refitVector(tools);
  tools.app.onSceneMutated();
  tools.renderOverlay();
}

/**
 * Serializes `pen.points` back into the path's `d` attribute.
 * @param {ToolHost} tools
 * @param {SVGPathElement} path
 * @returns {void}
 */
function writePath(tools, path) {
  const { pen } = tools;
  if (!pen) return;
  pen.d = pointsToSvgPath(pen.points, { closed: pen.closed, precision: 2 });
  path.setAttribute('d', pen.d);
  const owner = path.ownerSVGElement;
  if (owner) owner.style.overflow = 'visible';
}

/**
 * Makes a pen drawing's box fit its path again without moving the path on screen.
 * @param {ToolHost} tools
 * @returns {void}
 */
function refitVector(tools) {
  const target = penTarget(tools);
  if (!target) return;
  const { svg } = target;
  const vb = svg.viewBox.baseVal;
  if (!vb) return;
  const cs = getComputedStyle(svg);
  const k = parseFloat(cs.width) / vb.width;
  const sameScale = Math.abs(k - parseFloat(cs.height) / vb.height) < 0.01;
  if (svg.dataset.vector !== 'true' || svg.style.position !== 'absolute' || !sameScale || cs.rotate !== 'none' || svg.querySelectorAll('path').length > 1) return;
  const pen = tools.pen;
  if (!pen) return;
  const b = computeVectorBounds(pen.points, 16);
  /** @param {number} n @returns {number} */
  const round = (n) => Math.round(n * 100) / 100;
  svg.style.left = `${round((parseFloat(svg.style.left) || 0) + (b.minX - vb.x) * k)}px`;
  svg.style.top = `${round((parseFloat(svg.style.top) || 0) + (b.minY - vb.y) * k)}px`;
  svg.setAttribute('viewBox', [b.minX, b.minY, b.width, b.height].map(round).join(' '));
  for (const side of /** @type {('width' | 'height')[]} */ (['width', 'height'])) {
    if (svg.style[side]) svg.style[side] = `${round(b[side] * k)}px`;
    else svg.setAttribute(side, String(round(b[side] * k)));
  }
}
