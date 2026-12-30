/**
 * Paper for iPad — Apple Pencil Pen Tool & Bézier Vector Engine
 *
 * Zero-dependency, pure ES module for Node and browsers. Every exported
 * function returns fresh data and never mutates its inputs.
 *
 * Anchor model:
 *   { x, y, inX, inY, outX, outY, smooth }
 * where `in` / `out` are the cubic Bézier control handles. Corner anchors
 * keep both handles collapsed onto the anchor point.
 */

import { escapeHtml } from './codegen.js';

const EPSILON = 1e-9;

/**
 * @typedef {{ x: number, y: number }} Vec2
 * @typedef {{ x: number, y: number, inX: number, inY: number, outX: number, outY: number, smooth: boolean }} Anchor
 * @typedef {{ kind: string, index: number, point: { x: number, y: number }, t?: number }} HitTestResult
 */

/**
 * @param {unknown} value
 * @param {number} [fallback]
 * @returns {number}
 */
function finite(value, fallback = 0) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * @param {unknown} value
 * @param {unknown} [precision]
 * @returns {string}
 */
function formatNumber(value, precision = 1) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '0';
  const rawPrecision = Number(precision);
  const p = Number.isFinite(rawPrecision) ? Math.max(0, Math.min(12, Math.trunc(rawPrecision))) : 1;
  const rounded = Number(n.toFixed(p));
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

/**
 * @param {number} hx
 * @param {number} hy
 * @param {number} x
 * @param {number} y
 * @returns {boolean}
 */
function collapsed(hx, hy, x, y) {
  return Math.abs(hx - x) <= EPSILON && Math.abs(hy - y) <= EPSILON;
}

/**
 * Fills in any missing handle fields with collapsed handles.
 * @param {unknown} pt
 * @param {number} [index]
 * @returns {Anchor}
 */
function normalizeAnchor(pt, index = 0) {
  if (!pt || typeof pt !== 'object') {
    throw new TypeError(`Invalid anchor point at index ${index}.`);
  }
  const source = /** @type {{ x?: unknown, y?: unknown, inX?: unknown, inY?: unknown, outX?: unknown, outY?: unknown, smooth?: unknown }} */ (pt);
  const x = finite(source.x, 0);
  const y = finite(source.y, 0);
  return {
    x,
    y,
    inX: finite(source.inX, x),
    inY: finite(source.inY, y),
    outX: finite(source.outX, x),
    outY: finite(source.outY, y),
    smooth: Boolean(source.smooth)
  };
}

/**
 * @param {unknown} points
 * @returns {Anchor[]}
 */
function normalizePoints(points) {
  if (!Array.isArray(points)) return [];
  return points.map((pt, index) => normalizeAnchor(pt, index));
}

/**
 * True when an anchor has two active, collinear, opposite handles.
 * @param {Anchor} pt
 * @returns {boolean}
 */
function hasSmoothHandles(pt) {
  const inDx = pt.inX - pt.x;
  const inDy = pt.inY - pt.y;
  const outDx = pt.outX - pt.x;
  const outDy = pt.outY - pt.y;
  const inLength = Math.hypot(inDx, inDy);
  const outLength = Math.hypot(outDx, outDy);
  if (inLength <= EPSILON || outLength <= EPSILON) return false;
  const cross = Math.abs(inDx * outDy - inDy * outDx);
  const dot = inDx * outDx + inDy * outDy;
  return dot < 0 && cross <= inLength * outLength * 1e-4;
}

/* ─────────────────────────── anchors + handles ─────────────────────────── */

/**
 * Creates an anchor. Supplying a non-zero handle delta gives it symmetric
 * incoming/outgoing cubic handles around the anchor.
 */
/**
 * @param {unknown} x
 * @param {unknown} y
 * @param {unknown} [handleDx]
 * @param {unknown} [handleDy]
 * @returns {Anchor}
 */
export function createAnchor(x, y, handleDx = 0, handleDy = 0) {
  const px = finite(x, 0);
  const py = finite(y, 0);
  const dx = finite(handleDx, 0);
  const dy = finite(handleDy, 0);
  const hasHandle = Math.abs(dx) > EPSILON || Math.abs(dy) > EPSILON;
  return {
    x: px,
    y: py,
    inX: px - dx,
    inY: py - dy,
    outX: px + dx,
    outY: py + dy,
    smooth: hasHandle
  };
}

