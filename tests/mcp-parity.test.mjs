import test from 'node:test';
import assert from 'node:assert/strict';

import { GUIDE_TOPICS, SHADER_NAMES, getGuide } from '../WebEngine/src/guides.js';
import { parseJsxToAst, jsxToSafeHtml, parseJsxComponentModule, SHADER_TAGS, SHADER_IDS } from '../WebEngine/src/jsx-parser.js';
import { PaperDocument } from '../WebEngine/src/document.js';
import { tokenProblem } from '../WebEngine/src/mcp-adapter.js';
import { wildcardMatch } from '../WebEngine/src/mcp/results.js';
import { MarkupLayers } from '../WebEngine/src/mcp/markup-layers.js';
import { isSafeSrcset } from '../WebEngine/src/codegen.js';
import { SHADER_CATALOG } from '../WebEngine/src/shaders/gl-engine.js';
import {
  MCP_INSTRUCTIONS,
  CANONICAL_TOOLS,
  LEGACY_TOOLS,
  getServerConfig,
  createMcpDispatcher,
  validateArgs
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
    assert.equal(tool.inputSchema.additionalProperties, tool.name.startsWith('paper_') ? undefined : false, tool.name);
    for (const key of tool.inputSchema.required) {
      assert.ok(Object.prototype.hasOwnProperty.call(tool.inputSchema.properties, key), `${tool.name} required property ${key} missing from properties`);
    }
  }

  // Required-argument parity on the core mutation/guide tools.
  const byName = new Map(CANONICAL_TOOLS.map((t) => [t.name, t]));
  assert.deepEqual(byName.get('write_jsx').inputSchema.required, ['jsx', 'targetNodeId', 'mode']);
  assert.deepEqual(byName.get('write_html').inputSchema.required, ['html', 'targetNodeId', 'mode']);
  assert.deepEqual(byName.get('update_styles').inputSchema.required, ['updates']);
  assert.deepEqual(byName.get('set_text_content').inputSchema.required, ['updates']);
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

test('get_guide covers all canonical topics and all 32 shader prop guides', () => {
  assert.equal(GUIDE_TOPICS.length, 41);
  assert.equal(SHADER_NAMES.length, 32);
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
  assert.equal(SHADER_IDS.length, 32);
});

