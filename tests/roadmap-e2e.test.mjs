/** Grid, pen, particles, adjustments, derived tokens, UI kit, icons, Remix and Projects Home, driven in real Chrome. See support/browser.mjs. */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { launchBrowser, sleep } from './support/browser.mjs';

let browser;
before(async () => { browser = await launchBrowser(); });
after(() => browser?.close());

const CARD = `
  <div data-node-id="box" data-label="Box" style="display:flex;flex-direction:row;gap:8px;width:300px;height:160px;background-color:rgb(240, 240, 240)">
    <div data-node-id="a" data-label="A" style="width:40px;height:40px;background-color:rgb(255, 0, 0)"></div>
    <div data-node-id="b" data-label="B" style="width:40px;height:40px;background-color:rgb(0, 0, 255)"></div>
  </div>
  <p data-node-id="text" data-label="Text" style="font-size:20px;color:rgb(10, 20, 30)">Tomato seeds</p>`;
const artboard = (inner) => `<div class="paper-artboard" data-node-id="ab" data-label="Card" style="left:120px;top:80px;width:380px;height:420px;background-color:rgb(255, 255, 255)"><div class="ab-label">Card</div>${inner}</div>`;
const projectJSON = (inner = CARD, extra = {}) => JSON.stringify({
  version: 1, name: 'Alpha', theme: 'light', activePage: 'page1', tokens: [],
  pageMeta: [{ id: 'page1', title: 'Page 1' }], pages: { page1: artboard(inner) }, ...extra
});

/** Opens a project on its own page and fails the test on any uncaught page error */
function flow(name, fn, { inner, extra, ...options } = {}) {
  test(name, { timeout: 60000 }, async () => {
    const page = await browser.open({ disk: { Alpha: projectJSON(inner, extra) }, launch: 'Alpha', ...options });
    try {
      await fn(page);
      assert.deepEqual(page.errors, []);
    } finally {
      await browser.closePage(page);
    }
  });
}

const select = (p, id) => p.run((nodeId) => {
  document.activeElement?.blur();
  const app = window.__paperApp;
  app.scene.select(nodeId ? app.worldEl.querySelector(`[data-node-id="${nodeId}"]`) : null);
  app.onSceneMutated();
}, id);
const style = (p, id, prop) => p.run((n, k) => document.querySelector(`[data-node-id="${n}"]`)?.style.getPropertyValue(k) ?? null, id, prop);
const value = (p, id) => p.run((i) => document.getElementById(i).value, id);
const visible = (p, sel) => p.run((s) => Boolean(document.querySelector(s)?.getClientRects().length), sel);
const enter = (p, id, v) => p.run((i, val) => {
  const el = document.getElementById(i);
  el.focus();
  el.value = val;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}, id, v);
const press = (p, init) => p.run((k) => {
  document.activeElement?.blur();
  document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...k }));
}, init);
const undo = (p) => p.run(() => window.__paperApp.scene.undo());
const undoDepth = (p) => p.run(() => window.__paperApp.scene.undoStack.length);
const rect = (p, sel) => p.run((s) => {
  const { left, top, width, height } = document.querySelector(s).getBoundingClientRect();
  return { left, top, width, height };
}, sel);
const drag = async (p, x0, y0, x1, y1, steps = 10) => {
  await p.mouse('mousePressed', x0, y0);
  for (let i = 1; i <= steps; i += 1) await p.mouse('mouseMoved', x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps);
  await p.mouse('mouseReleased', x1, y1);
};
const tap = async (p, x, y) => {
  await p.mouse('mousePressed', x, y);
  await p.mouse('mouseReleased', x, y);
};
const hover = (p, x, y) => p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
/** The project file once autosave has written something that matches */
const savedPage = (p, text) => p.waitFor((t) => {
  const html = JSON.parse(window.__host.disk.Alpha).pages.page1;
  return html.includes(t) ? html : null;
}, text);
const duplicateIds = (p) => p.run(() => {
  const ids = [...document.querySelectorAll('#canvasWorld [data-node-id]')].map((el) => el.dataset.nodeId);
  return ids.filter((id, i) => ids.indexOf(id) !== i);
});

// ─── 1. CSS Grid ─────────────────────────────────────────────────────────────