/**
 * Moves an anchor and both of its handles together.
 * @param {unknown} pt
 * @param {unknown} nx
 * @param {unknown} ny
 * @returns {Anchor}
 */
export function moveAnchor(pt, nx, ny) {
  const a = normalizeAnchor(pt);
  const x = finite(nx, a.x);
  const y = finite(ny, a.y);
  const dx = x - a.x;
  const dy = y - a.y;
  return {
    ...a,
    x,
    y,
    inX: a.inX + dx,
    inY: a.inY + dy,
    outX: a.outX + dx,
    outY: a.outY + dy
  };
}

/**
 * Drags one cubic handle. When the anchor is smooth, the opposite handle is
 * mirrored across the anchor unless `breakSymmetry` is true.
 */
/**
 * @param {unknown} pt
 * @param {unknown} which
 * @param {unknown} hx
 * @param {unknown} hy
 * @param {{ breakSymmetry?: boolean }} [options]
 * @returns {Anchor}
 */
export function moveHandle(pt, which, hx, hy, { breakSymmetry = false } = {}) {
  const a = normalizeAnchor(pt);
  if (which !== 'in' && which !== 'out') {
    throw new RangeError('moveHandle expects which to be "in" or "out".');
  }
  const keepSmooth = Boolean(a.smooth && !breakSymmetry);
  const next = { ...a, smooth: keepSmooth };
  if (which === 'in') {
    next.inX = finite(hx, a.inX);
    next.inY = finite(hy, a.inY);
    if (keepSmooth) {
      next.outX = 2 * a.x - next.inX;
      next.outY = 2 * a.y - next.inY;
    }
  } else {
    next.outX = finite(hx, a.outX);
    next.outY = finite(hy, a.outY);
    if (keepSmooth) {
      next.inX = 2 * a.x - next.outX;
      next.inY = 2 * a.y - next.outY;
    }
  }
  return next;
}

/* ─────────────────────────── SVG path serialization ─────────────────────────── */

/**
 * @param {Anchor} a
 * @param {Anchor} b
 * @returns {boolean}
 */
function segmentIsLine(a, b) {
  return collapsed(a.outX, a.outY, a.x, a.y) && collapsed(b.inX, b.inY, b.x, b.y);
}

/**
 * Serializes anchors into a minimal SVG path string. Straight segments that
 * keep both handles collapsed use `L`; curved segments use `C`.
 */
/**
 * @param {unknown} points
 * @param {{ closed?: boolean, precision?: number }} [options]
 * @returns {string}
 */
export function pointsToSvgPath(points, { closed = false, precision = 1 } = {}) {
  const pts = normalizePoints(points);
  if (!pts.length) return '';
  /** @param {number} n */
  const fmt = (n) => formatNumber(n, precision);
  const parts = [`M ${fmt(pts[0].x)} ${fmt(pts[0].y)}`];
  for (let i = 1; i < pts.length; i += 1) {
    const a = pts[i - 1];
    const b = pts[i];
    if (segmentIsLine(a, b)) {
      parts.push(`L ${fmt(b.x)} ${fmt(b.y)}`);
    } else {
      parts.push(`C ${fmt(a.outX)} ${fmt(a.outY)} ${fmt(b.inX)} ${fmt(b.inY)} ${fmt(b.x)} ${fmt(b.y)}`);
    }
  }
  if (closed) {
    if (pts.length > 1) {
      const last = pts[pts.length - 1];
      const first = pts[0];
      if (!segmentIsLine(last, first)) {
        parts.push(`C ${fmt(last.outX)} ${fmt(last.outY)} ${fmt(first.inX)} ${fmt(first.inY)} ${fmt(first.x)} ${fmt(first.y)}`);
      }
    }
    parts.push('Z');
  }
  return parts.join(' ');
}

/* ─────────────────────────── SVG path parsing ─────────────────────────── */

