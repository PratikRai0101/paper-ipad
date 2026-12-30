import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FILTER_DEFAULTS,
  FILTER_PRESETS,
  parseFilterCss,
  buildFilterCss,
  filterToTailwind,
  applyFiltersToElement,
  isTailwindFilter,
  withBackdropBlur
} from '../WebEngine/src/filters.js';

import {
  hexToRgb,
  oklchToHex,
  isDerivedTokenExpr,
  validateTokenExpr,
  tokenSafetyProblem,
  generateOklchScale,
  buildDerivedScaleTokens
} from '../WebEngine/src/tokens-expr.js';

import { rgbToOklch, serializeCode } from '../WebEngine/src/codegen.js';
import { PaperDocument } from '../WebEngine/src/document.js';
import { tokenProblem } from '../WebEngine/src/mcp-adapter.js';
import { shaderDefaults } from '../WebEngine/src/shaders/gl-engine.js';

import { REMIX_THEMES, applyRemixThemeToClone, pickRemixThemes } from '../WebEngine/src/remix.js';

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const SVG_NS = 'http://www.w3.org/2000/svg';

function makeEl(tag, options = {}) {
  const {
    style = {},
    attrs = {},
    className = '',
    dataset = {},
    children = [],
    namespaceURI
  } = options;
  const el = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    localName: tag.toLowerCase(),
    style: { ...style },
    className,
    dataset: { ...dataset },
    attrs: { ...attrs },
    children,
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
    },
    setAttribute(name, value) {
      this.attrs[name] = String(value);
    }
  };
  if (namespaceURI) el.namespaceURI = namespaceURI;
  return el;
}

/* ------------------------------------------------------------------ */
/* filters.js                                                          */
/* ------------------------------------------------------------------ */

test('filters: defaults and curated presets are complete', () => {
  assert.deepEqual(FILTER_DEFAULTS, {
    brightness: 100,
    contrast: 100,
    saturate: 100,
    hue: 0,
    warmth: 0,
    blur: 0,
    sharpen: 0,
    backdropBlur: 0
  });

  assert.deepEqual(
    FILTER_PRESETS.map((preset) => preset.id),
    ['none', 'vivid', 'warm-film', 'noir', 'crisp', 'frosted', 'soft-dream']
  );
  for (const preset of FILTER_PRESETS) {
    assert.equal(typeof preset.label, 'string');
    assert.ok(preset.label.length > 0);
    assert.deepEqual(Object.keys(preset.values).sort(), Object.keys(FILTER_DEFAULTS).sort());
  }
  assert.deepEqual(FILTER_PRESETS[0].values, FILTER_DEFAULTS);
  assert.equal(FILTER_PRESETS.find((preset) => preset.id === 'vivid').values.saturate, 135);
  assert.equal(FILTER_PRESETS.find((preset) => preset.id === 'crisp').values.sharpen, 45);
  assert.equal(FILTER_PRESETS.find((preset) => preset.id === 'frosted').values.backdropBlur, 16);
});

test('filters: buildFilterCss omits no-op defaults and keeps clean CSS', () => {
  const built = buildFilterCss(FILTER_DEFAULTS);
  assert.deepEqual(built, { filter: '', backdropFilter: '', sharpen: 0 });
  assert.equal(buildFilterCss({}).filter, '');
  assert.equal(buildFilterCss(undefined).backdropFilter, '');
});

test('filters: parse/build round-trips CSS filters and backdrop filters', () => {
  const state = {
    brightness: 110,
    contrast: 105,
    saturate: 125,
    hue: 15,
    warmth: 0,
    blur: 4,
    sharpen: 0,
    backdropBlur: 12
  };
  const built = buildFilterCss(state);
  assert.equal(built.filter, 'brightness(110%) contrast(105%) saturate(125%) hue-rotate(15deg) blur(4px)');
  assert.equal(built.backdropFilter, 'blur(12px)');
  assert.deepEqual(parseFilterCss(built.filter, built.backdropFilter), state);

  const raw = parseFilterCss(
    'brightness(1.1) contrast(105%) saturate(0.5) hue-rotate(0.25turn) sepia(20%) blur(0.25rem)',
    'blur(10px)'
  );
  assert.equal(raw.brightness, 110);
  assert.equal(raw.contrast, 105);
  assert.equal(raw.saturate, 50);
  assert.equal(raw.hue, 90);
  assert.equal(raw.warmth, 50);
  assert.equal(raw.blur, 4);
  assert.equal(raw.backdropBlur, 10);
});

test('filters: warmth maps to sepia + warm hue, or cool hue when negative', () => {
  const warm = { ...FILTER_DEFAULTS, warmth: 55 };
  const warmBuilt = buildFilterCss(warm);
  assert.equal(warmBuilt.filter, 'sepia(22%) hue-rotate(-6.6deg)');
  const warmParsed = parseFilterCss(warmBuilt.filter, '');
  assert.equal(warmParsed.warmth, 55);
  assert.equal(warmParsed.hue, 0);

  const warmWithHue = { ...FILTER_DEFAULTS, hue: 20, warmth: 30 };
  const warmWithHueBuilt = buildFilterCss(warmWithHue);
  assert.equal(warmWithHueBuilt.filter, 'hue-rotate(20deg) sepia(12%) hue-rotate(-3.6deg)');
  const bothParsed = parseFilterCss(warmWithHueBuilt.filter, '');
  assert.equal(bothParsed.hue, 20);
  assert.equal(bothParsed.warmth, 30);

  const cool = { ...FILTER_DEFAULTS, warmth: -50 };
  const coolBuilt = buildFilterCss(cool);
  assert.equal(coolBuilt.filter, 'hue-rotate(6deg)');
  // Cool warmth shares the hue-rotate slot; rebuilding from parsed CSS is stable.
  assert.equal(buildFilterCss(parseFilterCss(coolBuilt.filter, '')).filter, coolBuilt.filter);
});

