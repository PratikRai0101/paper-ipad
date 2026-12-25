/**
 * Automated zero-dependency regression test suite for Paper for iPad's WebEngine core.
 * Runs via `node --test tests/engine.test.mjs` (both locally and in GitHub Actions CI).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml, rgbToHex, rgbToOklch, rgbToOklchLabel } from '../WebEngine/src/codegen.js';

test('escapeHtml neutralizes XSS payloads in artboard names and data-label attributes', () => {
  const payload = `<img src=x onerror="window.webkit.messageHandlers.paperNative.postMessage({type:'deleteProject'})">`;
  const escaped = escapeHtml(payload);
  assert.ok(!escaped.includes('<img'), 'must escape <');
  assert.ok(!escaped.includes('>'), 'must escape >');
  assert.ok(!escaped.includes('"'), 'must escape "');
  assert.ok(escaped.includes('&lt;img') && escaped.includes('&quot;'));
});

test('rgbToOklch computes accurate CSS Color 4 OKLCH values (not fake luminance)', () => {
  // Pure red #FF0000 in OKLCH is ~62.8% lightness, ~0.258 chroma, ~29.2° hue
  const red = rgbToOklch(255, 0, 0);
  assert.ok(Math.abs(red.L * 100 - 62.796) < 0.2, `Expected L~62.8%, got ${(red.L * 100).toFixed(2)}%`);
  assert.ok(Math.abs(red.C - 0.2577) < 0.005, `Expected C~0.258, got ${red.C.toFixed(4)}`);
  assert.ok(Math.abs(red.H - 29.23) < 0.5, `Expected H~29.2°, got ${red.H.toFixed(2)}°`);

  // Pure white & black
  const white = rgbToOklch(255, 255, 255);
  assert.ok(Math.abs(white.L - 1.0) < 0.002);
  assert.ok(white.C < 0.001);

  const black = rgbToOklch(0, 0, 0);
  assert.equal(black.L, 0);
  assert.equal(black.C, 0);

  // Label formatting
  const redLbl = rgbToOklchLabel('rgb(255, 0, 0)');
  assert.match(redLbl, /^62\.8% 0\.258 29\.2°$/);
});

test('rgbToHex handles rgb, rgba, and transparent values cleanly', () => {
  assert.equal(rgbToHex('rgb(129, 172, 236)'), '#81ACEC');
  assert.equal(rgbToHex('rgba(24, 24, 26, 0.9)'), '#18181A');
  assert.equal(rgbToHex('rgba(0, 0, 0, 0)'), null);
  assert.equal(rgbToHex('transparent'), null);
});