const PATH_COMMANDS = new Set(['M', 'L', 'H', 'V', 'C', 'S', 'Q', 'T', 'Z']);

/**
 * Parses absolute and relative SVG path commands (M/m, L/l, H/h, V/v, C/c,
 * S/s, Q/q, T/t, Z/z) into editable anchors and a closed flag. Quadratic
 * commands are converted exactly to cubic handles.
 */
/**
 * @param {unknown} d
 * @returns {{ points: Anchor[], closed: boolean }}
 */
export function parseSvgPathToPoints(d) {
  const src = String(d ?? '');
  const len = src.length;
  /** @type {Anchor[]} */
  const points = [];
  let closed = false;
  let index = 0;
  let currentX = 0;
  let currentY = 0;
  let subpathStartX = 0;
  let subpathStartY = 0;
  let subpathStartIndex = -1;
  let activeAnchorIndex = -1;
  let lastCommand = '';
  /** @type {{ x: number, y: number } | null} */
  let previousCubicControl = null;
  /** @type {{ x: number, y: number } | null} */
  let previousQuadControl = null;
  /** @type {string | null} */
  let command = null;

  const skipSeparators = () => {
    while (index < len) {
      const ch = src[index];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === ',') index += 1;
      else break;
    }
  };

  const readNumber = () => {
    skipSeparators();
    if (index >= len) return null;
    const match = /^[+-]?(?:\d*\.\d+|\d+\.?)(?:[eE][+-]?\d+)?/.exec(src.slice(index));
    if (!match || !match[0]) return null;
    index += match[0].length;
    const value = Number(match[0]);
    return Number.isFinite(value) ? value : null;
  };

  /**
   * @param {number} count
   * @returns {number[]}
   */
  const readArgs = (count) => {
    const values = [];
    for (let k = 0; k < count; k += 1) {
      const value = readNumber();
      if (value === null) {
        throw new Error(`Invalid SVG path data near position ${index}.`);
      }
      values.push(value);
    }
    return values;
  };

  /**
   * @param {number} x
   * @param {number} y
   * @returns {void}
   */
  const pushLine = (x, y) => {
    points.push({ x, y, inX: x, inY: y, outX: x, outY: y, smooth: false });
    activeAnchorIndex = points.length - 1;
  };

  while (index < len) {
    skipSeparators();
    if (index >= len) break;
    const ch = src[index];
    if (/[A-Za-z]/.test(ch)) {
      command = ch;
      index += 1;
      if (!PATH_COMMANDS.has(command.toUpperCase())) {
        throw new Error(`Unsupported SVG path command: ${command}`);
      }
    } else if (!command) {
      throw new Error(`Invalid SVG path data at position ${index}.`);
    }

    if (command === 'Z' || command === 'z') {
      closed = true;
      if (subpathStartIndex >= 0 && points.length > subpathStartIndex + 1) {
        const first = points[subpathStartIndex];
        const last = points[points.length - 1];
        if (Math.abs(last.x - first.x) < 1e-6 && Math.abs(last.y - first.y) < 1e-6) {
          // A curved/line segment explicitly returned to the start; fold its
          // incoming handle into the first anchor instead of duplicating it.
          first.inX = last.inX;
          first.inY = last.inY;
          points.pop();
        }
      }
      currentX = subpathStartX;
      currentY = subpathStartY;
      activeAnchorIndex = -1;
      previousCubicControl = null;
      previousQuadControl = null;
      lastCommand = 'Z';
      command = null;
      continue;
    }

    const upper = command.toUpperCase();
    /** @type {boolean} */
    const relative = command === command.toLowerCase();
    const baseX = currentX;
    const baseY = currentY;

    if (upper === 'M') {
      const [rawX, rawY] = readArgs(2);
      const x = relative ? baseX + rawX : rawX;
      const y = relative ? baseY + rawY : rawY;
      points.push({ x, y, inX: x, inY: y, outX: x, outY: y, smooth: false });
      subpathStartIndex = points.length - 1;
      activeAnchorIndex = points.length - 1;
      subpathStartX = x;
      subpathStartY = y;
      currentX = x;
      currentY = y;
      previousCubicControl = null;
      previousQuadControl = null;
      lastCommand = 'M';
      command = relative ? 'l' : 'L';
      continue;
    }

    if (upper === 'L' || upper === 'H' || upper === 'V') {
      let x = baseX;
      let y = baseY;
      if (upper === 'L') {
        const [rawX, rawY] = readArgs(2);
        x = relative ? baseX + rawX : rawX;
        y = relative ? baseY + rawY : rawY;
      } else if (upper === 'H') {
        const [rawX] = readArgs(1);
        x = relative ? baseX + rawX : rawX;
      } else {
        const [rawY] = readArgs(1);
        y = relative ? baseY + rawY : rawY;
      }
      pushLine(x, y);
      currentX = x;
      currentY = y;
      previousCubicControl = null;
      previousQuadControl = null;
      lastCommand = upper;
      continue;
    }

    if (upper === 'C' || upper === 'S') {
      let x1;
      let y1;
      let x2;
      let y2;
      let x;
      let y;
      if (upper === 'C') {
        const args = readArgs(6);
        x1 = relative ? baseX + args[0] : args[0];
        y1 = relative ? baseY + args[1] : args[1];
        x2 = relative ? baseX + args[2] : args[2];
        y2 = relative ? baseY + args[3] : args[3];
        x = relative ? baseX + args[4] : args[4];
        y = relative ? baseY + args[5] : args[5];
      } else {
        const args = readArgs(4);
        if ((lastCommand === 'C' || lastCommand === 'S') && previousCubicControl) {
          x1 = 2 * baseX - previousCubicControl.x;
          y1 = 2 * baseY - previousCubicControl.y;
        } else {
          x1 = baseX;
          y1 = baseY;
        }
        x2 = relative ? baseX + args[0] : args[0];
        y2 = relative ? baseY + args[1] : args[1];
        x = relative ? baseX + args[2] : args[2];
        y = relative ? baseY + args[3] : args[3];
      }
      if (activeAnchorIndex >= 0 && activeAnchorIndex < points.length) {
        const previous = points[activeAnchorIndex];
        previous.outX = x1;
        previous.outY = y1;
      }
      points.push({ x, y, inX: x2, inY: y2, outX: x, outY: y, smooth: false });
      activeAnchorIndex = points.length - 1;
      currentX = x;
      currentY = y;
      previousCubicControl = { x: x2, y: y2 };
      previousQuadControl = null;
      lastCommand = upper;
      continue;
    }

    if (upper === 'Q' || upper === 'T') {
      let qx;
      let qy;
      let x;
      let y;
      if (upper === 'Q') {
        const args = readArgs(4);
        qx = relative ? baseX + args[0] : args[0];
        qy = relative ? baseY + args[1] : args[1];
        x = relative ? baseX + args[2] : args[2];
        y = relative ? baseY + args[3] : args[3];
      } else {
        const args = readArgs(2);
        if ((lastCommand === 'Q' || lastCommand === 'T') && previousQuadControl) {
          qx = 2 * baseX - previousQuadControl.x;
          qy = 2 * baseY - previousQuadControl.y;
        } else {
          qx = baseX;
          qy = baseY;
        }
        x = relative ? baseX + args[0] : args[0];
        y = relative ? baseY + args[1] : args[1];
      }
      // Exact quadratic-to-cubic elevation.
      const c1x = baseX + (2 / 3) * (qx - baseX);
      const c1y = baseY + (2 / 3) * (qy - baseY);
      const c2x = x + (2 / 3) * (qx - x);
      const c2y = y + (2 / 3) * (qy - y);
      if (activeAnchorIndex >= 0 && activeAnchorIndex < points.length) {
        const previous = points[activeAnchorIndex];
        previous.outX = c1x;
        previous.outY = c1y;
      }
      points.push({ x, y, inX: c2x, inY: c2y, outX: x, outY: y, smooth: false });
      activeAnchorIndex = points.length - 1;
      currentX = x;
      currentY = y;
      previousQuadControl = { x: qx, y: qy };
      previousCubicControl = null;
      lastCommand = upper;
      continue;
    }
  }

  for (const pt of points) {
    pt.smooth = hasSmoothHandles(pt);
  }
  return { points, closed };
}

