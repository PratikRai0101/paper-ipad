/** Inspector, tokens, paste, shortcuts, canvas gestures and code export, driven in real Chrome. See support/browser.mjs. */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { launchBrowser, sleep } from './support/browser.mjs';

let browser;
before(async () => { browser = await launchBrowser(); });
after(() => browser?.close());

const BOX = 'position:relative;width:200px;height:100px;';
const DEFAULT_INNER = `
  <div data-node-id="plain" data-label="Plain" style="${BOX}background-color:rgb(255, 0, 0)"></div>
  <div data-node-id="styled" data-label="Styled" style="${BOX}display:flex;flex-direction:row;align-items:center;justify-content:flex-start;background-color:rgb(0, 0, 255);mix-blend-mode:multiply;box-shadow:0 20px 48px rgba(0,0,0,0.28);backdrop-filter:blur(8px);border:2px solid rgb(0, 128, 0);rotate:12deg"></div>
  <p data-node-id="text" data-label="Text" style="font-family:var(--font-serif);letter-spacing:0.05em;font-size:20px;color:rgb(10, 20, 30)">Hello</p>`;

const projectJSON = (inner, extra = {}) => JSON.stringify({
  version: 1, name: 'Alpha', theme: 'light', activePage: 'page1', tokens: [],
  pageMeta: [{ id: 'page1', title: 'Page 1' }, { id: 'page3', title: 'Page 3' }],
  pages: {
    page1: `<div class="paper-artboard" data-node-id="ab" data-label="Card" style="left:120px;top:80px;width:380px;height:420px"><div class="ab-label">Card</div>${inner}</div>`,
    page3: '<div class="paper-artboard" data-node-id="ab3" data-label="Third" style="left:0px;top:0px;width:200px;height:200px"></div>'
  },
  ...extra
});

