import test from 'node:test';
import assert from 'node:assert/strict';

import { GUIDE_TOPICS, SHADER_NAMES, getGuide } from '../WebEngine/src/guides.js';
import { parseJsxToAst, jsxToSafeHtml, parseJsxComponentModule, SHADER_TAGS, SHADER_IDS } from '../WebEngine/src/jsx-parser.js';
import { PaperDocument } from '../WebEngine/src/document.js';
import { isSafeSrcset } from '../WebEngine/src/codegen.js';
import { SHADER_CATALOG } from '../WebEngine/src/shaders/gl-engine.js';
import {
  MCP_INSTRUCTIONS,
  CANONICAL_TOOLS,
  LEGACY_TOOLS,
  getServerConfig,
  createMcpDispatcher
} from '../WebEngine/src/mcp-registry.js';

const textOf = (result) => result.content.map((part) => part.text || '').join('\n');
const jsonOf = (result) => JSON.parse(textOf(result));
const isOk = (result) => !result.isError;

const CANONICAL_NAMES = [
  'get_basic_info', 'get_node_info', 'get_children', 'get_tree_summary', 'find_nodes',
  'get_selection', 'get_computed_styles', 'get_fill_image', 'get_screenshot', 'get_font_family_info',
  'create_artboard', 'write_jsx', 'write_html', 'update_styles', 'set_text_content',
  'rename_nodes', 'delete_nodes', 'duplicate_nodes', 'move_nodes', 'finish_working_on_nodes',
  'write_jsx_component', 'get_jsx_component', 'export_jsx_component', 'update_props', 'reset_overrides', 'set_component_link',
  'get_jsx', 'export_jsx', 'export', 'export_combined_pdf',
  'create_page', 'update_pages', 'arrange_pages',
  'get_tokens', 'create_tokens', 'set_tokens',
  'list_comment_threads', 'get_comment_thread', 'list_comment_thread_authors', 'set_comment_thread_status',
  'list_resources', 'open_file', 'create_file', 'create_folder', 'rename_resource', 'move_resources', 'archive_resources', 'unarchive_resources',
  'get_guide'
];

const LEGACY_NAMES = [
  'paper_get_tree', 'paper_get_selection', 'paper_write_html', 'paper_update_styles', 'paper_apply_shader'
];

/* ─────────────────────────── test 1: registry schemas ─────────────────────────── */

test('CANONICAL_TOOLS exposes all 49 exact tools + 5 legacy aliases with valid schemas', () => {
  assert.equal(CANONICAL_TOOLS.length, 49);
  assert.equal(LEGACY_TOOLS.length, 5);
  assert.deepEqual(CANONICAL_TOOLS.map((t) => t.name), CANONICAL_NAMES);
  assert.deepEqual(LEGACY_TOOLS.map((t) => t.name), LEGACY_NAMES);
  assert.equal(new Set([...CANONICAL_NAMES, ...LEGACY_NAMES]).size, 54);

  for (const tool of [...CANONICAL_TOOLS, ...LEGACY_TOOLS]) {
    assert.equal(typeof tool.name, 'string');
    assert.ok(tool.name.length > 0);
    assert.equal(typeof tool.description, 'string');
    assert.ok(tool.description.length > 10, `${tool.name} needs a meaningful description`);
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(typeof tool.inputSchema.properties, 'object');
    assert.ok(Array.isArray(tool.inputSchema.required));
    assert.equal(tool.inputSchema.additionalProperties, undefined);
    for (const key of tool.inputSchema.required) {
      assert.ok(Object.prototype.hasOwnProperty.call(tool.inputSchema.properties, key), `${tool.name} required property ${key} missing from properties`);
    }
  }

  // Required-argument parity on the core mutation/guide tools.
  const byName = new Map(CANONICAL_TOOLS.map((t) => [t.name, t]));
  assert.deepEqual(byName.get('write_jsx').inputSchema.required, ['jsx']);
  assert.deepEqual(byName.get('write_html').inputSchema.required, ['html']);
  assert.deepEqual(byName.get('update_styles').inputSchema.required, ['nodeId', 'styles']);
  assert.deepEqual(byName.get('set_text_content').inputSchema.required, ['nodeId', 'text']);
  assert.deepEqual(byName.get('get_guide').inputSchema.required, ['topic']);

  const config = getServerConfig();
  assert.equal(typeof config.instructions, 'string');
  assert.ok(config.instructions.length > 100);
  assert.match(config.instructions, /Apple Pencil/i);
  assert.match(config.instructions, /finish_working_on_nodes/);
  assert.equal(config.tools.length, 54);
  assert.equal(MCP_INSTRUCTIONS, config.instructions);
});

/* ─────────────────────────── test 2: guides ─────────────────────────── */

test('get_guide covers all canonical topics and all 17 shader prop guides', () => {
  assert.equal(GUIDE_TOPICS.length, 26);
  assert.equal(SHADER_NAMES.length, 17);
  assert.equal(new Set(GUIDE_TOPICS).size, GUIDE_TOPICS.length);

  for (const topic of [
    'paper-mcp-instructions', 'mobile-status-bar', 'figma-import', 'image-generation',
    'components/using', 'components/creating', 'components/extracting', 'components/breaking-changes',
    'components/shaders'
  ]) {
    assert.ok(GUIDE_TOPICS.includes(topic));
    const guide = getGuide(topic);
    assert.ok(guide, `missing guide for ${topic}`);
    assert.equal(guide.topic, topic);
    assert.ok(guide.content.includes('# '));
    assert.ok(guide.content.length > 120);
  }

  assert.match(getGuide('paper-mcp-instructions').content, /Apple Pencil 2/);
  assert.match(getGuide('paper-mcp-instructions').content, /tilt/);
  assert.match(getGuide('paper-mcp-instructions').content, /azimuth/);
  assert.match(getGuide('mobile-status-bar').content, /9:41/);
  assert.match(getGuide('mobile-status-bar').snippet, /className="ios-status-bar"/);
  assert.match(getGuide('figma-import').content, /no Figma account sign-in/i);
  assert.match(getGuide('image-generation').content, /No built-in diffusion model|no built-in diffusion model/i);

  for (const shader of SHADER_NAMES) {
    const topic = `components/shaders/${shader}`;
    assert.ok(GUIDE_TOPICS.includes(topic), `GUIDE_TOPICS missing ${topic}`);
    const guide = getGuide(topic);
    assert.ok(guide, `missing shader guide ${topic}`);
    assert.equal(guide.shader.name, shader);
    assert.equal(guide.shader.id, SHADER_TAGS[shader]);
    assert.ok(guide.content.includes(`<${shader} angle={`));
    assert.ok(guide.props.angle && guide.props.tilt);
    // Kebab alias resolves to the same canonical guide.
    assert.equal(getGuide(`components/shaders/${SHADER_TAGS[shader]}`).topic, topic);
  }
  assert.equal(getGuide('components/shaders/NotAShader'), null);
  assert.equal(getGuide('nope'), null);
  assert.equal(getGuide(null), null);

  const dispatcher = createMcpDispatcher({ document: new PaperDocument() });
  for (const topic of GUIDE_TOPICS) {
    const result = dispatcher.callTool('guide-session', 'get_guide', { topic });
    assert.ok(isOk(result), `get_guide failed for ${topic}: ${textOf(result)}`);
    assert.ok(textOf(result).includes('# '));
  }
  const bad = dispatcher.callTool('guide-session', 'get_guide', { topic: 'missing-topic' });
  assert.equal(bad.isError, true);
  assert.match(textOf(bad), /Unknown guide topic/);
});

/* ─────────────────────────── test 3: safe JSX parser ─────────────────────────── */

test('jsx parser handles nested JSX, styles, mixed text, SVG, and JSX comments', () => {
  const source = `
    <section
      className="card"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        padding: 16,
        width: 320,
        opacity: 0.5,
        fontWeight: 700,
        lineHeight: 1.4,
        zIndex: 10,
        flex: 1,
        flexGrow: 2,
        flexShrink: 0,
        backgroundColor: '#fff',
        borderRadius: 12
      }}
      data-kind="card"
    >
      {/* ignored comment */}
      <h2 style={{ fontSize: 22, margin: 0 }}>Hello <em>World</em>!</h2>
      <img src="/assets/a.png" alt="Avatar" />
      <a href="https://paper.design/docs">Docs</a>
      <svg viewBox="0 0 10 10"><path d="M0 0 L10 10" fill="#000" stroke="#fff" strokeWidth={2} /></svg>
      <span>{' '}tail</span>
    </section>
  `;
  const ast = parseJsxToAst(source);
  assert.equal(ast.type, 'root');
  assert.equal(ast.children.length, 1);
  const section = ast.children[0];
  assert.equal(section.type, 'element');
  assert.equal(section.name, 'section');
  assert.ok(section.attributes.some((a) => a.name === 'className' && a.value === 'card'));
  assert.ok(section.attributes.some((a) => a.name === 'style' && a.expression && a.value.display === 'flex'));
  const h2 = section.children[0];
  assert.equal(h2.name, 'h2');
  assert.deepEqual(h2.children.filter((c) => c.type === 'text').map((c) => c.value), ['Hello ', '!']);
  assert.equal(h2.children[1].name, 'em');
  const tailSpan = section.children.at(-1);
  assert.equal(tailSpan.name, 'span');
  assert.equal(tailSpan.children[0].type, 'expression');
  assert.equal(tailSpan.children[0].value, ' ');

  const html = jsxToSafeHtml(source);
  assert.ok(html.includes('class="card"'));
  assert.ok(html.includes('display: flex;'));
  assert.ok(html.includes('flex-direction: column;'));
  assert.ok(html.includes('gap: 12px;'));
  assert.ok(html.includes('padding: 16px;'));
  assert.ok(html.includes('width: 320px;'));
  assert.ok(html.includes('opacity: 0.5;'));
  assert.ok(html.includes('font-weight: 700;'));
  assert.ok(html.includes('line-height: 1.4;'));
  assert.ok(html.includes('z-index: 10;'));
  assert.ok(html.includes('flex: 1;'));
  assert.ok(html.includes('flex-grow: 2;'));
  assert.ok(html.includes('flex-shrink: 0;'));
  assert.ok(html.includes('background-color: #fff;'));
  assert.ok(html.includes('border-radius: 12px;'));
  assert.ok(html.includes('font-size: 22px;'));
  assert.ok(html.includes('<h2 style="font-size: 22px; margin: 0px;">Hello <em>World</em>!</h2>'));
  assert.ok(html.includes('<img src="/assets/a.png" alt="Avatar" />'));
  assert.ok(html.includes('<a href="https://paper.design/docs">Docs</a>'));
  assert.ok(html.includes('<svg viewBox="0 0 10 10">'));
  assert.ok(html.includes('<path d="M0 0 L10 10" fill="#000" stroke="#fff" stroke-width="2" />'));
  assert.equal(html.includes('ignored comment'), false);
  assert.ok(html.includes('<span> tail</span>'));

  // Fragments and whitespace text.
  assert.equal(jsxToSafeHtml('<> <b>A</b> <i>B</i> </>'), ' <b>A</b> <i>B</i> ');
});