test('filters: sharpen emits an SVG filter hint and round-trips amount', () => {
  const built = buildFilterCss({ ...FILTER_DEFAULTS, sharpen: 45 });
  assert.equal(built.sharpen, 45);
  assert.match(built.filter, /^url\("data:image\/svg\+xml,/);
  assert.match(built.filter, /paper-sharpen-45/);
  assert.match(built.filter, /feConvolveMatrix/);

  assert.equal(parseFilterCss(built.filter, '').sharpen, 45);
  assert.equal(parseFilterCss('brightness(120%)', '', 32).sharpen, 32);
  assert.equal(parseFilterCss('brightness(120%)', '').sharpen, 0);
});

test('filters: every preset produces the expected CSS', () => {
  const byId = Object.fromEntries(FILTER_PRESETS.map((preset) => [preset.id, preset.values]));

  assert.equal(buildFilterCss(byId.none).filter, '');
  assert.equal(buildFilterCss(byId.vivid).filter, 'brightness(104%) contrast(108%) saturate(135%)');
  assert.match(buildFilterCss(byId['warm-film']).filter, /^brightness\(102%\) contrast\(96%\) saturate\(105%\) sepia\(22%\) hue-rotate\(-6\.6deg\)$/);
  assert.equal(buildFilterCss(byId.noir).filter, 'brightness(98%) contrast(122%) saturate(0%)');
  assert.match(buildFilterCss(byId.crisp).filter, /^contrast\(110%\) url\("data:image\/svg\+xml,/);
  assert.equal(buildFilterCss(byId.frosted).backdropFilter, 'blur(16px)');
  assert.equal(buildFilterCss(byId.frosted).filter, 'brightness(104%) saturate(115%)');
  assert.match(buildFilterCss(byId['soft-dream']).filter, /blur\(1\.5px\)$/);
  assert.match(buildFilterCss(byId['soft-dream']).filter, /sepia\(7\.2%\) hue-rotate\(-2\.16deg\)/);
});

test('filters: filterToTailwind emits clean idiomatic utilities', () => {
  assert.equal(filterToTailwind(FILTER_DEFAULTS), '');
  assert.equal(
    filterToTailwind({
      ...FILTER_DEFAULTS,
      brightness: 110,
      contrast: 105,
      saturate: 125,
      hue: 22,
      blur: 12,
      backdropBlur: 16
    }),
    'brightness-110 contrast-105 saturate-125 hue-rotate-[22deg] blur-md backdrop-blur-lg'
  );
  assert.equal(filterToTailwind({ ...FILTER_DEFAULTS, hue: 15 }), 'hue-rotate-15');
  assert.equal(filterToTailwind({ ...FILTER_DEFAULTS, hue: -15 }), '-hue-rotate-15');
  assert.equal(filterToTailwind({ ...FILTER_DEFAULTS, blur: 10 }), 'blur-[10px]');
  assert.equal(filterToTailwind({ ...FILTER_DEFAULTS, blur: 8, backdropBlur: 8 }), 'blur backdrop-blur');
  assert.equal(filterToTailwind({ ...FILTER_DEFAULTS, saturate: 0 }), 'saturate-0');
  assert.equal(
    filterToTailwind({ ...FILTER_DEFAULTS, warmth: 50 }),
    'sepia-[20%] hue-rotate-[-6deg]'
  );
  assert.equal(filterToTailwind({ ...FILTER_DEFAULTS, sharpen: 45 }), 'contrast-[103.6%]');
});

test('filters: applyFiltersToElement preserves drop-shadow() and syncs backdrop + dataset', () => {
  const el = {
    style: { filter: 'drop-shadow(0 4px 8px rgba(0, 0, 0, 0.25)) drop-shadow(0 1px 2px #000)' },
    dataset: {}
  };
  applyFiltersToElement(el, { ...FILTER_DEFAULTS, brightness: 110, backdropBlur: 12 });
  assert.equal(
    el.style.filter,
    'drop-shadow(0 4px 8px rgba(0, 0, 0, 0.25)) drop-shadow(0 1px 2px #000) brightness(110%)'
  );
  assert.equal(el.style.backdropFilter, 'blur(12px)');
  assert.equal(el.style.webkitBackdropFilter, 'blur(12px)');
  assert.equal(el.dataset.filterSharpen, '0');

  applyFiltersToElement(el, { ...FILTER_DEFAULTS, sharpen: 45 });
  assert.match(el.style.filter, /^drop-shadow\(0 4px 8px rgba\(0, 0, 0, 0\.25\)\) drop-shadow\(0 1px 2px #000\) url\("data:image\/svg\+xml,/);
  assert.equal(el.style.backdropFilter, '');
  assert.equal(el.style.webkitBackdropFilter, '');
  assert.equal(el.dataset.filterSharpen, '45');

  applyFiltersToElement(el, FILTER_DEFAULTS);
  assert.equal(el.style.filter, 'drop-shadow(0 4px 8px rgba(0, 0, 0, 0.25)) drop-shadow(0 1px 2px #000)');
  assert.equal(el.dataset.filterSharpen, '0');

  // CSSStyleDeclaration-like hosts receive setProperty calls too.
  const calls = [];
  const apiEl = {
    style: {
      getPropertyValue: (prop) => (prop === 'filter' ? 'drop-shadow(0 0 2px red)' : ''),
      setProperty: (prop, value) => calls.push([prop, value])
    },
    dataset: {}
  };
  applyFiltersToElement(apiEl, { ...FILTER_DEFAULTS, brightness: 90 });
  const filterCall = calls.find(([prop]) => prop === 'filter');
  assert.ok(filterCall);
  assert.match(filterCall[1], /^drop-shadow\(0 0 2px red\) brightness\(90%\)$/);
  assert.ok(calls.some(([prop]) => prop === 'backdrop-filter'));
  assert.ok(calls.some(([prop]) => prop === '-webkit-backdrop-filter'));
});

/* ------------------------------------------------------------------ */
/* tokens-expr.js                                                      */
/* ------------------------------------------------------------------ */

test('tokens-expr: hexToRgb handles short and long hex forms', () => {
  assert.deepEqual(hexToRgb('#FF0000'), { r: 255, g: 0, b: 0 });
  assert.deepEqual(hexToRgb('#0f0'), { r: 0, g: 255, b: 0 });
  assert.deepEqual(hexToRgb('#11223380'), { r: 17, g: 34, b: 51 });
  assert.equal(hexToRgb('not-a-color'), null);
  assert.equal(hexToRgb('#12'), null);
  assert.equal(hexToRgb(null), null);
});

test('tokens-expr: rgbToOklch <-> oklchToHex round-trips within ±2/255', () => {
  const samples = [
    '#FF0000', '#00FF00', '#0000FF',
    '#FFFF00', '#00FFFF', '#FF00FF',
    '#808080', '#B85032', '#2563EB',
    '#10B981', '#F59E0B', '#F7F4EC',
    '#111318', '#6366F1', '#C2410C',
    '#FFFFFF', '#000000'
  ];
  for (const hex of samples) {
    const rgb = hexToRgb(hex);
    const { L, C, H } = rgbToOklch(rgb.r, rgb.g, rgb.b);
    const roundTrip = oklchToHex(L, C, H);
    assert.match(roundTrip, /^#[0-9A-F]{6}$/);
    const back = hexToRgb(roundTrip);
    assert.ok(Math.abs(rgb.r - back.r) <= 2, `${hex}: R ${rgb.r} -> ${back.r}`);
    assert.ok(Math.abs(rgb.g - back.g) <= 2, `${hex}: G ${rgb.g} -> ${back.g}`);
    assert.ok(Math.abs(rgb.b - back.b) <= 2, `${hex}: B ${rgb.b} -> ${back.b}`);
  }
});

test('tokens-expr: oklchToHex clamps out-of-gamut chroma to valid sRGB', () => {
  assert.equal(oklchToHex(1, 0, 0), '#FFFFFF');
  assert.equal(oklchToHex(0, 0, 0), '#000000');
  const clamped = oklchToHex(0.7, 0.5, 30);
  // Extreme chroma clamps channels instead of producing NaN or out-of-range hex.
  assert.match(clamped, /^#[0-9A-F]{6}$/);
});

test('tokens-expr: generateOklchScale builds an 11-step monotonic ramp', () => {
  const steps = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];
  for (const base of ['#2563EB', '#FF0000', '#10B981', '#808080', '#B85032']) {
    const scale = generateOklchScale(base);
    assert.equal(scale.length, 11);
    assert.deepEqual(scale.map((entry) => entry.step), steps);

    const declaredLightness = [];
    const actualLightness = [];
    for (const entry of scale) {
      assert.match(entry.hex, /^#[0-9A-F]{6}$/);
      assert.match(entry.oklch, /^oklch\(\d+\.\d% \d\.\d{3} \d+\.\d\)$/);
      assert.ok(entry.colorMixExpr.startsWith(`color-mix(in oklch, ${base.toUpperCase()}`));
      const match = /^oklch\(([\d.]+)%/.exec(entry.oklch);
      assert.ok(match);
      declaredLightness.push(Number(match[1]));
      const rgb = hexToRgb(entry.hex);
      actualLightness.push(rgbToOklch(rgb.r, rgb.g, rgb.b).L);
    }
    for (let i = 1; i < scale.length; i += 1) {
      assert.ok(
        declaredLightness[i] < declaredLightness[i - 1],
        `${base}: declared lightness not decreasing at ${steps[i]} (${declaredLightness[i]} vs ${declaredLightness[i - 1]})`
      );
      assert.ok(
        actualLightness[i] < actualLightness[i - 1],
        `${base}: hex lightness not decreasing at ${steps[i]} (${actualLightness[i]} vs ${actualLightness[i - 1]})`
      );
    }
    // 50 should be light and 950 dark.
    assert.ok(declaredLightness[0] >= 95);
    assert.ok(declaredLightness[10] <= 22);
  }
  assert.throws(() => generateOklchScale('nope'));
});

test('tokens-expr: isDerivedTokenExpr recognizes only safe derived functions', () => {
  assert.equal(isDerivedTokenExpr('color-mix(in oklch, var(--color-brand) 25%, white)'), true);
  assert.equal(isDerivedTokenExpr('calc(var(--spacing-gap) * 2)'), true);
  assert.equal(isDerivedTokenExpr('min(12px, 2vw)'), true);
  assert.equal(isDerivedTokenExpr('max(1rem, 16px)'), true);
  assert.equal(isDerivedTokenExpr('clamp(1rem, 2vw, 2rem)'), true);

  assert.equal(isDerivedTokenExpr('#B85032'), false);
  assert.equal(isDerivedTokenExpr('var(--color-brand)'), false);
  assert.equal(isDerivedTokenExpr('url(javascript:alert(1))'), false);
  assert.equal(isDerivedTokenExpr('color-mix(in oklch, red, blue); color: red'), false);
  assert.equal(isDerivedTokenExpr('calc(100% - 8px'), false);
  assert.equal(isDerivedTokenExpr('calc(100% -)'), false);
  assert.equal(isDerivedTokenExpr(''), false);
  assert.equal(isDerivedTokenExpr(null), false);
});

test('tokens-expr: validateTokenExpr accepts valid values and rejects unsafe syntax', () => {
  const valid = [
    ['color', 'color-mix(in oklch, var(--color-brand) 25%, white)'],
    ['color', 'color-mix(in srgb, #B85032 40%, white)'],
    ['color', 'color-mix(in oklch longer hue, red, blue)'],
    ['color', '#B85032'],
    ['color', 'oklch(62% 0.12 45)'],
    ['spacing', 'calc(var(--spacing-gap) * 2)'],
    ['spacing', 'clamp(1rem, 2vw, 2rem)'],
    ['spacing', 'min(12px, 2vw)'],
    ['radius', '18px'],
    ['letterSpacing', '-0.03em'],
    ['fontSize', '1.5rem'],
    ['color', 'var(--color-brand)']
  ];
  for (const [type, value] of valid) {
    assert.equal(validateTokenExpr(type, value), null, `expected valid: ${type} ${value}`);
  }

  const invalid = [
    ['color', 'color-mix(in oklch, red, blue); color: red'],
    ['color', 'color-mix(in oklch, red, blue){}'],
    ['color', 'color-mix(in oklch, <script>, blue)'],
    ['color', 'url(javascript:alert(1))'],
    ['color', 'url(https://evil.example/x.png)'],
    ['spacing', 'expression(alert(1))'],
    ['spacing', 'calc(100% - 8px'],
    ['spacing', 'calc(100% - 8px))'],
    ['spacing', 'calc()'],
    ['spacing', 'calc(100% -)'],
    ['spacing', 'calc(1 + * 2)'],
    ['spacing', 'calc(100% 8px)'],
    ['color', 'color-mix(red, blue)'],
    ['color', 'color-mix(in nope, red, blue)'],
    ['color', 'color-mix(in oklch, red)'],
    ['color', 'color-mix(in oklch, red 150%, blue)'],
    ['color', 'color-mix(in oklch, red 25% 30%, blue)'],
    ['spacing', 'color-mix(in oklch, red, blue)'],
    ['color', 'calc(1 + 1)'],
    ['spacing', 'calc(100% / 0)']
  ];
  for (const [type, value] of invalid) {
    assert.equal(typeof validateTokenExpr(type, value), 'string', `expected error: ${type} ${value}`);
    assert.ok(validateTokenExpr(type, value).length > 0);
  }
});

test('tokens-expr: buildDerivedScaleTokens emits Paper token objects in oklch and color-mix modes', () => {
  const steps = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];
  const scale = generateOklchScale('#B85032');
  const tokens = buildDerivedScaleTokens('--color-brand', '#B85032');
  assert.equal(tokens.length, 11);
  assert.deepEqual(tokens.map((token) => token.cssVar), steps.map((step) => `--color-brand-${step}`));
  for (let i = 0; i < tokens.length; i += 1) {
    assert.deepEqual(tokens[i], {
      group: 'Color',
      name: `--color-brand-${steps[i]}`,
      cssVar: `--color-brand-${steps[i]}`,
      type: 'color',
      value: scale[i].hex
    });
    assert.equal(validateTokenExpr('color', tokens[i].value), null);
  }

  const mixTokens = buildDerivedScaleTokens('--color-brand', '#B85032', { mode: 'color-mix' });
  assert.equal(mixTokens.length, 11);
  assert.equal(
    mixTokens.find((token) => token.cssVar === '--color-brand-100').value,
    'color-mix(in oklch, var(--color-brand) 25%, white)'
  );
  for (const token of mixTokens) {
    assert.ok(token.value.startsWith('color-mix(in oklch, var(--color-brand) '), token.value);
    assert.equal(validateTokenExpr('color', token.value), null, token.value);
    assert.equal(token.group, 'Color');
    assert.equal(token.type, 'color');
  }

  const bareTokens = buildDerivedScaleTokens('brand', '#B85032', { mode: 'color-mix' });
  assert.equal(bareTokens[0].cssVar, '--brand-50');
  assert.equal(bareTokens[1].value, 'color-mix(in oklch, var(--brand) 25%, white)');
});

/* ------------------------------------------------------------------ */
/* remix.js                                                            */
/* ------------------------------------------------------------------ */

test('remix: REMIX_THEMES contains eight complete, distinct design directions', () => {
  assert.equal(REMIX_THEMES.length, 8);
  assert.equal(new Set(REMIX_THEMES.map((theme) => theme.id)).size, 8);

  const expected = {
    'editorial-serif': { surface: '#F7F4EC', ink: '#1A1917', accent: '#B85032', radius: '4px', fonts: ['Newsreader', 'New York'] },
    'swiss-minimal': { surface: '#FFFFFF', ink: '#111111', accent: '#2563EB', radius: '0px', fonts: ['Inter', 'SF Pro'] },
    'neo-brutalist-mono': { surface: '#F4F4F0', ink: '#0D0D0D', accent: '#84CC16', radius: '0px', fonts: ['JetBrains Mono', 'SF Mono'] },
    'soft-glass': { surface: '#F1F5F9', ink: '#0F172A', accent: '#6366F1', radius: '20px', fonts: ['Plus Jakarta Sans'] },
    'midnight-studio': { surface: '#111318', ink: '#F5F5F7', accent: '#F59E0B', radius: '12px', fonts: ['Space Grotesk'] },
    'botanical-calm': { surface: '#F2F5F0', ink: '#1A2E22', accent: '#10B981', radius: '16px', fonts: ['Fraunces', 'DM Sans'] },
    'warm-sand': { surface: '#FBF7F0', ink: '#2C221E', accent: '#C2410C', radius: '10px', fonts: ['Instrument Serif', 'Inter'] },
    'cobalt-blueprint': { surface: '#EFF6FF', ink: '#0B1B3B', accent: '#1D4ED8', radius: '6px', fonts: ['IBM Plex Sans', 'IBM Plex Mono'] }
  };

  for (const theme of REMIX_THEMES) {
    const spec = expected[theme.id];
    assert.ok(spec, `unexpected theme ${theme.id}`);
    assert.equal(typeof theme.label, 'string');
    assert.ok(theme.label.length > 0);
    assert.equal(theme.colors.surface, spec.surface);
    assert.equal(theme.colors.ink, spec.ink);
    assert.equal(theme.colors.accent, spec.accent);
    assert.equal(theme.radius, spec.radius);
    assert.ok(theme.fonts.display && theme.fonts.body && theme.fonts.mono);
    const fontPool = `${theme.fonts.display} ${theme.fonts.body} ${theme.fonts.mono}`;
    for (const font of spec.fonts) assert.ok(fontPool.includes(font), `${theme.id} missing font ${font}`);
    assert.ok(theme.colors.surfaceAlt && theme.colors.muted && theme.colors.accentInk && theme.colors.border);
  }
  assert.equal(REMIX_THEMES.find((theme) => theme.id === 'midnight-studio').mode, 'dark');
  assert.equal(REMIX_THEMES.find((theme) => theme.id === 'neo-brutalist-mono').borderWidth, '2px');
});

test('remix: pickRemixThemes returns distinct themes and cycles with seed', () => {
  const picked = pickRemixThemes(3, 0);
  assert.equal(picked.length, 3);
  assert.equal(new Set(picked.map((theme) => theme.id)).size, 3);
  for (const theme of picked) assert.ok(REMIX_THEMES.includes(theme));

  const next = pickRemixThemes(3, 1);
  assert.equal(new Set(next.map((theme) => theme.id)).size, 3);
  assert.notDeepEqual(next.map((theme) => theme.id), picked.map((theme) => theme.id));
  assert.notEqual(next[0].id, picked[0].id);

  const all = pickRemixThemes(8, 5);
  assert.equal(all.length, 8);
  assert.equal(new Set(all.map((theme) => theme.id)).size, 8);
  assert.deepEqual(pickRemixThemes(3, 8).map((theme) => theme.id), pickRemixThemes(3, 0).map((theme) => theme.id));
  assert.deepEqual(pickRemixThemes(0), []);
  assert.deepEqual(pickRemixThemes(-2), []);
  assert.equal(pickRemixThemes(20, 2).length, 8);
  assert.equal(new Set(pickRemixThemes(20, 2).map((theme) => theme.id)).size, 8);
  assert.equal(pickRemixThemes().length, 3);
});

test('remix: applyRemixThemeToClone remaps colors, fonts and radii without touching layout or media', () => {
  const theme = REMIX_THEMES.find((entry) => entry.id === 'editorial-serif');

  const heading = makeEl('h1', { style: { color: '#111111', fontSize: '48px' } });
  const code = makeEl('code', { style: { color: '#111111', fontFamily: 'Menlo, monospace' } });
  const icon = makeEl('i', { className: 'material-icons', style: { fontFamily: 'Material Icons', color: '#111111' } });
  const muted = makeEl('p', { style: { color: '#6B7280' } });
  const tinted = makeEl('div', { style: { backgroundColor: '#DBEAFE', color: '#1E3A8A' } });
  const textDefault = makeEl('p', { style: {} });

  const card = makeEl('div', {
    style: {
      backgroundColor: '#FFFFFF',
      color: '#6B7280',
      fontFamily: 'Arial, sans-serif',
      borderRadius: '12px',
      border: '1px solid #E5E7EB',
      padding: '24px',
      display: 'grid',
      gridTemplateColumns: '1fr 2fr',
      gap: '16px'
    },
    className: 'card',
    children: [heading, code, icon, muted, tinted, textDefault]
  });

  const button = makeEl('button', {
    style: {
      backgroundColor: '#2563EB',
      color: '#FFFFFF',
      borderRadius: '999px',
      padding: '12px 20px',
      display: 'inline-flex',
      alignItems: 'center'
    },
    children: [makeEl('span', { style: { color: '#FFFFFF' } })]
  });

  const shaderHost = makeEl('div', {
    attrs: { 'data-shader': 'fluted-glass', 'data-shader-angle': '132' },
    style: { backgroundColor: '#111111', borderRadius: '11px', height: '152px' },
    children: [
      makeEl('canvas', {
        className: 'paper-gl-canvas',
        style: { width: '100%', height: '100%', display: 'block', backgroundColor: '#000000' }
      }),
      makeEl('span', { dataset: { shaderChip: 'true' }, style: { backgroundColor: 'rgba(16, 16, 18, 0.72)', color: '#EFEFE4' } })
    ]
  });

  const image = makeEl('img', {
    attrs: { src: 'https://example.com/photo.jpg', alt: 'Photo' },
    style: { borderRadius: '12px', objectFit: 'cover' }
  });

  const path = makeEl('path', {
    namespaceURI: SVG_NS,
    attrs: { d: 'M0 0L10 10Z', fill: '#2563EB', stroke: 'none' }
  });
  const gradientFill = makeEl('rect', {
    namespaceURI: SVG_NS,
    attrs: { width: '20', height: '20', fill: 'url(#grad)', stroke: '#1A1917' }
  });
  const stop = makeEl('stop', {
    namespaceURI: SVG_NS,
    attrs: { offset: '0', 'stop-color': '#FFFFFF' }
  });
  const svg = makeEl('svg', {
    namespaceURI: SVG_NS,
    attrs: { viewBox: '0 0 20 20', xmlns: SVG_NS, fill: 'none' },
    children: [path, gradientFill, stop]
  });

  const root = makeEl('div', {
    style: {
      backgroundColor: '#F7F4EC',
      color: '#111111',
      fontFamily: 'Georgia, serif',
      borderRadius: '16px',
      width: '600px',
      padding: '40px',
      display: 'flex',
      flexDirection: 'column',
      backgroundImage: 'linear-gradient(135deg, #ffffff, #f2f2f2)'
    },
    className: 'paper-artboard',
    children: [card, button, shaderHost, image, svg]
  });

  assert.doesNotThrow(() => applyRemixThemeToClone(root, theme));

  // Root: surface, ink, body face, theme radius; layout & background image intact.
  assert.equal(root.style.backgroundColor, theme.colors.surface);
  assert.equal(root.style.color, theme.colors.ink);
  assert.equal(root.style.fontFamily, theme.fonts.body);
  assert.equal(root.style.borderRadius, theme.radius);
  assert.equal(root.style.width, '600px');
  assert.equal(root.style.padding, '40px');
  assert.equal(root.style.display, 'flex');
  assert.equal(root.style.flexDirection, 'column');
  assert.equal(root.style.backgroundImage, 'linear-gradient(135deg, #ffffff, #f2f2f2)');
  assert.equal(root.dataset.remixTheme, theme.id);

  // Card: panel surface, muted copy, body face, theme radius, border color remapped.
  assert.equal(card.style.backgroundColor, theme.colors.surfaceAlt);
  assert.equal(card.style.color, theme.colors.muted);
  assert.equal(card.style.fontFamily, theme.fonts.body);
  assert.equal(card.style.borderRadius, theme.radius);
  assert.equal(card.style.borderColor, theme.colors.border);
  assert.equal(card.style.padding, '24px');
  assert.equal(card.style.display, 'grid');
  assert.equal(card.style.gridTemplateColumns, '1fr 2fr');
  assert.equal(card.style.gap, '16px');

  // Typography hierarchy.
  assert.equal(heading.style.fontFamily, theme.fonts.display);
  assert.equal(code.style.fontFamily, theme.fonts.mono);
  assert.equal(icon.style.fontFamily, 'Material Icons');
  assert.equal(muted.style.color, theme.colors.muted);
  assert.equal(tinted.style.backgroundColor, theme.colors.accentSoft);
  assert.equal(tinted.style.color, theme.colors.accent);
  assert.equal(textDefault.style.fontFamily, theme.fonts.body);

  // Accent button + white label + pill radius.
  assert.equal(button.style.backgroundColor, theme.colors.accent);
  assert.equal(button.style.color, theme.colors.accentInk);
  assert.equal(button.style.borderRadius, '999px');
  assert.equal(button.style.padding, '12px 20px');
  assert.equal(button.style.display, 'inline-flex');
  assert.equal(button.children[0].style.color, theme.colors.accentInk);

  // Shader subtree untouched.
  assert.equal(shaderHost.style.backgroundColor, '#111111');
  assert.equal(shaderHost.style.borderRadius, '11px');
  assert.equal(shaderHost.attrs['data-shader-angle'], '132');
  assert.equal(shaderHost.children[0].style.backgroundColor, '#000000');
  assert.equal(shaderHost.children[1].style.backgroundColor, 'rgba(16, 16, 18, 0.72)');
  assert.equal(shaderHost.children[1].style.color, '#EFEFE4');

  // Image untouched.
  assert.equal(image.attrs.src, 'https://example.com/photo.jpg');
  assert.equal(image.style.borderRadius, '12px');
  assert.equal(image.style.objectFit, 'cover');

  // SVG structure and URL references preserved; concrete colors remapped.
  assert.equal(svg.attrs.viewBox, '0 0 20 20');
  assert.equal(svg.attrs.fill, 'none');
  assert.equal(path.attrs.d, 'M0 0L10 10Z');
  assert.equal(path.attrs.stroke, 'none');
  assert.equal(path.attrs.fill, theme.colors.accent);
  assert.equal(gradientFill.attrs.fill, 'url(#grad)');
  assert.equal(gradientFill.attrs.width, '20');
  assert.equal(gradientFill.attrs.stroke, theme.colors.ink);
  assert.equal(stop.attrs.offset, '0');
  assert.equal(stop.attrs['stop-color'], theme.colors.surface);
});

test('remix: dark themes invert surfaces and keep text contrast', () => {
  const midnight = REMIX_THEMES.find((entry) => entry.id === 'midnight-studio');
  const card = makeEl('div', {
    style: { backgroundColor: '#E5E7EB', color: '#374151' },
    children: [
      makeEl('span', { style: { color: '#6B7280' } }),
      makeEl('div', {
        style: { backgroundColor: '#111111', color: '#FFFFFF', borderRadius: '8px' },
        children: [makeEl('span', { style: { color: '#FFFFFF' } })]
      }),
      makeEl('div', {
        style: { backgroundColor: '#F59E0B', color: '#FFFFFF' },
        children: [makeEl('span', { style: { color: '#FFFFFF' } })]
      })
    ]
  });
  const root = makeEl('div', {
    style: { backgroundColor: '#FFFFFF', color: '#111111', width: '400px' },
    children: [card]
  });

  applyRemixThemeToClone(root, midnight);
  assert.equal(root.style.backgroundColor, midnight.colors.surface);
  assert.equal(root.style.color, midnight.colors.ink);
  assert.equal(card.style.backgroundColor, midnight.colors.surfaceAlt);
  assert.equal(card.style.color, midnight.colors.ink);
  assert.equal(card.children[0].style.color, midnight.colors.muted);

  const darkButton = card.children[1];
  assert.equal(darkButton.style.backgroundColor, midnight.colors.ink);
  assert.equal(darkButton.style.color, midnight.colors.surface);
  assert.equal(darkButton.children[0].style.color, midnight.colors.surface);

  const accentBlock = card.children[2];
  assert.equal(accentBlock.style.backgroundColor, midnight.colors.accent);
  assert.equal(accentBlock.style.color, midnight.colors.accentInk);
  assert.equal(accentBlock.children[0].style.color, midnight.colors.accentInk);
});

test('remix: works on minimal mock nodes, handles theme ids, and preserves display/radius edge cases', () => {
  const minimal = { tagName: 'DIV', style: { background: '#ffffff', color: '#000000' } };
  assert.doesNotThrow(() => applyRemixThemeToClone(minimal, REMIX_THEMES[1]));
  assert.equal(minimal.style.backgroundColor, REMIX_THEMES[1].colors.surface);
  assert.equal(minimal.style.color, REMIX_THEMES[1].colors.ink);
  assert.equal(minimal.style.fontFamily, REMIX_THEMES[1].fonts.body);

  const circle = makeEl('div', { style: { borderRadius: '50%' } });
  const zero = makeEl('div', { style: { borderRadius: '0px' } });
  const root = makeEl('div', { style: {}, children: [circle, zero] });
  applyRemixThemeToClone(root, 'soft-glass');
  assert.equal(circle.style.borderRadius, '50%');
  assert.equal(zero.style.borderRadius, '20px');

  // Invalid or missing inputs do not throw.
  assert.doesNotThrow(() => applyRemixThemeToClone(null, REMIX_THEMES[0]));
  assert.doesNotThrow(() => applyRemixThemeToClone(makeEl('div'), { id: 'missing' }));
  assert.doesNotThrow(() => applyRemixThemeToClone(makeEl('div'), null));
});

/* ------------------------------------------------------------------ */
/* Audit regressions                                                   */
/* ------------------------------------------------------------------ */

/** Runs `fn` with a browser global replaced, then puts it back */
function withGlobal(name, value, fn) {
  const previous = globalThis[name];
  globalThis[name] = value;
  try { return fn(); } finally {
    if (previous === undefined) delete globalThis[name]; else globalThis[name] = previous;
  }
}

test('tokens: unsafe values are rejected by every way in, even where the browser would accept them', () => {
  const unsafe = [
    'var(--missing, url(http://127.0.0.1:9/x.png))',
    'var(--x, \\75rl(http://127.0.0.1:9/x.png))',
    'red; background-image: url(http://127.0.0.1:9/x.png)',
    'var(--x, image-set("http://127.0.0.1:9/x.png" 1x))',
    'red/**/',
    'red}',
    '<b>',
    'expression(alert(1))',
    'red\u0000'
  ];
  withGlobal('CSS', { supports: () => true }, () => {
    for (const value of unsafe) {
      const label = JSON.stringify(value);
      assert.ok(tokenSafetyProblem(value), label);
      assert.ok(tokenProblem({ name: 'x', cssVar: '--color-x', type: 'color', value }), `MCP ${label}`);
      const doc = new PaperDocument();
      const before = doc.tokens.length;
      assert.throws(() => doc.createTokens([{ name: 'color-x', type: 'color', value }]), /Invalid token value/, `create ${label}`);
      assert.equal(doc.tokens.length, before);
      doc.createTokens([{ name: 'color-x', type: 'color', value: '#123456' }]);
      assert.throws(() => doc.setTokens([{ name: 'color-x', value }]), /Invalid token value/, `set ${label}`);
      const token = doc.tokens.find((t) => t.name === 'color-x');
      assert.equal(token.value, '#123456');

      token.value = value; // As if it had come from an older build
      for (const css of [doc.toTokensCss(), doc.toCssVars(), JSON.stringify(doc.getCssVarsMap())]) assert.ok(!css.includes('--color-x'), `CSS ${label}`);
      const saved = { ...doc.toJSON(), tokens: [{ name: 'color-x', cssVar: '--color-x', group: 'Colors', type: 'color', value }] };
      assert.ok(!PaperDocument.fromJSON(saved).tokens.some((t) => t.name === 'color-x'), `load ${label}`);
    }
    for (const value of ['#fff', 'var(--color-x, red)', 'rgb(1 2 3 / 50%)', '"Inter", sans-serif']) assert.equal(tokenSafetyProblem(value), null, value);
  });
});

test('tokens: a ramp of a token with a readable name still gets valid CSS variables', () => {
  for (const base of ['--color-brand', 'Brand Blue / 2', 'Größe!', '']) {
    for (const { cssVar } of buildDerivedScaleTokens(base, '#007FFF')) assert.match(cssVar, /^--[\w-]+$/, base);
  }
  assert.equal(buildDerivedScaleTokens('Brand Blue', '#007FFF')[0].cssVar, '--Brand-Blue-50');
});

test('filters: Tailwind export writes a list it has no utilities for as an arbitrary property', () => {
  const classes = (filter, backdropFilter = 'none') => {
    const cs = { display: 'block', filter, backdropFilter, backgroundColor: 'rgba(0, 0, 0, 0)', color: 'rgb(0, 0, 0)' };
    const el = {
      tagName: 'IMG', dataset: { label: 'Photo' }, className: '', classList: { contains: () => false }, childNodes: [], children: [], attributes: [],
      offsetWidth: 10, offsetHeight: 10, style: Object.assign([], { getPropertyValue: () => '' }),
      getAttribute: () => null, hasAttribute: () => false, querySelectorAll: () => [], querySelector: () => null, matches: () => false, closest: () => null
    };
    return withGlobal('getComputedStyle', () => cs, () => serializeCode(el, 'tailwind'));
  };
  const mixed = classes('brightness(1.1) invert(1)', 'blur(12px) saturate(1.8)');
  assert.ok(mixed.includes('[filter:brightness(1.1)_invert(1)]'), mixed);
  assert.ok(mixed.includes('[backdrop-filter:blur(12px)_saturate(1.8)]'), mixed);
  assert.doesNotMatch(mixed, /\bbrightness-110\b|backdrop-blur/, 'not half of it as utilities');
  const plain = classes('brightness(1.1)', 'blur(12px)');
  assert.ok(plain.includes('brightness-110') && plain.includes('backdrop-blur-md'), plain);
  for (const value of ['grayscale(1)', 'opacity(0.5)', 'drop-shadow(0 1px 2px red)', 'url(#f)']) assert.equal(isTailwindFilter(value), false, value);
});

test('filters: adjustments keep the functions a stylesheet or the layer defines and they cannot edit', () => {
  assert.equal(withBackdropBlur('saturate(1.8) blur(4px) brightness(0.9)', 12), 'saturate(1.8) blur(12px) brightness(0.9)');
  assert.equal(withBackdropBlur('saturate(1.8) blur(4px)', 0), 'saturate(1.8)');
  assert.equal(withBackdropBlur('', 6), 'blur(6px)');

  withGlobal('getComputedStyle', () => ({ filter: 'drop-shadow(0 1px 2px red) invert(1) brightness(1.5)', backdropFilter: 'saturate(1.8)' }), () => {
    const el = { style: {}, dataset: {} };
    applyFiltersToElement(el, { ...FILTER_DEFAULTS, contrast: 120, backdropBlur: 8 });
    assert.equal(el.style.filter, 'drop-shadow(0 1px 2px red) invert(1) contrast(120%)');
    assert.equal(el.style.backdropFilter, 'saturate(1.8) blur(8px)');
  });
});

test('shaders: defaults cover every setting, and particles glow at 0.72', () => {
  assert.deepEqual(shaderDefaults('particle-system'), { angle: 120, tilt: 54, speed: 1, intensity: 0.72, scale: 1 });
});

test('tokens-expr: color-mix rejects bare var and trailing function call color stops', () => {
  for (const value of [
    'color-mix(in oklch, var, blue)',
    'color-mix(in oklch, rgb(255, 0, 0) injected(), blue)',
    'color-mix(in oklch, var(--brand) foo(), blue)'
  ]) {
    assert.equal(typeof validateTokenExpr('color', value), 'string', value);
  }
  assert.equal(validateTokenExpr('color', 'color-mix(in oklch, rgb(255, 0, 0) 25%, var(--brand))'), null);
});

test('remix: percentage oklch chroma matches decimal form and transparent roots keep dark children dark', () => {
  const theme = REMIX_THEMES.find((entry) => entry.id === 'editorial-serif');
  const mappedBackground = (background) => {
    const root = makeEl('div', {
      style: { backgroundColor: '#FFFFFF', color: '#111111' },
      children: [makeEl('div', { style: { backgroundColor: background } })]
    });
    applyRemixThemeToClone(root, theme);
    return root.children[0].style.backgroundColor;
  };
  assert.equal(mappedBackground('oklch(60% 50% 30)'), mappedBackground('oklch(60% 0.2 30)'));
  assert.equal(mappedBackground('oklch(60% 5% 30)'), mappedBackground('oklch(60% 0.02 30)'));
  assert.notEqual(mappedBackground('oklch(60% 5% 30)'), theme.colors.accent);

  const transparent = makeEl('div', {
    style: { backgroundColor: 'rgba(0, 0, 0, 0)', color: '#111111' },
    children: [makeEl('div', { style: { backgroundColor: '#111111', color: '#FFFFFF' } })]
  });
  applyRemixThemeToClone(transparent, theme);
  assert.equal(transparent.children[0].style.backgroundColor, theme.colors.ink);
  assert.notEqual(transparent.children[0].style.backgroundColor, theme.colors.surface);
  assert.equal(transparent.children[0].style.color, theme.colors.surface);
});
