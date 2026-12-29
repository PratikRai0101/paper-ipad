/** The MCP tools on the live canvas, and the inspector, token, component, comment and export controls, driven in real Chrome. */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { launchBrowser, sleep } from './support/browser.mjs';
import { CANONICAL_TOOLS, LEGACY_TOOLS } from '../WebEngine/src/mcp-registry.js';

let browser;
before(async () => { browser = await launchBrowser(); });
after(() => browser?.close());

const BOARD = `<div class="paper-artboard" data-node-id="ab" data-label="Card" style="left:120px;top:80px;width:380px;height:420px"><div class="ab-label">Card</div>
  <div data-node-id="box" data-label="Box" style="width:200px;height:100px;background-color:rgb(255, 0, 0)"></div>
  <p data-node-id="text" data-label="Text" style="font-size:20px">Hello</p></div>`;
const projectJSON = (extra = {}) => JSON.stringify({
  version: 1, name: 'Alpha', theme: 'light', activePage: 'page1', tokens: [],
  pageMeta: [{ id: 'page1', title: 'Page 1' }, { id: 'page3', title: 'Page 3' }],
  pages: { page1: BOARD, page3: '<div class="paper-artboard" data-node-id="ab3" data-label="Third" style="left:0px;top:0px;width:200px;height:200px"></div>' },
  ...extra
});

function flow(name, fn, { extra = {}, ...options } = {}) {
  test(name, { timeout: 60000 }, async () => {
    const page = await browser.open({ disk: { Alpha: projectJSON(extra) }, launch: 'Alpha', ...options });
    try {
      await fn(page);
      assert.deepEqual(page.errors, []);
    } finally {
      await browser.closePage(page);
    }
  });
}

/** Calls a tool the way Swift does, with the arguments as a JSON string, and returns the raw MCP result */
const call = (p, name, args = {}, session = 's1') => p.run((s, n, a) => window.__paperBridge.mcpCallTool(s, n, a), session, name, JSON.stringify(args));
const textOf = (result) => result.content.map((c) => c.text ?? '').join('\n');
/** Expects success, and parses the answer when it is JSON */
const ok = async (p, name, args, session) => {
  const result = await call(p, name, args, session);
  assert.ok(!result.isError, `${name}: ${textOf(result)}`);
  try { return JSON.parse(result.content[0].text); } catch { return textOf(result); }
};
const fails = async (p, name, args, pattern) => {
  const result = await call(p, name, args);
  assert.equal(result.isError, true, `${name} should have failed`);
  assert.match(textOf(result), pattern);
};
const query = (p, selector, fn = (el) => el.outerHTML) => p.run(`(sel) => { const el = document.querySelector(sel); return el && (${fn})(el); }`, selector);
/** Draws markup in a new artboard on the page, and answers with its id */
const draw = async (p, jsx) => (await ok(p, 'write_jsx', { jsx, targetNodeId: 'page1', mode: 'insert-children' })).nodeId;
const restyle = (p, id, styles) => ok(p, 'update_styles', { updates: [{ nodeIds: [id], styles }] });
const node = (id) => `#canvasWorld [data-node-id="${id}"]`;
const style = (p, id, prop) => p.run((sel, k) => document.querySelector(sel)?.style.getPropertyValue(k) ?? null, node(id), prop);
const select = (p, id) => p.run((sel) => {
  document.activeElement?.blur();
  window.__paperApp.scene.select(document.querySelector(sel));
}, node(id));
const tap = (p, selector) => p.run((sel) => document.querySelector(sel).click(), selector);
const enter = (p, selector, v) => p.run((sel, val) => {
  const el = document.querySelector(sel);
  el.focus();
  el.value = val;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  el.blur();
}, selector, v);
const value = (p, selector) => query(p, selector, (el) => el.value);
const depth = (p) => p.run(() => window.__paperApp.scene.undoStack.length);
const undo = (p) => p.run(() => window.__paperApp.scene.undo());
const redo = (p) => p.run(() => window.__paperApp.scene.redo());
const saved = async (p) => {
  await p.waitFor(() => !window.__paperApp._saveTimer);
  return JSON.parse(await p.run(() => window.__host.disk.Alpha));
};
/** Saves, closes and opens the project again */
const reopen = async (p) => {
  const state = JSON.stringify(await saved(p));
  await p.run((json) => window.__paperBridge.restoreProject(json, 'Alpha'), state);
};

// ─── MCP: server and layers ──────────────────────────────────────────────────

flow('the server config lists every canonical tool and the legacy aliases', async (p) => {
  const config = await p.run(() => window.__paperBridge.mcpGetServerConfig());
  const names = config.tools.map((t) => t.name);
  assert.equal(CANONICAL_TOOLS.length, 49);
  assert.equal(LEGACY_TOOLS.length, 5);
  assert.deepEqual([...names].sort(), [...CANONICAL_TOOLS, ...LEGACY_TOOLS].map((t) => t.name).sort());
  assert.ok(config.instructions.length > 100);
  for (const tool of config.tools) {
    assert.ok(tool.title, tool.name);
    assert.equal(typeof tool.annotations.readOnlyHint, 'boolean', tool.name);
  }
  assert.equal(config.tools.find((t) => t.name === 'write_jsx').inputSchema.additionalProperties, false);
  assert.match(textOf(await call(p, 'get_guide', { topic: 'paper-mcp-instructions' })), /\w{4}/);
  await fails(p, 'no_such_tool', {}, /unknown/i);
  const bad = await p.run(() => window.__paperBridge.mcpCallTool('s1', 'get_basic_info', '{oops'));
  assert.equal(bad.isError, true);
  assert.match(await p.run(() => window.__paperBridge.mcpValidateTool('export', '{}')), /nodes/);
  assert.equal(await p.run(() => window.__paperBridge.mcpValidateTool('get_basic_info', '{}')), null);
});

flow('agents can read the canvas', async (p) => {
  const info = await ok(p, 'get_basic_info');
  assert.deepEqual(info.artboards.map((a) => a.nodeId), ['ab']);
  assert.equal(info.artboards[0].width, 380);
  const { nodes, notFound } = await ok(p, 'get_node_info', { nodeIds: ['text', 'box', 'gone'] });
  assert.deepEqual([nodes.map((n) => n.nodeId), nodes[0].text, notFound], [['text', 'box'], 'Hello', ['gone']]);
  const { parents } = await ok(p, 'get_children', { nodeIds: ['ab', 'ab3'] });
  assert.deepEqual(parents.map((parent) => parent.children.map((c) => c.nodeId)), [['box', 'text'], []]);
  const summary = await ok(p, 'get_tree_summary', { nodeIds: ['ab', 'gone'], depth: 1 });
  assert.deepEqual([summary.summaries[0].nodeId, summary.summaries[0].children.length, summary.notFound], ['ab', 2, ['gone']]);
  assert.deepEqual((await ok(p, 'find_nodes', { name: 'thi*' })).nodes.map((m) => [m.nodeId, m.pageId]), [['ab3', 'page3']]);
  assert.deepEqual((await ok(p, 'find_nodes', { name: '*', filters: [{ styleName: 'backgroundColor', styleValue: '#FF0000' }], nodeId: 'ab' })).nodes.map((m) => m.nodeId), ['box']);
  assert.deepEqual((await ok(p, 'find_nodes', { textValue: 'hel*', pageId: 'page1' })).nodes.map((m) => m.nodeId), ['text']);
  const styles = (await ok(p, 'get_computed_styles', { nodeIds: ['box', 'text'] })).nodes;
  assert.deepEqual([styles[0].styles.backgroundColor, styles[1].styles.fontSize], ['#FF0000', '20px']);
  await select(p, 'text');
  assert.equal((await ok(p, 'get_selection')).selection[0].nodeId, 'text');
  const fonts = await ok(p, 'get_font_family_info', { familyNames: ['Inter', 'SF Pro Text'] });
  assert.deepEqual(fonts.families.map((f) => f.familyName ?? f.family ?? f.name), ['Inter', 'SF Pro Text']);
  assert.equal((await ok(p, 'get_fill_image', { nodeId: 'box' })).image, null);
  assert.equal(await depth(p), 0, 'reading adds no undo steps');
});