test('jsx parser expands all shader tags and PaperShader to data-shader wrappers with canvas', () => {
  for (const [name, id] of Object.entries(SHADER_TAGS)) {
    const html = jsxToSafeHtml(`<${name} angle={132} tilt={58} style={{ height: 150 }} />`);
    assert.ok(html.startsWith(`<div data-shader="${id}" data-shader-angle="132" data-shader-tilt="58"`), `${name} wrapper mismatch: ${html}`);
    assert.ok(html.includes('<canvas class="paper-gl-canvas"'));
    assert.ok(html.includes('height: 150px;'));
    assert.ok(html.includes('position: relative;'));
  }
  const paperShader = jsxToSafeHtml('<PaperShader type="liquid-metal" angle={42} tilt={64} speed={1.5} tint="#81ACEC" />');
  assert.ok(paperShader.includes('data-shader="liquid-metal"'));
  assert.ok(paperShader.includes('data-shader-angle="42"'));
  assert.ok(paperShader.includes('data-shader-tilt="64"'));
  assert.ok(paperShader.includes('data-shader-speed="1.5"'));
  assert.ok(paperShader.includes('data-shader-tint="#81ACEC"'));

  const compWithShader = jsxToSafeHtml('<FlutedGlass angle={90} tilt={40} />', {});
  assert.ok(compWithShader.includes('data-shader="fluted-glass"'));
  assert.equal(SHADER_IDS.length, 17);
});

