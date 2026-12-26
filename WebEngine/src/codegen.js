/**
 * Full Code Serializer, HTML Escaper & True CSS Color 4 OKLCH Extractor
 * Produces complete JSX + Tailwind, full plain .html source, Raw CSS, and Paper MCP JSON from live DOM.
 */

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function escapeJsxText(str) {
  return escapeHtml(str).replace(/[{}]/g, (ch) => (ch === '{' ? "{'{'}" : "{'}'}"));
}

/**
 * Strict URL scheme allowlist for HTML sanitization.
 * Decodes numeric HTML entities and strips all ASCII control characters & whitespace
 * so bypasses like `java&#9;script:alert(1)` or `java\nscript:` are rejected.
 */
export function isSafeUrl(rawVal) {
  if (rawVal == null) return true;
  const safeFromCodePoint = (cp) => (Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '');
  const decoded = String(rawVal)
    .replace(/&#x([0-9a-fA-F]+);?/g, (_, hex) => safeFromCodePoint(parseInt(hex, 16)))
    .replace(/&#([0-9]+);?/g, (_, dec) => safeFromCodePoint(parseInt(dec, 10)));
  const cleaned = decoded.replace(/[\u0000-\u0020\u007f]+/g, '').toLowerCase();
  if (!cleaned) return true;
  if (cleaned.startsWith('#') || cleaned.startsWith('/') || cleaned.startsWith('./') || cleaned.startsWith('../')) {
    return !cleaned.startsWith('//');
  }
  const schemeMatch = cleaned.match(/^([a-z][a-z0-9+.-]*):/);
  if (!schemeMatch) return true; // Relative path without a scheme
  const scheme = schemeMatch[1];
  if (scheme === 'http' || scheme === 'https' || scheme === 'mailto' || scheme === 'tel') return true;
  if (scheme === 'data') {
    return /^data:image\/(png|jpeg|jpg|gif|webp|avif);base64,/i.test(cleaned);
  }
  return false;
}

/** Reads a numeric data attribute. Unlike `Number(x) || fallback`, a stored 0 stays 0. */
export function roundedOr(raw, fallback) {
  const n = raw == null || raw === '' ? NaN : Number(raw);
  return Number.isFinite(n) ? Math.round(n) : fallback;
}

export function rgbToHex(rgbStr) {
  if (!rgbStr || rgbStr === 'transparent' || rgbStr === 'rgba(0, 0, 0, 0)') return null;
  const m = rgbStr.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!m) return null;
  const toH = (n) => Number(n).toString(16).padStart(2, '0').toUpperCase();
  return `#${toH(m[1])}${toH(m[2])}${toH(m[3])}`;
}

function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** Exact CSS Color 4 / Björn Ottosson sRGB -> OKLCH conversion */
export function rgbToOklch(r255, g255, b255) {
  const lr = srgbToLinear(r255 / 255);
  const lg = srgbToLinear(g255 / 255);
  const lb = srgbToLinear(b255 / 255);

  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);

  const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const b = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;

  const C = Math.hypot(a, b);
  let H = C < 1e-6 ? 0 : (Math.atan2(b, a) * 180) / Math.PI;
  if (H < 0) H += 360;
  return { L: Math.max(0, Math.min(1, L)), C, H };
}

export function rgbToOklchLabel(rgbStr) {
  const m = rgbStr && rgbStr.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!m) return '0.0% 0.000 0.0°';
  const { L, C, H } = rgbToOklch(Number(m[1]), Number(m[2]), Number(m[3]));
  return `${(L * 100).toFixed(1)}% ${C.toFixed(3)} ${H.toFixed(1)}°`;
}

export function extractSelectionColors(rootEl) {
  if (!rootEl) return [];
  const counts = new Map();
  const nodes = [rootEl, ...rootEl.querySelectorAll('*')];
  for (const n of nodes) {
    if (n.classList.contains('ab-label') || n.tagName === 'CANVAS') continue;
    const cs = getComputedStyle(n);
    for (const prop of [cs.backgroundColor, cs.color]) {
      const hex = rgbToHex(prop);
      if (!hex) continue;
      const entry = counts.get(hex) || { hex, rgb: prop, count: 0 };
      entry.count += 1;
      counts.set(hex, entry);
    }
  }
  return [...counts.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 5)
    .map((item) => ({ ...item, oklch: rgbToOklchLabel(item.rgb) }));
}

function tailwindFromStyle(el) {
  const cs = getComputedStyle(el);
  const cls = [];
  if (cs.display === 'flex') {
    cls.push('flex', cs.flexDirection === 'column' ? 'flex-col' : 'flex-row');
  } else if (cs.display === 'grid') {
    cls.push('grid');
  }
  const gap = Math.round(parseFloat(cs.gap) || 0);
  if (gap > 0) cls.push(`gap-[${gap}px]`);
  const px = Math.round(parseFloat(cs.paddingLeft) || 0);
  const py = Math.round(parseFloat(cs.paddingTop) || 0);
  if (px > 0 && px === py) cls.push(`p-[${px}px]`);
  else {
    if (px > 0) cls.push(`px-[${px}px]`);
    if (py > 0) cls.push(`py-[${py}px]`);
  }
  const r = Math.round(parseFloat(cs.borderRadius) || 0);
  if (r >= 99) cls.push('rounded-full');
  else if (r > 0) cls.push(`rounded-[${r}px]`);
  const bg = rgbToHex(cs.backgroundColor);
  if (bg) cls.push(`bg-[${bg}]`);
  return cls.join(' ');
}

const VOID_TAGS = new Set(['img', 'br', 'hr', 'input', 'meta', 'link', 'source', 'area', 'base', 'col', 'embed', 'param', 'track', 'wbr']);

