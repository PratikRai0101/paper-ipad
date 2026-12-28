/** Saving, renaming, Projects Home, agent edits, shader steering and SVG pasting, driven in real Chrome. See support/browser.mjs. */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { launchBrowser, sleep } from './support/browser.mjs';

let browser;
before(async () => { browser = await launchBrowser(); });
after(() => browser?.close());

/** Runs a test on its own page and fails it on any uncaught page error */
function flow(name, options, fn) {
  test(name, { timeout: 60000 }, async () => {
    const page = await browser.open(options);
    try {
      await fn(page);
      assert.deepEqual(page.errors, []);
    } finally {
      await browser.closePage(page);
    }
  });
}

const artboard = (label, inner = '') => `<div class="paper-artboard" data-node-id="ab-${label}" data-label="${label}" style="left:120px;top:80px;width:380px;height:280px">${inner}</div>`;
const project = (name, label, extra = {}) => JSON.stringify({
  version: 1, name, theme: 'light', activePage: 'page1', pageMeta: [{ id: 'page1', title: 'Page 1' }], pages: { page1: artboard(label) }, tokens: [], ...extra
});

const folders = (p) => p.run(() => Object.keys(window.__host.disk).sort());
const stateOf = (p, name) => p.run((n) => window.__host.disk[n] ?? null, name);
const title = (p) => p.run(() => document.getElementById('docName').textContent);
const waitHome = (p) => p.waitFor(() => !document.getElementById('projectsHome').classList.contains('hidden'));
const waitEditor = (p) => p.waitFor(() => !document.getElementById('paperEditor').classList.contains('hidden') && !window.__paperApp._opening);
const waitSaved = (p, name, text) => p.waitFor((n, t) => Boolean(window.__host.disk[n]?.includes(t)), name, text);
const writeHtml = (p, id, name, html = '<p>hi</p>') => p.run((...a) => window.__paperBridge.mcpUpsertHtml(...a), id, name, html);
const typeTitle = async (p, text) => {
  await p.click('#docName');
  await p.run(() => getSelection().selectAllChildren(document.getElementById('docName')));
  await p.type(text);
};
const goHome = async (p) => { await p.click('#btnGoHome'); await waitHome(p); };
const openCard = async (p, name) => { await p.click(`[data-saved-project="${name}"] .project-meta`); await waitEditor(p); };
/** Longer than the 450 ms autosave debounce, for checking that something did not happen */
const settle = () => sleep(700);

// ─── Rename ──────────────────────────────────────────────────────────────────

flow('renaming then tapping Home keeps one project', { disk: { Alpha: project('Alpha', 'KEEP') }, launch: 'Alpha' }, async (p) => {
  await typeTitle(p, 'Beta');
  await goHome(p);
  await settle();
  assert.deepEqual(await folders(p), ['Beta']);
  assert.match(await stateOf(p, 'Beta'), /KEEP/);
  assert.equal(JSON.parse(await stateOf(p, 'Beta')).name, 'Beta');
});

flow('Home waits for a slow rename instead of saving under the old name', { disk: { Alpha: project('Alpha', 'KEEP') }, launch: 'Alpha' }, async (p) => {
  await p.run(() => { window.__host.holdRenames = true; });
  await typeTitle(p, 'Beta');
  await p.press('Enter');
  await writeHtml(p, 'late', 'EDIT-DURING-RENAME');
  await p.click('#btnGoHome');
  await settle();
  assert.deepEqual(await folders(p), ['Alpha']);
  assert.equal(await p.run(() => window.__host.log.filter((m) => m.type === 'saveProject').length), 0);
  await p.run(() => window.__host.release());
  await waitHome(p);
  assert.deepEqual(await folders(p), ['Beta']);
  assert.match(await stateOf(p, 'Beta'), /EDIT-DURING-RENAME/);
});

flow('renaming twice quickly ends on the last name with one project', { disk: { Alpha: project('Alpha', 'KEEP') }, launch: 'Alpha' }, async (p) => {
  await p.run(() => { window.__host.holdRenames = true; });
  await typeTitle(p, 'Beta');
  await p.press('Enter');
  await typeTitle(p, 'Gamma');
  await p.press('Enter');
  await p.run(() => window.__host.release());
  await waitSaved(p, 'Gamma', '"name":"Gamma"');
  await settle();
  assert.deepEqual(await folders(p), ['Gamma']);
  assert.equal(await title(p), 'Gamma');
});