flow('agents can create, restyle, rename, copy, move and delete layers, one undo step each', async (p) => {
  const { nodeId: id } = await ok(p, 'create_artboard', { name: 'Hero', styles: { width: '400px', height: '300px', backgroundColor: '#112233' } });
  assert.deepEqual(await query(p, node(id), (el) => [el.offsetWidth, el.offsetHeight, getComputedStyle(el).backgroundColor]), [400, 300, 'rgb(17, 34, 51)']);
  await ok(p, 'write_jsx', { targetNodeId: id, mode: 'insert-children', jsx: '<div style={{ padding: 8 }}><h1>Title</h1><p>Body &amp; more</p></div>' });
  assert.match(await query(p, node(id), (el) => el.textContent), /TitleBody & more/);
  assert.equal(await depth(p), 2);
  await ok(p, 'update_styles', { updates: [{ nodeIds: ['box', 'text'], styles: { borderRadius: 12 } }, { nodeIds: ['box'], styles: { backgroundColor: '#00FF00' } }] });
  assert.deepEqual([await style(p, 'box', 'border-radius'), await style(p, 'text', 'border-radius')], ['12px', '12px']);
  await fails(p, 'update_styles', { updates: [{ nodeIds: ['text'], styles: { opacity: 0.1 } }, { nodeIds: ['box'], styles: { color: 'nonsense!' } }] }, /not valid/i);
  assert.equal(await style(p, 'text', 'opacity'), '', 'a batch that fails halfway changes nothing');
  await ok(p, 'set_text_content', { updates: [{ nodeId: 'text', html: '<b>Hi</b>' }] });
  assert.equal(await query(p, node('text'), (el) => el.querySelector('b').textContent), 'Hi');
  await ok(p, 'rename_nodes', { updates: [{ nodeId: 'ab', name: 'Renamed' }] });
  assert.equal(await query(p, `${node('ab')} > .ab-label`, (el) => el.textContent), 'Renamed');
  const copy = await ok(p, 'duplicate_nodes', { nodes: [{ id: 'box' }, { id: 'text', parentId: id }] });
  assert.equal(copy.nodeIds.length, 2);
  assert.equal(await query(p, node('ab'), (el) => el.querySelectorAll('[data-label^="Box"]').length), 2);
  assert.equal(await query(p, node(copy.nodeIds[1]), (el) => el.parentElement.dataset.nodeId), id);
  await ok(p, 'move_nodes', { moves: [{ nodeId: 'text', parentId: id, index: 0 }, { nodeId: 'box', after: 'text' }] });
  assert.deepEqual((await ok(p, 'get_children', { nodeIds: [id] })).parents[0].children.slice(0, 2).map((c) => c.nodeId), ['text', 'box']);
  const steps = await depth(p);
  await fails(p, 'delete_nodes', { nodeIds: [copy.nodeIds[0], 'missing'] }, /not found/i);
  assert.equal(await depth(p), steps, 'a failed call adds no undo step');
  assert.ok(await query(p, node(copy.nodeIds[0])), 'a failed call changes nothing');
  await ok(p, 'delete_nodes', { nodeIds: copy.nodeIds });
  assert.equal(await query(p, node(copy.nodeIds[0])), null);
  await undo(p);
  assert.ok(await query(p, node(copy.nodeIds[0])));
  assert.match((await saved(p)).pages.page1, /Renamed/);
});

flow('write_jsx and write_html draw where they are told, without stray artboards', async (p) => {
  const boards = () => p.run(() => document.querySelectorAll('#canvasWorld > .paper-artboard').length);
  const swapped = await ok(p, 'write_jsx', { jsx: '<h2>Swapped</h2>', targetNodeId: 'text', mode: 'replace' });
  assert.equal(await query(p, node('text')), null);
  assert.equal(await query(p, node(swapped.nodeId), (el) => el.previousElementSibling.dataset.nodeId), 'box');
  await ok(p, 'write_html', { html: '<i>inside</i>', targetNodeId: 'box', mode: 'insert-children' });
  assert.equal(await query(p, node('box'), (el) => el.textContent), 'inside');
  assert.equal(await boards(), 1);
  const two = await ok(p, 'write_html', { html: '<p>One</p><p>Two</p>', targetNodeId: 'ab', mode: 'replace' });
  assert.equal(await boards(), 1);
  assert.deepEqual(await query(p, node(two.nodeId), (el) => [el.matches('.paper-artboard'), el.style.left, el.style.top, el.style.width, el.querySelectorAll('p').length]), [true, '120px', '80px', '380px', 2]);
  await undo(p);
  assert.ok(await query(p, node('ab')));
  await draw(p, '<p>New board</p>');
  assert.equal(await boards(), 2);
  await fails(p, 'write_jsx', { jsx: '<p>x</p>' }, /targetNodeId/);
  await fails(p, 'write_jsx', { jsx: '<p>x</p>', targetNodeId: 'gone', mode: 'replace' }, /not found/i);
});

