/**
 * Coordinate and transform helpers shared by the pen tool: stage/world mapping,
 * ancestor box matrices, path matrices, and screen-space anchor mapping.
 */

/** @typedef {import('./types.js').ToolHost} ToolHost */
/** @typedef {import('./types.js').PenPoint} PenPoint */

/**
 * Converts stage client coordinates into the canvas world coordinate system.
 * @param {ToolHost} tools
 * @param {number} clientX
 * @param {number} clientY
 * @returns {{ x: number, y: number }}
 */
export function toWorld(tools, clientX, clientY) {
  const sr = tools.app.stageEl.getBoundingClientRect();
  const { tx, ty, scale } = tools.app.camera;
  return { x: (clientX - sr.left - tx) / scale, y: (clientY - sr.top - ty) / scale };
}

/**
 * From an element's own pixels, measured from its top left corner, to screen pixels, through every rotation and scale around it.
 * Not getScreenCTM: WebKit leaves the canvas zoom out of it. A transformed box and its bounding box share their center.
 * @param {ToolHost} tools
 * @param {Element} el
 * @returns {DOMMatrix}
 */
export function boxMatrix(tools, el) {
  const { scale: zoom } = tools.app.camera;
  let turn = new DOMMatrix();
  /** @type {Element | null} */
  let node = el;
  for (; node && node !== tools.app.worldEl; node = node.parentElement) {
    const cs = getComputedStyle(node);
    const own = new DOMMatrix();
    if (cs.rotate && cs.rotate !== 'none') {
      const parts = cs.rotate.split(' ');
      const deg = parseFloat(parts.pop() ?? '0');
      const key = parts[0];
      const axis = key === 'x' ? [1, 0, 0]
        : key === 'y' ? [0, 1, 0]
          : key === 'z' ? [0, 0, 1]
            : (parts.length === 3 ? parts.map(Number) : [0, 0, 1]);
      own.rotateAxisAngleSelf(axis[0], axis[1], axis[2], deg);
    }
    if (cs.scale && cs.scale !== 'none') {
      const [x, y = x] = cs.scale.split(' ').map(Number);
      own.scaleSelf(x, y);
    }
    if (cs.transform !== 'none') own.multiplySelf(new DOMMatrix(cs.transform));
    turn = new DOMMatrix([own.a, own.b, own.c, own.d, 0, 0]).multiply(turn);
  }
  const cs = getComputedStyle(el);
  /**
   * @param {'width' | 'height'} side
   * @param {Array<'Left' | 'Right' | 'Top' | 'Bottom'>} edges
   * @returns {number}
   */
  const size = (side, edges) => (parseFloat(cs[side]) || 0) + (cs.boxSizing === 'border-box' ? 0
    : edges.reduce((sum, edge) => {
      const name = edge.toLowerCase();
      return sum + (parseFloat(cs.getPropertyValue(`padding-${name}`)) || 0) + (parseFloat(cs.getPropertyValue(`border-${name}-width`)) || 0);
    }, 0));
  const r = el.getBoundingClientRect();
  return new DOMMatrix([zoom, 0, 0, zoom, r.left + r.width / 2, r.top + r.height / 2]).multiply(turn)
    .translate(-size('width', ['Left', 'Right']) / 2, -size('height', ['Top', 'Bottom']) / 2);
}

/**
 * From a path's own units to screen pixels.
 * @param {ToolHost} tools
 * @param {Element} svg
 * @param {SVGPathElement} path
 * @returns {DOMMatrix}
 */
export function pathMatrix(tools, svg, path) {
  const base = boxMatrix(tools, svg);
  const ctm = path.getCTM();
  return ctm ? base.multiply(DOMMatrix.fromMatrix(ctm)) : base;
}

/**
 * The anchors of `pen.points` moved through a matrix, for hit tests and drawing in screen pixels.
 * @param {PenPoint[]} points
 * @param {DOMMatrix} matrix
 * @returns {PenPoint[]}
 */
export function mapPoints(points, matrix) {
  /**
   * @param {number} x
   * @param {number} y
   * @returns {DOMPoint}
   */
  const at = (x, y) => new DOMPoint(x, y).matrixTransform(matrix);
  return points.map((p) => {
    const [a, i, o] = [at(p.x, p.y), at(p.inX, p.inY), at(p.outX, p.outY)];
    return { x: a.x, y: a.y, inX: i.x, inY: i.y, outX: o.x, outY: o.y, smooth: p.smooth };
  });
}