flow('renaming onto another project is refused and leaves both intact', { disk: { Alpha: project('Alpha', 'MINE'), Beta: project('Beta', 'OTHER') }, launch: 'Alpha' }, async (p) => {
  await typeTitle(p, 'Beta');
  await goHome(p);
  assert.deepEqual(await folders(p), ['Alpha', 'Beta']);
  assert.match(await stateOf(p, 'Alpha'), /MINE/);
  assert.match(await stateOf(p, 'Beta'), /OTHER/);
  assert.equal(await title(p), 'Alpha');
});

flow('blank and dot-only titles revert, and Escape cancels', { disk: { Alpha: project('Alpha', 'KEEP') }, launch: 'Alpha' }, async (p) => {
  for (const [text, key] of [[' ', 'Enter'], ['..', 'Enter'], ['Changed', 'Escape']]) {
    await typeTitle(p, text);
    await p.press(key);
    assert.equal(await title(p), 'Alpha');
  }
  assert.equal(await p.run(() => window.__host.log.filter((m) => m.type === 'renameProject').length), 0);
});

flow('edits made while the title is focused are saved to the current project', { disk: { Alpha: project('Alpha', 'KEEP') }, launch: 'Alpha' }, async (p) => {
  await typeTitle(p, 'Half typed');
  await writeHtml(p, 'x', 'WHILE-TYPING');
  await waitSaved(p, 'Alpha', 'WHILE-TYPING');
  assert.deepEqual(await folders(p), ['Alpha']);
  assert.equal(await title(p), 'Half typed');
});

flow('a name with a slash survives rename and reopening', { disk: { Alpha: project('Alpha', 'KEEP') }, launch: 'Alpha' }, async (p) => {
  await typeTitle(p, 'Login / Signup');
  await goHome(p);
  await openCard(p, 'Login - Signup');
  assert.equal(await title(p), 'Login / Signup');
  assert.deepEqual(await folders(p), ['Login - Signup']);
});

flow('Share HTML commits a half-typed title first', { disk: { Alpha: project('Alpha', 'KEEP') }, launch: 'Alpha' }, async (p) => {
  await typeTitle(p, 'Beta');
  await p.run(() => document.getElementById('btnShareHtml').click());
  const shared = await p.waitFor(() => window.__host.log.find((m) => m.type === 'shareHTML')?.name);
  assert.equal(shared, 'Beta');
  assert.deepEqual(await folders(p), ['Beta']);
});

flow('web preview: rename then Home keeps the new name', { native: false }, async (p) => {
  await typeTitle(p, 'Beta');
  await goHome(p);
  assert.equal(await p.run(() => JSON.parse(localStorage.getItem('paperpad.lastProject')).name), 'Beta');
});

// ─── Opening, launching and deleting ─────────────────────────────────────────

flow('tapping Home before the project has loaded writes nothing', { disk: { Barley: project('Barley', 'REAL') }, launch: 'none' }, async (p) => {
  const before = await stateOf(p, 'Barley');
  await goHome(p);
  await settle();
  assert.equal(await stateOf(p, 'Barley'), before);
});

flow('an unreadable project at launch goes Home and the demo is never saved over it', { disk: { Barley: '{"broken' }, launch: 'Barley' }, async (p) => {
  await waitHome(p);
  await p.run(() => window.__paperApp.onSceneMutated());
  assert.match(await writeHtml(p, 'x', 'NOPE'), /No project is open/);
  await settle();
  assert.equal(await stateOf(p, 'Barley'), '{"broken');
});

flow('native reporting an unreadable file at launch is handled the same way', { disk: { Barley: 'raw' }, launch: 'none' }, async (p) => {
  await p.run(() => window.__paperBridge.openProjectFailed('Could not read Barley'));
  await waitHome(p);
  await p.run(() => window.__paperApp.onSceneMutated());
  await settle();
  assert.equal(await stateOf(p, 'Barley'), 'raw');
});

flow('opening an unreadable project keeps the current one and changes neither', { disk: { Alpha: project('Alpha', 'MINE'), Bad: '[]' }, launch: 'Alpha' }, async (p) => {
  await goHome(p);
  await p.click('[data-saved-project="Bad"] .project-meta');
  await p.waitFor(() => !window.__paperApp._opening && window.__host.log.some((m) => m.type === 'openProject'));
  assert.ok(await p.waitFor(() => {
    const toast = document.getElementById('paperToast');
    return toast.textContent.includes('Could not read "Bad"') && toast.checkVisibility({ opacityProperty: true });
  }), 'the reason must be visible on Home');
  await waitHome(p);
  assert.equal(await writeHtml(p, 'x', 'STILL-ALPHA'), true);
  await waitSaved(p, 'Alpha', 'STILL-ALPHA');
  assert.equal(await stateOf(p, 'Bad'), '[]');
});