flow('get_jsx, get_fill_image and get_screenshot show what is on the canvas', async (p) => {
  const inline = textOf(await call(p, 'get_jsx', { nodeId: 'ab', includeRootPositioning: true }));
  assert.match(inline, /style=\{\{[\s\S]*left/);
  assert.doesNotMatch(textOf(await call(p, 'get_jsx', { nodeId: 'ab' })).split('>')[0], /left:/);
  assert.match(textOf(await call(p, 'get_jsx', { nodeId: 'ab', styles: 'tailwind', expandInstances: true, includeRootPositioning: true })), /className=/);
  const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  await restyle(p, 'box', { backgroundImage: `url(data:image/png;base64,${pixel})` });
  assert.deepEqual((await call(p, 'get_fill_image', { nodeId: 'box' })).content[0], { type: 'image', data: pixel, mimeType: 'image/png' });
  const size = async (args) => JSON.parse((await call(p, 'get_screenshot', args)).content[0].text);
  const whole = await size({ nodeId: 'box', scale: 2 });
  assert.deepEqual([whole.width, whole.height], [400, 200]);
  const part = await size({ nodeId: 'box', region: { x: 150, y: 10, width: 100, height: 30 } });
  assert.deepEqual([part.width, part.height], [50, 30], 'a region stops at the edge of the node');
  await fails(p, 'get_screenshot', { nodeId: 'box', region: { x: 500, y: 0, width: 5, height: 5 } }, /outside/);
  await fails(p, 'get_screenshot', {}, /nodeId/);
});

flow('markup from an agent cannot run scripts', async (p) => {
  await call(p, 'write_html', { targetNodeId: 'page1', mode: 'insert-children', html: '<img src=x onerror="window.pwned=1"><script>window.pwned=1</script><a href="javascript:window.pwned=1">a</a><p class="comment-pin">ok</p>' });
  await call(p, 'write_jsx', { targetNodeId: 'page1', mode: 'insert-children', jsx: '<div onClick="window.pwned=1"><iframe srcDoc="<script>top.pwned=1</script>" />hey</div>' });
  await sleep(150);
  assert.equal(await p.run(() => window.pwned ?? null), null);
  assert.doesNotMatch(await query(p, '#canvasWorld', (el) => el.innerHTML), /onerror|javascript:|<iframe|<script|onclick/i);
  assert.equal(await query(p, '#canvasWorld .comment-pin'), null);
});

flow('edits are refused while no project is open', async (p) => {
  await p.run(() => { window.__paperApp._lastSavedDocName = null; });
  await fails(p, 'create_artboard', { name: 'Lost', styles: { width: '100px', height: '100px' } }, /No project is open/);
  assert.doesNotMatch(await query(p, '#canvasWorld', (el) => el.innerHTML), /Lost/);
});

flow('the legacy paper_* tools still work', async (p) => {
  assert.match(textOf(await call(p, 'paper_get_tree')), /"box"/);
  assert.match(textOf(await call(p, 'paper_get_selection')), /pencilHover/);
  await ok(p, 'paper_write_html', { id: 'legacy', name: 'Legacy', html: '<p>old way</p>' });
  assert.match(await query(p, node('legacy'), (el) => el.textContent), /old way/);
  await ok(p, 'paper_update_styles', { nodeId: 'box', styles: { opacity: '0.5' } });
  assert.equal(await style(p, 'box', 'opacity'), '0.5');
  await ok(p, 'paper_apply_shader', { nodeId: 'box', shader: 'voronoi', angle: 20, tilt: 30 });
  assert.equal(await query(p, node('box'), (el) => el.dataset.shader), 'voronoi');
});

// ─── MCP: pages, tokens, components, comments ────────────────────────────────

flow('agents can add and arrange pages, and edit one that is not on screen', async (p) => {
  const icon = CANONICAL_TOOLS.find((t) => t.name === 'create_page').inputSchema.properties.icon.enum[0];
  const { pageId: id } = await ok(p, 'create_page', { name: 'Ideas', icon });
  const { pages } = await ok(p, 'arrange_pages', { order: [id, { type: 'divider' }, 'page1', 'page3'] });
  const dividerId = pages[1].id;
  const list = () => p.run(() => [...document.getElementById('pagesList').children].map((el) => el.dataset.page || `-${el.textContent.trim()}`));
  assert.deepEqual(await list(), [id, '-Divider', 'page1', 'page3']);
  await restyle(p, 'ab3', { backgroundColor: 'rgb(1, 2, 3)' });
  assert.equal(await p.run(() => window.__paperApp.activePage), 'page1');
  await reopen(p);
  assert.deepEqual(await list(), [id, '-Divider', 'page1', 'page3']);
  await p.run(() => window.__paperApp.switchPage('page3'));
  assert.equal(await style(p, 'ab3', 'background-color'), 'rgb(1, 2, 3)');
  await fails(p, 'arrange_pages', { order: [], removeDividerIds: [dividerId] }, /missing page/);
  await fails(p, 'arrange_pages', { order: [id, 'page1', 'page3'] }, /missing divider/);
  await ok(p, 'arrange_pages', { order: [id, 'page1', 'page3'], removeDividerIds: [dividerId] });
  assert.deepEqual(await list(), [id, 'page1', 'page3']);
  await undo(p);
  assert.equal((await list()).length, 4);
});

flow('agents can create, change and remove tokens', async (p) => {
  await ok(p, 'create_tokens', { tokens: [{ name: '--brand', type: 'color', value: '#123456' }, { name: '--accent', type: 'color', value: 'var(--brand)' }] });
  assert.match(textOf(await call(p, 'get_tokens', { format: 'css' })), /--brand: #123456/);
  await restyle(p, 'box', { backgroundColor: 'var(--accent)' });
  await ok(p, 'set_tokens', { tokens: [{ name: '--brand', value: '#654321' }] });
  assert.equal(await query(p, node('box'), (el) => getComputedStyle(el).backgroundColor), 'rgb(101, 67, 33)');
  await fails(p, 'create_tokens', { tokens: [{ name: '--c-ink', type: 'color', value: 'red' }] }, /app itself/);
  await fails(p, 'create_tokens', { tokens: [{ name: '--wrong', type: 'color', value: '12px' }] }, /valid color/);
  await ok(p, 'set_tokens', { tokens: [{ name: '--accent', delete: true }] });
  assert.equal(await style(p, 'box', 'background-color'), 'rgb(101, 67, 33)');
  await undo(p);
  assert.match(await style(p, 'box', 'background-color'), /--accent/);
  assert.ok(await p.run(() => window.__paperApp.scene.tokens.some((t) => t.name === '--accent')));
});

const CARD = 'function Card({ title = "Untitled", big = false }) { return <div style={{ padding: 10, width: 180, background: "#ffffff" }}><h3>{title}</h3><slot name="footer"><p>none</p></slot></div>; }';

flow('components: instances take props, keep overrides, and can be reset', async (p) => {
  await ok(p, 'write_jsx_component', { jsx: CARD });
  assert.match(await ok(p, 'get_jsx_component', { componentId: 'card' }).then(JSON.stringify), /title/);
  const id = await draw(p, '<Card title="First" />');
  assert.match(await query(p, node(id), (el) => el.textContent), /First/);
  await ok(p, 'update_props', { updates: [{ nodeIds: [id], props: { title: 'Second' } }] });
  assert.match(await query(p, node(id), (el) => el.textContent), /Second/);
  await fails(p, 'update_props', { updates: [{ nodeIds: [id], props: { nope: 1 } }] }, /no "nope"/);
  const heading = await query(p, `${node(id)} h3`, (el) => el.dataset.nodeId);
  await restyle(p, heading, { color: 'rgb(9, 9, 9)' });
  await ok(p, 'update_props', { updates: [{ nodeIds: [id], props: { title: 'Third' } }] });
  assert.equal(await style(p, heading, 'color'), 'rgb(9, 9, 9)');
  assert.ok((await saved(p)).componentOverrides[id]);
  await ok(p, 'write_jsx', { jsx: '<em>Signed</em>', targetNodeId: id, mode: 'replace', slot: 'footer' });
  assert.match(await query(p, node(id), (el) => el.textContent), /ThirdSigned$/);
  assert.deepEqual((await ok(p, 'find_nodes', { componentId: 'card' })).nodes.map((n) => n.nodeId), [id]);
  await ok(p, 'reset_overrides', { nodeIds: [id] });
  assert.equal(await query(p, `${node(id)} h3`, (el) => el.style.color), '');
  assert.match(await query(p, node(id), (el) => el.textContent), /Third/);
  await ok(p, 'write_jsx_component', { jsx: CARD.replace('padding: 10', 'padding: 33') });
  assert.equal(await style(p, id, 'padding'), '33px', 'instances follow their component');
  assert.match(textOf(await call(p, 'get_jsx', { nodeId: id })), /<Card title="Third"/);
  assert.doesNotMatch(textOf(await call(p, 'get_jsx', { nodeId: id, expandInstances: true })), /<Card/);
  await ok(p, 'update_props', { updates: [{ nodeIds: [id], resetProps: ['title'] }] });
  assert.match(await query(p, node(id), (el) => el.textContent), /Untitled/);
  assert.match(textOf(await call(p, 'export_jsx', { nodeId: 'ab' })), /className=/);
  await reopen(p);
  assert.match(textOf(await call(p, 'export_jsx_component', { componentId: 'card' })), /title/);
});

flow('a prop that was passed survives a new default, even when it equalled the old one', async (p) => {
  const component = (title) => ({ jsx: `function Greeting({ title = "${title}" }) { return <div><h3>{title}</h3></div>; }` });
  await ok(p, 'write_jsx_component', component('Hi'));
  const explicit = await draw(p, '<Greeting title="Hi" />');
  const plain = await draw(p, '<Greeting />');
  const texts = async () => [await query(p, `${node(explicit)} h3`, (el) => el.textContent), await query(p, `${node(plain)} h3`, (el) => el.textContent)];
  await ok(p, 'write_jsx_component', component('Bye'));
  assert.deepEqual(await texts(), ['Hi', 'Bye']);
  await reopen(p);
  await ok(p, 'write_jsx_component', component('Hi'));
  await ok(p, 'write_jsx_component', component('Later'));
  assert.deepEqual(await texts(), ['Hi', 'Later']);
  await ok(p, 'reset_overrides', { nodeIds: [explicit] });
  assert.deepEqual(await texts(), ['Hi', 'Later']);
  assert.match(textOf(await call(p, 'get_jsx', { nodeId: explicit })), /<Greeting title="Hi"/);
  assert.doesNotMatch(textOf(await call(p, 'get_jsx', { nodeId: plain })), /title=|own-props/);
});

flow('set_component_link sets, saves, undoes and clears a link', async (p) => {
  await ok(p, 'write_jsx_component', { jsx: CARD });
  const link = async () => (await saved(p)).components.find((c) => c.name === 'Card').link ?? null;
  await ok(p, 'set_component_link', { componentId: 'card', link: { exportName: 'Card', filePath: 'src/Card.tsx' } });
  assert.deepEqual(await link(), { exportName: 'Card', filePath: 'src/Card.tsx' });
  await reopen(p);
  assert.deepEqual(await link(), { exportName: 'Card', filePath: 'src/Card.tsx' });
  await ok(p, 'set_component_link', { componentId: 'card', link: null });
  assert.equal(await link(), null);
  await undo(p);
  assert.deepEqual(await link(), { exportName: 'Card', filePath: 'src/Card.tsx' });
  await fails(p, 'set_component_link', { componentId: 'nope', link: null }, /not found/i);
});

flow('update_pages renames pages and sets or clears icons', async (p) => {
  const icon = CANONICAL_TOOLS.find((t) => t.name === 'create_page').inputSchema.properties.icon.enum[0];
  await ok(p, 'update_pages', { updates: [{ pageId: 'page1', name: 'Start', icon }, { pageId: 'page3', name: 'End' }] });
  assert.match(await query(p, '#pagesList', (el) => el.textContent), /Start[\s\S]*End/);
  await reopen(p);
  const meta = async (id) => (await saved(p)).pageMeta.find((m) => m.id === id);
  assert.deepEqual([(await meta('page1')).title, (await meta('page1')).icon], ['Start', icon]);
  await ok(p, 'update_pages', { updates: [{ pageId: 'page1', icon: null }] });
  assert.deepEqual([(await meta('page1')).title, (await meta('page1')).icon ?? null], ['Start', null]);
  await fails(p, 'update_pages', { updates: [{ pageId: 'page1', name: 'Kept' }, { pageId: 'missing', name: 'x' }] }, /missing/);
  assert.equal((await meta('page1')).title, 'Start');
  await fails(p, 'update_pages', { updates: [{ pageId: 'page3', divider: true }] }, /divider/);
  assert.ok(await query(p, node('ab')));
});

flow('the native side is told about every open panel and comment card', async (p) => {
  /** Whether the last rects sent to Swift include the one of `selector` */
  const covered = (selector) => p.run((sel) => {
    const r = document.querySelector(sel).getBoundingClientRect();
    const { rects } = window.__host.log.filter((m) => m.type === 'floatingRects').at(-1);
    return rects.some((q) => Math.abs(q.x - r.left) < 1 && Math.abs(q.y - r.top) < 1 && Math.abs(q.w - r.width) < 1 && Math.abs(q.h - r.height) < 1);
  }, selector);
  const sent = () => p.run(() => window.__host.log.filter((m) => m.type === 'floatingRects').length);
  const count = () => p.run(() => window.__host.log.filter((m) => m.type === 'floatingRects').at(-1).rects.length);
  await tap(p, '#btnRailCode');
  assert.equal(await covered('#codeDrawer'), true);
  const open = await count();
  await tap(p, '#btnCloseCode');
  assert.equal(await count(), open - 1);
  for (const id of ['btnHomeMcp', 'btnCloseTrace']) {
    const before = await sent();
    await tap(p, `#${id}`);
    assert.ok(await sent() > before, id);
  }
  await p.run(() => {
    const pin = window.__paperApp.scene.addCommentPin(10, 10, document.querySelector('[data-node-id="box"]'));
    pin.querySelector('textarea').value = 'Note';
    pin.querySelector('[data-save-comment]').click();
  });
  const closed = await count();
  await tap(p, '.comment-pin [data-toggle-comment]');
  assert.equal(await covered('.comment-card'), true);
  assert.equal(await count(), closed + 1);
  await tap(p, '.comment-pin [data-close-comment]');
  assert.equal(await count(), closed);
  await tap(p, '.comment-pin [data-toggle-comment]');
  await tap(p, '.comment-pin [data-del-comment]');
  assert.equal(await count(), closed - 1, 'neither the pin nor its card is left');
});

flow('agents see comment threads and can resolve them', async (p) => {
  await p.run(() => {
    const pin = window.__paperApp.scene.addCommentPin(10, 10, document.querySelector('[data-node-id="box"]'));
    pin.querySelector('textarea').value = 'Too red';
    pin.querySelector('[data-save-comment]').click();
  });
  const listed = await ok(p, 'list_comment_threads');
  const thread = (listed.threads ?? listed)[0];
  assert.equal(thread.nodeId, 'box');
  assert.match(textOf(await call(p, 'get_comment_thread', { commentThreadId: thread.id })), /Too red/);
  const authors = await ok(p, 'list_comment_thread_authors');
  assert.deepEqual((authors.authors ?? authors).map((a) => [a.displayName, a.threadCount, a.messageCount]), [['You', 1, 1]]);
  await ok(p, 'set_comment_thread_status', { commentThreadId: thread.id, status: 'resolved' });
  assert.equal(await query(p, '.comment-pin', (el) => el.classList.contains('resolved')), true);
  await undo(p);
  assert.equal(await query(p, '.comment-pin', (el) => el.classList.contains('resolved')), false);
});

flow('layers an agent works on are outlined until it finishes or disconnects', async (p) => {
  const marked = () => p.run(() => document.querySelectorAll('#canvasWorld .mcp-working').length);
  const made = await ok(p, 'create_artboard', { name: 'Busy', styles: { width: '100px', height: '100px' } });
  assert.ok(await marked() > 0);
  assert.doesNotMatch((await saved(p)).pages.page1, /mcp-working/);
  await ok(p, 'finish_working_on_nodes', { nodeIds: [made.nodeId ?? made.id] });
  assert.equal(await marked(), 0);
  await ok(p, 'create_artboard', { name: 'Busy again', styles: { width: '100px', height: '100px' } }, 's2');
  assert.ok(await marked() > 0);
  await p.run(() => window.__paperBridge.mcpRemoveSession('s2'));
  assert.equal(await marked(), 0);
});

flow('exports and node rects', async (p) => {
  const svg = await call(p, 'export', { nodes: { ab: [{ format: 'svg', scale: '1x' }] } });
  assert.match(textOf(svg), /<svg[\s\S]*Hello/);
  const webp = await call(p, 'export', { nodes: { box: [{ format: 'webp', scale: '1x' }] } });
  const image = webp.content.find((c) => c.type === 'image');
  assert.equal(image.mimeType, 'image/webp');
  assert.equal(Buffer.from(image.data, 'base64').toString('latin1', 8, 12), 'WEBP');
  await fails(p, 'export', { nodes: { ab: [{ format: 'gif', scale: '1x' }] } }, /gif/);
  await p.run(() => Object.assign(document.querySelector('[data-node-id="box"]').dataset, { export: '1', exportFormat: 'png', exportScale: '1x' }));
  const marked = JSON.parse((await call(p, 'export', { nodes: 'nodes-with-exports-only' })).content[0].text).files;
  assert.deepEqual(marked.map((f) => [f.nodeIds[0], f.format, f.width]), [['box', 'png', 200]]);
  const rect = await p.run(() => window.__paperBridge.mcpGetNodeRect('box'));
  const real = await query(p, node('box'), (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; });
  assert.deepEqual([rect.left, rect.top, rect.width, rect.height], real);
  assert.ok(Math.abs(rect.world.width - 200) < 0.1);
  assert.equal(await p.run(() => window.__paperBridge.mcpGetNodeRect('a"]b')), null);
});

// ─── Shaders ─────────────────────────────────────────────────────────────────

flow('all 32 shaders can be picked, set by props, and saved', async (p) => {
  await select(p, 'box');
  await tap(p, '#fillModeSeg [data-fmode="shader"]');
  const types = await p.run(() => [...document.querySelectorAll('#shaderTypeGrid button')].map((b) => b.dataset.stype));
  assert.equal(new Set(types).size, 32);
  for (const type of types) {
    await tap(p, `#shaderTypeGrid [data-stype="${type}"]`);
    const state = await p.run(() => {
      const el = document.querySelector('#canvasWorld [data-node-id="box"]');
      return [el.dataset.shader, window.__paperApp.shaderEngine.getProps(el.querySelector('canvas')).type, document.querySelector('#shaderTypeGrid .active').dataset.stype];
    });
    assert.deepEqual(state, [type, type, type]);
  }
  await ok(p, 'update_props', { updates: [{ nodeIds: ['box'], props: { type: 'Metaballs', speed: 2, tintHex: '#22C58B' } }] });
  assert.equal(await value(p, '#inpShaderSpeed'), '200');
  await reopen(p);
  const live = await p.run(() => window.__paperApp.shaderEngine.getProps(document.querySelector('[data-node-id="box"] canvas')));
  assert.equal(live.type, 'metaballs');
  assert.equal(live.speed, 2);
});

flow('Home shows a picture of every shader, and an older Shader Kit gains the missing ones', async (p) => {
  await p.click('#btnGoHome');
  await p.waitFor(() => !document.getElementById('projectsHome').classList.contains('hidden'));
  await p.click('[data-hnav="shaders"]');
  const loaded = await p.run(() => Promise.all([...document.querySelectorAll('#homeShadersGrid img')].map((img) => fetch(img.src).then((r) => r.ok))));
  assert.deepEqual(loaded, Array(32).fill(true));
  await p.click('[data-launch-shader="voronoi"]');
  await p.waitFor(() => window.__paperApp.scene.selectedEl?.dataset.shader === 'voronoi');
  assert.equal(await p.run(() => window.__paperApp.activePage), 'page2');
  assert.ok(await query(p, node('kit-added-voronoi')), 'the tile is added on the kit page');
  assert.doesNotMatch(await p.run(() => window.__paperApp.pageHtml('page1')), /voronoi/);
}, { disk: { Alpha: projectJSON(), 'Shader Kit': projectJSON({
  name: 'Shader Kit',
  pageMeta: [{ id: 'page1', title: 'Page 1' }, { id: 'page2', title: 'Shader Kit' }],
  pages: { page1: BOARD, page2: '<div class="paper-artboard" data-node-id="kit-god-rays" data-label="GodRays" style="left:0px;top:0px;width:300px;height:200px"><div data-node-id="kit-sh-god-rays" data-shader="god-rays" style="height:150px"></div></div>' }
}) } });

// ─── Inspector ───────────────────────────────────────────────────────────────

flow('each corner can have its own radius', async (p) => {
  await select(p, 'box');
  assert.equal(await query(p, '#cornerGrid', (el) => el.classList.contains('hidden')), true);
  await tap(p, '#btnCorners');
  await enter(p, '#inpRadTL', '4');
  await enter(p, '#inpRadBR', '20');
  assert.equal(await query(p, node('box'), (el) => getComputedStyle(el).borderRadius), '4px 0px 20px');
  assert.equal(await depth(p), 2);
  await select(p, 'text');
  assert.equal(await value(p, '#inpRadBR'), '0');
  await select(p, 'box');
  assert.equal(await value(p, '#inpRadBR'), '20');
  await undo(p);
  assert.equal(await value(p, '#inpRadBR'), '0');
});

flow('a shadow can be adjusted by hand', async (p) => {
  await select(p, 'box');
  assert.equal(await query(p, '#shadowCustom', (el) => el.classList.contains('hidden')), true);
  await tap(p, '#shadowPresetSeg [data-shadow="soft"]');
  assert.deepEqual([await value(p, '#inpShadowY'), await value(p, '#inpShadowBlur')], ['8', '24']);
  await enter(p, '#inpShadowX', '-3');
  await enter(p, '#inpShadowSpread', '5');
  await enter(p, '#inpShadowColor', '#ff0000');
  const shadow = await query(p, node('box'), (el) => getComputedStyle(el).boxShadow);
  assert.equal(shadow, 'rgba(255, 0, 0, 0.1) -3px 8px 24px 5px');
  assert.equal(await query(p, '#shadowPresetSeg .active', () => true), null);
  assert.equal(await depth(p), 4);
  await undo(p);
  assert.match(await query(p, node('box'), (el) => getComputedStyle(el).boxShadow), /rgba\(0, 0, 0, 0\.1\)/);
});

flow('fills can be stacked, recolored, removed and exported as code', async (p) => {
  await select(p, 'box');
  await tap(p, '#btnAddSolidFill');
  assert.equal(await query(p, '#fillModeSeg .active', (el) => el.dataset.fmode), 'solid');
  await tap(p, '#btnAddGradientFill');
  const rows = () => p.run(() => [...document.querySelectorAll('#fillStack .fill-kind')].map((el) => el.textContent));
  assert.deepEqual(await rows(), ['Linear', 'Solid']);
  await enter(p, '#fillStack [data-fill="1"] [data-fill-color="0"]', '#00ff00');
  assert.match(await style(p, 'box', 'background-image'), /linear-gradient\(rgba\(0, 255, 0, 0\.4\), rgba\(0, 255, 0, 0\.4\)\)$/);
  assert.equal(await style(p, 'box', 'background-color'), 'rgb(255, 0, 0)');
  assert.equal(await depth(p), 3);
  const code = await p.run(async () => (await import('/src/codegen.js')).serializeCode(document.querySelector('[data-node-id="box"]'), 'css'));
  assert.match(code, /background-image: linear-gradient\([\s\S]*linear-gradient\(/);
  assert.match(code, /background-color/);
  await tap(p, '#fillStack [data-fill-del="0"]');
  assert.deepEqual(await rows(), ['Solid']);
  await undo(p);
  assert.deepEqual(await rows(), ['Linear', 'Solid']);
  await reopen(p);
  await select(p, 'box');
  assert.deepEqual(await rows(), ['Linear', 'Solid']);
});

flow('theme tokens can be renamed, deleted and brought back', async (p) => {
  await restyle(p, 'box', { backgroundColor: 'var(--color-primary)' });
  await enter(p, '[data-tok-rename="--color-primary"]', '--brand');
  assert.equal(await value(p, '[data-tok-rename="--color-primary"]'), '--brand');
  await enter(p, '[data-tok-rename="--color-primary"]', '--color-teal');
  assert.equal(await value(p, '[data-tok-rename="--color-primary"]'), '--brand', 'names stay unique');
  const steps = await depth(p);
  await tap(p, '[data-tok-del="--color-primary"]');
  assert.equal(await query(p, '[data-tok-rename="--color-primary"]'), null);
  assert.equal(await query(p, node('box'), (el) => getComputedStyle(el).backgroundColor), 'rgb(103, 158, 238)');
  assert.equal(await depth(p), steps + 1);
  await undo(p);
  assert.equal(await value(p, '[data-tok-rename="--color-primary"]'), '--brand');
  assert.match(await style(p, 'box', 'background-color'), /--color-primary/);
  await redo(p);
  assert.equal(await query(p, '[data-tok-rename="--color-primary"]'), null);
  await p.run(() => { for (let b; (b = document.querySelector('[data-tok-del]'));) b.click(); });
  await reopen(p);
  assert.equal(await query(p, '#tokenCountLbl', (el) => el.textContent), '0 tokens');
});

// ─── Components, comments and export from the UI ─────────────────────────────

flow('a layer can become a component, and its instances can be edited and reset', async (p) => {
  await select(p, 'text');
  await tap(p, '#btnCreateComponent');
  const row = '#userCompList [data-insert-user-comp]';
  assert.match(await query(p, row, (el) => el.textContent), /Text/);
  assert.equal(await query(p, '#compCountLbl', (el) => el.textContent), '5 components');
  await tap(p, row);
  const id = await p.run(() => window.__paperApp.scene.selectedEl.dataset.nodeId);
  assert.notEqual(id, 'text');
  assert.equal(await query(p, '#btnResetOverrides', (el) => el.disabled), true);
  await enter(p, '#inpFontSize', '44');
  assert.equal(await query(p, '#btnResetOverrides', (el) => el.disabled), false);
  await tap(p, '#btnResetOverrides');
  assert.equal(await query(p, node(id), (el) => getComputedStyle(el).fontSize), '20px');
  await undo(p);
  assert.equal(await query(p, node(id), (el) => getComputedStyle(el).fontSize), '44px');
  while (await undo(p));
  assert.equal(await query(p, row), null, 'undo removes the component too');
});

flow('component props can be edited in the inspector', async (p) => {
  await ok(p, 'write_jsx_component', { jsx: CARD });
  const nodeId = await draw(p, '<Card title="One" />');
  await select(p, nodeId);
  await enter(p, '#instanceProps [data-inst-prop="title"]', 'Two');
  assert.match(await query(p, node(nodeId), (el) => el.textContent), /Two/);
  assert.equal(await p.run(() => window.__paperApp.scene.selectedEl.dataset.nodeId), nodeId);
  assert.equal(await query(p, '#instanceProps input[type="checkbox"]', (el) => el.checked), false);
});

flow('comments are threads with replies that can be resolved and reopened', async (p) => {
  const say = (text) => p.run((t) => {
    const pin = document.querySelector('.comment-pin') || window.__paperApp.scene.addCommentPin(40, 50, document.querySelector('[data-node-id="box"]'));
    pin.querySelector('textarea').value = t;
    pin.querySelector('[data-save-comment]').click();
  }, text);
  await say('First');
  await say('<img src=x onerror=alert(1)>');
  assert.equal(await query(p, '.comment-history', (el) => el.children.length), 2);
  assert.equal(await query(p, '.comment-history img'), null);
  await tap(p, '[data-thread-status]');
  assert.equal(await query(p, '[data-thread-status]', (el) => el.textContent), 'Resolved');
  const thread = (await saved(p)).commentThreads[0];
  assert.deepEqual([thread.status, thread.messages.length, thread.nodeId, thread.pageId], ['resolved', 2, 'box', 'page1']);
  await reopen(p);
  await tap(p, '[data-thread-status]');
  assert.equal(await query(p, '[data-thread-status]', (el) => el.textContent), 'Open');
  await tap(p, '[data-del-comment]');
  await sleep(20);
  assert.equal((await saved(p)).commentThreads, undefined);
});

flow('comments saved by an older version become threads', async (p) => {
  const state = await saved(p).catch(() => null);
  assert.ok(state);
  assert.equal(await p.run(() => window.__paperApp.document.listThreads().map((t) => t.messages.map((m) => m.text).join('|')).join()), 'Old note|✓ Applied: dark');
  assert.ok(await query(p, '.comment-pin [data-thread-status]'));
}, {
  extra: {
    pages: { page1: `${BOARD}<div class="comment-pin" data-comment-pin="1" data-target-node-id="box" style="left:5px;top:6px"><span class="comment-badge" data-toggle-comment="">1</span><div class="comment-card hidden"><div class="comment-history"><div class="comment-entry">Old note</div><div class="comment-entry mcp">✓ Applied: dark</div></div><textarea></textarea></div></div>` }
  }
});

flow('native exports send the right message', async (p) => {
  await select(p, 'box');
  await tap(p, '#btnExportPdf');
  await tap(p, '#btnExportSvg');
  await tap(p, '#btnExportJpg');
  await p.waitFor(() => window.__host.log.some((m) => m.type === 'shareSnapshot'));
  const log = await p.run(() => window.__host.log.filter((m) => /^(exportPDF|share)/.test(m.type)));
  assert.deepEqual(log.map((m) => m.type), ['exportPDF', 'shareFile', 'shareSnapshot']);
  assert.deepEqual([log[0].name, log[0].nodeIds], ['Card', ['ab']]);
  assert.equal(log[1].name, 'Card.svg');
  assert.match(Buffer.from(log[1].base64, 'base64').toString(), /<svg[\s\S]*Hello/);
  assert.equal(log[2].format, 'jpg');
});

flow('the web preview downloads images and prints one artboard per page', async (p) => {
  await p.run(() => {
    window.saves = [];
    HTMLAnchorElement.prototype.click = function click() { window.saves.push(this.download); };
  });
  await tap(p, '#btnSharePng');
  await tap(p, '#btnExportJpg');
  await tap(p, '#btnExportSvg');
  await p.waitFor(() => window.saves.length === 3);
  assert.deepEqual((await p.run(() => window.saves.map((n) => n.split('.').pop()))).sort(), ['jpg', 'png', 'svg']);
  await p.run(() => window.__paperApp.scene.select(null));
  await p.run(() => document.getElementById('btnExportPdf').click());
  const sheets = await p.run(() => document.getElementById('printFrame')?.contentDocument.querySelectorAll('section > svg').length ?? -1);
  assert.equal(sheets, await p.run(() => document.querySelectorAll('#canvasWorld > .paper-artboard').length));
}, { native: false });

flow('a copied link leads to the project, page and selected layer', async (p) => {
  await p.run(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { window.copied = text; } } }));
  await select(p, 'box');
  await tap(p, '#btnCopyLink');
  assert.equal(await p.run(() => window.copied), 'paper://open/Alpha?page=page1&node=box');
  await p.run(() => window.__paperApp.scene.select(null));
  await tap(p, '#btnCopyLink');
  assert.equal(await p.run(() => window.copied), 'paper://open/Alpha?page=page1');
});

const addBrand = (p) => ok(p, 'create_tokens', { tokens: [{ name: '--brand-primary', type: 'color', value: '#ff0000' }] });

flow('sharing a project as HTML sends its tokens as CSS', async (p) => {
  await addBrand(p);
  await p.run(() => document.getElementById('btnShareHtml').click());
  await p.waitFor(() => window.__host.log.some((m) => m.type === 'shareHTML'));
  const sent = await p.run(() => window.__host.log.find((m) => m.type === 'shareHTML'));
  assert.match(sent.tokensCSS, /:root[\s\S]*--brand-primary: #ff0000;/i);
  assert.match(sent.plainHTML, /Hello/);
});

flow('the HTML file the web preview downloads stands on its own, tokens included', async (p) => {
  await addBrand(p);
  await p.run(() => {
    HTMLAnchorElement.prototype.click = () => {};
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob) => { window.shared = blob; return create(blob); };
  });
  await p.run(() => document.getElementById('btnShareHtml').click());
  await p.waitFor(() => window.shared);
  const html = await p.run(() => window.shared.text());
  assert.match(html, /<style id="paper-tokens">[^<]*--brand-primary: #ff0000;/i);
  assert.match(html, /<article class="paper-artboard"/);
}, { native: false });

flow('Paper Desktop result shapes are complete', async (p) => {
  const basic = await ok(p, 'get_basic_info');
  assert.equal(basic.fileName, 'Alpha');
  assert.equal(basic.pageId, 'page1');
  assert.equal(basic.pageName, 'Page 1');
  assert.equal(basic.rootNodeId, 'page1');
  assert.equal(basic.url, 'paper://open/Alpha?page=page1');
  assert.equal(basic.artboardCount, 1);
  assert.ok(basic.nodeCount >= 3);
  assert.equal(basic.artboards[0].id, 'ab');
  assert.equal(basic.artboards[0].childCount, 2);
  assert.deepEqual(basic.pages.map((item) => [item.type, item.id, item.isActive ?? null]), [
    ['page', 'page1', true], ['page', 'page3', false]
  ]);
  assert.ok(Array.isArray(basic.tokens.items));

  const { nodes, notFound } = await ok(p, 'get_node_info', { nodeIds: ['box', 'text', 'missing'] });
  assert.deepEqual(notFound, ['missing']);
  assert.equal(nodes[0].id, 'box');
  assert.equal(nodes[0].component, 'Frame');
  assert.equal(nodes[0].artboardId, 'ab');
  assert.equal(typeof nodes[0].worldX, 'number');
  assert.equal(nodes[1].id, 'text');
  assert.equal(nodes[1].component, 'Text');
  assert.equal(nodes[1].textContent, 'Hello');

  const found = await ok(p, 'find_nodes', { name: 'Box', filters: [{ styleName: 'backgroundColor', styleValue: '#FF0000' }] });
  assert.equal(found.count, 1);
  assert.equal(found.total, 1);
  assert.equal(found.nodes[0].id, 'box');
  assert.deepEqual(found.nodes[0].matched, [{ styleName: 'backgroundColor', styleValue: '#FF0000' }]);
  assert.match(found.nodes[0].location, /Page 1/);
  assert.equal(found.nodes[0].artboardId, 'ab');
  assert.equal((await ok(p, 'find_nodes', { name: 'Box' })).nodes[0].matched.length, 0);

  const summary = await ok(p, 'get_tree_summary', { nodeIds: ['ab', 'page1'], depth: 1 });
  assert.match(summary.summaries[0].summary, /Frame(?: <div>)? "Card" \(ab\)/);
  assert.match(summary.summaries[0].summary, /Box/);
  assert.match(summary.summaries[1].summary, /Page 1/);

  const computed = await ok(p, 'get_computed_styles', { nodeIds: ['box', 'text', 'gone'] });
  assert.equal(computed.styles.box.backgroundColor, '#FF0000');
  assert.equal(computed.styles.gone, null);

  await select(p, 'text');
  const selection = await ok(p, 'get_selection');
  assert.equal(selection.selectedNodes[0].id, 'text');
  assert.equal(selection.count, 1);

  const addedTokens = await ok(p, 'create_tokens', { tokens: [{ name: '--color-primary', type: 'color', value: '#ff0000' }, { name: '--color-test', type: 'color', value: '#00ff00' }] });
  assert.deepEqual(addedTokens.tokens.map((token) => token.result), ['error', 'created']);
  const tokens = await ok(p, 'get_tokens');
  assert.ok(tokens.tokens.some((token) => token.name === '--color-test'));

  const exported = await call(p, 'export', { nodes: { ab: [{ format: 'svg', scale: '1x' }] } });
  const exportSummary = JSON.parse(exported.content[0].text);
  assert.equal(exportSummary.exports[0].nodeId, 'ab');
  assert.equal(exportSummary.exports[0].filePath, exportSummary.files[0].fileName);

  const fonts = await ok(p, 'get_font_family_info', { familyNames: ['Inter', 'Totally Missing Font 123'] });
  assert.equal(fonts.offline, true);
  assert.deepEqual(fonts.googleFonts, []);
  assert.match(fonts.errors.join(' '), /not available/i);
});

flow('comment results match Paper Desktop', async (p) => {
  await p.run(() => {
    const pin = window.__paperApp.scene.addCommentPin(10, 10, document.querySelector('[data-node-id="box"]'));
    pin.querySelector('textarea').value = 'Please adjust spacing on this card';
    pin.querySelector('[data-save-comment]').click();
  });
  const listed = await ok(p, 'list_comment_threads');
  assert.equal(listed.count, 1);
  assert.equal(listed.offset, 0);
  const thread = listed.commentThreads[0];
  assert.ok(thread.commentThreadId);
  assert.equal(thread.pageName, 'Page 1');
  assert.equal(thread.nodeId, 'box');
  assert.equal(thread.node.id, 'box');
  assert.equal(thread.replyCount, 0);
  assert.equal(thread.authorDisplayName, 'You');
  assert.equal(thread.firstMessagePreview.authorDisplayName, 'You');
  assert.match(thread.firstMessagePreview.text, /Please adjust spacing/);
  const detail = await ok(p, 'get_comment_thread', { commentThreadId: thread.commentThreadId });
  assert.equal(detail.commentThreadId, thread.commentThreadId);
  assert.equal(detail.messageCount, 1);
  assert.equal(detail.messages[0].messageId, thread.firstMessagePreview.messageId);
  assert.equal(detail.messages[0].authorDisplayName, 'You');
  const authors = await ok(p, 'list_comment_thread_authors');
  assert.equal(authors.count, 1);
  assert.equal(authors.authors[0].threadsStarted, 1);
  assert.ok(authors.authors[0].lastActivityAt);
  const changed = await ok(p, 'set_comment_thread_status', { commentThreadId: thread.commentThreadId, status: 'resolved' });
  assert.deepEqual([changed.commentThreadId, changed.status], [thread.commentThreadId, 'resolved']);
});

flow('deep links open a project page and select its layer', async (p) => {
  const result = await p.run(() => window.__paperBridge.openDeepLink('page3', 'ab3'));
  assert.deepEqual([result.page, result.selected], ['page3', 'ab3']);
  assert.equal(await p.run(() => window.__paperApp.scene.selectedEl?.dataset.nodeId), 'ab3');
  assert.equal(await p.run(() => document.getElementById('paperEditor').classList.contains('hidden')), false);
});

flow('all 31 shaders render visibly distinct images through the bounded context pool', async (p) => {
  const report = await p.run(async () => {
    const mod = await import('/src/shaders/gl-engine.js');
    const engine = new mod.PaperShaderEngine();
    const ids = mod.SHADER_TYPES;
    const size = 64, entries = [];
    for (const id of ids) {
      const canvas = document.createElement('canvas');
      canvas.style.width = `${size}px`; canvas.style.height = `${size}px`;
      document.body.appendChild(canvas);
      entries.push({ id, canvas, entry: mod.SHADER_CATALOG.find((item) => item.id === id) });
    }
    for (const { id, canvas, entry } of entries) {
      const inst = engine.register(canvas, { ...entry.defaults, type: id });
      if (!inst) return { error: `register failed for ${id}` };
      inst.cssW = inst.cssH = size; inst.isVisible = true; inst.lastFrameMs = performance.now(); inst.phaseSec = 2;
      inst.angle = entry.defaults.angle; inst.targetAngle = inst.angle;
      inst.tilt = entry.defaults.tilt; inst.targetTilt = inst.tilt; inst.speed = 0;
    }
    engine.renderAll(performance.now());
    const stats = { own: 0, shared: 0, missingGl: 0, frames: {}, minStd: 1e9, minStdId: '' };
    for (const { id, canvas } of entries) {
      const inst = engine.instances.get(canvas);
      if (!inst.gl) { stats.missingGl += 1; continue; }
      if (inst.shared) stats.shared += 1; else stats.own += 1;
      const w = canvas.width, h = canvas.height, rgba = new Uint8Array(w * h * 4);
      if (inst.shared) {
        const pixels = canvas.getContext('2d').getImageData(0, 0, w, h).data;
        rgba.set(pixels);
      } else {
        inst.gl.readPixels(0, 0, w, h, inst.gl.RGBA, inst.gl.UNSIGNED_BYTE, rgba);
      }
      const N = 16, grid = [];
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        let r = 0, g = 0, b = 0, n = 0;
        const x0 = Math.floor(x * w / N), x1 = Math.floor((x + 1) * w / N);
        const y0 = Math.floor(y * h / N), y1 = Math.floor((y + 1) * h / N);
        for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
          const sy = inst.shared ? yy : (h - 1 - yy);
          const i = (sy * w + xx) * 4; r += rgba[i]; g += rgba[i + 1]; b += rgba[i + 2]; n++;
        }
        grid.push([r / n, g / n, b / n]);
      }
      const lum = grid.map((c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]);
      const mean = lum.reduce((a, b) => a + b, 0) / lum.length;
      const std = Math.sqrt(lum.reduce((a, b) => a + (b - mean) ** 2, 0) / lum.length) / 255;
      if (std < stats.minStd) { stats.minStd = std; stats.minStdId = id; }
      stats.frames[id] = grid;
    }
    let minDiff = 1e9, closest = '';
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      const a = stats.frames[ids[i]], b = stats.frames[ids[j]];
      if (!a || !b) continue;
      let d = 0;
      for (let k = 0; k < a.length; k++) for (let c = 0; c < 3; c++) d += Math.abs(a[k][c] - b[k][c]);
      d /= a.length * 3 * 255;
      if (d < minDiff) { minDiff = d; closest = `${ids[i]} vs ${ids[j]}`; }
    }
    for (const { canvas } of entries) { engine.unregister(canvas); canvas.remove(); }
    return {
      count: ids.length, own: stats.own, shared: stats.shared, missingGl: stats.missingGl,
      minStd: stats.minStd, minStdId: stats.minStdId, minDiff, closest
    };
  });
  assert.equal(report.error, undefined, report.error);
  assert.equal(report.count, 32);
  assert.equal(report.missingGl, 0);
  assert.ok(report.own <= 4, `expected bounded own WebGL contexts, got ${report.own}`);
  assert.ok(report.shared >= 28, `expected shared contexts for the rest, got ${report.shared}`);
  assert.ok(report.minStd >= 0.015, `${report.minStdId} is too flat (${report.minStd})`);
  assert.ok(report.minDiff >= 0.08, `${report.closest} look too similar (${report.minDiff})`);
});

