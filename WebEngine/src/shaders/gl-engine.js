/**
 * Zero-dependency WebGL2 Paper Shader Engine (GLSL 300 es)
 * Implements 4 flagship Paper-style shaders with live Apple Pencil 2 azimuth & tilt uniforms:
 * - fluted-glass    (ribbed optical refraction steered by azimuth & tilt)
 * - liquid-metal    (brushed titanium-mercury chrome steered by directional light vector)
 * - mesh-gradient   (wide-gamut organic warped gradient)
 * - halftone-dither (ordered Bayer 4x4 + dot matrix reactive to tilt)
 */

const VERT_SRC = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
out vec2 v_uv;
void main() {
  vec2 p = POS[gl_VertexID];
  v_uv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const FRAG_SHADERS = {
  'fluted-glass': `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform vec2 u_res;
uniform float u_time;
uniform float u_angle;
uniform float u_tilt;
uniform float u_intensity;

void main() {
  vec2 uv = v_uv;
  float rad = radians(u_angle);
  vec2 dir = vec2(cos(rad), sin(rad));
  // Tilt dramatically shifts glass rib density, optical refraction, and prism sheen
  float ribs = mix(7.0, 38.0, u_tilt);
  float phase = dot(uv - 0.5, dir) * ribs * 6.2831853 + u_time * 0.45;
  float refractAmt = mix(0.014, 0.145, u_tilt);
  vec2 sampleUv = clamp(uv + dir * sin(phase) * refractAmt + vec2(-dir.y, dir.x) * cos(phase) * (0.01 + 0.03 * u_tilt), 0.0, 1.0);
  vec2 sampleUvR = clamp(sampleUv + dir * 0.022 * u_tilt, 0.0, 1.0);
  vec2 sampleUvB = clamp(sampleUv - dir * 0.022 * u_tilt, 0.0, 1.0);

  // Rich Display-P3-inspired underlying color fields (integer rad multipliers -> seamless 0°/360° wrap!)
  float t = u_time * 0.28;
  vec2 p1 = vec2(0.30 + 0.10 * sin(t + rad), 0.44 + 0.08 * cos(t * 1.2 + rad));
  vec2 p2 = vec2(0.72 + 0.08 * cos(t * 0.9 - rad), 0.56 + 0.08 * sin(t * 1.1 - rad));
  vec2 p3 = vec2(0.50 + 0.08 * sin(t * 1.4), 0.22 + 0.18 * u_tilt);

  float g1 = exp(-dot((sampleUvR - p1) * vec2(2.6, 2.1), (sampleUvR - p1) * vec2(2.6, 2.1)));
  float g2 = exp(-dot((sampleUvB - p2) * vec2(2.5, 2.0), (sampleUvB - p2) * vec2(2.5, 2.0)));
  float g3 = exp(-dot((sampleUv - p3) * vec2(3.4, 2.6), (sampleUv - p3) * vec2(3.4, 2.6)));

  vec3 col = vec3(0.08, 0.085, 0.115);
  col += g1 * vec3(0.96, 0.36, 0.24);   // warm vermilion
  col += g2 * vec3(0.28, 0.60, 0.98);   // Paper cornflower cobalt
  col += g3 * vec3(0.96, 0.93, 0.84);   // Paper cream highlight

  float ribShade = mix(0.92, 0.72, u_tilt) + mix(0.08, 0.28, u_tilt) * sin(phase + 0.65);
  float specular = pow(max(0.0, cos(phase)), mix(9.0, 3.2, u_tilt)) * (0.14 + 0.46 * u_tilt);
  col = col * ribShade + vec3(specular);
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`,

  'liquid-metal': `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform vec2 u_res;
uniform float u_time;
uniform float u_angle;
uniform float u_tilt;
uniform float u_intensity;

void main() {
  vec2 uv = v_uv;
  float t = u_time * 0.45;
  float rad = radians(u_angle);
  vec2 lightDir = vec2(cos(rad), sin(rad));

  vec2 q = uv * mix(2.6, 7.2, u_tilt);
  float w1 = sin(q.x * 1.35 + cos(q.y * 1.15 + t) * (1.1 + 0.8 * u_tilt));
  float w2 = cos(q.y * 1.25 - sin(q.x * 1.05 - t * 0.8) * (1.1 + 0.8 * u_tilt));
  float ridge = sin((w1 + w2) * 2.0 + dot(uv - 0.5, lightDir) * (4.2 + 4.0 * u_tilt));

  float spec = pow(max(0.0, ridge * 0.5 + 0.5), mix(1.4, 5.2, u_tilt));
  float sheen = pow(max(0.0, 1.0 - abs(ridge)), 4.0);
  vec2 lightPos = vec2(0.5) + lightDir * mix(0.12, 0.42, u_tilt);
  float rim = pow(max(0.0, 1.0 - length(uv - lightPos) * 1.3), 1.8);

  // Brushed liquid titanium-mercury chrome (monochrome + warm tungsten & cool steel)
  float base = 0.06 + spec * 0.86 + sheen * (0.12 + 0.22 * u_tilt);
  vec3 col = vec3(base) + rim * vec3(0.24 * u_tilt + 0.08, 0.14, 0.07) + (1.0 - spec) * vec3(0.02, 0.04, 0.09);
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`,

  'mesh-gradient': `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform vec2 u_res;
uniform float u_time;
uniform float u_angle;
uniform float u_tilt;
uniform float u_intensity;

void main() {
  vec2 uv = v_uv;
  float t = u_time * 0.35;
  float rad = radians(u_angle);
  float warp = mix(0.04, 0.36, u_tilt);

  vec2 w = uv + vec2(
    sin(uv.y * mix(3.2, 6.5, u_tilt) + t + rad) * warp,
    cos(uv.x * mix(3.2, 6.2, u_tilt) - t * 0.9 - rad) * warp
  );

  float a = exp(-dot(w - vec2(0.24, 0.28), w - vec2(0.24, 0.28)) * 3.8);
  float b = exp(-dot(w - vec2(0.78, 0.72), w - vec2(0.78, 0.72)) * 3.4);
  float c = exp(-dot(w - vec2(0.74, 0.22), w - vec2(0.74, 0.22)) * 4.4);
  float d = exp(-dot(w - vec2(0.26, 0.78), w - vec2(0.26, 0.78)) * 4.2);

  vec3 col = vec3(0.09, 0.10, 0.14);
  col += a * vec3(0.50, 0.68, 0.93);  // Paper Blue #81ACEC
  col += b * vec3(0.88, 0.32, 0.71);  // Paper Component Magenta #E052B4
  col += c * vec3(0.95, 0.93, 0.86);  // Paper Cream #EFEFE4
  col += d * vec3(0.22, 0.74, 0.56);  // Paper Emerald
  outColor = vec4(clamp(col * (0.85 + 0.25 * u_intensity), 0.0, 1.0), 1.0);
}`,

  'halftone-dither': `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform vec2 u_res;
uniform float u_time;
uniform float u_angle;
uniform float u_tilt;
uniform float u_intensity;

float bayer4(ivec2 p) {
  int idx = (p.y & 3) * 4 + (p.x & 3);
  const float M[16] = float[16](
     0.0,  8.0,  2.0, 10.0,
    12.0,  4.0, 14.0,  6.0,
     3.0, 11.0,  1.0,  9.0,
    15.0,  7.0, 13.0,  5.0
  );
  return (M[idx] + 0.5) / 16.0;
}

void main() {
  vec2 uv = v_uv;
  float rad = radians(u_angle);
  vec2 center = vec2(0.5) + vec2(cos(rad), sin(rad)) * 0.18;
  float dist = length((uv - center) * vec2(1.15, 1.0));
  float wave = 0.12 * sin(uv.x * 10.0 + u_time * 0.8) * cos(uv.y * 8.0 - u_time * 0.6);
  float lum = clamp(mix(0.95, 1.15, u_intensity) - dist * mix(1.0, 1.55, u_tilt) + wave, 0.0, 1.0);

  float cell = mix(2.0, 4.0, u_tilt);
  ivec2 px = ivec2(floor(gl_FragCoord.xy / cell));
  float on = step(bayer4(px), lum);

  vec3 dark = vec3(0.09, 0.095, 0.11);
  vec3 paper = vec3(0.94, 0.94, 0.89);
  vec3 tint = mix(paper, vec3(0.51, 0.68, 0.93), clamp(dist * 0.9, 0.0, 1.0));
  outColor = vec4(mix(dark, tint, on), 1.0);
}`,

  'grain-gradient': `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform vec2 u_res;
uniform float u_time;
uniform float u_angle;
uniform float u_tilt;
uniform float u_intensity;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

void main() {
  vec2 uv = v_uv;
  float rad = radians(u_angle);
  vec2 dir = vec2(cos(rad), sin(rad));
  float t = u_time * 0.25;
  float grad = clamp(dot(uv - 0.5, dir) * 1.3 + 0.5 + 0.12 * sin(uv.y * 4.0 + t), 0.0, 1.0);

  vec3 cA = vec3(0.95, 0.94, 0.89);  // Paper Cream
  vec3 cB = vec3(0.51, 0.68, 0.93);  // Paper Blue
  vec3 cC = vec3(0.91, 0.44, 0.27);  // Warm Vermilion
  vec3 col = mix(mix(cA, cB, smoothstep(0.0, 0.6, grad)), cC, smoothstep(0.45, 1.0, grad));

  float grain = (hash(gl_FragCoord.xy + fract(u_time)) - 0.5) * mix(0.06, 0.24, u_tilt);
  outColor = vec4(clamp(col + grain, 0.0, 1.0), 1.0);
}`,

  'halftone-cmyk': `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform vec2 u_res;
uniform float u_time;
uniform float u_angle;
uniform float u_tilt;
uniform float u_intensity;

float dotPattern(vec2 p, float deg, float scale, float val) {
  float r = radians(deg);
  mat2 rot = mat2(cos(r), -sin(r), sin(r), cos(r));
  vec2 g = fract(rot * p / scale) - 0.5;
  float radius = sqrt(clamp(val, 0.0, 1.0)) * 0.48;
  return smoothstep(radius + 0.06, radius - 0.06, length(g));
}

void main() {
  vec2 uv = v_uv;
  float t = u_time * 0.35;
  float wave = sin(uv.x * 5.0 + t) * cos(uv.y * 4.0 - t * 0.7);
  float cVal = clamp(0.65 - uv.x * 0.55 + wave * 0.22, 0.0, 1.0);
  float mVal = clamp(0.25 + uv.y * 0.62 - wave * 0.18, 0.0, 1.0);
  float yVal = clamp(0.55 - length(uv - vec2(0.55, 0.45)) * 0.8, 0.0, 1.0);

  float cell = mix(5.0, 13.0, u_tilt);
  vec2 px = gl_FragCoord.xy;
  float c = dotPattern(px, u_angle + 15.0, cell, cVal);
  float m = dotPattern(px, u_angle + 75.0, cell, mVal);
  float y = dotPattern(px, u_angle,        cell, yVal);

  vec3 paper = vec3(0.955, 0.95, 0.91);
  vec3 col = paper;
  col -= c * vec3(0.76, 0.16, 0.05);
  col -= m * vec3(0.08, 0.72, 0.22);
  col -= y * vec3(0.02, 0.08, 0.78);
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`,

  'god-rays': `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform vec2 u_res;
uniform float u_time;
uniform float u_angle;
uniform float u_tilt;
uniform float u_intensity;

void main() {
  vec2 uv = v_uv;
  float rad = radians(u_angle);
  vec2 origin = vec2(0.5) + vec2(cos(rad), sin(rad)) * 0.68;
  vec2 d = uv - origin;
  float ang = atan(d.y, d.x);
  float dist = length(d);

  float rays = sin(ang * mix(10.0, 22.0, u_intensity) + u_time * 0.7) * 0.5 + 0.5;
  float rays2 = sin(ang * 17.0 - u_time * 0.45 + 1.3) * 0.5 + 0.5;
  float beam = pow(rays * 0.65 + rays2 * 0.35, mix(1.4, 3.2, u_tilt));
  float falloff = exp(-dist * mix(1.1, 2.2, u_tilt));

  vec3 bg = vec3(0.06, 0.075, 0.11);
  vec3 shaft = mix(vec3(0.51, 0.68, 0.93), vec3(0.97, 0.95, 0.88), beam);
  vec3 col = bg + shaft * beam * falloff * 1.45;
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`,

  'paper-texture': `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform vec2 u_res;
uniform float u_time;
uniform float u_angle;
uniform float u_tilt;
uniform float u_intensity;

float h21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x),
    mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

void main() {
  vec2 p = v_uv * vec2(18.0, 18.0);
  float f1 = noise(p * 1.8);
  float f2 = noise(p * 5.2 + 4.1);
  float fiber = f1 * 0.6 + f2 * 0.4;

  float rad = radians(u_angle);
  vec2 light = vec2(cos(rad), sin(rad));
  float nx = noise((p + vec2(0.08, 0.0)) * 4.5) - noise((p - vec2(0.08, 0.0)) * 4.5);
  float ny = noise((p + vec2(0.0, 0.08)) * 4.5) - noise((p - vec2(0.0, 0.08)) * 4.5);
  float relief = dot(vec2(nx, ny), light) * mix(0.25, 0.95, u_tilt);

  vec3 base = vec3(0.935, 0.928, 0.892);
  vec3 col = base + (fiber - 0.5) * 0.07 + relief * 0.24;
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`
};

export const SHADER_TYPES = Object.keys(FRAG_SHADERS);

export class PaperShaderEngine {
  constructor() {
    this.instances = new Map();
    this.lastDrawMs = 0.6;
    this.startTime = performance.now();
    this._io = typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver((entries) => {
          for (const entry of entries) {
            const inst = this.instances.get(entry.target);
            if (inst) inst.isVisible = entry.isIntersecting;
          }
        }, { rootMargin: '80px' })
      : null;
    this._ro = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver((entries) => {
          for (const entry of entries) {
            const inst = this.instances.get(entry.target);
            if (inst && entry.contentRect) {
              inst.cssW = Math.round(entry.contentRect.width);
              inst.cssH = Math.round(entry.contentRect.height);
            }
          }
        })
      : null;
  }

  register(canvas, config = {}) {
    if (!canvas) return null;
    const existing = this.instances.get(canvas);
    if (existing) {
      if (config.type && config.type !== existing.type) {
        existing.type = config.type;
        if (existing.useWebGL && existing.gl && !existing.gl.isContextLost()) {
          this.#compileProgram(existing, existing.type);
        }
      }
      if (config.angle != null) { existing.angle = config.angle; existing.targetAngle = config.angle; }
      if (config.tilt != null) { existing.tilt = config.tilt; existing.targetTilt = config.tilt; }
      if (config.intensity != null) existing.intensity = config.intensity;
      if (config.speed != null) existing.speed = Math.max(0, Math.min(3, Number(config.speed)));
      if (config.tintHex !== undefined) this.#applyTintHex(existing, config.tintHex);
      return existing;
    }

    const inst = {
      canvas,
      type: config.type || 'fluted-glass',
      angle: config.angle ?? 132,
      targetAngle: config.angle ?? 132,
      tilt: config.tilt ?? 0.52,
      targetTilt: config.tilt ?? 0.52,
      intensity: config.intensity ?? 0.58,
      speed: config.speed ?? 1.0,
      tintHex: config.tintHex || null,
      tintRgb: [1, 1, 1],
      tintMix: 0.0,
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
    if (config.tintHex) this.#applyTintHex(inst, config.tintHex);

    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false
    });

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
      canvas.addEventListener('webglcontextlost', inst._onContextLost, false);
      canvas.addEventListener('webglcontextrestored', inst._onContextRestored, false);
      this.#compileProgram(inst, inst.type);
    } else {
      inst.ctx2d = canvas.getContext('2d');
    }

    this.instances.set(canvas, inst);
    this._io?.observe(canvas);
    this._ro?.observe(canvas);
    this.#renderInstance(inst, (performance.now() - this.startTime) * 0.001);
    return inst;
  }

  #releaseInstance(inst) {
    if (!inst) return;
    if (inst.canvas) {
      this._io?.unobserve(inst.canvas);
      this._ro?.unobserve(inst.canvas);
      if (inst._onContextLost) inst.canvas.removeEventListener('webglcontextlost', inst._onContextLost, false);
      if (inst._onContextRestored) inst.canvas.removeEventListener('webglcontextrestored', inst._onContextRestored, false);
    }
    if (inst.gl) {
      try {
        Object.values(inst.programs || {}).forEach((rec) => {
          if (rec?.prog) inst.gl.deleteProgram(rec.prog);
        });
        inst.gl.getExtension('WEBGL_lose_context')?.loseContext();
      } catch {}
      inst.gl = null;
      inst.programs = {};
    }
  }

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

  #applyTintHex(inst, hex) {
    if (!hex || hex === 'default') {
      inst.tintHex = null;
      inst.tintRgb = [1, 1, 1];
      inst.tintMix = 0.0;
      return;
    }
    const clean = hex.replace('#', '');
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return;
    inst.tintHex = `#${clean.toUpperCase()}`;
    inst.tintRgb = [
      parseInt(clean.slice(0, 2), 16) / 255,
      parseInt(clean.slice(2, 4), 16) / 255,
      parseInt(clean.slice(4, 6), 16) / 255
    ];
    inst.tintMix = 0.62;
  }

  update(canvas, patch) {
    const inst = this.instances.get(canvas);
    if (!inst) return;
    if (patch.type && patch.type !== inst.type) {
      inst.type = patch.type;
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
    if (patch.tintHex !== undefined) this.#applyTintHex(inst, patch.tintHex);
    // Let the single vsync rAF renderAll() pass draw once per frame (zero double-draw stutter!)
  }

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
      this.#renderInstance(inst, inst.phaseSec);
    }
    const elapsed = performance.now() - t0;
    this.lastDrawMs = this.lastDrawMs * 0.85 + elapsed * 0.15;
    return this.lastDrawMs;
  }

  #compileProgram(inst, type) {
    if (inst.programs[type]) return inst.programs[type];
    if (inst.failedTypes?.has(type)) return null;
    const gl = inst.gl;
    if (!gl || gl.isContextLost()) return null;
    const rawFrag = FRAG_SHADERS[type] || FRAG_SHADERS['fluted-glass'];
    // Inject live custom color tint uniform cleanly across all 8 WebGL2 shaders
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

    const prog = gl.createProgram();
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

    const record = {
      prog,
      u_res: gl.getUniformLocation(prog, 'u_res'),
      u_time: gl.getUniformLocation(prog, 'u_time'),
      u_angle: gl.getUniformLocation(prog, 'u_angle'),
      u_tilt: gl.getUniformLocation(prog, 'u_tilt'),
      u_intensity: gl.getUniformLocation(prog, 'u_intensity'),
      u_tint: gl.getUniformLocation(prog, 'u_tint'),
      u_tintMix: gl.getUniformLocation(prog, 'u_tintMix')
    };
    inst.programs[type] = record;
    return record;
  }

  #shader(gl, kind, src) {
    const sh = gl.createShader(kind);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      console.warn('WebGL2 shader compile error:', gl.getShaderInfoLog(sh));
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  #renderInstance(inst, tSec) {
    const { canvas } = inst;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.max(64, Math.round((inst.cssW || 260) * dpr));
    const ch = Math.max(64, Math.round((inst.cssH || 180) * dpr));
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }

    if (inst.useWebGL && inst.gl && !inst.gl.isContextLost()) {
      const gl = inst.gl;
      const rec = this.#compileProgram(inst, inst.type);
      if (!rec) return;
      gl.viewport(0, 0, cw, ch);
      gl.useProgram(rec.prog);
      gl.uniform2f(rec.u_res, cw, ch);
      gl.uniform1f(rec.u_time, tSec);
      gl.uniform1f(rec.u_angle, inst.angle);
      gl.uniform1f(rec.u_tilt, inst.tilt);
      gl.uniform1f(rec.u_intensity, inst.intensity);
      if (rec.u_tint) gl.uniform3f(rec.u_tint, inst.tintRgb[0], inst.tintRgb[1], inst.tintRgb[2]);
      if (rec.u_tintMix) gl.uniform1f(rec.u_tintMix, inst.tintMix);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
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