flow('a folder copied in Files saves to itself, not to the original', { disk: { Alpha: project('Alpha', 'ORIGINAL'), 'Alpha 2': project('Alpha', 'COPY') }, launch: 'Alpha' }, async (p) => {
  const original = await stateOf(p, 'Alpha');
  await goHome(p);
  const afterHome = await stateOf(p, 'Alpha');
  assert.match(original, /ORIGINAL/);
  await openCard(p, 'Alpha 2');
  assert.equal(await title(p), 'Alpha 2');
  await writeHtml(p, 'x', 'EDIT-COPY');
  await waitSaved(p, 'Alpha 2', 'EDIT-COPY');
  assert.equal(await stateOf(p, 'Alpha'), afterHome);
});

flow('a deleted project is not brought back by later agent edits', { disk: { Alpha: project('Alpha', 'X'), 'A - B': project('A / B', 'Y') }, launch: 'A - B' }, async (p) => {
  assert.equal(await title(p), 'A / B');
  await writeHtml(p, 'x', 'UNSAVED');
  await goHome(p);
  const del = '[data-saved-project="A - B"] [data-del-project]';
  await p.click(del);
  await p.click(del);
  await p.waitFor(() => !('A - B' in window.__host.disk));
  assert.match(await writeHtml(p, 'y', 'GHOST'), /No project is open/);
  await p.run(() => window.__paperApp.onSceneMutated());
  await settle();
  assert.deepEqual(await folders(p), ['Alpha']);
});

flow('Connect MCP after deleting the open project starts a new file that saves', { disk: { Alpha: project('Alpha', 'X') }, launch: 'Alpha' }, async (p) => {
  await goHome(p);
  const del = '[data-saved-project="Alpha"] [data-del-project]';
  await p.click(del);
  await p.click(del);
  await p.waitFor(() => !('Alpha' in window.__host.disk));
  await p.click('#btnHomeMcp');
  await waitEditor(p);
  assert.equal(await writeHtml(p, 'x', 'KEPT'), true);
  await waitSaved(p, 'Untitled 1', 'KEPT');
  assert.deepEqual(await folders(p), ['Untitled 1']);
});

flow('double-tapping Home navigates once', { disk: { Alpha: project('Alpha', 'X') }, launch: 'Alpha' }, async (p) => {
  await p.run(() => { const b = document.getElementById('btnGoHome'); b.click(); b.click(); });
  await waitHome(p);
  await settle();
  assert.equal(await p.run(() => window.__host.log.filter((m) => m.type === 'captureThumbnailAndGoHome').length), 1);
});

flow('New File never reuses an existing name and saves pending edits first', { disk: { Alpha: project('Alpha', 'X'), 'Untitled 1': project('Untitled 1', 'KEEP') }, launch: 'Alpha' }, async (p) => {
  await goHome(p);
  await writeHtml(p, 'x', 'PENDING-ALPHA');
  await p.click('#btnNewFile');
  await waitEditor(p);
  assert.deepEqual(await folders(p), ['Alpha', 'Untitled 1', 'Untitled 2']);
  assert.match(await stateOf(p, 'Alpha'), /PENDING-ALPHA/);
  assert.match(await stateOf(p, 'Untitled 1'), /KEEP/);
  assert.doesNotMatch(await stateOf(p, 'Untitled 2'), /PENDING-ALPHA/);
});

// ─── Agent (MCP) edits ───────────────────────────────────────────────────────

flow('an agent edit made on Home is saved, even when the project is reopened at once', { disk: { Alpha: project('Alpha', 'X') }, launch: 'Alpha' }, async (p) => {
  await goHome(p);
  assert.equal(await writeHtml(p, 'one', 'FROM-HOME-1'), true);
  await waitSaved(p, 'Alpha', 'FROM-HOME-1');
  assert.equal(await writeHtml(p, 'two', 'FROM-HOME-2'), true);
  await openCard(p, 'Alpha');
  const world = await p.run(() => document.getElementById('canvasWorld').innerHTML);
  assert.match(world, /FROM-HOME-1/);
  assert.match(world, /FROM-HOME-2/);
});