test('ParticleSystem renders as a shader tag and its guide documents intensity, scale, tintHex and Pencil 2 hover vortex', () => {
  assert.equal(SHADER_TAGS.ParticleSystem, 'particle-system');
  assert.equal(SHADER_NAMES.includes('ParticleSystem'), true);
  const html = jsxToSafeHtml('<ParticleSystem angle={120} tilt={54} speed={1.2} intensity={0.72} scale={1.4} tint="#81ACEC" style={{ height: 150 }} />');
  assert.ok(html.startsWith('<div data-shader="particle-system" data-shader-angle="120" data-shader-tilt="54"'));
  assert.ok(html.includes('data-shader-speed="1.2"'));
  assert.ok(html.includes('data-shader-intensity="0.72"'));
  assert.ok(html.includes('data-shader-scale="1.4"'));
  assert.ok(html.includes('data-shader-tint="#81ACEC"'));
  assert.ok(html.includes('<canvas class="paper-gl-canvas"'));
  const guide = getGuide('components/shaders/ParticleSystem');
  assert.ok(guide);
  assert.equal(guide.topic, 'components/shaders/ParticleSystem');
  assert.equal(guide.shader.id, 'particle-system');
  assert.deepEqual(guide.shader.defaults, { angle: 120, tilt: 54, speed: 1, intensity: 0.72, scale: 1 });
  for (const prop of ['angle', 'tilt', 'speed', 'intensity', 'scale', 'tintHex']) {
    assert.ok(guide.props[prop], `ParticleSystem guide missing prop ${prop}`);
    assert.ok(guide.content.includes(prop), `ParticleSystem guide content missing ${prop}`);
  }
  assert.match(guide.content, /Pencil 2 hover vortex/i);
  assert.match(guide.content, /vortex attraction/i);
  assert.ok(GUIDE_TOPICS.includes('components/shaders/ParticleSystem'));
  const shaderIndex = getGuide('components/shaders');
  assert.ok(shaderIndex.content.includes('<ParticleSystem />'));
  assert.match(shaderIndex.content, /32 canonical shader tags/);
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
  // New pages go right after the active one
  assert.deepEqual(doc.pages.map((p) => p.id), ['page1', four.id, divider.id, 'page2']);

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
    { name: 'space-alias', type: 'spacing', value: 'var(--color-accent)' },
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
  assert.ok(css.includes('--color-accent: #123456;'));
  assert.ok(css.includes('--color-link: #123456;'));
  assert.ok(css.includes('--radius-alias: 18px;'));
  const tailwind = doc.getTokens({ format: 'tailwind' });
  assert.match(tailwind, /^@theme \{/);
  assert.ok(tailwind.includes('--color-accent: #123456;'));
  assert.ok(tailwind.includes('--color-link: #123456;'));
  assert.ok(tailwind.includes('--radius-card: 18px;'));
  assert.ok(tailwind.includes('--spacing-gap: 12px;'));
  assert.ok(tailwind.includes('--text-display: 40px;'));
  assert.ok(doc.toCssVars().includes('--space-gap: 12px;'));
  assert.equal(doc.getCssVarsMap()['--radius-card'], '18px');
  assert.throws(() => doc.getTokens({ format: 'xml' }), /Unknown token format/);

  // Deletion when value is null or empty string.
  const del = doc.setTokens([
    { name: 'radius-alias', value: null },
    { name: 'text-display', value: '' }
  ]);
  assert.deepEqual(del.deleted.sort(), ['radius-alias', 'text-display']);
  assert.equal(doc.getTokens().find((t) => t.name === 'radius-alias'), undefined);
  assert.equal(doc.getTokens().find((t) => t.name === 'text-display'), undefined);
  assert.ok(!doc.getTokens({ format: 'css' }).includes('--text-display'));

  // Circular alias rollback, unknown alias target and duplicate name errors.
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

/** An adapter with a canvas made of plain objects. Its hooks take the arguments of the tools and answer the way McpAdapter does. */
function makeFakeAdapter() {
  const doc = new PaperDocument({ name: 'Fake Doc' });
  doc.setPageHtml('page1', '<div data-node-id="ab1"></div>');
  const nodes = new Map([
    ['ab1', { nodeId: 'ab1', name: 'Artboard', type: 'artboard', children: ['n1', 'n2'], styles: {}, props: {} }],
    ['n1', { nodeId: 'n1', name: 'Heading', type: 'text', text: 'Hello', children: [], jsx: '<h1 style={{ fontSize: 32 }}>Hello</h1>', styles: { fontSize: '32px' }, image: { mimeType: 'image/png', data: 'AAAA' } }],
    ['n2', { nodeId: 'n2', name: 'Button', type: 'shader', children: [], shader: 'fluted-glass', props: { title: 'Old' }, styles: {} }]
  ]);
  const state = { calls: [], resources: new Map([['root', { id: 'root', name: 'Project', type: 'folder', parentId: null }]]) };
  const get = (id) => {
    if (!nodes.has(id)) throw new Error(`Node not found: ${id}`);
    return nodes.get(id);
  };
  const resource = (id) => {
    if (!state.resources.has(id)) throw new Error(`Resource not found: ${id}`);
    return state.resources.get(id);
  };
  const addResource = (type, { name = 'Untitled', parentId = null, cloneFileId }) => {
    const made = { id: `${type}-${state.resources.size + 1}`, name, type, parentId, ...(cloneFileId && { cloneFileId }) };
    state.resources.set(made.id, made);
    return { ok: true, resource: made };
  };
  const each = (ids, key, read) => ({ ok: true, [key]: ids.filter((id) => nodes.has(id)).map((id) => read(nodes.get(id))), notFound: ids.filter((id) => !nodes.has(id)) });
  const write = (kind) => (args) => {
    state.calls.push([kind, args]);
    if (!doc.getPage(args.targetNodeId)) get(args.targetNodeId);
    const nodeId = `${kind}-${nodes.size + 1}`;
    nodes.set(nodeId, { nodeId, name: 'New', type: 'frame', children: [], html: args.html, styles: {}, props: {} });
    if (args.mode === 'replace') nodes.delete(args.targetNodeId);
    return { ok: true, nodeId, nodeIds: [nodeId], html: args.html };
  };

  const adapter = {
    document: doc,
    pencilTelemetry: { hoverMm: 6.5, tiltDeg: 34, azimuthDeg: 132, force: 0.42 },
    getNodeInfo: ({ nodeIds }) => each(nodeIds, 'nodes', (node) => ({ ...node })),
    getChildren: ({ nodeIds }) => each(nodeIds, 'parents', (node) => ({ nodeId: node.nodeId, children: node.children })),
    getTreeSummary: ({ nodeIds, depth }) => ({ ...each(nodeIds, 'summaries', ({ nodeId, name }) => ({ nodeId, name })), depth }),
    findNodes: (args) => {
      state.calls.push(['find', args]);
      const found = [...nodes.values()].filter((node) => node.name === args.name);
      return { ok: true, count: found.length, nodes: found };
    },
    getSelection: () => ({ ok: true, selected: get('n1'), pencilHover: { active: true, zMm: 4.2, tiltDeg: 36, azimuthDeg: 132 } }),
    getComputedStyles: ({ nodeIds }) => each(nodeIds, 'nodes', ({ nodeId, styles }) => ({ nodeId, styles })),
    getFillImage: ({ nodeId }) => ({ ok: true, nodeId, image: get(nodeId).image ?? null }),
    getScreenshot: ({ nodeId }) => ({ mimeType: 'image/png', base64: 'iVBORw0KGgo=', width: 390, height: 844, nodeId }),
    getFontFamilyInfo: ({ familyNames }) => ({ ok: true, families: familyNames.map((family) => ({ family, available: true })) }),

    createArtboard({ name, styles }) {
      const nodeId = `ab-${nodes.size + 1}`;
      nodes.set(nodeId, { nodeId, name, type: 'artboard', children: [], styles, props: {} });
      return { ok: true, nodeId };
    },
    writeJsx: write('jsx'),
    writeHtml: write('html'),
    updateStyles({ updates }) {
      for (const { nodeIds, styles } of updates) for (const id of nodeIds) Object.assign(get(id).styles, styles);
      return { ok: true };
    },
    setTextContent({ updates }) {
      for (const { nodeId, html } of updates) get(nodeId).text = html;
      return { ok: true };
    },
    renameNodes({ updates }) {
      for (const { nodeId, name } of updates) get(nodeId).name = name;
      return { ok: true, renamed: updates.map((update) => update.nodeId) };
    },
    deleteNodes({ nodeIds }) {
      nodeIds.forEach(get);
      for (const id of nodeIds) nodes.delete(id);
      return { ok: true, deleted: nodeIds };
    },
    duplicateNodes({ nodes: sources }) {
      const nodeIds = sources.map(({ id, parentId }) => {
        const nodeId = `${id}-copy-${nodes.size + 1}`;
        nodes.set(nodeId, { ...structuredClone(get(id)), nodeId, parentId });
        return nodeId;
      });
      return { ok: true, nodeIds };
    },
    moveNodes({ moves }) {
      for (const { nodeId, ...place } of moves) get(nodeId).place = place;
      return { ok: true, results: moves };
    },
    finishWorkingOnNodes({ nodeIds }) { state.calls.push(['finish', nodeIds]); return { ok: true }; },
    writeJsxComponent(args) { state.calls.push(['component', args]); return { ok: true }; },
    updateProps({ updates }) {
      for (const { nodeIds, props = {}, resetProps = [] } of updates) {
        for (const id of nodeIds) {
          Object.assign(get(id).props, props);
          for (const key of resetProps) delete get(id).props[key];
        }
      }
      return { ok: true };
    },
    resetOverrides({ nodeIds }) { state.calls.push(['reset', nodeIds]); return { ok: true }; },
    setComponentLink({ componentId, link }) { state.calls.push(['link', componentId, link]); return { ok: true }; },
    getJsx: ({ nodeId }) => get(nodeId).jsx,
    exportJsx: ({ nodeId }) => get(nodeId).jsx,
    export: (args) => ({ ok: true, exported: args.nodes }),
    exportCombinedPdf: ({ nodeIds }) => ({ ok: true, format: 'pdf', nodeIds }),

    listResources: ({ parentId = null, includeArchived = false }) => ({ ok: true, resources: [...state.resources.values()].filter((item) => item.parentId === parentId && (includeArchived || !item.archived)) }),
    openFile: ({ fileId, pageId }) => ({ ok: true, opened: resource(fileId), pageId }),
    createFile: (args) => addResource('file', args),
    createFolder: (args) => addResource('folder', args),
    renameResource({ resourceId, name }) { resource(resourceId).name = name; return { ok: true, resource: resource(resourceId) }; },
    moveResources({ resourceIds, parentId }) { for (const id of resourceIds) resource(id).parentId = parentId; return { ok: true, moved: resourceIds }; },
    archiveResources({ resourceIds }) { for (const id of resourceIds) resource(id).archived = true; return { ok: true, archived: resourceIds }; },
    unarchiveResources({ resourceIds }) { for (const id of resourceIds) resource(id).archived = false; return { ok: true, unarchived: resourceIds }; }
  };
  return { doc, adapter, nodes, state };
}

/** Calls tools in one session. ok() expects success and parses JSON answers, fails() expects an error that matches. */
function client(adapter, session = 's') {
  const dispatcher = createMcpDispatcher(adapter);
  const raw = (name, args = {}) => dispatcher.callTool(session, name, args);
  return {
    dispatcher,
    raw,
    ok(name, args) {
      const result = raw(name, args);
      assert.ok(isOk(result), `${name}: ${textOf(result)}`);
      try { return JSON.parse(textOf(result)); } catch { return textOf(result); }
    },
    fails(name, args, pattern) {
      const result = raw(name, args);
      assert.equal(result.isError, true, `${name} ${JSON.stringify(args)} should fail`);
      assert.match(textOf(result), pattern, name);
    }
  };
}

/* ─────────────────────────── parity with Paper Desktop 0.5.20 ─────────────────────────── */

/** What Paper Desktop lists for each tool: its properties, with "!" after the required ones. fileId is optional here, except to open a file. */
const DESKTOP = {
  get_basic_info: 'fileId pageId', get_node_info: 'fileId nodeIds!', get_children: 'fileId nodeIds!', get_tree_summary: 'fileId nodeIds! depth',
  find_nodes: 'fileId name textValue filters componentId nodeId pageId', get_selection: 'fileId', get_computed_styles: 'fileId nodeIds!',
  get_fill_image: 'fileId nodeId!', get_screenshot: 'fileId nodeId! region scale', get_font_family_info: 'fileId familyNames!',
  create_artboard: 'fileId name! styles! pageId', write_jsx: 'fileId jsx! targetNodeId! mode! slot', write_html: 'fileId html! targetNodeId! mode!',
  update_styles: 'fileId updates!', set_text_content: 'fileId updates!', rename_nodes: 'fileId updates!', delete_nodes: 'fileId nodeIds!',
  duplicate_nodes: 'fileId nodes!', move_nodes: 'fileId moves!', finish_working_on_nodes: 'fileId nodeIds',
  write_jsx_component: 'fileId jsx! componentId', get_jsx_component: 'fileId componentId!', export_jsx_component: 'fileId componentId!',
  update_props: 'fileId updates!', reset_overrides: 'fileId nodeIds!', set_component_link: 'fileId componentId! link!',
  get_jsx: 'fileId nodeId! styles includeRootPositioning expandInstances', export_jsx: 'fileId nodeId! styles', export: 'fileId nodes! type pageId',
  export_combined_pdf: 'fileId nodeIds!', create_page: 'fileId name icon', update_pages: 'fileId updates!', arrange_pages: 'fileId order! removeDividerIds',
  get_tokens: 'fileId format types namePattern', create_tokens: 'fileId tokens!', set_tokens: 'fileId tokens!',
  list_comment_threads: 'fileId status pageId currentPageOnly nodeId search searchScope threadAuthorUserId participantUserId sortField sortDirection limit offset previewLength',
  get_comment_thread: 'fileId commentThreadId!', list_comment_thread_authors: 'fileId pageId', set_comment_thread_status: 'fileId commentThreadId! status!',
  list_resources: 'parentId includeArchived limit', open_file: 'fileId! pageId', create_file: 'name parentId cloneFileId', create_folder: 'name parentId',
  rename_resource: 'resourceId! name!', move_resources: 'resourceIds! parentId!', archive_resources: 'resourceIds!', unarchive_resources: 'resourceIds!',
  get_guide: 'topic!'
};

test('every canonical tool takes the arguments Paper Desktop lists, with a title and annotations', () => {
  assert.deepEqual(Object.keys(DESKTOP), CANONICAL_NAMES);
  for (const { name, inputSchema } of CANONICAL_TOOLS) {
    const expected = DESKTOP[name].split(' ');
    assert.deepEqual(Object.keys(inputSchema.properties).sort(), expected.map((key) => key.replace('!', '')).sort(), name);
    assert.deepEqual([...inputSchema.required].sort(), expected.filter((key) => key.endsWith('!')).map((key) => key.slice(0, -1)).sort(), name);
  }
  const listed = createMcpDispatcher({ document: new PaperDocument() }).listTools();
  assert.equal(listed.length, 54);
  for (const tool of [...listed, ...getServerConfig().tools]) {
    assert.ok(tool.title?.trim(), `${tool.name} has a title`);
    assert.deepEqual(Object.keys(tool.annotations).sort(), ['destructiveHint', 'openWorldHint', 'readOnlyHint'], tool.name);
    for (const hint of Object.values(tool.annotations)) assert.equal(typeof hint, 'boolean', tool.name);
    assert.ok(!(tool.annotations.readOnlyHint && tool.annotations.destructiveHint), tool.name);
  }
  const hint = (name) => listed.find((tool) => tool.name === name).annotations;
  assert.equal(hint('get_node_info').readOnlyHint, true);
  assert.equal(hint('update_styles').readOnlyHint, false);
  assert.equal(hint('delete_nodes').destructiveHint, true);
});

test('validateArgs covers the JSON Schema keywords tool schemas use, at any depth', () => {
  const cases = [
    [{ type: 'string' }, 'a', 1], [{ type: ['string', 'null'] }, null, 1], [{ type: 'integer' }, 2, 2.5], [{ type: 'number' }, 2.5, NaN],
    [{ enum: ['a', 'b'] }, 'b', 'c'], [{ const: 'x' }, 'x', 'y'], [{ minimum: 1, maximum: 3 }, 3, 4], [{ minimum: 1 }, 1, 0],
    [{ exclusiveMinimum: 0 }, 0.1, 0], [{ type: 'string', minLength: 2 }, 'ab', 'a'], [{ type: 'string', maxLength: 2 }, 'ab', 'abc'],
    [{ type: 'string', pattern: '^\\d+x$' }, '2x', '2'], [{ type: 'array', minItems: 1 }, [1], []], [{ type: 'array', maxItems: 1 }, [1], [1, 2]],
    [{ type: 'array', items: { type: 'object', required: ['id'] } }, [{ id: 1 }], [{ id: 1 }, {}]],
    [{ type: 'object', properties: { a: {} }, additionalProperties: false }, { a: 1 }, { b: 1 }],
    [{ type: 'object', additionalProperties: { type: 'number' } }, { b: 1 }, { b: '1' }],
    [{ type: 'object', propertyNames: { pattern: '^--' } }, { '--a': 1 }, { a: 1 }],
    [{ anyOf: [{ type: 'string' }, { type: 'null' }] }, null, 3], [{ oneOf: [{ type: 'number' }, { type: 'integer' }] }, 1.5, 1],
    [{ $ref: '#/$defs/tree', $defs: { tree: { type: 'object', properties: { kid: { $ref: '#/$defs/tree' } }, additionalProperties: false } } }, { kid: { kid: {} } }, { kid: { kid: { no: 1 } } }]
  ];
  for (const [schema, good, bad] of cases) {
    assert.equal(validateArgs(schema, good), null, JSON.stringify([schema, good]));
    assert.equal(typeof validateArgs(schema, bad), 'string', JSON.stringify([schema, bad]));
  }
});

test('nested arguments that Desktop would refuse are refused, and the message names them', () => {
  const { adapter, nodes, state } = makeFakeAdapter();
  const { fails } = client(adapter);
  const before = JSON.stringify([...nodes]);
  for (const [name, args, pattern] of [
    ['update_styles', { updates: { nodeIds: ['n1'], styles: { gap: 1 } } }, /"updates" must be of type array/],
    ['update_styles', { updates: [{ nodeIds: ['n1'] }] }, /updates\[0\]\.styles/],
    ['update_styles', { updates: [{ nodeId: 'n1', styles: { gap: 1 } }] }, /updates\[0\]/],
    ['update_styles', { updates: [{ nodeIds: ['n1'], styles: { gap: { px: 1 } } }] }, /styles\.gap/],
    ['set_text_content', { updates: [{ nodeId: 'n1', text: 'x' }] }, /updates\[0\]/],
    ['duplicate_nodes', { nodes: ['n1'] }, /nodes\[0\]/],
    ['duplicate_nodes', { nodes: [{ id: 'n1', offsetX: 4 }] }, /offsetX/],
    ['move_nodes', { moves: [] }, /moves/],
    ['move_nodes', { moves: [{ nodeId: 'n1' }] }, /moves\[0\]/],
    ['move_nodes', { moves: [{ nodeId: 'n1', before: 'n2', after: 'ab1' }] }, /moves\[0\]/],
    ['move_nodes', { moves: [{ nodeId: 'n1', parentId: 'ab1', index: -1 }] }, /moves\[0\]/],
    ['update_props', { updates: [{ nodeIds: ['n2'], props: { title: 'x' }, extra: 1 }] }, /updates\[0\]/],
    ['write_jsx', { jsx: '<p>x</p>', targetNodeId: 'n1', mode: 'append' }, /mode/],
    ['write_html', { html: '<p>x</p>', targetNodeId: 'n1', mode: 'replace', name: 'X' }, /name/],
    ['create_artboard', { name: 'X', width: 100 }, /styles|width/],
    ['create_artboard', { name: 'X', styles: { width: '100px' } }, /styles\.height/],
    ['find_nodes', { query: 'x' }, /query/],
    ['export', { nodes: { n1: [{ format: 'gif', scale: '1x' }] } }, /nodes/],
    ['create_tokens', { tokens: [{ type: 'color', name: 'primary', value: 'red' }] }, /tokens\[0\]\.name/],
    ['set_component_link', { componentId: 'card', link: { filePath: 'a.tsx' } }, /link/],
    ['get_screenshot', { nodeId: 'n1', region: { x: 0, y: 0, width: 0, height: 5 } }, /region\.width/],
    ['list_comment_threads', { limit: 201 }, /limit/],
    ['get_node_info', { nodeIds: ['n1'], nope: true }, /nope/]
  ]) fails(name, args, pattern);
  assert.equal(JSON.stringify([...nodes]), before);
  assert.deepEqual(state.calls, []);
});

test('mcp dispatcher validates arguments and never substitutes empty HTML or mutates missing nodes', () => {
  const { doc, adapter, nodes, state } = makeFakeAdapter();
  const { ok, fails } = client(adapter);
  const before = doc.getPage('page1').html;

  for (const [toolName, args] of [
    ['get_node_info', {}], ['get_computed_styles', {}], ['write_jsx', {}], ['write_html', {}],
    ['write_html', { html: '', targetNodeId: 'ab1', mode: 'insert-children' }],
    ['update_styles', {}], ['set_text_content', {}], ['get_guide', {}],
    ['paper_write_html', { name: 'X' }], ['paper_update_styles', { nodeId: 'n1' }], ['paper_apply_shader', { nodeId: 'n1' }]
  ]) fails(toolName, args, /./);

  fails('update_styles', { updates: [{ nodeIds: ['n1'], styles: {} }] }, /non-empty object/);
  fails('update_styles', { updates: [{ nodeIds: ['nope'], styles: { color: 'red' } }] }, /Node not found/);
  fails('set_text_content', { updates: [{ nodeId: 'nope', html: 'X' }] }, /Node not found/);
  fails('write_html', { html: '<div>Hi</div>', targetNodeId: 'nope', mode: 'insert-children' }, /Node not found/);
  fails('update_styles', { updates: [{ nodeIds: ['n1'], styles: 'red' }] }, /must be of type object/);
  fails('no_such_tool', {}, /Unknown tool/);

  // No empty-HTML fallback happened, no wrong node mutated, no writes occurred.
  assert.equal(doc.getPage('page1').html, before);
  assert.equal(nodes.size, 3);
  assert.ok(state.calls.every(([kind]) => kind === 'html'));
  assert.deepEqual(nodes.get('n1').styles, { fontSize: '32px' });
  assert.equal(nodes.get('n1').text, 'Hello');
  assert.deepEqual(ok('get_basic_info').workingNodes, []);
});

test('mcp dispatcher runs all inspection tools end-to-end', () => {
  const { adapter, state } = makeFakeAdapter();
  const { ok, fails, raw } = client(adapter);

  const basic = ok('get_basic_info', { fileId: 'any', pageId: 'page1' });
  assert.equal(basic.ok, true);
  assert.equal(basic.name, 'Fake Doc');
  assert.equal(basic.activePage, 'page1');
  assert.equal(basic.counts.pages, 1);
  assert.deepEqual(basic.workingNodes, []);
  assert.equal(basic.pencil.tiltDeg, 34);
  assert.equal(basic.pencil.azimuthDeg, 132);

  const info = ok('get_node_info', { nodeIds: ['n1', 'nope'] });
  assert.deepEqual(info.nodes.map((n) => n.name), ['Heading']);
  assert.deepEqual(info.notFound, ['nope']);
  assert.deepEqual(ok('get_children', { nodeIds: ['ab1'] }).parents[0].children, ['n1', 'n2']);
  const summary = ok('get_tree_summary', { nodeIds: ['ab1', 'gone'], depth: 2 });
  assert.deepEqual([summary.summaries.length, summary.notFound, summary.depth], [1, ['gone'], 2]);

  const search = { name: 'Heading', filters: [{ styleName: 'fontSize' }], componentId: 'c', nodeId: 'ab1', pageId: 'page1', textValue: 'H*' };
  assert.equal(ok('find_nodes', search).nodes[0].nodeId, 'n1');
  assert.deepEqual(state.calls.at(-1), ['find', search]);
  assert.equal(ok('find_nodes', { name: 'zzz' }).count, 0);

  const selection = ok('get_selection');
  assert.equal(selection.selected.nodeId, 'n1');
  assert.equal(selection.pencilHover.azimuthDeg, 132);
  assert.deepEqual(ok('get_computed_styles', { nodeIds: ['n1'] }).nodes, [{ nodeId: 'n1', styles: { fontSize: '32px' } }]);

  const fill = raw('get_fill_image', { nodeId: 'n1' });
  assert.deepEqual(fill.content[0], { type: 'image', data: 'AAAA', mimeType: 'image/png' });
  assert.equal(ok('get_fill_image', { nodeId: 'n2' }).image, null);
  fails('get_fill_image', { nodeId: 'nope' }, /not found/);

  const shot = raw('get_screenshot', { nodeId: 'ab1', scale: 2, region: { x: 0, y: 0, width: 10, height: 10 } });
  assert.deepEqual(shot.content[0], { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' });
  assert.deepEqual(ok('get_font_family_info', { familyNames: ['Inter', 'SF Pro Text'] }).families.map((f) => f.family), ['Inter', 'SF Pro Text']);

  // Minimal adapters without native hooks return clean errors instead of crashing.
  const minimal = client({ document: adapter.document });
  minimal.fails('get_screenshot', { nodeId: 'ab1' }, /getScreenshot/);
  minimal.ok('get_selection');
});

test('mcp dispatcher executes creation/mutation tools and tracks session workingNodes', () => {
  const { adapter, nodes, state } = makeFakeAdapter();
  const { ok, dispatcher } = client(adapter, 's1');
  const working = () => ok('get_basic_info').workingNodes;

  const artboard = ok('create_artboard', { name: 'Hero', styles: { width: '390px', height: '220px', gap: 8 } });
  assert.equal(nodes.get(artboard.nodeId).styles.gap, 8);
  const jsx = ok('write_jsx', { jsx: '<div style={{ display: "flex", gap: 12 }}><FlutedGlass angle={90} tilt={40} /></div>', targetNodeId: 'ab1', mode: 'insert-children' });
  assert.ok(jsx.html.includes('data-shader="fluted-glass"'));
  assert.ok(jsx.html.includes('data-shader-angle="90"'));
  assert.deepEqual([state.calls.at(-1)[1].targetNodeId, state.calls.at(-1)[1].mode], ['ab1', 'insert-children']);
  const html = ok('write_html', { html: '<p>Hello <script>alert(1)</script><span onclick="x">safe</span></p>', targetNodeId: 'page1', mode: 'insert-children' });
  assert.doesNotMatch(html.html, /<script|onclick/);
  assert.ok(html.html.includes('<span>safe</span>'));

  ok('update_styles', { updates: [{ nodeIds: [jsx.nodeId, 'n2'], styles: { backgroundColor: '#ffffff', padding: 12 } }, { nodeIds: ['n1'], styles: { color: 'red' } }] });
  assert.equal(nodes.get(jsx.nodeId).styles.backgroundColor, '#ffffff');
  assert.equal(nodes.get('n2').styles.padding, 12);
  assert.equal(nodes.get('n1').styles.color, 'red');
  ok('set_text_content', { updates: [{ nodeId: 'n1', html: 'Updated heading' }] });
  assert.equal(nodes.get('n1').text, 'Updated heading');
  assert.deepEqual(ok('rename_nodes', { updates: [{ nodeId: 'n1', name: 'Headline' }, { nodeId: 'n2', name: 'CTA' }] }).renamed, ['n1', 'n2']);
  const [copyId] = ok('duplicate_nodes', { nodes: [{ id: 'n2', parentId: 'ab1' }] }).nodeIds;
  assert.equal(nodes.get(copyId).parentId, 'ab1');
  ok('move_nodes', { moves: [{ nodeId: 'n2', parentId: 'ab1', index: 0 }, { nodeId: 'n1', after: 'n2' }] });
  assert.deepEqual([nodes.get('n2').place, nodes.get('n1').place], [{ parentId: 'ab1', index: 0 }, { after: 'n2' }]);

  for (const id of [artboard.nodeId, jsx.nodeId, html.nodeId, 'n1', 'n2', copyId]) assert.ok(working().includes(id), `workingNodes should include ${id}`);
  assert.deepEqual(ok('delete_nodes', { nodeIds: [copyId] }).deleted, [copyId]);
  assert.equal(nodes.has(copyId), false);
  assert.equal(working().includes(copyId), false);
  ok('write_html', { html: '<p>x</p>', targetNodeId: html.nodeId, mode: 'replace' });
  assert.equal(working().includes(html.nodeId), false, 'what was replaced is gone');

  const finished = ok('finish_working_on_nodes');
  assert.equal(finished.count, 5);
  assert.ok(finished.finished.includes('n1'));
  assert.ok(state.calls.some(([kind, ids]) => kind === 'finish' && ids.includes('n1')));
  assert.deepEqual(working(), []);

  // removeSession clears working state for that session without affecting another session.
  const styles = { width: '10px', height: '10px' };
  const second = ok('create_artboard', { name: 'Again', styles });
  const other = jsonOf(dispatcher.callTool('s2', 'create_artboard', { name: 'Other', styles }));
  assert.ok(working().includes(second.nodeId));
  dispatcher.removeSession('s1');
  assert.deepEqual(working(), []);
  assert.deepEqual(jsonOf(dispatcher.callTool('s2', 'get_basic_info', {})).workingNodes, [other.nodeId]);
});

test('mcp dispatcher handles components, props, overrides, links and exports', () => {
  const { doc, adapter, nodes, state } = makeFakeAdapter();
  const { ok, fails } = client(adapter);

  const comp = ok('write_jsx_component', {
    jsx: `export function PriceTag({ label = 'Price', compact = false }) {
      return (<span className="price" style={{ display: 'flex', gap: 6 }}>{label}<slot name="detail" /></span>);
    }`
  });
  assert.equal(comp.componentId, 'price-tag');
  assert.equal(comp.name, 'PriceTag');
  assert.deepEqual(comp.propNames, ['label', 'compact']);
  assert.deepEqual(comp.slots, ['detail']);
  assert.ok(doc.getComponent('price-tag'));
  assert.equal(state.calls.at(-1)[1].componentId, 'price-tag');
  assert.ok(ok('get_jsx_component', { componentId: 'price-tag' }).jsx.includes('<span className="price"'));
  const code = ok('export_jsx_component', { componentId: 'price-tag' });
  assert.ok(code.includes('export function PriceTag'));
  assert.ok(code.includes('className="price"'));
  fails('get_jsx_component', {}, /componentId/);
  fails('get_jsx_component', { componentId: 'Nope' }, /not found/);
  fails('write_jsx_component', { componentId: 'nope', jsx: '<p>x</p>' }, /not found/);

  // Registered components expand inside write_jsx, including slot children.
  const instance = ok('write_jsx', { jsx: '<PriceTag label="Hi" compact={true}><b slot="detail">soon</b></PriceTag>', targetNodeId: 'page1', mode: 'insert-children' });
  assert.ok(instance.html.includes('data-component-ref="price-tag"'));
  assert.ok(instance.html.includes('>Hi<b>soon</b>'));

  // Invalid component module is rejected without registering, and a refused change is taken back.
  fails('write_jsx_component', { jsx: 'function Broken({ x }) { return <div><span></div>; }' }, /Invalid component source/);
  assert.equal(doc.getComponent('Broken'), null);
  const refusing = client({ ...adapter, writeJsxComponent: () => ({ ok: false, error: 'No canvas' }) });
  refusing.fails('write_jsx_component', { componentId: 'price-tag', jsx: '<i>{label}</i>' }, /No canvas/);
  assert.match(doc.getComponent('price-tag').jsx, /<span/);

  ok('update_props', { updates: [{ nodeIds: ['n2'], props: { title: 'New', size: 2 } }] });
  ok('update_props', { updates: [{ nodeIds: ['n2'], resetProps: ['size'] }] });
  assert.deepEqual(nodes.get('n2').props, { title: 'New' });
  fails('update_props', { updates: [{ nodeIds: ['missing'], props: { title: 'X' } }] }, /not found/);
  fails('update_props', { updates: [{ nodeIds: ['n2'] }] }, /props/);

  const link = { exportName: 'PriceTag', importSource: '@acme/ui', version: '1.2.0' };
  assert.deepEqual(ok('set_component_link', { componentId: 'price-tag', link }).link, link);
  assert.deepEqual(doc.getComponent('price-tag').link, link);
  assert.equal(ok('set_component_link', { componentId: 'price-tag', link: null }).link, null);
  assert.equal(doc.getComponent('price-tag').link, null);
  fails('set_component_link', { componentId: 'nope', link: null }, /not found/);

  assert.ok(ok('get_jsx', { nodeId: 'n1', styles: 'inline', includeRootPositioning: true, expandInstances: true }).includes('<h1 style='));
  assert.ok(ok('export_jsx', { nodeId: 'n1', styles: 'tailwind' }).includes('<h1 style='));
  fails('get_jsx', { nodeId: 'missing' }, /not found/);
  assert.equal(ok('export', { nodes: 'nodes-with-exports-only', type: 'image', pageId: 'page1' }).exported, 'nodes-with-exports-only');
  const nodesToExport = { n1: [{ format: 'pdf', scale: '2x', pdfQuality: 'low', pdfResampling: 'basic' }, { format: 'mp4', scale: '720p', durationSeconds: 3 }] };
  assert.deepEqual(ok('export', { nodes: nodesToExport }).exported, nodesToExport);
  assert.deepEqual(ok('export_combined_pdf', { nodeIds: ['ab1'] }).nodeIds, ['ab1']);
});

test('mcp dispatcher adds, changes and arranges pages, and is strict about the order', () => {
  const { doc, adapter } = makeFakeAdapter();
  const { ok, fails } = client(adapter);
  const icon = CANONICAL_TOOLS.find((t) => t.name === 'create_page').inputSchema.properties.icon.enum[0];
  const created = ok('create_page', { name: 'Details', icon });
  assert.deepEqual([created.pageId, created.page.title, created.page.icon], ['page2', 'Details', icon]);
  const unnamed = ok('create_page', {});
  assert.match(unnamed.page.title, /^Page \d+$/);
  assert.deepEqual(ok('update_pages', { updates: [{ pageId: 'page2', name: 'Details 2', icon: null }] }).updated, ['page2']);
  assert.equal(doc.getPage('page2').title, 'Details 2');
  assert.equal(doc.getPage('page2').icon ?? null, null);
  fails('update_pages', {}, /updates/);
  fails('update_pages', { updates: [{ pageId: 'nope', name: 'X' }] }, /Unknown page/);

  const third = unnamed.pageId;
  const arranged = ok('arrange_pages', { order: ['page2', { type: 'divider' }, 'page1', third] });
  const divider = arranged.pages[1];
  assert.equal(divider.divider, true);
  assert.deepEqual(arranged.pages.map((p) => p.id), ['page2', divider.id, 'page1', third]);
  for (const [order, pattern] of [
    [['page2', divider.id, 'page1'], /missing page/], [['page2', divider.id, 'page1', third, 'page9'], /unknown page/],
    [['page2', divider.id, 'page1', third, 'page1'], /repeats page/], [['page2', 'page1', third], /missing divider/],
    [['page1', { type: 'spacer' }], /order\[1\]/], [[], /missing/]
  ]) fails('arrange_pages', { order }, pattern);
  const order = ['page1', 'page2', third];
  fails('arrange_pages', { order, removeDividerIds: ['page9'] }, /Unknown divider/);
  fails('arrange_pages', { order: ['page1', 'page2', divider.id], removeDividerIds: [third] }, /not a divider/);
  fails('arrange_pages', {}, /order/);
  assert.deepEqual(doc.pages.map((p) => p.id), ['page2', divider.id, 'page1', third], 'nothing moved');
  assert.deepEqual(ok('arrange_pages', { order, removeDividerIds: [divider.id] }).pages.map((p) => p.id), order);
});

test('mcp dispatcher creates, aliases, renames and deletes tokens', () => {
  const { doc, adapter } = makeFakeAdapter();
  const { ok, fails } = client(adapter);
  const createdResult = ok('create_tokens', {
    tokens: [{ type: 'color', name: '--color-primary', value: '#ff0000', description: 'Brand' }, { type: 'color', name: '--color-link', value: 'var(--color-primary)' }]
  });
  assert.deepEqual(createdResult.tokens, [
    { name: '--color-primary', result: 'created' },
    { name: '--color-link', result: 'created' }
  ]);
  assert.equal(createdResult.count, 2);
  const { created } = createdResult;
  assert.equal(created[0].cssVar, '--color-primary');
  const token = (name) => doc.getTokens().find((t) => t.name === name);
  assert.equal(token('--color-link').value.toLowerCase(), '#ff0000');
  assert.match(ok('get_tokens', { format: 'css' }), /--color-primary: #ff0000;/i);
  assert.match(ok('get_tokens', { format: 'tailwind', types: ['color'] }), /@theme[\s\S]*--color-primary: #ff0000;/i);
  assert.deepEqual(ok('get_tokens', { namePattern: '*link' }).tokens.map((t) => t.name), ['--color-link']);
  const renamed = ok('set_tokens', { tokens: [{ name: '--color-primary', value: '#00ff00', newName: '--color-brand' }] });
  assert.deepEqual(renamed.tokens, [{ name: '--color-brand', result: 'updated' }]);
  assert.equal(renamed.count, 1);
  assert.equal(token('--color-primary'), undefined);
  assert.equal(token('--color-link').value, '#00ff00');
  const before = JSON.stringify(doc.getTokens());
  fails('set_tokens', { tokens: [{ name: '--color-brand', value: 'blue' }, { name: '--color-nope', value: 'red' }] }, /Unknown token/);
  fails('set_tokens', { tokens: [{ name: '--color-brand' }] }, /changes nothing/);
  fails('create_tokens', { tokens: [] }, /tokens/);
  assert.equal(JSON.stringify(doc.getTokens()), before);
  const deletedResult = ok('set_tokens', { tokens: [{ name: '--color-link', delete: true }] });
  assert.deepEqual(deletedResult.deleted, ['--color-link']);
  assert.deepEqual(deletedResult.tokens, [{ name: '--color-link', result: 'deleted' }]);
  assert.deepEqual(doc.getTokens().map((t) => t.name), ['--color-brand']);
});

test('mcp dispatcher create_tokens accepts derived color-mix and calc expressions with aliases and token CSS', () => {
  const { doc, adapter } = makeFakeAdapter();
  const { ok } = client(adapter);
  const mix = 'color-mix(in oklch, var(--color-primary) 25%, white)';
  const calc = 'calc(var(--spacing-gap) * 2)';
  const result = ok('create_tokens', {
    tokens: [
      { type: 'color', name: '--color-primary', value: '#3366FF' },
      { type: 'color', name: '--color-tint', value: mix },
      { type: 'spacing', name: '--spacing-gap', value: '12px' },
      { type: 'spacing', name: '--spacing-gap-2x', value: calc },
      { type: 'color', name: '--color-tint-alias', value: 'var(--color-tint)' }
    ]
  });
  assert.equal(result.count, 5);
  assert.deepEqual(result.tokens.map((t) => t.result), ['created', 'created', 'created', 'created', 'created']);
  const byName = new Map(doc.getTokens().map((token) => [token.name, token]));
  assert.equal(byName.get('--color-tint').value, mix);
  assert.equal(byName.get('--color-tint-alias').value, mix);
  assert.equal(byName.get('--color-tint-alias').aliasOf, '--color-tint');
  assert.equal(byName.get('--spacing-gap-2x').value, calc);
  const css = doc.toTokensCss();
  assert.ok(css.includes(`--color-tint: ${mix};`));
  assert.ok(css.includes(`--color-tint-alias: ${mix};`));
  assert.ok(css.includes(`--spacing-gap-2x: ${calc};`));

  const nextMix = 'color-mix(in oklch, var(--color-primary) 40%, black)';
  const updated = ok('set_tokens', { tokens: [{ name: '--color-tint', value: nextMix }] });
  assert.equal(updated.count, 1);
  assert.equal(doc.getTokens().find((token) => token.name === '--color-tint').value, nextMix);
  assert.equal(doc.getTokens().find((token) => token.name === '--color-tint-alias').value, nextMix);
  assert.ok(doc.toTokensCss().includes(`--color-tint: ${nextMix};`));
  assert.ok(doc.toTokensCss().includes(`--spacing-gap-2x: ${calc};`));
});

test('tokenProblem allows safe derived expressions and rejects injection, url(), unbalanced parens and invalid CSS', () => {
  const previous = globalThis.CSS;
  globalThis.CSS = { supports: (property, value) => !/invalid-value/.test(String(value)) };
  try {
    assert.equal(tokenProblem({ name: '--color-tint', cssVar: '--color-tint', type: 'color', value: 'color-mix(in oklch, var(--color-primary) 25%, white)' }), null);
    assert.equal(tokenProblem({ name: '--spacing-gap-2x', cssVar: '--spacing-gap-2x', type: 'spacing', value: 'calc(var(--spacing-gap) * 2)' }), null);
    assert.equal(tokenProblem({ name: '--spacing-min', cssVar: '--spacing-min', type: 'spacing', value: 'min(12px, 2vw)' }), null);
    assert.equal(tokenProblem({ name: '--spacing-max', cssVar: '--spacing-max', type: 'spacing', value: 'max(1rem, 16px)' }), null);
    assert.equal(tokenProblem({ name: '--spacing-clamp', cssVar: '--spacing-clamp', type: 'spacing', value: 'clamp(1rem, 2vw, 2rem)' }), null);
    const bad = [
      { type: 'color', value: 'color-mix(in oklch, red, blue); color: red' },
      { type: 'color', value: 'color-mix(in oklch, red, blue){}' },
      { type: 'color', value: 'url(https://example.com/x.png)' },
      { type: 'spacing', value: 'expression(alert(1))' },
      { type: 'spacing', value: 'calc(100% - 8px' },
      { type: 'color', value: 'color-mix(in oklch, red 150%, blue)' },
      { type: 'spacing', value: 'color-mix(in oklch, red, blue)' },
      { type: 'color', value: 'calc(1 + 1)' },
      { type: 'color', value: 'invalid-value' }
    ];
    for (const entry of bad) {
      assert.ok(tokenProblem({ name: '--bad', cssVar: '--bad', ...entry }), `${entry.type} ${entry.value} should be rejected`);
    }
  } finally {
    if (previous === undefined) delete globalThis.CSS;
    else globalThis.CSS = previous;
  }
});

test('mcp dispatcher filters, sorts and pages comment threads, and reports their authors', () => {
  const { doc, adapter } = makeFakeAdapter();
  const { ok, fails } = client(adapter);
  const thread = doc.addThread({ nodeId: 'n1', pageId: 'page1', author: 'Ada', text: 'Check alignment' });
  doc.addReply(thread.id, { author: 'Bob', text: 'Fixed' });
  const other = doc.addThread({ nodeId: 'n2', pageId: 'page1', author: 'Bob', text: 'Too dark' });
  const ids = (args) => {
    const listed = ok('list_comment_threads', args);
    return (listed.threads ?? listed).map((t) => t.id ?? t.commentThreadId);
  };
  const authors = ok('list_comment_thread_authors', { pageId: 'page1' });
  const list = authors.authors ?? authors;
  assert.deepEqual(list.map((a) => [a.displayName, a.threadCount, a.messageCount]).sort(), [['Ada', 1, 1], ['Bob', 1, 2]]);
  const bob = list.find((a) => a.displayName === 'Bob').userId;
  assert.deepEqual(ids({ pageId: 'page1' }).sort(), [thread.id, other.id].sort());
  assert.deepEqual(ids({ nodeId: 'n1', currentPageOnly: true }), [thread.id]);
  assert.deepEqual(ids({ search: 'fixed', searchScope: 'all-messages' }), [thread.id]);
  assert.deepEqual(ids({ search: 'fixed', searchScope: 'first-message' }), []);
  assert.deepEqual(ids({ threadAuthorUserId: bob }), [other.id]);
  assert.deepEqual(ids({ participantUserId: bob }).sort(), [thread.id, other.id].sort());
  const newest = ids({ sortField: 'createdAt', sortDirection: 'desc' });
  assert.deepEqual(ids({ sortField: 'createdAt', sortDirection: 'desc', limit: 1, offset: 1 }), [newest[1]]);

  assert.equal(ok('get_comment_thread', { commentThreadId: thread.id }).messages.length, 2);
  assert.equal(ok('set_comment_thread_status', { commentThreadId: thread.id, status: 'resolved' }).status, 'resolved');
  assert.deepEqual(ids({}), [other.id]);
  assert.deepEqual(ids({ status: 'resolved' }), [thread.id]);
  assert.equal(ids({ status: 'all' }).length, 2);
  fails('get_comment_thread', { commentThreadId: 'nope' }, /not found/);
  fails('get_comment_thread', { threadId: thread.id }, /commentThreadId|threadId/);
  fails('set_comment_thread_status', { commentThreadId: thread.id, status: 'openish' }, /status/);
});

test('mcp dispatcher hands resource tools to the host', () => {
  const { adapter } = makeFakeAdapter();
  const { ok, fails } = client(adapter);
  const folder = ok('create_folder', { name: 'Icons' }).resource;
  const file = ok('create_file', { name: 'logo', parentId: folder.id }).resource;
  assert.deepEqual(ok('list_resources', { parentId: folder.id, limit: 5 }).resources.map((r) => r.id), [file.id]);
  assert.equal(ok('create_file', { cloneFileId: file.id }).resource.cloneFileId, file.id);
  assert.equal(ok('open_file', { fileId: file.id, pageId: 'page1' }).opened.name, 'logo');
  assert.equal(ok('rename_resource', { resourceId: file.id, name: 'mark' }).resource.name, 'mark');
  ok('move_resources', { resourceIds: [file.id], parentId: null });
  assert.ok(ok('list_resources', {}).resources.some((r) => r.id === file.id), 'null is the top level');
  ok('archive_resources', { resourceIds: [file.id] });
  assert.ok(!ok('list_resources', {}).resources.some((r) => r.id === file.id));
  assert.ok(ok('list_resources', { includeArchived: true }).resources.some((r) => r.id === file.id));
  assert.deepEqual(ok('unarchive_resources', { resourceIds: [file.id] }).unarchived, [file.id]);
  fails('open_file', {}, /fileId/);
  fails('move_resources', { resourceIds: [file.id] }, /parentId/);
  client({ document: new PaperDocument() }).fails('list_resources', {}, /listResources/);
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

/* ─────────────────────────── a document without a canvas ─────────────────────────── */

const PAGE = `<article class="paper-artboard" data-node-id="ab" data-label="Card" style="left: 100px; top: 50px; width: 300px; height: 200px;"><div class="ab-label">Card</div>
<h1 data-node-id="title" data-label="Frame title" style="font-size: 20px; color: #ff0000;">Hello &amp; hi</h1>
<div data-node-id="box" data-label="Frame box" style="background-image: url(data:image/png;base64,AAAA);"><p data-node-id="deep">Deep</p></div></article>`;
const COUNTER = `/**
 * @param {string} [props.label="Go"] - What it says
 * @param {number} [props.size=2]
 * @control slider
 * @min 1
 * @max 9
 * @param {string} [props.tone="calm"]
 * @control select
 * @option "calm"
 * @option "loud"
 */
function Counter({ label = "Go", size = 2, tone = "calm" }) { return <section><b>{label}</b><slot name="more"><i>none</i></slot></section>; }`;

function docOnly(html = PAGE) {
  const doc = new PaperDocument({ name: 'Doc Only' });
  doc.setPageHtml('page1', html);
  const tools = client({ document: doc });
  return {
    doc,
    ...tools,
    html: () => doc.getPage('page1').html,
    node: (id) => tools.ok('get_node_info', { nodeIds: [id] }).nodes[0],
    kids: (id) => tools.ok('get_children', { nodeIds: [id] }).parents[0].children.map((child) => child.nodeId)
  };
}

test('without a canvas, layers are read from the page markup', () => {
  const { ok, fails, raw, node, kids } = docOnly();
  assert.deepEqual(ok('get_basic_info').artboards.map((a) => [a.nodeId, a.name, a.width]), [['ab', 'Card', 300]]);
  assert.deepEqual([node('title').text, node('title').type, node('title').parentId, node('ab').type], ['Hello & hi', 'text', 'ab', 'artboard']);
  assert.deepEqual(kids('ab'), ['title', 'box']);
  const { summaries, notFound } = ok('get_tree_summary', { nodeIds: ['ab', 'page1', 'gone'], depth: 1 });
  assert.deepEqual([summaries.length, summaries[0].children[1].truncatedChildrenCount, notFound], [2, 1, ['gone']]);
  const found = (args) => ok('find_nodes', args).nodes.map((n) => n.nodeId);
  assert.deepEqual(found({ name: 'Frame*' }), ['title', 'box']);
  assert.deepEqual(found({ textValue: '*deep*' }), ['deep']);
  assert.deepEqual(found({ filters: [{ styleName: 'fontSize', styleValue: '20px' }] }), ['title']);
  assert.deepEqual(found({ name: '*', nodeId: 'box', pageId: 'page1' }), ['box', 'deep']);
  fails('find_nodes', {}, /at least one/);
  assert.equal(ok('get_computed_styles', { nodeIds: ['title'] }).nodes[0].styles.fontSize, '20px');
  assert.deepEqual(raw('get_fill_image', { nodeId: 'box' }).content[0], { type: 'image', data: 'AAAA', mimeType: 'image/png' });
  assert.equal(ok('get_font_family_info', { familyNames: ['sf pro text', 'Nope'] }).families[0].available, true);
  const jsx = ok('get_jsx', { nodeId: 'title', includeRootPositioning: true });
  assert.match(jsx, /<h1[^>]*style=\{\{"fontSize":"20px"/);
  parseJsxToAst(jsx);
  fails('get_jsx', { nodeId: 'title', styles: 'tailwind' }, /canvas/);
});

test('without a canvas, write_html and write_jsx honor targetNodeId, mode and page ids', () => {
  const { ok, fails, html, node, kids } = docOnly();
  const boards = () => ok('get_basic_info').artboards.length;
  const added = ok('write_html', { html: '<p>New <script>alert(1)</script><b onclick="x">there</b></p>', targetNodeId: 'box', mode: 'insert-children' });
  assert.deepEqual(kids('box'), ['deep', added.nodeId]);
  assert.doesNotMatch(html(), /<script|onclick/);
  const swapped = ok('write_jsx', { jsx: '<h2>Swapped</h2>', targetNodeId: 'title', mode: 'replace' });
  assert.deepEqual(kids('ab'), [swapped.nodeId, 'box'], 'it takes the same place');
  assert.equal(boards(), 1, 'no stray artboard');
  const board = ok('write_jsx', { jsx: '<main><FlutedGlass angle={45} tilt={25} /></main>', targetNodeId: 'ab', mode: 'replace' });
  assert.equal(boards(), 1);
  assert.deepEqual([node(board.nodeId).type, node(board.nodeId).x, node(board.nodeId).y], ['artboard', 100, 50]);
  assert.match(html(), /data-shader="fluted-glass"/);
  const onPage = ok('write_html', { html: '<p>One</p><p>Two</p>', targetNodeId: 'page1', mode: 'insert-children' });
  assert.equal(boards(), 2);
  assert.equal(node(onPage.nodeId).type, 'artboard');
  const before = html();
  fails('write_html', { html: '<p>x</p>', targetNodeId: 'gone', mode: 'replace' }, /Node not found/);
  fails('write_jsx', { jsx: '<p>x', targetNodeId: 'ab', mode: 'replace' }, /Invalid JSX/);
  assert.equal(html(), before);
});

test('without a canvas, layers can be created, changed, copied, moved and deleted', () => {
  const { ok, fails, html, node, kids } = docOnly();
  const { nodeId } = ok('create_artboard', { name: 'Second', styles: { width: '400px', height: '300px', backgroundColor: '#112233' } });
  assert.deepEqual([node(nodeId).name, node(nodeId).width, node(nodeId).height, node(nodeId).x], ['Second', 400, 300, 440]);
  assert.match(html(), /background-color: #112233;/);
  ok('update_styles', { updates: [{ nodeIds: ['title', 'deep'], styles: { opacity: 0.8, padding: 4 } }] });
  assert.deepEqual(ok('get_computed_styles', { nodeIds: ['deep'] }).nodes[0].styles, { opacity: '0.8', padding: '4px' });
  ok('set_text_content', { updates: [{ nodeId: 'title', html: 'a < b' }, { nodeId: 'deep', html: 'An <b>inline</b> tag' }] });
  assert.deepEqual([node('title').text, html().includes('<b data-node-id=')], ['a < b', true]);
  ok('rename_nodes', { updates: [{ nodeId: 'ab', name: 'Renamed' }] });
  assert.match(html(), /<div class="ab-label">Renamed<\/div>/);
  const copy = ok('duplicate_nodes', { nodes: [{ id: 'box' }, { id: 'title', parentId: nodeId }] });
  assert.deepEqual(kids('ab'), ['title', 'box', copy.nodeIds[0]]);
  assert.deepEqual(kids(nodeId), [copy.nodeIds[1]]);
  assert.notEqual(copy.idMap.deep, 'deep');
  ok('move_nodes', { moves: [{ nodeId: 'title', after: 'box' }, { nodeId: 'deep', parentId: nodeId, index: 0 }, { nodeId: copy.nodeIds[0], before: 'box' }] });
  assert.deepEqual([kids('ab'), kids(nodeId)], [[copy.nodeIds[0], 'box', 'title'], ['deep', copy.nodeIds[1]]]);
  const before = html();
  fails('move_nodes', { moves: [{ nodeId: 'title', before: 'box' }, { nodeId: 'ab', parentId: 'box' }] }, /into itself/);
  fails('update_styles', { updates: [{ nodeIds: ['title', 'gone'], styles: { gap: 2 } }] }, /Node not found/);
  assert.equal(html(), before, 'a call that fails halfway changes nothing');
  ok('delete_nodes', { nodeIds: ['ab', 'box'] });
  assert.deepEqual(kids('page1'), [nodeId]);
});

test('without a canvas, components take slots, props and resets', () => {
  const { ok, fails, html } = docOnly();
  ok('write_jsx_component', { jsx: COUNTER });
  const { nodeId } = ok('write_jsx', { jsx: '<Counter label="One" />', targetNodeId: 'ab', mode: 'insert-children' });
  ok('write_jsx', { jsx: '<em>first</em>', targetNodeId: nodeId, mode: 'insert-children', slot: 'more' });
  ok('write_jsx', { jsx: '<em>second</em>', targetNodeId: nodeId, mode: 'insert-children', slot: 'more' });
  assert.doesNotMatch(html(), /none/);
  assert.match(html(), /first[\s\S]*second/);
  ok('update_props', { updates: [{ nodeIds: [nodeId], props: { label: 'Two' } }] });
  assert.match(html(), />Two<[\s\S]*first[\s\S]*second/);
  ok('write_jsx', { jsx: '<em>only</em>', targetNodeId: nodeId, mode: 'replace', slot: 'more' });
  assert.doesNotMatch(html(), /first|second/);
  fails('write_jsx', { jsx: '<p>x</p>', targetNodeId: nodeId, mode: 'replace', slot: 'nope' }, /Slot "nope"/);
  fails('update_props', { updates: [{ nodeIds: [nodeId], props: { nope: 1 } }] }, /no "nope"/);
  ok('write_jsx_component', { jsx: COUNTER.replace('<b>{label}</b>', '<u>{label}</u>') });
  assert.match(html(), /<u[^>]*>Two<\/u>[\s\S]*only/, 'instances follow their component and keep their slots');
  assert.deepEqual(ok('find_nodes', { componentId: 'counter' }).nodes.map((n) => n.nodeId), [nodeId]);
  ok('update_props', { updates: [{ nodeIds: [nodeId], resetProps: ['label'] }] });
  assert.match(html(), /<u[^>]*>Go<\/u>/);
  ok('reset_overrides', { nodeIds: [nodeId] });
  fails('reset_overrides', { nodeIds: ['title'] }, /not a component instance/);
});

test('without a canvas, the legacy tools still draw, style and shade', () => {
  const { ok, html, node, doc } = docOnly('');
  ok('paper_write_html', { id: 'old', name: 'Old', html: '<p>one</p>' });
  ok('paper_write_html', { id: 'old', name: 'Old', html: '<p>two</p>' });
  assert.equal(html().match(/data-node-id="old"/g).length, 1);
  assert.doesNotMatch(html(), /one/);
  ok('paper_update_styles', { nodeId: 'old', styles: { opacity: 0.5 } });
  ok('paper_apply_shader', { nodeId: 'old', shader: 'warp', angle: 20, tilt: 30 });
  assert.equal(node('old').shader, 'warp');
  assert.match(doc.getPage('page1').html, /opacity: 0\.5;/);
  // A second session doesn't reuse the ids of the first
  const other = client({ document: doc });
  other.ok('paper_write_html', { name: 'Next', html: '<p>three</p>' });
  assert.equal(ok('get_basic_info').artboards.length, 2);
});

/* ─────────────────────────── attribute names, defaults, ids ─────────────────────────── */

test('spread props cannot smuggle in attributes through odd names', () => {
  for (const spread of [
    '{" href":"javascript:alert(1)"}', '{" onerror":"alert(1)"}', '{" style":"position:fixed;inset:0"}',
    '{"\\tonclick":"alert(1)"}', '{"x onerror":"alert(1)"}', '{"x/onerror":"alert(1)"}', '{"a=b onclick":"alert(1)"}',
    '{"onError":"alert(1)"}', '{"SRCDOC":"<b>x</b>"}', '{"href":"javascript:alert(1)"}', '{"srcSet":"javascript:alert(1) 1x"}'
  ]) {
    for (const tag of ['a', 'img', 'FlutedGlass']) {
      const html = jsxToSafeHtml(`<${tag} {...${spread}} />`);
      assert.match(html, /</, `${tag} still renders`);
      assert.doesNotMatch(html, /javascript:|alert|onerror|onclick|srcdoc|position:\s*fixed/i, `${tag} ${spread}`);
    }
  }
  const safe = jsxToSafeHtml('<a {...{"href":"https://example.com","data-x":"1","aria-label":"Go","style":{"color":"red"}}}>x</a>');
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
    const { angle, tilt, speed, intensity, scale } = defaults;
    const expected = { angle, tilt: Math.round(tilt * 100), speed, intensity, scale };
    const html = jsxToSafeHtml(`<${names[id]} />`);
    assert.match(html, new RegExp(`data-shader-angle="${expected.angle}"`), id);
    assert.match(html, new RegExp(`data-shader-tilt="${expected.tilt}"`), id);
    const guide = getGuide(`components/shaders/${names[id]}`);
    assert.deepEqual(guide.shader.defaults, expected, id);
    assert.equal(guide.props.angle.default, expected.angle);
    assert.equal(guide.props.speed.default, expected.speed);
  }
  assert.match(jsxToSafeHtml('<Voronoi />'), /data-shader-angle="45"[^>]*data-shader-tilt="55"/);
});

test('instances remember the props they were given, even ones equal to a default', () => {
  const doc = new PaperDocument();
  doc.upsertComponent({ name: 'Card', jsx: '<h1>{title}</h1>', props: { title: 'Hi', n: 3 } });
  const html = jsonOf(createMcpDispatcher({ document: doc }).callTool('o', 'write_jsx', { jsx: '<Card title="Hi" />', targetNodeId: 'page1', mode: 'insert-children' })).html.replaceAll('&quot;', '"');
  assert.match(html, /data-own-props=["']\{"title":"Hi"\}["']/);
  assert.match(html, /data-props=["']\{"title":"Hi","n":3\}["']/);
});

test('a component module is exported with its defaults and documented prop controls', () => {
  const { doc, adapter, state } = makeFakeAdapter();
  const { ok } = client(adapter);
  const written = ok('write_jsx_component', { jsx: COUNTER });
  assert.deepEqual([written.propMeta.size.control, written.propMeta.size.min, written.propMeta.size.max], ['slider', 1, 9]);
  assert.deepEqual(state.calls.at(-1)[1].propMeta.tone.options, ['calm', 'loud']);
  const code = ok('export_jsx_component', { componentId: 'counter' });
  assert.ok(code.startsWith('/**'), code);
  assert.ok(code.includes('export function Counter({ label = "Go", size = 2, tone = "calm" }) {'), code);
  assert.match(code, /@param \{string\} \[props\.label="Go"\] - What it says/);
  assert.match(code, /@param \{number\} \[props\.size=2\]\n \* @control slider\n \* @min 1\n \* @max 9/);
  assert.match(code, /@control select\n \* @option "calm"\n \* @option "loud"/);
  // Reading the export back gives the same component
  const before = structuredClone(doc.getComponent('Counter'));
  ok('write_jsx_component', { jsx: code });
  const after = doc.getComponent('Counter');
  assert.deepEqual([{ ...after.props }, after.slots], [{ ...before.props }, before.slots]);
  assert.equal(after.propMeta.size.control, 'slider');
  assert.deepEqual(after.propMeta.tone.options, before.propMeta.tone.options);
  ok('write_jsx_component', { jsx: 'function Bare() { return <p>x</p>; }' });
  assert.match(ok('export_jsx_component', { componentId: 'bare' }), /export function Bare\(/);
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
  dispatcher.callTool('f', 'update_styles', { updates: [{ nodeIds: ['n1'], styles: { opacity: 1 } }] });
  dispatcher.callTool('f', 'update_styles', { updates: [{ nodeIds: ['n2'], styles: { opacity: 1 } }] });
  const working = () => jsonOf(dispatcher.callTool('f', 'get_basic_info', {})).workingNodes;
  assert.deepEqual(working(), ['n1', 'n2']);
  assert.deepEqual(jsonOf(dispatcher.callTool('f', 'finish_working_on_nodes', { nodeIds: ['n1', 'unknown'] })).finished, ['n1']);
  assert.deepEqual(working(), ['n2']);
  assert.deepEqual(jsonOf(dispatcher.callTool('f', 'finish_working_on_nodes', {})).finished, ['n2']);
  assert.deepEqual(working(), []);
  assert.deepEqual(passed, [['n1'], ['n2']]);
});

test('reset_overrides takes nodeIds, and forgets what was changed in each', () => {
  const { doc, adapter, state } = makeFakeAdapter();
  const { ok, fails } = client(adapter);
  doc.recordOverride('n2', 'title', { color: 'red' });
  const result = ok('reset_overrides', { nodeIds: ['n2', 'n1'] });
  assert.deepEqual([result.reset, result.hadOverrides], [['n2', 'n1'], ['n2']]);
  assert.equal(doc.getOverrides('n2'), null);
  assert.deepEqual(state.calls.at(-1), ['reset', ['n2', 'n1']]);
  fails('reset_overrides', {}, /nodeIds/);
  fails('reset_overrides', { nodeIds: [] }, /nodeIds/);
  fails('reset_overrides', { nodeId: 'n2' }, /nodeId/);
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
      ['update_pages', { updates: [{ pageId: id, name: 'x' }] }], ['write_html', { html: '<p>x</p>', targetNodeId: id, mode: 'replace' }],
      ['write_jsx_component', { componentId: id, jsx: '<p>x</p>' }], ['reset_overrides', { nodeIds: [id] }], ['update_styles', { updates: [{ nodeIds: ['n1', id], styles: { gap: 1 } }] }],
      ['move_nodes', { moves: [{ nodeId: 'n1', parentId: id }] }], ['paper_write_html', { id, name: 'X', html: '<p>x</p>' }]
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

/* ─────────────────────────── Wave 4C audit regressions ─────────────────────────── */

test('paper:components imports are stripped and resolve component aliases', () => {
  const components = {
    PriceTag: { id: 'price-tag', name: 'PriceTag', jsx: '<span className="price">{label}</span>' },
    Fancy: { id: 'fancy-id', name: 'Fancy Card', jsx: '<article className="fancy">Fancy</article>' }
  };
  const source = [
    "import PTag from 'paper:components/price-tag'",
    'import FancyAlias from "paper:components/fancy-card";',
    '<div data-label="Imported"><PTag label="Hi" /><FancyAlias /></div>'
  ].join('\n');

  const ast = parseJsxToAst(source);
  assert.equal(ast.children.length, 1);
  assert.equal(ast.children[0].type, 'element');
  assert.equal(ast.children[0].name, 'div');
  assert.equal(JSON.stringify(ast).includes('paper:components'), false);
  assert.deepEqual(ast.imports, { PTag: 'price-tag', FancyAlias: 'fancy-card' });

  const html = jsxToSafeHtml(source, { components });
  assert.equal(html.includes('import '), false);
  assert.equal(html.includes('paper:components'), false);
  assert.match(html, /data-component-ref="price-tag"/);
  assert.match(html, /data-component-ref="fancy-id"/);
  assert.match(html, />Hi</);

  // An AST parsed separately keeps the aliases for jsxToSafeHtml.
  const fromAst = jsxToSafeHtml(parseJsxToAst(source), { components });
  assert.match(fromAst, /data-component-ref="price-tag"/);
  assert.match(fromAst, /data-component-ref="fancy-id"/);
  assert.doesNotMatch(fromAst, /import|paper:components/);
});

test('archive_resources is destructive and all-missing child/tree calls return errors', () => {
  const hint = CANONICAL_TOOLS.find((t) => t.name === 'archive_resources').annotations;
  assert.equal(hint.readOnlyHint, false);
  assert.equal(hint.destructiveHint, true);
  assert.equal(hint.openWorldHint, false);

  const { adapter } = makeFakeAdapter();
  const tools = client(adapter);
  tools.fails('get_children', { nodeIds: ['missing', 'nope'] }, /not found/i);
  tools.fails('get_tree_summary', { nodeIds: ['missing', 'nope'] }, /not found/i);
  const mixedKids = tools.ok('get_children', { nodeIds: ['ab1', 'missing'] });
  assert.deepEqual([mixedKids.parents.length, mixedKids.notFound], [1, ['missing']]);
  const mixedTree = tools.ok('get_tree_summary', { nodeIds: ['ab1', 'missing'] });
  assert.deepEqual([mixedTree.summaries.length, mixedTree.notFound], [1, ['missing']]);

  const doc = new PaperDocument();
  doc.setPageHtml('page1', '<p data-node-id="n1">Hello</p>');
  const fallback = client({ document: doc });
  fallback.fails('get_children', { nodeIds: ['gone'] }, /not found/i);
  fallback.fails('get_tree_summary', { nodeIds: ['gone'] }, /not found/i);
});

test('document fallback indexes mixed inline text and matches shorthand token styles', () => {
  const doc = new PaperDocument();
  doc.setPageHtml('page1', `<article data-node-id="ab" style="width:390px;height:200px">
    <p data-node-id="lead">Hello <b data-node-id="bold">world</b></p>
    <div data-node-id="box" style="border: 1px solid var(--brand); background: var(--brand)"></div>
  </article>`);
  const tools = client({ document: doc });
  assert.deepEqual(tools.ok('find_nodes', { textValue: '*Hello*' }).nodes.map((n) => n.nodeId), ['lead']);
  assert.deepEqual(tools.ok('find_nodes', { filters: [{ styleName: 'border*', styleValue: '--brand' }] }).nodes.map((n) => n.nodeId), ['box']);
  assert.deepEqual(tools.ok('find_nodes', { filters: [{ styleName: 'borderColor', styleValue: 'var(--brand)' }] }).nodes.map((n) => n.nodeId), ['box']);
  assert.deepEqual(tools.ok('find_nodes', { filters: [{ styleName: 'backgroundColor', styleValue: '--brand' }] }).nodes.map((n) => n.nodeId), ['box']);
});

test('document fallback set_text_content keeps only inline text tags and text styles', () => {
  const doc = new PaperDocument();
  doc.setPageHtml('page1', '<p data-node-id="text" style="font-size:20px">Old</p>');
  const tools = client({ document: doc });
  tools.ok('set_text_content', { updates: [{
    nodeId: 'text',
    html: '<div><span style="color:red;position:fixed;width:99px;background-image:url(x);font-weight:700">Hi</span><img src="x"><svg><text>bad</text></svg><article><b>Bold</b></article></div>'
  }] });
  const markup = doc.getPage('page1').html;
  assert.match(markup, /<span style="color: red; font-weight: 700;"[^>]*>Hi<\/span>/);
  assert.match(markup, /<b[^>]*>Bold<\/b>/);
  assert.doesNotMatch(markup, /<div|<article|<img|<svg|position|width|background-image|url\(/);
  assert.match(markup, /Hi<\/span><b[^>]*>Bold<\/b>/);
});

test('replacing an artboard in the document fallback keeps 0,0 and geometry', () => {
  const doc = new PaperDocument();
  doc.setPageHtml('page1', '<article class="paper-artboard" data-node-id="ab" data-label="Card" style="left: 0px; top: 0px; width: 380px; height: 420px; background-color: rgb(240, 240, 240);"><p data-node-id="p">Hi</p></article>');
  const tools = client({ document: doc });
  const single = tools.ok('write_jsx', { jsx: '<section><b>Replaced</b></section>', targetNodeId: 'ab', mode: 'replace' });
  const styles = tools.ok('get_computed_styles', { nodeIds: [single.nodeId] }).nodes[0].styles;
  assert.deepEqual([styles.left, styles.top, styles.width, styles.height, styles.backgroundColor], ['0px', '0px', '380px', '420px', 'rgb(240, 240, 240)']);
  const multi = tools.ok('write_html', { html: '<p>One</p><p>Two</p>', targetNodeId: single.nodeId, mode: 'replace' });
  const multiStyles = tools.ok('get_computed_styles', { nodeIds: [multi.nodeId] }).nodes[0].styles;
  assert.deepEqual([multiStyles.left, multiStyles.top, multiStyles.width, multiStyles.height, multiStyles.backgroundColor], ['0px', '0px', '380px', '420px', 'rgb(240, 240, 240)']);
});

/* ─────────────────────────── Wave 5 regression tests ─────────────────────────── */

test('setTokens keeps newName when an update matches by cssVar, slug or case', () => {
  const doc = new PaperDocument();
  doc.createTokens([
    { name: 'Brand Primary', type: 'color', value: '#112233' },
    { name: 'accent', type: 'color', value: '#445566' },
    { name: 'radius-card', type: 'radius', value: '12px' }
  ]);
  doc.setTokens([{ cssVar: '--brand-primary', newName: 'Brand Main' }]);
  doc.setTokens([{ name: 'ACCENT', newName: 'Highlight' }]);
  doc.setTokens([{ name: 'Radius Card', newName: 'Corner' }]);
  const tokens = doc.getTokens();
  assert.deepEqual(tokens.map((t) => t.name).sort(), ['Brand Main', 'Corner', 'Highlight']);
  assert.ok(!tokens.some((t) => ['Brand Primary', 'accent', 'radius-card'].includes(t.name)));
});

test('upsertComponent refuses a reserved componentId even when id is blank', () => {
  const doc = new PaperDocument();
  assert.throws(() => doc.upsertComponent({ id: '', componentId: '__proto__', name: 'X', jsx: '<p>x</p>' }), /reserved/);
});

test('comment thread summaries and list_comment_threads never leak _preview fields', () => {
  const { doc, adapter } = makeFakeAdapter();
  const thread = doc.addThread({ pageId: 'page1', nodeId: 'n1', author: 'Ada', text: 'Check spacing' });
  doc.addReply(thread.id, { author: 'Bob', text: 'Done' });
  const summary = doc.commentThreadSummary(thread, 120);
  assert.equal('_preview' in summary, false);
  assert.equal('_previewText' in summary, false);
  assert.equal(JSON.stringify(summary).includes('_preview'), false);

  const listed = client(adapter).ok('list_comment_threads', {});
  assert.equal(JSON.stringify(listed).includes('_preview'), false);
  assert.equal(listed.commentThreads.every((t) => !('_preview' in t) && !('_previewText' in t)), true);
});

test('fromJSON advances the message sequence past loaded msg-N ids', () => {
  const saved = {
    pages: { page1: '<p data-node-id="n1">Hi</p>' },
    pageMeta: [{ id: 'page1', title: 'Page 1' }],
    commentThreads: [{
      id: 'thread-7', nodeId: 'n1', pageId: 'page1', author: 'Ada',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:01.000Z',
      messages: [
        { id: 'msg-2', author: 'Ada', text: 'First', createdAt: '2026-01-01T00:00:00.000Z' },
        { id: 'msg-9', author: 'Bob', text: 'Latest', createdAt: '2026-01-01T00:00:01.000Z' }
      ]
    }]
  };
  const doc = PaperDocument.fromJSON(saved);
  const reply = doc.addReply('thread-7', { author: 'Cy', text: 'Reply' });
  const fresh = doc.addThread({ text: 'Another' });
  const ids = [...doc.commentThreads.values()].flatMap((t) => t.messages.map((m) => m.id));
  assert.equal(reply.id, 'msg-10');
  assert.deepEqual(fresh.messages.map((m) => m.id), ['msg-11']);
  assert.equal(new Set(ids).size, ids.length);
});

test('createTokens enforces token type against color-mix and calc expressions', () => {
  const doc = new PaperDocument();
  assert.throws(() => doc.createTokens([{ name: 'space-mix', type: 'spacing', value: 'color-mix(in oklch, red, blue)' }]), /only valid for color/i);
  assert.throws(() => doc.createTokens([{ name: 'ink-calc', type: 'color', value: 'calc(1 + 1)' }]), /not a valid color/i);
  assert.equal(doc.tokens.length, 0);
  doc.createTokens([
    { name: 'ink-mix', type: 'color', value: 'color-mix(in oklch, red, blue)' },
    { name: 'space-calc', type: 'spacing', value: 'calc(1rem + 2px)' }
  ]);
  assert.equal(doc.tokens.length, 2);
});

test('wildcardMatch treats ? literally and lets * span newlines', () => {
  assert.equal(wildcardMatch('a?c', 'abc'), false);
  assert.equal(wildcardMatch('a?c', 'ac'), false);
  assert.equal(wildcardMatch('a?c', 'a?c'), true);
  assert.equal(wildcardMatch('frame*', 'frame\nchild'), true);
});

test('reset_overrides restores document overrides when the canvas hook fails or throws', () => {
  const hooks = [
    () => ({ ok: false, error: 'Canvas blocked.' }),
    () => { throw new Error('canvas exploded'); }
  ];
  for (const resetOverrides of hooks) {
    const doc = new PaperDocument();
    doc.upsertComponent({ name: 'Card', jsx: '<div>{title}</div>', props: { title: 'Hi' } });
    doc.recordOverride('n2', 'title', { text: 'changed' });
    const result = createMcpDispatcher({ document: doc, resetOverrides }).callTool('s', 'reset_overrides', { nodeIds: ['n2'] });
    assert.equal(result.isError, true);
    assert.deepEqual(doc.getOverrides('n2'), { title: { text: 'changed' } });
  }
});

test('MarkupLayers.withIds never emits duplicate data-node-id values', () => {
  const doc = new PaperDocument();
  doc.setPageHtml('page1', '<div class="paper-artboard" data-node-id="ab"><p data-node-id="title">Hi</p></div>');
  const layers = new MarkupLayers(doc);
  const result = layers.withIds('<div data-node-id="dup"><span data-node-id="dup"></span><span data-node-id="title"></span></div>');
  const ids = [...result.html.matchAll(/\bdata-node-id="([^"]*)"/g)].map((match) => match[1]);
  assert.equal(ids.length, 3);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids.includes('title'), false);
});
