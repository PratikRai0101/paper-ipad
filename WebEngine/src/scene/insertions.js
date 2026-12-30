/**
 * DOM builders for nodes inserted into the canvas: components, artboards,
 * flex frames, text, images, pasted SVG and flex groups.
 */

import { buildArtboard, nextId } from './nodes.js';

/**
 * @param {string} kind
 * @param {number} x
 * @param {number} y
 * @returns {HTMLElement}
 */
export function buildComponentNode(kind, x, y) {
  if (kind === 'plant-card') {
    return buildArtboard({
      name: 'PlantCard', isComponent: true, x, y, w: 224, bg: '#FFFFFF', radius: 20, padX: 14, padY: 14, gap: 10,
      innerHTML: `
          <div data-node-id="${nextId('media')}" data-label="Image" style="height:104px;border-radius:12px;overflow:hidden;background:#F4F2E9;">
            <canvas data-botanical="true" width="280" height="170" style="width:100%;height:100%;display:block;"></canvas>
          </div>
          <h2 data-node-id="${nextId('h')}" data-label="Title" data-prop-bind="name" style="font-size:20px;font-weight:700;letter-spacing:-0.03em;color:#1A1C16;">Garlic</h2>
          <span data-node-id="${nextId('lat')}" data-label="Latin Pill" data-prop-bind="latin" style="align-self:flex-start;padding:4px 10px;border-radius:999px;background:#EAEAF6;color:#2E2B48;font-size:11px;font-weight:500;">Allium sativum</span>
        `
    });
  }
  if (kind === 'shader-tile') {
    return buildArtboard({
      name: 'FlutedShader', x, y, w: 240, bg: '#161618', radius: 16, padX: 12, padY: 12, gap: 8,
      innerHTML: `
          <div data-node-id="${nextId('sh')}" data-label="FlutedGlass" data-shader="fluted-glass" data-shader-angle="132" data-shader-tilt="58" style="height:150px;border-radius:10px;overflow:hidden;">
            <canvas class="paper-gl-canvas" style="width:100%;height:100%;display:block;"></canvas>
          </div>
          <span style="color:#EFEFE4;font-family:var(--font-mono);font-size:10px;">FlutedGlass · WebGL2</span>
        `
    });
  }
  if (kind === 'button-pill') {
    return buildArtboard({
      name: 'Button', isComponent: true, x, y, w: 180, bg: '#1D2E22', radius: 999, padX: 18, padY: 10, gap: 6,
      innerHTML: `<span data-node-id="${nextId('lbl')}" data-label="Label" style="color:#F4F4EE;font-size:13px;font-weight:600;text-align:center;">Add to garden</span>`
    });
  }
  return buildArtboard({
    name: 'FlexRow', x, y, w: 280, bg: '#FFFFFF', radius: 14, padX: 14, padY: 14, gap: 10,
    innerHTML: `
          <div data-node-id="${nextId('row')}" data-label="Row" style="display:flex;gap:10px;">
            <div data-node-id="${nextId('c')}" data-label="Col A" style="flex:1;height:68px;border-radius:9px;background:#F5F5F2;border:1px solid #E3E3E0;padding:10px;font-size:11px;color:#444;">Flex 1</div>
            <div data-node-id="${nextId('c')}" data-label="Col B" style="flex:1;height:68px;border-radius:9px;background:#F5F5F2;border:1px solid #E3E3E0;padding:10px;font-size:11px;color:#444;">Flex 2</div>
          </div>
        `
  });
}

/**
 * @param {Element} worldEl
 * @param {number} x
 * @param {number} y
 * @param {number} [w]
 * @param {number} [h]
 * @param {string} [name]
 * @returns {HTMLElement}
 */
export function buildArtboardAt(worldEl, x, y, w = 320, h = 240, name = 'Artboard') {
  const count = worldEl.querySelectorAll('.paper-artboard').length + 1;
  const ab = buildArtboard({
    name: `${name} ${count}`,
    x: Math.round(x),
    y: Math.round(y),
    w: Math.max(160, Math.round(w)),
    bg: '#FFFFFF',
    radius: 14,
    padX: 16,
    padY: 16,
    gap: 10,
    innerHTML: `
        <h3 data-node-id="${nextId('txt')}" data-label="Heading" style="font-size:18px;font-weight:600;letter-spacing:-0.02em;color:#181818;">New Artboard</h3>
        <p data-node-id="${nextId('txt')}" data-label="Description" style="font-size:12px;color:#666;line-height:1.45;">Double-tap any text to edit inline, or drag corners to resize.</p>
      `
  });
  if (h >= 120) ab.style.minHeight = `${Math.round(h)}px`;
  return ab;
}

/**
 * @param {number} h
 * @returns {HTMLElement}
 */
