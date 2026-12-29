import test from 'node:test';
import assert from 'node:assert/strict';

import { escapeHtml } from '../WebEngine/src/codegen.js';
import { jsxToSafeHtml, parseJsxComponentModule } from '../WebEngine/src/jsx-parser.js';
import { PaperDocument } from '../WebEngine/src/document.js';
import {
  buildVectorSvgMarkup,
  computeVectorBounds,
  createAnchor,
  hitTestVector,
  insertAnchorOnSegment,
  moveAnchor,
  moveHandle,
  parseSvgPathToPoints,
  pointsToSvgPath,
  smoothPolylineToBezier
} from '../WebEngine/src/vector-pen.js';
import {
  ICON_PACK,
  UI_KIT_COMPONENTS,
  renderIconSvg,
  searchIcons
} from '../WebEngine/src/kits.js';

/* ───────────────────────────── vector-pen.js ───────────────────────────── */

function cubicAt(p0, p1, p2, p3, t) {
  const mt = 1 - t;
  return {
    x: mt ** 3 * p0.x + 3 * mt ** 2 * t * p1.x + 3 * mt * t ** 2 * p2.x + t ** 3 * p3.x,
    y: mt ** 3 * p0.y + 3 * mt ** 2 * t * p1.y + 3 * mt * t ** 2 * p2.y + t ** 3 * p3.y
  };
}

function assertClose(actual, expected, epsilon = 1e-9, message = '') {
  assert.ok(Math.abs(actual - expected) <= epsilon, `${message} expected ${expected}, got ${actual}`);
}

test('vector-pen: anchors are created with collapsed or symmetric handles', () => {
  const corner = createAnchor(10, 20);
  assert.deepEqual(corner, {
    x: 10,
    y: 20,
    inX: 10,
    inY: 20,
    outX: 10,
    outY: 20,
    smooth: false
  });

  const smooth = createAnchor(10, 20, 4, -2);
  assert.deepEqual(smooth, {
    x: 10,
    y: 20,
    inX: 6,
    inY: 22,
    outX: 14,
    outY: 18,
    smooth: true
  });
});

test('vector-pen: moveAnchor translates anchor and handles without mutating input', () => {
  const original = createAnchor(50, 60, 10, 5);
  const snapshot = structuredClone(original);
  const moved = moveAnchor(original, 80, 100);
  assert.deepEqual(original, snapshot);
  assert.deepEqual(moved, {
    x: 80,
    y: 100,
    inX: 70,
    inY: 95,
    outX: 90,
    outY: 105,
    smooth: true
  });
});

test('vector-pen: moveHandle mirrors smooth handles unless symmetry is broken', () => {
  const anchor = createAnchor(100, 100, 20, 0); // in 80,100 · out 120,100
  const original = structuredClone(anchor);

  const movedOut = moveHandle(anchor, 'out', 130, 110);
  assert.deepEqual(anchor, original);
  assert.deepEqual(movedOut, {
    x: 100,
    y: 100,
    inX: 70,
    inY: 90,
    outX: 130,
    outY: 110,
    smooth: true
  });

  const movedIn = moveHandle(anchor, 'in', 60, 130);
  assert.deepEqual(movedIn, {
    x: 100,
    y: 100,
    inX: 60,
    inY: 130,
    outX: 140,
    outY: 70,
    smooth: true
  });

  const broken = moveHandle(anchor, 'out', 130, 110, { breakSymmetry: true });
  assert.deepEqual(broken, {
    x: 100,
    y: 100,
    inX: 80,
    inY: 100,
    outX: 130,
    outY: 110,
    smooth: false
  });

  const corner = createAnchor(10, 10);
  const cornerMoved = moveHandle(corner, 'out', 40, 50);
  assert.equal(cornerMoved.inX, 10);
  assert.equal(cornerMoved.inY, 10);
  assert.equal(cornerMoved.smooth, false);

  assert.throws(() => moveHandle(anchor, 'side', 0, 0), /in.*out/);
});

test('vector-pen: pointsToSvgPath emits minimal M/L/C/Z commands with precision', () => {
  const line = [createAnchor(0, 0), createAnchor(40, 0), createAnchor(40, 30)];
  assert.equal(pointsToSvgPath(line), 'M 0 0 L 40 0 L 40 30');
  assert.equal(pointsToSvgPath(line, { closed: true }), 'M 0 0 L 40 0 L 40 30 Z');
  assert.equal(pointsToSvgPath([]), '');
  assert.equal(pointsToSvgPath([createAnchor(1.2345, -0.00001)], { precision: 2 }), 'M 1.23 0');

  const curve = [
    { x: 0, y: 0, inX: 0, inY: 0, outX: 10, outY: 20, smooth: false },
    { x: 40, y: 0, inX: 30, inY: 20, outX: 40, outY: 0, smooth: false }
  ];
  assert.equal(pointsToSvgPath(curve), 'M 0 0 C 10 20 30 20 40 0');

  const closedCurve = [
    { x: 0, y: 0, inX: -10, inY: 0, outX: 10, outY: 0, smooth: true },
    { x: 20, y: 0, inX: 10, inY: 0, outX: 30, outY: 0, smooth: true }
  ];
  const d = pointsToSvgPath(closedCurve, { closed: true });
  assert.ok(d.startsWith('M 0 0 C 10 0 10 0 20 0 C 30 0 -10 0 0 0 Z'), d);
});

