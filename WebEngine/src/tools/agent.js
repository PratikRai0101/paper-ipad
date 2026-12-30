/**
 * Circle-to-Prompt lasso selection and local quick-action prompt runner.
 */

import { escapeHtml } from '../codegen.js';

/** @typedef {import('./types.js').ToolHost} ToolHost */
/** @typedef {import('./types.js').StrokePoint} StrokePoint */

const QUICK_ACTION_HINTS = 'glass, metal, mesh, grain, dither, CMYK, god rays, texture, grid, compact, dark, rounded';

/**
 * Selects the layer at the center of an agent lasso and opens the prompt bar.
 * @param {ToolHost} tools
 * @param {StrokePoint[]} pts
 * @returns {void}
 */
export function finishAgentLasso(tools, pts) {
  // Use lasso centroid (interior of the drawn circle) instead of a boundary point
  const cx = pts.reduce((s, p) => s + p.cx, 0) / Math.max(1, pts.length);
  const cy = pts.reduce((s, p) => s + p.cy, 0) / Math.max(1, pts.length);
  const hit = tools._hitNode(cx, cy) || tools.app.scene.selectedEl;
  if (!hit) return;
  tools.lassoTarget = hit;
  tools.app.scene.select(hit);
  const bar = document.getElementById('agentPromptBar');
  const inp = /** @type {HTMLInputElement | null} */ (document.getElementById('agentPromptInput'));
  if (!bar || !inp) return;
  bar.classList.remove('hidden');
  inp.value = '';
  inp.focus();
  tools.app.syncNativeExclusions?.();
  tools.emitAudio('snap');
}

/**
 * Runs a built-in quick action on the target. No model involved: it looks for the words below.
 * @param {ToolHost} tools
 * @param {string} promptText
 * @returns {boolean} whether anything changed
 */
export function runAgentPrompt(tools, promptText) {
  if (!promptText.trim()) return false;
  const lasso = tools.lassoTarget;
  tools.lassoTarget = null;
  const target = lasso?.isConnected ? lasso : tools.app.scene.selectedEl;
  if (!target || target.isConnected === false) return false;
  const t0 = performance.now();
  const p = promptText.toLowerCase();
  /**
   * Whole words, so "gray" isn't "ray" and "background" isn't "round". Endings like "rays" and "tighter" still count.
   * @param {...string} words
   * @returns {boolean}
   */
  const says = (...words) => new RegExp(`\\b(${words.join('|')})`).test(p);

  const traceCard = document.getElementById('mcpTraceCard');
  const traceHead = traceCard?.querySelector('.mcp-trace-head span');
  const traceLines = document.getElementById('mcpTraceLines');
  if (!traceCard || !traceLines) return false;
  traceCard.classList.remove('hidden');
  if (traceHead) traceHead.textContent = 'LOCAL QUICK ACTION';
  const label = target.dataset.label || target.dataset.nodeId;
  /** @type {string[]} */
  const steps = [];
  /** @type {Array<() => void>} */
  const edits = [];
  /**
   * @param {string} shader
   * @param {number} angle
   * @param {number} tilt
   */
  const shade = (shader, angle, tilt) => {
    edits.push(() => tools.app.scene.applyShaderToNode(target, shader, angle, tilt, true));
  };
  /** @param {Record<string, string>} styles */
  const restyle = (styles) => {
    edits.push(() => Object.assign(target.style, styles));
  };

  if (says('fluted', 'glass')) {
    shade('fluted-glass', 132, 58);
    steps.push(`✓ apply_shader("fluted-glass", { angle: 132 })`);
  } else if (says('metal', 'chrome')) {
    shade('liquid-metal', 45, 65);
    steps.push(`✓ apply_shader("liquid-metal", { angle: 45 })`);
  } else if (says('cmyk')) {
    shade('halftone-cmyk', 90, 55);
    steps.push(`✓ apply_shader("halftone-cmyk")`);
  } else if (says('dither', 'halftone')) {
    shade('halftone-dither', 90, 55);
    steps.push(`✓ apply_shader("halftone-dither")`);
  } else if (says('grain')) {
    shade('grain-gradient', 120, 52);
    steps.push(`✓ apply_shader("grain-gradient")`);
  } else if (says('god ?ray', 'rays?\\b')) {
    shade('god-rays', 110, 58);
    steps.push(`✓ apply_shader("god-rays")`);
  } else if (says('paper', 'texture')) {
    shade('paper-texture', 45, 50);
    steps.push(`✓ apply_shader("paper-texture")`);
  } else if (says('mesh', 'gradient')) {
    shade('mesh-gradient', 110, 50);
    steps.push(`✓ apply_shader("mesh-gradient")`);
  }

  if (says('3-col', 'bento', 'grid')) {
    restyle({ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '12px' });
    steps.push(`✓ update_styles({ display: "grid", cols: 3, gap: "12px" })`);
  }
  if (says('tight', 'compact')) {
    restyle({ gap: '6px', padding: '10px' });
    steps.push(`✓ update_styles({ gap: "6px", padding: "10px" })`);
  }
  if (says('dark')) {
    restyle({ backgroundColor: '#18181A', color: '#EFEFE4' });
    steps.push(`✓ update_styles({ bg: "#18181A", color: "#EFEFE4" })`);
  }
  if (says('round', 'pill')) {
    restyle({ borderRadius: '24px' });
    steps.push(`✓ update_styles({ borderRadius: "24px" })`);
  }
  if (!edits.length) {
    traceLines.innerHTML = `<div>Nothing changed. No quick action matches that.</div>
        <div>Try: ${QUICK_ACTION_HINTS}</div>`;
    return false;
  }
  tools.app.scene.snapshot();
  edits.forEach((edit) => edit());

  const elapsedMs = (performance.now() - t0).toFixed(1);
  steps.unshift(`✓ target("${label}") · ${elapsedMs}ms`);
  traceLines.innerHTML = steps.map((s) => `<div>${escapeHtml(s)}</div>`).join('');
  document.getElementById('agentPromptBar')?.classList.add('hidden');
  tools.app.onSceneMutated();
  tools.emitAudio('commit');
  return true;
}
