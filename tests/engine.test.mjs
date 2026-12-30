import test from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml, escapeJsxText, isSafeUrl, isSafeSrcset, rgbToOklch, rgbToHex, roundedOr, serializeCode } from '../WebEngine/src/codegen.js';
import { jsxToSafeHtml, parseJsxComponentModule } from '../WebEngine/src/jsx-parser.js';

test('escapeHtml neutralizes XSS payloads in artboard names and data-label attributes', () => {
  const payload = `<img src=x onerror="alert(1)">" ' &`;
  const escaped = escapeHtml(payload);
  assert.equal(escaped.includes('<img'), false);
  assert.equal(escaped.includes('"'), false);
  assert.equal(escaped, '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&quot; &#39; &amp;');
});

test('isSafeUrl rejects obfuscated javascript:, unsafe data:, and never crashes on out-of-range entities', () => {
  assert.equal(isSafeUrl('javascript:alert(1)'), false);
  assert.equal(isSafeUrl('java\tscript:alert(1)'), false);
  assert.equal(isSafeUrl('java&#9;script:alert(1)'), false);
  assert.equal(isSafeUrl('java&#x09;script:alert(1)'), false);
  assert.equal(isSafeUrl('  \n\rjava\nscript:alert(1)'), false);
  assert.equal(isSafeUrl('vbscript:msgbox(1)'), false);
  assert.equal(isSafeUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(isSafeUrl('data:image/svg+xml;base64,PHN2Zz4='), false);
  assert.equal(isSafeUrl('//evil.com/x.js'), false);

  // Out-of-range Unicode numeric entity must NEVER throw RangeError!
  assert.doesNotThrow(() => isSafeUrl('https://paper.design/?x=&#x110000;'));
  assert.doesNotThrow(() => isSafeUrl('&#999999999;javascript:alert(1)'));
  assert.equal(isSafeUrl('&#x110000;javascript:alert(1)'), false);

  assert.equal(isSafeUrl('https://paper.design'), true);
  assert.equal(isSafeUrl('http://localhost:4318/mcp'), true);
  assert.equal(isSafeUrl('mailto:vlad@paper.design'), true);
  assert.equal(isSafeUrl('#section-1'), true);
  assert.equal(isSafeUrl('/assets/avatar.jpg'), true);
  assert.equal(isSafeUrl('data:image/png;base64,iVBORw0KGgo='), true);
});

test('escapeJsxText escapes curly braces and HTML delimiters without double-escaping', () => {
  assert.equal(escapeJsxText('Price: {value} < $10'), "Price: {'{'}value{'}'} &lt; $10");
});

test('serializeCode JSX preserves spaces around inline tags, emits src/href, and coerces shader numbers', () => {
  globalThis.getComputedStyle = () => ({
    display: 'block',
    flexDirection: 'row',
    gap: '0px',
    paddingLeft: '0px',
    paddingTop: '0px',
    borderRadius: '0px',
    backgroundColor: 'rgba(0, 0, 0, 0)',
    color: 'rgb(0, 0, 0)',
    padding: '0px'
  });

  const bold = {
    nodeType: 1,
    tagName: 'B',
    dataset: {},
    classList: { contains: () => false },
    getAttribute: () => null,
    childNodes: [{ nodeType: 3, textContent: 'bold' }]
  };
  const link = {
    nodeType: 1,
    tagName: 'A',
    dataset: {},
    classList: { contains: () => false },
    getAttribute: (k) => (k === 'href' ? 'https://paper.design' : null),
    childNodes: [{ nodeType: 3, textContent: 'Visit {Paper}' }]
  };
  const img = {
    nodeType: 1,
    tagName: 'IMG',
    dataset: {},
    classList: { contains: () => false },
    getAttribute: (k) => (k === 'src' ? '/assets/avatar.jpg' : k === 'alt' ? 'Avatar' : null),
    childNodes: []
  };
  const root = {
    nodeType: 1,
    tagName: 'P',
    dataset: { label: 'Copy', shader: 'fluted-glass', shaderAngle: '1} onError={alert(1)', shaderTilt: '58' },
    classList: { contains: () => false },
    getAttribute: () => null,
    childNodes: [
      { nodeType: 3, textContent: 'Hello ' },
      bold,
      { nodeType: 3, textContent: ' world' },
      link,
      img
    ]
  };

  const jsx = serializeCode(root, 'tailwind');
  assert.ok(jsx.includes("Hello{' '}"), 'Expected trailing JSX space after Hello');
  assert.ok(jsx.includes('<b>bold</b>'));
  assert.ok(jsx.includes("{' '}world"), 'Expected leading JSX space before world');
  assert.ok(jsx.includes('<a href="https://paper.design">Visit {\'{\'}Paper{\'}\'}</a>'));
  assert.ok(jsx.includes('<img src="/assets/avatar.jpg" alt="Avatar" />'));
  assert.ok(jsx.includes('angle={132} tilt={58}'), 'Injected shaderAngle must coerce to safe numeric default');
  assert.equal(jsx.includes('onError'), false);
});

test('rgbToOklch computes accurate CSS Color 4 OKLCH values (not fake luminance)', () => {
  const red = rgbToOklch(255, 0, 0);
  assert.ok(Math.abs(red.L * 100 - 62.8) < 0.2, `Expected pure red L ~62.8%, got ${(red.L * 100).toFixed(2)}%`);
  assert.ok(Math.abs(red.C - 0.258) < 0.005, `Expected pure red C ~0.258, got ${red.C.toFixed(4)}`);
  assert.ok(Math.abs(red.H - 29.2) < 0.5, `Expected pure red H ~29.2°, got ${red.H.toFixed(2)}°`);

  const white = rgbToOklch(255, 255, 255);
  assert.ok(Math.abs(white.L - 1.0) < 0.001);
  assert.ok(white.C < 0.001);

  const black = rgbToOklch(0, 0, 0);
  assert.ok(Math.abs(black.L) < 0.001);
});

test('rgbToHex handles rgb, rgba, and transparent values cleanly', () => {
  assert.equal(rgbToHex('rgb(129, 172, 236)'), '#81ACEC');
  assert.equal(rgbToHex('rgba(0, 0, 0, 0)'), null);
  assert.equal(rgbToHex('transparent'), null);
});

test('roundedOr keeps a stored 0 and falls back on missing or invalid values', () => {
  assert.equal(roundedOr('0', 132), 0);
  assert.equal(roundedOr('97.6', 132), 98);
  assert.equal(roundedOr(undefined, 132), 132);
  assert.equal(roundedOr('', 132), 132);
  assert.equal(roundedOr('1} onError={x', 132), 132);
});

function makeTailwindElement({ tagName = 'DIV', inline = {} } = {}) {
  const inlineStyle = {
    getPropertyValue: (prop) => inline[prop] ?? '',
    [Symbol.iterator]: function* iterateInline() {
      yield* Object.keys(inline);
    }
  };
  return {
    nodeType: 1,
    tagName,
    dataset: {},
    style: inlineStyle,
    classList: { contains: () => false },
    getAttribute: () => null,
    childNodes: [],
    textContent: '',
    querySelector: () => null
  };
}

test('serializeCode tailwind exports CSS Grid utilities for tracks, spans and gaps', () => {
  const previous = globalThis.getComputedStyle;
  try {
    globalThis.getComputedStyle = () => ({
      display: 'grid',
      gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
      gridTemplateRows: 'repeat(2, minmax(0, 1fr))',
      columnGap: '16px',
      rowGap: '12px',
      backgroundColor: 'rgba(0, 0, 0, 0)',
      color: 'rgb(0, 0, 0)'
    });
    const grid = makeTailwindElement({
      inline: {
        display: 'grid',
        'grid-template-columns': 'repeat(3, minmax(0, 1fr))',
        'grid-template-rows': 'repeat(2, minmax(0, 1fr))',
        'grid-column': 'span 2 / span 2',
        'grid-row': 'span 2 / span 2',
        'column-gap': '16px',
        'row-gap': '12px'
      }
    });
    const jsx = serializeCode(grid, 'tailwind');
    for (const cls of ['grid', 'grid-cols-3', 'grid-rows-2', 'col-span-2', 'row-span-2', 'gap-x-4', 'gap-y-3']) {
      assert.ok(jsx.includes(cls), `missing ${cls} in ${jsx}`);
    }

    globalThis.getComputedStyle = () => ({
      display: 'inline-grid',
      gridTemplateColumns: 'repeat(4, 1fr)',
      backgroundColor: 'rgba(0, 0, 0, 0)',
      color: 'rgb(0, 0, 0)'
    });
    const inlineGrid = makeTailwindElement({
      inline: {
        display: 'inline-grid',
        'grid-template-columns': 'repeat(4, 1fr)',
        'grid-column': 'span 3'
      }
    });
    const inlineJsx = serializeCode(inlineGrid, 'tailwind');
    for (const cls of ['inline-grid', 'grid-cols-4', 'col-span-3']) {
      assert.ok(inlineJsx.includes(cls), `missing ${cls} in ${inlineJsx}`);
    }

    globalThis.getComputedStyle = () => ({
      display: 'grid',
      gridTemplateColumns: '200px 1fr',
      backgroundColor: 'rgba(0, 0, 0, 0)',
      color: 'rgb(0, 0, 0)'
    });
    const arbitrary = makeTailwindElement({ inline: { display: 'grid', 'grid-template-columns': '200px 1fr' } });
    assert.ok(serializeCode(arbitrary, 'tailwind').includes('grid-cols-[200px_1fr]'));
  } finally {
    globalThis.getComputedStyle = previous;
  }
});

test('serializeCode tailwind exports image and backdrop filter utilities', () => {
  const previous = globalThis.getComputedStyle;
  try {
    globalThis.getComputedStyle = () => ({
      display: 'block',
      filter: 'brightness(110%) contrast(125%) saturate(125%) hue-rotate(15deg)',
      backdropFilter: 'blur(12px)',
      backgroundColor: 'rgba(0, 0, 0, 0)',
      color: 'rgb(0, 0, 0)'
    });
    const img = makeTailwindElement({ tagName: 'IMG' });
    img.getAttribute = (name) => (name === 'src' ? '/assets/photo.jpg' : name === 'alt' ? 'Photo' : null);
    const jsx = serializeCode(img, 'tailwind');
    for (const cls of ['brightness-110', 'contrast-125', 'saturate-125', 'hue-rotate-15', 'backdrop-blur-md']) {
      assert.ok(jsx.includes(cls), `missing ${cls} in ${jsx}`);
    }
    assert.equal(/style=\{\{[^}]*filter:/.test(jsx), false);
  } finally {
    globalThis.getComputedStyle = previous;
  }
});


test('isSafeSrcset rejects script/data candidates and accepts descriptor lists', () => {
  assert.equal(isSafeSrcset('a.png, javascript:alert(1)'), false);
  assert.equal(isSafeSrcset('a.png, //evil.com/x.js'), false);
  assert.equal(isSafeSrcset('a.png, data:text/html,foo'), false);
  assert.equal(isSafeSrcset('a.png 1x, b.png 2x'), true);
  assert.equal(isSafeSrcset('a.png, b.png'), true);
});

test('jsxToSafeHtml handles nested templates, first-only replace, lambdas with void tags and short circuits', () => {
  assert.equal(jsxToSafeHtml('<div>{`a ${"x" ? `}` : `{`} b`}</div>'), '<div>a } b</div>');
  assert.equal(jsxToSafeHtml('<div>{"a-b-c".replace("-", "_")}</div>'), '<div>a_b-c</div>');
  assert.equal(
    jsxToSafeHtml('<div>{items.map(x => <div><br>{x}</div>)}</div>', { props: { items: ['A', 'B'] } }),
    '<div><div><br />A</div><div><br />B</div></div>'
  );
  assert.equal(jsxToSafeHtml('<div>{true ? "a" : (1 / 0)}|{false && props.missing.nested}</div>'), '<div>a|</div>');
});

test('jsxToSafeHtml keeps single-dash vendor CSS properties but strips moz-binding and behavior', () => {
  assert.equal(
    jsxToSafeHtml('<div style="-webkit-backdrop-filter: blur(8px); -moz-binding: url(x); behavior: url(x)">x</div>'),
    '<div style="-webkit-backdrop-filter: blur(8px);">x</div>'
  );
  assert.equal(
    jsxToSafeHtml('<div style={{ WebkitBackdropFilter: "blur(8px)", MozBinding: "url(x)", behavior: "url(x)" }}>x</div>'),
    '<div style="-webkit-backdrop-filter: blur(8px);">x</div>'
  );
});

test('jsxToSafeHtml resolves spread attrs, spread props and shader attrs from vars inside lambdas', () => {
  const html = jsxToSafeHtml('<div>{items.map(x => <section {...extra}><Card {...cardProps} /><FlutedGlass data-note={note} /></section>)}</div>', {
    components: [{ id: 'card', name: 'Card', jsx: '<p>{label}</p>' }],
    props: { items: ['one'] },
    vars: { extra: { 'data-role': 'spread' }, cardProps: { label: 'From vars' }, note: 'shader var' }
  });
  assert.match(html, /<section data-role="spread">/);
  assert.match(html, /data-props='\{"label":"From vars"\}'/);
  assert.match(html, />From vars</);
  assert.match(html, /data-shader="fluted-glass"[^>]*data-note="shader var"/);
});

test('jsxToSafeHtml resolves CamelCase slot props for slot tags and data-slot placeholders', () => {
  const components = [
    { id: 'slot-tag', name: 'SlotTag', jsx: '<section><slot name="headerSlot">Fallback</slot></section>' },
    { id: 'data-slot', name: 'DataSlot', jsx: '<section><div data-slot="headerSlot">Fallback</div></section>' }
  ];
  const tagHtml = jsxToSafeHtml('<SlotTag headerSlot="Hello" />', { components });
  const dataHtml = jsxToSafeHtml('<DataSlot headerSlot="Hello" />', { components });
  assert.equal(tagHtml.includes('Fallback'), false);
  assert.match(tagHtml, />Hello<\/section>/);
  assert.match(dataHtml, /<div data-slot="headerSlot">Hello<\/div>/);
  assert.equal(dataHtml.includes('Fallback'), false);
});

test('parseJsxComponentModule reads inline object type descriptors as object prop types', () => {
  const mod = parseJsxComponentModule('function Card(props: { cfg: { a: string }, empty: {} }) { return <div>{props.cfg.a}</div>; }');
  assert.deepEqual([mod.propMeta.cfg.type, mod.propMeta.empty.type], ['object', 'object']);
  assert.deepEqual(mod.props, ['cfg', 'empty']);
});
