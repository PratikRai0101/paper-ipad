/**
 * Zero-dependency WebGL2 Paper Shader Engine (GLSL 300 es / WebGL2).
 *
 * Shader GLSL sources live in `sources.js`; metadata and defaults live in `catalog.js`.
 * This module owns the bounded WebGL context pool, render loop, visibility culling,
 * snapshot/recovery and Pencil-reactive uniforms.
 *
 * iOS WebKit allows only 8 live WebGL contexts per page. At most MAX_OWN_CONTEXTS
 * canvases get their own context; every other shader renders through one shared
 * offscreen context and is copied to its 2D canvas.
 */

import { VERT_SRC, FRAG_SHADERS } from './sources.js';
import { SHADER_CATALOG, SHADER_TYPES, shaderDefaults } from './catalog.js';

export { FRAG_SHADERS, SHADER_CATALOG, SHADER_TYPES, shaderDefaults };

const MAX_OWN_CONTEXTS = 4;
const CONTEXT_OPTIONS = {
  alpha: false,
  antialias: false,
  depth: false,
  stencil: false,
  powerPreference: 'high-performance',
  preserveDrawingBuffer: false
};

/**
 * @typedef {Object} ShaderProgramRecord
 * @property {WebGLProgram} prog
 * @property {WebGLUniformLocation | null} u_res
 * @property {WebGLUniformLocation | null} u_time
 * @property {WebGLUniformLocation | null} u_angle
 * @property {WebGLUniformLocation | null} u_tilt
 * @property {WebGLUniformLocation | null} u_intensity
 * @property {WebGLUniformLocation | null} u_pointer
 * @property {WebGLUniformLocation | null} u_speed
 * @property {WebGLUniformLocation | null} u_scale
 * @property {WebGLUniformLocation | null} u_tint
 * @property {WebGLUniformLocation | null} u_tintMix
 */

/**
 * @typedef {Object} ShaderContext
 * @property {HTMLCanvasElement} canvas
 * @property {WebGL2RenderingContext} gl
 * @property {Record<string, ShaderProgramRecord>} programs
 */

/**
 * @typedef {Object} RenderInstance
 * @property {HTMLCanvasElement} canvas
 * @property {string} type
 * @property {number} angle
 * @property {number} tilt
 * @property {number} intensity
 * @property {number} speed
 * @property {number} scale
 * @property {string | null} tintHex
 * @property {number[]} tintRgb
 * @property {number} tintMix
 * @property {number[]} pointer
 * @property {WebGL2RenderingContext | null} gl
 * @property {Record<string, ShaderProgramRecord>} programs
 * @property {CanvasRenderingContext2D | null} ctx2d
 * @property {boolean} useWebGL
 * @property {ShaderContext | null} [shared]
 * @property {Set<string>} [failedTypes]
 */

/**
 * @typedef {RenderInstance & {
 *   targetAngle: number,
 *   targetTilt: number,
 *   targetPointer: number[],
 *   phaseSec: number,
 *   lastFrameMs: number,
 *   isVisible: boolean,
 *   cssW: number,
 *   cssH: number,
 *   _onContextLost?: (e: Event) => void,
 *   _onContextRestored?: () => void
 * }} ShaderInstance
 */

/**
 * @typedef {Object} ShaderConfig
 * @property {string} [type]
 * @property {string} [componentName]
 * @property {string} [shader]
 * @property {number} [angle]
 * @property {number} [tilt]
 * @property {number} [intensity]
 * @property {number} [speed]
 * @property {number} [scale]
 * @property {string | null} [tintHex]
 * @property {string | null} [color]
 * @property {number[]} [pointer]
 * @property {boolean} [instant]
 */

/**
 * @typedef {Object} ShaderProps
 * @property {string} type
 * @property {string} componentName
 * @property {string} label
 * @property {number} angle
 * @property {number} tilt
 * @property {number} speed
 * @property {number} intensity
 * @property {string | null} tintHex
 * @property {number} scale
 */