flow('the app stays in light mode and never restores a saved project dark theme', async (p) => {
  assert.equal(await p.run(() => document.body.dataset.theme), 'light');
  assert.equal(await p.run(() => getComputedStyle(document.getElementById('canvasStage')).backgroundColor), 'rgb(238, 238, 238)');
  assert.equal(await p.run(() => Boolean(document.getElementById('btnTheme') || document.getElementById('btnHomeTheme'))), false);
  assert.equal(await p.run(() => document.getElementById('inpPageBgHex').value.toUpperCase()), 'EEEEEE');
  await p.run(() => window.__paperApp.onSceneMutated());
  await p.waitFor(() => !window.__paperApp._saveTimer);
  const saved = JSON.parse(await p.run(() => window.__host.disk.Alpha));
  assert.equal(saved.theme, undefined, 'theme is not stored with the project');
}, { extra: { theme: 'dark' } });

flow('export arguments are validated before export runs and native tools validate through the bridge', async (p) => {
  const config = await p.run(() => window.__paperBridge.mcpGetServerConfig());
  const archive = config.tools.find((t) => t.name === 'archive_resources');
  assert.equal(archive.annotations.destructiveHint, true);
  assert.equal(archive.annotations.readOnlyHint, false);

  const validate = (name, args) => p.run((n, a) => window.__paperBridge.mcpValidateTool(n, typeof a === 'string' ? a : JSON.stringify(a)), name, args);
  const valid = [
    ['list_resources', {}], ['create_folder', { name: 'Icons' }], ['create_file', { name: 'File' }],
    ['rename_resource', { resourceId: 'r', name: 'New' }], ['move_resources', { resourceIds: ['r'], parentId: null }],
    ['archive_resources', { resourceIds: ['r'] }], ['unarchive_resources', { resourceIds: ['r'] }],
    ['open_file', { fileId: 'f' }], ['get_screenshot', { nodeId: 'box' }],
    ['export_combined_pdf', { nodeIds: ['ab'] }], ['export', { nodes: { ab: [{ format: 'png', scale: '1x' }] } }]
  ];
  for (const [name, args] of valid) assert.equal(await validate(name, args), null, name);
  const invalid = [
    ['list_resources', { limit: 0 }], ['create_folder', { name: 3 }], ['create_file', { cloneFileId: 4 }],
    ['rename_resource', { resourceId: 'r' }], ['move_resources', {}], ['archive_resources', { resourceIds: [] }],
    ['unarchive_resources', {}], ['open_file', {}], ['get_screenshot', {}],
    ['export_combined_pdf', { nodeIds: [] }], ['export', { nodes: { ab: [{ format: 'gif', scale: '1x' }] } }]
  ];
  for (const [name, args] of invalid) {
    const problem = await validate(name, args);
    assert.equal(typeof problem, 'string', name);
    assert.ok(problem.length > 5, name);
  }
  assert.equal(await validate('get_screenshot', '{oops'), 'Arguments are not valid JSON.');
  assert.equal(await validate('get_screenshot', []), 'Arguments must be a JSON object.');

  const badExport = await call(p, 'export', { nodes: { ab: [{ format: 'gif', scale: '1x' }] } });
  assert.equal(badExport.isError, true);
  assert.match(textOf(badExport), /format|gif|one of/i);
  assert.equal(badExport.content.some((part) => part.type === 'image'), false);
});

