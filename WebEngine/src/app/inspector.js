/**
 * Right-hand Inspector: syncing every field from the selected layer, modern component
 * instance props / fill stack rendering, and all inspector input event bindings.
 * Public API: createInspector(app, { scheduleAutoSave }) -> {
 *   syncInspectorValues, redrawSelected, bindInspectorBindings
 * }.
 */
import { cssColor, escapeHtml, extractSelectionColors, rgbToHex } from '../codegen.js';
import { INSTANCE, instanceProps, nodeSelector } from '../components.js';
import { FILTER_PRESETS, effectiveFilters, withBackdropBlur } from '../filters.js';
import { describeFill, fillLayers, formatShadow, gradientLayer, hexOf, keepAlpha, parseShadow, recolorFill, solidLayer } from '../fills.js';
import { parseSvgPathToPoints, pointsToSvgPath } from '../vector-pen.js';
import { SHADER_CATALOG } from '../shaders/gl-engine.js';
import {
  CORNERS, FILTER_SLIDERS, SHADOW_FIELDS, SHADOW_PRESETS,
  alphaLabel, clampInt, equalTracks, gridSpan, gridTracks, parseHex, readFilters, writeFilters
} from './shared.js';

export function createInspector(app, { scheduleAutoSave }) {
  const syncInstanceProps = (instance, show) => {
    const box = document.getElementById('instanceProps');
    const reset = /** @type {HTMLButtonElement} */ (document.getElementById('btnResetOverrides'));
    const comp = instance && app.document.getComponent(instance.dataset.componentRef);
    box.classList.toggle('hidden', !comp);
    reset.classList.toggle('hidden', !comp);
    document.getElementById('propCompactRow').classList.toggle('hidden', Boolean(comp));
    if (!comp) return;
    reset.disabled = !app.agent.hasOverrides(instance);
    const values = { ...comp.props, ...instanceProps(instance) };
    const fields = Object.entries(values).filter(([key, v]) => key !== 'children' && (v === null || typeof v !== 'object'));
    const key = JSON.stringify([comp.id, fields.map(([name, v]) => [name, typeof v])]);
    if (box.dataset.key !== key) {
      box.dataset.key = key;
      box.innerHTML = fields.map(([name, v], i) => (typeof v === 'boolean'
        ? `<label class="clip-row"><input type="checkbox" id="instProp${i}" data-inst-prop="${escapeHtml(name)}" /><span>${escapeHtml(name)}</span></label>`
        : `<label class="prop-lbl" for="instProp${i}">${escapeHtml(name)}</label><input class="p-text-in" type="${typeof v === 'number' ? 'number' : 'text'}" step="any" id="instProp${i}" data-inst-prop="${escapeHtml(name)}" />`)).join('')
        || '<span class="prop-lbl">This component has no props</span>';
    }
    fields.forEach(([, v], i) => {
      if (typeof v === 'boolean') /** @type {HTMLInputElement} */ (document.getElementById(`instProp${i}`)).checked = v;
      else show(`instProp${i}`, v ?? '');
    });
  };

  /** One row per fill stacked above the base color. Rows stay in place while their color picker is open. */
  const syncFillStack = (layers) => {
    const box = document.getElementById('fillStack');
    const fills = layers.map(describeFill);
    const key = JSON.stringify(fills.map((f) => [f.kind, f.colors.length]));
    if (box.dataset.key !== key) {
      box.dataset.key = key;
      box.innerHTML = fills.map((f, i) => `
        <div class="p-field full fill-layer" data-fill="${i}">
          ${f.colors.slice(0, 4).map((c, n) => `<input type="color" class="swatch-in" data-fill-color="${n}" aria-label="Color ${n + 1} of fill ${i + 1}" />`).join('')}
          <span class="fill-kind">${f.kind[0].toUpperCase()}${f.kind.slice(1)}</span>
          <span class="unit"></span>
          <button class="p-mini-btn" data-fill-del="${i}" title="Remove fill" aria-label="Remove fill ${i + 1}">×</button>
        </div>
      `).join('');
    }
    box.querySelectorAll('.fill-layer').forEach((row, i) => {
      /** @type {NodeListOf<HTMLInputElement>} */ (row.querySelectorAll('[data-fill-color]')).forEach((input, n) => { if (input !== document.activeElement) input.value = hexOf(fills[i].colors[n]); });
      row.querySelector('.unit').textContent = fills[i].kind === 'solid' ? alphaLabel(fills[i].colors[0]) : '';
    });
  };

  const syncInspectorValues = () => {
    const sel = app.scene.selectedEl;
    const unEl = document.getElementById('inspUnselected');
    const selEl = document.getElementById('inspSelected');
    const headerLeft = document.getElementById('inspHeaderLeft');

    if (!sel) {
      unEl.classList.remove('hidden');
      selEl.classList.add('hidden');
      headerLeft.innerHTML = `<img class="avatar-img" src="./assets/avatar.jpg" alt="Pratik Rai" style="width:20px;height:20px;" />`;
      return;
    }

    unEl.classList.add('hidden');
    selEl.classList.remove('hidden');
    headerLeft.innerHTML = `<span class="insp-doc-label">${escapeHtml(sel.dataset.label || 'Document')}</span>`;

    const cs = getComputedStyle(sel);
    // A field being typed in keeps its text ("0." on the way to "0.05"), unless the selection moved to another layer
    const typing = app._inspectedEl === sel ? document.activeElement : null;
    app._inspectedEl = sel;
    const show = (id, value) => {
      const field = /** @type {HTMLInputElement} */ (document.getElementById(id));
      if (field !== typing) field.value = value;
    };
    const mark = (segId, isActive) => /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll(`#${segId} button`)).forEach((b) => b.classList.toggle('active', isActive(b.dataset)));
    show('inpRot', Math.round(parseFloat(cs.rotate) || 0));
    show('inpX', Math.round(parseFloat(sel.style.left) || 0));
    show('inpY', Math.round(parseFloat(sel.style.top) || 0));
    show('inpW', sel.style.width ? Math.round(parseFloat(sel.style.width)) : 'Fit');
    show('inpH', sel.style.height ? Math.round(parseFloat(sel.style.height)) : 'Fit');
    show('inpGap', Math.round(parseFloat(cs.gap) || 0));
    show('inpPadX', Math.round(parseFloat(cs.paddingLeft) || 0));
    show('inpPadY', Math.round(parseFloat(cs.paddingTop) || 0));
    /** @type {HTMLInputElement} */ (document.getElementById('inpClip')).checked = cs.overflow === 'hidden';

    const rad = Math.round(parseFloat(cs.borderRadius) || 0);
    show('inpRadius', rad);
    show('inpRadiusSlider', Math.min(48, rad));
    const radii = Object.entries(CORNERS).map(([id, prop]) => {
      const corner = Math.round(parseFloat(cs[prop]) || 0);
      show(id, corner);
      return corner;
    });
    const showCorners = app._cornersOpen || radii.some((corner) => corner !== radii[0]);
    document.getElementById('cornerGrid').classList.toggle('hidden', !showCorners);
    document.getElementById('btnCorners').classList.toggle('active', showCorners);
    const rawOp = parseFloat(cs.opacity);
    show('inpOpacity', Math.round((Number.isFinite(rawOp) ? rawOp : 1) * 100));
    show('inpOutlineW', Math.round(parseFloat(cs.borderWidth) || 0));

    show('inpOutlineHex', (cssColor(cs.borderTopWidth === '0px' ? 'rgba(0, 0, 0, 0.12)' : cs.borderTopColor) || '').replace('#', ''));
    document.getElementById('inpOutlineAlpha').textContent = alphaLabel(cs.borderTopWidth === '0px' ? 'rgba(0, 0, 0, 0.12)' : cs.borderTopColor);
    show('inpBlend', cs.mixBlendMode);
    // Presets are matched by their computed form, which the browser writes in its own order
    const probe = document.createElement('i').style;
    const normalized = (shadow) => { probe.boxShadow = ''; probe.boxShadow = shadow; return probe.boxShadow; };
    const shadow = sel.style.boxShadow || 'none';
    mark('shadowPresetSeg', (d) => normalized(SHADOW_PRESETS[d.shadow]) === normalized(shadow));
    const custom = parseShadow(cs.boxShadow);
    document.getElementById('shadowCustom').classList.toggle('hidden', !custom);
    if (custom) {
      for (const [id, key] of Object.entries(SHADOW_FIELDS)) show(id, Math.round(custom[key] * 10) / 10);
      show('inpShadowColor', hexOf(custom.color));
      document.getElementById('lblShadowAlpha').textContent = alphaLabel(custom.color);
    }
    const blur = Math.round(parseFloat((cs.backdropFilter || '').match(/blur\(([\d.]+)px\)/)?.[1]) || 0);
    show('inpBlur', blur);
    show('inpBlurSlider', Math.min(32, blur));
    const filters = { ...readFilters(sel), backdropBlur: blur };
    for (const [id, key, , min, max, unit] of FILTER_SLIDERS) {
      show(id, Math.min(max, Math.max(min, filters[key])));
      document.getElementById(`${id}Lbl`).textContent = `${Math.round(filters[key])}${unit}`;
    }
    mark('filterPresets', (d) => Object.entries(FILTER_PRESETS.find((p) => p.id === d.filterPreset).values).every(([key, v]) => Math.abs(filters[key] - v) < 0.6));

    const isGrid = cs.display.endsWith('grid');
    mark('layoutModeSeg', (d) => (d.lmode === 'grid' ? isGrid : cs.display.endsWith('flex')));
    document.getElementById('gridControls').classList.toggle('hidden', !isGrid);
    document.getElementById('flexControls').classList.toggle('hidden', isGrid);
    if (isGrid) {
      show('inpGridCols', gridTracks(sel.style.gridTemplateColumns) || 1);
      show('inpGridRows', gridTracks(sel.style.gridTemplateRows) || 'auto');
      show('inpGridColGap', Math.round(parseFloat(cs.columnGap) || 0));
      show('inpGridRowGap', Math.round(parseFloat(cs.rowGap) || 0));
    }
    const inGrid = Boolean(sel.parentElement) && !sel.classList.contains('paper-artboard') && getComputedStyle(sel.parentElement).display.endsWith('grid');
    document.getElementById('gridItemControls').classList.toggle('hidden', !inGrid);
    if (inGrid) {
      const grid = getComputedStyle(sel.parentElement);
      const own = sel.parentElement.style; // The computed template also lists tracks the browser added
      show('inpGridColSpan', gridSpan(cs.gridColumnStart, cs.gridColumnEnd, own.gridTemplateColumns || grid.gridTemplateColumns));
      show('inpGridRowSpan', gridSpan(cs.gridRowStart, cs.gridRowEnd, own.gridTemplateRows || grid.gridTemplateRows));
    }

    const vector = sel.matches('svg[data-vector="true"]') ? sel.querySelector('path') : null;
    document.getElementById('vectorSection').classList.toggle('hidden', !vector);
    if (vector) {
      const vs = getComputedStyle(vector);
      const noFill = vs.fill === 'none';
      show('inpVecStroke', (rgbToHex(vs.stroke) || '#000000').toLowerCase());
      show('inpVecWidth', Math.round(parseFloat(vs.strokeWidth) * 10) / 10 || 0);
      show('inpVecFill', ((!noFill && rgbToHex(vs.fill)) || '#ffffff').toLowerCase());
      document.getElementById('btnVecNoFill').classList.toggle('active', noFill);
      /** @type {HTMLInputElement} */ (document.getElementById('inpVecClosed')).checked = /z\s*$/i.test(vector.getAttribute('d') || '');
    }

    mark('flexDirSeg', (d) => d.dir === cs.flexDirection);
    const cell = alignmentCell(cs);
    document.querySelectorAll('#alignMatrix button').forEach((b, i) => b.classList.toggle('active', i === cell));

    // Component Props section. Registered component instances use #instanceProps; only legacy
    // built-in components (data-component="true" without a registered component) use the legacy bind fields.
    const instance = sel.closest(INSTANCE);
    const registered = instance && app.document.getComponent(instance.dataset.componentRef);
    const compRoot = registered ? null : sel.closest('[data-component="true"]');
    const propsSec = document.getElementById('propsSection');
    if (registered || compRoot) {
      propsSec.classList.remove('hidden');
      const nameNode = compRoot?.querySelector('[data-prop-bind="name"]');
      const latinNode = compRoot?.querySelector('[data-prop-bind="latin"]');
      if (nameNode) show('propName', nameNode.textContent);
      if (latinNode) show('propLatin', latinNode.textContent);
      /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[data-prop-for]')).forEach((n) => n.classList.toggle('hidden', !(n.dataset.propFor === 'name' ? nameNode : latinNode)));
      const dynHost = document.getElementById('legacyDynamicProps');
      if (dynHost) {
        const extraNodes = compRoot
          ? [...compRoot.querySelectorAll('[data-prop-bind]')].filter((n) => n.dataset.propBind !== 'name' && n.dataset.propBind !== 'latin')
          : [];
        dynHost.classList.toggle('hidden', !extraNodes.length);
        if (compRoot) {
          const key = extraNodes.map((n) => n.dataset.propBind).join(',');
          if (dynHost.dataset.keys !== key || dynHost.dataset.compId !== (compRoot.dataset.nodeId || '')) {
            dynHost.dataset.keys = key;
            dynHost.dataset.compId = compRoot.dataset.nodeId || '';
            dynHost.innerHTML = extraNodes.map((n) => {
              const prop = n.dataset.propBind;
              return `<label class="prop-lbl">${escapeHtml(prop)}</label><input class="p-text-in" type="text" data-legacy-bind="${escapeHtml(prop)}" value="${escapeHtml(n.textContent)}" />`;
            }).join('');
          } else {
            extraNodes.forEach((n) => {
              const inp = /** @type {HTMLInputElement | null} */ (dynHost.querySelector(`[data-legacy-bind="${CSS.escape(n.dataset.propBind)}"]`));
              if (inp && document.activeElement !== inp) inp.value = n.textContent;
            });
          }
        }
      }
      if (compRoot) mark('propCompact', (d) => d.val === (compRoot.style.padding === '8px' ? 'on' : 'off'));
    } else {
      propsSec.classList.add('hidden');
      document.getElementById('legacyDynamicProps')?.classList.add('hidden');
    }
    syncInstanceProps(instance, show);

    // Typography section (shown whenever a text node is selected)
    const isTextNode = ['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'P', 'SPAN', 'STRONG', 'EM', 'B', 'I', 'SMALL', 'A', 'LI', 'LABEL', 'BUTTON'].includes(sel.tagName);
    const typoSec = document.getElementById('typoSection');
    if (isTextNode) {
      typoSec.classList.remove('hidden');
      show('inpFontSize', Math.round(parseFloat(cs.fontSize) || 14));
      show('inpFontWeight', String(Math.round((parseInt(cs.fontWeight, 10) || 400) / 100) * 100));
      const face = (stack) => stack.replace(/["'\s]/g, '').toLowerCase();
      const fontSelect = /** @type {HTMLSelectElement} */ (document.getElementById('inpFontFamily'));
      const rootStyle = getComputedStyle(document.documentElement);
      fontSelect.selectedIndex = [...fontSelect.options].findIndex((o) => face(rootStyle.getPropertyValue(o.value.slice(4, -1))) === face(cs.fontFamily));
      show('inpLetterSpacing', Number(((parseFloat(cs.letterSpacing) || 0) / (parseFloat(cs.fontSize) || 14)).toFixed(3)));
      const tHex = rgbToHex(cs.color) || '#181818';
      show('inpTextColor', tHex);
      show('inpTextHex', tHex.replace('#', ''));
      /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('#textAlignSeg button')).forEach((b) => {
        b.classList.toggle('active', cs.textAlign.startsWith(b.dataset.talign));
      });
    } else {
      typoSec.classList.add('hidden');
    }

    // Fill & Shader mode
    const hex = rgbToHex(cs.backgroundColor) || '#FFFFFF';
    show('inpFillColor', hex);
    show('inpFillHex', hex.replace('#', ''));
    const hasShader = Boolean(sel.dataset.shader);
    const layers = fillLayers(cs.backgroundImage);
    const mode = hasShader ? 'shader' : layers.some((layer) => /^(linear|radial|conic)$/.test(describeFill(layer).kind)) ? 'gradient' : 'solid';
    syncFillStack(layers);
    // Under a lone gradient the base color can't be seen, so it only shows once there is one, or in a stack
    document.getElementById('fillColorField').classList.toggle('hidden', mode === 'gradient' && layers.length < 2 && !cssColor(cs.backgroundColor));
    document.getElementById('inpFillAlpha').textContent = alphaLabel(cs.backgroundColor);
    document.getElementById('shaderUniformBox').classList.toggle('hidden', !hasShader);
    /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('#fillModeSeg button')).forEach((b) => {
      b.classList.toggle('active', b.dataset.fmode === mode);
    });
    if (hasShader) {
      show('inpShaderAngle', sel.dataset.shaderAngle || 132);
      show('inpShaderTilt', sel.dataset.shaderTilt || 58);
      const live = app.shaderEngine.getProps(sel.querySelector(':scope > canvas.paper-gl-canvas'));
      const speed = Number(sel.dataset.shaderSpeed ?? live?.speed ?? 1);
      show('inpShaderSpeed', Math.round(speed * 100));
      document.getElementById('lblShaderSpeed').textContent = `${speed.toFixed(1)}×`;
      /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('#shaderTintRow .tint-dot')).forEach((d) => d.classList.toggle('active', d.dataset.stint === (sel.dataset.shaderTint || 'default')));
      /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('#shaderTypeGrid button')).forEach((b) => {
        b.classList.toggle('active', b.dataset.stype === sel.dataset.shader);
      });
    }

    // Selection Colors (OKLCH + counts)
    const colors = extractSelectionColors(sel);
    document.getElementById('selectionColorsList').innerHTML = colors.map((c) => `
      <div class="sel-color-item">
        <span class="sel-color-left"><span class="sel-sw" style="background:${c.hex}"></span><span>${c.oklch}</span></span>
        <span>⊙ ${c.count}</span>
      </div>
    `).join('');
  };

  /** Which cell of the 3×3 alignment grid matches, as seen on screen: in a row, "justify" runs left to right. -1 when none does. */
  const alignmentCell = (cs) => {
    const place = (value) => (/end$/.test(value) ? 2 : value === 'center' ? 1 : /^(normal|stretch|((flex|flow)-)?start)$/.test(value) ? 0 : -1);
    const align = place(cs.alignItems);
    const justify = place(cs.justifyContent);
    if (!cs.display.includes('flex') || align < 0 || justify < 0) return -1;
    return cs.flexDirection.startsWith('column') ? justify * 3 + align : align * 3 + justify;
  };

  /** Runs an edit that draws the selected component instance again, and selects the new drawing */
  const redrawSelected = (edit) => {
    const instance = app.scene.selectedEl?.closest(INSTANCE);
    if (!instance) return;
    const step = app.scene.makeStep();
    const { nodeId } = instance.dataset;
    try {
      edit(instance);
      app.scene.pushStep(step);
      app.scene.rehydrateCanvases();
      app.scene.select(app.worldEl.querySelector(nodeSelector(nodeId)));
    } catch (err) {
      app.scene.revertTo(step);
      app.showToast(err.message);
    }
  };

  const bindInspectorBindings = () => {
    // Inspector Bindings (records one undo snapshot per editing gesture!)
    let inspSnapKey = '';
    const bindStyle = (id, fn) => {
      const inp = document.getElementById(id);
      if (!inp) return;
      inp.addEventListener('change', () => { inspSnapKey = ''; });
      inp.addEventListener('blur', () => { inspSnapKey = ''; });
      inp.addEventListener('input', (e) => {
        const sel = app.scene.selectedEl;
        if (!sel) return;
        snapOncePerEdit(id, sel);
        const target = /** @type {HTMLInputElement} */ (e.target);
        fn(sel, target.value, target.checked);
        app.onSceneMutated();
      });
    };
    const snapOncePerEdit = (id, sel) => {
      const key = `${id}:${sel.dataset.nodeId || ''}`;
      if (inspSnapKey === key) return;
      inspSnapKey = key;
      app.scene.snapshot();
    };
    /** Hex fields apply when finished, not per keystroke, since "FF0" on the way to "FF0000" is a color too */
    const bindHex = (id, fn) => {
      document.getElementById(id).addEventListener('change', (e) => {
        const sel = app.scene.selectedEl;
        if (!sel) return;
        const hex = parseHex(/** @type {HTMLInputElement} */ (e.target).value);
        if (hex) {
          app.scene.snapshot();
          fn(sel, hex);
        }
        app._inspectedEl = null; // Rewrites the field, so a rejected value doesn't stay on screen
        app.onSceneMutated();
      });
    };
    bindStyle('inpX', (el, v) => {
      if (!el.classList.contains('paper-artboard') && (!el.style.position || el.style.position === 'static')) el.style.position = 'relative';
      el.style.left = `${v}px`;
    });
    bindStyle('inpY', (el, v) => {
      if (!el.classList.contains('paper-artboard') && (!el.style.position || el.style.position === 'static')) el.style.position = 'relative';
      el.style.top = `${v}px`;
    });
    bindStyle('inpW', (el, v) => { el.style.width = v === 'Fit' ? '' : `${parseFloat(v)}px`; });
    bindStyle('inpH', (el, v) => { el.style.height = v === 'Fit' ? '' : `${parseFloat(v)}px`; });
    bindStyle('inpGap', (el, v) => { el.style.gap = `${v}px`; });
    bindStyle('inpPadX', (el, v) => { el.style.paddingLeft = `${v}px`; el.style.paddingRight = `${v}px`; });
    bindStyle('inpPadY', (el, v) => { el.style.paddingTop = `${v}px`; el.style.paddingBottom = `${v}px`; });
    bindStyle('inpClip', (el, _, chk) => { el.style.overflow = chk ? 'hidden' : 'visible'; });
    bindStyle('inpRadius', (el, v) => { el.style.borderRadius = `${v}px`; /** @type {HTMLInputElement} */ (document.getElementById('inpRadiusSlider')).value = String(Math.min(48, Number(v) || 0)); });
    bindStyle('inpRadiusSlider', (el, v) => { el.style.borderRadius = `${v}px`; /** @type {HTMLInputElement} */ (document.getElementById('inpRadius')).value = String(v); });
    for (const [id, prop] of Object.entries(CORNERS)) bindStyle(id, (el, v) => { el.style[prop] = `${Math.max(0, Number(v) || 0)}px`; });
    document.getElementById('btnCorners').addEventListener('click', () => {
      app._cornersOpen = document.getElementById('cornerGrid').classList.contains('hidden');
      syncInspectorValues();
      if (!app._cornersOpen && !document.getElementById('cornerGrid').classList.contains('hidden')) app.showToast('Corners stay open while they differ');
    });
    bindStyle('inpOpacity', (el, v) => { el.style.opacity = `${Math.max(0, Math.min(100, v)) / 100}`; });
    bindStyle('inpBlend', (el, v) => { el.style.mixBlendMode = v; });
    bindStyle('inpFillColor', (el, v) => { el.style.backgroundColor = v; });
    bindHex('inpFillHex', (el, hex) => { el.style.backgroundColor = hex; });
    bindHex('inpTextHex', (el, hex) => { el.style.color = hex; });
    bindStyle('inpRot', (el, v) => { el.style.rotate = Number(v) ? `${Number(v)}deg` : ''; });
    const setOutline = (el, width, color) => {
      const had = getComputedStyle(el);
      const keep = had.borderTopStyle !== 'none' && had.borderTopWidth !== '0px';
      el.style.border = width > 0 ? `${width}px ${keep ? had.borderTopStyle : 'solid'} ${color || (keep ? had.borderTopColor : 'rgba(0, 0, 0, 0.12)')}` : 'none';
    };
    bindStyle('inpOutlineW', (el, v) => setOutline(el, Number(v)));
    bindHex('inpOutlineHex', (el, hex) => setOutline(el, parseFloat(getComputedStyle(el).borderTopWidth) || 1, hex));

    // Typography Inspector Bindings
    bindStyle('inpFontFamily', (el, v) => { el.style.fontFamily = v; });
    bindStyle('inpFontWeight', (el, v) => { el.style.fontWeight = v; });
    bindStyle('inpFontSize', (el, v) => { el.style.fontSize = `${v}px`; });
    bindStyle('inpLetterSpacing', (el, v) => { el.style.letterSpacing = `${v}em`; });
    bindStyle('inpTextColor', (el, v) => { el.style.color = v; /** @type {HTMLInputElement} */ (document.getElementById('inpTextHex')).value = v.replace('#', '').toUpperCase(); });
    document.getElementById('textAlignSeg').addEventListener('click', (e) => {
      const b = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-talign]'));
      if (!b || !app.scene.selectedEl) return;
      app.scene.snapshot();
      document.querySelectorAll('#textAlignSeg button').forEach((x) => x.classList.toggle('active', x === b));
      app.scene.selectedEl.style.textAlign = b.dataset.talign;
      app.onSceneMutated();
    });

    // Shadow & Blur Filters Bindings
    document.getElementById('shadowPresetSeg').addEventListener('click', (e) => {
      const b = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-shadow]'));
      if (!b || !app.scene.selectedEl) return;
      app.scene.snapshot();
      document.querySelectorAll('#shadowPresetSeg button').forEach((x) => x.classList.toggle('active', x === b));
      app.scene.selectedEl.style.boxShadow = SHADOW_PRESETS[b.dataset.shadow] || 'none';
      app.onSceneMutated();
    });
    const editShadow = (el, change) => {
      const shadow = parseShadow(getComputedStyle(el).boxShadow);
      if (shadow) el.style.boxShadow = formatShadow({ ...shadow, ...change(shadow) });
    };
    for (const [id, key] of Object.entries(SHADOW_FIELDS)) bindStyle(id, (el, v) => editShadow(el, () => ({ [key]: Number(v) || 0 })));
    bindStyle('inpShadowColor', (el, v) => editShadow(el, (shadow) => ({ color: keepAlpha(v, shadow.color) })));
    const setBlur = (el, v) => {
      const n = Math.max(0, Math.min(48, Number(v) || 0));
      const list = withBackdropBlur(effectiveFilters(el).backdropFilter, n) || 'none';
      el.style.backdropFilter = list;
      el.style.webkitBackdropFilter = list;
      /** @type {HTMLInputElement} */ (document.getElementById('inpBlur')).value = String(n);
      /** @type {HTMLInputElement} */ (document.getElementById('inpBlurSlider')).value = String(Math.min(32, n));
    };
    for (const [id, key] of FILTER_SLIDERS) {
      if (key === 'backdropBlur') bindStyle(id, setBlur);
      else {
        bindStyle(id, (el, v) => {
          const { backdropFilter } = el.style; // May hold more than a blur, and isn't what this slider changes
          writeFilters(el, { ...readFilters(el), [key]: Number(v) });
          el.style.backdropFilter = backdropFilter;
          el.style.webkitBackdropFilter = backdropFilter;
        });
      }
    }
    document.getElementById('filterPresets').addEventListener('click', (e) => {
      const preset = FILTER_PRESETS.find((p) => p.id === /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-filter-preset]'))?.dataset.filterPreset);
      const sel = app.scene.selectedEl;
      if (!preset || !sel) return;
      app.scene.snapshot();
      writeFilters(sel, preset.values);
      app.onSceneMutated();
    });

    // Vector (drawings made with the pen)
    const bindVector = (id, fn) => bindStyle(id, (el, ...args) => el.querySelectorAll('path').forEach((path) => fn(path, ...args)));
    bindVector('inpVecStroke', (path, v) => path.setAttribute('stroke', v));
    bindVector('inpVecWidth', (path, v) => { if (v !== '') path.setAttribute('stroke-width', Math.min(64, Math.max(0, Number(v) || 0))); });
    bindVector('inpVecFill', (path, v) => path.setAttribute('fill', v));
    bindVector('inpVecClosed', (path, v, closed) => {
      path.setAttribute('d', pointsToSvgPath(parseSvgPathToPoints(path.getAttribute('d')).points, { closed, precision: 2 }));
      path.ownerSVGElement.dataset.vectorClosed = String(closed);
    });
    document.getElementById('btnVecNoFill').addEventListener('click', () => {
      const paths = app.scene.selectedEl?.querySelectorAll('path') || [];
      if (!paths.length) return;
      app.scene.snapshot();
      paths.forEach((path) => path.setAttribute('fill', 'none'));
      app.onSceneMutated();
    });
    document.getElementById('btnEditPath').addEventListener('click', () => {
      const svg = app.scene.selectedEl;
      app.tools.setTool('pen');
      app.tools.editSelectedPath(svg);
    });
    document.getElementById('btnPenDone').addEventListener('click', () => app.tools.finishPen());
    document.getElementById('btnPenCancel').addEventListener('click', () => app.tools.cancelPen());
    bindStyle('inpBlurSlider', setBlur);
    bindStyle('inpBlur', setBlur);

    // Responsive Breakpoint Preview Strip (Desktop 640 / Tablet 440 / Mobile 310 — live CSS reflow!)
    document.getElementById('breakpointStrip')?.addEventListener('click', (e) => {
      const b = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('button[data-bp]'));
      if (!b) return;
      const targetAb = app.scene.selectedEl?.closest('.paper-artboard') || app.worldEl.querySelector('.paper-artboard');
      if (!targetAb) return;
      const bp = Number(b.dataset.bp);
      app.scene.snapshot();
      document.querySelectorAll('#breakpointStrip button').forEach((x) => x.classList.toggle('active', x === b));
      targetAb.classList.add('animating-bp');
      targetAb.style.width = `${bp}px`;
      app.scene.select(targetAb);
      app.tools.emitAudio('snap');
      app.showToast(`Responsive reflow: ${b.textContent} (${bp}px)`);
      setTimeout(() => {
        targetAb.classList.remove('animating-bp');
        app.tools.renderOverlay();
      }, 260);
    });

    // Multi-Select Action Bar (Group Flex Row / Col, Align Top, Delete All)
    const clearMultiSelect = () => {
      app.tools.multiSelected = [];
      document.getElementById('multiSelectBar')?.classList.add('hidden');
      app.tools.renderOverlay();
      app.syncNativeExclusions();
    };
    document.getElementById('btnGroupRow')?.addEventListener('click', () => {
      const g = app.scene.groupArtboardsIntoFlex(app.tools.multiSelected, 'row');
      clearMultiSelect();
      if (g) { app.tools.emitAudio('commit'); app.showToast('Grouped into Flex Row'); }
    });
    document.getElementById('btnGroupCol')?.addEventListener('click', () => {
      const g = app.scene.groupArtboardsIntoFlex(app.tools.multiSelected, 'column');
      clearMultiSelect();
      if (g) { app.tools.emitAudio('commit'); app.showToast('Grouped into Flex Column'); }
    });
    document.getElementById('btnAlignTop')?.addEventListener('click', () => {
      const items = app.tools.multiSelected.filter((el) => el.isConnected && el.classList.contains('paper-artboard'));
      if (items.length < 2) return;
      app.scene.snapshot();
      const minY = Math.min(...items.map((el) => parseFloat(el.style.top) || 0));
      items.forEach((el) => { el.style.top = `${Math.round(minY)}px`; });
      app.tools.emitAudio('snap');
      app.onSceneMutated();
      app.showToast('Aligned top edges');
    });
    document.getElementById('btnClearMulti')?.addEventListener('click', clearMultiSelect);
    document.getElementById('btnMultiDelete')?.addEventListener('click', () => {
      const items = app.tools.multiSelected.filter((el) => el.isConnected);
      if (!items.length) return;
      app.scene.snapshot();
      items.forEach((el) => el.remove());
      clearMultiSelect();
      app.scene.select(app.worldEl.querySelector('.paper-artboard'));
      app.tools.emitAudio('snap');
      app.showToast(`Deleted ${items.length} items`);
    });

    // Flex or Grid
    document.getElementById('layoutModeSeg').addEventListener('click', (e) => {
      const mode = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-lmode]'))?.dataset.lmode;
      const sel = app.scene.selectedEl;
      if (!mode || !sel || getComputedStyle(sel).display.endsWith(mode)) return;
      app.scene.snapshot();
      sel.style.display = mode;
      if (mode === 'grid') {
        sel.style.gridTemplateColumns ||= equalTracks(2);
        if (!(parseFloat(getComputedStyle(sel).columnGap) > 0)) sel.style.gap = '12px';
      } else {
        sel.style.gridTemplateColumns = '';
        sel.style.gridTemplateRows = '';
      }
      if (sel.dataset.splitDir) sel.dataset.splitDir = mode === 'grid' ? 'grid' : getComputedStyle(sel).flexDirection;
      app.onSceneMutated();
    });
    bindStyle('inpGridCols', (el, v) => { if (Number(v) >= 1) el.style.gridTemplateColumns = equalTracks(clampInt(v, 1, 12)); });
    bindStyle('inpGridRows', (el, v) => {
      if (Number(v) >= 1) el.style.gridTemplateRows = equalTracks(clampInt(v, 1, 12));
      else if (/^\s*(auto)?\s*$/i.test(v)) el.style.gridTemplateRows = '';
    });
    bindStyle('inpGridColGap', (el, v) => { el.style.columnGap = `${Math.max(0, Number(v) || 0)}px`; });
    bindStyle('inpGridRowGap', (el, v) => { el.style.rowGap = `${Math.max(0, Number(v) || 0)}px`; });
    for (const [id, prop] of [['inpGridColSpan', 'gridColumn'], ['inpGridRowSpan', 'gridRow']]) {
      bindStyle(id, (el, v) => { if (Number(v) >= 1) el.style[prop] = Number(v) > 1 ? `span ${clampInt(v, 1, 12)}` : ''; });
    }

    // Flex Direction & 3x3 Matrix
    document.getElementById('flexDirSeg').addEventListener('click', (e) => {
      const b = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-dir]'));
      const sel = app.scene.selectedEl;
      if (!b || !sel) return;
      app.scene.snapshot();
      sel.style.display = 'flex';
      sel.style.flexDirection = b.dataset.dir;
      app.onSceneMutated();
    });
    document.getElementById('alignMatrix').addEventListener('click', (e) => {
      const b = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('button'));
      const sel = app.scene.selectedEl;
      if (!b || !sel) return;
      app.scene.snapshot();
      const cell = [...b.parentElement.children].indexOf(b);
      const place = ['flex-start', 'center', 'flex-end'];
      const across = place[cell % 3];
      const down = place[Math.floor(cell / 3)];
      sel.style.display = 'flex';
      const isColumn = getComputedStyle(sel).flexDirection.startsWith('column');
      sel.style.alignItems = isColumn ? across : down;
      sel.style.justifyContent = isColumn ? down : across;
      app.onSceneMutated();
    });

    // Component Props live binding (including dynamic data-prop-bind inputs)
    for (const [id, bind] of [['propName', 'name'], ['propLatin', 'latin']]) {
      bindStyle(id, (el, v) => {
        const node = el.closest('[data-component="true"]')?.querySelector(`[data-prop-bind="${bind}"]`);
        if (node) node.textContent = v;
      });
    }
    document.getElementById('legacyDynamicProps')?.addEventListener('input', (e) => {
      const target = /** @type {HTMLInputElement} */ (e.target);
      const prop = target.dataset?.legacyBind;
      const comp = app.scene.selectedEl?.closest('[data-component="true"]');
      if (!prop || !comp) return;
      snapOncePerEdit(`legacyProp.${prop}`, comp);
      const node = comp.querySelector(`[data-prop-bind="${CSS.escape(prop)}"]`);
      if (node) {
        node.textContent = target.value;
        app.onSceneMutated();
      }
    });
    document.getElementById('legacyDynamicProps')?.addEventListener('change', () => { inspSnapKey = ''; });
    document.getElementById('propCompact').addEventListener('click', (e) => {
      const b = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-val]'));
      const comp = app.scene.selectedEl?.closest('[data-component="true"]');
      if (!b || !comp) return;
      app.scene.snapshot();
      comp.style.padding = b.dataset.val === 'on' ? '8px' : '14px';
      comp.style.gap = b.dataset.val === 'on' ? '5px' : '10px';
      app.onSceneMutated();
    });

    // Fill Mode & Paper Shader Picker
    document.getElementById('btnToggleTokenDrop').addEventListener('click', () => {
      document.getElementById('colorTokenDropdown').classList.toggle('hidden');
    });
    document.getElementById('fillModeSeg').addEventListener('click', (e) => {
      const b = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-fmode]'));
      const sel = app.scene.selectedEl;
      if (!b || !sel) return;
      if (b.classList.contains('active')) return; // Already this kind of fill, so nothing to replace
      if (b.dataset.fmode === 'shader') {
        app.scene.applyShaderToNode(sel, 'fluted-glass', 132, 58);
        return;
      }
      app.scene.snapshot();
      app.scene.applyShaderToNode(sel, 'none', 0, 0, true);
      if (b.dataset.fmode === 'gradient') {
        const solids = fillLayers(getComputedStyle(sel).backgroundImage).filter((layer) => describeFill(layer).kind === 'solid');
        sel.style.backgroundImage = [...solids, gradientLayer('#81ACEC', '#EFEFE4')].join(', ');
      } else {
        sel.style.backgroundImage = 'none';
        if (!cssColor(getComputedStyle(sel).backgroundColor)) sel.style.backgroundColor = '#FFFFFF';
      }
      app.onSceneMutated();
    });
    // Fills stacked above the base color, topmost first. Written as authored, so links to tokens in the other layers survive.
    const writtenFills = (el) => {
      const shown = fillLayers(getComputedStyle(el).backgroundImage);
      const written = fillLayers(el.style.backgroundImage);
      return written.length === shown.length ? written : shown;
    };
    const addFill = (layer) => {
      const sel = app.scene.selectedEl;
      if (!sel) return;
      app.scene.snapshot();
      sel.style.backgroundImage = [layer, ...writtenFills(sel)].join(', ');
      app.onSceneMutated();
    };
    document.getElementById('btnAddSolidFill').addEventListener('click', () => addFill(solidLayer('rgba(103, 158, 238, 0.4)')));
    document.getElementById('btnAddGradientFill').addEventListener('click', () => addFill(gradientLayer('rgba(129, 172, 236, 0.7)', 'rgba(239, 239, 228, 0.2)')));
    const fillStack = document.getElementById('fillStack');
    fillStack.addEventListener('click', (e) => {
      const del = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-fill-del]'));
      const sel = app.scene.selectedEl;
      if (!del || !sel) return;
      app.scene.snapshot();
      sel.style.backgroundImage = writtenFills(sel).filter((_, i) => i !== Number(del.dataset.fillDel)).join(', ') || 'none';
      app.onSceneMutated();
    });
    fillStack.addEventListener('input', (e) => {
      const sel = app.scene.selectedEl;
      const target = /** @type {HTMLInputElement} */ (e.target);
      if (target.dataset.fillColor === undefined || !sel) return;
      const index = Number(/** @type {HTMLElement} */ (target.closest('[data-fill]')).dataset.fill);
      const n = Number(target.dataset.fillColor);
      snapOncePerEdit(`fill${index}.${n}`, sel);
      const shown = fillLayers(getComputedStyle(sel).backgroundImage)[index];
      const next = writtenFills(sel);
      next[index] = recolorFill(shown, n, keepAlpha(target.value, describeFill(shown).colors[n]));
      sel.style.backgroundImage = next.join(', ');
      app.onSceneMutated();
    });
    fillStack.addEventListener('change', () => { inspSnapKey = ''; });
    document.getElementById('shaderTypeGrid').innerHTML = SHADER_CATALOG.map((sh) => `<button data-stype="${sh.id}" title="${escapeHtml(sh.desc)}">${escapeHtml(sh.label)}</button>`).join('');
    document.getElementById('shaderTypeGrid').addEventListener('click', (e) => {
      const b = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-stype]'));
      if (b && app.scene.selectedEl) {
        app.scene.applyShaderToNode(app.scene.selectedEl, b.dataset.stype, Number(/** @type {HTMLInputElement} */ (document.getElementById('inpShaderAngle')).value || 132), Number(/** @type {HTMLInputElement} */ (document.getElementById('inpShaderTilt')).value || 58));
      }
    });
    let shaderUndoTimer = null;
    let shaderUndoNodeId = null;
    const snapShaderOnce = (node) => {
      const nid = node?.dataset?.nodeId || '';
      if (!shaderUndoTimer || shaderUndoNodeId !== nid) {
        app.scene.snapshot();
        shaderUndoNodeId = nid;
      }
      clearTimeout(shaderUndoTimer);
      shaderUndoTimer = setTimeout(() => { shaderUndoTimer = null; shaderUndoNodeId = null; }, 500);
    };
    const applyShaderInputs = (changed, value) => {
      const sel = app.scene.selectedEl;
      if (!sel) return;
      snapShaderOnce(sel);
      const angle = changed === 'angle' ? Number(value) : Number(/** @type {HTMLInputElement} */ (document.getElementById('inpShaderAngle')).value || 132);
      const tiltPct = changed === 'tilt' ? Number(value) : Number(/** @type {HTMLInputElement} */ (document.getElementById('inpShaderTilt')).value || 58);
      app.tools.applyTiltAzimuthScrub(sel, angle, 90 - (tiltPct / 100) * 80);
      scheduleAutoSave();
    };
    document.getElementById('inpShaderAngle').addEventListener('input', (e) => applyShaderInputs('angle', /** @type {HTMLInputElement} */ (e.target).value));
    document.getElementById('inpShaderTilt').addEventListener('input', (e) => applyShaderInputs('tilt', /** @type {HTMLInputElement} */ (e.target).value));
    // Custom Shader Speed (0.0x paused -> 2.5x turbo) & Color Tint Swatches
    const getActiveShaderWrap = () => app.scene.selectedEl?.closest('[data-shader]') || app.worldEl.querySelector('[data-shader]');
    document.getElementById('inpShaderSpeed')?.addEventListener('input', (e) => {
      const spd = Number(/** @type {HTMLInputElement} */ (e.target).value) / 100;
      document.getElementById('lblShaderSpeed').textContent = `${spd.toFixed(1)}×`;
      const wrap = getActiveShaderWrap();
      const canvas = wrap?.querySelector(':scope > canvas.paper-gl-canvas');
      if (wrap && canvas) {
        snapShaderOnce(wrap);
        wrap.dataset.shaderSpeed = String(spd);
        app.shaderEngine.updateProps(canvas, { speed: spd });
        scheduleAutoSave();
      }
    });
    const applyShaderTint = (hex) => {
      const wrap = getActiveShaderWrap();
      const canvas = wrap?.querySelector(':scope > canvas.paper-gl-canvas');
      if (!wrap || !canvas) return;
      snapShaderOnce(wrap);
      wrap.dataset.shaderTint = hex === 'default' ? '' : hex;
      app.shaderEngine.updateProps(canvas, { tintHex: hex });
      app.tools.emitAudio('snap');
      scheduleAutoSave();
    };
    document.getElementById('shaderTintRow')?.addEventListener('click', (e) => {
      const dot = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-stint]'));
      if (!dot) return;
      document.querySelectorAll('#shaderTintRow .tint-dot').forEach((d) => d.classList.toggle('active', d === dot));
      applyShaderTint(dot.dataset.stint);
    });
    document.getElementById('inpShaderTintColor')?.addEventListener('input', (e) => {
      document.querySelectorAll('#shaderTintRow .tint-dot').forEach((d) => d.classList.remove('active'));
      applyShaderTint(/** @type {HTMLInputElement} */ (e.target).value);
    });

    // Zoom Reset (fits all artboards cleanly) & Copy Link
    document.getElementById('btnZoomReset').addEventListener('click', () => app.fitWorkspace());
    document.getElementById('btnCopyLink').addEventListener('click', () => {
      const docName = app._lastSavedDocName || document.getElementById('docName')?.textContent?.trim() || 'Untitled';
      const selId = app.scene.selectedEl?.dataset?.nodeId || '';
      const params = new URLSearchParams({ page: app.activePage });
      if (selId) params.set('node', selId);
      const isAppOrigin = app.isNativeHost || window.location.protocol === 'paper-app:' || window.location.protocol === 'file:';
      const link = isAppOrigin
        ? `paper://open/${encodeURIComponent(docName)}?${params.toString()}`
        : `${window.location.origin}${window.location.pathname}?project=${encodeURIComponent(docName)}&${params.toString()}`;
      navigator.clipboard?.writeText(link);
      const btn = document.getElementById('btnCopyLink');
      btn.innerHTML = '<span>Copied link</span>';
      setTimeout(() => { btn.innerHTML = '<span>Copy link</span><span class="kbd">⌘L</span>'; }, 1000);
    });

    // Desktop M2 Pencil Simulator Controls
    const simZ = /** @type {HTMLInputElement} */ (document.getElementById('simZ'));
    const simAz = /** @type {HTMLInputElement} */ (document.getElementById('simAz'));
    const simTilt = /** @type {HTMLInputElement} */ (document.getElementById('simTilt'));
    simZ.addEventListener('input', () => {
      const z = Number(simZ.value) / 100;
      document.getElementById('simZVal').textContent = `${(z * 12).toFixed(1)}mm`;
      app.tools.hoverState.z = z;
      app.tools.renderOverlay();
    });
    for (const [input, labelId] of /** @type {Array<[HTMLInputElement, string]>} */ ([[simAz, 'simAzVal'], [simTilt, 'simTiltVal']])) {
      input.addEventListener('input', () => {
        document.getElementById(labelId).textContent = `${input.value}°`;
        const target = app.scene.selectedEl?.closest('[data-shader]') || app.worldEl.querySelector('[data-shader]');
        if (!target) return;
        snapShaderOnce(target);
        app.tools.applyTiltAzimuthScrub(target, Number(simAz.value), Number(simTilt.value));
        scheduleAutoSave();
      });
    }
    document.getElementById('btnSimRadial').addEventListener('click', () => app.tools.toggleRadial());
    document.getElementById('btnSimDrill').addEventListener('click', () => {
      const target = app.worldEl.querySelector('[data-node-id="plant-more"]') || app.scene.selectedEl;
      if (!target) return;
      const r = target.getBoundingClientRect();
      app.tools.handleForceDrill(r.left + r.width / 2, r.top + r.height / 2, 0.76, 'began');
    });
  };

  return { syncInspectorValues, redrawSelected, bindInspectorBindings };
}