/* ─────────────────────────── freehand smoothing ─────────────────────────── */

/**
 * @param {Vec2} p
 * @param {Vec2} a
 * @param {Vec2} b
 * @returns {number}
 */
function perpendicularDistance(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSq = dx * dx + dy * dy;
  if (lengthSq <= EPSILON) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * @param {Vec2[]} points
 * @param {number} tolerance
 * @returns {Vec2[]}
 */
function simplifyRdpOpen(points, tolerance) {
  if (points.length <= 2 || !(tolerance > 0)) {
    return points.map((p) => ({ x: p.x, y: p.y }));
  }
  const keep = new Array(points.length).fill(false);
  keep[0] = true;
  keep[points.length - 1] = true;
  /** @type {Array<[number, number]>} */
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [start, end] = /** @type {[number, number]} */ (stack.pop());
    let maxDistance = 0;
    let maxIndex = -1;
    for (let i = start + 1; i < end; i += 1) {
      const distance = perpendicularDistance(points[i], points[start], points[end]);
      if (distance > maxDistance) {
        maxDistance = distance;
        maxIndex = i;
      }
    }
    if (maxIndex !== -1 && maxDistance > tolerance) {
      keep[maxIndex] = true;
      stack.push([start, maxIndex], [maxIndex, end]);
    }
  }
  return points.filter((_, i) => keep[i]).map((p) => ({ x: p.x, y: p.y }));
}