export class PaperShaderEngine {
  constructor() {
    /** @type {Map<HTMLCanvasElement, ShaderInstance>} */
    this.instances = new Map();
    /** @type {ShaderContext | null} */
    this._shared = null;
    /** @type {number} */
    this.lastDrawMs = 0.6;
    /** @type {number} */
    this.startTime = performance.now();
    /** @type {IntersectionObserver | null} */
    this._io = typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver((entries) => {
          for (const entry of entries) {
            const inst = this.instances.get(/** @type {HTMLCanvasElement} */ (entry.target));
            if (inst) inst.isVisible = entry.isIntersecting;
          }
        }, { rootMargin: '80px' })
      : null;
    /** @type {ResizeObserver | null} */
    this._ro = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver((entries) => {
          for (const entry of entries) {
            const inst = this.instances.get(/** @type {HTMLCanvasElement} */ (entry.target));
            if (inst && entry.contentRect) {
              inst.cssW = Math.round(entry.contentRect.width);
              inst.cssH = Math.round(entry.contentRect.height);
            }
          }
        })
      : null;
  }

  /**
   * @param {HTMLCanvasElement | null | undefined} canvas
   * @param {ShaderConfig} [config]
   * @returns {ShaderInstance | null}
   */
  register(canvas, config = {}) {
    if (!canvas) return null;
    const existing = this.instances.get(canvas);
    if (existing) {
      this.updateProps(canvas, config);
      return existing;
    }

    /** @type {ShaderInstance} */
    const inst = {
      canvas,
      type: this.#resolveType(config.type) || 'fluted-glass',
      angle: config.angle ?? 132,
      targetAngle: config.angle ?? 132,
      tilt: config.tilt ?? 0.52,
      targetTilt: config.tilt ?? 0.52,
      intensity: config.intensity ?? 0.58,
      speed: config.speed ?? 1.0,
      scale: config.scale ?? 1.0,
      tintHex: null,
      tintRgb: [1, 1, 1],
      tintMix: 0.0,
      pointer: [0.5, 0.5, 0.0],
      targetPointer: [0.5, 0.5, 0.0],
      phaseSec: 0,
      lastFrameMs: performance.now(),
      isVisible: true,
      cssW: canvas.clientWidth || 260,
      cssH: canvas.clientHeight || 180,
      gl: null,
      programs: {},
      ctx2d: null,
      useWebGL: false
    };
    if (config.tintHex !== undefined) this.#applyTintHex(inst, config.tintHex);
    else if (config.color !== undefined) this.#applyTintHex(inst, config.color);

    let owned = 0;
    for (const other of this.instances.values()) if (other.gl && !other.shared) owned += 1;
    /**
     * @param {ShaderContext | null} ctx
     */
    const attachShared = (ctx) => {
      if (!ctx) return;
      inst.shared = ctx;
      inst.gl = ctx.gl;
      inst.programs = ctx.programs;
      inst.useWebGL = true;
      inst.ctx2d = canvas.getContext('2d');
    };
    let shared = owned >= MAX_OWN_CONTEXTS ? this.#sharedContext() : null;
    if (shared) attachShared(shared);
    /** @type {WebGL2RenderingContext | null} */
    let gl = null;
    if (!shared && typeof canvas.getContext === 'function') {
      gl = /** @type {WebGL2RenderingContext | null} */ (canvas.getContext('webgl2', CONTEXT_OPTIONS));
      if (!gl) {
        // The browser's live-context limit was reached (8 on iOS). Share one offscreen context.
        shared = this.#sharedContext();
        attachShared(shared);
      }
    }

    if (gl) {
      inst.gl = gl;
      inst.useWebGL = true;
      inst._onContextLost = (e) => {
        e.preventDefault();
        inst.programs = {};
        inst.failedTypes = new Set();
      };
      inst._onContextRestored = () => {
        inst.programs = {};
        inst.failedTypes = new Set();
        this.#compileProgram(inst, inst.type);
      };
      canvas.addEventListener?.('webglcontextlost', inst._onContextLost, false);
      canvas.addEventListener?.('webglcontextrestored', inst._onContextRestored, false);
      this.#compileProgram(inst, inst.type);
    } else if (!shared && typeof canvas.getContext === 'function') {
      inst.ctx2d = canvas.getContext('2d');
    }

    this.instances.set(canvas, inst);
    this._io?.observe(canvas);
    this._ro?.observe(canvas);
    this.#renderInstance(inst, (performance.now() - this.startTime) * 0.001);
    return inst;
  }

