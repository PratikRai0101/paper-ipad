/**
 * Left-panel library and canvas creation: left tabs, layers tree, theme tokens (including
 * token controls), project components, UI kits, icons, component instances and remix.
 * Public API: createLibrary(app) -> {
 *   setLeftTab, renderLayersTree, renderThemeTokens, tokenHex, renderComponentsList,
 *   createComponent, insertInstance, insertIcon, bindLibrary, remixSelection
 * }.
 */
import { cssColor, escapeHtml } from '../codegen.js';
import { INSTANCE, asArtboard, copyLayer, drawInstance, nodeSelector } from '../components.js';
import { ICON_PACK, UI_KIT_COMPONENTS, renderIconSvg, searchIcons } from '../kits.js';
import { PaperDocument } from '../document.js';
import { nextId } from '../scene.js';
import { canRemix } from '../tools.js';
import { applyRemixThemeToClone, pickRemixThemes } from '../remix.js';
import { isDerivedTokenExpr } from '../tokens-expr.js';
import { FILTER_PRESETS } from '../filters.js';
import { fillLayers } from '../fills.js';
import { FILTER_SLIDERS, kitComponent } from './shared.js';

/**
 * @typedef {{ cssVar: string, name: string, value: string, type: string, group: string, aliasOf?: string }} DesignToken
 * @typedef {{ id: string, name: string, category: string, desc: string, jsx: string }} KitComponent
 * @typedef {{ id: string, label: string, el: Element, depth: number, isComponent: boolean, isSlot: boolean, isArtboard: boolean, isShader: boolean, isFlexRow: boolean, isFlexCol: boolean, isText: boolean }} LayerTreeItem
 * @typedef {{ id: string, name: string, props?: Record<string, unknown>, slots: unknown[] }} ComponentSummary
 */

/**
 * @param {any} app
 * @returns {{
 *   setLeftTab: (tab: string) => void,
 *   renderLayersTree: () => void,
 *   renderThemeTokens: () => void,
 *   tokenHex: (cssVar: string) => string | null,
 *   renderComponentsList: () => void,
 *   createComponent: () => void,
 *   insertInstance: (componentId: string, kit?: KitComponent | null) => void,
 *   insertIcon: (iconId: string) => void,
 *   bindLibrary: () => void,
 *   remixSelection: () => void
 * }}
 */