flow('an agent edit made on Home is saved when another project is opened next', { disk: { Alpha: project('Alpha', 'X'), Beta: project('Beta', 'Y') }, launch: 'Alpha' }, async (p) => {
  await goHome(p);
  await writeHtml(p, 'one', 'FOR-ALPHA');
  await openCard(p, 'Beta');
  await settle();
  assert.match(await stateOf(p, 'Alpha'), /FOR-ALPHA/);
  assert.doesNotMatch(await stateOf(p, 'Beta'), /FOR-ALPHA/);
});

flow('agent writes report why nothing changed', { disk: { Alpha: project('Alpha', 'X') }, launch: 'none' }, async (p) => {
  assert.match(await writeHtml(p, 'x', 'EARLY'), /still loading/);
  await p.run(() => window.__paperBridge.enableAutoSave());
  await p.run(() => { window.__host.ignoreOpens = true; document.querySelector('[data-open-project="sunlight"]').click(); });
  assert.match(await writeHtml(p, 'x', 'MIDWAY'), /still opening/);
  assert.match(await p.run(() => window.__paperBridge.mcpUpdateStyles('ab-X', { color: 'red' })), /still opening/);
  assert.match(await p.run(() => window.__paperBridge.mcpApplyShader('ab-X', 'god-rays')), /still opening/);
  await p.run(() => window.__paperBridge.restoreProject(window.__host.disk.Alpha, 'Alpha'));
  assert.equal(await p.run(() => window.__paperBridge.mcpUpdateStyles('missing', { color: 'red' })), false);
  assert.equal(await p.run(() => window.__paperBridge.mcpUpdateStyles('ab-X', { color: 'red' })), true);
});

flow('leaving the app writes a pending edit immediately', { disk: { Alpha: project('Alpha', 'X') }, launch: 'Alpha' }, async (p) => {
  const saved = await p.run(() => {
    window.__paperBridge.mcpUpsertHtml('x', 'BEFORE-SUSPEND', '<p>x</p>');
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    return window.__host.disk.Alpha.includes('BEFORE-SUSPEND');
  });
  assert.equal(saved, true);
});

// ─── Shader Kit cards ────────────────────────────────────────────────────────

const kit = project('Shader Kit', 'MY-CUSTOM', {
  activePage: 'page1',
  pageMeta: [{ id: 'page1', title: 'Mine' }, { id: 'page2', title: 'Shaders' }],
  pages: {
    page1: artboard('MY-CUSTOM'),
    page2: artboard('KIT', '<div data-node-id="s1" data-shader="god-rays" data-shader-angle="10" data-shader-tilt="20" style="width:200px;height:120px"><canvas class="paper-gl-canvas"></canvas></div>')
  }
});

flow('a shader card opens the saved Shader Kit instead of replacing it', { disk: { Alpha: project('Alpha', 'X'), 'Shader Kit': kit }, launch: 'Alpha' }, async (p) => {
  await goHome(p);
  await p.click('[data-hnav="shaders"]');
  await p.click('[data-launch-shader="god-rays"]');
  await waitEditor(p);
  assert.equal(await p.run(() => window.__paperApp.scene.selectedEl?.dataset.nodeId), 's1');
  await settle();
  const saved = JSON.parse(await stateOf(p, 'Shader Kit'));
  assert.match(saved.pages.page1, /MY-CUSTOM/);
  assert.match(saved.pages.page2, /data-shader-angle="10"/);
  assert.deepEqual(saved.pageMeta.map((m) => m.title), ['Mine', 'Shaders']);
});

flow('a shader card creates the Shader Kit when there is none', { disk: { Alpha: project('Alpha', 'X') }, launch: 'Alpha' }, async (p) => {
  await goHome(p);
  await p.click('[data-hnav="shaders"]');
  await p.click('[data-launch-shader="god-rays"]');
  await waitEditor(p);
  await waitSaved(p, 'Shader Kit', 'god-rays');
  assert.equal(await p.run(() => window.__paperApp.scene.selectedEl?.dataset.shader), 'god-rays');
  assert.match(await stateOf(p, 'Alpha'), /data-label=\\"X\\"/);
});

// ─── Pencil steering ─────────────────────────────────────────────────────────