  /** One offscreen context for canvases over the budget and for still images. Null when WebGL2 is unavailable. */
  /**
   * @returns {ShaderContext | null}
   */
  #sharedContext() {
    if (this._shared) {
      if (!this._shared.gl || !this._shared.gl.isContextLost()) return this._shared;
      this._shared = null;
    }
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    const gl = /** @type {WebGL2RenderingContext | null} */ (canvas.getContext('webgl2', { ...CONTEXT_OPTIONS, preserveDrawingBuffer: true }));
    if (!gl) return null;
    /** @type {Record<string, ShaderProgramRecord>} */
    const programs = {};
    const forget = () => { for (const key of Object.keys(programs)) delete programs[key]; };
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); forget(); }, false);
    canvas.addEventListener('webglcontextrestored', forget, false);
    this._shared = { canvas, gl, programs };
    return this._shared;
  }

  /** Draws one frame to a new 2D canvas, which unlike a live WebGL canvas can be read or exported at any time. */
  /**
   * @param {ShaderConfig} [props]
   * @param {number} [width]
   * @param {number} [height]
   * @param {number} [tSec]
   * @returns {HTMLCanvasElement | null}
   */
  renderStill(props = {}, width = 260, height = 180, tSec = 2.4) {
    const shared = this.#sharedContext();
    if (!shared || shared.gl.isContextLost()) return null;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    /** @type {ShaderInstance} */
    /** @type {RenderInstance} */
    const inst = {
      canvas, shared, gl: shared.gl, programs: shared.programs, useWebGL: true, ctx2d: /** @type {CanvasRenderingContext2D | null} */ (canvas.getContext('2d')),
      type: this.#resolveType(props.type) || 'fluted-glass',
      angle: props.angle ?? 132, tilt: props.tilt ?? 0.58, intensity: props.intensity ?? 0.62,
      speed: props.speed ?? 1, scale: props.scale ?? 1,
      pointer: Array.isArray(props.pointer) ? props.pointer.slice(0, 3) : [0.5, 0.5, 0.0],
      tintHex: null, tintRgb: [1, 1, 1], tintMix: 0.0
    };
    this.#applyTintHex(inst, props.tintHex);
    this.#drawInstance(inst, canvas.width, canvas.height, tSec);
    return canvas;
  }

  /** The frame a live canvas is showing now, at `scale` pixels per CSS pixel. */
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {number} [scale]
   * @returns {HTMLCanvasElement | null}
   */
  captureCanvas(canvas, scale = 2) {
    const inst = this.instances.get(canvas);
    if (!inst) return null;
    return this.renderStill(inst, (inst.cssW || canvas.width) * scale, (inst.cssH || canvas.height) * scale, inst.phaseSec);
  }

  /**
   * @param {ShaderInstance | null | undefined} inst
   */
  #releaseInstance(inst) {
    if (!inst) return;
    if (inst.canvas) {
      this._io?.unobserve(inst.canvas);
      this._ro?.unobserve(inst.canvas);
      if (inst._onContextLost) inst.canvas.removeEventListener?.('webglcontextlost', inst._onContextLost, false);
      if (inst._onContextRestored) inst.canvas.removeEventListener?.('webglcontextrestored', inst._onContextRestored, false);
    }
    if (inst.shared) {
      inst.gl = null;
      inst.programs = {};
    } else if (inst.gl) {
      const gl = inst.gl;
      Object.values(inst.programs || {}).forEach((rec) => {
        if (rec?.prog) gl.deleteProgram(rec.prog);
      });
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      inst.gl = null;
      inst.programs = {};
    }
  }

  /**
   * @param {HTMLCanvasElement} canvas
   */
  unregister(canvas) {
    const inst = this.instances.get(canvas);
    if (inst) this.#releaseInstance(inst);
    this.instances.delete(canvas);
  }

  pruneDisconnected() {
    for (const [canvas, inst] of this.instances) {
      if (!canvas.isConnected) {
        this.#releaseInstance(inst);
        this.instances.delete(canvas);
      }
    }
  }

  /**
   * @param {unknown} input
   * @returns {string | null}
   */
  #resolveType(input) {
    if (!input || typeof input !== 'string') return null;
    if (/** @type {Record<string, string>} */ (FRAG_SHADERS)[input]) return input;
    const needle = input.trim().toLowerCase();
    const match = SHADER_CATALOG.find((entry) =>
      entry.componentName.toLowerCase() === needle ||
      entry.label.toLowerCase() === needle ||
      entry.id.toLowerCase() === needle
    );
    return match ? match.id : null;
  }

  /**
   * @param {RenderInstance} inst
   * @param {unknown} hex
   */
  #applyTintHex(inst, hex) {
    if (!hex || hex === 'default') {
      inst.tintHex = null;
      inst.tintRgb = [1, 1, 1];
      inst.tintMix = 0.0;
      return;
    }
    let clean = String(hex).trim().replace('#', '');
    if (/^[0-9a-fA-F]{3}$/.test(clean)) {
      clean = clean.split('').map((c) => c + c).join('');
    }
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return;
    inst.tintHex = `#${clean.toUpperCase()}`;
    inst.tintRgb = [
      parseInt(clean.slice(0, 2), 16) / 255,
      parseInt(clean.slice(2, 4), 16) / 255,
      parseInt(clean.slice(4, 6), 16) / 255
    ];
    inst.tintMix = 0.62;
  }

  /** Snapshot of the live shader props for a registered canvas (or null if not registered). */
  /**
   * @param {HTMLCanvasElement} canvas
   * @returns {ShaderProps | null}
   */
  getProps(canvas) {
    const inst = this.instances.get(canvas);
    if (!inst) return null;
    const entry = SHADER_CATALOG.find((item) => item.id === inst.type);
    return {
      type: inst.type,
      componentName: entry?.componentName ?? inst.type,
      label: entry?.label ?? inst.type,
      angle: inst.angle,
      tilt: inst.tilt,
      speed: inst.speed,
      intensity: inst.intensity,
      tintHex: inst.tintHex,
      scale: inst.scale ?? 1
    };
  }

  /**
   * Feed live Apple Pencil hover / mouse pointer into a shader canvas.
   * nx, ny are normalized 0..1 DOM coordinates (top-left origin) and strength is hover proximity 0..1.
   * Smoothly eases inst.pointer toward the target and renders a frame when a particle canvas is hovered.
   */
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {number} nx
   * @param {number} ny
   * @param {number} [strength]
   * @returns {number[] | null}
   */
  setPointer(canvas, nx, ny, strength = 1) {
    const inst = this.instances.get(canvas);
    if (!inst) return null;
    /**
     * @param {unknown} value
     * @param {number} fallback
     * @returns {number}
     */
    const clamp01 = (value, fallback) => {
      const n = Number(value);
      return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : fallback;
    };
    const current = inst.targetPointer;
    const tx = clamp01(nx, current[0]);
    const ty = clamp01(ny, current[1]);
    const ts = clamp01(strength, current[2]);
    current[0] = tx;
    current[1] = ty;
    current[2] = ts;
    const ease = ts > inst.pointer[2] ? 0.45 : 0.32;
    inst.pointer[0] += (tx - inst.pointer[0]) * ease;
    inst.pointer[1] += (ty - inst.pointer[1]) * ease;
    inst.pointer[2] += (ts - inst.pointer[2]) * ease;
    if (inst.type === 'particle-system' && inst.useWebGL && inst.gl && !inst.gl.isContextLost()) {
      this.#renderInstance(inst, inst.phaseSec);
    }
    return inst.pointer.slice();
  }

  /** Update shader props in one call, accepting id/componentName type, color alias, and scale. */
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {ShaderConfig} [props]
   * @returns {ShaderProps | null}
   */
  updateProps(canvas, props = {}) {
    const inst = this.instances.get(canvas);
    if (!inst) return null;
    const patch = props || {};
    const nextType = this.#resolveType(patch.type ?? patch.componentName ?? patch.shader);
    if (nextType && nextType !== inst.type) {
      inst.type = nextType;
      if (inst.useWebGL && inst.gl && !inst.gl.isContextLost()) {
        this.#compileProgram(inst, inst.type);
      }
    }
    if (patch.angle != null && Number.isFinite(Number(patch.angle))) {
      const angle = Number(patch.angle);
      inst.angle = angle;
      inst.targetAngle = angle;
    }
    if (patch.tilt != null && Number.isFinite(Number(patch.tilt))) {
      const tilt = Math.max(0, Math.min(1, Number(patch.tilt)));
      inst.tilt = tilt;
      inst.targetTilt = tilt;
    }
    if (patch.intensity != null && Number.isFinite(Number(patch.intensity))) {
      inst.intensity = Math.max(0, Math.min(1, Number(patch.intensity)));
    }
    if (patch.speed != null && Number.isFinite(Number(patch.speed))) {
      inst.speed = Math.max(0, Math.min(3, Number(patch.speed)));
    }
    if (patch.scale != null && Number.isFinite(Number(patch.scale))) {
      inst.scale = Math.max(0.25, Math.min(4, Number(patch.scale)));
    }
    if (patch.tintHex !== undefined) this.#applyTintHex(inst, patch.tintHex);
    else if (patch.color !== undefined) this.#applyTintHex(inst, patch.color);
    return this.getProps(canvas);
  }

  /**
   * @param {HTMLCanvasElement} canvas
   * @param {ShaderConfig} patch
   */
  update(canvas, patch) {
    const inst = this.instances.get(canvas);
    if (!inst) return;
    const nextType = this.#resolveType(patch.type);
    if (nextType && nextType !== inst.type) {
      inst.type = nextType;
      if (inst.useWebGL) this.#compileProgram(inst, inst.type);
    }
    if (patch.angle != null) inst.targetAngle = patch.angle;
    if (patch.tilt != null) inst.targetTilt = patch.tilt;
    if (patch.instant) {
      if (patch.angle != null) inst.angle = patch.angle;
      if (patch.tilt != null) inst.tilt = patch.tilt;
    }
    if (patch.intensity != null) inst.intensity = patch.intensity;
    if (patch.speed != null) inst.speed = Math.max(0, Math.min(3, Number(patch.speed)));
    if (patch.scale != null) inst.scale = Math.max(0.25, Math.min(4, Number(patch.scale)));
    if (patch.tintHex !== undefined) this.#applyTintHex(inst, patch.tintHex);
    else if (patch.color !== undefined) this.#applyTintHex(inst, patch.color);
    // Let the single vsync rAF renderAll() pass draw once per frame (zero double-draw stutter!)
  }

  /**
   * @param {number} nowMs
   * @returns {number}
   */
  renderAll(nowMs) {
    const t0 = performance.now();
    for (const [canvas, inst] of this.instances) {
      if (!canvas.isConnected) {
        this.#releaseInstance(inst);
        this.instances.delete(canvas);
        continue;
      }
      // Zero forced layout reads inside rAF: visibility & dimensions come asynchronously from IntersectionObserver + ResizeObserver!
      if (!inst.isVisible || inst.cssW === 0 || inst.cssH === 0) continue;
      const dt = Math.min(0.05, Math.max(0, (nowMs - (inst.lastFrameMs || nowMs)) * 0.001));
      inst.lastFrameMs = nowMs;
      inst.phaseSec += dt * (inst.speed ?? 1.0);
      // Responsive shortest-arc circular interpolation on angle & tilt (snappy, zero 0°/360° wrap stutter!)
      const alpha = Math.min(1, dt * 36);
      if (inst.targetAngle != null) {
        const diff = ((((inst.targetAngle - inst.angle) % 360) + 540) % 360) - 180;
        inst.angle = (inst.angle + diff * alpha + 360) % 360;
      }
      if (inst.targetTilt != null) {
        inst.tilt += (inst.targetTilt - inst.tilt) * alpha;
      }
      if (inst.targetPointer && inst.pointer) {
        const pAlpha = Math.min(1, dt * 16);
        inst.pointer[0] += (inst.targetPointer[0] - inst.pointer[0]) * pAlpha;
        inst.pointer[1] += (inst.targetPointer[1] - inst.pointer[1]) * pAlpha;
        inst.pointer[2] += (inst.targetPointer[2] - inst.pointer[2]) * pAlpha;
      }
      this.#renderInstance(inst, inst.phaseSec);
    }
    const elapsed = performance.now() - t0;
    this.lastDrawMs = this.lastDrawMs * 0.85 + elapsed * 0.15;
    return this.lastDrawMs;
  }

  /**
   * @param {RenderInstance} inst
   * @param {string} type
   * @returns {ShaderProgramRecord | null}
   */
  #compileProgram(inst, type) {
    if (inst.programs[type]) return inst.programs[type];
    if (inst.failedTypes?.has(type)) return null;
    const gl = inst.gl;
    if (!gl || gl.isContextLost()) return null;
    const rawFrag = /** @type {Record<string, string>} */ (FRAG_SHADERS)[type] || FRAG_SHADERS['fluted-glass'];
    // Inject live custom color tint uniform cleanly across every WebGL2 shader
    const fragSrc = rawFrag
      .replace(
        'uniform float u_intensity;',
        'uniform float u_intensity;\nuniform vec3 u_tint;\nuniform float u_tintMix;'
      )
      .replace(
        /outColor\s*=\s*([^;]+);/,
        'vec4 _rawCol = $1;\n  vec3 _graded = clamp(_rawCol.rgb * (0.38 + 1.24 * u_tint) + u_tint * 0.14, 0.0, 1.0);\n  outColor = vec4(mix(_rawCol.rgb, _graded, u_tintMix), _rawCol.a);'
      );
    const vs = this.#shader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = this.#shader(gl, gl.FRAGMENT_SHADER, fragSrc);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      (inst.failedTypes ||= new Set()).add(type);
      return null;
    }

    const prog = /** @type {WebGLProgram} */ (gl.createProgram());
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.warn('WebGL2 link failed:', gl.getProgramInfoLog(prog));
      gl.deleteProgram(prog);
      (inst.failedTypes ||= new Set()).add(type);
      return null;
    }

    /** @type {ShaderProgramRecord} */
    const record = {
      prog,
      u_res: gl.getUniformLocation(prog, 'u_res'),
      u_time: gl.getUniformLocation(prog, 'u_time'),
      u_angle: gl.getUniformLocation(prog, 'u_angle'),
      u_tilt: gl.getUniformLocation(prog, 'u_tilt'),
      u_intensity: gl.getUniformLocation(prog, 'u_intensity'),
      u_pointer: gl.getUniformLocation(prog, 'u_pointer'),
      u_speed: gl.getUniformLocation(prog, 'u_speed'),
      u_scale: gl.getUniformLocation(prog, 'u_scale'),
      u_tint: gl.getUniformLocation(prog, 'u_tint'),
      u_tintMix: gl.getUniformLocation(prog, 'u_tintMix')
    };
    inst.programs[type] = record;
    return record;
  }

  /**
   * @param {WebGL2RenderingContext} gl
   * @param {number} kind
   * @param {string} src
   * @returns {WebGLShader | null}
   */
  #shader(gl, kind, src) {
    const sh = /** @type {WebGLShader} */ (gl.createShader(kind));
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      console.warn('WebGL2 shader compile error:', gl.getShaderInfoLog(sh));
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  /**
   * @param {ShaderInstance} inst
   * @param {number} tSec
   */
  #renderInstance(inst, tSec) {
    const { canvas } = inst;
    const dpr = Math.min((typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1, 2);
    const cw = Math.max(64, Math.round((inst.cssW || 260) * dpr));
    const ch = Math.max(64, Math.round((inst.cssH || 180) * dpr));
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }

    this.#drawInstance(inst, cw, ch, tSec);
  }

  /**
   * @param {RenderInstance} inst
   * @param {number} cw
   * @param {number} ch
   * @param {number} tSec
   */
  #drawInstance(inst, cw, ch, tSec) {
    if (inst.shared && (!inst.shared.gl || inst.shared.gl.isContextLost())) {
      const fresh = this.#sharedContext();
      if (fresh) {
        inst.shared = fresh;
        inst.gl = fresh.gl;
        inst.programs = fresh.programs;
      }
    }
    if (inst.useWebGL && inst.gl && !inst.gl.isContextLost()) {
      const gl = inst.gl;
      const rec = this.#compileProgram(inst, inst.type);
      if (!rec) return;
      if (inst.shared) {
        const surface = inst.shared.canvas;
        // Only ever grows: resizing reallocates, and canvases of different sizes take turns every frame
        if (surface.width < cw) surface.width = cw;
        if (surface.height < ch) surface.height = ch;
      }
      gl.viewport(0, 0, cw, ch);
      gl.useProgram(rec.prog);
      gl.uniform2f(rec.u_res, cw, ch);
      gl.uniform1f(rec.u_time, tSec);
      gl.uniform1f(rec.u_angle, inst.angle);
      gl.uniform1f(rec.u_tilt, inst.tilt);
      gl.uniform1f(rec.u_intensity, inst.intensity);
      if (rec.u_pointer) {
        const ptr = inst.pointer || [0.5, 0.5, 0.0];
        gl.uniform3f(rec.u_pointer, ptr[0] ?? 0.5, ptr[1] ?? 0.5, ptr[2] ?? 0.0);
      }
      if (rec.u_speed) gl.uniform1f(rec.u_speed, inst.speed ?? 1);
      if (rec.u_scale) gl.uniform1f(rec.u_scale, inst.scale ?? 1);
      if (rec.u_tint) gl.uniform3f(rec.u_tint, inst.tintRgb[0], inst.tintRgb[1], inst.tintRgb[2]);
      if (rec.u_tintMix) gl.uniform1f(rec.u_tintMix, inst.tintMix);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (inst.shared) {
        if (!inst.ctx2d) return;
        inst.ctx2d.drawImage(inst.shared.canvas, 0, inst.shared.canvas.height - ch, cw, ch, 0, 0, cw, ch);
      }
      return;
    }

    // Crisp fallback when WebGL2 is disabled
    if (inst.ctx2d) {
      const ctx = inst.ctx2d;
      const g = ctx.createLinearGradient(0, 0, cw, ch);
      g.addColorStop(0, '#4C8EEF');
      g.addColorStop(0.5, '#E052B4');
      g.addColorStop(1, '#EFEFE4');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, cw, ch);
    }
  }
}
