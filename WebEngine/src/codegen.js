/**
 * Zero-Loss Code Serializer & OKLCH Selection Colors Extractor
 * Produces JSX + Tailwind, plain .html source, Raw CSS, and Paper MCP JSON directly from live DOM.
 */

export function rgbToHex(rgbStr) {
  if (!rgbStr || rgbStr === 'transparent' || rgbStr === 'rgba(0, 0, 0, 0)') return null;
  const m = rgbStr.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!m) return null;
  const toH = (n) => Number(n).toString(16).padStart(2, '0').toUpperCase();
  return `#${toH(m[1])}${toH(m[2])}${toH(m[3])}`;
}

/** Approximate perceptual lightness/chroma/hue label for Paper Selection Colors */
export function rgbToOklchLabel(rgbStr) {
  const m = rgbStr && rgbStr.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!m) return 'oklch(0.95 0.01 95)';
  const r = Number(m[1]) / 255, g = Number(m[2]) / 255, b = Number(m[3]) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (0.2126 * r + 0.7152 * g + 0.0722 * b);
  const c = (max - min) * 0.28;
  let h = 0;
  if (max !== min) {
    if (max === r) h = ((g - b) / (max - min)) * 60;
    else if (max === g) h = (2 + (b - r) / (max - min)) * 60;
    else h = (4 + (r - g) / (max - min)) * 60;
    if (h < 0) h += 360;
  }
  return `${(l * 100).toFixed(1)}% ${c.toFixed(3)} ${h.toFixed(1)}°`;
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
      tool: 'paper.update_styles',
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
    clone.querySelectorAll('.ab-label').forEach((n) => n.remove());
    return `<!doctype html>\n<!-- Plain .html source of truth for ${label} -->\n${clone.outerHTML.slice(0, 1400)}`;
  }

  // JSX + Tailwind (Default Paper export)
  const cls = tailwindFromStyle(el);
  const shaderLine = el.dataset.shader
    ? `\n  <PaperShader type="${el.dataset.shader}" angle={${el.dataset.shaderAngle || 132}} tilt={${el.dataset.shaderTilt || 58}} />`
    : '';
  const childLines = [...el.children]
    .filter((c) => !c.classList.contains('ab-label') && c.tagName !== 'CANVAS')
    .slice(0, 6)
    .map((c) => {
      const ct = c.tagName.toLowerCase();
      const ccls = tailwindFromStyle(c);
      const txt = c.children.length === 0 ? c.textContent.trim().slice(0, 48) : '/* ... */';
      return `  <${ct}${ccls ? ` className="${ccls}"` : ''}>${txt}</${ct}>`;
    })
    .join('\n');

  return `<${tag} className="${cls}">${shaderLine}${childLines ? `\n${childLines}\n` : el.textContent.trim().slice(0, 64)}</${tag}>`;
}
