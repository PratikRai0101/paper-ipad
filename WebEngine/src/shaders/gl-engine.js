/**
 * Zero-dependency WebGL2 Paper Shader Engine (GLSL 300 es)
 * Implements 17 flagship Paper-style shaders with live Apple Pencil 2 azimuth & tilt uniforms:
 * - fluted-glass    (ribbed optical refraction steered by azimuth & tilt)
 * - liquid-metal    (brushed titanium-mercury chrome steered by directional light vector)
 * - mesh-gradient   (wide-gamut organic warped gradient)
 * - halftone-dither (ordered Bayer 4x4 + dot matrix reactive to tilt)
 * - grain-gradient  (analog film grain wash)
 * - halftone-cmyk   (retro four-plate print dots)
 * - god-rays        (volumetric light shafts)
 * - paper-texture   (deckled fiber raking light)
 * - dot-orbit       (animated orbital dot clusters)
 * - dot-grid        (architectural precision dot grid)
 * - warp            (organic domain-warped fluid ribbons)
 * - spiral          (anti-aliased logarithmic optical spiral)
 * - water           (refractive caustic water ripples)
 * - perlin-noise    (layered FBM topographic contours)
 * - voronoi         (lit cellular Voronoi facets)
 * - neuro-noise     (glowing neural interference filaments)
 * - metaballs       (smooth-min glowing liquid metaballs)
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

  vec3 bg = vec3(0.055, 0.035, 0.085);
  vec3 shaft = mix(vec3(1.0, 0.52, 0.16), vec3(1.0, 0.95, 0.76), beam);
  vec3 col = bg + shaft * beam * falloff * 1.65 + vec3(1.0, 0.86, 0.52) * pow(falloff, 3.0) * 0.25;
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
  vec2 uv = v_uv;
  vec2 p = uv * vec2(18.0, 18.0);
  float f1 = noise(p * 1.8);
  float f2 = noise(p * 5.2 + 4.1);
  float fiber = f1 * 0.6 + f2 * 0.4;

  float rad = radians(u_angle);
  vec2 light = vec2(cos(rad), sin(rad));
  float nx = noise((p + vec2(0.08, 0.0)) * 4.5) - noise((p - vec2(0.08, 0.0)) * 4.5);
  float ny = noise((p + vec2(0.0, 0.08)) * 4.5) - noise((p - vec2(0.0, 0.08)) * 4.5);
  float relief = dot(vec2(nx, ny), light) * mix(0.35, 1.25, u_tilt);

  // Broad deckle folds give the sheet a visible raking-light topography even at small sizes.
  float foldPhase = dot(uv - 0.5, light) * 5.2 + sin(uv.x * 4.1 + uv.y * 2.7) * 0.7;
  float fold = sin(foldPhase) * 0.55 + sin(foldPhase * 1.9 + 1.4) * 0.25;
  float crumple = noise(p * 0.75 + light * 3.0) - 0.5;
  float deckle = smoothstep(0.55, 1.0, max(abs(uv.x - 0.5), abs(uv.y - 0.5)) * 1.55);

  vec3 base = vec3(0.86, 0.80, 0.67);
  vec3 col = base + (fiber - 0.5) * 0.16 + relief * 0.34;
  col += fold * mix(0.035, 0.085, u_tilt) * vec3(1.0, 0.84, 0.62) + crumple * 0.09;
  col -= deckle * vec3(0.10, 0.085, 0.06);
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`,

  'dot-orbit': `#version 300 es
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
  vec2 p = (uv - 0.5) * vec2(u_res.x / max(u_res.y, 1.0), 1.0);
  float rad = radians(u_angle);
  float ca = cos(rad);
  float sa = sin(rad);
  vec2 lightDir = vec2(ca, sa);
  vec2 perp = vec2(-sa, ca);
  float tilt = clamp(u_tilt, 0.0, 1.0);
  float power = clamp(u_intensity, 0.0, 1.0);
  float t = u_time * mix(0.35, 0.8, power);

  // Rotate coordinates with azimuth so the whole orbital field turns seamlessly 0..360°
  vec2 pr = vec2(dot(p, lightDir), dot(p, perp));
  float ang = atan(pr.y, pr.x);
  float r = length(pr) + 1e-4;

  float arms = floor(mix(8.0, 15.0, tilt));
  float rings = mix(6.0, 11.5, tilt);
  float band = r * rings - t * 0.85;
  float ringIdx = floor(band);
  float fy = fract(band) - 0.5;

  float orbitAngle = (ang + rad + t * 0.28) * arms / 6.2831853;
  float ax = fract(orbitAngle + ringIdx * 0.5) - 0.5;

  // Convert angular and radial cell offsets back to isotropic physical space
  float arc = ax * (6.2831853 * max(r, 0.06) / arms);
  float radOff = fy / rings;
  vec2 cell = vec2(arc, radOff);
  float d = length(cell);

  float cluster = 0.5 + 0.5 * sin(ringIdx * 2.37 + rad + t * 1.2);
  float pulse = smoothstep(0.15, 0.85, cluster);
  float dotR = mix(0.016, 0.052, tilt) * (0.55 + 0.75 * pulse);
  float aa = fwidth(d) * 1.4 + 1e-4;
  float dotMask = smoothstep(dotR + aa, dotR - aa, d);
  float halo = exp(-d * mix(26.0, 12.0, tilt)) * 0.35;

  float facing = 0.5 + 0.5 * dot(normalize(pr + vec2(1e-4)), lightDir);
  vec3 dotCol = mix(vec3(0.98, 0.80, 0.48), vec3(0.36, 0.66, 1.0), facing);
  dotCol = mix(dotCol, vec3(0.96, 0.94, 0.88), pulse * 0.4);

  vec3 col = vec3(0.045, 0.052, 0.082);
  col += vec3(0.10, 0.17, 0.30) * exp(-r * 2.4) * (0.5 + 0.5 * facing);
  col += (dotCol * dotMask * (0.55 + 1.25 * pulse) + dotCol * halo * (0.4 + 0.8 * pulse)) * (0.65 + 0.75 * power);
  col *= 1.0 - 0.28 * smoothstep(0.55, 1.05, r);
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`,

  'dot-grid': `#version 300 es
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
  vec2 lightDir = vec2(cos(rad), sin(rad));
  float tilt = clamp(u_tilt, 0.0, 1.0);
  float power = clamp(u_intensity, 0.0, 1.0);
  float t = u_time * 0.55;

  // Architectural pixel-precise grid whose cell size & dot radius respond to Pencil tilt
  float cell = mix(20.0, 64.0, tilt);
  vec2 g = (uv * u_res) / cell;
  vec2 id = floor(g);
  vec2 f = fract(g) - 0.5;

  float sweepPos = dot(uv - 0.5, lightDir) * mix(1.8, 3.6, tilt) + 0.28 * sin(t * 0.8);
  float sweep = exp(-sweepPos * sweepPos * 3.6);
  float rimBand = sweepPos - 0.48;
  float fine = exp(-rimBand * rimBand * 6.0) * 0.6;

  float shimmer = 0.5 + 0.5 * sin(id.x * 0.73 + id.y * 0.91 - t * 0.7);
  float radius = mix(0.085, 0.30, tilt) * (0.72 + 0.40 * shimmer) * (0.85 + 0.35 * sweep);
  float d = length(f);
  float aa = fwidth(d) * 1.2 + 1e-4;
  float dotMask = smoothstep(radius + aa, radius - aa, d);
  float halo = exp(-d * mix(13.0, 7.0, tilt)) * 0.20;

  // Hairline architectural construction grid
  float lineX = 1.0 - smoothstep(0.0, 0.014, abs(f.x));
  float lineY = 1.0 - smoothstep(0.0, 0.014, abs(f.y));
  float gridLine = max(lineX, lineY) * 0.06;

  vec3 bg = mix(vec3(0.035, 0.045, 0.07), vec3(0.075, 0.095, 0.135), uv.y);
  vec3 dotCol = mix(vec3(0.95, 0.92, 0.84), vec3(0.36, 0.67, 1.0), clamp(0.25 + 0.75 * sweep + 0.15 * tilt, 0.0, 1.0));
  dotCol = mix(dotCol, vec3(0.98, 0.62, 0.36), fine * 0.55);

  vec3 col = bg;
  col += vec3(0.30, 0.50, 0.88) * gridLine * (0.4 + 0.6 * tilt);
  col += dotCol * (dotMask * (0.38 + 0.85 * sweep + 0.22 * tilt) + halo * (0.25 + 0.85 * sweep));
  col += dotCol * fine * dotMask * 0.45;
  col *= 0.72 + 0.45 * power;
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`,

  'warp': `#version 300 es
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
  float ca = cos(rad);
  float sa = sin(rad);
  vec2 lightDir = vec2(ca, sa);
  vec2 perp = vec2(-sa, ca);
  float tilt = clamp(u_tilt, 0.0, 1.0);
  float power = clamp(u_intensity, 0.0, 1.0);
  float t = u_time * 0.34;

  vec2 q = uv - 0.5;
  vec2 rot = vec2(dot(q, lightDir), dot(q, perp));
  vec2 p = rot * mix(3.2, 5.8, tilt) + vec2(0.0, t * 0.35);

  // Two-stage domain warp for silky organic fluid ribbons
  vec2 w1 = vec2(
    sin(p.y * 1.45 + t + rot.x * 4.1) * 0.65 + cos(p.x * 1.1 - t * 0.7 + rot.y * 3.4) * 0.35,
    cos(p.x * 1.55 - t * 0.85 + rot.y * 4.4) * 0.6 + sin(p.y * 1.2 + t * 0.6 - rot.x * 3.2) * 0.4
  );
  vec2 p1 = p + w1 * mix(0.45, 1.65, tilt);
  vec2 w2 = vec2(
    sin(p1.y * 1.85 - t * 0.55 + rot.x * 5.2),
    cos(p1.x * 1.7 + t * 0.72 + rot.y * 4.5)
  );
  vec2 p2 = p1 + w2 * (0.32 + 0.62 * tilt);

  float ribbon = sin(p2.x * 1.15 + p2.y * 0.95 + t * 0.6 + rot.x * 2.6);
  float flow = 0.5 + 0.5 * sin((p2.x - p2.y * 0.7) * 1.35 + sin(p2.y * 1.4 - t * 0.4) * 1.8 + t);
  float sheen = pow(max(0.0, 1.0 - abs(ribbon)), 9.0);

  vec3 deep = vec3(0.035, 0.06, 0.15);
  vec3 cobalt = vec3(0.18, 0.45, 0.94);
  vec3 magenta = vec3(0.87, 0.24, 0.66);
  vec3 emerald = vec3(0.12, 0.72, 0.58);
  vec3 cream = vec3(0.97, 0.86, 0.58);

  vec3 col = mix(deep, cobalt, smoothstep(-0.65, 0.85, ribbon));
  col = mix(col, magenta, smoothstep(0.18, 0.95, flow) * 0.64);
  col = mix(col, emerald, smoothstep(0.55, 0.0, abs(ribbon + 0.35)) * 0.34 * tilt);
  col += cream * sheen * (0.32 + 0.5 * tilt);
  col += cobalt * pow(max(0.0, sin(p2.y * 1.1 + t * 0.8 + rot.x * 2.4)), 5.0) * 0.25;

  float vignette = smoothstep(1.15, 0.32, length(q * vec2(1.05, 1.0)));
  col *= 0.75 + 0.42 * power;
  col *= 0.45 + 0.55 * vignette;
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`,

  'spiral': `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform vec2 u_res;
uniform float u_time;
uniform float u_angle;
uniform float u_tilt;
uniform float u_intensity;

void main() {
  vec2 p = (v_uv - 0.5) * vec2(u_res.x / max(u_res.y, 1.0), 1.0);
  float rad = radians(u_angle);
  float ca = cos(rad);
  float sa = sin(rad);
  vec2 lightDir = vec2(ca, sa);
  vec2 perp = vec2(-sa, ca);
  float tilt = clamp(u_tilt, 0.0, 1.0);
  float power = clamp(u_intensity, 0.0, 1.0);
  float t = u_time * 0.4;

  // Rotate space by azimuth -> optical spiral rotates seamlessly 0..360°
  vec2 rp = vec2(dot(p, lightDir), dot(p, perp));
  float r = length(rp);
  float a = atan(rp.y, rp.x);

  float tighten = mix(2.2, 4.8, tilt);
  float swirl = a + tighten * log(r + 0.035) + t;
  float phase = swirl * 6.0;
  float wave = sin(phase);
  float aa = fwidth(wave) * 1.6 + 0.002;
  float line = smoothstep(0.70 - aa, 0.92 + aa, wave);
  float hairline = smoothstep(0.985 - aa, 0.999, wave);

  float envelope = exp(-r * mix(1.5, 2.6, tilt));
  float core = exp(-r * 16.0);
  float rimGlow = exp(-abs(r - 0.34) * 14.0) * 0.5;

  float hue = 0.5 + 0.5 * sin(r * 6.5 - t * 1.2 + rad + a);
  vec3 cool = vec3(0.28, 0.64, 1.0);
  vec3 warm = vec3(1.0, 0.70, 0.34);
  vec3 magenta = vec3(0.92, 0.30, 0.72);
  vec3 ink = vec3(0.035, 0.04, 0.075);

  vec3 col = ink + cool * exp(-r * 2.2) * 0.14;
  vec3 armCol = mix(cool, warm, smoothstep(0.15, 0.9, hue));
  armCol = mix(armCol, magenta, smoothstep(0.55, 1.0, hue) * 0.4);
  col += armCol * line * (envelope * 1.25 + rimGlow * 0.55) * (0.65 + 0.55 * power);
  col += vec3(0.98, 0.96, 0.90) * hairline * envelope * 0.45;
  col += vec3(0.95, 0.97, 1.0) * core * (0.85 + 0.35 * tilt);
  col += armCol * 0.07 * (1.0 - smoothstep(0.0, 0.9, r));
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`,

  'water': `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform vec2 u_res;
uniform float u_time;
uniform float u_angle;
uniform float u_tilt;
uniform float u_intensity;

void main() {
  vec2 p = (v_uv - 0.5) * vec2(u_res.x / max(u_res.y, 1.0), 1.0);
  float rad = radians(u_angle);
  vec2 lightDir = vec2(cos(rad), sin(rad));
  vec2 perp = vec2(-lightDir.y, lightDir.x);
  float tilt = clamp(u_tilt, 0.0, 1.0);
  float power = clamp(u_intensity, 0.0, 1.0);
  float t = u_time * 0.72;

  float freq = mix(8.0, 15.0, tilt);
  vec2 q = p * freq;
  float dirPhase = dot(p, lightDir) * 3.4;
  float crossPhase = dot(p, perp) * 2.7;

  float h1 = sin(q.x + t + sin(q.y * 0.85 + t * 0.6) * 1.4 + dirPhase);
  float h2 = cos(q.y * 0.92 - t * 0.8 + sin(q.x * 0.75 - t * 0.5) * 1.2 + crossPhase);
  float h3 = sin((q.x + q.y) * 0.72 + t * 0.45 + dirPhase * 0.5);
  float height = h1 * 0.5 + h2 * 0.36 + h3 * 0.18;

  // Caustic network: bright refracted filaments where ripples interfere
  float c1 = sin(q.x * 1.12 + t + sin(q.y * 1.25 + t * 0.7) * 1.7 + dirPhase * 0.8);
  float c2 = cos(q.y * 1.18 - t * 0.85 + sin(q.x * 1.15 - t * 0.55) * 1.5 + crossPhase * 0.8);
  float caustic = pow(max(0.0, 1.0 - abs(c1 + c2) * 0.5), mix(3.0, 6.5, tilt));
  float causticFine = pow(max(0.0, 1.0 - abs(c1 * c2) * 3.2), 4.0) * 0.55;

  // Specular glint from azimuth-steered normal
  vec3 n = normalize(vec3((c1 - c2) * 0.28, (h1 - h2) * 0.35, 1.0));
  vec3 lightVec = normalize(vec3(lightDir * 0.85, 0.9));
  float spec = pow(max(0.0, dot(n, lightVec)), mix(42.0, 96.0, tilt));
  float sheen = pow(max(0.0, dot(normalize(vec3(lightDir, 0.6)), n)), 8.0) * 0.22;

  vec3 abyss = vec3(0.012, 0.065, 0.12);
  vec3 lagoon = vec3(0.05, 0.36, 0.48);
  vec3 sea = mix(abyss, lagoon, 0.45 + 0.35 * height + 0.12 * (1.0 - length(p)));
  sea += vec3(0.12, 0.58, 0.66) * caustic * (0.5 + 0.5 * tilt);
  sea += vec3(0.55, 0.90, 0.92) * causticFine * (0.35 + 0.45 * power);
  sea += vec3(0.98, 0.99, 0.95) * spec * (1.25 + 0.65 * tilt);
  sea += vec3(0.65, 0.86, 0.98) * sheen * (0.6 + 0.4 * power);
  sea *= 0.82 + 0.26 * power;
  outColor = vec4(clamp(sea, 0.0, 1.0), 1.0);
}`,

  'perlin-noise': `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform vec2 u_res;
uniform float u_time;
uniform float u_angle;
uniform float u_tilt;
uniform float u_intensity;

vec2 hashGrad(vec2 p) {
  vec2 h = vec2(
    dot(p, vec2(127.1, 311.7)),
    dot(p, vec2(269.5, 183.3))
  );
  return fract(sin(h) * 43758.5453) * 2.0 - 1.0;
}

float perlin(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = dot(hashGrad(i), f);
  float b = dot(hashGrad(i + vec2(1.0, 0.0)), f - vec2(1.0, 0.0));
  float c = dot(hashGrad(i + vec2(0.0, 1.0)), f - vec2(0.0, 1.0));
  float d = dot(hashGrad(i + vec2(1.0, 1.0)), f - vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float amp = 0.55;
  mat2 m = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 5; i++) {
    v += amp * perlin(p);
    p = m * p * 2.03 + vec2(11.7, 5.3);
    amp *= 0.5;
  }
  return v;
}

void main() {
  vec2 uv = v_uv;
  vec2 p = (uv - 0.5) * vec2(u_res.x / max(u_res.y, 1.0), 1.0);
  float rad = radians(u_angle);
  float ca = cos(rad);
  float sa = sin(rad);
  vec2 lightDir = vec2(ca, sa);
  vec2 perp = vec2(-sa, ca);
  float tilt = clamp(u_tilt, 0.0, 1.0);
  float power = clamp(u_intensity, 0.0, 1.0);
  float t = u_time * 0.14;

  vec2 rp = vec2(dot(p, lightDir), dot(p, perp));
  vec2 q = rp * mix(3.4, 6.2, tilt) + vec2(t, -t * 0.55);

  float h = fbm(q) * 1.25 + 0.5;
  float levels = mix(7.0, 13.0, tilt);
  float x = h * levels + t * 0.9;
  float dLine = abs(fract(x + 0.5) - 0.5);
  float aa = fwidth(x) * 1.4 + 1e-4;
  float contour = 1.0 - smoothstep(0.015, 0.035 + aa, dLine);
  float contourSoft = exp(-dLine * 18.0) * 0.35;

  // Cheap topographic hillshade from screen-space derivatives of the height field
  vec2 grad = vec2(dFdx(h), dFdy(h)) * 160.0;
  float shade = clamp(0.5 + dot(grad, lightDir) * 0.65, 0.0, 1.0);

  vec3 valley = vec3(0.035, 0.065, 0.13);
  vec3 cobalt = vec3(0.12, 0.34, 0.58);
  vec3 sage = vec3(0.34, 0.62, 0.56);
  vec3 sand = vec3(0.92, 0.84, 0.66);
  vec3 paper = vec3(0.97, 0.95, 0.89);

  vec3 col = mix(valley, cobalt, smoothstep(0.18, 0.55, h));
  col = mix(col, sage, smoothstep(0.45, 0.72, h) * 0.75);
  col = mix(col, sand, smoothstep(0.70, 0.88, h) * 0.85);
  col = mix(col, paper, smoothstep(0.88, 1.02, h));
  col *= 0.62 + 0.72 * shade;
  col += vec3(0.95, 0.93, 0.86) * contour * (0.32 + 0.38 * tilt);
  col += vec3(0.55, 0.75, 0.95) * contourSoft * (0.30 + 0.25 * power);
  col *= 0.85 + 0.22 * power;
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`,

  'voronoi': `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform vec2 u_res;
uniform float u_time;
uniform float u_angle;
uniform float u_tilt;
uniform float u_intensity;

vec2 hash22(vec2 p) {
  vec2 n = vec2(
    dot(p, vec2(127.1, 311.7)),
    dot(p, vec2(269.5, 183.3))
  );
  return fract(sin(n) * 43758.5453);
}

void main() {
  vec2 uv = v_uv;
  float rad = radians(u_angle);
  vec2 lightDir = vec2(cos(rad), sin(rad));
  float tilt = clamp(u_tilt, 0.0, 1.0);
  float power = clamp(u_intensity, 0.0, 1.0);
  float t = u_time * 0.42;

  vec2 p = (uv - 0.5) * vec2(u_res.x / max(u_res.y, 1.0), 1.0) * mix(4.4, 9.5, tilt) + vec2(0.37, 0.61);
  vec2 n = floor(p);
  vec2 f = fract(p);

  float f1 = 8.0;
  float f2 = 8.0;
  vec2 mr = vec2(0.0);
  vec2 mg = vec2(0.0);

  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 o = hash22(n + g);
      o = 0.5 + 0.5 * sin(t + 6.2831853 * o + vec2(0.0, 1.5707963));
      vec2 r = g + o - f;
      float d = dot(r, r);
      if (d < f1) {
        f2 = f1;
        f1 = d;
        mr = r;
        mg = g;
      } else if (d < f2) {
        f2 = d;
      }
    }
  }

  float d1 = sqrt(f1);
  float d2 = sqrt(f2);
  float edge = d2 - d1;
  float aa = fwidth(edge) * 1.5 + 1e-4;
  float ridge = 1.0 - smoothstep(0.015, 0.05 + aa, edge);

  vec2 cellId = n + mg;
  vec2 rnd = hash22(cellId);
  vec2 toCenter = normalize(-mr + vec2(1e-4));
  float lit = clamp(0.5 + 0.5 * dot(toCenter, lightDir), 0.0, 1.0);
  float facet = pow(lit, 1.4) * (0.55 + 0.45 * rnd.x);
  float bevel = pow(max(0.0, 1.0 - edge * 2.4), 2.0);

  vec3 shadowCol = vec3(0.055, 0.07, 0.12);
  vec3 cobalt = vec3(0.24, 0.50, 0.92);
  vec3 magenta = vec3(0.80, 0.30, 0.68);
  vec3 gold = vec3(0.98, 0.82, 0.48);
  vec3 cream = vec3(0.96, 0.95, 0.90);

  vec3 base = mix(shadowCol, cobalt, facet * 0.85);
  base = mix(base, magenta, smoothstep(0.55, 0.95, rnd.y) * lit * 0.55);
  base = mix(base, gold, pow(max(0.0, (lit - 0.55) / 0.45), 2.0) * 0.65);
  base += cream * pow(max(0.0, lit), 6.0) * 0.42;
  base *= 0.72 + 0.35 * bevel;
  base += vec3(0.86, 0.93, 1.0) * ridge * (0.42 + 0.38 * tilt);
  base *= 0.82 + 0.26 * power;

  vec2 v = uv - 0.5;
  base *= 0.58 + 0.42 * smoothstep(0.82, 0.28, length(v));
  outColor = vec4(clamp(base, 0.0, 1.0), 1.0);
}`,

  'neuro-noise': `#version 300 es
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
  vec2 p = (uv - 0.5) * vec2(u_res.x / max(u_res.y, 1.0), 1.0);
  float rad = radians(u_angle);
  float ca = cos(rad);
  float sa = sin(rad);
  vec2 lightDir = vec2(ca, sa);
  vec2 perp = vec2(-sa, ca);
  float tilt = clamp(u_tilt, 0.0, 1.0);
  float power = clamp(u_intensity, 0.0, 1.0);
  float t = u_time * 0.38;

  // Azimuth-rotated frame keeps the neuro-web seamless across 0..360°
  vec2 rp = vec2(dot(p, lightDir), dot(p, perp));
  float freq = mix(3.0, 4.8, tilt);
  vec2 q = rp * freq;

  float n1 = sin(q.x * 2.1 + t + sin(q.y * 1.9 - t * 0.8) * 1.75);
  float n2 = cos(q.y * 2.3 - t * 0.9 + cos(q.x * 2.0 + t * 0.7) * 1.55);
  float fieldA = n1 + n2;
  float filA = abs(fieldA);
  float aaA = fwidth(fieldA) * 1.2 + 0.004;
  float filamentA = 1.0 - smoothstep(0.02, 0.075 + aaA, filA);
  float glowA = exp(-filA * mix(2.6, 5.2, tilt));

  float n3 = sin(q.x * 1.35 + q.y * 1.15 + sin(q.y * 1.5 - q.x * 1.1 + t * 0.6) * 2.1 + t * 0.55);
  float n4 = cos(q.y * 1.45 - q.x * 1.25 + sin(q.x * 1.6 + q.y * 1.05 - t * 0.75) * 1.9 - t * 0.4);
  float fieldB = n3 + n4 * 0.85;
  float filB = abs(fieldB);
  float aaB = fwidth(fieldB) * 1.2 + 0.004;
  float filamentB = 1.0 - smoothstep(0.015, 0.065 + aaB, filB);
  float glowB = exp(-filB * mix(3.2, 6.0, tilt));

  float hub = exp(-length(rp) * mix(5.0, 9.0, tilt));
  float hue = 0.5 + 0.5 * dot(normalize(rp + vec2(1e-4)), lightDir);
  vec3 cool = vec3(0.20, 0.72, 1.0);
  vec3 warm = vec3(0.96, 0.28, 0.74);
  vec3 cream = vec3(0.97, 0.96, 0.90);
  vec3 accent = mix(cool, warm, hue);

  vec3 col = vec3(0.018, 0.026, 0.052) + vec3(0.05, 0.075, 0.14) * exp(-length(p) * 2.2);
  col += accent * (glowA * 0.65 + glowB * 0.55) * (0.5 + 0.65 * power);
  col += accent * hub * 0.35;
  col += cream * (filamentA * 0.65 + filamentB * 0.8) * (0.55 + 0.45 * power);
  col += cool * exp(-abs(fieldB) * 11.0) * 0.32;
  col *= 0.82 + 0.26 * power;
  col *= 1.0 - 0.25 * smoothstep(0.62, 1.05, length(p));
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`,

  'metaballs': `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform vec2 u_res;
uniform float u_time;
uniform float u_angle;
uniform float u_tilt;
uniform float u_intensity;

float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

void main() {
  vec2 uv = v_uv;
  vec2 p = (uv - 0.5) * vec2(u_res.x / max(u_res.y, 1.0), 1.0);
  float rad = radians(u_angle);
  float ca = cos(rad);
  float sa = sin(rad);
  vec2 dir = vec2(ca, sa);
  vec2 perp = vec2(-sa, ca);
  float tilt = clamp(u_tilt, 0.0, 1.0);
  float power = clamp(u_intensity, 0.0, 1.0);
  float t = u_time * 0.62;

  vec2 c1 = dir * 0.23 + vec2(sin(t * 0.82), cos(t * 0.71)) * 0.065;
  vec2 c2 = perp * 0.21 + vec2(cos(t * 0.63), sin(t * 0.94)) * 0.05;
  vec2 c3 = -dir * 0.19 + vec2(sin(t * 0.54 + 2.1), cos(t * 0.67 + 1.2)) * 0.06;
  vec2 c4 = -perp * 0.17 + vec2(cos(t * 0.74 + 3.2), sin(t * 0.51 + 2.4)) * 0.045;
  vec2 c5 = vec2(sin(t * 0.45 + 1.4), cos(t * 0.58 + 0.6)) * mix(0.10, 0.17, tilt);

  float rBase = mix(0.105, 0.15, tilt);
  float d = length(p - c1) - rBase;
  d = smin(d, length(p - c2) - rBase * (0.74 + 0.20 * sin(t * 0.9)), 0.13);
  d = smin(d, length(p - c3) - rBase * 0.92, 0.12);
  d = smin(d, length(p - c4) - rBase * 0.76, 0.11);
  d = smin(d, length(p - c5) - rBase * 0.66, 0.10);

  float aa = fwidth(d) * 1.6 + 0.001;
  float body = 1.0 - smoothstep(-aa, aa, d);
  float rim = exp(-abs(d + 0.01) * 44.0);
  float outerGlow = exp(-max(d, 0.0) * mix(7.5, 10.5, tilt)) * 0.55;

  vec2 nrm2 = normalize(vec2(dFdx(d), dFdy(d)) + vec2(1e-5));
  vec3 lightVec = normalize(vec3(dir * 0.8, 0.95));
  float spec = pow(max(0.0, dot(vec3(nrm2, 0.0) + vec3(dir * 0.35, 0.95), lightVec)), 26.0);
  float facing = clamp(0.5 + 0.5 * dot(nrm2, dir), 0.0, 1.0);

  vec3 abyss = vec3(0.035, 0.045, 0.085);
  vec3 cobalt = vec3(0.10, 0.44, 0.96);
  vec3 magenta = vec3(0.90, 0.26, 0.70);
  vec3 amber = vec3(1.0, 0.78, 0.42);
  vec3 liquid = mix(cobalt, magenta, facing * 0.85);
  liquid = mix(liquid, amber, pow(max(0.0, 1.0 - length(p) * 1.9), 3.0) * 0.42);
  liquid += vec3(0.95, 0.98, 1.0) * spec * 1.35;
  liquid *= 0.72 + 0.34 * (0.5 + 0.5 * sin(d * 30.0 + t * 1.6));

  vec3 bg = abyss + vec3(0.10, 0.14, 0.24) * exp(-length(p) * 2.3);
  vec3 halo = (cobalt * 0.55 + magenta * 0.45) * outerGlow * (0.45 + 0.55 * power);
  vec3 col = bg + halo;
  col = mix(col, clamp(liquid, 0.0, 1.0), body);
  col += vec3(0.98, 0.96, 0.92) * rim * (0.28 + 0.34 * tilt);
  col *= 0.82 + 0.24 * power;
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`,

  'image-dithering': `#version 300 es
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
  vec2 p = (uv - 0.5) * vec2(u_res.x / max(u_res.y, 1.0), 1.0);
  float rad = radians(u_angle);
  vec2 dir = vec2(cos(rad), sin(rad));
  vec2 perp = vec2(-dir.y, dir.x);
  float tilt = clamp(u_tilt, 0.0, 1.0);
  float power = clamp(u_intensity, 0.0, 1.0);
  float t = u_time * 0.35;

  vec2 q = vec2(dot(p, dir), dot(p, perp));
  float flow = sin(q.x * 3.4 + t + sin(q.y * 2.1 - t * 0.7) * 0.8);
  float flow2 = cos(q.y * 3.8 - t * 0.8 + sin(q.x * 2.3 + t) * 0.7);

  vec2 o1 = p - dir * 0.18;
  vec2 o2 = p + perp * 0.26 - dir * 0.05;
  vec2 o3 = p - perp * 0.28;
  float orb = exp(-dot(o1, o1) * 5.0);
  float cool = exp(-dot(o2, o2) * 4.0);
  float warm = exp(-dot(o3, o3) * 4.5);

  vec3 deep = vec3(0.055, 0.075, 0.16);
  vec3 cobalt = vec3(0.18, 0.46, 0.95);
  vec3 coral = vec3(0.98, 0.36, 0.24);
  vec3 amber = vec3(1.0, 0.76, 0.36);
  vec3 cream = vec3(0.98, 0.95, 0.86);

  vec3 col = deep;
  col = mix(col, cobalt, clamp(orb * 1.25 + 0.22 * (flow * 0.5 + 0.5), 0.0, 1.0));
  col = mix(col, coral, clamp(cool * 1.15 + 0.12 * (flow2 * 0.5 + 0.5), 0.0, 1.0));
  col = mix(col, amber, clamp(warm * 0.95, 0.0, 1.0));
  col += cream * pow(clamp(orb * warm * 2.2, 0.0, 1.0), 1.5) * 0.55;
  col *= 0.72 + 0.55 * power;
  col = pow(clamp(col, 0.0, 1.0), vec3(0.9));

  float cell = mix(2.0, 7.0, tilt);
  ivec2 px = ivec2(floor(gl_FragCoord.xy / cell));
  float bayer = bayer4(px);
  float levels = mix(3.0, 6.0, power);
  vec3 stepped = floor(col * levels + bayer) / levels;
  stepped = clamp(stepped + (bayer - 0.5) * mix(0.03, 0.14, tilt), 0.0, 1.0);
  vec3 dithered = mix(col, stepped, 0.92);
  float vignette = 1.0 - 0.22 * smoothstep(0.45, 1.05, length(p));
  outColor = vec4(clamp(dithered * vignette, 0.0, 1.0), 1.0);
}`,

  'halftone-dots': `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform vec2 u_res;
uniform float u_time;
uniform float u_angle;
uniform float u_tilt;
uniform float u_intensity;

float dotScreen(vec2 px, float rad, float cell, float value) {
  vec2 dir = vec2(cos(rad), sin(rad));
  vec2 perp = vec2(-dir.y, dir.x);
  vec2 rp = vec2(dot(px, dir), dot(px, perp));
  vec2 g = fract(rp / cell) - 0.5;
  float d = length(g);
  float radius = sqrt(clamp(value, 0.0, 1.0)) * 0.47;
  float aa = fwidth(d) * 1.2 + 0.002;
  return 1.0 - smoothstep(radius - aa, radius + aa, d);
}

void main() {
  vec2 uv = v_uv;
  vec2 p = (uv - 0.5) * vec2(u_res.x / max(u_res.y, 1.0), 1.0);
  float rad = radians(u_angle);
  vec2 dir = vec2(cos(rad), sin(rad));
  vec2 perp = vec2(-dir.y, dir.x);
  float tilt = clamp(u_tilt, 0.0, 1.0);
  float power = clamp(u_intensity, 0.0, 1.0);
  float t = u_time * 0.3;

  vec2 q = vec2(dot(p, dir), dot(p, perp));
  vec2 o1 = p - dir * 0.2;
  vec2 o2 = p + perp * 0.25;
  float band = 0.5 + 0.5 * sin(q.x * 2.8 + t + sin(q.y * 2.2 - t * 0.6) * 0.6);
  float orb = exp(-dot(o1, o1) * 4.5);
  float orb2 = exp(-dot(o2, o2) * 5.0);
  float tone = clamp(0.14 + band * 0.55 * (0.55 + 0.65 * power) + orb * 0.55 + orb2 * 0.35, 0.0, 1.0);
  tone = mix(0.55, tone, 0.35 + 0.65 * power) * (0.82 + 0.3 * power);
  tone = clamp(tone, 0.0, 1.0);
  float cell = mix(7.0, 17.0, tilt) * (0.7 + 0.5 * power);
  float dots = dotScreen(gl_FragCoord.xy, rad, cell, tone);

  vec3 ink = mix(vec3(0.06, 0.08, 0.14), vec3(0.12, 0.26, 0.62), band);
  ink = mix(ink, vec3(0.86, 0.24, 0.2), orb * 0.7);
  vec3 paper = vec3(0.955, 0.94, 0.875);
  vec3 col = mix(paper * 0.92, ink, dots);
  float shadow = dotScreen(gl_FragCoord.xy + vec2(cell * 0.12, -cell * 0.12), rad, cell, tone);
  col *= 1.0 - 0.08 * (1.0 - dots) * shadow;
  col += 0.04 * paper * (1.0 - dots) * exp(-length(p) * 2.5);
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`,

  'lens-distortion': `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform vec2 u_res;
uniform float u_time;
uniform float u_angle;
uniform float u_tilt;
uniform float u_intensity;

float gridLines(vec2 p, float scale, float width) {
  vec2 g = abs(fract(p * scale) - 0.5);
  float line = min(g.x, g.y);
  return 1.0 - smoothstep(0.0, width, line);
}

vec3 lensScene(vec2 p, vec2 dir, vec2 perp, float t, float power) {
  vec3 col = vec3(0.035, 0.045, 0.09);
  vec2 o1 = p - dir * 0.24;
  vec2 o2 = p + perp * 0.3 - dir * 0.06;
  vec2 o3 = p + perp * 0.12 + dir * 0.28;
  col += vec3(1.0, 0.42, 0.26) * exp(-dot(o1, o1) * 6.0) * 0.7;
  col += vec3(0.25, 0.62, 1.0) * exp(-dot(o2, o2) * 5.0) * 0.65;
  col += vec3(0.98, 0.92, 0.75) * exp(-dot(o3, o3) * 9.0) * 0.62;

  vec2 gp = p * 2.6 + vec2(sin(p.y * 3.0 + t * 0.6), cos(p.x * 3.0 - t * 0.5)) * 0.04;
  float gl1 = gridLines(gp, 1.0, 0.035);
  float dist = length(p);
  float ringRadius = mix(0.2, 0.52, 0.5 + 0.5 * sin(t * 0.6));
  float ringLine = 1.0 - smoothstep(0.0, 0.012, abs(dist - ringRadius));
  float rings = 0.5 + 0.5 * cos(dist * 28.0 - t * 0.8);
  col += vec3(0.34, 0.68, 1.0) * gl1 * 0.5 * (0.5 + 0.5 * power);
  col += vec3(0.95, 0.52, 0.85) * ringLine * (0.6 * power + 0.25);
  col += vec3(0.55, 0.85, 0.78) * pow(rings, 8.0) * 0.18 * power;
  return col;
}

void main() {
  vec2 uv = v_uv;
  vec2 p = (uv - 0.5) * vec2(u_res.x / max(u_res.y, 1.0), 1.0);
  float rad = radians(u_angle);
  vec2 dir = vec2(cos(rad), sin(rad));
  vec2 perp = vec2(-dir.y, dir.x);
  float tilt = clamp(u_tilt, 0.0, 1.0);
  float power = clamp(u_intensity, 0.0, 1.0);
  float t = u_time * 0.38;

  float r2 = dot(p, p);
  float k = mix(0.42, -0.26, tilt);
  float warpScale = 1.0 + k * r2 * 1.15;
  vec2 base = p * warpScale;
  float chroma = mix(0.018, 0.085, tilt) * (0.25 + r2 * 2.4);
  vec2 radialDir = normalize(p + vec2(1e-5));
  vec2 pR = base + radialDir * chroma;
  vec2 pG = base;
  vec2 pB = base - radialDir * chroma;

  vec3 colR = lensScene(pR, dir, perp, t, power);
  vec3 colG = lensScene(pG, dir, perp, t, power);
  vec3 colB = lensScene(pB, dir, perp, t, power);
  vec3 col = vec3(colR.r, colG.g, colB.b);
  col = col / (1.0 + col * 0.3);
  float rim = smoothstep(0.35, 0.92, length(p));
  col += rim * vec3(0.12, 0.18, 0.3) * (0.4 + 0.6 * tilt);
  col *= 1.0 - 0.28 * smoothstep(0.52, 1.12, length(p));
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`,

  'heatmap': `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform vec2 u_res;
uniform float u_time;
uniform float u_angle;
uniform float u_tilt;
uniform float u_intensity;

float heatField(vec2 p, vec2 dir, vec2 perp, float t, float tilt) {
  vec2 q = vec2(dot(p, dir), dot(p, perp));
  float wob = sin(q.x * 3.2 + t + sin(q.y * 2.4 - t * 0.7) * 0.9);
  float wob2 = cos(q.y * 3.6 - t * 0.8 + sin(q.x * 2.6 + t) * 0.8);
  vec2 o1 = p - dir * 0.2;
  vec2 o2 = p + perp * 0.26;
  float h = 0.0;
  h += exp(-dot(o1, o1) * 4.6) * 0.78;
  h += exp(-dot(o2, o2) * 5.2) * 0.60;
  h += 0.24 * (wob * 0.5 + 0.5) + 0.18 * (wob2 * 0.5 + 0.5);
  h += 0.07 * sin((q.x + q.y) * 5.0 + t * 0.5);
  float v = clamp(h * mix(0.66, 0.86, tilt), 0.0, 1.8);
  return clamp(v / (1.0 + max(v - 0.4, 0.0) * 0.45), 0.0, 1.0);
}

vec3 thermalRamp(float v) {
  vec3 c0 = vec3(0.03, 0.025, 0.13);
  vec3 c1 = vec3(0.20, 0.04, 0.42);
  vec3 c2 = vec3(0.72, 0.10, 0.52);
  vec3 c3 = vec3(0.98, 0.36, 0.16);
  vec3 c4 = vec3(1.0, 0.74, 0.24);
  vec3 c5 = vec3(1.0, 0.98, 0.9);
  vec3 c = mix(c0, c1, smoothstep(0.0, 0.22, v));
  c = mix(c, c2, smoothstep(0.18, 0.44, v));
  c = mix(c, c3, smoothstep(0.42, 0.65, v));
  c = mix(c, c4, smoothstep(0.62, 0.84, v));
  c = mix(c, c5, smoothstep(0.82, 1.0, v));
  return c;
}

void main() {
  vec2 uv = v_uv;
  vec2 p = (uv - 0.5) * vec2(u_res.x / max(u_res.y, 1.0), 1.0);
  float rad = radians(u_angle);
  vec2 dir = vec2(cos(rad), sin(rad));
  vec2 perp = vec2(-dir.y, dir.x);
  float tilt = clamp(u_tilt, 0.0, 1.0);
  float power = clamp(u_intensity, 0.0, 1.0);
  float t = u_time * 0.45;

  float heat = heatField(p, dir, perp, t, tilt);
  vec3 col = thermalRamp(heat);
  float bands = mix(5.0, 11.0, tilt);
  float iso = abs(fract(heat * bands + t * 0.15) - 0.5);
  float line = 1.0 - smoothstep(0.0, 0.042, iso - 1e-4);
  col += vec3(1.0, 0.86, 0.62) * line * (0.12 + 0.34 * power);
  col *= 0.86 + 0.22 * power;
  col += vec3(0.16, 0.04, 0.28) * exp(-length(p) * 2.4) * 0.35;
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`,

  'gem-smoke': `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform vec2 u_res;
uniform float u_time;
uniform float u_angle;
uniform float u_tilt;
uniform float u_intensity;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float amp = 0.5;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 4; i++) {
    v += amp * vnoise(p);
    p = rot * p * 2.03 + vec2(3.1, 1.7);
    amp *= 0.5;
  }
  return v;
}

void main() {
  vec2 uv = v_uv;
  vec2 p = (uv - 0.5) * vec2(u_res.x / max(u_res.y, 1.0), 1.0);
  float rad = radians(u_angle);
  vec2 dir = vec2(cos(rad), sin(rad));
  float tilt = clamp(u_tilt, 0.0, 1.0);
  float power = clamp(u_intensity, 0.0, 1.0);
  float t = u_time * 0.4;

  vec2 gp = p * mix(3.2, 5.4, tilt) + dir * 1.3;
  vec2 gi = floor(gp);
  vec2 gf = fract(gp);
  float d1 = 8.0;
  float d2 = 8.0;
  vec2 cellId = vec2(0.0);
  vec2 bestOff = vec2(0.0);
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 cell = gi + g;
      vec2 o = vec2(hash21(cell + 11.3), hash21(cell + 27.7));
      vec2 r = g + o - gf;
      float d = dot(r, r);
      if (d < d1) {
        d2 = d1;
        d1 = d;
        cellId = cell;
        bestOff = g + o;
      } else if (d < d2) {
        d2 = d;
      }
    }
  }
  float gap = sqrt(d2) - sqrt(d1);
  float edge = exp(-gap * 22.0);
  vec2 toCenter = bestOff - gf;
  float facet = hash21(cellId + 3.7);
  float facetShade = 0.5 + 0.5 * dot(normalize(toCenter + vec2(1e-4)), dir);
  float phase = facet * 1.5 + facetShade * 1.4 + t + dot(p, dir) * 1.6;
  vec3 irid = 0.5 + 0.5 * cos(6.2831853 * (phase + vec3(0.0, 0.33, 0.67)));
  vec3 gem = irid * (0.35 + 0.65 * facetShade) * (0.55 + 0.55 * power);
  gem += vec3(1.0, 0.97, 0.9) * pow(facetShade, 6.0) * 0.55;
  gem += irid * edge * 0.55;

  vec2 sp = p * mix(1.5, 2.6, tilt);
  float curl = sin(sp.y * 2.2 + t * 0.6) * 0.9 + sin(sp.x * 1.7 - t * 0.5) * 0.7;
  vec2 wp = sp + vec2(fbm(sp + t * vec2(0.18, -0.12)), fbm(sp + vec2(4.2, 1.7) - t * vec2(0.1, 0.16))) * 1.4;
  float smoke = fbm(wp + curl * 0.2);
  smoke = smoothstep(0.26, 0.72, smoke) * mix(0.55, 0.9, tilt) * (0.6 + 0.5 * power);
  vec3 smokeCol = mix(vec3(0.14, 0.10, 0.28), vec3(0.82, 0.72, 0.98), smoothstep(0.2, 0.85, smoke * 0.55 + 0.3));

  vec3 bg = vec3(0.035, 0.03, 0.07);
  float gemMask = 1.0 - smoothstep(0.55, 1.05, length(p));
  vec3 col = bg + gem * gemMask;
  col = mix(col, smokeCol * (0.45 + 0.65 * power), clamp(smoke * 0.72, 0.0, 0.8));
  col += irid * pow(smoke, 2.0) * 0.35 * power;
  col *= 1.0 - 0.28 * smoothstep(0.55, 1.1, length(p));
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`,

  'static-mesh-gradient': `#version 300 es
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
  vec2 p = (uv - 0.5) * vec2(u_res.x / max(u_res.y, 1.0), 1.0);
  float rad = radians(u_angle);
  vec2 dir = vec2(cos(rad), sin(rad));
  vec2 perp = vec2(-dir.y, dir.x);
  float tilt = clamp(u_tilt, 0.0, 1.0);
  float power = clamp(u_intensity, 0.0, 1.0);

  float warp = mix(0.06, 0.22, tilt);
  vec2 w = p + vec2(sin(p.y * 3.1 + 0.7) * warp, cos(p.x * 2.8 - 0.4) * warp);

  vec2 c1 = dir * 0.22 + perp * 0.06;
  vec2 c2 = -dir * 0.20 + perp * 0.18;
  vec2 c3 = perp * 0.32 - dir * 0.04;
  vec2 c4 = -perp * 0.28 + dir * 0.12;
  vec2 c5 = dir * 0.04 - perp * 0.10;

  float spread = mix(5.5, 9.0, tilt);
  float b1 = exp(-dot(w - c1, w - c1) * spread);
  float b2 = exp(-dot(w - c2, w - c2) * spread * 1.08);
  float b3 = exp(-dot(w - c3, w - c3) * spread * 0.95);
  float b4 = exp(-dot(w - c4, w - c4) * spread * 1.15);
  float b5 = exp(-dot(w - c5, w - c5) * spread * 0.8);

  float w1 = b1 * 1.0;
  float w2 = b2 * 1.05;
  float w3 = b3 * 0.95;
  float w4 = b4 * 0.85;
  float w5 = b5 * 0.9;
  float wsum = 0.06 + w1 + w2 + w3 + w4 + w5;
  vec3 col = (vec3(0.05, 0.055, 0.11) * 0.06 +
    vec3(0.98, 0.88, 0.68) * w1 +
    vec3(0.16, 0.44, 0.98) * w2 +
    vec3(0.98, 0.20, 0.60) * w3 +
    vec3(0.06, 0.74, 0.54) * w4 +
    vec3(1.0, 0.52, 0.14) * w5) / wsum;
  col = pow(clamp(col, 0.0, 1.0), vec3(1.06));
  float lum = dot(col, vec3(0.299, 0.587, 0.114));
  col = clamp(mix(vec3(lum), col, 1.3), 0.0, 1.0);

  vec2 lightDir = normalize(dir + perp * (tilt * 1.4 - 0.7));
  float sheen = pow(clamp(0.5 + dot(w, lightDir) * 0.9, 0.0, 1.0), 2.0);
  col += vec3(0.96, 0.94, 0.88) * sheen * mix(0.18, 0.03, tilt);
  col *= 0.82 + 0.26 * power;
  col *= 1.0 - 0.24 * smoothstep(0.48, 1.12, length(p));
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`,

  'static-radial-gradient': `#version 300 es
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
  vec2 p = (uv - 0.5) * vec2(u_res.x / max(u_res.y, 1.0), 1.0);
  float rad = radians(u_angle);
  vec2 dir = vec2(cos(rad), sin(rad));
  float tilt = clamp(u_tilt, 0.0, 1.0);
  float power = clamp(u_intensity, 0.0, 1.0);

  vec2 focus = dir * mix(0.04, 0.26, tilt);
  float r = length(p - focus);
  vec3 col = vec3(0.04, 0.035, 0.11);
  vec3 indigo = vec3(0.16, 0.10, 0.42);
  vec3 cobalt = vec3(0.20, 0.48, 0.98);
  vec3 magenta = vec3(0.88, 0.28, 0.68);
  vec3 amber = vec3(1.0, 0.68, 0.30);
  vec3 cream = vec3(1.0, 0.96, 0.86);

  col = mix(col, indigo, 1.0 - smoothstep(0.25, 0.75, r));
  float halo = 1.0 - smoothstep(0.0, mix(0.58, 0.36, tilt), r);
  col = mix(col, cobalt, halo * 0.85 * (0.55 + 0.55 * power));
  col = mix(col, magenta, exp(-r * 5.5) * 0.7);
  col = mix(col, amber, exp(-r * 10.5) * 0.85);
  col += cream * exp(-r * mix(17.0, 9.0, tilt)) * (0.55 + 0.55 * power);

  float rings = 0.5 + 0.5 * cos(r * mix(34.0, 20.0, tilt) - 1.2);
  col += vec3(0.65, 0.76, 1.0) * pow(rings, 3.0) * exp(-r * 2.6) * mix(0.05, 0.16, power);
  col *= 1.0 - 0.36 * smoothstep(0.45, 1.1, length(p));
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`,

  'dithering': `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform vec2 u_res;
uniform float u_time;
uniform float u_angle;
uniform float u_tilt;
uniform float u_intensity;

vec3 permute(vec3 x) {
  return mod(((x * 34.0) + 1.0) * x, 289.0);
}

float snoise(vec2 v) {
  const vec4 C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
  vec2 i = floor(v + dot(v, C.yy));
  vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;
  i = mod(i, 289.0);
  vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
  vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
  m = m * m;
  m = m * m;
  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
  vec3 g;
  g.x = a0.x * x0.x + h.x * x0.y;
  g.yz = a0.yz * x12.xz + h.yz * x12.yw;
  return 130.0 * dot(m, g);
}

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
  vec2 p = (uv - 0.5) * vec2(u_res.x / max(u_res.y, 1.0), 1.0);
  float rad = radians(u_angle);
  vec2 dir = vec2(cos(rad), sin(rad));
  vec2 perp = vec2(-dir.y, dir.x);
  float tilt = clamp(u_tilt, 0.0, 1.0);
  float power = clamp(u_intensity, 0.0, 1.0);
  float t = u_time * 0.32;

  vec2 q = vec2(dot(p, dir), dot(p, perp));
  float s1 = snoise(q * mix(2.0, 3.8, tilt) + vec2(t * 0.55, -t * 0.35));
  float s2 = snoise(q * mix(4.2, 7.4, tilt) + vec2(-t * 0.4, t * 0.6) + 8.3);
  float waves = 0.5 + 0.5 * (s1 * 0.68 + s2 * 0.32);
  float crest = pow(1.0 - abs(s1), 4.0);
  float lum = clamp(mix(0.1, 0.9, waves) * (0.72 + 0.42 * power) + crest * 0.16, 0.0, 1.0);
  lum = clamp((lum - 0.5) * (0.75 + 0.75 * power) + 0.5 + 0.08 * sin(q.x * 6.0 + t), 0.0, 1.0);

  float cell = mix(1.0, 3.0, tilt);
  ivec2 px = ivec2(floor(gl_FragCoord.xy / cell));
  float threshold = bayer4(px);
  float on = step(threshold, lum);

  vec3 toneA = vec3(0.055, 0.062, 0.085);
  vec3 toneB = vec3(0.96, 0.92, 0.80);
  vec3 col = mix(toneA, toneB, on);
  col += vec3(0.96, 0.72, 0.34) * crest * on * 0.16;
  col *= 1.0 - 0.22 * smoothstep(0.45, 1.1, length(p));
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`,

  'swirl': `#version 300 es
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
  vec2 p = (uv - 0.5) * vec2(u_res.x / max(u_res.y, 1.0), 1.0);
  float rad = radians(u_angle);
  vec2 dir = vec2(cos(rad), sin(rad));
  vec2 perp = vec2(-dir.y, dir.x);
  float tilt = clamp(u_tilt, 0.0, 1.0);
  float power = clamp(u_intensity, 0.0, 1.0);
  float t = u_time * 0.5;

  vec2 center = dir * mix(0.04, 0.24, tilt) + perp * 0.03;
  vec2 d = p - center;
  float r = length(d) + 1e-4;
  float a = atan(d.y, d.x);
  float twistRadius = mix(0.35, 0.82, tilt);
  float twist = mix(1.4, 4.6, tilt) * (1.0 - smoothstep(0.0, twistRadius, r));
  float spiral = a + twist + t + rad;
  float bands = 0.5 + 0.5 * cos(spiral * 3.0 + r * 7.0 - t * 0.6);
  float spiral2 = 0.5 + 0.5 * cos(spiral * 2.0 - r * 11.0 + 2.1);
  vec3 paletteA = 0.5 + 0.5 * cos(spiral * 2.0 + vec3(0.0, 2.0943951, 4.1887902));
  vec3 paletteB = 0.5 + 0.5 * cos(spiral * 2.0 + vec3(3.1415927, 5.2359878, 1.0471976));
  vec3 col = mix(paletteA, paletteB, spiral2 * 0.55);
  col = mix(col, vec3(0.055, 0.06, 0.12), smoothstep(0.42, 0.88, r) * 0.7);
  col *= 0.55 + 0.55 * bands;
  col += vec3(1.0, 0.96, 0.88) * exp(-r * mix(4.0, 7.5, tilt)) * (0.3 + 0.55 * power);
  col += paletteA * pow(clamp(1.0 - r * 0.9, 0.0, 1.0), 2.0) * 0.25;
  col *= 1.0 - 0.25 * smoothstep(0.5, 1.08, length(p));
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`,

  'waves': `#version 300 es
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
  vec2 p = (uv - 0.5) * vec2(u_res.x / max(u_res.y, 1.0), 1.0);
  float rad = radians(u_angle);
  vec2 dir = vec2(cos(rad), sin(rad));
  vec2 perp = vec2(-dir.y, dir.x);
  float tilt = clamp(u_tilt, 0.0, 1.0);
  float power = clamp(u_intensity, 0.0, 1.0);
  float t = u_time * 0.55;

  vec2 q = vec2(dot(p, dir), dot(p, perp));
  float freq = mix(5.0, 9.0, tilt);
  float phase1 = q.x * freq + sin(q.y * 3.0 + t) * mix(0.5, 1.4, tilt);
  float phase2 = (q.x * 0.7 + q.y * 0.7) * freq * 0.8 - sin(q.y * 4.0 - t * 0.8) * 1.1;
  float phase3 = (q.x * 0.6 - q.y * 0.8) * freq * 1.15 + cos(q.x * 3.4 + t * 0.7) * 0.9;

  float w1 = 0.5 + 0.5 * sin(phase1 + t);
  float w2 = 0.5 + 0.5 * sin(phase2 - t * 0.8);
  float w3 = 0.5 + 0.5 * sin(phase3 + t * 0.6);
  float ribbon = smoothstep(0.42, 0.68, w1) * (0.55 + 0.45 * w2);
  float ribbon2 = smoothstep(0.5, 0.74, w2) * (0.5 + 0.5 * w3);
  float crest = pow(w1, 8.0) + pow(w2, 8.0) * 0.7 + pow(w3, 8.0) * 0.5;

  vec3 abyss = vec3(0.035, 0.045, 0.10);
  vec3 cobalt = vec3(0.22, 0.50, 0.98);
  vec3 cyan = vec3(0.35, 0.86, 0.86);
  vec3 magenta = vec3(0.93, 0.30, 0.66);
  vec3 cream = vec3(0.98, 0.95, 0.85);

  vec3 col = abyss;
  col += cobalt * ribbon * 0.7;
  col += magenta * ribbon2 * 0.62;
  col += cyan * pow(w3, 3.0) * 0.22;
  col += cream * crest * (0.45 + 0.55 * power);
  col *= 0.55 + 0.6 * power;
  col += vec3(0.12, 0.16, 0.32) * exp(-length(p) * 2.2);
  col *= 1.0 - 0.25 * smoothstep(0.48, 1.1, length(p));
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`,

  'simplex-noise': `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform vec2 u_res;
uniform float u_time;
uniform float u_angle;
uniform float u_tilt;
uniform float u_intensity;

vec3 permute(vec3 x) {
  return mod(((x * 34.0) + 1.0) * x, 289.0);
}

float snoise(vec2 v) {
  const vec4 C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
  vec2 i = floor(v + dot(v, C.yy));
  vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;
  i = mod(i, 289.0);
  vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
  vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
  m = m * m;
  m = m * m;
  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
  vec3 g;
  g.x = a0.x * x0.x + h.x * x0.y;
  g.yz = a0.yz * x12.xz + h.yz * x12.yw;
  return 130.0 * dot(m, g);
}

void main() {
  vec2 uv = v_uv;
  vec2 p = (uv - 0.5) * vec2(u_res.x / max(u_res.y, 1.0), 1.0);
  float rad = radians(u_angle);
  vec2 dir = vec2(cos(rad), sin(rad));
  vec2 perp = vec2(-dir.y, dir.x);
  float tilt = clamp(u_tilt, 0.0, 1.0);
  float power = clamp(u_intensity, 0.0, 1.0);
  float t = u_time * 0.22;

  vec2 q = vec2(dot(p, dir), dot(p, perp));
  float scale = mix(2.0, 4.4, tilt);
  float n = 0.0;
  float amp = 0.55;
  float freq = scale;
  vec2 drift = vec2(t, -t * 0.7);
  for (int i = 0; i < 4; i++) {
    n += amp * snoise(q * freq + drift);
    freq *= 1.72;
    amp *= 0.5;
    drift += vec2(3.7, 1.9);
  }
  float h = clamp(0.5 + 0.5 * n, 0.0, 1.0);
  float bands = mix(6.0, 10.0, power);
  float bandCoord = h * bands;
  float contour = abs(fract(bandCoord) - 0.5);
  float line = 1.0 - smoothstep(0.0, 0.025 + fwidth(bandCoord) * 1.5, contour);

  vec3 deep = vec3(0.075, 0.025, 0.085);
  vec3 plum = vec3(0.46, 0.14, 0.48);
  vec3 coral = vec3(0.98, 0.34, 0.30);
  vec3 gold = vec3(1.0, 0.82, 0.40);
  vec3 col = mix(deep, plum, smoothstep(0.16, 0.52, h));
  col = mix(col, coral, smoothstep(0.48, 0.80, h) * 0.82);
  col = mix(col, gold, smoothstep(0.76, 0.98, h) * 0.78);
  col += vec3(1.0, 0.78, 0.42) * pow(max(h - 0.58, 0.0) * 2.5, 3.0) * 0.72;
  col += vec3(1.0, 0.86, 0.58) * line * (0.16 + 0.36 * power);
  col *= 0.82 + 0.26 * power;
  col *= 1.0 - 0.24 * smoothstep(0.5, 1.1, length(p));
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`,

  'pulsing-border': `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform vec2 u_res;
uniform float u_time;
uniform float u_angle;
uniform float u_tilt;
uniform float u_intensity;

float roundedBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

void main() {
  vec2 uv = v_uv;
  vec2 aspect = vec2(u_res.x / max(u_res.y, 1.0), 1.0);
  vec2 p = (uv - 0.5) * aspect;
  float rad = radians(u_angle);
  vec2 dir = vec2(cos(rad), sin(rad));
  vec2 perp = vec2(-dir.y, dir.x);
  float tilt = clamp(u_tilt, 0.0, 1.0);
  float power = clamp(u_intensity, 0.0, 1.0);
  float t = u_time * 1.35;

  float radius = mix(0.10, 0.28, tilt);
  vec2 halfSize = aspect * 0.43;
  halfSize = vec2(max(halfSize.x, 0.28), max(halfSize.y, 0.26));
  float d = roundedBox(p, halfSize, radius);
  float borderW = mix(0.008, 0.028, tilt);
  float line = 1.0 - smoothstep(borderW * 0.4, borderW, abs(d));
  float pulse = 0.65 + 0.35 * sin(t + dot(p, dir) * 7.0 + atan(p.y, p.x) * 2.0);
  float innerLine = 1.0 - smoothstep(0.0, borderW * 1.8, abs(d + 0.028 + 0.012 * sin(t * 0.8)));
  float ang = atan(p.y, p.x);
  float plasma = 0.5 + 0.5 * sin(ang * 5.0 + t * 1.2 + dot(p, dir) * 9.0);
  vec3 c1 = vec3(0.20, 0.55, 1.0);
  vec3 c2 = vec3(0.95, 0.30, 0.72);
  vec3 c3 = vec3(0.42, 0.95, 0.86);
  vec3 neon = mix(c1, c2, plasma);
  neon = mix(neon, c3, pow(0.5 + 0.5 * sin(t * 0.7 + dot(p, perp) * 6.0), 3.0) * 0.45);

  vec3 bg = vec3(0.045, 0.045, 0.085) + c1 * 0.025 * exp(-abs(d) * 3.5);
  float innerMask = 1.0 - smoothstep(-0.04, 0.02, d);
  vec3 col = bg;
  col += neon * line * (0.9 + 0.9 * pulse) * (0.55 + 0.65 * power);
  col += neon * innerLine * 0.35 * (0.4 + 0.6 * power);
  float bloom = exp(-max(d, 0.0) * mix(18.0, 9.0, tilt));
  col += neon * bloom * (0.40 + 0.55 * power) * (0.55 + 0.45 * pulse);
  col += neon * 0.11 * innerMask * exp(d * 5.0) * (0.6 + 0.6 * power);
  col += neon * 0.18 * exp(-max(-d, 0.0) * 14.0) * (1.0 - innerMask) * power;
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`,

  'color-panels': `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform vec2 u_res;
uniform float u_time;
uniform float u_angle;
uniform float u_tilt;
uniform float u_intensity;

float roundedBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

void main() {
  vec2 uv = v_uv;
  vec2 p = (uv - 0.5) * vec2(u_res.x / max(u_res.y, 1.0), 1.0);
  float rad = radians(u_angle);
  vec2 dir = vec2(cos(rad), sin(rad));
  vec2 perp = vec2(-dir.y, dir.x);
  float tilt = clamp(u_tilt, 0.0, 1.0);
  float power = clamp(u_intensity, 0.0, 1.0);
  float t = u_time * 0.32;

  vec3 col = vec3(0.06, 0.065, 0.11);
  vec2 bg1 = p - dir * 0.25;
  vec2 bg2 = p + perp * 0.3;
  col += vec3(0.16, 0.20, 0.36) * exp(-dot(bg1, bg1) * 2.0) * 0.7;
  col += vec3(0.28, 0.12, 0.26) * exp(-dot(bg2, bg2) * 2.4) * 0.6;

  vec2 pr = vec2(dot(p, dir), dot(p, perp));
  vec3 lightDir = normalize(vec3(dir + perp * (tilt - 0.5) * 0.8, 0.65));
  vec3 cA = vec3(0.98, 0.56, 0.26);
  vec3 cB = vec3(0.30, 0.62, 0.98);
  vec3 cC = vec3(0.90, 0.30, 0.66);
  vec3 cD = vec3(0.20, 0.78, 0.60);
  vec3 cE = vec3(0.98, 0.92, 0.78);

  for (int i = 0; i < 6; i++) {
    float fi = float(i);
    float ang = t * (0.35 + 0.08 * fi) + fi * 1.17;
    float ca = cos(ang);
    float sa = sin(ang);
    vec2 center = vec2(cos(fi * 2.4 + 0.3), sin(fi * 1.9 + 0.7)) * mix(0.16, 0.34, tilt);
    vec2 local = pr - center;
    vec2 rlocal = vec2(local.x * ca + local.y * sa, -local.x * sa + local.y * ca);
    vec2 halfSize = vec2(0.16 + 0.07 * sin(fi * 1.3 + t * 0.5), 0.26 + 0.10 * cos(fi * 1.7 - t * 0.4));
    float d = roundedBox(rlocal, halfSize, 0.055);

    float selector = fract(fi * 0.381966 + 0.17);
    vec3 panelCol = mix(cA, cB, smoothstep(0.0, 0.4, selector));
    panelCol = mix(panelCol, cC, smoothstep(0.25, 0.65, selector));
    panelCol = mix(panelCol, cD, smoothstep(0.55, 0.9, selector));
    panelCol = mix(panelCol, cE, smoothstep(0.85, 1.0, selector) * 0.55);

    float body = 1.0 - smoothstep(-0.004, 0.004, d);
    float edgeSoft = exp(-abs(d) * mix(60.0, 32.0, tilt));
    float rimLine = 1.0 - smoothstep(0.0, 0.013, abs(d));
    vec2 panelN = rlocal / max(halfSize, vec2(0.05));
    float facing = clamp(dot(normalize(vec3(panelN * 0.55, 0.55)), lightDir), 0.0, 1.0);
    float spec = pow(facing, mix(10.0, 22.0, tilt));
    float innerShade = 0.72 + 0.36 * clamp(dot(panelN, lightDir.xy) * 0.5 + 0.5, 0.0, 1.0);

    vec3 glass = panelCol * innerShade * (0.42 + 0.38 * power);
    glass += panelCol * pow(clamp(1.0 - abs(d) * 6.0, 0.0, 1.0), 2.0) * 0.18;
    glass += vec3(1.0, 0.97, 0.92) * spec * 0.55;
    float alpha = body * mix(0.36, 0.62, tilt);
    col = mix(col, glass + panelCol * 0.22, alpha);
    col += panelCol * edgeSoft * 0.35 * (0.5 + 0.5 * power);
    col += vec3(1.0, 0.96, 0.9) * rimLine * (0.2 + 0.35 * spec);
  }
  col *= 1.0 - 0.24 * smoothstep(0.5, 1.12, length(p));
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`,

  'smoke-ring': `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform vec2 u_res;
uniform float u_time;
uniform float u_angle;
uniform float u_tilt;
uniform float u_intensity;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float amp = 0.5;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 4; i++) {
    v += amp * vnoise(p);
    p = rot * p * 2.02 + vec2(1.7, 9.2);
    amp *= 0.5;
  }
  return v;
}

void main() {
  vec2 uv = v_uv;
  vec2 p = (uv - 0.5) * vec2(u_res.x / max(u_res.y, 1.0), 1.0);
  float rad = radians(u_angle);
  vec2 dir = vec2(cos(rad), sin(rad));
  vec2 perp = vec2(-dir.y, dir.x);
  float tilt = clamp(u_tilt, 0.0, 1.0);
  float power = clamp(u_intensity, 0.0, 1.0);
  float t = u_time * 0.42;

  vec2 center = dir * mix(0.03, 0.14, tilt) * 0.5;
  vec2 d = p - center;
  float r = length(d) + 1e-4;
  float a = atan(d.y, d.x);
  float ringR = mix(0.18, 0.27, tilt);
  float tube = mix(0.10, 0.075, tilt);
  float sr = (r - ringR) / tube;

  float ringDist = abs(r - ringR);
  float halo = exp(-pow(ringDist / (tube * 2.1), 2.0));
  vec2 fp = p * mix(3.2, 4.8, tilt) + center;
  float curl1 = fbm(fp + vec2(-t * 0.45, t * 0.3));
  float curl2 = fbm(fp * 1.8 + vec2(t * 0.35, -t * 0.5) + 5.2);
  float wisps = fbm(fp * 2.2 + vec2(curl1, curl2) * 1.4 + vec2(t * 0.15, -t * 0.2));
  float radialPulse = 0.5 + 0.5 * sin(r * mix(22.0, 16.0, tilt) - t * 1.8 + wisps * 5.0);
  float smokeDensity = smoothstep(0.30, 0.82, wisps * 0.72 + radialPulse * 0.28);
  float smokeMask = clamp(halo * smokeDensity * (0.55 + 0.55 * power), 0.0, 1.0);

  float core = exp(-pow(sr, 2.0) * mix(7.0, 4.2, tilt));
  float swirl = 0.5 + 0.5 * sin(a * 2.0 + sr * 2.2 + t * 0.9 + dot(d, perp) * 4.0);
  vec3 violet = vec3(0.42, 0.26, 0.95);
  vec3 cyan = vec3(0.24, 0.82, 1.0);
  vec3 ember = vec3(1.0, 0.46, 0.22);
  vec3 glowCol = mix(violet, cyan, swirl);
  glowCol = mix(glowCol, ember, pow(clamp(1.0 - abs(sr), 0.0, 1.0), 3.0) * 0.4);

  vec3 bg = vec3(0.025, 0.028, 0.065) + vec3(0.10, 0.12, 0.28) * exp(-r * 2.2) * 0.55;
  vec3 smokeCol = mix(vec3(0.18, 0.18, 0.38), vec3(0.72, 0.58, 0.95), smoothstep(0.3, 0.8, wisps));
  vec3 col = bg;
  col = mix(col, smokeCol * (0.5 + 0.5 * power), smokeMask * 0.72);
  col += glowCol * core * (0.65 + 1.05 * power);
  col += glowCol * halo * 0.18 * (0.4 + 0.7 * power) * smokeDensity;
  col += ember * pow(clamp(1.0 - abs(sr), 0.0, 1.0), 5.0) * 0.3 * power;
  col *= 1.0 - 0.38 * smoothstep(0.55, 1.12, length(p));
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`,

  'particle-system': `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform vec2 u_res;
uniform float u_time;
uniform float u_angle;
uniform float u_tilt;
uniform float u_intensity;
uniform vec3 u_pointer;
uniform float u_speed;
uniform float u_scale;

vec2 hash22(vec2 p) {
  p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
  return fract(sin(p) * 43758.5453);
}

float hash12(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

float segmentDist(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-5), 0.0, 1.0);
  return length(pa - ba * h);
}

// One depth layer of glowing bokeh particles plus optional constellation filaments.
vec3 particleLayer(vec2 base, vec2 drift, float freq, float sizeMul, float presenceMin, float seed,
                   vec3 coolCol, vec3 warmCol, float twinkleT, vec3 filamentCol, float filamentStrength,
                   out vec3 filamentOut) {
  vec2 g = base * freq + drift;
  vec2 id0 = floor(g);
  vec2 f0 = fract(g);
  vec3 orbCol = vec3(0.0);
  vec3 filCol = vec3(0.0);
  vec2 rnd0 = hash22(id0 + seed);
  vec2 star0 = id0 + vec2(0.16 + 0.68 * rnd0.x, 0.16 + 0.68 * rnd0.y);
  float active0 = step(presenceMin, hash12(id0 + seed * 3.7 + 11.3));

  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 off = vec2(float(i), float(j));
      vec2 id = id0 + off;
      float kind = hash12(id + seed * 2.13 + 4.7);
      if (kind < presenceMin) continue;
      vec2 rnd = hash22(id + seed);
      float sparkle = hash12(id * 1.91 + seed * 5.3);
      vec2 pos = off + vec2(0.15 + 0.70 * rnd.x, 0.15 + 0.70 * rnd.y);
      vec2 dv = f0 - pos;
      float d = length(dv);
      float radius = (0.036 + 0.105 * rnd.y * rnd.y + 0.052 * sparkle) * sizeMul;
      float core = exp(-(d * d) / max(radius * radius * 0.16, 1e-5));
      float halo = exp(-(d * d) / max(radius * radius * 2.4, 1e-5));
      float rimQ = (d - radius * 1.18) / max(radius * 0.26, 1e-4);
      float rim = exp(-rimQ * rimQ);
      float twinkle = 0.68 + 0.32 * sin(twinkleT * (0.9 + rnd.x * 1.6) + rnd.y * 6.2831853 + seed);
      vec3 orbTint = mix(coolCol, warmCol, rnd.y);
      orbTint = mix(orbTint, vec3(1.0, 0.96, 0.88), pow(sparkle, 6.0) * 0.45);
      orbCol += orbTint * (core * 0.92 + halo * 0.30 + rim * 0.16) * twinkle;
    }
  }

  if (active0 > 0.5 && filamentStrength > 0.0) {
    for (int k = 0; k < 3; k++) {
      vec2 off = vec2(0.0);
      if (k == 0) off = vec2(1.0, 0.0);
      else if (k == 1) off = vec2(0.0, 1.0);
      else off = vec2(1.0, 1.0);
      vec2 id1 = id0 + off;
      float active1 = step(presenceMin + 0.04, hash12(id1 + seed * 3.7 + 11.3));
      float link = step(0.34, hash12(id0 * 1.37 + id1 * 2.71 + seed));
      if (active1 < 0.5 || link < 0.5) continue;
      vec2 rnd1 = hash22(id1 + seed);
      vec2 star1 = id1 + vec2(0.16 + 0.68 * rnd1.x, 0.16 + 0.68 * rnd1.y);
      float sd = segmentDist(g, star0, star1);
      float width = 0.017 + 0.013 * (1.0 - filamentStrength);
      float line = 1.0 - smoothstep(0.0, width, sd);
      float pulse = 0.55 + 0.45 * sin(twinkleT * 0.7 + (id0.x + id0.y) * 1.3 + seed);
      filCol += mix(filamentCol, coolCol, 0.35) * line * pulse * filamentStrength;
    }
  }
  filamentOut = filCol;
  return orbCol;
}

void main() {
  vec2 uv = v_uv;
  float aspect = u_res.x / max(u_res.y, 1.0);
  vec2 p = (uv - 0.5) * vec2(aspect, 1.0);
  float rad = radians(u_angle);
  vec2 windDir = vec2(cos(rad), sin(rad));
  vec2 windSide = vec2(-sin(rad), cos(rad));
  float tilt = clamp(u_tilt, 0.0, 1.0);
  float power = clamp(u_intensity, 0.0, 1.0);
  float speed = clamp(u_speed, 0.0, 3.0);
  float zoom = clamp(u_scale, 0.25, 4.0);
  float t = u_time * (0.88 + 0.12 * speed);
  float zoomNorm = clamp((zoom - 0.25) / 3.75, 0.0, 1.0);
  float densityScale = mix(0.72, 1.32, zoomNorm);
  float sizeScale = mix(1.18, 0.86, zoomNorm);

  // Pointer xy is normalized DOM cursor/Pencil hover (top-left origin); z is proximity strength 0..1.
  float strength = clamp(u_pointer.z, 0.0, 1.0);
  vec2 ptrUv = vec2(u_pointer.x, 1.0 - u_pointer.y);
  vec2 ptr = (ptrUv - 0.5) * vec2(aspect, 1.0);
  vec2 toPtr = p - ptr;
  float ptrDist = length(toPtr) + 1e-4;

  // Gravitational vortex: swirl particles around the Pencil tip and pull them inward.
  float vortexFall = exp(-ptrDist * ptrDist * mix(4.2, 7.5, tilt));
  float vAngle = strength * vortexFall * (1.4 + 1.4 * tilt) / (0.22 + ptrDist * 2.4);
  float vc = cos(vAngle);
  float vs = sin(vAngle);
  vec2 vd = vec2(vc * toPtr.x - vs * toPtr.y, vs * toPtr.x + vc * toPtr.y);
  vec2 pw = ptr + vd * (1.0 + strength * vortexFall * (0.42 + 0.25 * tilt));

  // Angle steers wind direction; tilt deepens gravity drift and parallax separation.
  vec2 windVel = windDir * mix(0.42, 1.12, tilt) + vec2(0.0, -mix(0.10, 0.55, tilt));
  float parallax = mix(1.0, 1.42, tilt);

  // Deep obsidian-indigo nebula backdrop
  vec2 q = vec2(dot(p, windDir), dot(p, windSide));
  vec3 deep = vec3(0.012, 0.014, 0.040);
  vec3 indigo = vec3(0.055, 0.050, 0.145);
  vec3 col = mix(deep, indigo, smoothstep(-0.65, 0.75, q.x * 1.1 + q.y * 0.35));
  vec2 n1 = p - windDir * 0.20 + windSide * (0.08 * sin(t * 0.35 + tilt * 2.0));
  vec2 n2 = p + windDir * (0.10 + 0.06 * cos(t * 0.28)) + windSide * 0.26;
  float neb1 = exp(-dot(n1, n1) * mix(3.2, 4.4, tilt));
  float neb2 = exp(-dot(n2, n2) * 4.6);
  col += vec3(0.075, 0.09, 0.27) * neb1 * (0.55 + 0.25 * power);
  col += vec3(0.16, 0.055, 0.22) * neb2 * (0.35 + 0.25 * tilt);
  float laneQ = (q.y + 0.12 * sin(q.x * 2.3 + t * 0.32 + tilt * 1.7)) / 0.34;
  col += vec3(0.042, 0.052, 0.135) * exp(-laneQ * laneQ) * 0.55;

  // Three parallax depth layers: distant sparks, luminous mid bokeh, warm foreground orbs.
  vec3 filFar = vec3(0.0);
  vec3 farCols = particleLayer(pw, windVel * t * 0.55 * parallax, 5.2 * densityScale, sizeScale * 0.72,
    0.36, 3.1, vec3(0.46, 0.66, 1.0), vec3(0.80, 0.86, 1.0), t, vec3(0.34, 0.50, 0.85), 0.10, filFar);
  vec3 filMid = vec3(0.0);
  vec3 midCols = particleLayer(pw, windVel * t * 0.92 * parallax, 3.35 * densityScale, sizeScale,
    0.42, 11.7, vec3(0.28, 0.72, 1.0), vec3(0.86, 0.45, 0.98), t, vec3(0.50, 0.58, 1.0), 0.22, filMid);
  vec3 filNear = vec3(0.0);
  vec3 nearCols = particleLayer(pw, windVel * t * 1.42 * parallax, 2.05 * densityScale, sizeScale * 1.24,
    0.58, 27.3, vec3(1.0, 0.66, 0.34), vec3(1.0, 0.92, 0.74), t, vec3(0.0), 0.0, filNear);

  float nearPtr = 1.0 + strength * 1.35 * exp(-ptrDist * ptrDist * 5.5);
  col += farCols * 0.72 * (0.55 + 0.45 * power) * nearPtr;
  col += filFar * 0.46 * (0.50 + 0.50 * power) * nearPtr;
  col += midCols * 0.86 * (0.62 + 0.55 * power) * nearPtr;
  col += filMid * 0.78 * (0.55 + 0.55 * power) * nearPtr;
  col += nearCols * 1.04 * (0.70 + 0.62 * power);

  // Luminous hover vortex bloom right under the Pencil tip
  vec3 cyan = vec3(0.38, 0.78, 1.0);
  vec3 violet = vec3(0.68, 0.45, 1.0);
  vec3 cream = vec3(1.0, 0.93, 0.78);
  float ptrAngle = atan(toPtr.y, toPtr.x);
  float bloom = exp(-ptrDist * ptrDist * mix(13.0, 20.0, tilt));
  float ptrCore = exp(-ptrDist * ptrDist * 95.0);
  float ringR = mix(0.13, 0.22, 0.5 + 0.5 * sin(t * 0.9));
  float ringQ = (ptrDist - ringR) / 0.028;
  float ring = exp(-ringQ * ringQ);
  float arcQ = (ptrDist - ringR * 0.62) / 0.020;
  float arc = exp(-arcQ * arcQ);
  float swirlArc = pow(0.5 + 0.5 * sin(ptrAngle * 3.0 + t * 1.8 + ptrDist * 26.0), 3.0);
  vec3 ptrGlow = mix(cyan, violet, 0.5 + 0.5 * sin(ptrAngle * 2.0 - t * 1.1));
  col += ptrGlow * bloom * strength * (0.34 + 0.28 * power);
  col += mix(cyan, cream, 0.55) * ptrCore * strength * (0.72 + 0.38 * power);
  col += mix(cyan, cream, swirlArc) * ring * swirlArc * strength * (0.55 + 0.55 * power);
  col += violet * arc * strength * 0.30 * (0.50 + 0.50 * power);

  col *= 0.72 + 0.42 * power;
  col *= 1.0 - 0.38 * smoothstep(0.60, 1.16, length(p));
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`
};

/** Unified catalog of all 32 Paper-style WebGL2 shaders with component names and safe defaults. */
export const SHADER_CATALOG = [
  {
    id: 'fluted-glass',
    componentName: 'FlutedGlass',
    label: 'Fluted Glass',
    desc: 'Ribbed optical refraction',
    defaults: { angle: 132, tilt: 0.58, speed: 1, intensity: 0.58, scale: 1, tintHex: null }
  },
  {
    id: 'liquid-metal',
    componentName: 'LiquidMetal',
    label: 'Liquid Metal',
    desc: 'Brushed titanium specular',
    defaults: { angle: 42, tilt: 0.64, speed: 1, intensity: 0.55, scale: 1, tintHex: null }
  },
  {
    id: 'mesh-gradient',
    componentName: 'MeshGradient',
    label: 'Mesh Gradient',
    desc: 'Wide-gamut warped mesh',
    defaults: { angle: 110, tilt: 0.48, speed: 1, intensity: 0.6, scale: 1, tintHex: null }
  },
  {
    id: 'halftone-dither',
    componentName: 'HalftoneDither',
    label: 'Halftone Dither',
    desc: 'Bayer 4×4 ordered matrix',
    defaults: { angle: 90, tilt: 0.52, speed: 1, intensity: 0.6, scale: 1, tintHex: null }
  },
  {
    id: 'grain-gradient',
    componentName: 'GrainGradient',
    label: 'Grain Gradient',
    desc: 'Analog film grain wash',
    defaults: { angle: 35, tilt: 0.5, speed: 1, intensity: 0.6, scale: 1, tintHex: null }
  },
  {
    id: 'halftone-cmyk',
    componentName: 'HalftoneCMYK',
    label: 'Halftone CMYK',
    desc: 'Retro 4-plate print dots',
    defaults: { angle: 24, tilt: 0.42, speed: 1, intensity: 0.6, scale: 1, tintHex: null }
  },
  {
    id: 'god-rays',
    componentName: 'GodRays',
    label: 'God Rays',
    desc: 'Volumetric light shafts',
    defaults: { angle: 125, tilt: 0.55, speed: 1, intensity: 0.6, scale: 1, tintHex: null }
  },
  {
    id: 'paper-texture',
    componentName: 'PaperTexture',
    label: 'Paper Texture',
    desc: 'Deckled fiber raking light',
    defaults: { angle: 140, tilt: 0.6, speed: 1, intensity: 0.6, scale: 1, tintHex: null }
  },
  {
    id: 'dot-orbit',
    componentName: 'DotOrbit',
    label: 'Dot Orbit',
    desc: 'Animated orbital dot clusters',
    defaults: { angle: 132, tilt: 0.52, speed: 1, intensity: 0.62, scale: 1, tintHex: null }
  },
  {
    id: 'dot-grid',
    componentName: 'DotGrid',
    label: 'Dot Grid',
    desc: 'Architectural precision dot grid',
    defaults: { angle: 118, tilt: 0.48, speed: 1, intensity: 0.58, scale: 1, tintHex: null }
  },
  {
    id: 'warp',
    componentName: 'Warp',
    label: 'Warp',
    desc: 'Domain-warped fluid ribbons',
    defaults: { angle: 210, tilt: 0.55, speed: 1, intensity: 0.64, scale: 1, tintHex: null }
  },
  {
    id: 'spiral',
    componentName: 'Spiral',
    label: 'Spiral',
    desc: 'Logarithmic optical spiral',
    defaults: { angle: 132, tilt: 0.48, speed: 1, intensity: 0.6, scale: 1, tintHex: null }
  },
  {
    id: 'water',
    componentName: 'Water',
    label: 'Water',
    desc: 'Refractive caustic ripples',
    defaults: { angle: 96, tilt: 0.52, speed: 1, intensity: 0.6, scale: 1, tintHex: null }
  },
  {
    id: 'perlin-noise',
    componentName: 'PerlinNoise',
    label: 'Perlin Noise',
    desc: 'Layered FBM topographic contours',
    defaults: { angle: 225, tilt: 0.45, speed: 1, intensity: 0.58, scale: 1, tintHex: null }
  },
  {
    id: 'voronoi',
    componentName: 'Voronoi',
    label: 'Voronoi',
    desc: 'Lit cellular Voronoi facets',
    defaults: { angle: 45, tilt: 0.55, speed: 1, intensity: 0.62, scale: 1, tintHex: null }
  },
  {
    id: 'neuro-noise',
    componentName: 'NeuroNoise',
    label: 'Neuro Noise',
    desc: 'Glowing neural interference filaments',
    defaults: { angle: 300, tilt: 0.5, speed: 1, intensity: 0.64, scale: 1, tintHex: null }
  },
  {
    id: 'metaballs',
    componentName: 'Metaballs',
    label: 'Metaballs',
    desc: 'Smooth-min glowing liquid metaballs',
    defaults: { angle: 150, tilt: 0.52, speed: 1, intensity: 0.62, scale: 1, tintHex: null }
  },
  {
    id: 'image-dithering',
    componentName: 'ImageDithering',
    label: 'Image Dithering',
    desc: 'Ordered Bayer tonal color dithering',
    defaults: { angle: 118, tilt: 0.55, speed: 1, intensity: 0.62, scale: 1, tintHex: null }
  },
  {
    id: 'halftone-dots',
    componentName: 'HalftoneDots',
    label: 'Halftone Dots',
    desc: 'Geometric dot-screen halftone grid',
    defaults: { angle: 42, tilt: 0.5, speed: 1, intensity: 0.6, scale: 1, tintHex: null }
  },
  {
    id: 'lens-distortion',
    componentName: 'LensDistortion',
    label: 'Lens Distortion',
    desc: 'Chromatic barrel and pincushion refraction',
    defaults: { angle: 132, tilt: 0.52, speed: 1, intensity: 0.64, scale: 1, tintHex: null }
  },
  {
    id: 'heatmap',
    componentName: 'Heatmap',
    label: 'Heatmap',
    desc: 'Thermal infrared contour palette',
    defaults: { angle: 215, tilt: 0.55, speed: 1, intensity: 0.62, scale: 1, tintHex: null }
  },
  {
    id: 'gem-smoke',
    componentName: 'GemSmoke',
    label: 'Gem Smoke',
    desc: 'Iridescent facets veiled in curled smoke',
    defaults: { angle: 60, tilt: 0.52, speed: 1, intensity: 0.62, scale: 1, tintHex: null }
  },
  {
    id: 'static-mesh-gradient',
    componentName: 'StaticMeshGradient',
    label: 'Static Mesh Gradient',
    desc: 'Stationary organic multi-stop mesh',
    defaults: { angle: 110, tilt: 0.48, speed: 0, intensity: 0.6, scale: 1, tintHex: null }
  },
  {
    id: 'static-radial-gradient',
    componentName: 'StaticRadialGradient',
    label: 'Static Radial Gradient',
    desc: 'Luminous multi-ring radial glow',
    defaults: { angle: 135, tilt: 0.46, speed: 0, intensity: 0.62, scale: 1, tintHex: null }
  },
  {
    id: 'dithering',
    componentName: 'Dithering',
    label: 'Dithering',
    desc: 'Two-tone Bayer stipple over simplex waves',
    defaults: { angle: 200, tilt: 0.45, speed: 1, intensity: 0.6, scale: 1, tintHex: null }
  },
  {
    id: 'swirl',
    componentName: 'Swirl',
    label: 'Swirl',
    desc: 'Spiral vortex chroma bands',
    defaults: { angle: 132, tilt: 0.5, speed: 1, intensity: 0.62, scale: 1, tintHex: null }
  },
  {
    id: 'waves',
    componentName: 'Waves',
    label: 'Waves',
    desc: 'Layered interference wave ribbons',
    defaults: { angle: 96, tilt: 0.52, speed: 1, intensity: 0.62, scale: 1, tintHex: null }
  },
  {
    id: 'simplex-noise',
    componentName: 'SimplexNoise',
    label: 'Simplex Noise',
    desc: 'Multi-octave simplex contours',
    defaults: { angle: 225, tilt: 0.48, speed: 1, intensity: 0.58, scale: 1, tintHex: null }
  },
  {
    id: 'pulsing-border',
    componentName: 'PulsingBorder',
    label: 'Pulsing Border',
    desc: 'Luminous neon plasma frame border',
    defaults: { angle: 300, tilt: 0.52, speed: 1, intensity: 0.64, scale: 1, tintHex: null }
  },
  {
    id: 'color-panels',
    componentName: 'ColorPanels',
    label: 'Color Panels',
    desc: 'Rotating translucent glass panels',
    defaults: { angle: 45, tilt: 0.55, speed: 1, intensity: 0.62, scale: 1, tintHex: null }
  },
  {
    id: 'smoke-ring',
    componentName: 'SmokeRing',
    label: 'Smoke Ring',
    desc: 'Glowing torus smoke ring wisps',
    defaults: { angle: 150, tilt: 0.52, speed: 1, intensity: 0.64, scale: 1, tintHex: null }
  },
  {
    id: 'particle-system',
    componentName: 'ParticleSystem',
    label: 'Particle System',
    desc: 'Pencil-reactive multi-layer GPU particle field with hover vortex & tilt wind',
    defaults: { angle: 120, tilt: 0.54, speed: 1.0, intensity: 0.72, scale: 1.0, tintHex: null }
  }
];