test('jsx parser expands registered components with props, defaults, slots, and instance tags', () => {
  const components = {
    MyCard: {
      id: 'my-card',
      name: 'MyCard',
      jsx: `<article className="card" style={{ display: 'flex', gap: compact ? 4 : 12 }}>
        <h2 data-prop-bind="title">Fallback title</h2>
        <p>{subtitle}</p>
        <slot name="footer" />
      </article>`,
      props: { title: 'Default', subtitle: 'Default subtitle' },
      slots: ['footer']
    },
    Wrapper: {
      id: 'wrapper',
      name: 'Wrapper',
      jsx: '<div className="wrapper"><slot /></div>'
    }
  };

  const html = jsxToSafeHtml(
    '<MyCard title="Hi" compact={true}><span slot="footer">Foot <b>content</b></span></MyCard>',
    { components }
  );
  assert.ok(html.startsWith('<article '));
  assert.ok(html.includes('data-component-ref="my-card"'));
  const propsMatch = html.match(/data-props='([^']*)'/);
  assert.ok(propsMatch, 'missing data-props attribute');
  const props = JSON.parse(propsMatch[1].replace(/&#39;/g, "'"));
  assert.equal(props.title, 'Hi');
  assert.equal(props.subtitle, 'Default subtitle');
  assert.equal(props.compact, true);
  assert.ok(html.includes('gap: 4px;'));
  assert.ok(html.includes('<h2 data-prop-bind="title">Hi</h2>'));
  assert.ok(html.includes('<p>Default subtitle</p>'));
  assert.ok(html.includes('<span>Foot <b>content</b></span>'));
  assert.equal(html.includes('slot="footer"'), false);

  // Prop slot: a string prop matching a slot name renders into <slot name="footer" />.
  const propSlotHtml = jsxToSafeHtml('<MyCard footer="Prop footer" />', { components });
  assert.ok(propSlotHtml.includes('Prop footer'));
  assert.ok(propSlotHtml.includes('gap: 12px;'));

  // Default slot via <slot />, plus component module defaults extraction.
  const moduleCode = `export function Pill({ label = 'Take', tone = 'blue' }) {
    return (<button className="pill" style={{ backgroundColor: tone }}>{label}<slot /></button>);
  }`;
  const parsed = parseJsxComponentModule(moduleCode);
  assert.equal(parsed.name, 'Pill');
  assert.deepEqual(parsed.props, ['label', 'tone']);
  assert.deepEqual(parsed.defaults, { label: 'Take', tone: 'blue' });
  assert.equal(parsed.propDefs.length, 2);
  assert.ok(parsed.jsx.includes('<button className="pill"'));
  const registered = {
    Pill: {
      id: 'pill',
      name: 'Pill',
      jsx: parsed.jsx,
      props: parsed.defaults
    }
  };
  const pillHtml = jsxToSafeHtml('<Pill label="Go"><em>soon</em></Pill>', { components: registered });
  assert.ok(pillHtml.includes('data-component-ref="pill"'));
  assert.ok(pillHtml.includes('>Go<em>soon</em></button>'));
  const pillDefault = jsxToSafeHtml('<Pill />', { components: registered });
  assert.ok(pillDefault.includes('>Take</button>'));

  // Component that returns multiple roots is wrapped with the instance markers.
  const wrapped = jsxToSafeHtml('<Wrapper><span>A</span><span>B</span></Wrapper>', { components });
  assert.ok(wrapped.startsWith('<div class="wrapper"'));
  assert.ok(wrapped.includes('data-component-ref="wrapper"'));
  assert.ok(wrapped.includes('data-props='));
  assert.ok(wrapped.includes('<span>A</span><span>B</span>'));

  // Existing data-slot pattern (Paper PlantCard style) also accepts named slot children.
  const plant = {
    PlantCard: {
      id: 'plant-card',
      jsx: '<article><h2 data-prop-bind="name">Tomato</h2><footer data-label="footer" data-slot="true" /></article>'
    }
  };
  const plantHtml = jsxToSafeHtml('<PlantCard name="Basil"><span slot="footer">Water daily</span></PlantCard>', { components: plant });
  assert.ok(plantHtml.includes('<h2 data-prop-bind="name">Basil</h2>'));
  assert.ok(plantHtml.includes('<footer data-label="footer" data-slot="true"><span>Water daily</span></footer>'));
});

test('jsx parser strips scripts, embeds, SMIL, events, srcdoc, unsafe URLs and bad CSS', () => {
  const danger = `
    <div onClick="alert(1)" onMouseOver={() => alert(2)} srcdoc="<script>x</script>" className="ok">
      <script>alert('script')</script>
      <style>body { display: none; }</style>
      <iframe src="https://evil.example"></iframe>
      <object data="x"></object>
      <embed src="x" />
      <form action="https://evil.example"><input name="x" /></form>
      <svg>
        <animate attributeName="x" to="10" />
        <set attributeName="y" to="1" />
        <animateTransform attributeName="transform" />
        <foreignObject><div>foreign</div></foreignObject>
        <path d="M0 0" />
      </svg>
      <a href="javascript:alert(1)">one</a>
      <a href="java&#9;script:alert(1)">two</a>
      <a href="java&#x09;script:alert(1)">three</a>
      <a href="data:text/html,<script>alert(1)</script>">four</a>
      <a href="data:image/svg+xml;base64,PHN2Zz4=">five</a>
      <img src="javascript:alert(1)" onerror="alert(3)" alt="safe" />
      <div style={{ color: 'red', backgroundImage: 'url(javascript:alert(1))' }}>safe</div>
      <div style="color: blue; background-image: url(java\\73 cript:alert(1)); behavior: url(x)">inline</div>
    </div>
  `;
  const html = jsxToSafeHtml(danger);
  for (const forbidden of [
    '<script', 'script>', '<style', 'style>', '<iframe', '<object', '<embed', '<form',
    '<animate', '<set', '<foreignObject', 'onClick', 'onclick', 'onMouseOver', 'onerror',
    'srcdoc', 'javascript:', 'data:text/html', 'data:image/svg+xml', 'alert(',
    'background-image', 'backgroundImage', 'behavior:'
  ]) {
    assert.equal(html.includes(forbidden), false, `unsafe output contained ${forbidden}: ${html}`);
  }
  assert.ok(html.includes('class="ok"'));
  assert.ok(html.includes('<path d="M0 0" />'));
  assert.ok(html.includes('<a>one</a>'));
  assert.ok(html.includes('<a>two</a>'));
  assert.ok(html.includes('<a>three</a>'));
  assert.ok(html.includes('<a>four</a>'));
  assert.ok(html.includes('<a>five</a>'));
  assert.ok(html.includes('<img alt="safe" />'));
  assert.ok(html.includes('color: red;'));
  assert.ok(html.includes('color: blue;'));
  assert.equal(html.includes('foreign'), false);
  assert.equal(html.includes('script'), false);

  // Safe URLs survive sanitization.
  const safe = jsxToSafeHtml('<div><a href="https://paper.design">ok</a><img src="data:image/png;base64,AAAA" alt="p" /></div>');
  assert.ok(safe.includes('href="https://paper.design"'));
  assert.ok(safe.includes('src="data:image/png;base64,AAAA"'));
});

test('parseJsxComponentModule extracts modules statically and never executes source', () => {
  globalThis.__paperJsxPwned = undefined;
  const code = `
    export function EvilCard({ title = 'Hi', count = 3, enabled = true, label = "A\\nB" }) {
      globalThis.__paperJsxPwned = true;
      return (
        <article className="evil">
          <h2>{title}</h2>
          <span>{count}</span>
        </article>
      );
    }
  `;
  const parsed = parseJsxComponentModule(code);
  assert.equal(parsed.name, 'EvilCard');
  assert.deepEqual(parsed.propNames, ['title', 'count', 'enabled', 'label']);
  assert.deepEqual(parsed.defaults, { title: 'Hi', count: 3, enabled: true, label: 'A\nB' });
  assert.ok(parsed.jsx.startsWith('<article className="evil">'));
  assert.ok(parsed.jsx.endsWith('</article>'));
  assert.equal(globalThis.__paperJsxPwned, undefined);
  delete globalThis.__paperJsxPwned;

  const arrow = parseJsxComponentModule("export const Tag = ({ text = 'New' }) => (<span>{text}</span>);");
  assert.equal(arrow.name, 'Tag');
  assert.deepEqual(arrow.defaults, { text: 'New' });
  assert.equal(arrow.jsx, '<span>{text}</span>');

  const propsFn = parseJsxComponentModule('function Row(props) { return <div>{props.label}{props["detail"]}</div>; }');
  assert.equal(propsFn.name, 'Row');
  assert.deepEqual(propsFn.props, ['label', 'detail']);

  assert.throws(() => parseJsxComponentModule('const notAComponent = 4;'), /Could not find a component function/);
  assert.throws(() => parseJsxComponentModule('function Broken({ x }) { return <div><span></div>; }'));
  assert.throws(() => parseJsxComponentModule('   '), /empty/i);
});

/* ─────────────────────────── test 4: PaperDocument ─────────────────────────── */

test('PaperDocument migrates project.paper.json v1 payloads and round-trips cleanly', () => {
  const v1 = {
    version: 1,
    name: 'Alpha',
    theme: 'dark',
    activePage: 'page3',
    pageMeta: [{ id: 'page1', title: 'Page 1' }, { id: 'page3', title: 'Page 3' }],
    pages: {
      page1: '<article data-node-id="ab1">One</article>',
      page3: '<article data-node-id="ab3">Three</article>'
    },
    pageColors: { page3: '#101010' },
    tokens: [
      { group: 'Color', name: 'color-background', cssVar: '--tok-bg', value: '#FFFFFF', type: 'color' },
      { group: 'Spacing', name: 'space-gap', cssVar: '--tok-gap', value: '12px', type: 'spacing' }
    ]
  };
  const doc = PaperDocument.fromJSON(JSON.stringify(v1));
  assert.equal(doc.name, 'Alpha');
  assert.equal(doc.theme, 'dark');
  assert.equal(doc.activePageId, 'page3');
  assert.equal(doc.pages.length, 2);
  assert.equal(doc.getPage('page1').html, v1.pages.page1);
  assert.equal(doc.getPage('page3').background, '#101010');
  assert.equal(doc.getTokens().length, 2);
  assert.deepEqual(doc.getTokens()[0], {
    name: 'color-background',
    cssVar: '--tok-bg',
    type: 'color',
    value: '#FFFFFF',
    description: '',
    aliasOf: null
  });

  const json = doc.toJSON();
  assert.equal(json.version, 1);
  assert.equal(json.name, 'Alpha');
  assert.equal(json.theme, 'dark');
  assert.equal(json.activePage, 'page3');
  assert.deepEqual(json.pageMeta, [{ id: 'page1', title: 'Page 1' }, { id: 'page3', title: 'Page 3' }]);
  assert.equal(json.pageColors.page3, '#101010');
  assert.equal(json.pages.page1, v1.pages.page1);
  assert.equal(json.pages.page3, v1.pages.page3);
  assert.equal(json.tokens[0].name, 'color-background');
  assert.equal(json.tokens[0].cssVar, '--tok-bg');
  assert.equal(json.tokens[0].value, '#FFFFFF');
  assert.equal(json.tokens[0].group, 'Color');
  assert.equal('components' in json, false);
  assert.equal('commentThreads' in json, false);

  const restored = PaperDocument.fromJSON(json);
  assert.equal(restored.pages.length, 2);
  assert.equal(restored.getPage('page1').html, v1.pages.page1);
  assert.equal(restored.getTokens().length, 2);
  assert.equal(restored.activePageId, 'page3');

  // Sparse legacy payload with only pages map still loads and keeps ids.
  const sparse = PaperDocument.fromJSON({ pages: { page1: '<div>A</div>', page2: '<div>B</div>' } });
  assert.deepEqual(sparse.pages.map((p) => p.id), ['page1', 'page2']);
  assert.equal(sparse.activePageId, 'page1');
  assert.throws(() => PaperDocument.fromJSON('{not json'));
});

test('PaperDocument supports pages, inactive-page edits, icons, dividers, and arranging', () => {
  const doc = new PaperDocument({ name: 'Pages' });
  assert.equal(doc.activePageId, 'page1');
  const two = doc.createPage({ name: 'Details', icon: '📄' });
  assert.equal(two.id, 'page2');
  assert.equal(two.title, 'Details');
  assert.equal(two.icon, '📄');
  const divider = doc.createPage({ name: 'Divider', divider: true });
  assert.equal(divider.divider, true);
  const four = doc.createPage({ name: 'Settings', icon: '⚙️' });
  assert.deepEqual(doc.pages.map((p) => p.id), ['page1', 'page2', divider.id, four.id]);

  // Editing an inactive page must not switch the active page.
  const edited = doc.setPageHtml('page2', '<section>Inactive edit</section>');
  assert.equal(edited.html, '<section>Inactive edit</section>');
  assert.equal(doc.activePageId, 'page1');
  assert.equal(doc.getPage('page1').html, '');
  assert.equal(doc.setPageHtml('does-not-exist', '<p>no</p>'), null);

  const updated = doc.updatePages([
    { id: 'page2', name: 'Details 2', icon: '🔎', background: '#F7F7F6' },
    { pageId: four.id, title: 'Settings 2' }
  ]);
  assert.equal(updated.length, 2);
  assert.equal(doc.getPage('page2').title, 'Details 2');
  assert.equal(doc.getPage('page2').icon, '🔎');
  assert.equal(doc.getPage('page2').background, '#F7F7F6');
  assert.equal(doc.getPage(four.id).title, 'Settings 2');
  assert.throws(() => doc.updatePages([{ id: 'nope', name: 'X' }]), /Unknown page/);

  // Reorder + remove a divider row only.
  const arranged = doc.arrangePages({
    order: [divider.id, four.id, 'page1', 'page2'],
    removeDividerIds: [divider.id, 'page1']
  });
  assert.deepEqual(arranged.map((p) => p.id), [four.id, 'page1', 'page2']);
  // Non-divider in removeDividerIds was not deleted.
  assert.ok(doc.getPage('page1'));

  const json = doc.toJSON();
  assert.deepEqual(json.pageMeta.map((m) => m.id), [four.id, 'page1', 'page2']);
  assert.equal(json.pageMeta.find((m) => m.id === 'page2').icon, '🔎');
  assert.equal(json.pages.page2, '<section>Inactive edit</section>');
  assert.equal(json.pageColors.page2, '#F7F7F6');
  const restored = PaperDocument.fromJSON(json);
  assert.deepEqual(restored.pages.map((p) => p.id), [four.id, 'page1', 'page2']);
  assert.equal(restored.getPage('page2').icon, '🔎');
  assert.equal(restored.getPage('page2').background, '#F7F7F6');
});

test('PaperDocument tokens support typed creation, formats, aliases, updates, and null/empty deletion', () => {
  const doc = new PaperDocument();
  const created = doc.createTokens([
    { name: 'color-base', type: 'color', value: '#112233', description: 'Page ink' },
    { name: 'color-accent', type: 'color', value: '#FF5500' },
    { name: 'radius-card', type: 'radius', value: '18px' },
    { name: 'space-gap', type: 'spacing', value: '12px' },
    { name: 'text-display', type: 'fontSize', value: '36px' }
  ]);
  assert.equal(created.length, 5);
  assert.equal(created[0].description, 'Page ink');
  assert.equal(doc.getTokens().length, 5);

  // Alias via explicit aliasOf and via var()/{} value, plus updates.
  const update = doc.setTokens([
    { name: 'color-accent', value: '#00AAFF' },
    { name: 'color-link', type: 'color', aliasOf: 'color-accent' },
    { name: 'space-alias', type: 'spacing', value: 'var(--tok-color-accent)' },
    { name: 'radius-alias', type: 'radius', value: '{radius-card}' },
    { name: 'text-display', value: '40px', description: 'Hero size' }
  ]);
  assert.deepEqual(update.updated, ['color-accent', 'text-display']);
  assert.ok(update.created.includes('color-link'));
  assert.ok(update.created.includes('space-alias'));
  assert.ok(update.created.includes('radius-alias'));
  const byName = new Map(doc.getTokens().map((t) => [t.name, t]));
  assert.equal(byName.get('color-accent').value, '#00AAFF');
  assert.equal(byName.get('color-link').value, '#00AAFF');
  assert.equal(byName.get('color-link').aliasOf, 'color-accent');
  assert.equal(byName.get('space-alias').value, '#00AAFF');
  assert.equal(byName.get('radius-alias').value, '18px');
  assert.equal(byName.get('text-display').value, '40px');
  assert.equal(byName.get('text-display').description, 'Hero size');

  // Alias chains resolve recursively and update when the target changes.
  doc.setTokens([{ name: 'color-link-2', type: 'color', aliasOf: 'color-link' }]);
  doc.setTokens([{ name: 'color-accent', value: '#123456' }]);
  assert.equal(doc.getTokens().find((t) => t.name === 'color-link-2').value, '#123456');

  // Filters and formats.
  const colors = doc.getTokens({ types: ['color'] });
  assert.ok(colors.length >= 4);
  assert.ok(colors.every((t) => t.type === 'color'));
  const patterned = doc.getTokens({ namePattern: 'color-*' });
  assert.ok(patterned.every((t) => t.name.startsWith('color-')));
  const css = doc.getTokens({ format: 'css' });
  assert.match(css, /^:root \{/);
  assert.ok(css.includes('--tok-color-accent: #123456;'));
  assert.ok(css.includes('--tok-color-link: #123456;'));
  assert.ok(css.includes('--tok-radius-alias: 18px;'));
  const tailwind = doc.getTokens({ format: 'tailwind' });
  assert.match(tailwind, /^@theme \{/);
  assert.ok(tailwind.includes('--color-accent: #123456;'));
  assert.ok(tailwind.includes('--color-link: #123456;'));
  assert.ok(tailwind.includes('--radius-card: 18px;'));
  assert.ok(tailwind.includes('--spacing-gap: 12px;'));
  assert.ok(tailwind.includes('--text-display: 40px;'));
  assert.ok(doc.toCssVars().includes('--tok-space-gap: 12px;'));
  assert.equal(doc.getCssVarsMap()['--tok-radius-card'], '18px');
  assert.throws(() => doc.getTokens({ format: 'xml' }), /Unknown token format/);

  // Deletion when value is null or empty string.
  const del = doc.setTokens([
    { name: 'radius-alias', value: null },
    { name: 'text-display', value: '' }
  ]);
  assert.deepEqual(del.deleted.sort(), ['radius-alias', 'text-display']);
  assert.equal(doc.getTokens().find((t) => t.name === 'radius-alias'), undefined);
  assert.equal(doc.getTokens().find((t) => t.name === 'text-display'), undefined);
  assert.ok(!doc.getTokens({ format: 'css' }).includes('--tok-text-display'));

  // Alias target lookups by cssVar and circular alias/rollback errors.
  assert.throws(() => doc.setTokens([
    { name: 'color-base', aliasOf: 'color-accent' },
    { name: 'color-accent', aliasOf: 'color-base' }
  ]), /Circular token alias/);
  assert.equal(doc.getTokens().find((t) => t.name === 'color-base').value, '#112233');
  assert.equal(doc.getTokens().find((t) => t.name === 'color-accent').value, '#123456');
  assert.throws(() => doc.createTokens([{ name: 'bad-alias', type: 'color', aliasOf: 'missing' }]), /Unknown token alias target/);
  assert.equal(doc.getTokens().find((t) => t.name === 'bad-alias'), undefined);
  assert.throws(() => doc.createTokens([{ name: 'color-base', type: 'color', value: '#000' }]), /already exists/);
});

test('PaperDocument components, override merge/reset, and persistence', () => {
  const doc = new PaperDocument();
  const comp = doc.upsertComponent({
    jsx: `export function MyCard({ title = 'Hi', compact = false }) {
      return (<article><h2>{title}</h2><slot name="footer" /></article>);
    }`
  });
  assert.equal(comp.id, 'my-card');
  assert.equal(comp.name, 'MyCard');
  assert.equal(comp.props.title, 'Hi');
  assert.equal(comp.props.compact, false);
  assert.deepEqual(comp.slots, ['footer']);
  assert.ok(comp.jsx.startsWith('<article>'));
  assert.equal(doc.getComponent('MyCard'), comp);
  assert.equal(doc.getComponent('my-card'), comp);
  assert.equal(doc.getComponent('missing'), null);

  // Direct template upsert updates props/slots and preserves unspecified fields.
  const updated = doc.upsertComponent({
    id: 'my-card',
    name: 'MyCard',
    jsx: '<section data-slot="body"><slot name="footer" /></section>',
    slots: ['body']
  });
  assert.equal(updated.jsx, '<section data-slot="body"><slot name="footer" /></section>');
  assert.deepEqual(updated.slots, ['body', 'footer']);
  assert.equal(updated.props.title, 'Hi');

  doc.setComponentLink('MyCard', { fileId: 'file-1', nodeId: 'node-2' });
  assert.deepEqual(doc.getComponent('my-card').link, { fileId: 'file-1', nodeId: 'node-2' });

  assert.deepEqual(doc.recordOverride('inst-1', 'title', { color: 'red' }), { color: 'red' });
  assert.deepEqual(doc.recordOverride('inst-1', 'title', { styles: { fontWeight: 700 }, color: 'blue' }), {
    color: 'blue',
    styles: { fontWeight: 700 }
  });
  doc.recordOverride('inst-1', 'badge', { padding: 4 });
  doc.recordOverride('inst-2', 'title', { color: 'green' });
  assert.deepEqual(doc.getOverrides('inst-1'), {
    title: { color: 'blue', styles: { fontWeight: 700 } },
    badge: { padding: 4 }
  });
  assert.equal(doc.resetOverrides('badge'), true); // part-level reset across instances
  assert.equal(doc.getOverrides('inst-1').badge, undefined);
  assert.equal(doc.resetOverrides('inst-1'), true);
  assert.equal(doc.getOverrides('inst-1'), null);
  assert.equal(doc.resetOverrides('inst-1'), false);

  doc.recordOverride('inst-3', 'title', { color: 'purple' });
  const json = doc.toJSON();
  assert.equal(json.components.length, 1);
  assert.equal(json.components[0].id, 'my-card');
  assert.deepEqual(json.componentOverrides, {
    'inst-2': { title: { color: 'green' } },
    'inst-3': { title: { color: 'purple' } }
  });

  const restored = PaperDocument.fromJSON(json);
  assert.equal(restored.listComponents().length, 1);
  assert.equal(restored.getComponent('my-card').name, 'MyCard');
  assert.deepEqual(restored.getOverrides('inst-2'), { title: { color: 'green' } });
  assert.deepEqual(restored.getOverrides('inst-3'), { title: { color: 'purple' } });
  assert.equal(restored.resetOverrides('inst-3'), true);
});

test('PaperDocument comment threads support replies, filters, authors, status, and persistence', () => {
  const doc = new PaperDocument({ name: 'Comments' });
  doc.createPage({ name: 'Second' });
  const first = doc.addThread({ nodeId: 'n1', pageId: 'page1', x: 10, y: 20, author: 'Ada', text: 'First thought' });
  assert.equal(first.id, 'thread-1');
  assert.equal(first.status, 'open');
  assert.equal(first.messages.length, 1);
  assert.equal(first.messages[0].author, 'Ada');
  assert.equal(first.messages[0].text, 'First thought');

  const second = doc.addThread({ nodeId: 'n2', pageId: 'page1', x: 30, y: 40, author: 'Grace', text: 'Button spacing?' });
  const third = doc.addThread({ nodeId: 'n3', pageId: 'page2', x: 0, y: 0, author: 'Linus', text: 'Page two note' });

  const reply = doc.addReply(first.id, { author: 'Bob', text: 'Agreed' });
  assert.equal(reply.author, 'Bob');
  doc.addReply(second.id, 'Anonymous', 'String signature reply');
  assert.equal(doc.getThread(first.id).messages.length, 2);
  assert.equal(doc.getThread('missing'), null);
  assert.equal(doc.addReply('missing', { text: 'x' }), null);
  assert.throws(() => doc.addReply(first.id, { text: '  ' }), /Reply text is required/);

  assert.equal(doc.listThreads().length, 3);
  assert.deepEqual(doc.listThreads({ pageId: 'page1' }).map((t) => t.id), [first.id, second.id]);
  assert.deepEqual(doc.listThreads({ nodeId: 'n2' }).map((t) => t.id), [second.id]);
  assert.equal(doc.listThreads({ author: 'Bob' }).length, 1);
  assert.equal(doc.listThreads({ author: 'Anonymous' }).length, 1);
  assert.equal(doc.listThreads({ status: 'open' }).length, 3);
  assert.equal(doc.listThreads({ status: 'all' }).length, 3);

  assert.deepEqual(doc.listAuthors('page1'), ['Ada', 'Bob', 'Grace', 'Anonymous']);
  assert.deepEqual(doc.listAuthors('page2'), ['Linus']);
  assert.deepEqual(doc.listAuthors(), ['Ada', 'Bob', 'Grace', 'Anonymous', 'Linus']);

  assert.equal(doc.setThreadStatus(first.id, 'resolved').status, 'resolved');
  assert.deepEqual(doc.listThreads({ status: 'resolved' }).map((t) => t.id), [first.id]);
  assert.equal(doc.listThreads({ status: 'open' }).length, 2);
  assert.equal(doc.setThreadStatus('missing', 'resolved'), null);
  assert.throws(() => doc.setThreadStatus(first.id, 'bogus'), /Invalid comment thread status/);

  // New page default pageId on threads uses activePageId.
  assert.equal(third.pageId, 'page2');

  const restored = PaperDocument.fromJSON(doc.toJSON());
  assert.equal(restored.listThreads().length, 3);
  assert.equal(restored.getThread(first.id).status, 'resolved');
  assert.equal(restored.getThread(first.id).messages[1].author, 'Bob');
  assert.equal(restored.getThread(first.id).messages.length, 2);
  assert.deepEqual(restored.listAuthors('page1'), ['Ada', 'Bob', 'Grace', 'Anonymous']);
  const addedAfterRestore = restored.addThread({ author: 'New', text: 'Another' });
  assert.equal(addedAfterRestore.id, 'thread-4');
});

/* ─────────────────────────── test 5: dispatcher ─────────────────────────── */

function makeFakeAdapter() {
  const doc = new PaperDocument({ name: 'Fake Doc' });
  doc.setPageHtml('page1', '<div data-node-id="ab1"></div>');
  const nodes = new Map();
  nodes.set('ab1', {
    nodeId: 'ab1', id: 'ab1', label: 'Artboard', tag: 'article', type: 'artboard',
    children: ['n1', 'n2'], computedStyles: {}, props: {}
  });
  nodes.set('n1', {
    nodeId: 'n1', id: 'n1', label: 'Heading', tag: 'h1', type: 'text', text: 'Hello',
    children: [], jsx: '<h1 style={{ fontSize: 32 }}>Hello</h1>',
    computedStyles: { fontSize: '32px', color: 'rgb(0, 0, 0)', backgroundColor: 'rgb(255, 255, 255)' },
    fillImage: { url: 'data:image/png;base64,AAAA', width: 100, height: 50 }
  });
  nodes.set('n2', {
    nodeId: 'n2', id: 'n2', label: 'Button', tag: 'button', type: 'component', text: 'Go',
    children: [], shader: 'fluted-glass', componentRef: 'price-tag', props: { title: 'Old' },
    jsx: '<button>Go</button>', computedStyles: { color: 'rgb(255, 255, 255)' }
  });

  const state = {
    nodes,
    writes: [],
    calls: [],
    resources: new Map([
      ['root', { id: 'root', name: 'Project', type: 'folder', parentId: null }]
    ])
  };

  const adapter = {
    document: doc,
    nodes,
    selection: 'n1',
    pencilTelemetry: { hoverMm: 6.5, tiltDeg: 34, azimuthDeg: 132, force: 0.42 },

    getNodeInfo({ nodeId }) {
      const node = nodes.get(nodeId);
      if (!node) return null;
      return { ...node };
    },
    getChildren({ nodeId }) {
      const node = nodes.get(nodeId);
      if (!node) throw new Error(`Node not found: ${nodeId}`);
      return node.children || [];
    },
    getTreeSummary() {
      return { ok: true, page: doc.activePageId, count: nodes.size, nodes: [...nodes.values()] };
    },
    getTree() {
      return { ok: true, nodes: [...nodes.values()] };
    },
    getSelection() {
      return {
        ok: true,
        page: doc.activePageId,
        selected: nodes.get(adapter.selection) || null,
        pencilHover: { active: true, zMm: 4.2, tiltDeg: 36, azimuthDeg: 132 }
      };
    },
    getComputedStyles({ nodeId, properties }) {
      const node = nodes.get(nodeId);
      if (!node) throw new Error(`Node not found: ${nodeId}`);
      const styles = { ...(node.computedStyles || {}) };
      if (Array.isArray(properties) && properties.length) {
        const filtered = {};
        for (const key of properties) if (key in styles) filtered[key] = styles[key];
        return { nodeId, styles: filtered };
      }
      return { nodeId, styles };
    },
    getFillImage({ nodeId }) {
      const node = nodes.get(nodeId);
      if (!node) throw new Error(`Node not found: ${nodeId}`);
      return { nodeId, image: node.fillImage || null };
    },
    getScreenshot(args) {
      return { mimeType: 'image/png', base64: 'iVBORw0KGgo=', width: 390, height: 844, nodeId: args.nodeId || null };
    },
    getFontFamilyInfo(args) {
      return { ok: true, requested: args.fontFamily || null, fontFamilies: ['SF Pro Text', 'New York'] };
    },

    createArtboard(args) {
      const id = `ab-${nodes.size + 1}`;
      const node = {
        nodeId: id, id, label: args.name, name: args.name, tag: 'article', type: 'artboard',
        children: [], html: '', styles: {}, computedStyles: {}, props: {}
      };
      nodes.set(id, node);
      return { ok: true, nodeId: id, id, name: args.name, node };
    },
    writeJsx(args) {
      if (args.nodeId && !nodes.has(args.nodeId)) throw new Error(`Node not found: ${args.nodeId}`);
      const id = args.nodeId || args.id || `jsx-${nodes.size + 1}`;
      state.writes.push({ id, name: args.name || null, html: args.html, kind: 'jsx' });
      nodes.set(id, {
        nodeId: id, id, label: args.name || 'JSX Node', name: args.name || 'JSX Node',
        tag: 'div', type: 'node', children: [], html: args.html, jsx: args.jsx,
        computedStyles: {}, props: {}
      });
      return { ok: true, nodeId: id, id, html: args.html };
    },
    writeHtml(args) {
      if (args.nodeId && !nodes.has(args.nodeId)) throw new Error(`Node not found: ${args.nodeId}`);
      const id = args.nodeId || args.id || `html-${nodes.size + 1}`;
      state.writes.push({ id, name: args.name || null, html: args.html, kind: 'html' });
      nodes.set(id, {
        nodeId: id, id, label: args.name || 'HTML Node', name: args.name || 'HTML Node',
        tag: 'div', type: 'node', children: [], html: args.html,
        computedStyles: {}, props: {}
      });
      return { ok: true, nodeId: id, id, html: args.html };
    },
    updateStyles({ nodeId, styles }) {
      const node = nodes.get(nodeId);
      if (!node) throw new Error(`Node not found: ${nodeId}`);
      node.styles = { ...(node.styles || {}), ...styles };
      node.computedStyles = { ...(node.computedStyles || {}), ...styles };
      return { ok: true, nodeId, styles: node.styles };
    },
    setTextContent({ nodeId, text }) {
      const node = nodes.get(nodeId);
      if (!node) throw new Error(`Node not found: ${nodeId}`);
      node.text = text;
      node.textContent = text;
      return { ok: true, nodeId, text };
    },
    renameNodes({ updates }) {
      for (const update of updates) {
        const node = nodes.get(update.nodeId);
        if (!node) throw new Error(`Node not found: ${update.nodeId}`);
        node.label = update.name;
        node.name = update.name;
      }
      return { ok: true, renamed: updates.map((u) => u.nodeId) };
    },
    deleteNodes({ nodeIds }) {
      for (const id of nodeIds) if (!nodes.has(id)) throw new Error(`Node not found: ${id}`);
      for (const id of nodeIds) nodes.delete(id);
      return { ok: true, deleted: nodeIds };
    },
    duplicateNodes({ nodeIds, offsetX = 0, offsetY = 0 }) {
      const newIds = [];
      for (const id of nodeIds) {
        const original = nodes.get(id);
        if (!original) throw new Error(`Node not found: ${id}`);
        const copyId = `${id}-copy-${nodes.size + 1}`;
        nodes.set(copyId, {
          ...JSON.parse(JSON.stringify(original)),
          nodeId: copyId,
          id: copyId,
          label: `${original.label || id} Copy`,
          offsetX,
          offsetY
        });
        newIds.push(copyId);
      }
      return { ok: true, nodeIds: newIds };
    },
    moveNodes(args) {
      for (const id of args.nodeIds) {
        const node = nodes.get(id);
        if (!node) throw new Error(`Node not found: ${id}`);
        if (args.parentId !== undefined) node.parentId = args.parentId;
        if (args.index !== undefined) node.index = args.index;
        if (args.x !== undefined) node.x = args.x;
        if (args.y !== undefined) node.y = args.y;
      }
      return { ok: true, moved: args.nodeIds };
    },
    finishWorkingOnNodes({ nodeIds }) {
      state.calls.push(['finish', nodeIds]);
      return { ok: true, finished: nodeIds };
    },
    writeJsxComponent(args) {
      state.calls.push(['writeJsxComponent', args.componentId, args.name]);
      return { ok: true };
    },
    updateProps({ nodeId, props }) {
      const node = nodes.get(nodeId);
      if (!node) throw new Error(`Node not found: ${nodeId}`);
      node.props = { ...(node.props || {}), ...props };
      return { ok: true, nodeId, props: node.props };
    },
    resetOverrides({ nodeId }) {
      state.calls.push(['resetOverrides', nodeId]);
      return { ok: true, nodeId };
    },
    setComponentLink({ componentId, link }) {
      state.calls.push(['setComponentLink', componentId, link]);
      return { ok: true, componentId, link };
    },
    getJsx({ nodeId }) {
      if (nodeId) {
        const node = nodes.get(nodeId);
        if (!node) throw new Error(`Node not found: ${nodeId}`);
        return node.jsx || `<div>${node.label || nodeId}</div>`;
      }
      return '<div>all</div>';
    },
    exportJsx(args) {
      if (args.nodeId) return adapter.getJsx(args);
      return '<div>exported jsx</div>';
    },
    export(args) {
      return { ok: true, format: args.format || 'html', filename: args.filename || `export.${args.format || 'html'}`, bytes: 1234 };
    },
    exportCombinedPdf(args) {
      return { ok: true, format: 'pdf', pageIds: args.pageIds || doc.pages.map((p) => p.id), filename: args.filename || 'combined.pdf' };
    },

    listResources(args) {
      return { ok: true, resources: [...state.resources.values()], includeArchived: Boolean(args.includeArchived) };
    },
    openFile({ resourceId }) {
      const resource = state.resources.get(resourceId);
      if (!resource) throw new Error(`Resource not found: ${resourceId}`);
      return { ok: true, opened: resource };
    },
    createFile({ name, folderId = null }) {
      const id = `file-${state.resources.size + 1}`;
      const resource = { id, name, type: 'file', parentId: folderId };
      state.resources.set(id, resource);
      return { ok: true, resource };
    },
    createFolder({ name, parentId = null }) {
      const id = `folder-${state.resources.size + 1}`;
      const resource = { id, name, type: 'folder', parentId };
      state.resources.set(id, resource);
      return { ok: true, resource };
    },
    renameResource({ resourceId, name }) {
      const resource = state.resources.get(resourceId);
      if (!resource) throw new Error(`Resource not found: ${resourceId}`);
      resource.name = name;
      return { ok: true, resource };
    },
    moveResources({ resourceIds, targetFolderId }) {
      for (const id of resourceIds) {
        const resource = state.resources.get(id);
        if (!resource) throw new Error(`Resource not found: ${id}`);
        resource.parentId = targetFolderId;
      }
      return { ok: true, moved: resourceIds, targetFolderId };
    },
    archiveResources({ resourceIds }) {
      for (const id of resourceIds) {
        const resource = state.resources.get(id);
        if (!resource) throw new Error(`Resource not found: ${id}`);
        resource.archived = true;
      }
      return { ok: true, archived: resourceIds };
    },
    unarchiveResources({ resourceIds }) {
      for (const id of resourceIds) {
        const resource = state.resources.get(id);
        if (!resource) throw new Error(`Resource not found: ${id}`);
        resource.archived = false;
      }
      return { ok: true, unarchived: resourceIds };
    }
  };

  return { doc, adapter, nodes, state };
}

test('mcp dispatcher validates arguments and never substitutes empty HTML or mutates missing nodes', () => {
  const { doc, adapter, nodes, state } = makeFakeAdapter();
  const dispatcher = createMcpDispatcher(adapter);
  const before = doc.getPage('page1').html;

  for (const [toolName, args] of [
    ['get_node_info', {}],
    ['get_computed_styles', {}],
    ['write_jsx', {}],
    ['write_html', {}],
    ['write_html', { html: '' }],
    ['update_styles', { nodeId: 'n1' }],
    ['set_text_content', { nodeId: 'n1' }],
    ['get_guide', {}],
    ['paper_write_html', { name: 'X' }],
    ['paper_update_styles', { nodeId: 'n1' }],
    ['paper_apply_shader', { nodeId: 'n1' }]
  ]) {
    const result = dispatcher.callTool('s', toolName, args);
    assert.equal(result.isError, true, `${toolName} should reject missing/invalid arguments`);
    assert.ok(result.content[0].text.length > 0);
  }

  const missingStyles = dispatcher.callTool('s', 'update_styles', { nodeId: 'n1', styles: {} });
  assert.equal(missingStyles.isError, true);
  assert.match(textOf(missingStyles), /non-empty object/);
  const missingNode = dispatcher.callTool('s', 'update_styles', { nodeId: 'nope', styles: { color: 'red' } });
  assert.equal(missingNode.isError, true);
  assert.match(textOf(missingNode), /Node not found/);
  const missingTextNode = dispatcher.callTool('s', 'set_text_content', { nodeId: 'nope', text: 'X' });
  assert.equal(missingTextNode.isError, true);
  const missingTargetWrite = dispatcher.callTool('s', 'write_html', { html: '<div>Hi</div>', nodeId: 'nope' });
  assert.equal(missingTargetWrite.isError, true);
  assert.match(textOf(missingTargetWrite), /Node not found/);

  const wrongType = dispatcher.callTool('s', 'update_styles', { nodeId: 'n1', styles: 'red' });
  assert.equal(wrongType.isError, true);
  assert.match(textOf(wrongType), /must be of type object/);

  const unknown = dispatcher.callTool('s', 'no_such_tool', {});
  assert.equal(unknown.isError, true);
  assert.match(textOf(unknown), /Unknown tool/);

  // No empty-HTML fallback happened, no wrong node mutated, no writes occurred.
  assert.equal(doc.getPage('page1').html, before);
  assert.equal(state.writes.length, 0);
  assert.equal(nodes.get('n1').styles, undefined);
  assert.equal(nodes.get('n1').text, 'Hello');
  assert.deepEqual(jsonOf(dispatcher.callTool('s', 'get_basic_info', {})).workingNodes, []);
});

test('mcp dispatcher runs all inspection tools end-to-end', () => {
  const { adapter } = makeFakeAdapter();
  const dispatcher = createMcpDispatcher(adapter);

  const basic = jsonOf(dispatcher.callTool('inspect', 'get_basic_info', {}));
  assert.equal(basic.ok, true);
  assert.equal(basic.name, 'Fake Doc');
  assert.equal(basic.activePage, 'page1');
  assert.equal(basic.counts.pages, 1);
  assert.deepEqual(basic.workingNodes, []);
  assert.equal(basic.pencil.tiltDeg, 34);
  assert.equal(basic.pencil.azimuthDeg, 132);

  const node = jsonOf(dispatcher.callTool('inspect', 'get_node_info', { nodeId: 'n1' }));
  assert.equal(node.nodeId, 'n1');
  assert.equal(node.label, 'Heading');
  assert.equal(node.computedStyles.fontSize, '32px');
  assert.equal(dispatcher.callTool('inspect', 'get_node_info', { nodeId: 'nope' }).isError, true);

  const children = jsonOf(dispatcher.callTool('inspect', 'get_children', { nodeId: 'ab1' }));
  assert.deepEqual(children, ['n1', 'n2']);
  assert.equal(dispatcher.callTool('inspect', 'get_children', { nodeId: 'nope' }).isError, true);

  const summary = jsonOf(dispatcher.callTool('inspect', 'get_tree_summary', {}));
  assert.equal(summary.ok, true);
  assert.equal(summary.count, 3);

  const found = jsonOf(dispatcher.callTool('inspect', 'find_nodes', { query: 'Heading' }));
  assert.equal(found.count, 1);
  assert.equal(found.matches[0].nodeId, 'n1');
  const shaderFound = jsonOf(dispatcher.callTool('inspect', 'find_nodes', { query: 'fluted', shader: 'fluted-glass' }));
  assert.equal(shaderFound.count, 1);
  assert.equal(shaderFound.matches[0].nodeId, 'n2');
  assert.equal(jsonOf(dispatcher.callTool('inspect', 'find_nodes', { query: 'zzz' })).count, 0);

  const selection = jsonOf(dispatcher.callTool('inspect', 'get_selection', {}));
  assert.equal(selection.selected.nodeId, 'n1');
  assert.equal(selection.pencilHover.azimuthDeg, 132);

  const styles = jsonOf(dispatcher.callTool('inspect', 'get_computed_styles', { nodeId: 'n1', properties: ['fontSize', 'missing'] }));
  assert.deepEqual(styles, { nodeId: 'n1', styles: { fontSize: '32px' } });
  assert.equal(dispatcher.callTool('inspect', 'get_computed_styles', { nodeId: 'nope' }).isError, true);

  const fill = jsonOf(dispatcher.callTool('inspect', 'get_fill_image', { nodeId: 'n1' }));
  assert.equal(fill.image.url, 'data:image/png;base64,AAAA');
  const noFill = jsonOf(dispatcher.callTool('inspect', 'get_fill_image', { nodeId: 'n2' }));
  assert.equal(noFill.image, null);
  assert.equal(dispatcher.callTool('inspect', 'get_fill_image', { nodeId: 'nope' }).isError, true);

  const shot = dispatcher.callTool('inspect', 'get_screenshot', { nodeId: 'ab1', format: 'png' });
  assert.ok(isOk(shot));
  assert.equal(shot.content[0].type, 'image');
  assert.equal(shot.content[0].mimeType, 'image/png');
  assert.equal(shot.content[0].data, 'iVBORw0KGgo=');

  const fonts = jsonOf(dispatcher.callTool('inspect', 'get_font_family_info', { fontFamily: 'SF Pro Text' }));
  assert.ok(fonts.fontFamilies.includes('SF Pro Text'));

  // Minimal adapters without native hooks return clean errors instead of crashing.
  const minimal = createMcpDispatcher({ document: adapter.document });
  assert.equal(minimal.callTool('inspect', 'get_screenshot', {}).isError, true);
  assert.match(textOf(minimal.callTool('inspect', 'get_screenshot', {})), /getScreenshot/);
  assert.notEqual(minimal.callTool('inspect', 'get_selection', {}).isError, true);
});

test('mcp dispatcher executes creation/mutation tools and tracks session workingNodes', () => {
  const { adapter, nodes, state, doc } = makeFakeAdapter();
  const dispatcher = createMcpDispatcher(adapter);

  const artboard = jsonOf(dispatcher.callTool('s1', 'create_artboard', { name: 'Hero', width: 390, height: 220 }));
  assert.equal(artboard.ok, true);
  assert.ok(nodes.has(artboard.nodeId));

  const jsx = jsonOf(dispatcher.callTool('s1', 'write_jsx', {
    jsx: '<div style={{ display: "flex", gap: 12 }}><FlutedGlass angle={90} tilt={40} /></div>',
    name: 'Shader Card'
  }));
  assert.equal(jsx.ok, true);
  assert.ok(jsx.html.includes('data-shader="fluted-glass"'));
  assert.ok(jsx.html.includes('data-shader-angle="90"'));
  assert.equal(nodes.get(jsx.nodeId).html, jsx.html);

  const html = jsonOf(dispatcher.callTool('s1', 'write_html', {
    html: '<p>Hello <script>alert(1)</script><span onclick="x">safe</span></p>',
    name: 'HTML Card'
  }));
  assert.equal(html.html.includes('<script'), false);
  assert.equal(html.html.includes('onclick'), false);
  assert.ok(html.html.includes('<span>safe</span>'));

  const updated = jsonOf(dispatcher.callTool('s1', 'update_styles', {
    nodeId: jsx.nodeId,
    styles: { backgroundColor: '#ffffff', padding: 12 }
  }));
  assert.equal(updated.ok, true);
  assert.equal(nodes.get(jsx.nodeId).computedStyles.backgroundColor, '#ffffff');

  const text = jsonOf(dispatcher.callTool('s1', 'set_text_content', { nodeId: 'n1', text: 'Updated heading' }));
  assert.equal(text.ok, true);
  assert.equal(nodes.get('n1').text, 'Updated heading');

  const renamed = jsonOf(dispatcher.callTool('s1', 'rename_nodes', {
    updates: [{ nodeId: 'n1', name: 'Headline' }, { nodeId: 'n2', name: 'CTA' }]
  }));
  assert.deepEqual(renamed.renamed, ['n1', 'n2']);
  assert.equal(nodes.get('n1').label, 'Headline');

  const duplicated = jsonOf(dispatcher.callTool('s1', 'duplicate_nodes', { nodeIds: ['n2'], offsetX: 20, offsetY: 10 }));
  assert.equal(duplicated.nodeIds.length, 1);
  const copyId = duplicated.nodeIds[0];
  assert.ok(nodes.has(copyId));
  assert.equal(nodes.get(copyId).offsetX, 20);

  const moved = jsonOf(dispatcher.callTool('s1', 'move_nodes', { nodeIds: ['n2'], parentId: 'ab1', x: 10, y: 20 }));
  assert.equal(moved.ok, true);
  assert.equal(nodes.get('n2').parentId, 'ab1');
  assert.equal(nodes.get('n2').x, 10);

  const basicBeforeFinish = jsonOf(dispatcher.callTool('s1', 'get_basic_info', {}));
  for (const id of [artboard.nodeId, jsx.nodeId, html.nodeId, 'n1', 'n2', copyId]) {
    assert.ok(basicBeforeFinish.workingNodes.includes(id), `workingNodes should include ${id}`);
  }

  const deleted = jsonOf(dispatcher.callTool('s1', 'delete_nodes', { nodeIds: [copyId] }));
  assert.deepEqual(deleted.deleted, [copyId]);
  assert.equal(nodes.has(copyId), false);
  const afterDelete = jsonOf(dispatcher.callTool('s1', 'get_basic_info', {}));
  assert.equal(afterDelete.workingNodes.includes(copyId), false);

  const finished = jsonOf(dispatcher.callTool('s1', 'finish_working_on_nodes', {}));
  assert.equal(finished.count, 5);
  assert.ok(finished.finished.includes('n1'));
  assert.ok(state.calls.some(([kind, ids]) => kind === 'finish' && ids.includes('n1')));
  assert.deepEqual(jsonOf(dispatcher.callTool('s1', 'get_basic_info', {})).workingNodes, []);

  // removeSession clears working state for that session without affecting another session.
  const secondBoard = jsonOf(dispatcher.callTool('s1', 'create_artboard', { name: 'Again' }));
  const otherBoard = jsonOf(dispatcher.callTool('s2', 'create_artboard', { name: 'Other' }));
  assert.ok(jsonOf(dispatcher.callTool('s1', 'get_basic_info', {})).workingNodes.includes(secondBoard.nodeId));
  dispatcher.removeSession('s1');
  assert.deepEqual(jsonOf(dispatcher.callTool('s1', 'get_basic_info', {})).workingNodes, []);
  assert.ok(jsonOf(dispatcher.callTool('s2', 'get_basic_info', {})).workingNodes.includes(otherBoard.nodeId));

  // Document writes still use exact safe HTML when passed to fallback path.
  assert.ok(doc.getPage('page1').html.includes('ab1'));
});

test('mcp dispatcher handles components, shaders, overrides, exports, pages, tokens, comments, resources', () => {
  const { doc, adapter, nodes, state } = makeFakeAdapter();
  const dispatcher = createMcpDispatcher(adapter);

  const compResult = dispatcher.callTool('c', 'write_jsx_component', {
    jsx: `export function PriceTag({ label = 'Price', compact = false }) {
      return (<span className="price" style={{ display: 'flex', gap: 6 }}>{label}<slot name="detail" /></span>);
    }`
  });
  assert.ok(isOk(compResult), textOf(compResult));
  const comp = jsonOf(compResult);
  assert.equal(comp.componentId, 'price-tag');
  assert.equal(comp.name, 'PriceTag');
  assert.deepEqual(comp.propNames, ['label', 'compact']);
  assert.deepEqual(comp.slots, ['detail']);
  assert.ok(doc.getComponent('price-tag'));

  const gotComp = jsonOf(dispatcher.callTool('c', 'get_jsx_component', { componentId: 'price-tag' }));
  assert.ok(gotComp.jsx.includes('<span className="price"'));
  const exportedComp = textOf(dispatcher.callTool('c', 'export_jsx_component', { name: 'PriceTag', format: 'module' }));
  assert.ok(exportedComp.includes('export function PriceTag'));
  assert.ok(exportedComp.includes('className="price"'));
  assert.equal(dispatcher.callTool('c', 'get_jsx_component', {}).isError, true);
  assert.equal(dispatcher.callTool('c', 'get_jsx_component', { name: 'Nope' }).isError, true);

  // Registered components expand inside write_jsx, including slot children.
  const instanceResult = jsonOf(dispatcher.callTool('c', 'write_jsx', {
    jsx: '<PriceTag label="Hi" compact={true}><b slot="detail">soon</b></PriceTag>',
    name: 'Price Instance'
  }));
  assert.ok(instanceResult.html.includes('data-component-ref="price-tag"'));
  assert.ok(instanceResult.html.includes('<b>soon</b>'));
  assert.ok(instanceResult.html.includes('>Hi<b>soon</b>'));

  // Invalid component module is rejected without registering.
  const badComp = dispatcher.callTool('c', 'write_jsx_component', { jsx: 'function Broken({ x }) { return <div><span></div>; }' });
  assert.equal(badComp.isError, true);
  assert.equal(doc.getComponent('Broken'), null);

  const propsUpdated = jsonOf(dispatcher.callTool('c', 'update_props', { nodeId: 'n2', props: { title: 'New' } }));
  assert.equal(propsUpdated.props.title, 'New');
  assert.equal(nodes.get('n2').props.title, 'New');
  assert.equal(dispatcher.callTool('c', 'update_props', { nodeId: 'missing', props: { title: 'X' } }).isError, true);

  doc.recordOverride('n2', 'title', { color: 'red' });
  const reset = jsonOf(dispatcher.callTool('c', 'reset_overrides', { nodeId: 'n2' }));
  assert.equal(reset.reset, true);
  assert.equal(reset.hadOverrides, true);
  assert.equal(doc.getOverrides('n2'), null);
  assert.ok(state.calls.some(([kind, id]) => kind === 'resetOverrides' && id === 'n2'));

  const linked = jsonOf(dispatcher.callTool('c', 'set_component_link', { componentId: 'price-tag', link: { fileId: 'file-1' } }));
  assert.equal(linked.link.fileId, 'file-1');
  assert.deepEqual(doc.getComponent('price-tag').link, { fileId: 'file-1' });
  assert.equal(dispatcher.callTool('c', 'set_component_link', { componentId: 'nope', link: 'x' }).isError, true);

  // Exports.
  const nodeJsx = textOf(dispatcher.callTool('e', 'get_jsx', { nodeId: 'n1' }));
  assert.ok(nodeJsx.includes('<h1 style='));
  const exportedJsx = textOf(dispatcher.callTool('e', 'export_jsx', { nodeId: 'n1' }));
  assert.ok(exportedJsx.includes('<h1 style='));
  const exported = jsonOf(dispatcher.callTool('e', 'export', { format: 'pdf', filename: 'paper.pdf' }));
  assert.equal(exported.filename, 'paper.pdf');
  const pdf = jsonOf(dispatcher.callTool('e', 'export_combined_pdf', { filename: 'all.pdf' }));
  assert.equal(pdf.format, 'pdf');
  assert.deepEqual(pdf.pageIds, ['page1']);
  assert.equal(dispatcher.callTool('e', 'get_jsx', { nodeId: 'missing' }).isError, true);

  // Pages.
  const pageResult = jsonOf(dispatcher.callTool('p', 'create_page', { name: 'Details', icon: '📄' }));
  assert.equal(pageResult.pageId, 'page2');
  assert.equal(pageResult.page.title, 'Details');
  assert.equal(pageResult.page.icon, '📄');
  const updatedPages = jsonOf(dispatcher.callTool('p', 'update_pages', { updates: [{ id: 'page2', title: 'Details 2', icon: '🔎' }] }));
  assert.deepEqual(updatedPages.updated, ['page2']);
  assert.equal(doc.getPage('page2').title, 'Details 2');
  const dividerResult = jsonOf(dispatcher.callTool('p', 'create_page', { name: 'Divider', divider: true }));
  const arranged = jsonOf(dispatcher.callTool('p', 'arrange_pages', { order: ['page1', 'page2'], removeDividerIds: [dividerResult.pageId] }));
  assert.deepEqual(arranged.pages.map((p) => p.id), ['page1', 'page2']);
  assert.equal(dispatcher.callTool('p', 'update_pages', {}).isError, true);
  assert.equal(dispatcher.callTool('p', 'arrange_pages', {}).isError, true);

  // Tokens.
  const createdTokens = jsonOf(dispatcher.callTool('t', 'create_tokens', {
    tokens: [
      { name: 'color-brand', type: 'color', value: '#81ACEC' },
      { name: 'space-gap', type: 'spacing', value: '12px' }
    ]
  }));
  assert.equal(createdTokens.created.length, 2);
  const jsonTokens = jsonOf(dispatcher.callTool('t', 'get_tokens', { format: 'json' }));
  assert.ok(jsonTokens.some((t) => t.name === 'color-brand'));
  const cssTokens = textOf(dispatcher.callTool('t', 'get_tokens', { format: 'css' }));
  assert.ok(cssTokens.includes('--tok-color-brand: #81ACEC;'));
  const twTokens = textOf(dispatcher.callTool('t', 'get_tokens', { format: 'tailwind', types: ['color'] }));
  assert.ok(twTokens.includes('--color-brand: #81ACEC;'));
  assert.equal(twTokens.includes('spacing-gap'), false);
  const setResult = jsonOf(dispatcher.callTool('t', 'set_tokens', {
    updates: [
      { name: 'color-brand', value: '#FF0000' },
      { name: 'color-ref', type: 'color', value: 'var(--tok-color-brand)' },
      { name: 'space-gap', value: null }
    ]
  }));
  assert.ok(setResult.deleted.includes('space-gap'));
  const byName = new Map(doc.getTokens().map((t) => [t.name, t]));
  assert.equal(byName.get('color-ref').value, '#FF0000');
  assert.equal(byName.has('space-gap'), false);
  assert.equal(dispatcher.callTool('t', 'create_tokens', {}).isError, true);
  assert.equal(dispatcher.callTool('t', 'set_tokens', {}).isError, true);

  // Comments.
  const thread = doc.addThread({ nodeId: 'n1', pageId: 'page1', author: 'Ada', text: 'Check alignment' });
  doc.addReply(thread.id, { author: 'Bob', text: 'Fixed' });
  const listed = jsonOf(dispatcher.callTool('m', 'list_comment_threads', { pageId: 'page1' }));
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, thread.id);
  const fetched = jsonOf(dispatcher.callTool('m', 'get_comment_thread', { threadId: thread.id }));
  assert.equal(fetched.messages.length, 2);
  const authors = jsonOf(dispatcher.callTool('m', 'list_comment_thread_authors', { pageId: 'page1' }));
  assert.deepEqual(authors, ['Ada', 'Bob']);
  const resolved = jsonOf(dispatcher.callTool('m', 'set_comment_thread_status', { threadId: thread.id, status: 'resolved' }));
  assert.equal(resolved.status, 'resolved');
  assert.equal(dispatcher.callTool('m', 'get_comment_thread', { threadId: 'nope' }).isError, true);
  assert.equal(dispatcher.callTool('m', 'set_comment_thread_status', { threadId: thread.id, status: 'openish' }).isError, true);

  // Resources.
  const listedResources = jsonOf(dispatcher.callTool('r', 'list_resources', {}));
  assert.ok(listedResources.resources.some((r) => r.id === 'root'));
  const folder = jsonOf(dispatcher.callTool('r', 'create_folder', { name: 'Icons' }));
  const file = jsonOf(dispatcher.callTool('r', 'create_file', { name: 'logo.svg', folderId: folder.resource.id }));
  const opened = jsonOf(dispatcher.callTool('r', 'open_file', { fileId: file.resource.id }));
  assert.equal(opened.opened.name, 'logo.svg');
  const renamed = jsonOf(dispatcher.callTool('r', 'rename_resource', { resourceId: file.resource.id, name: 'mark.svg' }));
  assert.equal(renamed.resource.name, 'mark.svg');
  const moved = jsonOf(dispatcher.callTool('r', 'move_resources', { resourceIds: [file.resource.id], targetFolderId: 'root' }));
  assert.deepEqual(moved.moved, [file.resource.id]);
  const archived = jsonOf(dispatcher.callTool('r', 'archive_resources', { resourceIds: [file.resource.id] }));
  assert.deepEqual(archived.archived, [file.resource.id]);
  const unarchived = jsonOf(dispatcher.callTool('r', 'unarchive_resources', { resourceIds: [file.resource.id] }));
  assert.deepEqual(unarchived.unarchived, [file.resource.id]);
  assert.equal(dispatcher.callTool('r', 'open_file', {}).isError, true);
  assert.equal(dispatcher.callTool('r', 'move_resources', { resourceIds: [file.resource.id] }).isError, true);

  const minimal = createMcpDispatcher({ document: new PaperDocument() });
  assert.equal(minimal.callTool('r', 'list_resources', {}).isError, true);
  assert.match(textOf(minimal.callTool('r', 'list_resources', {})), /listResources/);
});

test('mcp dispatcher supports legacy paper_* bridge aliases without empty-HTML fallback', () => {
  const doc = new PaperDocument();
  const calls = [];
  const adapter = {
    document: doc,
    mcpGetTree() {
      return JSON.stringify({ ok: true, page: 'page1', count: 1, nodes: [{ nodeId: 'ab1', label: 'Artboard' }] });
    },
    mcpGetSelection() {
      return JSON.stringify({ ok: true, selected: { nodeId: 'n1', label: 'Heading' }, pencilHover: { zMm: 5, tiltDeg: 33, azimuthDeg: 120 } });
    },
    mcpUpsertHtml(id, name, html) {
      calls.push(['write_html', id, name, html]);
      return true;
    },
    mcpUpdateStyles(nodeId, styles) {
      calls.push(['update_styles', nodeId, styles]);
      return true;
    },
    mcpApplyShader(nodeId, shader, angle, tilt) {
      calls.push(['apply_shader', nodeId, shader, angle, tilt]);
      return true;
    }
  };
  const dispatcher = createMcpDispatcher(adapter);

  const tree = jsonOf(dispatcher.callTool('legacy', 'paper_get_tree', {}));
  assert.equal(tree.count, 1);
  assert.equal(tree.nodes[0].nodeId, 'ab1');
  const selection = jsonOf(dispatcher.callTool('legacy', 'paper_get_selection', {}));
  assert.equal(selection.selected.nodeId, 'n1');
  assert.equal(selection.pencilHover.tiltDeg, 33);

  const write = dispatcher.callTool('legacy', 'paper_write_html', {
    id: 'card-1',
    name: 'Legacy Card',
    html: '<div style="color: red">Hi <script>alert(1)</script><a href="javascript:x">bad</a></div>'
  });
  assert.ok(isOk(write), textOf(write));
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'write_html');
  assert.equal(calls[0][1], 'card-1');
  assert.equal(calls[0][2], 'Legacy Card');
  assert.ok(calls[0][3].includes('style="color: red;"'));
  assert.equal(calls[0][3].includes('<script'), false);
  assert.equal(calls[0][3].includes('javascript:'), false);
  assert.ok(calls[0][3].includes('<a>bad</a>'));

  // Missing html is an error and never calls the bridge with <div>Empty</div>.
  const callCount = calls.length;
  const missingHtml = dispatcher.callTool('legacy', 'paper_write_html', { name: 'Nope' });
  assert.equal(missingHtml.isError, true);
  assert.equal(calls.length, callCount);

  const styles = dispatcher.callTool('legacy', 'paper_update_styles', { nodeId: 'n1', styles: { color: 'blue' } });
  assert.ok(isOk(styles));
  assert.deepEqual(calls.at(-1).slice(0, 2), ['update_styles', 'n1']);
  assert.deepEqual(calls.at(-1)[2], { color: 'blue' });

  const shader = dispatcher.callTool('legacy', 'paper_apply_shader', { nodeId: 'n1', shader: 'fluted-glass', angle: 120, tilt: 45 });
  assert.ok(isOk(shader));
  assert.deepEqual(calls.at(-1), ['apply_shader', 'n1', 'fluted-glass', 120, 45]);
  const beforeBadShader = calls.length;
  const badShader = dispatcher.callTool('legacy', 'paper_apply_shader', { nodeId: 'n1', shader: 'bogus-shader' });
  assert.equal(badShader.isError, true);
  assert.match(textOf(badShader), /Unknown shader/);
  assert.equal(calls.length, beforeBadShader);

  // Legacy bridge failure strings become MCP errors.
  const failing = createMcpDispatcher({
    document: new PaperDocument(),
    mcpUpsertHtml() { return 'Nothing was changed. Canvas blocked.'; },
    mcpUpdateStyles() { return 'Nothing was changed. Invalid CSS'; },
    mcpApplyShader() { return 'Node not found'; }
  });
  const blockedWrite = failing.callTool('f', 'paper_write_html', { name: 'Card', html: '<div>Hi</div>' });
  assert.equal(blockedWrite.isError, true);
  assert.match(textOf(blockedWrite), /Nothing was changed/);
  const blockedStyle = failing.callTool('f', 'paper_update_styles', { nodeId: 'n1', styles: { color: 'red' } });
  assert.equal(blockedStyle.isError, true);
  assert.match(textOf(blockedStyle), /Invalid CSS/);
  const blockedShader = failing.callTool('f', 'paper_apply_shader', { nodeId: 'n1', shader: 'warp' });
  assert.equal(blockedShader.isError, true);
  assert.match(textOf(blockedShader), /Node not found/);
});

test('mcp dispatcher fallback document path sanitizes writes and exposes synthetic nodes', () => {
  const doc = new PaperDocument({ name: 'Doc Only' });
  const dispatcher = createMcpDispatcher({ document: doc });

  const written = jsonOf(dispatcher.callTool('d', 'write_html', {
    html: '<div style="display: flex; gap: 8"><script>alert(1)</script>Hello <b onclick="x">there</b></div>',
    name: 'Fallback Card'
  }));
  assert.ok(written.nodeId);
  assert.equal(written.html.includes('<script'), false);
  assert.equal(written.html.includes('onclick'), false);
  assert.ok(doc.getPage('page1').html.includes('Hello <b>there</b>'));
  assert.ok(doc.getPage('page1').html.includes('data-node-id="'));

  const info = jsonOf(dispatcher.callTool('d', 'get_node_info', { nodeId: written.nodeId }));
  assert.equal(info.nodeId, written.nodeId);
  assert.equal(info.label, 'Fallback Card');
  assert.equal(info.type, 'artboard');
  const children = jsonOf(dispatcher.callTool('d', 'get_children', { nodeId: written.nodeId }));
  assert.equal(children.nodeId, written.nodeId);
  assert.deepEqual(children.children, []);

  const updated = jsonOf(dispatcher.callTool('d', 'update_styles', { nodeId: written.nodeId, styles: { opacity: 0.8 } }));
  assert.equal(updated.styles.opacity, 0.8);
  const text = jsonOf(dispatcher.callTool('d', 'set_text_content', { nodeId: written.nodeId, text: 'Changed' }));
  assert.equal(text.text, 'Changed');
  const renamed = jsonOf(dispatcher.callTool('d', 'rename_nodes', { nodeId: written.nodeId, name: 'Renamed' }));
  assert.ok(renamed.renamed.includes(written.nodeId));
  const moved = jsonOf(dispatcher.callTool('d', 'move_nodes', { nodeId: written.nodeId, x: 100, y: 120 }));
  assert.ok(moved.moved.includes(written.nodeId));

  const board = jsonOf(dispatcher.callTool('d', 'create_artboard', { name: 'Second', html: '<p>Body</p>' }));
  assert.ok(doc.getPage('page1').html.includes('Second'));
  assert.ok(jsonOf(dispatcher.callTool('d', 'get_basic_info', {})).workingNodes.includes(board.nodeId));

  const jsxResult = jsonOf(dispatcher.callTool('d', 'write_jsx', { jsx: '<section><FlutedGlass angle={45} tilt={25} /></section>', name: 'Shader' }));
  assert.ok(jsxResult.html.includes('data-shader="fluted-glass"'));
  assert.ok(doc.getPage('page1').html.includes('data-shader="fluted-glass"'));

  const finished = jsonOf(dispatcher.callTool('d', 'finish_working_on_nodes', {}));
  assert.equal(finished.count, 3);
  assert.deepEqual(jsonOf(dispatcher.callTool('d', 'get_basic_info', {})).workingNodes, []);
});

/* ─────────────────────────── attribute names, defaults, ids ─────────────────────────── */

/** The parser answers with a string or an object holding one, depending on the call */
const htmlOf = (jsx, options) => {
  const result = jsxToSafeHtml(jsx, options);
  return typeof result === 'string' ? result : result.html;
};

test('spread props cannot smuggle in attributes through odd names', () => {
  for (const spread of [
    '{" href":"javascript:alert(1)"}', '{" onerror":"alert(1)"}', '{" style":"position:fixed;inset:0"}',
    '{"\\tonclick":"alert(1)"}', '{"x onerror":"alert(1)"}', '{"x/onerror":"alert(1)"}', '{"a=b onclick":"alert(1)"}',
    '{"onError":"alert(1)"}', '{"SRCDOC":"<b>x</b>"}', '{"href":"javascript:alert(1)"}', '{"srcSet":"javascript:alert(1) 1x"}'
  ]) {
    for (const tag of ['a', 'img', 'FlutedGlass']) {
      const html = htmlOf(`<${tag} {...${spread}} />`);
      assert.match(html, /</, `${tag} still renders`);
      assert.doesNotMatch(html, /javascript:|alert|onerror|onclick|srcdoc|position:\s*fixed/i, `${tag} ${spread}`);
    }
  }
  const safe = htmlOf('<a {...{"href":"https://example.com","data-x":"1","aria-label":"Go","style":{"color":"red"}}}>x</a>');
  assert.match(safe, /href="https:\/\/example\.com"/);
  assert.match(safe, /data-x="1"/);
  assert.match(safe, /aria-label="Go"/);
  assert.match(safe, /color:\s*red/);
});

test('srcset keeps safe candidates, data images included, and refuses scripts', () => {
  for (const ok of ['', 'a.png', 'a.png 1x, b.png 2x', 'a.png, b.png 2x', 'data:image/png;base64,AAAA 1x, https://e.com/b.png 2x']) assert.equal(isSafeSrcset(ok), true, ok);
  for (const bad of ['javascript:alert(1)', 'a.png 1x, javascript:alert(1) 2x', 'a.png,javascript:alert(1)', 'data:text/html;base64,AAAA 1x']) assert.equal(isSafeSrcset(bad), false, bad);
});

test('shader tags and guides use the defaults of their own shader', () => {
  const names = Object.fromEntries(Object.entries(SHADER_TAGS).map(([tag, id]) => [id, tag]));
  for (const { id, defaults } of SHADER_CATALOG) {
    const expected = { angle: defaults.angle, tilt: Math.round(defaults.tilt * 100) };
    const html = htmlOf(`<${names[id]} />`);
    assert.match(html, new RegExp(`data-shader-angle="${expected.angle}"`), id);
    assert.match(html, new RegExp(`data-shader-tilt="${expected.tilt}"`), id);
    const guide = getGuide(`components/shaders/${names[id]}`);
    assert.deepEqual(guide.shader.defaults, expected, id);
    assert.equal(guide.props.angle.default, expected.angle);
  }
  assert.match(htmlOf('<Voronoi />'), /data-shader-angle="45"[^>]*data-shader-tilt="55"/);
});

test('instances remember the props they were given, even ones equal to a default', () => {
  const doc = new PaperDocument();
  doc.upsertComponent({ name: 'Card', jsx: '<h1>{title}</h1>', props: { title: 'Hi', n: 3 } });
  const html = jsonOf(createMcpDispatcher({ document: doc }).callTool('o', 'write_jsx', { jsx: '<Card title="Hi" />' })).html;
  assert.match(html, /data-own-props='\{"title":"Hi"\}'/);
  assert.match(html, /data-props='\{"title":"Hi","n":3\}'/);
});

test('a component module is exported with its defaults', () => {
  const { doc, adapter } = makeFakeAdapter();
  const dispatcher = createMcpDispatcher(adapter);
  assert.ok(isOk(dispatcher.callTool('x', 'write_jsx_component', { jsx: 'function Card({ title = "Hi", big = false, n = 3 }) { return <h1>{title}</h1>; }' })));
  const code = textOf(dispatcher.callTool('x', 'export_jsx_component', { name: 'Card', format: 'module' }));
  assert.ok(code.startsWith('export function Card({ title = "Hi", big = false, n = 3 }) {'), code);
  // Reading the export back gives the same defaults
  assert.ok(isOk(dispatcher.callTool('x', 'write_jsx_component', { name: 'Copy', jsx: code })));
  assert.deepEqual({ ...doc.getComponent('Copy').props }, { title: 'Hi', big: false, n: 3 });
});

test('tokens can be renamed by cssVar, and aliases outlive the token they pointed at', () => {
  const doc = new PaperDocument();
  doc.createTokens([
    { name: 'brand', type: 'color', value: '#112233' }, { name: 'accent', type: 'color', aliasOf: 'brand' },
    { name: 'link', type: 'color', aliasOf: 'accent' }, { name: 'other', type: 'color', value: '#FFFFFF' }
  ]);
  const get = (name) => doc.getTokens().find((t) => t.name === name);
  const cssVar = get('brand').cssVar;
  doc.setTokens([{ cssVar, name: 'primary' }]);
  assert.equal(get('brand'), undefined);
  assert.equal(get('primary').cssVar, cssVar);
  assert.equal(get('accent').aliasOf, 'primary');
  assert.throws(() => doc.setTokens([{ cssVar, name: 'other' }]), /already exists/);
  doc.setTokens([{ name: 'primary', value: null }]);
  assert.equal(get('primary'), undefined);
  assert.deepEqual([get('accent').value, get('accent').aliasOf], ['#112233', null]);
  assert.deepEqual([get('link').value, get('link').aliasOf], ['#112233', 'accent']);
});

test('finish_working_on_nodes with nodeIds finishes only those', () => {
  const { adapter } = makeFakeAdapter();
  const passed = [];
  adapter.finishWorkingOnNodes = ({ nodeIds }) => { passed.push(nodeIds); return { ok: true }; };
  const dispatcher = createMcpDispatcher(adapter);
  dispatcher.callTool('f', 'update_styles', { nodeId: 'n1', styles: { opacity: 1 } });
  dispatcher.callTool('f', 'update_styles', { nodeId: 'n2', styles: { opacity: 1 } });
  const working = () => jsonOf(dispatcher.callTool('f', 'get_basic_info', {})).workingNodes;
  assert.deepEqual(working(), ['n1', 'n2']);
  assert.deepEqual(jsonOf(dispatcher.callTool('f', 'finish_working_on_nodes', { nodeIds: ['n1', 'unknown'] })).finished, ['n1']);
  assert.deepEqual(working(), ['n2']);
  assert.deepEqual(jsonOf(dispatcher.callTool('f', 'finish_working_on_nodes', {})).finished, ['n2']);
  assert.deepEqual(working(), []);
  assert.deepEqual(passed, [['n1'], ['n2']]);
});

test('reset_overrides takes nodeId or instanceId, and needs one of them', () => {
  const { doc, adapter } = makeFakeAdapter();
  const dispatcher = createMcpDispatcher(adapter);
  doc.recordOverride('n2', 'title', { color: 'red' });
  assert.equal(jsonOf(dispatcher.callTool('r', 'reset_overrides', { instanceId: 'n2' })).hadOverrides, true);
  assert.equal(doc.getOverrides('n2'), null);
  const neither = dispatcher.callTool('r', 'reset_overrides', {});
  assert.equal(neither.isError, true);
  assert.match(textOf(neither), /nodeId or instanceId/);
});

test('reserved object keys are refused as ids', () => {
  const { doc, adapter } = makeFakeAdapter();
  const dispatcher = createMcpDispatcher(adapter);
  for (const id of ['__proto__', 'constructor', 'prototype']) {
    assert.throws(() => doc.createPage({ id }), /reserved/);
    assert.throws(() => doc.upsertComponent({ id, name: 'Fine', jsx: '<p>x</p>' }), /reserved/);
    assert.throws(() => doc.recordOverride(id, 'part', { text: 'x' }), /reserved/);
    assert.throws(() => doc.recordOverride('n2', id, { text: 'x' }), /reserved/);
    for (const [tool, args] of [
      ['create_page', { name: 'P', id }], ['update_pages', { updates: [{ id, title: 'x' }] }], ['write_html', { html: '<p>x</p>', id }],
      ['write_jsx_component', { id, name: 'Fine', jsx: '<p>x</p>' }], ['reset_overrides', { nodeId: id }]
    ]) {
      const result = dispatcher.callTool('k', tool, args);
      assert.equal(result.isError, true, `${tool} ${id}`);
      assert.match(textOf(result), /reserved/, tool);
    }
  }
  // A component may still be called Prototype: it gets another id
  assert.equal(doc.upsertComponent({ name: 'Prototype', jsx: '<p>x</p>' }).id, 'prototype-component');
  // Files that already hold such a page keep it
  const old = JSON.parse('{"pageMeta":[{"id":"__proto__","title":"Odd"}],"pages":{"__proto__":"<p>kept</p>"}}');
  assert.match(JSON.stringify(PaperDocument.fromJSON(old).toJSON()), /<p>kept<\/p>/);
});

test('a divider page never holds layers', () => {
  const doc = new PaperDocument();
  const page = doc.createPage({ name: 'Real', html: '<p>x</p>' });
  doc.updatePages([{ id: page.id, divider: true, html: '<p>y</p>' }]);
  assert.equal(doc.getPage(page.id).html, '');
  doc.updatePages([{ id: page.id, html: '<p>z</p>' }]);
  assert.equal(doc.getPage(page.id).html, '');
  assert.equal(doc.createPage({ name: 'Line', divider: true, html: '<p>x</p>' }).html, '');
  doc.updatePages([{ id: page.id, divider: false, html: '<p>back</p>' }]);
  assert.equal(doc.getPage(page.id).html, '<p>back</p>');
});