flow('paper:components imports draw registered components without leaking import text', async (p) => {
  await ok(p, 'write_jsx_component', { jsx: 'function PriceTag({ label = "Hi" }) { return <span className="price">{label}</span>; }' });
  const made = await ok(p, 'write_jsx', {
    targetNodeId: 'page1', mode: 'insert-children',
    jsx: 'import Tag from \'paper:components/price-tag\'\nimport Alias from "paper:components/price-tag";\n<div data-label="Imports"><Tag label="One" /><Alias label="Two" /></div>'
  });
  const root = node(made.nodeId);
  assert.equal(await query(p, root, (el) => el.querySelectorAll('[data-component-ref="price-tag"]').length), 2);
  assert.doesNotMatch(await query(p, root, (el) => el.textContent), /import|paper:components/);
  assert.match(await query(p, root, (el) => el.textContent), /One/);
  assert.match(await query(p, `${root} [data-component-ref="price-tag"]`, (el) => el.textContent), /One/);
});

flow('replacing an artboard preserves 0,0 and geometry while explicit replacement styles win', async (p) => {
  await restyle(p, 'ab', { left: '0px', top: '0px', width: '380px', height: '420px', backgroundColor: 'rgb(17, 34, 51)' });
  const single = await ok(p, 'write_jsx', { targetNodeId: 'ab', mode: 'replace', jsx: '<section><p>Replaced</p></section>' });
  assert.deepEqual(
    await p.run((id) => { const el = document.querySelector(`[data-node-id="${id}"]`); return [el.matches('.paper-artboard'), el.style.left, el.style.top, el.style.width, el.style.height, el.style.backgroundColor]; }, single.nodeId),
    [true, '0px', '0px', '380px', '420px', 'rgb(17, 34, 51)']
  );
  await undo(p);
  const explicit = await ok(p, 'write_jsx', { targetNodeId: 'ab', mode: 'replace', jsx: '<section style={{ width: 200, backgroundColor: "rgb(255, 0, 0)" }}><p>Explicit</p></section>' });
  assert.deepEqual(
    await p.run((id) => { const el = document.querySelector(`[data-node-id="${id}"]`); return [el.style.left, el.style.top, el.style.width, el.style.height, el.style.backgroundColor]; }, explicit.nodeId),
    ['0px', '0px', '200px', '420px', 'rgb(255, 0, 0)']
  );
  await undo(p);
  const multi = await ok(p, 'write_html', { targetNodeId: 'ab', mode: 'replace', html: '<p>One</p><p>Two</p>' });
  assert.deepEqual(
    await p.run((id) => { const el = document.querySelector(`[data-node-id="${id}"]`); return [el.matches('.paper-artboard'), el.style.left, el.style.top, el.style.width, el.style.height, el.style.backgroundColor, el.querySelectorAll('p').length]; }, multi.nodeId),
    [true, '0px', '0px', '380px', '420px', 'rgb(17, 34, 51)', 2]
  );
});