test('vector-pen: parseSvgPathToPoints parses absolute and relative M/L/H/V/Z paths', () => {
  const absolute = parseSvgPathToPoints('M 10 10 L 30 10 L 30 40 Z');
  assert.equal(absolute.closed, true);
  assert.equal(absolute.points.length, 3);
  assert.deepEqual(absolute.points.map((p) => [p.x, p.y]), [[10, 10], [30, 10], [30, 40]]);
  assert.ok(absolute.points.every((p) => p.inX === p.x && p.inY === p.y && p.outX === p.x && p.outY === p.y && !p.smooth));
  assert.equal(pointsToSvgPath(absolute.points, { closed: absolute.closed }), 'M 10 10 L 30 10 L 30 40 Z');

  const relative = parseSvgPathToPoints('m 10 10 l 20 0 l 0 30 z');
  assert.equal(relative.closed, true);
  assert.deepEqual(relative.points.map((p) => [p.x, p.y]), [[10, 10], [30, 10], [30, 40]]);

  const hv = parseSvgPathToPoints('M0 0H20V15h5v5');
  assert.equal(hv.closed, false);
  assert.deepEqual(hv.points.map((p) => [p.x, p.y]), [[0, 0], [20, 0], [20, 15], [25, 15], [25, 20]]);

  const compact = parseSvgPathToPoints('M0,0L10-5');
  assert.deepEqual(compact.points.map((p) => [p.x, p.y]), [[0, 0], [10, -5]]);

  assert.deepEqual(parseSvgPathToPoints(''), { points: [], closed: false });
  assert.throws(() => parseSvgPathToPoints('M 0 0 A 5 5 0 0 1 10 10'), /Unsupported SVG path command/);
});

test('vector-pen: parseSvgPathToPoints parses cubic, smooth, and quadratic curves', () => {
  const cubic = parseSvgPathToPoints('M 10 10 C 20 0 40 0 50 10');
  assert.equal(cubic.closed, false);
  assert.equal(cubic.points.length, 2);
  assert.deepEqual(
    { outX: cubic.points[0].outX, outY: cubic.points[0].outY, inX: cubic.points[1].inX, inY: cubic.points[1].inY },
    { outX: 20, outY: 0, inX: 40, inY: 0 }
  );
  assert.equal(pointsToSvgPath(cubic.points), 'M 10 10 C 20 0 40 0 50 10');

  // Relative cubic, then smooth cubic reflects the previous second control.
  const relative = parseSvgPathToPoints('m 0 0 c 0 10 10 10 10 0 s 10 -10 10 0');
  assert.equal(relative.points.length, 3);
  assert.deepEqual([relative.points[0].outX, relative.points[0].outY], [0, 10]);
  assert.deepEqual([relative.points[1].inX, relative.points[1].inY], [10, 10]);
  assert.deepEqual([relative.points[1].outX, relative.points[1].outY], [10, -10]);
  assert.deepEqual([relative.points[2].x, relative.points[2].y], [20, 0]);
  assert.deepEqual([relative.points[2].inX, relative.points[2].inY], [20, -10]);

  // Absolute S with no preceding cubic keeps its first control on the current point.
  const bareS = parseSvgPathToPoints('M 0 0 S 10 10 20 0');
  assert.deepEqual([bareS.points[0].outX, bareS.points[0].outY], [0, 0]);

  // Quadratics convert exactly to cubic handles.
  const quad = parseSvgPathToPoints('M 0 0 Q 10 20 20 0');
  assert.equal(quad.points.length, 2);
  assertClose(quad.points[0].outX, 20 / 3, 1e-9);
  assertClose(quad.points[0].outY, 40 / 3, 1e-9);
  assertClose(quad.points[1].inX, 40 / 3, 1e-9);
  assertClose(quad.points[1].inY, 40 / 3, 1e-9);
  const qMid = cubicAt(
    { x: 0, y: 0 },
    { x: quad.points[0].outX, y: quad.points[0].outY },
    { x: quad.points[1].inX, y: quad.points[1].inY },
    { x: 20, y: 0 },
    0.5
  );
  assertClose(qMid.x, 10, 1e-9);
  assertClose(qMid.y, 10, 1e-9);
  assert.ok(pointsToSvgPath(quad.points).includes(' C '));

  // Relative T reflection.
  const tPath = parseSvgPathToPoints('M 0 0 Q 10 20 20 0 t 20 0');
  assert.equal(tPath.points.length, 3);
  assert.deepEqual([tPath.points[2].x, tPath.points[2].y], [40, 0]);
});

test('vector-pen: pointsToSvgPath <-> parseSvgPathToPoints round-trips closed smooth curves', () => {
  const points = [
    createAnchor(50, 10, 20, 0),
    createAnchor(90, 50, 0, 20),
    createAnchor(50, 90, -20, 0)
  ];
  const d = pointsToSvgPath(points, { closed: true });
  assert.ok(d.includes(' C '));
  assert.ok(d.endsWith(' Z'));
  const parsed = parseSvgPathToPoints(d);
  assert.equal(parsed.closed, true);
  assert.equal(parsed.points.length, points.length);
  assert.deepEqual(parsed.points, points);

  const openCornerCurve = [
    { x: 0, y: 0, inX: 0, inY: 0, outX: 0, outY: 30, smooth: false },
    { x: 60, y: 0, inX: 60, inY: 30, outX: 60, outY: 0, smooth: false }
  ];
  assert.deepEqual(parseSvgPathToPoints(pointsToSvgPath(openCornerCurve)).points, openCornerCurve);
});