/** Hovers the Pencil over the first shader. `ends` is 'ended', or null to stay hovering. */
const steer = (p, { ends = 'ended', steps = 11, over = null } = {}) => p.run(async (end, count, endSelector) => {
  const app = window.__paperApp;
  app.tools.setTool('shader');
  const el = document.querySelector('#canvasWorld [data-shader]');
  const r = el.getBoundingClientRect();
  let x = r.left + r.width / 2;
  let y = r.top + r.height / 2;
  const { hover } = window.__paperBridge;
  const inst = app.shaderEngine.instances.get(el.querySelector('canvas'));
  hover(x, y, 0.4, 60, 10, 'began');
  for (let i = 1; i <= count; i += 1) {
    hover(x, y, 0.4, 60 - i * 3, 10 + i * 8, 'moved');
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  const shown = `${Math.round(inst.targetAngle)}/${Math.round(inst.targetTilt * 100)}`;
  if (endSelector) {
    const b = document.querySelector(endSelector).getBoundingClientRect();
    x = b.left + b.width / 2;
    y = b.top + b.height / 2;
  }
  if (end) hover(x, y, 0.4, 27, 98, end);
  return shown;
}, ends, steps, over);
const shaderNow = (p) => p.run(() => {
  const { dataset } = document.querySelector('#canvasWorld [data-shader]');
  return `${dataset.shaderAngle}/${dataset.shaderTilt}`;
});
const savedShader = async (p, name) => {
  const html = Object.values(JSON.parse(await stateOf(p, name)).pages).join('');
  return `${html.match(/data-shader-angle="(\d+)"/)[1]}/${html.match(/data-shader-tilt="(\d+)"/)[1]}`;
};
const undoSteps = (p) => p.run(() => window.__paperApp.scene.undoStack.length);

flow('steering saves exactly what is on screen, as one undo step', {}, async (p) => {
  const before = await shaderNow(p);
  const steps = await undoSteps(p);
  const shown = await steer(p);
  assert.notEqual(shown, before);
  assert.equal(await shaderNow(p), shown);
  assert.equal(await undoSteps(p), steps + 1);
  await p.waitFor(() => window.__host.disk.Barley);
  assert.equal(await savedShader(p, 'Barley'), shown);
  await p.run(() => window.__paperBridge.undo());
  assert.equal(await shaderNow(p), before);
  await p.run(() => window.__paperBridge.redo());
  assert.equal(await shaderNow(p), shown);
});

flow('a save in the middle of steering stores the live value', {}, async (p) => {
  const shown = await steer(p, { ends: null });
  await p.run(() => window.__paperApp.onSceneMutated());
  await p.waitFor(() => window.__host.disk.Barley);
  assert.equal(await savedShader(p, 'Barley'), shown);
});

flow('going Home in the middle of steering saves the live value', {}, async (p) => {
  const shown = await steer(p, { ends: null });
  await p.run(() => document.getElementById('btnGoHome').click());
  await waitHome(p);
  assert.equal(await savedShader(p, 'Barley'), shown);
});

flow('briefly passing over a shader on the way to Undo does not add a step', {}, async (p) => {
  const before = await shaderNow(p);
  const steps = await undoSteps(p);
  await steer(p, { steps: 3, over: '#btnUndo' });
  assert.equal(await shaderNow(p), before);
  assert.equal(await undoSteps(p), steps);
});

flow('undo and redo while still hovering behave and are not overwritten by the Pencil', {}, async (p) => {
  const before = await shaderNow(p);
  const shown = await steer(p, { ends: null });
  await p.run(() => window.__paperBridge.undo());
  assert.equal(await shaderNow(p), before);
  const hoverMore = () => p.run(() => {
    const r = document.querySelector('#canvasWorld [data-shader]').getBoundingClientRect();
    window.__paperBridge.hover(r.left + r.width / 2, r.top + r.height / 2, 0.4, 20, 200, 'moved');
  });
  await hoverMore();
  assert.equal(await shaderNow(p), before);
  await p.run(() => window.__paperBridge.redo());
  await hoverMore();
  assert.equal(await shaderNow(p), shown);
});

flow('dragging across a shader is undoable', {}, async (p) => {
  await p.run(() => window.__paperApp.tools.setTool('shader'));
  const before = await shaderNow(p);
  const steps = await undoSteps(p);
  const at = await p.run(() => {
    const r = document.querySelector('#canvasWorld [data-shader]').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await p.mouse('mousePressed', at.x, at.y);
  for (let i = 1; i <= 5; i += 1) await p.mouse('mouseMoved', at.x + i * 8, at.y + i * 4);
  await p.mouse('mouseReleased', at.x + 40, at.y + 20);
  assert.notEqual(await shaderNow(p), before);
  assert.equal(await undoSteps(p), steps + 1);
  await p.run(() => window.__paperBridge.undo());
  assert.equal(await shaderNow(p), before);
});

// ─── SVG ids ─────────────────────────────────────────────────────────────────

const svg = (color) => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="80" height="80" aria-labelledby="t"><title id="t">T</title><defs>
  <linearGradient id="a"><stop stop-color="${color}"/></linearGradient><linearGradient id="b c" xlink:href="#a"/>
  <clipPath id="clip"><rect width="40" height="40"/></clipPath><mask id="m"><rect width="80" height="80" fill="#fff"/></mask><path id="p" d="M0 0h9v9z"/></defs>
  <rect id="docName" width="80" height="80" fill="url(#a)" clip-path="url('#clip')" style="mask: url(&quot;#m&quot;)"/><use href="#p"/></svg>`;

/** Every SVG reference under the canvas, resolved the way the browser does it */
const references = (p) => p.run(() => {
  const world = document.getElementById('canvasWorld');
  const ids = [...world.querySelectorAll('svg [id], svg[id]')].map((el) => el.id);
  const refs = [];
  for (const el of world.querySelectorAll('[data-node-id^="svg"] *')) {
    for (const { name, value } of el.attributes) {
      const id = /href$/.test(name) ? value.match(/^#(.+)/)?.[1] : value.match(/url\(["']?#([^"')]+)/)?.[1] ?? (name === 'aria-labelledby' ? value : null);
      if (!id) continue;
      const target = document.getElementById(id);
      refs.push({ id, resolved: Boolean(target), sameSvg: target?.closest('svg') === el.closest('svg') });
    }
  }
  return { refs, unique: new Set(ids).size === ids.length };
});

flow('pasted SVGs keep gradients, clips, masks and <use>, even when ids repeat', {}, async (p) => {
  await writeHtml(p, 'svg-1', 'One', svg('red') + svg('blue'));
  await writeHtml(p, 'svg-2', 'Two', svg('green'));
  const check = async (count) => {
    const { refs, unique } = await references(p);
    assert.equal(refs.length, count);
    assert.ok(refs.every((r) => r.resolved && r.sameSvg), JSON.stringify(refs));
    assert.equal(unique, true);
  };
  await check(18);
  assert.equal(await title(p), 'Barley', 'a pasted id must not shadow the app\'s own elements');

  await p.run(() => {
    const { scene } = window.__paperApp;
    scene.select(document.querySelector('[data-node-id="svg-2"]'));
    scene.duplicateSelected();
  });
  const { refs, unique } = await references(p);
  assert.ok(refs.every((r) => r.resolved && r.sameSvg));
  assert.equal(unique, true, 'duplicating must not duplicate ids');
  await p.run(() => window.__paperBridge.undo());
  await check(18);
});

flow('HTML ids are still stripped, and HTML can clip to a pasted SVG', {}, async (p) => {
  const html = await p.run((raw) => window.__paperApp.scene.sanitizeHtml(raw),
    '<div id="docName" style="clip-path:url(#c)">x</div><svg><clipPath id="c"><rect/></clipPath></svg><svg onload="x()"><script>1</script><a href="javascript:x"/></svg>');
  assert.doesNotMatch(html, /docName|onload|<script|javascript:/);
  const id = html.match(/clipPath id="([^"]+)"/)[1];
  assert.notEqual(id, 'c');
  assert.ok(html.includes(`url(#${id})`));
});

// ─── Project files from elsewhere ────────────────────────────────────────────

const attack = (tag) => `<img src="x" onerror="(window.__ran ||= []).push('${tag}')"><script>window.__ran = ['script']</script><a href="javascript:0">a</a>`;
const ran = (p) => p.run(() => window.__ran ?? null);

flow('scripts inside a project file never run, on any page, in the theme panel or on Home', {
  disk: {
    Alpha: project('Alpha', 'KEEP'),
    Shared: project('Shared', 'S', {
      pageMeta: [{ id: 'page1', title: attack('title') }, { id: 'p2', title: 'Two' }],
      pages: { page1: artboard('ONE', attack('page1')), p2: artboard('TWO', attack('page2')) },
      tokens: ['group', 'name', 'value', 'type'].map((k) => ({ group: 'Color', name: 'n', value: '#123456', type: 'color', cssVar: `--tok-${k}`, [k]: `"'>${attack(k)}` }))
    })
  },
  launch: 'Alpha'
}, async (p) => {
  await goHome(p);
  await p.run((html) => window.__paperBridge.receiveProjectsList(JSON.stringify([{ name: 'Shared', updatedAt: 1, previewHtml: html }])), artboard('ONE', attack('home')));
  assert.equal(await p.run(() => document.querySelectorAll('.saved-live-world .paper-artboard').length > 0), true);
  await openCard(p, 'Shared');
  assert.equal(await p.run(() => document.querySelectorAll('#canvasWorld [data-node-id="ab-ONE"] img').length), 1);
  await p.run(() => window.__paperApp.switchPage('p2'));
  assert.equal(await p.run(() => document.querySelectorAll('#canvasWorld [data-node-id="ab-TWO"] img').length), 1);
  await settle();
  assert.equal(await ran(p), null);
  assert.doesNotMatch(await p.run(() => document.getElementById('canvasWorld').innerHTML), /onerror|<script|javascript:/);
});

flow('the app\'s own artboards, shaders, comments and photos reopen exactly as saved', {}, async (p) => {
  const diffs = await p.run(() => {
    const { scene } = window.__paperApp;
    const out = [];
    const check = (label) => { const html = scene.serialize(); if (scene.sanitizeSavedHtml(html) !== html) out.push(label); };
    check('workspace');
    scene.addCommentPin(10, 10, scene.selectedEl);
    scene.insertImageDataURL('data:image/jpeg;base64,/9j/4AAQSkZJRg==');
    ['plant-card', 'shader-tile', 'button-pill', 'flex-row'].forEach((kind) => scene.insertComponent(kind));
    check('inserted');
    scene.seedShaderKitPage();
    check('shader kit');
    return out;
  });
  assert.deepEqual(diffs, []);
});

const styled = '<style>#hero > b, .x #hero{color:rgb(1,2,3)} @media all{#hero{padding:7px;background:#abc}} .c{clip-path:url("#abc")}</style>'
  + '<div id="hero"><b>1</b></div><div id="hero"><b>2</b></div><div id="docName" class="c">3</div><svg><clipPath id="abc"><rect/></clipPath></svg>';

flow('style blocks in a saved project still apply after opening, editing and reopening', {
  disk: { Alpha: project('Alpha', 'KEEP'), Styled: project('Styled', 'S', { pages: { page1: artboard('S', styled) } }) }, launch: 'Alpha'
}, async (p) => {
  const look = () => p.run(() => {
    const ab = document.querySelector('#canvasWorld [data-node-id="ab-S"]');
    const clip = getComputedStyle(ab.querySelector('.c')).clipPath.match(/#([^")]+)/)?.[1];
    return {
      color: [...ab.querySelectorAll('b')].map((b) => getComputedStyle(b).color),
      padding: [...ab.querySelectorAll('b')].map((b) => getComputedStyle(b.parentElement).padding),
      background: getComputedStyle(ab.querySelector('b').parentElement).backgroundColor,
      clip: Boolean(clip) && ab.querySelector('clipPath').id === clip,
      shadowsApp: Boolean(ab.querySelector('#docName'))
    };
  });
  const expected = { color: Array(2).fill('rgb(1, 2, 3)'), padding: Array(2).fill('7px'), background: 'rgb(170, 187, 204)', clip: true, shadowsApp: false };
  await goHome(p);
  await openCard(p, 'Styled');
  assert.deepEqual(await look(), expected);
  await writeHtml(p, 'edit', 'EDITED');
  await waitSaved(p, 'Styled', 'EDITED');
  await goHome(p);
  await openCard(p, 'Styled');
  assert.deepEqual(await look(), expected);
  assert.equal(await title(p), 'Styled');
});

flow('scripts cannot hide in or behind a style block', {}, async (p) => {
  const bad = '<img src=x onerror="window.__ran=1">';
  const cases = [
    `<style>a{}</style>${bad}`, `<style><!--</style>${bad}-->`, `<svg><style>${bad}</style></svg>`, `<svg><style>&lt;/style>${bad}</style></svg>`,
    `<svg><style><![CDATA[</style>${bad}]]></style></svg>`, `<math><style>${bad}</style></math>`, `<svg></p><style><a title="</style>${bad}">`,
    `<math><mtext><table><mglyph><style><!--</style><img title="--&gt;${bad.replaceAll('"', '&quot;')}">`, `<svg><desc><style><a title="</style>${bad.replaceAll('"', '&quot;')}">`
  ];
  const left = await p.run((list) => list.filter((raw) => {
    const div = document.createElement('div');
    document.body.append(div);
    div.innerHTML = window.__paperApp.scene.sanitizeSavedHtml(raw) ?? '';
    return div.querySelector('[onerror],script');
  }), cases);
  await settle();
  assert.deepEqual(left, []);
  assert.equal(await ran(p), null);
  assert.doesNotMatch(await p.run((raw) => window.__paperApp.scene.sanitizeHtml(raw), `${styled}<svg><style>a{}</style></svg>`), /<style|hero/, 'agent and pasted HTML still loses style blocks');
});

flow('elements that parse differently once inserted are removed', {}, async (p) => {
  const html = await p.run((raw) => window.__paperApp.scene.sanitizeHtml(raw), ['noscript', 'noembed', 'noframes', 'xmp', 'template']
    .map((t) => `<${t}><p title="</${t}><img src=x onerror=alert(1)>">x</p></${t}>`).join('') + '<b>kept</b>');
  assert.doesNotMatch(html, /<(noscript|noembed|noframes|xmp|template)/);
  assert.match(html, /<b>kept<\/b>/);
});

// ─── Theme tokens ────────────────────────────────────────────────────────────

const brand = { group: 'Color', name: '--color-brand', cssVar: '--color-primary', value: '#FF0000', type: 'color' };
const primary = (p) => p.run(() => document.documentElement.style.getPropertyValue('--color-primary'));

flow('theme tokens stay with their project', { disk: { Alpha: project('Alpha', 'A', { tokens: [brand] }), Beta: project('Beta', 'B') }, launch: 'Alpha' }, async (p) => {
  assert.equal(await primary(p), '#FF0000');
  await goHome(p);
  await openCard(p, 'Beta');
  assert.equal(await primary(p), '#679EEE');
  assert.doesNotMatch(await p.run(() => document.getElementById('tokenGroups').textContent), /color-brand/);
  await writeHtml(p, 'x', 'EDIT');
  await waitSaved(p, 'Beta', 'EDIT');
  assert.doesNotMatch(await stateOf(p, 'Beta'), /color-brand/);
  await goHome(p);
  await openCard(p, 'Alpha');
  assert.equal(await primary(p), '#FF0000');
});

// ─── Agent calls that can't work ─────────────────────────────────────────────

flow('agent styles and shaders that would do nothing are refused, and valid ones apply', { disk: { Alpha: project('Alpha', 'A') }, launch: 'Alpha' }, async (p) => {
  const styles = (s) => p.run((v) => window.__paperBridge.mcpUpdateStyles('ab-A', v), s);
  const shader = (s) => p.run((v) => window.__paperBridge.mcpApplyShader('ab-A', v), s);
  const css = () => p.run(() => document.querySelector('[data-node-id="ab-A"]').getAttribute('style'));
  const before = await css();
  assert.match(await styles({ gap: 12, color: 'red' }), /gap: 12/);
  assert.match(await styles({ backgroundColour: 'red' }), /backgroundColour/);
  assert.match(await styles({ cssText: 'color:red' }), /cssText/);
  assert.match(await styles({ length: 3 }), /length/);
  assert.match(await styles({}), /No styles/);
  assert.match(await shader('nope'), /Unknown shader "nope".*god-rays/);
  assert.equal(await css(), before);
  assert.equal(await p.run(() => window.__paperApp.scene.undoStack.length), 0);

  assert.equal(await styles({ backgroundColor: 'rgb(1, 2, 3)', 'border-radius': '20px', '--gap': '4px', gap: 'var(--gap)', opacity: 0.5, webkitMaskImage: 'none', cssFloat: 'left' }), true);
  assert.match(await css(), /background-color: rgb\(1, 2, 3\); border-radius: 20px; --gap: 4px; gap: var\(--gap\); opacity: 0.5;.*float: left/);
  assert.equal(await styles({ opacity: '', cssFloat: null }), true);
  assert.doesNotMatch(await css(), /opacity|float/);
  assert.equal(await shader('god-rays'), true);
  assert.equal(await shader('none'), true);
});