export function buildFrameNode(h) {
  const frame = document.createElement('div');
  frame.dataset.nodeId = nextId('frame');
  frame.dataset.label = 'Flex Frame';
  frame.style.cssText = `display:flex;flex-direction:row;align-items:center;gap:10px;padding:12px;min-height:${Math.max(56, Math.round(h))}px;border-radius:10px;background:#F5F5F2;border:1px solid #E3E3E0;`;
  frame.innerHTML = `<span data-node-id="${nextId('txt')}" data-label="Label" style="font-size:12px;color:#444;">Flex Frame</span>`;
  return frame;
}

/**
 * Creates and mounts a text node, either inside the closest artboard or in a
 * new transparent "Text Frame" artboard.
 *
 * @param {Element} worldEl
 * @param {number} x
 * @param {number} y
 * @param {Element | null} [parentEl]
 * @returns {HTMLElement}
 */
export function createTextElement(worldEl, x, y, parentEl = null) {
  const span = document.createElement('p');
  span.dataset.nodeId = nextId('text');
  span.dataset.label = 'Text';
  span.textContent = 'Type something...';
  if (parentEl && parentEl.closest('.paper-artboard')) {
    const host = parentEl.closest('.paper-artboard');
    span.style.cssText = 'font-size:15px;font-weight:500;color:#181818;line-height:1.4;';
    host?.appendChild(span);
  } else {
    const ab = buildArtboard({
      name: 'Text Frame', x: Math.round(x), y: Math.round(y), w: 220, bg: 'transparent', radius: 6, padX: 8, padY: 6, gap: 4
    });
    ab.style.boxShadow = 'none';
    span.style.cssText = 'font-size:20px;font-weight:600;letter-spacing:-0.02em;color:var(--c-ink);';
    ab.appendChild(span);
    worldEl.appendChild(ab);
  }
  return span;
}

/**
 * @param {string} dataURL
 * @returns {HTMLElement}
 */
export function buildImageWrap(dataURL) {
  const imgWrap = document.createElement('div');
  imgWrap.dataset.nodeId = nextId('img');
  imgWrap.dataset.label = 'Photo';
  imgWrap.style.cssText = 'border-radius:10px;overflow:hidden;background:#F2F2EE;';
  const img = document.createElement('img');
  img.src = dataURL;
  img.alt = 'Imported photo';
  img.style.cssText = 'width:100%;height:180px;object-fit:cover;display:block;';
  imgWrap.appendChild(img);
  return imgWrap;
}

/**
 * @param {string} sanitizedHtml
 * @returns {HTMLElement}
 */
export function buildSvgWrap(sanitizedHtml) {
  const wrap = document.createElement('div');
  wrap.dataset.nodeId = nextId('svg');
  wrap.dataset.label = 'Pasted SVG';
  wrap.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;padding:8px;';
  wrap.innerHTML = sanitizedHtml;
  return wrap;
}

/**
 * Wraps artboards into a new flex group artboard, preserving their order.
 *
 * @param {HTMLElement[]} elements
 * @param {string} direction
 * @returns {HTMLElement}
 */
export function buildFlexGroup(elements, direction) {
  let minX = Infinity, minY = Infinity;
  for (const el of elements) {
    minX = Math.min(minX, parseFloat(el.style.left) || 0);
    minY = Math.min(minY, parseFloat(el.style.top) || 0);
  }
  const group = document.createElement('article');
  group.className = 'paper-artboard';
  group.dataset.nodeId = nextId('flex-group');
  group.dataset.label = direction === 'row' ? 'Flex Row Group' : 'Flex Column Group';
  group.style.cssText = `left:${Math.round(minX)}px;top:${Math.round(minY)}px;background:#FFFFFF;border-radius:16px;padding:16px;display:flex;flex-direction:${direction};gap:16px;align-items:flex-start;`;
  group.innerHTML = `<div class="ab-label">${group.dataset.label}</div>`;
  for (const el of elements) {
    el.classList.remove('paper-artboard');
    el.style.position = 'relative';
    el.style.left = '';
    el.style.top = '';
    el.style.flexShrink = '0';
    el.querySelector(':scope > .ab-label')?.remove();
    group.appendChild(el);
  }
  return group;
}

/**
 * @typedef {{
 *   worldEl: Element,
 *   snapshot: () => void,
 *   rehydrateCanvases: () => void,
 *   select: (el: Element | null) => void,
 *   onChange: (kind: string) => void
 * }} GroupFlexScene
 */

/**
 * Groups two or more artboards into a new flex artboard when possible.
 *
 * @param {GroupFlexScene} scene
 * @param {Array<Element | null | undefined>} elements
 * @param {string} [direction]
 * @returns {HTMLElement | null}
 */
export function groupArtboardsInScene(scene, elements, direction = 'row') {
  const valid = elements.filter((el) => el && el.isConnected && el.classList.contains('paper-artboard'));
  if (valid.length < 2) return null;
  scene.snapshot();
  const group = buildFlexGroup(/** @type {HTMLElement[]} */ (valid), direction);
  scene.worldEl.appendChild(group);
  scene.rehydrateCanvases();
  scene.select(group);
  scene.onChange('group-flex');
  return group;
}
