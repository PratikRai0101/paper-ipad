/**
 * Paints the procedural botanical illustration used by PlantCard canvases.
 */

/**
 * Draws one frame of the botanical illustration on `canvas`.
 *
 * @param {HTMLCanvasElement} canvas
 * @returns {void}
 */
export function drawBotanical(canvas) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width, h = canvas.height;
  ctx.fillStyle = '#F4F2E9';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = '#4A6942';
  ctx.lineWidth = 3.2;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(w * 0.56, h * 0.08);
  ctx.quadraticCurveTo(w * 0.48, h * 0.36, w * 0.50, h * 0.56);
  ctx.stroke();

  /**
   * @param {number} x
   * @param {number} y
   * @param {number} rx
   * @param {number} ry
   * @param {number} rot
   */
  const leaf = (x, y, rx, ry, rot) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.fillStyle = '#587A4C';
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };
  leaf(w * 0.42, h * 0.25, 16, 6, -0.4);
  leaf(w * 0.62, h * 0.24, 15, 5.5, 0.35);

  /**
   * @param {number} x
   * @param {number} y
   * @param {number} r
   * @param {string} c1
   * @param {string} c2
   */
  const fruit = (x, y, r, c1, c2) => {
    const g = ctx.createRadialGradient(x - r * 0.3, y - r * 0.3, r * 0.1, x, y, r);
    g.addColorStop(0, c1);
    g.addColorStop(1, c2);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.34)';
    ctx.beginPath();
    ctx.ellipse(x - r * 0.3, y - r * 0.3, r * 0.22, r * 0.12, -0.6, 0, Math.PI * 2);
    ctx.fill();
  };
  fruit(w * 0.39, h * 0.61, 27, '#F2744B', '#C93A1E');
  fruit(w * 0.63, h * 0.69, 23, '#F5B547', '#D67C1A');
  fruit(w * 0.60, h * 0.44, 18, '#EB5E3C', '#BA2F16');
}