/**
 * @param {Vec2[]} points
 * @param {number} tolerance
 * @param {boolean} closed
 * @returns {Vec2[]}
 */
function simplifyPolyline(points, tolerance, closed) {
  if (points.length <= 2 || !(tolerance > 0)) {
    return points.map((p) => ({ x: p.x, y: p.y }));
  }
  if (!closed) return simplifyRdpOpen(points, tolerance);
  // Split a closed ring at its farthest vertex from the start so RDP does not
  // simplify against the tiny edge between the last and first vertices.
  let farIndex = 1;
  let farDistance = -1;
  for (let i = 1; i < points.length; i += 1) {
    const d = Math.hypot(points[i].x - points[0].x, points[i].y - points[0].y);
    if (d > farDistance) {
      farDistance = d;
      farIndex = i;
    }
  }
  const firstHalf = simplifyRdpOpen(points.slice(0, farIndex + 1), tolerance);
  const secondHalf = simplifyRdpOpen(points.slice(farIndex), tolerance);
  return [...firstHalf.slice(0, -1), ...secondHalf];
}

/**
 * Converts a raw freehand polyline (Apple Pencil samples) into clean editable
 * Bézier anchors using Ramer-Douglas-Peucker simplification followed by a
 * Catmull-Rom to cubic Bézier conversion.
 */
/**
 * @param {unknown} rawPoints
 * @param {{ tolerance?: number, closed?: boolean }} [options]
 * @returns {Anchor[]}
 */