flow('get_jsx strips root placement for any root and Tailwind keeps it when asked', async (p) => {
  await restyle(p, 'text', { position: 'absolute', left: '10px', top: '20px' });
  const head = async (args) => textOf(await call(p, 'get_jsx', args)).split('\n')[0];
  const inline = await head({ nodeId: 'text' });
  assert.doesNotMatch(inline, /position|left|top/);
  const inlineRoot = await head({ nodeId: 'text', includeRootPositioning: true });
  assert.match(inlineRoot, /position:\s*"absolute"/);
  assert.match(inlineRoot, /left:\s*"10px"/);
  assert.match(inlineRoot, /top:\s*"20px"/);
  const tw = await head({ nodeId: 'text', styles: 'tailwind' });
  assert.match(tw, /className="[^"]*\brelative\b/);
  assert.doesNotMatch(tw, /absolute|left-\[10px\]|top-\[20px\]/);
  const twRoot = await head({ nodeId: 'text', styles: 'tailwind', includeRootPositioning: true });
  assert.match(twRoot, /className="[^"]*absolute[^"]*left-\[10px\][^"]*top-\[20px\]/);
  assert.doesNotMatch(twRoot, /className="[^"]*\brelative\b/);
});

flow('find_nodes matches mixed inline text and shorthand token styles', async (p) => {
  await ok(p, 'create_tokens', { tokens: [{ name: '--brand', type: 'color', value: '#123456' }] });
  const mixed = await ok(p, 'write_jsx', { targetNodeId: 'ab', mode: 'insert-children', jsx: '<p data-label="Mixed">Hello <b>world</b></p>' });
  const withToken = await ok(p, 'write_jsx', { targetNodeId: 'ab', mode: 'insert-children', jsx: '<div data-label="TokenBox" style={{ border: "1px solid var(--brand)", background: "var(--brand)" }} />' });
  const mixedFound = await ok(p, 'find_nodes', { name: 'Mixed', textValue: '*Hello*' });
  assert.deepEqual(mixedFound.nodes.map((n) => n.nodeId), [mixed.nodeId]);
  assert.equal((await ok(p, 'find_nodes', { textValue: '*Hello world*', nodeId: 'ab' })).nodes.some((n) => n.nodeId === mixed.nodeId), true);
  for (const filter of [
    { styleName: 'border*', styleValue: '--brand' },
    { styleName: 'borderColor', styleValue: 'var(--brand)' },
    { styleName: 'backgroundColor', styleValue: '--brand' }
  ]) {
    const found = await ok(p, 'find_nodes', { name: 'TokenBox', filters: [filter] });
    assert.deepEqual(found.nodes.map((n) => n.nodeId), [withToken.nodeId], JSON.stringify(filter));
  }
});