/** A shader's default settings, with tilt from 0 to 100, as JSX and `data-shader-*` attributes write them */
export function shaderDefaults(id) {
  const { angle, tilt, speed, intensity, scale } = (SHADER_CATALOG.find((sh) => sh.id === id) || SHADER_CATALOG[0]).defaults;
  return { angle, tilt: Math.round(tilt * 100), speed, intensity, scale };
}


export const SHADER_TYPES = Object.keys(FRAG_SHADERS);
export { FRAG_SHADERS };

/** Browsers drop the oldest WebGL context past 16 per page, so canvases beyond this many share one. */
// iOS WebKit only allows 8 live WebGL contexts per page. Keep a few direct contexts
// and render every other shader through one shared offscreen context, copied to a 2D canvas.
const MAX_OWN_CONTEXTS = 4;
const CONTEXT_OPTIONS = {
  alpha: false,
  antialias: false,
  depth: false,
  stencil: false,
  powerPreference: 'high-performance',
  preserveDrawingBuffer: false
};

export class PaperShaderEngine {
  constructor() {
    this.instances = new Map();
    this._shared = null;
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
      const nextType = this.#resolveType(config.type);
      if (nextType && nextType !== existing.type) {
        existing.type = nextType;
        if (existing.useWebGL && existing.gl && !existing.gl.isContextLost()) {
          this.#compileProgram(existing, existing.type);
        }
      }
      if (config.angle != null) { existing.angle = config.angle; existing.targetAngle = config.angle; }
      if (config.tilt != null) { existing.tilt = config.tilt; existing.targetTilt = config.tilt; }
      if (config.intensity != null) existing.intensity = config.intensity;
      if (config.speed != null) existing.speed = Math.max(0, Math.min(3, Number(config.speed)));
      if (config.scale != null) existing.scale = Math.max(0.25, Math.min(4, Number(config.scale)));
      if (config.tintHex !== undefined) this.#applyTintHex(existing, config.tintHex);
      else if (config.color !== undefined) this.#applyTintHex(existing, config.color);
      return existing;
    }