test('vector-pen: smoothPolylineToBezier reduces freehand points and creates smooth handles', () => {
  const straight = [];
  for (let i = 0; i <= 40; i += 1) {
    straight.push({ x: i * 5, y: (i % 2 === 0 ? 0.4 : -0.4) });
  }
  const lineAnchors = smoothPolylineToBezier(straight, { tolerance: 2.5 });
  assert.equal(lineAnchors.length, 2);
  assert.ok(lineAnchors.every((a) => !a.smooth && a.inX === a.x && a.outX === a.x));
  assert.equal(pointsToSvgPath(lineAnchors), 'M 0 0.4 L 200 0.4');

  const wave = [];
  for (let i = 0; i <= 120; i += 1) {
    const x = i * 3;
    wave.push({ x, y: Math.sin(i / 9) * 24 });
  }
  const rawSnapshot = structuredClone(wave);
  const curve = smoothPolylineToBezier(wave, { tolerance: 2.5 });
  assert.deepEqual(wave, rawSnapshot);
  assert.ok(curve.length >= 4);
  assert.ok(curve.length < wave.length / 3, `expected curve reduction, got ${curve.length} of ${wave.length}`);
  assert.ok(curve.every((a) => a.smooth));
  assert.ok(curve.every((a) => a.inX !== a.x || a.inY !== a.y || a.outX !== a.x || a.outY !== a.y));
  assert.ok(pointsToSvgPath(curve).includes(' C '));

  // Higher tolerance simplifies at least as aggressively as a lower one.
  const coarse = smoothPolylineToBezier(wave, { tolerance: 12 });
  assert.ok(coarse.length <= curve.length);

  const ring = [];
  for (let i = 0; i < 12; i += 1) {
    const angle = (i / 12) * Math.PI * 2;
    ring.push({ x: Math.cos(angle) * 60 + i * 0.01, y: Math.sin(angle) * 60 });
  }
  const closed = smoothPolylineToBezier(ring, { tolerance: 2, closed: true });
  assert.ok(closed.length >= 4);
  assert.ok(closed.every((a) => a.smooth));
  const closedPath = pointsToSvgPath(closed, { closed: true });
  assert.ok(closedPath.endsWith(' Z'));
  assert.ok(closedPath.includes(' C '));

  assert.deepEqual(smoothPolylineToBezier([]), []);
  assert.equal(smoothPolylineToBezier([{ x: 1, y: 2 }]).length, 1);
  const tupleInput = smoothPolylineToBezier([[0, 0], [10, 10], [20, 0]]);
  assert.equal(tupleInput.length, 3);
  assert.ok(tupleInput.every((a) => Number.isFinite(a.x) && Number.isFinite(a.y)));
});

test('vector-pen: insertAnchorOnSegment preserves cubic geometry with De Casteljau', () => {
  const arch = [
    { x: 0, y: 0, inX: 0, inY: 0, outX: 0, outY: 60, smooth: false },
    { x: 100, y: 0, inX: 100, inY: 60, outX: 100, outY: 0, smooth: false }
  ];
  const snapshot = structuredClone(arch);
  const split = insertAnchorOnSegment(arch, 0, 0.5);
  assert.deepEqual(arch, snapshot);
  assert.equal(split.length, 3);
  assert.deepEqual(split[1], {
    x: 50,
    y: 45,
    inX: 25,
    inY: 45,
    outX: 75,
    outY: 45,
    smooth: true
  });
  assert.deepEqual([split[0].outX, split[0].outY], [0, 30]);
  assert.deepEqual([split[2].inX, split[2].inY], [100, 30]);

  // Compare the original curve against the two subdivided cubic halves.
  for (const t of [0, 0.15, 0.25, 0.4, 0.5, 0.65, 0.8, 0.95, 1]) {
    const before = cubicAt(arch[0], { x: arch[0].outX, y: arch[0].outY }, { x: arch[1].inX, y: arch[1].inY }, arch[1], t);
    const left = t <= 0.5;
    const s = left ? t * 2 : (t - 0.5) * 2;
    const a = left ? split[0] : split[1];
    const b = left ? split[1] : split[2];
    const after = cubicAt(a, { x: a.outX, y: a.outY }, { x: b.inX, y: b.inY }, b, s);
    assertClose(after.x, before.x, 1e-9, `x at t=${t}`);
    assertClose(after.y, before.y, 1e-9, `y at t=${t}`);
  }

  // Non-midpoint split still lies on the original curve.
  const quarter = insertAnchorOnSegment(arch, 0, 0.25);
  const expectedQuarter = cubicAt(arch[0], { x: arch[0].outX, y: arch[0].outY }, { x: arch[1].inX, y: arch[1].inY }, arch[1], 0.25);
  assertClose(quarter[1].x, expectedQuarter.x, 1e-9);
  assertClose(quarter[1].y, expectedQuarter.y, 1e-9);

  // Straight segments get a clean corner anchor rather than spurious handles.
  const through = insertAnchorOnSegment([createAnchor(0, 0), createAnchor(100, 0)], 0, 0.5);
  assert.equal(through.length, 3);
  assert.deepEqual(through[1], {
    x: 50,
    y: 0,
    inX: 50,
    inY: 0,
    outX: 50,
    outY: 0,
    smooth: false
  });
  assert.equal(pointsToSvgPath(through), 'M 0 0 L 50 0 L 100 0');

  // Closing segment: index points.length - 1, new anchor appended, first handle updated.
  const closedCurve = [
    { x: 0, y: 0, inX: -100, inY: 0, outX: 0, outY: 50, smooth: false },
    { x: 100, y: 50, inX: 100, inY: 50, outX: 100, outY: 50, smooth: false },
    { x: 0, y: 100, inX: 0, inY: 100, outX: -100, outY: 100, smooth: false }
  ];
  const closedSplit = insertAnchorOnSegment(closedCurve, 2, 0.5, true);
  assert.equal(closedSplit.length, 4);
  // Closing curve P0=(0,100) P1=(-100,100) P2=(-100,0) P3=(0,0) splits at (-75,50).
  assert.deepEqual(closedSplit[3], {
    x: -75,
    y: 50,
    inX: -75,
    inY: 75,
    outX: -75,
    outY: 25,
    smooth: true
  });
  assert.deepEqual([closedSplit[0].inX, closedSplit[0].inY], [-50, 0]);
  assert.deepEqual([closedCurve[2].outX, closedCurve[2].outY], [-100, 100]);
  assert.equal(closedCurve.length, 3);

  assert.throws(() => insertAnchorOnSegment(arch, 2, 0.5), RangeError);
  assert.throws(() => insertAnchorOnSegment(arch, -1, 0.5), RangeError);
});