flow('slot on a non-instance is rejected and rich text is limited to inline text styles', async (p) => {
  await fails(p, 'write_jsx', { jsx: '<b>x</b>', targetNodeId: 'box', mode: 'insert-children', slot: 'footer' }, /Slot "footer" not found: target box is not a component instance\./);
  await ok(p, 'set_text_content', { updates: [{
    nodeId: 'box',
    html: '<div><span style="color:red;position:fixed;width:999px;background-image:url(x);font-weight:700">Hi</span><img src="x"><svg><text>bad</text></svg><article><p style="opacity:0.5;display:flex">Para</p><b>Bold</b></article></div>'
  }] });
  const html = await query(p, node('box'), (el) => el.innerHTML);
  assert.doesNotMatch(html, /<div|<aside|<article|<img|<svg|position|width|background-image|url\(|display|<p[^>]*style="[^"]*flex/);
  assert.match(html, /<span style="color: red; font-weight: 700;">Hi<\/span>/);
  assert.match(html, /<p style="opacity: 0.5;">Para<\/p>/);
  assert.match(html, /<b>Bold<\/b>/);
  assert.equal(await query(p, node('box'), (el) => el.textContent), 'HiParaBold');
});

flow('get_children and get_tree_summary error when none of the requested nodes exist', async (p) => {
  await fails(p, 'get_children', { nodeIds: ['gone', 'nope'] }, /not found/i);
  await fails(p, 'get_tree_summary', { nodeIds: ['gone'] }, /not found/i);
  const mixed = await ok(p, 'get_children', { nodeIds: ['ab', 'gone'] });
  assert.deepEqual([mixed.parents.length, mixed.notFound], [1, ['gone']]);
});