export function smoothPolylineToBezier(rawPoints, { tolerance = 2.5, closed = false } = {}) {
  /** @type {unknown[]} */
  const source = Array.isArray(rawPoints) ? rawPoints : [];
  /** @type {Vec2[]} */
  const cleaned = [];
  for (const raw of source) {
    let x;
    let y;
    if (Array.isArray(raw)) {
      x = finite(raw[0], NaN);
      y = finite(raw[1], NaN);
    } else if (raw && typeof raw === 'object') {
      const point = /** @type {{ x?: unknown, y?: unknown }} */ (raw);
      x = finite(point.x, NaN);
      y = finite(point.y, NaN);
    } else {
      continue;
    }
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const previous = cleaned[cleaned.length - 1];
    if (previous && Math.hypot(x - previous.x, y - previous.y) <= 1e-6) continue;
    cleaned.push({ x, y });
  }
  if (closed && cleaned.length > 1) {
    const first = cleaned[0];
    const last = cleaned[cleaned.length - 1];
    if (Math.hypot(first.x - last.x, first.y - last.y) <= 1e-6) cleaned.pop();
  }
  if (!cleaned.length) return [];
  if (cleaned.length === 1) {
    const p = cleaned[0];
    return [{ x: p.x, y: p.y, inX: p.x, inY: p.y, outX: p.x, outY: p.y, smooth: false }];
  }

  const toleranceValue = Math.max(0, finite(tolerance, 2.5));
  const simplified = simplifyPolyline(cleaned, toleranceValue, Boolean(closed));
  if (simplified.length <= 2) {
    return simplified.map((p) => ({
      x: p.x,
      y: p.y,
      inX: p.x,
      inY: p.y,
      outX: p.x,
      outY: p.y,
      smooth: false
    }));
  }

  /** @type {Anchor[]} */
  const anchors = [];
  const count = simplified.length;
  for (let i = 0; i < count; i += 1) {
    const p = simplified[i];
    let previous;
    let next;
    if (closed) {
      previous = simplified[(i - 1 + count) % count];
      next = simplified[(i + 1) % count];
    } else {
      previous = i === 0 ? p : simplified[i - 1];
      next = i === count - 1 ? p : simplified[i + 1];
    }
    // Catmull-Rom tangent: (next - previous) / 6 gives the cubic handles.
    const tx = (next.x - previous.x) / 6;
    const ty = (next.y - previous.y) / 6;
    anchors.push({
      x: p.x,
      y: p.y,
      inX: p.x - tx,
      inY: p.y - ty,
      outX: p.x + tx,
      outY: p.y + ty,
      smooth: true
    });
  }
  return anchors;
}

/* ─────────────────────────── hit testing + editing ─────────────────────────── */

/**
 * @param {Anchor} a
 * @param {Anchor} b
 * @param {number} t
 * @returns {number[]}
 */
function cubicPoint(a, b, t) {
  const mt = 1 - t;
  const w0 = mt * mt * mt;
  const w1 = 3 * mt * mt * t;
  const w2 = 3 * mt * t * t;
  const w3 = t * t * t;
  return [
    a.x * w0 + a.outX * w1 + b.inX * w2 + b.x * w3,
    a.y * w0 + a.outY * w1 + b.inY * w2 + b.y * w3
  ];
}

/**
 * @param {number} ax
 * @param {number} ay
 * @param {number} bx
 * @param {number} by
 * @param {number} px
 * @param {number} py
 * @returns {number}
 */
function closestLineParam(ax, ay, bx, by, px, py) {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  if (lengthSq <= EPSILON) return 0;
  const t = ((px - ax) * dx + (py - ay) * dy) / lengthSq;
  return Math.max(0, Math.min(1, t));
}

/**
 * @param {Anchor} a
 * @param {Anchor} b
 * @param {number} px
 * @param {number} py
 * @returns {{ t: number, x: number, y: number, dist: number }}
 */
function closestOnSegment(a, b, px, py) {
  if (segmentIsLine(a, b)) {
    const t = closestLineParam(a.x, a.y, b.x, b.y, px, py);
    const x = a.x + (b.x - a.x) * t;
    const y = a.y + (b.y - a.y) * t;
    return { t, x, y, dist: Math.hypot(px - x, py - y) };
  }
  const samples = 32;
  let best = { t: 0, x: a.x, y: a.y, dist: Infinity };
  let previousX = a.x;
  let previousY = a.y;
  for (let step = 1; step <= samples; step += 1) {
    const [cx, cy] = cubicPoint(a, b, step / samples);
    const localT = closestLineParam(previousX, previousY, cx, cy, px, py);
    const x = previousX + (cx - previousX) * localT;
    const y = previousY + (cy - previousY) * localT;
    const dist = Math.hypot(px - x, py - y);
    if (dist < best.dist) {
      best = {
        t: (step - 1 + localT) / samples,
        x,
        y,
        dist
      };
    }
    previousX = cx;
    previousY = cy;
  }
  return best;
}

/**
 * Finds the nearest editable target within `radius` of (x, y).
 * Priority: anchor -> visible handle -> curve segment.
 */
/**
 * @param {unknown} points
 * @param {unknown} x
 * @param {unknown} y
 * @param {{ closed?: boolean, radius?: number }} [options]
 * @returns {HitTestResult | null}
 */