test('vector-pen: hitTestVector resolves anchors, handles, and segments', () => {
  const anchors = [
    createAnchor(0, 0),
    createAnchor(100, 0),
    createAnchor(100, 100),
    createAnchor(0, 100)
  ];
  anchors[0].outX = 20;
  anchors[0].outY = -20;
  anchors[0].smooth = false;

  assert.deepEqual(hitTestVector(anchors, 2, 1, { radius: 10 }), {
    kind: 'anchor',
    index: 0,
    point: { x: 0, y: 0 }
  });
  assert.equal(hitTestVector(anchors, 200, 200, { radius: 10 }), null);

  const handleHit = hitTestVector(anchors, 21, -19, { radius: 8 });
  assert.equal(handleHit.kind, 'out');
  assert.equal(handleHit.index, 0);
  assert.deepEqual(handleHit.point, { x: 20, y: -20 });

  const square = [
    createAnchor(0, 0),
    createAnchor(100, 0),
    createAnchor(100, 100),
    createAnchor(0, 100)
  ];
  const segmentHit = hitTestVector(square, 50, 2, { radius: 6 });
  assert.equal(segmentHit.kind, 'segment');
  assert.equal(segmentHit.index, 0);
  assertClose(segmentHit.point.x, 50, 1e-6);
  assertClose(segmentHit.point.y, 0, 1e-9);
  assertClose(segmentHit.t, 0.5, 1e-6);

  // Closed paths include the closing segment at index points.length - 1.
  const closingHit = hitTestVector(square, 2, 50, { radius: 6, closed: true });
  assert.equal(closingHit.index, 3);
  assertClose(closingHit.point.x, 0, 1e-9);
  assertClose(closingHit.point.y, 50, 1e-6);
  assert.equal(hitTestVector(square, 2, 50, { radius: 6, closed: false }), null);

  // Radius limits hits.
  assert.equal(hitTestVector(square, 50, 12, { radius: 6 }), null);
  assert.equal(hitTestVector(square, 50, 12, { radius: 20 }).kind, 'segment');

  // Anchor priority beats a nearby segment, and collapsed handles are not handles.
  assert.equal(hitTestVector(square, 98, 2, { radius: 10 }).kind, 'anchor');
  assert.equal(hitTestVector(square, 0, 0, { radius: 10 }).kind, 'anchor');
  assert.equal(hitTestVector(square, 20, 0, { radius: 10 }).kind, 'segment');

  // Curved segments are tested against the cubic, not the chord.
  const curved = [
    { x: 0, y: 0, inX: 0, inY: 0, outX: 0, outY: 100, smooth: false },
    { x: 100, y: 0, inX: 100, inY: 100, outX: 100, outY: 0, smooth: false }
  ];
  const onCurve = hitTestVector(curved, 50, 75, { radius: 6 });
  assert.equal(onCurve.kind, 'segment');
  assertClose(onCurve.point.x, 50, 0.5);
  assertClose(onCurve.point.y, 75, 1.5);
  assert.equal(hitTestVector(curved, 50, 10, { radius: 6 }), null);

  // In-handle hit.
  const smoothAnchor = createAnchor(100, 100, 30, 0);
  const inHit = hitTestVector([smoothAnchor], 68, 100, { radius: 5 });
  assert.equal(inHit.kind, 'in');
  assert.equal(inHit.index, 0);
});

test('vector-pen: computeVectorBounds covers anchors and control handles plus padding', () => {
  const points = [
    { x: 10, y: 20, inX: 0, inY: 20, outX: 60, outY: -5, smooth: false },
    { x: 30, y: 80, inX: 30, inY: 80, outX: 30, outY: 80, smooth: false }
  ];
  assert.deepEqual(computeVectorBounds(points, 0), {
    minX: 0,
    minY: -5,
    width: 60,
    height: 85
  });
  assert.deepEqual(computeVectorBounds(points, 16), {
    minX: -16,
    minY: -21,
    width: 92,
    height: 117
  });
  const empty = computeVectorBounds([], 8);
  assert.equal(empty.width, 16);
  assert.equal(empty.height, 16);
  assert.ok(Number.isFinite(empty.minX));
});

test('vector-pen: buildVectorSvgMarkup renders self-contained SVG and escapes every attribute', () => {
  const points = [createAnchor(10, 10), createAnchor(50, 10), createAnchor(50, 50)];
  const html = buildVectorSvgMarkup({
    points,
    closed: true,
    stroke: '#181818',
    strokeWidth: 2.5,
    fill: 'none',
    label: 'Hero Squiggle',
    nodeId: 'vec-1'
  });
  assert.ok(html.startsWith('<svg '));
  assert.ok(html.endsWith('</svg>'));
  assert.ok(html.includes('viewBox="'));
  assert.ok(html.includes('data-vector="true"'));
  assert.ok(html.includes('data-vector-closed="true"'));
  assert.ok(html.includes('data-node-id="vec-1"'));
  assert.ok(html.includes('data-label="Hero Squiggle"'));
  assert.ok(html.includes('<path d="M 10 10 L 50 10 L 50 50 Z"'));
  assert.ok(html.includes('fill="none"'));
  assert.ok(html.includes('stroke="#181818"'));
  assert.ok(html.includes('stroke-width="2.5"'));
  assert.ok(html.includes('stroke-linecap="round"'));
  assert.ok(html.includes('stroke-linejoin="round"'));

  const open = buildVectorSvgMarkup({ points, closed: false, label: 'Open' });
  assert.ok(open.includes('data-vector-closed="false"'));
  assert.equal(open.includes('data-node-id'), false);

  const maliciousLabel = '"><script>alert("xss")</script>';
  const maliciousNode = 'n" onload="alert(1)';
  const maliciousStroke = '" onmouseover="alert(2)';
  const maliciousFill = '"><img src=x onerror=alert(3)>';
  const safe = buildVectorSvgMarkup({
    points,
    label: maliciousLabel,
    nodeId: maliciousNode,
    stroke: maliciousStroke,
    fill: maliciousFill,
    strokeWidth: '2" onfocus="alert(4)'
  });
  assert.ok(safe.includes(`data-label="${escapeHtml(maliciousLabel)}"`));
  assert.ok(safe.includes(`data-node-id="${escapeHtml(maliciousNode)}"`));
  assert.equal(safe.includes('<script'), false);
  assert.equal(safe.includes('<img'), false);
  assert.equal(safe.includes('onload="'), false);
  assert.equal(safe.includes('onmouseover="'), false);
  assert.equal(safe.includes('onerror="'), false);
  assert.equal(safe.includes('onfocus="'), false);
  assert.equal((safe.match(/<svg\b/g) || []).length, 1);
  assert.equal((safe.match(/<path\b/g) || []).length, 1);
});