function serializeJsxNode(el, depth = 0) {
  const pad = '  '.repeat(depth);
  const tag = el.tagName.toLowerCase();
  const cls = tailwindFromStyle(el);
  const attrs = [];
  if (cls) attrs.push(`className="${cls}"`);
  const href = el.getAttribute?.('href');
  if (href && isSafeUrl(href)) attrs.push(`href="${escapeHtml(href)}"`);
  const src = el.getAttribute?.('src');
  if (src && isSafeUrl(src)) attrs.push(`src="${escapeHtml(src)}"`);
  const alt = el.getAttribute?.('alt');
  if (tag === 'img' && alt != null) attrs.push(`alt="${escapeHtml(alt)}"`);
  const attrStr = attrs.length ? ` ${attrs.join(' ')}` : '';

  if (VOID_TAGS.has(tag)) {
    return `${pad}<${tag}${attrStr} />`;
  }

  const safeAng = roundedOr(el.dataset?.shaderAngle, 132);
  const safeTilt = roundedOr(el.dataset?.shaderTilt, 58);
  const shaderLine = el.dataset?.shader
    ? `${pad}  <PaperShader type="${escapeHtml(el.dataset.shader)}" angle={${safeAng}} tilt={${safeTilt}} />`
    : '';

  const parts = [];
  if (shaderLine) parts.push(shaderLine);
  const childNodes = [...(el.childNodes || [])];
  const meaningful = childNodes.filter((node) => {
    if (node.nodeType === 3) return Boolean((node.textContent || '').trim());
    if (node.nodeType === 1) {
      return !(node.classList?.contains('ab-label') || node.tagName === 'CANVAS' || node.dataset?.shaderChip);
    }
    return false;
  });
  for (let i = 0; i < meaningful.length; i++) {
    const node = meaningful[i];
    if (node.nodeType === 3) {
      const raw = String(node.textContent || '');
      const hasLeadSpace = /^\s/.test(raw) && i > 0;
      const hasTrailSpace = /\s$/.test(raw) && i < meaningful.length - 1;
      const core = raw.replace(/\s+/g, ' ').trim();
      if (core) {
        const prefix = hasLeadSpace ? "{' '}" : '';
        const suffix = hasTrailSpace ? "{' '}" : '';
        parts.push(`${pad}  ${prefix}${escapeJsxText(core)}${suffix}`);
      }
    } else if (node.nodeType === 1) {
      parts.push(serializeJsxNode(node, depth + 1));
    }
  }

  if (!parts.length) {
    return `${pad}<${tag}${attrStr} />`;
  }
  if (parts.length === 1 && !parts[0].trimStart().startsWith('<')) {
    return `${pad}<${tag}${attrStr}>${parts[0].trim()}</${tag}>`;
  }
  return `${pad}<${tag}${attrStr}>\n${parts.join('\n')}\n${pad}</${tag}>`;
}

export function serializeCode(el, mode = 'tailwind') {
  if (!el) return '// Select any frame, component, or shader on the canvas.';
  const cs = getComputedStyle(el);
  const tag = el.tagName.toLowerCase();
  const label = el.dataset.label || tag;

  if (mode === 'css') {
    return [
      `/* ${label} — Computed Layout & Tokens */`,
      `.${(el.dataset.nodeId || 'node').replace(/[^a-z0-9-_]/gi, '')} {`,
      `  display: ${cs.display};`,
      cs.display === 'flex' ? `  flex-direction: ${cs.flexDirection};` : null,
      `  gap: ${cs.gap};`,
      `  padding: ${cs.padding};`,
      `  border-radius: ${cs.borderRadius};`,
      `  background: ${rgbToHex(cs.backgroundColor) || 'transparent'};`,
      `  color: ${rgbToHex(cs.color) || 'inherit'};`,
      `  /* OKLCH: ${rgbToOklchLabel(cs.backgroundColor)} */`,
      `}`
    ].filter(Boolean).join('\n');
  }

  if (mode === 'mcp') {
    const rect = el.getBoundingClientRect();
    return JSON.stringify({
      tool: 'paper_update_styles',
      nodeId: el.dataset.nodeId,
      label,
      component: el.dataset.component === 'true',
      shader: el.dataset.shader || null,
      rect: { width: Math.round(rect.width), height: Math.round(rect.height) },
      styles: {
        display: cs.display,
        flexDirection: cs.flexDirection,
        gap: cs.gap,
        padding: cs.padding,
        borderRadius: cs.borderRadius,
        backgroundColor: rgbToHex(cs.backgroundColor)
      }
    }, null, 2);
  }

  if (mode === 'html') {
    const clone = el.cloneNode(true);
    clone.querySelectorAll('.ab-label, canvas.paper-gl-canvas').forEach((n) => n.remove());
    const fallbackGrad = 'linear-gradient(135deg, #243b6b 0%, #81ACEC 48%, #e6a17a 100%)';
    clone.querySelectorAll('[data-shader]').forEach((n) => {
      n.style.background = fallbackGrad;
    });
    if (clone.dataset?.shader) {
      clone.style.background = fallbackGrad;
    }
    const baseStyle = '<style>:root{--font-sans:-apple-system,BlinkMacSystemFont,"SF Pro Text","Inter",sans-serif;--font-serif:"New York","Georgia",serif;--font-mono:"SF Mono",ui-monospace,Menlo,monospace;}</style>';
    return `<!doctype html>\n<!-- Plain .html source for ${label.replace(/--/g, '')} -->\n${baseStyle}\n${clone.outerHTML}`;
  }

  return serializeJsxNode(el, 0);
}