flow('openDeepLink takes project, page and node and web startup routes query params', async (p) => {
  const result = await p.run(() => window.__paperBridge.openDeepLink('Alpha', 'page3', 'ab3'));
  assert.deepEqual([result.project, result.page, result.selected], ['Alpha', 'page3', 'ab3']);
  assert.equal(await p.run(() => window.__paperApp.scene.selectedEl?.dataset.nodeId), 'ab3');
});

flow('web startup applies ?project, ?page and ?node links', async (p) => {
  const state = projectJSON();
  await p.run((value) => {
    localStorage.setItem('paperpad.lastProject', value);
    localStorage.setItem('paperpad.project:alpha', value);
  }, state);
  const origin = await p.run(() => location.origin);
  await p.send('Page.navigate', { url: `${origin}/?project=Alpha&page=page3&node=ab3` });
  await sleep(300);
  await p.waitFor(() => Boolean(window.__paperApp && window.__paperBridge && window.__paperApp._allowAutoSave));
  assert.deepEqual(
    await p.run(() => [window.__paperApp._lastSavedDocName, window.__paperApp.activePage, window.__paperApp.scene.selectedEl?.dataset.nodeId]),
    ['Alpha', 'page3', 'ab3']
  );
}, { native: false });

flow('home header actions stay on one line on every tab', async (p) => {
  await p.click('#btnGoHome');
  await p.waitFor(() => !document.getElementById('projectsHome').classList.contains('hidden'));
  await p.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 768, deviceScaleFactor: 2, mobile: true });
  const measure = () => p.run(() => ['btnHomeGuide', 'btnHomeMcp', 'btnNewFile'].map((id) => {
    const el = document.getElementById(id);
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return {
      id, lines: Math.round(r.height / parseFloat(cs.lineHeight || '16')),
      top: Math.round(r.top), height: Math.round(r.height), width: Math.round(r.width),
      nowrap: cs.whiteSpace === 'nowrap',
      scrolls: el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1
    };
  }));
  const recents = await measure();
  await p.click('[data-hnav="shaders"]');
  await p.waitFor(() => document.querySelectorAll('#homeShadersGrid .project-card').length === 32);
  const shaders = await measure();
  assert.deepEqual(shaders.map((b) => [b.top, b.height, b.nowrap, b.scrolls]), recents.map((b) => [b.top, b.height, b.nowrap, b.scrolls]));
  for (const button of [...recents, ...shaders]) {
    assert.equal(button.nowrap, true, `${button.id} should not wrap`);
    assert.equal(button.scrolls, false, `${button.id} should fit on one line`);
    assert.equal(button.height, 30, `${button.id} height`);
  }
  await p.send('Emulation.clearDeviceMetricsOverride');
});