/** Opens a project on its own page and fails the test on any uncaught page error */
function flow(name, fn, { inner = DEFAULT_INNER, extra = {}, ...options } = {}) {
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

const saved = async (p, name = 'Alpha') => JSON.parse(await p.run((n) => window.__host.disk[n], name));
const select = (p, id) => p.run((nodeId) => {
  document.activeElement?.blur();
  const app = window.__paperApp;
  app.scene.select(nodeId ? app.worldEl.querySelector(`[data-node-id="${nodeId}"]`) : null);
  app.onSceneMutated();
}, id);
const style = (p, id, prop) => p.run((n, k) => document.querySelector(`[data-node-id="${n}"]`)?.style.getPropertyValue(k) ?? null, id, prop);
const computed = (p, id, prop) => p.run((n, k) => getComputedStyle(document.querySelector(`[data-node-id="${n}"]`)).getPropertyValue(k), id, prop);
const value = (p, id) => p.run((i) => document.getElementById(i).value, id);
const active = (p, seg, key) => p.run((s, k) => document.querySelector(`#${s} button.active`)?.dataset[k] ?? null, seg, key);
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
const undoDepth = (p) => p.run(() => window.__paperApp.scene.undoStack.length);
const code = (p, mode, id) => p.run(async (m, n) => {
  const { serializeCode } = await import('/src/codegen.js');
  return serializeCode(document.querySelector(`[data-node-id="${n}"]`), m);
}, mode, id);

// ─── Inspector shows the selected layer ──────────────────────────────────────

flow('the inspector shows the selected layer, not the one before it', async (p) => {
  await select(p, 'styled');
  assert.equal(await value(p, 'inpBlend'), 'multiply');
  assert.equal(await active(p, 'shadowPresetSeg', 'shadow'), 'deep');
  assert.equal(await value(p, 'inpBlur'), '8');
  assert.equal(await value(p, 'inpRot'), '12');
  assert.equal(await value(p, 'inpOutlineHex'), '008000');
  await select(p, 'text');
  assert.equal(await value(p, 'inpFontFamily'), 'var(--font-serif)');
  assert.equal(await value(p, 'inpLetterSpacing'), '0.05');
  await select(p, 'plain');
  assert.equal(await value(p, 'inpBlend'), 'normal');
  assert.equal(await active(p, 'shadowPresetSeg', 'shadow'), 'none');
  assert.equal(await value(p, 'inpBlur'), '0');
  assert.equal(await value(p, 'inpRot'), '0');
});

flow('shader speed and tint belong to the selected layer', async (p) => {
  await select(p, 'plain');
  await p.run(() => window.__paperApp.scene.applyShaderToNode(window.__paperApp.scene.selectedEl, 'god-rays', 90, 40));
  await enter(p, 'inpShaderSpeed', '200');
  await p.run(() => document.querySelector('#shaderTintRow [data-stint="#22C58B"]').click());
  await select(p, 'styled');
  await p.run(() => window.__paperApp.scene.applyShaderToNode(window.__paperApp.scene.selectedEl, 'god-rays', 90, 40));
  assert.equal(await value(p, 'inpShaderSpeed'), '100');
  assert.equal(await active(p, 'shaderTintRow', 'stint'), 'default');
  await select(p, 'plain');
  assert.equal(await value(p, 'inpShaderSpeed'), '200');
  assert.equal(await active(p, 'shaderTintRow', 'stint'), '#22C58B');
});

flow('typing a decimal is not rewritten halfway through', async (p) => {
  await select(p, 'text');
  await p.run(() => { const el = document.getElementById('inpLetterSpacing'); el.focus(); el.select(); });
  await p.type('0');
  await p.type('.');
  await p.type('0');
  await p.type('8');
  assert.equal(await style(p, 'text', 'letter-spacing'), '0.08em');
});

flow('rotation and hex fields change the layer', async (p) => {
  await select(p, 'plain');
  await enter(p, 'inpRot', '30');
  assert.equal(await style(p, 'plain', 'rotate'), '30deg');
  await enter(p, 'inpFillHex', '#00FF00');
  assert.equal(await computed(p, 'plain', 'background-color'), 'rgb(0, 255, 0)');
  await enter(p, 'inpFillHex', 'nonsense');
  assert.equal(await computed(p, 'plain', 'background-color'), 'rgb(0, 255, 0)');
  assert.equal(await value(p, 'inpFillHex'), '00FF00');
  await select(p, 'text');
  await enter(p, 'inpTextHex', 'FF8800');
  assert.equal(await computed(p, 'text', 'color'), 'rgb(255, 136, 0)');
  await select(p, 'styled');
  await enter(p, 'inpOutlineHex', 'FF0000');
  assert.equal(await computed(p, 'styled', 'border-top-color'), 'rgb(255, 0, 0)');
});

flow('changing the outline width keeps its colour', async (p) => {
  await select(p, 'styled');
  await enter(p, 'inpOutlineW', '4');
  assert.equal(await computed(p, 'styled', 'border-top-width'), '4px');
  assert.equal(await computed(p, 'styled', 'border-top-color'), 'rgb(0, 128, 0)');
});

flow('the fill mode shows gradients, and tapping the current mode changes nothing', async (p) => {
  await select(p, 'plain');
  await p.run(() => document.querySelector('[data-fmode="solid"]').click());
  assert.equal(await computed(p, 'plain', 'background-color'), 'rgb(255, 0, 0)');
  await p.run(() => document.querySelector('[data-fmode="gradient"]').click());
  assert.equal(await active(p, 'fillModeSeg', 'fmode'), 'gradient');
  await p.run(() => document.querySelector('[data-fmode="solid"]').click());
  assert.equal(await computed(p, 'plain', 'background-image'), 'none');
  assert.equal(await active(p, 'fillModeSeg', 'fmode'), 'solid');
});

flow('the alignment grid matches where things land on screen, in rows and columns', async (p) => {
  await select(p, 'styled');
  const pick = (row, col) => p.run((i) => document.querySelectorAll('#alignMatrix button')[i].click(), row * 3 + col);
  const activeCell = () => p.run(() => [...document.querySelectorAll('#alignMatrix button')].findIndex((b) => b.classList.contains('active')));
  assert.equal(await activeCell(), 3); // row, vertically centred, starting at the left
  await pick(0, 2);
  assert.deepEqual([await style(p, 'styled', 'align-items'), await style(p, 'styled', 'justify-content')], ['flex-start', 'flex-end']);
  await p.run(() => document.querySelector('#flexDirSeg [data-dir="column"]').click());
  await pick(0, 2);
  assert.deepEqual([await style(p, 'styled', 'align-items'), await style(p, 'styled', 'justify-content')], ['flex-end', 'flex-start']);
  assert.equal(await activeCell(), 2);
});

flow('a component without text props does not offer them, and prop edits can be undone', async (p) => {
  await p.run(() => window.__paperApp.scene.insertComponent('button-pill'));
  assert.equal(await p.run(() => document.getElementById('propName').offsetParent === null), true);
  await p.run(() => window.__paperApp.scene.insertComponent('plant-card'));
  assert.equal(await p.run(() => document.getElementById('propName').offsetParent === null), false);
  const depth = await undoDepth(p);
  await enter(p, 'propName', 'Basil');
  assert.equal(await undoDepth(p), depth + 1);
});

// ─── Tokens and page colour ──────────────────────────────────────────────────

flow('a layer coloured with a token follows the token', async (p) => {
  await select(p, 'plain');
  await p.run(() => { document.querySelector('[data-ltab="theme"]')?.click(); document.querySelector('#colorTokenDropdown .td-item').click(); });
  assert.match(await style(p, 'plain', 'background-color'), /^var\(--tok-/);
  await p.run(() => {
    const input = document.querySelector('.tok-row[data-tok-type="color"] input[type="color"]');
    input.value = '#123456';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  assert.equal(await computed(p, 'plain', 'background-color'), 'rgb(18, 52, 86)');
  await p.waitFor(() => window.__host.disk.Alpha.includes('#123456'));
  assert.match(await code(p, 'html', 'plain'), /--tok-[\w-]+:\s*#123456/);
  assert.match(await code(p, 'tailwind', 'plain'), /bg-\[#123456\]/);
});

flow('token values are editable, invalid ones are refused, and names stay unique', async (p) => {
  const edit = (v) => p.run((val) => {
    const input = document.querySelector('.tok-row[data-tok-type="radius"] input.tok-val');
    input.value = val;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return document.querySelector('.tok-row[data-tok-type="radius"] input.tok-val').value;
  }, v);
  assert.equal(await edit('33px'), '33px');
  assert.equal(await edit('banana'), '33px');
  const names = await p.run(() => {
    const s = window.__paperApp.scene;
    for (const k of ['fontSize', 'fontSize', 'letterSpacing', 'letterSpacing', 'color', 'color']) s.addToken(k);
    return s.tokens.map((t) => t.cssVar);
  });
  assert.equal(new Set(names).size, names.length);
});

flow('the page colour is saved per page and does not follow you to another page', async (p) => {
  const bg = () => p.run(() => getComputedStyle(document.getElementById('canvasStage')).backgroundColor);
  const original = await bg();
  await enter(p, 'inpPageBgHex', '112233');
  assert.equal(await bg(), 'rgb(17, 34, 51)');
  await p.waitFor(() => /112233/i.test(window.__host.disk.Alpha));
  await p.run(() => window.__paperApp.switchPage('page3'));
  assert.equal(await bg(), original);
  await p.run(() => window.__paperApp.switchPage('page1'));
  assert.equal(await bg(), 'rgb(17, 34, 51)');
  const state = JSON.stringify(await saved(p));
  await p.run((s) => window.__paperBridge.restoreProject(s, 'Alpha'), state);
  assert.equal(await bg(), 'rgb(17, 34, 51)');
  await p.run((s) => { const d = JSON.parse(s); delete d.pageColors; window.__paperBridge.restoreProject(JSON.stringify(d), 'Beta'); }, state);
  assert.equal(await bg(), original);
});

// ─── Paste and insert ────────────────────────────────────────────────────────

flow('pasting keeps all the text, and HTML with an icon stays HTML', async (p) => {
  const long = 'word '.repeat(200).trim();
  assert.equal(await p.run((t) => window.__paperApp.scene.pasteClipboardText(t).textContent, long), long);
  const html = '<div><h2>Title</h2><svg viewBox="0 0 10 10"><path d="M0 0L10 10"/></svg></div>';
  assert.equal(await p.run((t) => window.__paperApp.scene.pasteClipboardText(t).dataset.label, html), 'Pasted HTML');
  const svg = '<?xml version="1.0"?>\n<!-- made by hand -->\n<svg viewBox="0 0 10 10"><path d="M0 0L10 10"/></svg>';
  assert.equal(await p.run((t) => window.__paperApp.scene.pasteClipboardText(t).dataset.label, svg), 'Pasted SVG');
});

flow('components are inserted where you are looking', async (p) => {
  const r = await p.run(() => {
    const app = window.__paperApp;
    app.camera = { tx: -4000, ty: -3000, scale: 1 };
    app.applyCamera();
    app.scene.insertComponent('button-pill');
    app.scene.insertComponent('button-pill');
    const s = app.stageEl.getBoundingClientRect();
    const [a, b] = [...app.worldEl.querySelectorAll('.paper-artboard')].slice(-2).map((el) => el.getBoundingClientRect());
    return { inside: [a, b].every((x) => x.left >= s.left && x.right <= s.right && x.top >= s.top && x.bottom <= s.bottom), stacked: a.left === b.left && a.top === b.top };
  });
  assert.deepEqual(r, { inside: true, stacked: false });
});

// ─── Agents and quick actions ────────────────────────────────────────────────

flow('an agent rewriting an artboard renames it and keeps its shader drawn', async (p) => {
  const r = await p.run(() => {
    window.__paperBridge.mcpApplyShader('ab', 'god-rays', 90, 40);
    window.__paperBridge.mcpUpsertHtml('ab', 'Renamed', '<p>New</p>');
    const ab = document.querySelector('[data-node-id="ab"]');
    return { label: ab.dataset.label, shown: ab.querySelector(':scope > .ab-label').textContent, shader: ab.dataset.shader, canvas: Boolean(ab.querySelector(':scope > canvas.paper-gl-canvas')), text: ab.textContent.includes('New') };
  });
  assert.deepEqual(r, { label: 'Renamed', shown: 'Renamed', shader: 'god-rays', canvas: true, text: true });
});

flow('quick actions match whole words and leave the layer alone when nothing matches', async (p) => {
  const act = (text) => p.run((t) => {
    const app = window.__paperApp;
    const el = document.querySelector('[data-node-id="plain"]');
    app.tools.lassoTarget = null;
    app.scene.select(el);
    const before = el.outerHTML;
    const depth = app.scene.undoStack.length;
    app.tools.runAgentPrompt(t);
    return { shader: el.dataset.shader ?? null, radius: el.style.borderRadius, unchanged: el.outerHTML === before, steps: app.scene.undoStack.length - depth };
  }, text);
  assert.deepEqual(await act('make the text gray'), { shader: null, radius: '', unchanged: true, steps: 0 });
  assert.equal((await act('dark background')).radius, '');
  assert.equal((await act('god rays')).shader, 'god-rays');
});

flow('a comment action is not reported as an MCP agent, or as done when it did nothing', async (p) => {
  const entry = (text) => p.run((t) => {
    const scene = window.__paperApp.scene;
    const pin = scene.addCommentPin(10, 10, document.querySelector('[data-node-id="plain"]'));
    pin.querySelector('textarea').value = t;
    pin.querySelector('[data-apply-comment]').click();
    return { button: pin.querySelector('[data-apply-comment]').textContent, log: pin.querySelector('.comment-history').textContent };
  }, text);
  const done = await entry('dark');
  assert.doesNotMatch(done.button + done.log, /MCP/);
  assert.match(done.log, /✓/);
  assert.doesNotMatch((await entry('please rethink this')).log, /✓/);
});

// ─── Shortcuts and gestures ──────────────────────────────────────────────────

flow('the shortcuts shown in the UI work', async (p) => {
  await select(p, 'plain');
  await press(p, { key: 'ç', code: 'KeyC', altKey: true });
  assert.equal(await style(p, 'plain', 'overflow'), 'hidden');
  await p.run(() => { const a = window.__paperApp; a.camera.tx = -9000; a.applyCamera(); });
  await press(p, { key: '0', code: 'Digit0', metaKey: true });
  assert.ok(await p.run(() => window.__paperApp.camera.tx > -2000));
});

flow('Delete removes everything in a multi-selection', async (p) => {
  await p.run(() => {
    const app = window.__paperApp;
    app.scene.createArtboardAt(600, 80); app.scene.createArtboardAt(1000, 80);
    app.scene.select(null);
    app.tools.multiSelected = [...app.worldEl.querySelectorAll('.paper-artboard')].slice(-2);
  });
  await press(p, { key: 'Backspace', code: 'Backspace' });
  assert.equal(await p.run(() => document.querySelectorAll('.paper-artboard').length), 1);
});

flow('the link button is hidden where the page address is private to the app', async (p) => {
  assert.equal(await p.run(() => document.getElementById('btnCopyLink').offsetParent === null), true);
});

const centre = (p, id) => p.run((n) => { const r = document.querySelector(`[data-node-id="${n}"]`).getBoundingClientRect(); return [r.left + r.width / 2, r.bottom - 6]; }, id);

flow('a drag the system interrupts is still saved', async (p) => {
  await select(p, 'ab');
  const [x, y] = await centre(p, 'ab');
  await p.mouse('mousePressed', x, y);
  await p.mouse('mouseMoved', x + 30, y + 12);
  await sleep(700); // Starting a drag schedules its own save. Let that finish, so it can't cover for a missing one
  await p.mouse('mouseMoved', x + 70, y + 40);
  const left = await style(p, 'ab', 'left');
  assert.notEqual(left, '120px');
  await p.run(() => window.dispatchEvent(new PointerEvent('pointercancel')));
  await p.waitFor((l) => window.__host.disk.Alpha.includes(`left: ${l}`), left);
});

flow('tapping a resize handle without dragging adds no undo step', async (p) => {
  await select(p, 'ab');
  const depth = await undoDepth(p);
  const [x, y] = await p.run(() => { const r = document.querySelector('.sel-handle[data-handle="se"]').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
  await p.mouse('mousePressed', x, y);
  await p.mouse('mouseReleased', x, y);
  assert.equal(await undoDepth(p), depth);
  await p.mouse('mousePressed', x, y);
  await p.mouse('mouseMoved', x + 40, y + 40);
  await p.mouse('mouseReleased', x + 40, y + 40);
  assert.equal(await undoDepth(p), depth + 1);
});

flow('undo keeps the layer you were working on selected', async (p) => {
  await select(p, 'text');
  await enter(p, 'inpFontSize', '30');
  await p.run(() => { document.activeElement.blur(); window.__paperBridge.undo(); });
  assert.equal(await p.run(() => window.__paperApp.scene.selectedEl?.dataset.nodeId), 'text');
  assert.equal(await value(p, 'inpFontSize'), '20');
});

flow('undo gestures do nothing on Projects Home', async (p) => {
  await select(p, 'text');
  await enter(p, 'inpFontSize', '30');
  await sleep(700);
  await p.click('#btnGoHome');
  await p.waitFor(() => !document.getElementById('projectsHome').classList.contains('hidden'));
  const depth = await undoDepth(p);
  await p.run(() => window.__paperBridge.undo());
  assert.equal(await undoDepth(p), depth);
});

// ─── Code export ─────────────────────────────────────────────────────────────

const EXPORT_INNER = `
  <div data-node-id="x" data-label="X" style="position:relative;display:flex;flex-direction:column;align-items:center;justify-content:space-between;flex-wrap:wrap;width:240px;height:160px;padding:1px 2px 3px 4px;margin-top:7px;border-radius:4px 8px 12px 16px;border:2px solid rgb(0, 128, 0);background-color:rgba(255, 0, 0, 0.5);box-shadow:0 8px 24px rgba(0,0,0,0.1);opacity:0.5;overflow:hidden;mix-blend-mode:multiply;rotate:12deg;aspect-ratio:3/2">
    <h2 style="font-size:31px;font-weight:600;letter-spacing:1px;line-height:40px;color:rgb(1, 2, 3);text-align:center;text-transform:uppercase">Title</h2>
    <div style="display:grid;grid-template-columns:repeat(3, minmax(0, 1fr));background-image:linear-gradient(90deg, rgb(1, 2, 3), rgb(4, 5, 6))"><i style="position:absolute;left:5px;top:6px">a</i></div>
    <svg viewBox="0 0 10 10" width="24" height="24" fill="none"><defs><linearGradient id="g"><stop offset="0" stop-color="#ABCDEF"></stop></linearGradient></defs><path d="M0 0L10 10" stroke="#FE00FE" stroke-width="2" stroke-linecap="round"></path></svg>
  </div>`;

flow('Tailwind export keeps layout, type, borders, effects and SVG', async (p) => {
  const jsx = await code(p, 'tailwind', 'x');
  for (const part of [
    'w-[240px]', 'h-[160px]', 'items-center', 'justify-between', 'flex-wrap', 'pt-[1px]', 'pr-[2px]', 'pb-[3px]', 'pl-[4px]', 'mt-[7px]',
    'rounded-tl-[4px]', 'rounded-br-[12px]', 'border-[2px]', 'border-[#008000]', 'bg-[#FF000080]', 'opacity-[0.5]', 'overflow-hidden', 'mix-blend-multiply', '[box-shadow:', '[rotate:12deg]', '[aspect-ratio:',
    'text-[31px]', 'font-[600]', 'tracking-[1px]', 'leading-[40px]', 'text-[#010203]', 'text-center', 'uppercase',
    'grid-cols-[repeat(3,_minmax(0px,_1fr))]', 'bg-[linear-gradient(90deg,', 'absolute', 'left-[5px]', 'top-[6px]',
    'viewBox="0 0 10 10"', 'd="M0 0L10 10"', 'strokeWidth="2"', 'strokeLinecap="round"', '<linearGradient id="', 'stopColor="#ABCDEF"'
  ]) assert.ok(jsx.includes(part), `missing ${part} in\n${jsx}`);
  assert.doesNotMatch(jsx, /data-node-id|stroke-width/);
}, { inner: EXPORT_INNER });

flow('CSS and MCP output describe the same layer at any zoom', async (p) => {
  await p.run(() => { const a = window.__paperApp; a.camera.scale = 0.5; a.applyCamera(); });
  const css = await code(p, 'css', 'x');
  for (const part of ['width: 240px;', 'border: 2px solid #008000;', 'box-shadow:', 'padding: 1px 2px 3px 4px;', 'background-color: #FF000080;']) assert.ok(css.includes(part), `missing ${part} in\n${css}`);
  const mcp = JSON.parse(await code(p, 'mcp', 'x'));
  assert.deepEqual(mcp.rect, { width: 240, height: 160 });
  assert.equal(mcp.styles.width, '240px');
  await p.run(() => { document.querySelector('[data-node-id="x"]').style.justifyContent = 'flex-start'; });
  assert.match(await code(p, 'css', 'x'), /justify-content: flex-start;/);
}, { inner: EXPORT_INNER });

flow('selection colours include borders and SVG paint', async (p) => {
  const hexes = await p.run(async () => {
    const { extractSelectionColors } = await import('/src/codegen.js');
    return extractSelectionColors(document.querySelector('[data-node-id="x"]')).map((c) => c.hex);
  });
  for (const hex of ['#008000', '#FE00FE', '#010203']) assert.ok(hexes.includes(hex), `${hex} not in ${hexes}`);
}, { inner: EXPORT_INNER });
