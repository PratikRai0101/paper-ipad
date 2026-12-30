/**
 * First-run onboarding guide overlay: the four-step feature tour with a live WebGL2
 * shader preview, keyboard navigation and reminder hooks.
 * Public API: bindOnboarding(app).
 */
import { SHADER_CATALOG } from '../shaders/gl-engine.js';

/** @typedef {Window & { webkit?: { messageHandlers?: { paperNative?: { postMessage(message: any): void } } } }} WebkitWindow */

/**
 * @typedef {import('../shaders/gl-engine.js').PaperShaderEngine} PaperShaderEngine
 */

/**
 * @typedef {Object} OnboardingApp
 * @property {PaperShaderEngine} shaderEngine
 * @property {{ emitAudio: (kind: string, step?: number) => void }} tools
 * @property {() => void} syncNativeExclusions
 */

/**
 * @param {OnboardingApp} app
 */
export function bindOnboarding(app) {
  const overlay = document.getElementById('onboardingOverlay');
  const stage = document.getElementById('obStage');
  const dots = [...document.querySelectorAll('#obDots i')];
  const btnBack = document.getElementById('btnObBack');
  const btnNext = document.getElementById('btnObNext');
  if (!overlay || !stage || !btnBack || !btnNext) return;

  /** @type {number | null} */
  let obAnimRaf = null;
  /** @type {HTMLCanvasElement | null} */
  let obShaderCanvas = null;

  const cleanupObVisual = () => {
    if (obAnimRaf) {
      cancelAnimationFrame(obAnimRaf);
      obAnimRaf = null;
    }
    if (obShaderCanvas) {
      app.shaderEngine.unregister(obShaderCanvas);
      obShaderCanvas = null;
    }
  };

  // Preload real product guide screenshots so stepping through Guide is instant with zero flash
  ['./assets/guide/step-editor.jpg', './assets/guide/step-radial.jpg', './assets/guide/step-mcp.jpg'].forEach((src) => {
    const img = new Image();
    img.src = src;
  });

  /** @type {Array<{ title: string, body: string, mediaHTML: string, onMount?: () => void }>} */
  const steps = [
    {
      title: 'HTML and CSS at 120Hz',
      body: 'Flexbox and CSS Grid layouts, container breakpoints, OKLCH color readouts, and Apple Pencil hover inspection.',
      mediaHTML: `<img class="ob-shot" src="./assets/guide/step-editor.jpg" alt="Paper for iPad Editor" />`
    },
    {
      title: `${SHADER_CATALOG.length} WebGL2 shaders`,
      body: 'GLSL 300 es shaders on the canvas. Select the Shader tool and tilt or rotate Apple Pencil to steer them.',
      mediaHTML: `
        <div class="ob-shader-stage" id="obShaderStage">
          <canvas class="ob-shader-canvas" id="obShaderCanvas"></canvas>
          <div class="ob-shader-caption" id="obShaderHud">fluted-glass · 132°</div>
          <div class="ob-shader-pills" id="obShaderPills">
            <button class="active" data-obsh="fluted-glass">Fluted</button>
            <button data-obsh="liquid-metal">Metal</button>
            <button data-obsh="mesh-gradient">Mesh</button>
            <button data-obsh="halftone-cmyk">CMYK</button>
          </div>
        </div>
      `,
      onMount: () => {
        const canvas = document.getElementById('obShaderCanvas');
        const box = document.getElementById('obShaderStage');
        const hud = document.getElementById('obShaderHud');
        const pills = document.getElementById('obShaderPills');
        if (!(canvas instanceof HTMLCanvasElement) || !box) return;
        let activeSh = 'fluted-glass';
        app.shaderEngine.register(canvas, { type: activeSh, angle: 132, tilt: 0.56, intensity: 0.64 });
        let userSteerUntil = 0;

        pills?.addEventListener('click', (e) => {
          const target = e.target instanceof Element ? e.target : null;
          const b = /** @type {HTMLElement | null} */ (target?.closest('[data-obsh]') ?? null);
          if (!(b instanceof HTMLElement) || !b.dataset.obsh) return;
          e.stopPropagation();
          activeSh = b.dataset.obsh;
          pills?.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
          app.shaderEngine.update(canvas, { type: activeSh });
          if (hud) hud.textContent = activeSh;
        });

        box.addEventListener('pointermove', (e) => {
          if (e.target instanceof Element && e.target.closest('#obShaderPills')) return;
          const r = box.getBoundingClientRect();
          const nx = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
          const ny = Math.max(0, Math.min(1, (e.clientY - r.top) / Math.max(1, r.height)));
          const ang = Math.round(nx * 360);
          const tilt = 0.08 + ny * 0.88;
          userSteerUntil = performance.now() + 2600;
          app.shaderEngine.update(canvas, { angle: ang, tilt });
          if (hud) hud.textContent = `${activeSh} · ${ang}°`;
        });

        /** @param {number} now */
        const tick = (now) => {
          if (!obShaderCanvas) return;
          if (now > userSteerUntil) {
            const t = now * 0.0009;
            const ang = Math.round((132 + Math.sin(t * 0.65) * 70 + 360) % 360);
            const tilt = 0.18 + (Math.sin(t * 1.05) * 0.5 + 0.5) * 0.68;
            app.shaderEngine.update(canvas, { angle: ang, tilt });
            if (hud) hud.textContent = `${activeSh} · ${ang}°`;
          }
          obAnimRaf = requestAnimationFrame(tick);
        };
        obAnimRaf = requestAnimationFrame(tick);
      }
    },
    {
      title: 'Radial wheel, sketch, and layer drill',
      body: 'Double-tap Apple Pencil to open the 6-slot radial wheel, sketch boxes into Flexbox or Grid layouts, or press harder to pick nested layers.',
      mediaHTML: `<img class="ob-shot" src="./assets/guide/step-radial.jpg" alt="Paper for iPad Radial Wheel & Sketch" />`
    },
    {
      title: 'On-device Paper MCP',
      body: 'A local MCP server runs on this iPad at port 4318. Connect Claude Code, T3 Code, Cursor, Codex, OpenCode, or Pi over Wi-Fi to read and edit the canvas.',
      mediaHTML: `<img class="ob-shot" src="./assets/guide/step-mcp.jpg" alt="Universal Paper MCP Server" />`
    }
  ];
  let idx = 0;

  const renderStep = () => {
    cleanupObVisual();
    const s = steps[idx];
    stage.innerHTML = `
      <div class="ob-media">${s.mediaHTML}</div>
      <div class="ob-copy">
        <h2>${s.title}</h2>
        <p>${s.body}</p>
      </div>
    `;
    dots.forEach((d, i) => d.classList.toggle('active', i === idx));
    btnBack.classList.toggle('hidden', idx === 0);
    btnNext.textContent = idx === steps.length - 1 ? 'Open Paper' : 'Next';
    s.onMount?.();
  };

  const closeOb = () => {
    cleanupObVisual();
    overlay.classList.add('hidden');
    try { localStorage.setItem('paperpad.onboarded', '1'); } catch {}
    app.syncNativeExclusions();
  };

  const openOb = () => {
    idx = 0;
    renderStep();
    // Show Onboarding over the Projects Home dashboard so finishing lands cleanly on Home
    document.getElementById('paperEditor')?.classList.add('hidden');
    document.getElementById('projectsHome')?.classList.remove('hidden');
    /** @type {WebkitWindow} */ (window).webkit?.messageHandlers?.paperNative?.postMessage({ type: 'listProjects' });
    overlay.classList.remove('hidden');
    app.syncNativeExclusions();
  };

  btnNext.addEventListener('click', () => {
    if (idx < steps.length - 1) { idx += 1; renderStep(); app.tools.emitAudio('snap'); }
    else { app.tools.emitAudio('commit'); closeOb(); }
  });
  btnBack.addEventListener('click', () => {
    if (idx > 0) { idx -= 1; renderStep(); app.tools.emitAudio('snap'); }
  });
  document.getElementById('btnSkipOnboarding')?.addEventListener('click', closeOb);
  document.getElementById('btnShowOnboarding')?.addEventListener('click', openOb);
  document.getElementById('btnHomeGuide')?.addEventListener('click', openOb);
  document.getElementById('btnProfGuide')?.addEventListener('click', () => {
    document.getElementById('profilePopover')?.classList.add('hidden');
    openOb();
  });
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeOb();
  });
  // Arrow keys & Esc navigate the Guide cleanly on Mac / iPad Magic Keyboard
  window.addEventListener('keydown', (e) => {
    if (overlay.classList.contains('hidden')) return;
    if (e.key === 'Escape') { e.preventDefault(); closeOb(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); btnNext.click(); }
    else if (e.key === 'ArrowLeft' && idx > 0) { e.preventDefault(); btnBack.click(); }
  });

  // Auto-show once on first launch
  let seen = false;
  try { seen = localStorage.getItem('paperpad.onboarded') === '1'; } catch {}
  if (!seen) openOb();
}
