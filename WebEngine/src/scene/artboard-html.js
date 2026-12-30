/**
 * In-place HTML artboard ingestion for live MCP/agent writes.
 */

/**
 * @typedef {import('./nodes.js').BuildArtboard} BuildArtboard
 */

/**
 * Finds or creates the artboard for `id` and replaces its content with
 * sanitized HTML, preserving an artboard shader canvas and label.
 *
 * @param {Element} worldEl
 * @param {{
 *   id: string,
 *   name: string | null | undefined,
 *   html: string,
 *   trusted: boolean,
 *   sanitize: (raw: string) => string,
 *   buildArtboard: BuildArtboard
 * }} options
 * @returns {HTMLElement}
 */
export function fillHtmlArtboard(worldEl, { id, name, html, trusted, sanitize, buildArtboard }) {
  const safeSelectorId = CSS.escape(String(id));
  let ab = worldEl.querySelector(`[data-node-id="${safeSelectorId}"]`);
  if (!ab) {
    const count = worldEl.querySelectorAll('.paper-artboard').length;
    ab = buildArtboard({
      id, name: name || 'MCP Artboard',
      x: 60 + (count % 3) * 320, y: 450, w: 340, bg: '#FFFFFF', radius: 16, padX: 16, padY: 16, gap: 10
    });
    worldEl.appendChild(ab);
  }
  const artboard = /** @type {HTMLElement} */ (ab);
  const labelEl = artboard.querySelector(':scope > .ab-label');
  if (name) {
    artboard.dataset.label = name;
    if (labelEl) labelEl.textContent = artboard.dataset.component === 'true' ? `◇ ${name}` : name;
  }
  // The shader is the artboard's fill, not its content, so it stays
  const shaderCanvas = artboard.dataset.shader ? artboard.querySelector(':scope > canvas.paper-gl-canvas') : null;
  const kept = /** @type {Element[]} */ ([shaderCanvas, labelEl].filter((el) => el != null));
  artboard.replaceChildren(...kept);
  const wrap = document.createElement('div');
  wrap.dataset.nodeId = `${id}-body`;
  wrap.dataset.label = 'MCP Content';
  wrap.style.display = 'flex';
  wrap.style.flexDirection = 'column';
  wrap.style.gap = '10px';
  if (shaderCanvas) { wrap.style.position = 'relative'; wrap.style.zIndex = '1'; }
  wrap.innerHTML = trusted ? html : sanitize(html);
  artboard.appendChild(wrap);
  return artboard;
}