    const inst = {
      canvas,
      type: this.#resolveType(config.type) || config.type || 'fluted-glass',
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
    let shared = owned >= MAX_OWN_CONTEXTS ? this.#sharedContext() : null;
    if (shared) {
      inst.shared = shared;
      inst.gl = shared.gl;
      inst.programs = shared.programs;
      inst.useWebGL = true;
      inst.ctx2d = canvas.getContext('2d');
    }
    let gl = null;
    if (!shared && typeof canvas.getContext === 'function') {
      gl = canvas.getContext('webgl2', CONTEXT_OPTIONS);
      if (!gl) {
        // The browser's live-context limit was reached (8 on iOS). Share one offscreen context.
        shared = this.#sharedContext();
        if (shared) {
          inst.shared = shared;
          inst.gl = shared.gl;
          inst.programs = shared.programs;
          inst.useWebGL = true;
          inst.ctx2d = canvas.getContext('2d');
        }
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
    } else if (!inst.shared && !shared && typeof canvas.getContext === 'function') {
      inst.ctx2d = canvas.getContext('2d');
    }

    this.instances.set(canvas, inst);
    this._io?.observe(canvas);
    this._ro?.observe(canvas);
    this.#renderInstance(inst, (performance.now() - this.startTime) * 0.001);
    return inst;
  }

  /** One offscreen context for canvases over the budget and for still images. Null when WebGL2 is unavailable. */
  #sharedContext() {
    if (this._shared) {
      if (!this._shared.gl || !this._shared.gl.isContextLost()) return this._shared;
      this._shared = null;
    }
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', { ...CONTEXT_OPTIONS, preserveDrawingBuffer: true });
    if (!gl) return null;
    const programs = {};
    const forget = () => { for (const key of Object.keys(programs)) delete programs[key]; };
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); forget(); }, false);
    canvas.addEventListener('webglcontextrestored', forget, false);
    this._shared = { canvas, gl, programs };
    return this._shared;
  }

  /** Draws one frame to a new 2D canvas, which unlike a live WebGL canvas can be read or exported at any time. */
  renderStill(props = {}, width = 260, height = 180, tSec = 2.4) {
    const shared = this.#sharedContext();
    if (!shared || shared.gl.isContextLost()) return null;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    const inst = {
      canvas, shared, gl: shared.gl, programs: shared.programs, useWebGL: true, ctx2d: canvas.getContext('2d'),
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
  captureCanvas(canvas, scale = 2) {
    const inst = this.instances.get(canvas);
    if (!inst) return null;
    return this.renderStill(inst, (inst.cssW || canvas.width) * scale, (inst.cssH || canvas.height) * scale, inst.phaseSec);
  }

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

  #resolveType(input) {
    if (!input || typeof input !== 'string') return null;
    if (FRAG_SHADERS[input]) return input;
    const needle = input.trim().toLowerCase();
    const match = SHADER_CATALOG.find((entry) =>
      entry.componentName.toLowerCase() === needle ||
      entry.label.toLowerCase() === needle ||
      entry.id.toLowerCase() === needle
    );
    return match ? match.id : null;
  }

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
  setPointer(canvas, nx, ny, strength = 1) {
    const inst = this.instances.get(canvas);
    if (!inst) return null;
    const clamp01 = (value, fallback) => {
      const n = Number(value);
      return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : fallback;
    };
    const current = inst.targetPointer || (inst.targetPointer = [0.5, 0.5, 0.0]);
    const tx = clamp01(nx, current[0] ?? 0.5);
    const ty = clamp01(ny, current[1] ?? 0.5);
    const ts = clamp01(strength, current[2] ?? 0.0);
    current[0] = tx;
    current[1] = ty;
    current[2] = ts;
    if (!inst.pointer) inst.pointer = [0.5, 0.5, 0.0];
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

  #compileProgram(inst, type) {
    if (inst.programs[type]) return inst.programs[type];
    if (inst.failedTypes?.has(type)) return null;
    const gl = inst.gl;
    if (!gl || gl.isContextLost()) return null;
    const rawFrag = FRAG_SHADERS[type] || FRAG_SHADERS['fluted-glass'];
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
      u_pointer: gl.getUniformLocation(prog, 'u_pointer'),
      u_speed: gl.getUniformLocation(prog, 'u_speed'),
      u_scale: gl.getUniformLocation(prog, 'u_scale'),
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
    const dpr = Math.min((typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1, 2);
    const cw = Math.max(64, Math.round((inst.cssW || 260) * dpr));
    const ch = Math.max(64, Math.round((inst.cssH || 180) * dpr));
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }

    this.#drawInstance(inst, cw, ch, tSec);
  }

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
      if (inst.shared) inst.ctx2d.drawImage(inst.shared.canvas, 0, inst.shared.canvas.height - ch, cw, ch, 0, 0, cw, ch);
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