export function createLibrary(app) {
  /** @param {string} tab */
  const setLeftTab = (tab) => {
    /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('#leftTabs button')).forEach((b) => b.classList.toggle('active', b.dataset.ltab === tab));
    /** @type {HTMLElement} */ (document.getElementById('paneDesign')).classList.toggle('active', tab === 'design');
    /** @type {HTMLElement} */ (document.getElementById('paneComponents')).classList.toggle('active', tab === 'components');
    /** @type {HTMLElement} */ (document.getElementById('paneTheme')).classList.toggle('active', tab === 'theme');
  };

  const renderLayersTree = () => {
    const container = /** @type {HTMLElement} */ (document.getElementById('layersTree'));
    const items = /** @type {LayerTreeItem[]} */ (app.scene.getNodeTree());
    container.innerHTML = items.map((item) => {
      const isSel = item.el === app.scene.selectedEl;
      const cls = [
        'layer-row',
        isSel ? 'selected' : (item.depth > 0 ? 'muted' : ''),
        item.isComponent ? 'comp' : '',
        item.isSlot ? 'slot-row' : ''
      ].filter(Boolean).join(' ');
      const glyph = item.isComponent ? '◇'
        : item.isSlot ? '⌞'
        : item.isArtboard ? '▭'
        : item.isShader ? '◈'
        : item.isFlexRow ? '⫴'
        : item.isFlexCol ? '⫵'
        : item.isText ? 'Aa' : '□';
      const padLeft = 8 + item.depth * 14;
      const moveBtns = isSel
        ? `<span class="layer-row-actions"><span class="layer-mini-act" data-lmove="up" title="Move Up">↑</span><span class="layer-mini-act" data-lmove="down" title="Move Down">↓</span></span>`
        : '';
      return `<button class="${cls}" style="padding-left:${padLeft}px" data-lid="${escapeHtml(item.id)}"><span>${glyph}</span><span>${escapeHtml(item.label)}</span>${moveBtns}</button>`;
    }).join('');

    /** @type {NodeListOf<HTMLElement>} */ (container.querySelectorAll('.layer-row')).forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const mv = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest?.('[data-lmove]'));
        if (mv) {
          e.stopPropagation();
          if (app.scene.reorderSelected(mv.dataset.lmove)) app.tools.emitAudio('snap');
          return;
        }
        const target = app.worldEl.querySelector(nodeSelector(btn.dataset.lid));
        if (target) app.scene.select(target);
      });
    });
  };

  /**
   * What a color token looks like on screen, as #RRGGBB. Null when its value isn't a color, for example when it uses a missing token.
   * @param {string} cssVar
   * @returns {string | null}
   */
  const tokenHex = (cssVar) => {
    const probe = document.createElement('i');
    probe.style.cssText = `display:none;color:rgba(1, 2, 3, 0);color:var(${cssVar}, rgba(1, 2, 3, 0))`;
    document.body.append(probe);
    const { color } = getComputedStyle(probe);
    probe.remove();
    // Painting it converts any format the browser knows, such as oklch(), to plain RGB
    const ctx = (app._colorCanvas ||= Object.assign(document.createElement('canvas'), { width: 1, height: 1 })).getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    return a ? `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('').toUpperCase()}` : null;
  };

  const renderThemeTokens = () => {
    const wrap = /** @type {HTMLElement} */ (document.getElementById('tokenGroups'));
    const tokens = /** @type {DesignToken[]} */ (app.scene.tokens);
    /** @type {Map<string, DesignToken[]>} */
    const groups = new Map();
    for (const t of tokens) {
      const group = groups.get(t.group);
      if (group) group.push(t);
      else groups.set(t.group, [t]);
    }
    /** @type {HTMLElement} */ (document.getElementById('tokenCountLbl')).textContent = `${tokens.length} tokens`;
    wrap.innerHTML = [...groups.entries()].map(([gName, list]) => `
      <div>
        <div class="tok-group-title">${escapeHtml(gName)}</div>
        ${list.map((t) => `
          <div class="tok-row" data-tok-val="${escapeHtml(t.value)}" data-tok-type="${escapeHtml(t.type)}">
            ${t.type === 'color' && isDerivedTokenExpr(t.value) ? `<span class="tok-swatch" data-tok-computed="${escapeHtml(t.cssVar)}" style="background:var(${escapeHtml(t.cssVar)})" title="${tokenHex(t.cssVar) || ''}"></span>`
              : t.type === 'color' ? `<input type="color" class="tok-swatch" data-tok-edit="${escapeHtml(t.cssVar)}" value="${/^#[0-9a-f]{6}$/i.test(t.value) ? t.value : tokenHex(t.cssVar) || '#000000'}" aria-label="${escapeHtml(t.name)} color" />` : ''}
            <input class="tok-name" data-tok-rename="${escapeHtml(t.cssVar)}" value="${escapeHtml(t.name)}" title="${escapeHtml(t.name)}" spellcheck="false" autocapitalize="off" aria-label="Token name" />
            <input class="tok-val" data-tok-edit="${escapeHtml(t.cssVar)}" value="${escapeHtml(t.value)}" title="${escapeHtml(t.value)}" spellcheck="false" autocapitalize="off" aria-label="${escapeHtml(t.name)} value" />
            ${t.type === 'color' && !/-(50|[1-9]00|950)$/.test(t.name) ? `<button class="tok-ramp" data-tok-ramp="${escapeHtml(t.cssVar)}" title="Add shades 50 to 950" aria-label="Add shades of ${escapeHtml(t.name)}">Ramp</button>` : ''}
            <button class="tok-del" data-tok-del="${escapeHtml(t.cssVar)}" title="Delete token" aria-label="Delete ${escapeHtml(t.name)}">×</button>
          </div>
        `).join('')}
      </div>
    `).join('');

    // Color Token Picker Dropdown in Right Inspector Fill section
    const drop = /** @type {HTMLElement} */ (document.getElementById('colorTokenDropdown'));
    const colorToks = tokens.filter((t) => t.type === 'color');
    drop.innerHTML = colorToks.map((t) => `
      <button class="td-item" data-apply-token="${escapeHtml(t.cssVar)}">
        <span class="td-sw" style="background:var(${escapeHtml(t.cssVar)})"></span>
        <span>${escapeHtml(t.name.replace(/^--(color-)?/, ''))}</span>
      </button>
    `).join('');
    /** @type {NodeListOf<HTMLElement>} */ (drop.querySelectorAll('.td-item')).forEach((b) => {
      b.addEventListener('click', () => {
        const sel = app.scene.selectedEl;
        if (!sel) return;
        app.scene.snapshot();
        app.scene.applyShaderToNode(sel, 'none', 0, 0, true);
        sel.style.backgroundImage = '';
        sel.style.backgroundColor = `var(${b.dataset.applyToken})`; // Linked, so editing the token updates the layer
        drop.classList.add('hidden');
        app.onSceneMutated();
      });
    });
  };

  /** Components made in this project, listed above the ones that come with the app */
  const renderComponentsList = () => {
    const list = /** @type {ComponentSummary[]} */ (app.document.listComponents());
    const key = JSON.stringify(list.map((c) => [c.id, c.name, Object.keys(c.props || {}).length, c.slots.length]));
    if (key === app._shownComponents) return;
    app._shownComponents = key;
    /** @param {number} n @param {string} word */
    const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    /** @type {HTMLElement} */ (document.getElementById('userCompList')).innerHTML = list.map((c) => `
      <button class="comp-item" data-insert-user-comp="${escapeHtml(c.id)}" title="Insert an instance">
        <span class="comp-thumb comp-thumb-user">◇</span>
        <span class="comp-item-meta"><strong>${escapeHtml(c.name)}</strong><small>${count(Object.keys(c.props || {}).length, 'prop')} · ${count(c.slots.length, 'slot')}</small></span>
      </button>
    `).join('');
    /** @type {HTMLElement} */ (document.getElementById('compCountLbl')).textContent = `${document.querySelectorAll('#compList .comp-item').length} components`;
  };

  const createComponent = () => {
    const el = app.scene.selectedEl;
    if (!el) return app.showToast('Select a layer to make a component from');
    if (el.closest(INSTANCE)) return app.showToast('This layer already belongs to a component');
    const step = app.scene.makeStep();
    try {
      const instance = app.agent.componentFrom(el);
      app.scene.pushStep(step);
      app.scene.rehydrateCanvases();
      app.scene.select(instance);
      app.showToast(`Created component "${instance.dataset.label}"`);
    } catch (err) {
      app.scene.revertTo(step);
      app.showToast(`Can't make a component from this: ${err instanceof Error ? err.message : String(err)}`);
    }
    return undefined;
  };

  /**
   * Artboards stack their layers and ignore them when working out a width. Kit components are made to sit in a row and hug or fill.
   * @param {HTMLElement} el
   */
  const sizeKitInstance = (el) => {
    const { style } = el;
    if (/flex/.test(style.display)) style.flexDirection ||= 'row';
    if (style.width.endsWith('px')) return;
    const fills = style.width === '100%';
    style.containerType = 'normal';
    style.width = '';
    const hugged = el.offsetWidth;
    style.width = 'max-content';
    const natural = Math.ceil(el.getBoundingClientRect().width / app.camera.scale);
    style.width = !fills && Math.abs(hugged - natural) <= 1 ? '' : `${fills ? Math.min(320, Math.max(240, natural)) : natural}px`;
  };

  /**
   * @param {string} componentId
   * @param {KitComponent | null} [kit]
   */
  const insertInstance = (componentId, kit = null) => {
    const step = app.scene.makeStep();
    try {
      if (kit && !app.document.getComponent(kit.name)) app.document.upsertComponent(kitComponent(kit));
      const { x, y } = app.scene.viewCenter() || { x: 300, y: 240 };
      const el = app.agent.insertInstance(componentId, { x: x - 100, y: y - 80 });
      while ([...app.worldEl.children].some((n) => n.style.left === el.style.left && n.style.top === el.style.top)) {
        el.style.left = `${parseFloat(el.style.left) + 24}px`;
        el.style.top = `${parseFloat(el.style.top) + 24}px`;
      }
      app.worldEl.appendChild(el);
      if (kit) sizeKitInstance(el);
      app.scene.pushStep(step);
      app.scene.rehydrateCanvases();
      app.scene.select(el);
    } catch (err) {
      app.scene.revertTo(step);
      app.showToast(err instanceof Error ? err.message : String(err));
    }
  };

  /** The kit list shows each component as it really draws, scaled down. Built the first time it is opened. */
  const renderUiKit = () => {
    const grid = /** @type {HTMLElement} */ (document.getElementById('uiKitGrid'));
    if (grid.children.length) return;
    const doc = new PaperDocument();
    grid.innerHTML = UI_KIT_COMPONENTS.map((c) => `
      <button class="kit-item" data-kit="${c.id}" title="${escapeHtml(c.desc)}">
        <span class="kit-preview" inert></span>
        <span class="kit-name">${escapeHtml(c.name.replace(/^Kit/, ''))}</span>
      </button>`).join('');
    UI_KIT_COMPONENTS.forEach((kit, i) => {
      const box = grid.children[i].firstElementChild;
      if (!(box instanceof HTMLElement)) return;
      const el = /** @type {HTMLElement} */ (drawInstance(app.scene, doc, doc.upsertComponent(kitComponent(kit)), {}));
      // Only a picture: without ids, nothing can mistake it for a layer
      for (const node of [el, ...el.querySelectorAll('*')]) for (const { name } of [...node.attributes]) if (name.startsWith('data-')) node.removeAttribute(name);
      box.append(el);
      // At its own size first, not squeezed into the thumbnail
      Object.assign(el.style, { position: 'relative', left: '0', top: '0', flexShrink: '0', maxWidth: '280px' });
      if (!el.style.width.endsWith('px')) el.style.width = 'max-content';
      el.style.transform = `scale(${Math.min(1, (box.clientWidth - 16) / el.offsetWidth, (box.clientHeight - 12) / el.offsetHeight) || 1})`;
    });
  };

  /** @param {string} iconId */
  const insertIcon = (iconId) => {
    const icon = ICON_PACK.find((i) => i.id === iconId);
    if (!icon) return;
    let host = app.scene.selectedEl;
    // A component instance is drawn from its component, so new layers go next to it instead of inside
    while (host && host !== app.worldEl && (host.closest(INSTANCE) || host.closest('svg') || !/^(ARTICLE|DIV|SECTION|MAIN|HEADER|FOOTER|NAV|ASIDE|FORM|LI|UL|OL)$/.test(host.tagName) || host.dataset.shader)) host = host.parentElement;
    const step = app.scene.makeStep();
    if (!host || host === app.worldEl) {
      const { x, y } = app.scene.viewCenter() || { x: 300, y: 240 };
      host = app.scene.buildArtboard({ name: icon.name, x: Math.round(x - 44), y: Math.round(y - 44), w: 88, bg: '#FFFFFF', radius: 14, padX: 32, padY: 32 });
      host.style.color = '#181818';
      app.worldEl.append(host);
    }
    const holder = document.createElement('div');
    holder.innerHTML = renderIconSvg(icon.id, { size: 24 });
    const svg = /** @type {SVGElement} */ (holder.firstElementChild);
    Object.assign(svg.dataset, { icon: icon.id, nodeId: nextId('icon'), label: icon.name });
    svg.style.flexShrink = '0';
    host.append(svg);
    app.scene.pushStep(step);
    app.scene.select(svg);
    app.onSceneMutated();
    app.tools.emitAudio('commit');
  };

  /** Puts three restyled copies of the selected artboard or frame beside it */
  const remixSelection = () => {
    const source = app.scene.selectedEl;
    if (!canRemix(source)) {
      app.showToast('Select an artboard or frame to remix');
      return;
    }
    const GAP = 60;
    const board = source.closest('.paper-artboard') || source;
    /** @param {HTMLElement} el */
    const box = (el) => ({ x: parseFloat(el.style.left) || 0, y: parseFloat(el.style.top) || 0, w: el.offsetWidth, h: el.offsetHeight });
    const from = box(board);
    const [w, h] = [source.offsetWidth, source.offsetHeight];
    const row = w * 3 + GAP * 2;
    // The first gap to the right that holds all three
    let left = from.x + from.w + GAP;
    const others = [...app.worldEl.querySelectorAll('.paper-artboard')].map(box).filter((b) => b.y < from.y + h + GAP && b.y + b.h > from.y - GAP).sort((a, b) => a.x - b.x);
    for (const b of others) if (b.x < left + row + GAP && b.x + b.w > left - GAP) left = b.x + b.w + GAP;

    // See-through frames take the color behind them along, or a dark theme's light text would land on nothing
    let behind = /** @type {HTMLElement} */ (source);
    while (behind !== board && !cssColor(getComputedStyle(behind).backgroundColor)) behind = /** @type {HTMLElement} */ (behind.parentElement);
    const themes = pickRemixThemes(3, app._remixSeed);
    app._remixSeed += 1;
    const step = app.scene.makeStep();
    try {
      const clones = themes.map((theme, i) => {
        const { clone } = copyLayer(source);
        const name = `${source.dataset.label || 'Frame'} · ${theme.label}`;
        const label = clone.querySelector(':scope > .ab-label');
        label?.remove(); // Not part of the design, so it isn't restyled
        if (!fillLayers(clone.style.backgroundImage).length && !clone.dataset.shader && !cssColor(getComputedStyle(source).backgroundColor)) {
          clone.style.backgroundColor = cssColor(getComputedStyle(behind).backgroundColor) || '#FFFFFF';
        }
        for (const prop of ['position', 'right', 'bottom', 'margin', 'grid-column', 'grid-row', 'flex']) clone.style.removeProperty(prop);
        if (source !== board) clone.style.height = clone.style.height && `${h}px`;
        clone.style.width = `${w}px`;
        applyRemixThemeToClone(clone, theme);
        asArtboard(clone, { name, x: Math.round(left + i * (w + GAP)), y: from.y });
        app.worldEl.append(clone);
        return clone;
      });
      app.scene.pushStep(step);
      app.scene.rehydrateCanvases();
      app.scene.select(clones[0]);
      app.onSceneMutated();
      app.fitWorkspace([board, ...clones]);
      app.tools.emitAudio('commit');
      app.showToast(`Remixed as ${themes.map((t) => t.label).join(', ')}`);
    } catch (err) {
      app.scene.revertTo(step);
      app.showToast(`Can't remix this: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  /** Binds the Components/UI Kit/Icons tabs, token controls and filter slider scaffolding. */
  const bindLibrary = () => {
    /** @param {string} id @returns {HTMLElement} */
    const byId = (id) => /** @type {HTMLElement} */ (document.getElementById(id));
    /** @param {string} attr @param {string} value @param {string} label @param {boolean} [active] */
    const chip = (attr, value, label, active = false) => `<button class="pill${active ? ' active' : ''}" ${attr}="${escapeHtml(value)}">${escapeHtml(label)}</button>`;
    byId('compLibraryTabs').addEventListener('click', (e) => {
      const tab = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-lib]'))?.dataset.lib;
      if (!tab) return;
      /** @type {NodeListOf<HTMLElement>} */ (byId('compLibraryTabs').querySelectorAll('button')).forEach((b) => b.classList.toggle('active', b.dataset.lib === tab));
      byId('compList').classList.toggle('hidden', tab !== 'local');
      byId('uiKitGrid').classList.toggle('hidden', tab !== 'kit');
      byId('iconPackPanel').classList.toggle('hidden', tab !== 'icons');
      if (tab === 'kit') renderUiKit();
      if (tab === 'icons' && !byId('iconGrid').children.length) renderIcons();
    });
    byId('uiKitGrid').addEventListener('click', (e) => {
      const kit = UI_KIT_COMPONENTS.find((c) => c.id === /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-kit]'))?.dataset.kit);
      if (kit) insertInstance(kit.name, kit);
    });

    const categories = [...new Set(ICON_PACK.map((icon) => /** @type {string} */ (icon.category)))];
    let category = '';
    const renderIcons = () => {
      const icons = searchIcons(/** @type {HTMLInputElement} */ (byId('inpIconSearch')).value, category);
      byId('iconCategories').innerHTML = ['', ...categories].map((c) => chip('data-icon-cat', c, c || 'All', c === category)).join('');
      byId('iconGrid').innerHTML = icons.map((icon) => `<button data-icon-id="${icon.id}" title="${escapeHtml(icon.name)}" aria-label="${escapeHtml(icon.name)}">${renderIconSvg(icon.id, { size: 18, strokeWidth: 1.6 })}</button>`).join('')
        || '<p class="home-empty">No icons found</p>';
    };
    byId('inpIconSearch').addEventListener('input', renderIcons);
    byId('iconCategories').addEventListener('click', (e) => {
      const b = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-icon-cat]'));
      if (!b) return;
      const nextCategory = b.dataset.iconCat;
      if (nextCategory === undefined) return;
      category = nextCategory;
      renderIcons();
    });
    byId('iconGrid').addEventListener('click', (e) => {
      const id = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-icon-id]'))?.dataset.iconId;
      if (id) insertIcon(id);
    });

    byId('filterPresets').innerHTML = FILTER_PRESETS.map((p) => chip('data-filter-preset', p.id, p.label.split(' ')[0])).join('');
    byId('filterSliders').innerHTML = FILTER_SLIDERS.map(([id, , label, min, max]) => `
      <label class="adj-row"><span class="prop-lbl">${label}</span><input type="range" class="p-slider" id="${id}" min="${min}" max="${max}" step="1" /><span class="unit" id="${id}Lbl"></span></label>`).join('');

    // Theme token controls (live preview while color picker open; delete/ramp/rename/change)
    const tokenGroups = byId('tokenGroups');
    tokenGroups.addEventListener('input', (e) => {
      // Live preview while the color picker is open. Re-rendering the rows here would close it.
      if (!(e.target instanceof HTMLInputElement)) return;
      const target = e.target;
      const cssVar = target.dataset.tokEdit;
      if (target.type === 'color' && cssVar) document.documentElement.style.setProperty(cssVar, target.value);
    });
    tokenGroups.addEventListener('click', (e) => {
      const tokens = /** @type {DesignToken[]} */ (app.scene.tokens);
      const ramp = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-tok-ramp]'))?.dataset.tokRamp;
      if (ramp) {
        const found = tokens.find((t) => t.cssVar === ramp);
        if (!found) return;
        const { name } = found;
        const hex = tokenHex(ramp);
        const added = hex ? app.scene.addTokenRamp(ramp, hex) : 0;
        renderThemeTokens();
        app.showToast(added ? `Added ${added} shades of ${name}` : hex ? `${name} already has all its shades` : `${name} has no color to build on`);
        return;
      }
      const cssVar = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-tok-del]'))?.dataset.tokDel;
      const token = tokens.find((t) => t.cssVar === cssVar);
      if (!token) return;
      app.scene.snapshot();
      app.agent.replaceTokens(tokens.filter((t) => t !== token)
        .map(({ aliasOf, ...t }) => (aliasOf && aliasOf !== token.name ? { ...t, aliasOf } : t)));
      app.onSceneMutated();
      app.showToast(`Deleted "${token.name}". Layers that used it keep their look`);
    });
    tokenGroups.addEventListener('change', (e) => {
      if (!(e.target instanceof HTMLInputElement)) return;
      const target = e.target;
      const { tokRename } = target.dataset;
      if (tokRename) {
        if (!app.scene.renameToken(tokRename, target.value)) app.showToast(target.value.trim() ? `"${target.value.trim()}" is already taken` : 'A token needs a name');
        renderThemeTokens();
        return;
      }
      const cssVar = target.dataset.tokEdit;
      if (!cssVar) return;
      if (!app.scene.setTokenValue(cssVar, target.value)) app.showToast(`"${target.value}" isn't a valid value here`);
      renderThemeTokens();
    });

    // Add Token Popover
    const tokPop = byId('addTokenPopover');
    byId('btnAddTokenMenu').addEventListener('click', () => {
      tokPop.classList.toggle('hidden');
      app.syncNativeExclusions();
    });
    tokPop.addEventListener('click', (e) => {
      const b = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-newtok]'));
      if (!b) return;
      app.scene.addToken(b.dataset.newtok);
      renderThemeTokens();
      tokPop.classList.add('hidden');
      app.syncNativeExclusions();
    });
  };

  return {
    setLeftTab,
    renderLayersTree,
    renderThemeTokens,
    tokenHex,
    renderComponentsList,
    createComponent,
    insertInstance,
    insertIcon,
    bindLibrary,
    remixSelection
  };
}