/* ───────────────────────────── kits.js ───────────────────────────── */

const REQUIRED_ICON_IDS = [
  'home', 'search', 'plus', 'x', 'check', 'chevron-right', 'chevron-down',
  'arrow-right', 'arrow-up-right', 'menu', 'settings', 'sliders', 'sparkles',
  'wand', 'layers', 'grid', 'columns', 'pen-tool', 'palette', 'sun', 'moon',
  'bell', 'mail', 'message-circle', 'heart', 'star', 'bookmark', 'share',
  'download', 'upload', 'copy', 'trash', 'edit', 'eye', 'lock', 'unlock',
  'user', 'users', 'folder', 'file', 'image', 'video', 'play', 'pause',
  'volume', 'zap', 'flame', 'globe', 'terminal', 'code', 'cpu', 'database',
  'cloud', 'wifi', 'calendar', 'clock', 'map-pin', 'credit-card',
  'shopping-bag', 'tag', 'filter', 'refresh', 'external-link', 'info',
  'alert-circle', 'check-circle', 'shield', 'key', 'link', 'paperclip',
  'send', 'command'
];

const REQUIRED_CATEGORIES = ['Navigation', 'UI', 'Media', 'Commerce', 'Dev', 'Communication', 'Layout', 'Files'];

test('kits: ICON_PACK has 70+ unique icons across all eight categories', () => {
  assert.ok(ICON_PACK.length >= 70);
  assert.equal(ICON_PACK.length, REQUIRED_ICON_IDS.length);
  const ids = ICON_PACK.map((icon) => icon.id);
  assert.equal(new Set(ids).size, ids.length, 'icon ids must be unique');
  assert.equal(new Set(ICON_PACK.map((icon) => icon.name)).size, ICON_PACK.length, 'icon names must be unique');
  for (const id of REQUIRED_ICON_IDS) assert.ok(ids.includes(id), `missing icon: ${id}`);

  for (const category of REQUIRED_CATEGORIES) {
    assert.ok(ICON_PACK.some((icon) => icon.category === category), `missing category: ${category}`);
  }
  for (const icon of ICON_PACK) {
    assert.match(icon.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assert.ok(icon.name.length > 0);
    assert.ok(Array.isArray(icon.tags) && icon.tags.length > 0);
    assert.ok(icon.body.length > 0);
    assert.ok(icon.svg.startsWith('<svg '), `${icon.id} svg missing`);
  }
});

test('kits: every icon renders clean, valid 24x24 stroke SVG markup', () => {
  for (const icon of ICON_PACK) {
    assert.ok(icon.svg.includes('stroke-width="2"'), `${icon.id} pack svg should use 2px stroke`);
    const svg = renderIconSvg(icon.id);
    assert.ok(svg.startsWith('<svg '), icon.id);
    assert.ok(svg.endsWith('</svg>'), icon.id);
    assert.ok(svg.includes('viewBox="0 0 24 24"'), icon.id);
    assert.ok(svg.includes('fill="none"'), icon.id);
    assert.ok(svg.includes('stroke="currentColor"'), icon.id);
    assert.ok(svg.includes('stroke-linecap="round"'), icon.id);
    assert.ok(svg.includes('stroke-linejoin="round"'), icon.id);
    assert.ok(svg.includes('width="20"') && svg.includes('height="20"'), icon.id);
    assert.ok(svg.includes('stroke-width="1.8"'), icon.id);
    assert.ok(icon.svg.includes('stroke="currentColor"') && icon.svg.includes('fill="none"'), icon.id);
    // Every icon body is built from self-closing vector primitives.
    assert.match(icon.body, /^<(?:path|circle|rect|line|polyline|polygon|ellipse)\b/, icon.id);
    assert.equal(icon.body.includes('<script'), false, icon.id);
    assert.equal(/<g\b/.test(icon.body), false, `${icon.id} should stay a flat stroke icon`);
    const opened = (icon.body.match(/<(?:path|circle|rect|line|polyline|polygon|ellipse)\b/g) || []).length;
    const closed = (icon.body.match(/\/>/g) || []).length;
    assert.equal(opened, closed, `${icon.id} has unbalanced primitives`);
  }

  const custom = renderIconSvg('sparkles', { size: 32, color: '#FF5500', strokeWidth: 2.25 });
  assert.ok(custom.includes('width="32"') && custom.includes('height="32"'));
  assert.ok(custom.includes('stroke="#FF5500"'));
  assert.ok(custom.includes('stroke-width="2.25"'));

  const escaped = renderIconSvg('home', { color: '"><script>alert(1)</script>' });
  assert.equal(escaped.includes('<script>'), false);
  assert.ok(escaped.includes('stroke="&quot;&gt;&lt;script&gt;'));
  assert.equal(renderIconSvg('does-not-exist'), '');
  assert.equal(renderIconSvg(''), '');
});

test('kits: searchIcons filters by query, tags, and category', () => {
  assert.equal(searchIcons().length, ICON_PACK.length);
  assert.equal(searchIcons('', 'Navigation').length, 9);

  const navigation = searchIcons('arrow', 'Navigation');
  assert.ok(navigation.some((icon) => icon.id === 'arrow-right'));
  assert.ok(navigation.some((icon) => icon.id === 'arrow-up-right'));
  assert.ok(navigation.every((icon) => icon.category === 'Navigation'));

  const arrows = searchIcons('arrow');
  assert.ok(arrows.some((icon) => icon.id === 'download'));
  assert.ok(arrows.some((icon) => icon.id === 'upload'));

  assert.deepEqual(searchIcons('CHEVRON').map((icon) => icon.id).sort(), ['chevron-down', 'chevron-right']);
  assert.deepEqual(searchIcons('message circle').map((icon) => icon.id), ['message-circle']);
  assert.ok(searchIcons('dark').some((icon) => icon.id === 'moon'));
  assert.ok(searchIcons('house').some((icon) => icon.id === 'home'));
  assert.deepEqual(searchIcons('', 'Files').map((icon) => icon.id).sort(), [
    'calendar', 'clock', 'copy', 'download', 'edit', 'file', 'folder', 'trash', 'upload', 'user', 'users'
  ]);
  assert.deepEqual(searchIcons('arrow', 'Files').map((icon) => icon.id), ['download', 'upload']);
  assert.equal(searchIcons('zzzzzz').length, 0);
  assert.equal(searchIcons('', 'Unknown').length, 0);
  assert.equal(searchIcons('search', 'all').length, 1);
  assert.equal(searchIcons('menu', 'navigation')[0].id, 'menu');
});

/* ───────────────────────── UI kit components ───────────────────────── */

const KIT_EXPECTATIONS = [
  {
    name: 'KitButton',
    props: ['label', 'variant', 'size'],
    controls: { variant: { control: 'select', options: ['primary', 'secondary', 'ghost'] }, size: { control: 'select', options: ['sm', 'md', 'lg'] } },
    defaults: { label: 'Button', variant: 'primary', size: 'md' }
  },
  {
    name: 'KitBadge',
    props: ['label', 'tone'],
    controls: { tone: { control: 'select', options: ['neutral', 'accent', 'success', 'warning'] } },
    defaults: { label: 'Badge', tone: 'neutral' }
  },
  {
    name: 'KitInput',
    props: ['label', 'placeholder', 'helper'],
    controls: {},
    defaults: { label: 'Email address', placeholder: 'you@example.com', helper: 'We only use this for receipts and updates.' }
  },
  {
    name: 'KitCard',
    props: ['title', 'subtitle', 'badge'],
    controls: {},
    defaults: { title: 'Design system card', subtitle: 'A calm surface for grouped content and actions.', badge: 'New' },
    slots: ['footer']
  },
  {
    name: 'KitSwitch',
    props: ['label', 'description', 'checked'],
    controls: { checked: { control: 'toggle' } },
    defaults: { label: 'Notifications', description: 'Get a quiet summary of activity each morning.', checked: true }
  },
  {
    name: 'KitTabs',
    props: ['tab1', 'tab2', 'tab3', 'activeIndex'],
    controls: { activeIndex: { control: 'select', options: ['0', '1', '2'] } },
    defaults: { tab1: 'Overview', tab2: 'Activity', tab3: 'Settings', activeIndex: 0 }
  },
  {
    name: 'KitAlert',
    props: ['title', 'message', 'tone'],
    controls: { tone: { control: 'select', options: ['info', 'success', 'warning', 'danger'] } },
    defaults: { title: 'Heads up', message: 'Changes are saved to your project automatically.', tone: 'info' }
  },
  {
    name: 'KitAvatar',
    props: ['initials', 'name', 'role', 'status'],
    controls: { status: { control: 'select', options: ['online', 'away', 'busy', 'offline'] } },
    defaults: { initials: 'AR', name: 'Ava Rivera', role: 'Product Designer', status: 'online' }
  }
];

test('kits: UI_KIT_COMPONENTS exposes eight documented, tokenized JSX modules', () => {
  assert.equal(UI_KIT_COMPONENTS.length, 8);
  assert.equal(new Set(UI_KIT_COMPONENTS.map((entry) => entry.id)).size, 8);
  assert.equal(new Set(UI_KIT_COMPONENTS.map((entry) => entry.name)).size, 8);
  assert.deepEqual(UI_KIT_COMPONENTS.map((entry) => entry.name), KIT_EXPECTATIONS.map((entry) => entry.name));

  for (let i = 0; i < UI_KIT_COMPONENTS.length; i += 1) {
    const entry = UI_KIT_COMPONENTS[i];
    const expected = KIT_EXPECTATIONS[i];
    assert.equal(entry.name, expected.name);
    assert.equal(entry.id, entry.name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase());
    assert.ok(entry.category.length > 0);
    assert.ok(entry.desc.length > 0);
    assert.ok(entry.jsx.includes('export function ' + entry.name));
    assert.ok(entry.jsx.includes('var(--color-'), `${entry.name} should use CSS color tokens`);
    assert.ok(/@param\s+/.test(entry.jsx), `${entry.name} should document props`);
    assert.ok(entry.jsx.includes('@control'), `${entry.name} should declare inspector controls`);
  }
});

test('kits: every UI component parses statically with rich prop metadata', () => {
  for (let i = 0; i < UI_KIT_COMPONENTS.length; i += 1) {
    const entry = UI_KIT_COMPONENTS[i];
    const expected = KIT_EXPECTATIONS[i];
    const parsed = parseJsxComponentModule(entry.jsx);
    assert.equal(parsed.name, entry.name);
    assert.deepEqual(parsed.props, expected.props, entry.name);
    assert.deepEqual(parsed.defaults, expected.defaults, entry.name);
    assert.deepEqual(parsed.slots, expected.slots || [], entry.name);
    assert.ok(parsed.jsx.startsWith('<'), `${entry.name} jsx`);
    assert.ok(parsed.jsx.endsWith('>'), `${entry.name} jsx`);
    assert.equal(parsed.jsx.includes('export function'), false, `${entry.name} should return JSX only`);

    assert.deepEqual(Object.keys(parsed.propMeta).sort(), [...expected.props].sort(), entry.name);
    for (const prop of expected.props) {
      const meta = parsed.propMeta[prop];
      assert.ok(meta, `${entry.name}.${prop} propMeta missing`);
      assert.ok(meta.description.length > 0, `${entry.name}.${prop} description missing`);
      assert.ok(meta.control, `${entry.name}.${prop} control missing`);
      assert.deepEqual(meta.defaultValue, expected.defaults[prop], `${entry.name}.${prop} default`);
    }
    for (const [prop, controlExpectation] of Object.entries(expected.controls)) {
      const meta = parsed.propMeta[prop];
      assert.equal(meta.control, controlExpectation.control, `${entry.name}.${prop} control`);
      if (controlExpectation.options) {
        assert.deepEqual(meta.options, controlExpectation.options, `${entry.name}.${prop} options`);
      }
    }
    const checkedExpectedType = entry.name === 'KitTabs' ? 'number' : entry.name === 'KitSwitch' ? 'boolean' : null;
    if (checkedExpectedType) {
      const key = entry.name === 'KitTabs' ? 'activeIndex' : 'checked';
      assert.equal(parsed.propMeta[key].type, checkedExpectedType);
    }
  }
});

test('kits: every UI component renders safely with defaults and without unresolved values', () => {
  const components = UI_KIT_COMPONENTS.map((entry) => ({
    id: entry.id,
    name: entry.name,
    jsx: entry.jsx
  }));

  const expectedMarkup = {
    KitButton: ['<button', '>Button</button>'],
    KitBadge: ['<span', '>Badge</span>', 'text-transform: uppercase'],
    KitInput: ['<label', '<input', 'placeholder="you@example.com"', 'We only use this for receipts and updates.'],
    KitCard: ['<article', '<header', '<footer', 'Design system card', 'A calm surface for grouped content and actions.', 'Footer slot'],
    KitSwitch: ['role="switch"', 'aria-checked="true"', 'Notifications', 'Get a quiet summary of activity each morning.', 'translateX(18px)'],
    KitTabs: ['role="tablist"', '>Overview</button>', '>Activity</button>', '>Settings</button>'],
    KitAlert: ['role="status"', 'Heads up', 'Changes are saved to your project automatically.', 'background-color: var(--color-info-soft, #EFF8FF)'],
    KitAvatar: ['Ava Rivera', 'Product Designer', '>AR<', 'background-color: var(--color-success, #12B76A)']
  };

  for (const entry of UI_KIT_COMPONENTS) {
    const html = jsxToSafeHtml(`<${entry.name} />`, { components });
    assert.ok(html.includes(`data-component-ref="${entry.id}"`), entry.name);
    assert.ok(html.includes("data-props='"), entry.name);
    assert.ok(html.includes('var(--color-'), `${entry.name} should emit tokenized CSS`);
    for (const forbidden of ['undefined', 'NaN', '[object Object]', '<script', 'UNRESOLVED']) {
      assert.equal(html.includes(forbidden), false, `${entry.name} rendered ${forbidden}: ${html.slice(0, 400)}`);
    }
    for (const fragment of expectedMarkup[entry.name]) {
      assert.ok(html.includes(fragment), `${entry.name} missing ${fragment}`);
    }
    const refMatches = html.match(/data-component-ref=/g) || [];
    assert.equal(refMatches.length, 1, `${entry.name} should render one instance root`);
  }
});

test('kits: component prop variations render their tokenized states and slots', () => {
  const components = UI_KIT_COMPONENTS.map((entry) => ({
    id: entry.id,
    name: entry.name,
    jsx: entry.jsx
  }));
  const render = (markup) => jsxToSafeHtml(markup, { components });

  // KitButton variants + sizes.
  const primary = render('<KitButton label="Save" />');
  assert.ok(primary.includes('>Save</button>'));
  assert.ok(primary.includes('background-color: var(--color-primary, #181818)'));
  assert.ok(primary.includes('padding: 10px 16px'));
  assert.ok(primary.includes('font-size: 13px'));

  const secondarySmall = render('<KitButton label="Cancel" variant="secondary" size="sm" />');
  assert.ok(secondarySmall.includes('background-color: var(--color-surface, #FFFFFF)'));
  assert.ok(secondarySmall.includes('color: var(--color-text, #181818)'));
  assert.ok(secondarySmall.includes('padding: 7px 12px'));
  assert.ok(secondarySmall.includes('font-size: 12px'));

  const ghostLarge = render('<KitButton label="Skip" variant="ghost" size="lg" />');
  assert.ok(ghostLarge.includes('background-color: transparent'));
  assert.ok(ghostLarge.includes('padding: 13px 22px'));
  assert.ok(ghostLarge.includes('font-size: 15px'));

  // KitBadge tones.
  const badgeTones = {
    neutral: 'var(--color-surface-muted, #F4F4F5)',
    accent: 'var(--color-accent-soft, #EEF2FF)',
    success: 'var(--color-success-soft, #ECFDF3)',
    warning: 'var(--color-warning-soft, #FFFAEB)'
  };
  for (const [tone, token] of Object.entries(badgeTones)) {
    const html = render(`<KitBadge label="Live" tone="${tone}" />`);
    assert.ok(html.includes('>Live</span>'), tone);
    assert.ok(html.includes(`background-color: ${token}`), tone);
  }

  // KitInput text props.
  const input = render('<KitInput label="Name" placeholder="Ada Lovelace" helper="Visible on your profile." />');
  assert.ok(input.includes('>Name</span>'));
  assert.ok(input.includes('placeholder="Ada Lovelace"'));
  assert.ok(input.includes('>Visible on your profile.</span>'));

  // KitCard default slot + named footer slot.
  const card = render('<KitCard title="Launch" subtitle="Ready for review" badge="Beta"><p>Body copy</p><span slot="footer">Open project</span></KitCard>');
  assert.ok(card.includes('>Launch</h3>'));
  assert.ok(card.includes('>Ready for review</p>'));
  assert.ok(card.includes('>Beta</span>'));
  assert.ok(card.includes('<p>Body copy</p>'));
  assert.ok(card.includes('<span>Open project</span>'));
  assert.equal(card.includes('Footer slot'), false, 'footer fallback should be replaced by slot content');
  assert.equal(card.includes('Drop text, fields, or components into the card body.'), false, 'default fallback replaced');
  const plainCard = render('<KitCard />');
  assert.ok(plainCard.includes('Footer slot'));
  assert.ok(plainCard.includes('Drop text, fields, or components into the card body.'));

  // KitSwitch checked and unchecked states.
  const switchOn = render('<KitSwitch label="Digest" description="Daily summary" checked={true} />');
  assert.ok(switchOn.includes('aria-checked="true"'));
  assert.ok(switchOn.includes('background-color: var(--color-primary, #181818)'));
  assert.ok(switchOn.includes('transform: translateX(18px)'));
  const switchOff = render('<KitSwitch label="Digest" description="Daily summary" checked={false} />');
  assert.ok(switchOff.includes('aria-checked="false"'));
  assert.ok(switchOff.includes('background-color: var(--color-border-strong, #D4D4D8)'));
  assert.ok(switchOff.includes('transform: translateX(0px)'));

  // KitTabs activeIndex picks exactly one selected tab.
  for (const active of [0, 1, 2]) {
    const tabs = render(`<KitTabs tab1="One" tab2="Two" tab3="Three" activeIndex={${active}} />`);
    assert.equal((tabs.match(/aria-selected="true"/g) || []).length, 1, `tab ${active}`);
    assert.equal((tabs.match(/aria-selected="false"/g) || []).length, 2, `tab ${active}`);
    assert.ok(tabs.includes('>One</button>') && tabs.includes('>Two</button>') && tabs.includes('>Three</button>'));
    assert.ok(tabs.includes('background-color: var(--color-surface, #FFFFFF)'));
  }

  // KitAlert tones.
  const alertTones = {
    info: 'background-color: var(--color-info-soft, #EFF8FF)',
    success: 'background-color: var(--color-success-soft, #ECFDF3)',
    warning: 'background-color: var(--color-warning-soft, #FFFAEB)',
    danger: 'background-color: var(--color-danger-soft, #FEF3F2)',
    error: 'background-color: var(--color-danger-soft, #FEF3F2)'
  };
  for (const [tone, token] of Object.entries(alertTones)) {
    const html = render(`<KitAlert title="Deploy" message="Build finished" tone="${tone}" />`);
    assert.ok(html.includes('>Deploy</strong>'), tone);
    assert.ok(html.includes('>Build finished</span>'), tone);
    assert.ok(html.includes(token), tone);
  }

  // KitAvatar statuses.
  const statuses = {
    online: 'background-color: var(--color-success, #12B76A)',
    away: 'background-color: var(--color-warning, #F79009)',
    busy: 'background-color: var(--color-danger, #F04438)',
    offline: 'background-color: var(--color-text-subtle, #A3A3A3)'
  };
  for (const [status, token] of Object.entries(statuses)) {
    const html = render(`<KitAvatar initials="AL" name="Ada Lovelace" role="Engineer" status="${status}" />`);
    assert.ok(html.includes('>AL<'), status);
    assert.ok(html.includes('>Ada Lovelace</span>'), status);
    assert.ok(html.includes('>Engineer</span>'), status);
    assert.ok(html.includes(token), status);
  }
});

test('kits: all UI components round-trip through PaperDocument.upsertComponent and persistence', () => {
  const doc = new PaperDocument({ name: 'Roadmap Kit' });
  for (const entry of UI_KIT_COMPONENTS) {
    const comp = doc.upsertComponent({ id: entry.id, name: entry.name, jsx: entry.jsx });
    assert.equal(comp.id, entry.id);
    assert.equal(comp.name, entry.name);
    assert.ok(comp.jsx.startsWith('<'), `${entry.name} should store extracted JSX`);
    assert.ok(comp.propMeta && Object.keys(comp.propMeta).length > 0, `${entry.name} propMeta preserved`);
    assert.equal(doc.getComponent(entry.id), comp);
    assert.equal(doc.getComponent(entry.name), comp);
  }
  assert.equal(doc.listComponents().length, UI_KIT_COMPONENTS.length);

  const storedComponents = doc.listComponents();
  const tabsDefault = jsxToSafeHtml('<KitTabs tab1="A" tab2="B" tab3="C" activeIndex={2} />', { components: storedComponents });
  assert.ok(tabsDefault.includes('>A</button>') && tabsDefault.includes('>C</button>'));
  assert.equal((tabsDefault.match(/aria-selected="true"/g) || []).length, 1);
  const cardFromDoc = jsxToSafeHtml('<KitCard title="Stored"><p>Saved body</p><span slot="footer">Saved footer</span></KitCard>', { components: storedComponents });
  assert.ok(cardFromDoc.includes('Saved body'));
  assert.ok(cardFromDoc.includes('Saved footer'));

  const json = JSON.parse(JSON.stringify(doc.toJSON()));
  assert.equal(json.components.length, UI_KIT_COMPONENTS.length);
  const restored = PaperDocument.fromJSON(json);
  assert.equal(restored.listComponents().length, UI_KIT_COMPONENTS.length);

  for (const entry of UI_KIT_COMPONENTS) {
    const comp = restored.getComponent(entry.id);
    assert.ok(comp, `${entry.name} should survive persistence`);
    assert.equal(comp.name, entry.name);
    assert.ok(comp.propMeta && Object.keys(comp.propMeta).length > 0, `${entry.name} propMeta after persistence`);
    const html = jsxToSafeHtml(`<${entry.name} />`, { components: restored.listComponents() });
    assert.ok(html.includes(`data-component-ref="${entry.id}"`));
    assert.ok(html.includes('var(--color-'));
  }

  const restoredButton = jsxToSafeHtml('<KitButton label="Ship" variant="secondary" size="lg" />', { components: restored.listComponents() });
  assert.ok(restoredButton.includes('>Ship</button>'));
  assert.ok(restoredButton.includes('background-color: var(--color-surface, #FFFFFF)'));
  assert.ok(restoredButton.includes('padding: 13px 22px'));
  const restoredAlert = jsxToSafeHtml('<KitAlert title="Done" message="All saved" tone="success" />', { components: restored.listComponents() });
  assert.ok(restoredAlert.includes('background-color: var(--color-success-soft, #ECFDF3)'));
  assert.ok(restoredAlert.includes('>Done</strong>'));
});
