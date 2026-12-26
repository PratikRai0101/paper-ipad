import test from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml, escapeJsxText, isSafeUrl, rgbToOklch, rgbToHex, roundedOr, serializeCode } from '../WebEngine/src/codegen.js';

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