export function hitTestVector(points, x, y, { closed = false, radius = 10 } = {}) {
  const pts = normalizePoints(points);
  const px = finite(x, NaN);
  const py = finite(y, NaN);
  if (!pts.length || !Number.isFinite(px) || !Number.isFinite(py)) return null;
  const maxDistance = Math.max(0, finite(radius, 10));

  /** @type {{ index: number, distance: number } | null} */
  let anchorHit = null;
  for (let i = 0; i < pts.length; i += 1) {
    const p = pts[i];
    const distance = Math.hypot(px - p.x, py - p.y);
    if (distance <= maxDistance && (!anchorHit || distance < anchorHit.distance)) {
      anchorHit = { index: i, distance };
    }
  }
  if (anchorHit) {
    const p = pts[anchorHit.index];
    return { kind: 'anchor', index: anchorHit.index, point: { x: p.x, y: p.y } };
  }

  /** @type {{ index: number, kind: string, distance: number, x: number, y: number } | null} */
  let handleHit = null;
  for (let i = 0; i < pts.length; i += 1) {
    const p = pts[i];
    for (const kind of ['in', 'out']) {
      const hx = kind === 'in' ? p.inX : p.outX;
      const hy = kind === 'in' ? p.inY : p.outY;
      if (collapsed(hx, hy, p.x, p.y)) continue;
      const distance = Math.hypot(px - hx, py - hy);
      if (distance <= maxDistance && (!handleHit || distance < handleHit.distance)) {
        handleHit = { index: i, kind, distance, x: hx, y: hy };
      }
    }
  }
  if (handleHit) {
    return {
      kind: handleHit.kind,
      index: handleHit.index,
      point: { x: handleHit.x, y: handleHit.y }
    };
  }

  const segmentCount = closed
    ? (pts.length > 1 ? pts.length : 0)
    : Math.max(0, pts.length - 1);
  /** @type {{ t: number, x: number, y: number, dist: number, index: number } | null} */
  let segmentHit = null;
  for (let i = 0; i < segmentCount; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const hit = closestOnSegment(a, b, px, py);
    if (hit.dist <= maxDistance && (!segmentHit || hit.dist < segmentHit.dist)) {
      segmentHit = { ...hit, index: i };
    }
  }
  if (segmentHit) {
    return {
      kind: 'segment',
      index: segmentHit.index,
      point: { x: segmentHit.x, y: segmentHit.y },
      t: segmentHit.t
    };
  }
  return null;
}

/**
 * @param {number} a
 * @param {number} b
 * @param {number} t
 * @returns {number}
 */
function lerp(a, b, t) {
  return a + (b - a) * t;
}

/**
 * Inserts a new anchor at parameter `t` on a segment using De Casteljau
 * subdivision, leaving the cubic curve's shape unchanged. For a straight
 * segment the inserted anchor stays a clean corner point on the line.
 */
/**
 * @param {unknown} points
 * @param {unknown} segmentIndex
 * @param {unknown} [t]
 * @param {boolean} [closed]
 * @returns {Anchor[]}
 */
export function insertAnchorOnSegment(points, segmentIndex, t = 0.5, closed = false) {
  const pts = normalizePoints(points);
  if (pts.length < 2) return pts;
  const segmentCount = closed ? pts.length : pts.length - 1;
  const index = Number(segmentIndex);
  if (!Number.isInteger(index) || index < 0 || index >= segmentCount) {
    throw new RangeError(`segmentIndex ${segmentIndex} is out of range for ${segmentCount} segment(s).`);
  }
  const u = Math.max(0, Math.min(1, finite(t, 0.5)));
  const startIndex = index;
  const endIndex = (index + 1) % pts.length;
  const a = pts[startIndex];
  const b = pts[endIndex];
  const next = pts.map((p) => ({ ...p }));
  const nextA = next[startIndex];
  const nextB = next[endIndex];

  let inserted;
  if (segmentIsLine(a, b)) {
    const x = lerp(a.x, b.x, u);
    const y = lerp(a.y, b.y, u);
    inserted = { x, y, inX: x, inY: y, outX: x, outY: y, smooth: false };
  } else {
    const q0x = lerp(a.x, a.outX, u);
    const q0y = lerp(a.y, a.outY, u);
    const q1x = lerp(a.outX, b.inX, u);
    const q1y = lerp(a.outY, b.inY, u);
    const q2x = lerp(b.inX, b.x, u);
    const q2y = lerp(b.inY, b.y, u);
    const r0x = lerp(q0x, q1x, u);
    const r0y = lerp(q0y, q1y, u);
    const r1x = lerp(q1x, q2x, u);
    const r1y = lerp(q1y, q2y, u);
    const sx = lerp(r0x, r1x, u);
    const sy = lerp(r0y, r1y, u);
    nextA.outX = q0x;
    nextA.outY = q0y;
    nextB.inX = q2x;
    nextB.inY = q2y;
    inserted = {
      x: sx,
      y: sy,
      inX: r0x,
      inY: r0y,
      outX: r1x,
      outY: r1y,
      smooth: true
    };
  }
  next.splice(startIndex + 1, 0, inserted);
  return next;
}