flow('a frame switches between Flex and Grid, with columns, rows, gaps and spans', async (p) => {
  await select(p, 'box');
  assert.equal(await visible(p, '#gridControls'), false);
  await p.click('#layoutModeSeg [data-lmode="grid"]');
  assert.equal(await style(p, 'box', 'display'), 'grid');
  assert.equal(await style(p, 'box', 'grid-template-columns'), 'repeat(2, minmax(0px, 1fr))');
  assert.equal(await visible(p, '#gridControls'), true);
  assert.equal(await visible(p, '#flexControls'), false);
  assert.equal(await value(p, 'inpGridCols'), '2');
  assert.equal(await value(p, 'inpGridRows'), 'auto');

  const depth = await undoDepth(p);
  await enter(p, 'inpGridCols', '3');
  assert.equal(await style(p, 'box', 'grid-template-columns'), 'repeat(3, minmax(0px, 1fr))');
  await undo(p);
  assert.equal(await style(p, 'box', 'grid-template-columns'), 'repeat(2, minmax(0px, 1fr))');
  assert.equal(await undoDepth(p), depth);

  await select(p, 'box');
  await enter(p, 'inpGridCols', '40');
  assert.match(await style(p, 'box', 'grid-template-columns'), /^repeat\(12,/, 'no more than 12 columns');
  await enter(p, 'inpGridCols', '4');
  await enter(p, 'inpGridRows', '2');
  await enter(p, 'inpGridColGap', '20');
  await enter(p, 'inpGridRowGap', '6');
  assert.match(await style(p, 'box', 'grid-template-rows'), /^repeat\(2,/);
  assert.equal(await style(p, 'box', 'column-gap'), '20px');
  assert.equal(await style(p, 'box', 'row-gap'), '6px');
  await enter(p, 'inpGridRows', 'auto');
  assert.equal(await style(p, 'box', 'grid-template-rows'), '');

  assert.equal(await visible(p, '#gridItemControls'), false, 'the frame itself is not in a grid');
  await select(p, 'a');
  assert.equal(await visible(p, '#gridItemControls'), true);
  await enter(p, 'inpGridColSpan', '2');
  assert.match(await style(p, 'a', 'grid-column'), /span 2/);
  await select(p, 'b');
  assert.equal(await value(p, 'inpGridColSpan'), '1');
  await select(p, 'a');
  assert.equal(await value(p, 'inpGridColSpan'), '2');
  await savedPage(p, 'span 2');

  await select(p, 'box');
  await p.click('#layoutModeSeg [data-lmode="flex"]');
  assert.equal(await style(p, 'box', 'display'), 'flex');
  assert.equal(await style(p, 'box', 'grid-template-columns'), '');
});

flow('crossing slashes sketch a grid, and one slash still sketches a flex split', async (p) => {
  await p.click('.vertical-rail [data-tool="sketch"], [data-tool="sketch"]');
  const r = await rect(p, '[data-node-id="ab"]');
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  await drag(p, x, r.top + 40, x, r.top + r.height - 40);
  const split = await p.run(() => {
    const wrap = document.querySelector('[data-split-dir]');
    return { display: wrap.style.display, cells: wrap.children.length };
  });
  assert.deepEqual(split, { display: 'flex', cells: 2 });

  await drag(p, r.left + 40, y, r.left + r.width - 40, y);
  const grid = await p.run(() => {
    const wrap = document.querySelector('[data-split-dir="grid"]');
    return wrap && {
      display: getComputedStyle(wrap).display, cols: wrap.style.gridTemplateColumns, rows: wrap.style.gridTemplateRows,
      cells: wrap.querySelectorAll(':scope > [data-grid-cell]').length, wraps: document.querySelectorAll('[data-split-dir]').length
    };
  });
  assert.deepEqual(grid, { display: 'grid', cols: 'repeat(2, minmax(0px, 1fr))', rows: 'repeat(2, minmax(0px, 1fr))', cells: 4, wraps: 1 });
  assert.deepEqual(await duplicateIds(p), []);
  await undo(p);
  assert.equal(await p.run(() => document.querySelector('[data-split-dir]').style.display), 'flex', 'one undo takes back the second slash');
}, { inner: '' });

// ─── 2. Pen ──────────────────────────────────────────────────────────────────

flow('the pen draws curves, closes a path on its first anchor, and edits it afterwards', async (p) => {
  await press(p, { key: 'p' });
  assert.equal(await p.run(() => window.__paperApp.tools.activeTool), 'pen');
  const r = await rect(p, '[data-node-id="ab"]');
  const at = (x, y) => [r.left + r.width * x, r.top + r.height * y];
  const depth = await undoDepth(p);
  await tap(p, ...at(0.2, 0.6));
  await drag(p, ...at(0.5, 0.6), ...at(0.6, 0.7));
  assert.equal(await p.run(() => document.querySelectorAll('.pen-handle').length > 0), true, 'handles show while drawing');
  assert.equal(await visible(p, '#penBar'), true);
  await tap(p, ...at(0.4, 0.85));
  await tap(p, ...at(0.2, 0.6));

  const drawn = await p.waitFor(() => {
    const svg = document.querySelector('#canvasWorld svg[data-vector="true"]');
    return svg && { id: svg.dataset.nodeId, d: svg.querySelector('path').getAttribute('d') };
  });
  assert.match(drawn.d, /C/, 'the dragged anchor made a curve');
  assert.match(drawn.d, /Z\s*$/i);
  assert.equal(await undoDepth(p), depth + 1, 'a path is one undo step');

  // Edit it: with the pen, a press on the path shows its anchors
  await press(p, { key: 'v' });
  await select(p, drawn.id);
  await p.click('#btnEditPath');
  const anchor = await p.waitFor(() => {
    const el = document.querySelector('[data-pen-anchor="0"]');
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  });
  await drag(p, anchor.x, anchor.y, anchor.x - 20, anchor.y - 30);
  const pathD = () => p.run((id) => document.querySelector(`[data-node-id="${id}"] path`).getAttribute('d'), drawn.id);
  const moved = await pathD();
  assert.notEqual(moved, drawn.d);
  const now = await p.run(() => {
    const b = document.querySelector('[data-pen-anchor="0"]').getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  });
  assert.ok(Math.hypot(now.x - (anchor.x - 20), now.y - (anchor.y - 30)) < 2, 'the anchor stays under the pointer');

  await tap(p, ...Object.values(await p.run(() => {
    const b = document.querySelector('[data-pen-anchor="1"]').getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  })));
  const handle = await p.waitFor(() => {
    const el = document.querySelector('[data-pen-handle="1-out"]');
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  });
  await drag(p, handle.x, handle.y, handle.x + 25, handle.y - 10);
  assert.notEqual(await pathD(), moved, 'dragging a handle bends the curve');
  await press(p, { key: 'Enter' });
  await savedPage(p, 'data-vector="true"');
});

flow('Enter keeps an open path, Escape drops one, and the inspector styles it', async (p) => {
  await press(p, { key: 'p' });
  const r = await rect(p, '[data-node-id="ab"]');
  const count = () => p.run(() => document.querySelectorAll('#canvasWorld svg[data-vector="true"]').length);
  await tap(p, r.left + 60, r.top + 260);
  await tap(p, r.left + 160, r.top + 300);
  await p.press('Escape');
  assert.equal(await count(), 0);
  await tap(p, r.left + 60, r.top + 260);
  await tap(p, r.left + 160, r.top + 300);
  await tap(p, r.left + 220, r.top + 240);
  await p.press('Enter');
  assert.equal(await count(), 1);
  await press(p, { key: 'v' });
  await p.run(() => {
    const app = window.__paperApp;
    app.scene.select(app.worldEl.querySelector('svg[data-vector="true"]'));
    app.onSceneMutated();
  });
  const attr = (name) => p.run((n) => document.querySelector('#canvasWorld svg[data-vector] path').getAttribute(n), name);
  assert.equal(await visible(p, '#vectorSection'), true);
  assert.doesNotMatch(await attr('d'), /z/i);
  await enter(p, 'inpVecStroke', '#ff0000');
  await enter(p, 'inpVecWidth', '5');
  await enter(p, 'inpVecFill', '#00ff00');
  assert.deepEqual([await attr('stroke'), await attr('stroke-width'), await attr('fill')], ['#ff0000', '5', '#00ff00']);
  await p.click('#btnVecNoFill');
  assert.equal(await attr('fill'), 'none');
  await p.run(() => document.getElementById('inpVecClosed').click());
  assert.match(await attr('d'), /z\s*$/i);
  await undo(p);
  assert.doesNotMatch(await attr('d'), /z/i);
  await select(p, 'box');
  assert.equal(await visible(p, '#vectorSection'), false);
});

// ─── 3. Particles ────────────────────────────────────────────────────────────

flow('particles follow the pointer and let go when it leaves', async (p) => {
  await p.run(() => {
    const engine = window.__paperApp.shaderEngine;
    window.__pointer = [];
    const original = engine.setPointer;
    engine.setPointer = function setPointer(canvas, ...args) {
      window.__pointer.push(args);
      return original.call(this, canvas, ...args);
    };
  });
  const last = () => p.run(() => window.__pointer.at(-1));
  const r = await rect(p, '#canvasWorld [data-shader="particle-system"]');
  await hover(p, r.left + r.width / 4, r.top + r.height / 4);
  const [x, y, strength] = await p.waitFor(() => window.__pointer.at(-1));
  assert.ok(Math.abs(x - 0.25) < 0.02 && Math.abs(y - 0.25) < 0.02, `pointer at ${x}, ${y}`);
  assert.equal(strength, 1);

  // Hold the clock still: the half of the picture under the pointer must change the most
  const change = await p.run(() => {
    const app = window.__paperApp;
    const canvas = document.querySelector('#canvasWorld [data-shader="particle-system"]');
    const view = canvas.tagName === 'CANVAS' ? canvas : canvas.querySelector('canvas');
    const pixels = () => {
      const copy = Object.assign(document.createElement('canvas'), { width: 64, height: 64 });
      const ctx = copy.getContext('2d');
      ctx.drawImage(view, 0, 0, 64, 64);
      return ctx.getImageData(0, 0, 64, 64).data;
    };
    const settle = (...args) => { for (let i = 0; i < 40; i += 1) app.shaderEngine.setPointer(view, ...args); return pixels(); };
    const rest = settle(0.5, 0.15, 0);
    const held = settle(0.5, 0.15, 1);
    let top = 0;
    let bottom = 0;
    for (let i = 0; i < rest.length; i += 1) {
      const d = Math.abs(rest[i] - held[i]);
      if (i < rest.length / 2) top += d; else bottom += d;
    }
    return { top, bottom };
  });
  assert.ok(change.top > change.bottom, `top ${change.top}, bottom ${change.bottom}`);

  await hover(p, r.left + r.width / 2, r.top + r.height / 2);
  await hover(p, r.left + r.width / 2, r.top + r.height + 60);
  assert.deepEqual(await last(), [0.5, 0.5, 0]);
}, { inner: '<div data-node-id="fx" data-label="Particles" data-shader="particle-system" style="display:block;position:relative;width:320px;height:320px"><canvas class="paper-gl-canvas" style="position:absolute;inset:0;width:100%;height:100%"></canvas></div>' });

// ─── 4. Adjustments ──────────────────────────────────────────────────────────

flow('adjustment presets and sliders style a layer without touching its content', async (p) => {
  await select(p, 'box');
  assert.deepEqual(await p.run(() => [...document.querySelectorAll('#filterPresets button')].map((b) => b.textContent)), ['None', 'Vivid', 'Warm', 'Noir', 'Crisp', 'Frosted', 'Soft']);
  const pill = (name) => p.run((n) => [...document.querySelectorAll('#filterPresets button')].find((b) => b.textContent === n).click(), name);
  const activePill = () => p.run(() => document.querySelector('#filterPresets .active')?.textContent ?? null);
  const names = await p.run(() => [...document.querySelectorAll('#filterPresets button')].map((b) => b.textContent));
  for (const name of names) {
    await pill(name);
    assert.equal(await activePill(), name, `${name} is read back from the layer`);
  }
  await pill('None');
  assert.equal(await style(p, 'box', 'filter'), '');

  const depth = await undoDepth(p);
  await p.run(() => {
    const el = document.getElementById('inpFilterBrightness');
    el.focus();
    for (const v of ['110', '120', '130']) {
      el.value = v;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.blur();
  });
  assert.match(await style(p, 'box', 'filter'), /brightness\((1\.3|130%)\)/);
  assert.equal(await undoDepth(p), depth + 1, 'one drag is one undo step');
  await enter(p, 'inpFilterContrast', '140');
  await enter(p, 'inpFilterWarmth', '-40');
  await select(p, 'a');
  assert.equal(await value(p, 'inpFilterBrightness'), '100');
  await select(p, 'box');
  assert.equal(await value(p, 'inpFilterBrightness'), '130');
  assert.equal(await value(p, 'inpFilterContrast'), '140');
  assert.equal(await value(p, 'inpFilterWarmth'), '-40');
  assert.equal(await value(p, 'inpFilterHue'), '0');

  await enter(p, 'inpBackdropBlur', '12');
  assert.equal(await value(p, 'inpBlur'), '12', 'both blur controls agree');
  assert.match(await style(p, 'box', 'filter'), /brightness/, 'blur leaves the other adjustments alone');
  await enter(p, 'inpFilterSaturate', '150');
  assert.match(await style(p, 'box', 'backdrop-filter'), /blur\(12px\)/);
  await savedPage(p, 'saturate(');
  await undo(p);
  assert.doesNotMatch(await style(p, 'box', 'filter'), /saturate/);
});

// ─── 5. Tokens ───────────────────────────────────────────────────────────────

flow('tokens take color-mix() and calc(), and Ramp adds the missing shades', async (p) => {
  await p.run(() => window.__paperApp.setLeftTab('theme'));
  const edit = (cssVar, v) => p.run((k, val) => {
    const el = document.querySelector(`.tok-val[data-tok-edit="${k}"]`);
    el.focus();
    el.value = val;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, cssVar, v);
  const token = (cssVar) => p.run((k) => window.__paperApp.scene.tokens.find((t) => t.cssVar === k)?.value ?? null, cssVar);

  await edit('--color-tint', 'color-mix(in srgb, var(--color-brand) 50%, #FFFFFF)');
  assert.match(await token('--color-tint'), /^color-mix/);
  assert.equal(await p.run(() => document.querySelector('[data-tok-computed="--color-tint"]').title), '#80BFFF');
  await edit('--space-gap', 'calc(4px * 3)');
  assert.equal(await token('--space-gap'), 'calc(4px * 3)');
  await edit('--color-tint', 'color-mix(in srgb, url(x))');
  assert.match(await token('--color-tint'), /^color-mix\(in srgb, var/, 'an invalid expression is refused');

  const before = await p.run(() => window.__paperApp.scene.tokens.length);
  const depth = await undoDepth(p);
  await p.click('[data-tok-ramp="--color-brand"]');
  const shades = await p.run(() => window.__paperApp.scene.tokens.map((t) => t.cssVar).filter((v) => /^--color-brand-\d+$/.test(v)));
  assert.deepEqual(shades.map((s) => Number(s.match(/\d+$/)[0])).sort((a, b) => a - b), [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950]);
  assert.equal(await token('--color-brand-300'), '#123456', 'a shade that was there keeps its value');
  assert.equal(await undoDepth(p), depth + 1);
  await undo(p);
  assert.equal(await p.run(() => window.__paperApp.scene.tokens.length), before);
}, {
  extra: {
    tokens: [
      { cssVar: '--color-brand', group: 'Colors', name: 'color-brand', value: '#007FFF', type: 'color' },
      { cssVar: '--color-brand-300', group: 'Colors', name: 'color-brand-300', value: '#123456', type: 'color' },
      { cssVar: '--color-tint', group: 'Colors', name: 'color-tint', value: '#EEEEEE', type: 'color' },
      { cssVar: '--space-gap', group: 'Spacing', name: 'space-gap', value: '8px', type: 'spacing' }
    ]
  }
});

// ─── 6. UI kit and icons ─────────────────────────────────────────────────────

flow('the UI kit inserts live components', async (p) => {
  await p.run(() => window.__paperApp.setLeftTab('components'));
  await p.click('#compLibraryTabs [data-lib="kit"]');
  assert.equal(await p.run(() => document.querySelectorAll('#uiKitGrid .kit-item').length), 8);
  assert.equal(await p.run(() => document.querySelectorAll('#uiKitGrid [data-node-id]').length), 0, 'previews are not layers');
  const sizes = await p.run(async () => {
    const app = window.__paperApp;
    const out = [];
    for (const item of document.querySelectorAll('.kit-item')) {
      item.click();
      const el = app.scene.selectedEl;
      el.querySelector(':scope > .ab-label').style.display = 'none';
      out.push({ name: item.textContent, width: el.offsetWidth, spill: el.scrollWidth - el.clientWidth, dot: [...el.querySelectorAll('[aria-hidden="true"]:not(svg)')].some((n) => n.textContent.trim().length > 2) });
      app.scene.undo();
    }
    return out;
  });
  for (const { name, width, spill, dot } of sizes) assert.ok(width > 40 && spill < 2 && !dot, `${name} is ${width}px wide, spills ${spill}px, text in a dot: ${dot}`);
  const boards = () => p.run(() => document.querySelectorAll('#canvasWorld .paper-artboard').length);
  const start = await boards();
  const depth = await undoDepth(p);
  await p.click('#uiKitGrid .kit-item');
  const inserted = await p.run(() => {
    const app = window.__paperApp;
    const el = app.scene.selectedEl;
    return { component: el.dataset.component, registered: Boolean(app.document.getComponent('KitButton')), onCanvas: app.worldEl.contains(el), props: Boolean(document.querySelector('#componentPropsSection, #compPropsSection, [data-prop]')) };
  });
  assert.equal(inserted.registered, true);
  assert.equal(inserted.onCanvas, true);
  assert.ok(inserted.component, 'the new instance is selected');
  assert.equal(await boards(), start + 1);
  assert.equal(await undoDepth(p), depth + 1);
  await p.click('#uiKitGrid .kit-item');
  assert.equal(await p.run(() => window.__paperApp.document.components.filter?.((c) => c.name === 'KitButton').length ?? 1), 1, 'a component is registered once');
  assert.deepEqual(await duplicateIds(p), []);
  await undo(p);
  await undo(p);
  assert.equal(await boards(), start);
  assert.equal(await p.run(() => Boolean(window.__paperApp.document.getComponent('KitButton'))), false, 'undo also takes the component away');
});

flow('icons can be searched, filtered and dropped into the selected frame', async (p) => {
  await p.run(() => window.__paperApp.setLeftTab('components'));
  await p.click('#compLibraryTabs [data-lib="icons"]');
  const shown = () => p.run(() => document.querySelectorAll('#iconGrid [data-icon-id]').length);
  assert.equal(await shown(), 72);
  await p.click('#iconCategories .pill:nth-child(2)');
  assert.ok(await shown() < 72);
  await p.click('#iconCategories .pill:first-child');
  await enter(p, 'inpIconSearch', 'search');
  assert.ok(await shown() >= 1 && await shown() < 20);

  await select(p, 'box');
  const depth = await undoDepth(p);
  await p.click('#iconGrid [data-icon-id="search"]');
  const icon = await p.run(() => {
    const el = window.__paperApp.scene.selectedEl;
    return { tag: el.tagName.toLowerCase(), icon: el.dataset.icon, id: el.dataset.nodeId, label: el.dataset.label, parent: el.parentElement.dataset.nodeId };
  });
  assert.equal(icon.tag, 'svg');
  assert.equal(icon.icon, 'search');
  assert.ok(icon.id && icon.label);
  assert.equal(icon.parent, 'box');
  assert.equal(await undoDepth(p), depth + 1);
  await savedPage(p, 'data-icon="search"');

  await select(p, null);
  await p.click('#iconGrid [data-icon-id="search"]');
  assert.equal(await p.run(() => window.__paperApp.scene.selectedEl.parentElement.classList.contains('paper-artboard')), true, 'with nothing selected it gets its own frame');
  assert.equal(await p.run(() => document.querySelectorAll('#canvasWorld .paper-artboard').length), 2);
});

// ─── 7. Remix ────────────────────────────────────────────────────────────────

for (const [id, what] of [['ab', 'an artboard'], ['box', 'a frame']]) {
  flow(`Remix lays out three restyled copies of ${what} in one undo step`, async (p) => {
    await select(p, id);
    const depth = await undoDepth(p);
    const before = await p.run((n) => document.querySelector(`[data-node-id="${n}"]`).outerHTML, 'ab');
    await p.click('#btnSelRemix');
    const boards = await p.run(() => [...document.querySelectorAll('#canvasWorld .paper-artboard')].map((el) => {
      const cs = getComputedStyle(el);
      return {
        left: el.offsetLeft, right: el.offsetLeft + el.offsetWidth, top: el.offsetTop, label: el.dataset.label, chip: el.querySelectorAll(':scope > .ab-label').length,
        look: [cs.backgroundColor, cs.backgroundImage, cs.color, cs.borderRadius, cs.boxShadow, cs.fontFamily].join('|')
      };
    }));
    assert.equal(boards.length, 4);
    const copies = boards.slice(1);
    assert.equal(new Set(boards.map((b) => b.look)).size, 4, 'every copy looks different');
    copies.reduce((left, b) => {
      assert.ok(b.left > left, 'copies stand side by side without overlap');
      assert.equal(b.top, boards[0].top);
      assert.equal(b.chip, 1);
      return b.right;
    }, boards[0].right);
    assert.deepEqual(await duplicateIds(p), []);
    const themes = copies.map((b) => b.label.split(' · ').at(-1));
    const toast = await p.run(() => document.body.innerText);
    for (const theme of themes) assert.ok(toast.includes(theme));
    assert.ok(toast.includes(`Remixed as ${themes.join(', ')}`));
    assert.equal(await undoDepth(p), depth + 1);
    await undo(p);
    assert.equal(await p.run(() => document.querySelectorAll('#canvasWorld .paper-artboard').length), 1);
    assert.equal(await p.run((n) => document.querySelector(`[data-node-id="${n}"]`).textContent.trim().length > 0, 'ab'), before.length > 0);
  });
}

// ─── 8. Projects Home ────────────────────────────────────────────────────────

const cards = (p, grid) => p.run((id) => [...document.querySelectorAll(`#${id} .project-card`)].filter((c) => c.getClientRects().length && c.querySelector('.card-tools')).map((c) => c.querySelector('strong').textContent), grid);

test('the web preview keeps folders, tags, the archive and search in the browser', { timeout: 60000 }, async () => {
  const p = await browser.open({ native: false });
  try {
    await p.run((alpha, beta) => {
      localStorage.setItem('paperpad.project:alpha', alpha);
      localStorage.setItem('paperpad.project:beta', beta);
      window.__paperApp.setLeftTab('layers');
    }, projectJSON(), projectJSON('<p data-node-id="t">Quarterly invoice</p>').replace('"name":"Alpha"', '"name":"Beta"'));
    await p.run(() => document.getElementById('btnGoHome').click());
    await p.waitFor(() => !document.getElementById('projectsHome').classList.contains('hidden') && document.querySelectorAll('#savedProjectsGrid .card-tools').length >= 2);
    const card = (name) => `#savedProjectsGrid .project-card:has([data-resource-id="${name}"])`;

    await enter(p, 'inpHomeSearch', 'invoice');
    assert.deepEqual(await cards(p, 'savedProjectsGrid'), ['Beta'], 'search reads the text on the canvas');
    await enter(p, 'inpHomeSearch', 'zebra');
    assert.equal(await visible(p, '#homeEmpty'), true);
    await enter(p, 'inpHomeSearch', '');

    await p.click('#btnNewHomeFolder');
    await p.type('Clients');
    await p.press('Enter');
    await p.waitFor(() => document.querySelector('[data-home-folder]')?.textContent.includes('Clients'));
    const ids = await p.run(() => Object.fromEntries([...document.querySelectorAll('#savedProjectsGrid .project-card')].filter((c) => c.querySelector('.card-tools')).map((c) => [c.querySelector('strong').textContent, c.querySelector('.card-tools').dataset.resourceId])));
    await p.run((id) => {
      const pick = document.querySelector(`#savedProjectsGrid [data-resource-id="${id}"] [data-move-folder]`);
      pick.selectedIndex = 1;
      pick.dispatchEvent(new Event('change', { bubbles: true }));
    }, ids.Beta);
    await p.click('[data-home-folder]');
    assert.deepEqual(await cards(p, 'allProjectsGrid'), ['Beta']);
    assert.equal(await p.run(() => document.getElementById('homeMainTitle')?.textContent ?? document.querySelector('.home-main h1, .home-main h2').textContent), 'Clients');
    await p.click('[data-hnav="recents"]');

    await p.click(`${card(ids.Alpha)} [data-add-tag]`);
    await p.type('Garden');
    await p.press('Enter');
    await enter(p, 'inpHomeSearch', 'garden');
    assert.deepEqual(await cards(p, 'savedProjectsGrid'), ['Alpha'], 'search reads tags');
    await enter(p, 'inpHomeSearch', '');

    await p.click(`${card(ids.Beta)} [data-archive]`);
    assert.equal((await cards(p, 'savedProjectsGrid')).includes('Beta'), false);
    await p.click('[data-hnav="archive"]');
    assert.deepEqual(await cards(p, 'archivedProjectsGrid'), ['Beta']);
    await p.click('#archivedProjectsGrid [data-archive]');
    assert.deepEqual(await cards(p, 'archivedProjectsGrid'), []);
    await p.click('[data-hnav="recents"]');
    assert.equal((await cards(p, 'savedProjectsGrid')).includes('Beta'), true);

    const meta = await p.run(() => JSON.parse(localStorage.getItem('paperpad.homeMeta')));
    assert.deepEqual(meta.folders.map((f) => f.name), ['Clients']);
    assert.deepEqual(meta.items[ids.Alpha].tags, ['garden']);
    assert.equal(meta.items[ids.Beta].parentId, meta.folders[0].id);

    // A saved project opens with its own content
    await p.click(`${card(ids.Beta)} strong`);
    await p.waitFor(() => document.getElementById('canvasWorld').textContent.includes('Quarterly invoice'));
    assert.deepEqual(p.errors, []);
  } finally {
    await browser.closePage(p);
  }
});

flow('on the iPad, Home shows what native sends and asks it for every change', async (p) => {
  await p.run(() => document.getElementById('btnGoHome').click());
  await p.waitFor(() => !document.getElementById('projectsHome').classList.contains('hidden') && document.querySelector('#savedProjectsGrid strong'));
  await p.run(() => document.querySelector('[data-hnav="recents"]').click());
  const sent = (type) => p.run((t) => window.__host.log.filter((m) => m.type === t).map(({ type: _, ...rest }) => rest), type);
  assert.equal((await sent('listHomeResources')).length, 1);
  const push = (change = {}) => p.run((json) => window.__paperBridge.homeResourcesList(json), JSON.stringify({
    resources: [
      { id: 'f1', type: 'folder', name: 'Clients', parentId: null, archived: false, tags: [], updatedAt: 1 },
      { id: 'p1', type: 'file', name: 'Alpha', folderName: 'Alpha', parentId: null, archived: false, tags: ['garden'], searchText: 'Tomato seeds', updatedAt: 1, ...change }
    ]
  }));
  await push();
  assert.deepEqual(await cards(p, 'savedProjectsGrid'), ['Alpha']);
  await enter(p, 'inpHomeSearch', 'tomato');
  assert.deepEqual(await cards(p, 'savedProjectsGrid'), ['Alpha']);
  await enter(p, 'inpHomeSearch', 'nothing here');
  assert.deepEqual(await cards(p, 'savedProjectsGrid'), []);
  await enter(p, 'inpHomeSearch', '');

  await p.run(() => {
    const pick = document.querySelector('#savedProjectsGrid [data-move-folder]');
    pick.value = 'f1';
    pick.dispatchEvent(new Event('change', { bubbles: true }));
  });
  assert.deepEqual(await sent('moveHomeResource'), [{ resourceId: 'p1', parentId: 'f1' }]);
  await p.click('#savedProjectsGrid [data-add-tag]');
  await p.type('spring');
  await p.press('Enter');
  assert.deepEqual(await sent('setResourceTags'), [{ resourceId: 'p1', tags: ['garden', 'spring'] }]);
  await p.click('#savedProjectsGrid [data-archive]');
  assert.deepEqual(await sent('archiveHomeResource'), [{ resourceId: 'p1', archived: true }]);
  await p.click('#btnNewHomeFolder');
  await p.type('Drafts');
  await p.press('Enter');
  assert.deepEqual(await sent('createHomeFolder'), [{ name: 'Drafts' }]);

  await push({ archived: true, parentId: 'f1' });
  assert.deepEqual(await cards(p, 'savedProjectsGrid'), []);
  await p.click('[data-hnav="archive"]');
  assert.deepEqual(await cards(p, 'archivedProjectsGrid'), ['Alpha']);
  await sleep(50);
  assert.equal(await p.run(() => window.__host.log.some((m) => m.type === 'openProject')), false, 'none of this opens the project');
});