/* ─────────────────────────── bounds + SVG markup ─────────────────────────── */

/**
 * Bounds covering anchors and both control handles, padded on every side.
 * @param {unknown} points
 * @param {unknown} [pad]
 * @returns {{ minX: number, minY: number, width: number, height: number }}
 */
export function computeVectorBounds(points, pad = 16) {
  const pts = normalizePoints(points);
  const padding = Math.max(0, finite(pad, 16));
  if (!pts.length) {
    return { minX: -padding, minY: -padding, width: padding * 2, height: padding * 2 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    for (const [cx, cy] of [[p.x, p.y], [p.inX, p.inY], [p.outX, p.outY]]) {
      if (cx < minX) minX = cx;
      if (cy < minY) minY = cy;
      if (cx > maxX) maxX = cx;
      if (cy > maxY) maxY = cy;
    }
  }
  return {
    minX: minX - padding,
    minY: minY - padding,
    width: maxX - minX + padding * 2,
    height: maxY - minY + padding * 2
  };
}

/**
 * Builds a self-contained inline SVG for a vector path. Every dynamic
 * attribute value is escaped through `escapeHtml`.
 * @param {{
 *   points?: unknown,
 *   closed?: boolean,
 *   stroke?: unknown,
 *   strokeWidth?: unknown,
 *   fill?: unknown,
 *   label?: unknown,
 *   nodeId?: unknown
 * }} [options]
 * @returns {string}
 */
export function buildVectorSvgMarkup({
  points = [],
  closed = false,
  stroke = '#181818',
  strokeWidth = 2.5,
  fill = 'none',
  label = 'Vector Path',
  nodeId = null
} = {}) {
  const pts = Array.isArray(points) ? points : [];
  const isClosed = Boolean(closed);
  const bounds = computeVectorBounds(pts, 16);
  const d = pointsToSvgPath(pts, { closed: isClosed, precision: 2 });
  const viewBox = [bounds.minX, bounds.minY, bounds.width, bounds.height]
    .map((n) => formatNumber(n, 2))
    .join(' ');
  const width = formatNumber(bounds.width, 2);
  const height = formatNumber(bounds.height, 2);
  const svgAttrs = [
    'xmlns="http://www.w3.org/2000/svg"',
    `viewBox="${escapeHtml(viewBox)}"`,
    `width="${escapeHtml(width)}"`,
    `height="${escapeHtml(height)}"`,
    'data-vector="true"',
    `data-vector-closed="${isClosed ? 'true' : 'false'}"`
  ];
  if (nodeId !== null && nodeId !== undefined && String(nodeId) !== '') {
    svgAttrs.push(`data-node-id="${escapeHtml(nodeId)}"`);
  }
  svgAttrs.push(`data-label="${escapeHtml(label)}"`);
  const pathAttrs = [
    `d="${escapeHtml(d)}"`,
    `fill="${escapeHtml(fill)}"`,
    `stroke="${escapeHtml(stroke)}"`,
    `stroke-width="${escapeHtml(strokeWidth)}"`,
    'stroke-linecap="round"',
    'stroke-linejoin="round"'
  ];
  return `<svg ${svgAttrs.join(' ')}><path ${pathAttrs.join(' ')} /></svg>`;
}
