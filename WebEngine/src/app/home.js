/**
 * Projects Home: saved-project cards, folders, tags, archive, search, browser localStorage
 * store and the Home navigation shell.
 * Public API: createHome(app, { openProject, cancelPendingSave, createNewFile }).
 */
import { escapeHtml } from '../codegen.js';
import { SHADER_CATALOG } from '../shaders/gl-engine.js';
import { layerText, projectKey } from './shared.js';

/** @typedef {Window & { webkit?: { messageHandlers?: { paperNative?: { postMessage(message: any): void } } } }} WebkitWindow */

/** @typedef {import('../scene.js').PaperScene} PaperScene */

/** @typedef {'recents' | 'projects' | 'archive' | 'shaders'} HomeTab */

/**
 * @typedef {Object} HomeFolder
 * @property {string} id
 * @property {string} name
 * @property {string | null} [parentId]
 * @property {boolean} [archived]
 */

/**
 * @typedef {Object} HomeItemMeta
 * @property {string | null} [parentId]
 * @property {boolean} [archived]
 * @property {string[]} [tags]
 * @property {number} [updatedAt]
 * @property {string} [searchText]
 */

/**
 * @typedef {Object} HomeMeta
 * @property {HomeFolder[]} folders
 * @property {Record<string, HomeItemMeta>} items
 */

/**
 * @typedef {Object} HomeResource
 * @property {string} type
 * @property {string} id
 * @property {string} name
 * @property {string | null} [folderName]
 * @property {string | null} [parentId]
 * @property {boolean} [archived]
 * @property {string[]} [tags]
 * @property {number} [updatedAt]
 * @property {string} [thumbnail]
 * @property {string} [previewHtml]
 * @property {string} [searchText]
 */

/**
 * @typedef {Object} SavedProject
 * @property {string} name
 * @property {number} [updatedAt]
 * @property {string} [thumbnail]
 * @property {string} [previewHtml]
 * @property {string} [searchText]
 */

/**
 * @typedef {Object} HomeProject
 * @property {string} name
 * @property {number} [updatedAt]
 * @property {string} [thumbnail]
 * @property {string} [previewHtml]
 * @property {string} searchText
 * @property {string | null} id
 * @property {string | null} parentId
 * @property {boolean} archived
 * @property {string[]} tags
 */

/**
 * @typedef {Object} HomeState
 * @property {HomeTab} tab
 * @property {string | null} folder
 * @property {string} query
 * @property {HomeResource[] | null} resources
 */

/**
 * @typedef {Object} HomeActionPayload
 * @property {string} [name]
 * @property {string} [resourceId]
 * @property {string | null} [parentId]
 * @property {boolean} [archived]
 * @property {string[]} [tags]
 */

/**
 * @typedef {Object} HomeApp
 * @property {boolean} isNativeHost
 * @property {HomeState} _home
 * @property {string | null} _lastSavedDocName
 * @property {PaperScene} scene
 * @property {(message: string) => void} showToast
 * @property {(tab: HomeTab, folder?: string | null) => void} [_setHomeTab]
 * @property {SavedProject[]} [_savedProjectsCache]
 */

/**
 * @typedef {Object} HomeHooks
 * @property {(name: string, opts?: { templateKey?: string | null, shaderId?: string | null }) => void} openProject
 * @property {() => void} cancelPendingSave
 * @property {() => void} createNewFile
 */

/**
 * @param {HomeApp} app
 * @param {HomeHooks} hooks
 */
export function createHome(app, { openProject, cancelPendingSave, createNewFile }) {
  /* ─────────────────────────── Projects Home: folders, tags, archive, search ─────────────────────────── */

  // On the iPad, Swift keeps folders, tags and the archive and sends them as `homeResourcesList`. In a browser
  // they live in localStorage under `paperpad.homeMeta`: { folders: [{ id, name }], items: { <projectKey>: { parentId, archived, tags, updatedAt } } }.

  /** @returns {HomeMeta} */
  const homeMeta = () => {
    /** @type {{ folders?: unknown, items?: unknown } | null} */
    let meta = null;
    try {
      const raw = localStorage.getItem('paperpad.homeMeta');
      if (raw !== null) meta = JSON.parse(raw);
    } catch {}
    return {
      folders: Array.isArray(meta?.folders) ? /** @type {HomeFolder[]} */ (meta.folders) : [],
      items: meta?.items && typeof meta.items === 'object'
        ? /** @type {Record<string, HomeItemMeta>} */ (/** @type {unknown} */ (meta.items))
        : {}
    };
  };

  /** @param {(meta: HomeMeta) => void} edit @returns {void} */
  const editHomeMeta = (edit) => {
    const meta = homeMeta();
    edit(meta);
    try { localStorage.setItem('paperpad.homeMeta', JSON.stringify(meta)); } catch { app.showToast('This browser is out of storage space'); }
  };

  /**
   * Projects saved in this browser, in the shape native sends
   * @returns {SavedProject[]}
   */
  const webProjects = () => {
    const { items } = homeMeta();
    /** @type {Array<SavedProject & { updatedAt: number }>} */
    const list = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const storageKey = localStorage.key(i);
      if (!storageKey || !storageKey.startsWith('paperpad.project:')) continue;
      try {
        const raw = localStorage.getItem(storageKey);
        if (raw === null) continue;
        const data = JSON.parse(raw);
        const pages = Object.values(data.pages).filter((html) => typeof html === 'string');
        list.push({
          name: data.name, updatedAt: items[projectKey(data.name)]?.updatedAt || 0,
          previewHtml: data.pages[data.activePage] || pages[0] || '', searchText: pages.map(layerText).join(' ').slice(0, 20000)
        });
      } catch {} // Not a project this version can read
    }
    return list.sort((a, b) => b.updatedAt - a.updatedAt);
  };

  /**
   * Moves a project saved in this browser, with its folder, tags and archived state, to a new name. False when that name is taken.
   * @param {string} from
   * @param {string} to
   * @returns {boolean}
   */
  const moveWebProject = (from, to) => {
    const [fromKey, toKey] = [projectKey(from), projectKey(to)];
    if (fromKey === toKey) return true;
    try {
      if (localStorage.getItem(`paperpad.project:${toKey}`) !== null) return false;
      const saved = localStorage.getItem(`paperpad.project:${fromKey}`);
      localStorage.removeItem(`paperpad.project:${fromKey}`); // First, since a full browser has no room for both
      if (saved !== null) localStorage.setItem(`paperpad.project:${toKey}`, JSON.stringify({ ...JSON.parse(saved), name: to }));
    } catch {} // The save that follows writes the project again
    editHomeMeta(({ items }) => {
      if (items[fromKey]) items[toKey] = items[fromKey];
      delete items[fromKey];
    });
    return true;
  };

  /** @param {string} name @returns {void} */
  const deleteWebProject = (name) => {
    try {
      localStorage.removeItem(`paperpad.project:${projectKey(name)}`);
      const lastRaw = localStorage.getItem('paperpad.lastProject');
      if (lastRaw !== null && projectKey(JSON.parse(lastRaw)?.name ?? '') === projectKey(name)) localStorage.removeItem('paperpad.lastProject');
    } catch {}
    editHomeMeta((meta) => { delete meta.items[projectKey(name)]; });
    renderSavedProjectsList(JSON.stringify(webProjects()));
  };

  /**
   * @param {SavedProject} p
   * @returns {HomeProject}
   */
  const withHomeMeta = (p) => {
    const known = app.isNativeHost
      ? app._home.resources?.find((r) => r.type !== 'folder' && (r.folderName ?? r.name) === p.name)
      : { id: projectKey(p.name), ...homeMeta().items[projectKey(p.name)] };
    return { ...p, id: known?.id || null, parentId: known?.parentId || null, archived: Boolean(known?.archived), tags: known?.tags || [], searchText: p.searchText || known?.searchText || '' };
  };

  /** @returns {HomeFolder[]} */
  const homeFolders = () => (app.isNativeHost ? (app._home.resources || []).filter((r) => r.type === 'folder' && !r.archived) : homeMeta().folders);

  /**
   * @param {HomeFolder[]} folders
   * @param {HomeProject[]} projects
   * @returns {void}
   */
  const renderHomeFolders = (folders, projects) => {
    const list = document.getElementById('homeFoldersList');
    if (!list || list.querySelector('input')) return; // A folder is being named
    /** @param {string | null} parentId @param {number} depth @returns {string} */
    const rows = (parentId, depth) => folders
      .filter((f) => (folders.some((other) => other.id === f.parentId) ? f.parentId : null) === parentId)
      .map((f) => `
        <button class="home-nav-item home-folder${app._home.tab === 'projects' && app._home.folder === f.id ? ' active' : ''}" data-home-folder="${escapeHtml(f.id)}" style="padding-left:${9 + depth * 14}px">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M2.2 4.2C2.2 3.5 2.7 3 3.4 3H6.2L7.6 4.6H12.6C13.3 4.6 13.8 5.1 13.8 5.8V11.8C13.8 12.5 13.3 13 12.6 13H3.4C2.7 13 2.2 12.5 2.2 11.8V4.2Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" /></svg>
          <span>${escapeHtml(f.name)}</span>
          <small>${projects.filter((p) => p.parentId === f.id && !p.archived).length || ''}</small>
        </button>${depth < 6 ? rows(f.id, depth + 1) : ''}`).join('');
    list.innerHTML = rows(null, 0);
  };

  /** @param {string} listJSON @returns {void} */
  const renderSavedProjectsList = (listJSON) => {
    const head = document.getElementById('savedProjectsHead');
    const grid = document.getElementById('savedProjectsGrid');
    const allGrid = document.getElementById('allProjectsGrid');
    const allHead = document.getElementById('allProjectsCountHead');
    if (!head || !grid) return;
    /** @type {SavedProject[]} */
    let saved = [];
    try { saved = /** @type {SavedProject[]} */ (JSON.parse(listJSON) || []); } catch {}
    app._savedProjectsCache = saved;
    const all = saved.map((p) => withHomeMeta(p));
    const { query, folder } = app._home;
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    /** @param {HomeProject} p @returns {boolean} */
    const matches = (p) => {
      const text = [p.name, ...p.tags, p.searchText].join(' ').toLowerCase();
      return terms.every((term) => text.includes(term));
    };
    const found = all.filter(matches);
    const items = found.filter((p) => !p.archived);
    const archived = found.filter((p) => p.archived);
    const inFolder = folder ? items.filter((p) => p.parentId === folder) : items;
    const folders = homeFolders();

    /** @param {HomeProject[]} list @returns {string} */
    const buildCardsHTML = (list) => list.map((p, idx) => {
      const dt = new Date(p.updatedAt || Date.now());
      const stamp = dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const safeName = escapeHtml(p.name);
      const previewMarkup = p.thumbnail
        ? `<div class="project-preview saved-thumb-wrap"><img class="saved-thumb-img" src="${escapeHtml(p.thumbnail)}" alt="${safeName}" /></div>`
        : `<div class="project-preview saved-live-wrap" data-live-prev-idx="${idx}"><div class="saved-live-world"></div></div>`;
      return `
        <div class="project-card" data-saved-project="${safeName}">
          <button class="project-del-btn" data-del-project="${safeName}" title="Delete Project">×</button>
          ${previewMarkup}
          <div class="project-meta">
            <strong>${safeName}</strong>
            <span>${app.isNativeHost ? 'On My iPad' : 'In this browser'} · ${stamp}</span>
          </div>
          ${p.id ? `<div class="card-tools" data-resource-id="${escapeHtml(p.id)}">
            ${p.tags.map((tag) => `<button class="card-chip tag" data-del-tag="${escapeHtml(tag)}" title="Remove tag" aria-label="Remove tag ${escapeHtml(tag)}">${escapeHtml(tag)}<i>×</i></button>`).join('')}
            <button class="card-chip" data-add-tag>+ tag</button>
            <span class="card-tools-end">
              ${folders.length && !p.archived ? `<select class="card-chip" data-move-folder aria-label="Folder for ${safeName}">
                <option value="">No folder</option>
                ${folders.map((f) => `<option value="${escapeHtml(f.id)}"${f.id === p.parentId ? ' selected' : ''}>${escapeHtml(f.name)}</option>`).join('')}
              </select>` : ''}
              <button class="card-chip" data-archive="${p.archived ? 'false' : 'true'}">${p.archived ? 'Restore' : 'Archive'}</button>
            </span>
          </div>` : ''}
        </div>
      `;
    }).join('');

    /**
     * @param {HTMLElement} container
     * @param {HomeProject[]} list
     * @returns {void}
     */
    const hydrateSavedGrid = (container, list) => {
      list.forEach((p, idx) => {
        if (p.thumbnail || !p.previewHtml) return;
        const wrap = container.querySelector(`[data-live-prev-idx="${idx}"]`);
        const world = wrap?.querySelector('.saved-live-world');
        if (!(wrap instanceof HTMLElement) || !(world instanceof HTMLElement)) return;
        // Also renames SVG ids, so hidden previews can't capture the editor's url(#id) references
        world.innerHTML = app.scene.sanitizeSavedHtml(p.previewHtml) ?? '';
        world.querySelectorAll('.comment-pin').forEach((el) => el.remove());
        world.querySelectorAll('canvas.paper-gl-canvas').forEach((c) => {
          if (c instanceof HTMLCanvasElement) c.style.background = 'repeating-linear-gradient(96deg, rgba(255,255,255,0.14) 0 3px, rgba(0,0,0,0.22) 3px 9px), radial-gradient(circle at 30% 45%, #EB6B47, transparent 60%), radial-gradient(circle at 75% 58%, #4C8EEF, transparent 60%), #18181A';
        });
        world.querySelectorAll('canvas[data-botanical]').forEach((c) => {
          if (c instanceof HTMLCanvasElement) c.style.background = 'radial-gradient(circle at 40% 55%, #EB5E3C 0 22px, transparent 23px), radial-gradient(circle at 65% 62%, #F5B547 0 18px, transparent 19px), #F4F2E9';
        });
        const abs = [...world.querySelectorAll('.paper-artboard')].filter((ab) => ab instanceof HTMLElement);
        if (abs.length) {
          let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
          for (const ab of abs) {
            const x = parseFloat(ab.style.left) || 0;
            const y = parseFloat(ab.style.top) || 0;
            const w = parseFloat(ab.style.width) || 340;
            const h = parseFloat(ab.style.height) || 320;
            minX = Math.min(minX, x); minY = Math.min(minY, y);
            maxX = Math.max(maxX, x + w); maxY = Math.max(maxY, y + h);
          }
          const cw = Math.max(220, maxX - minX);
          const ch = Math.max(180, maxY - minY);
          const targetW = wrap.clientWidth || 256;
          const targetH = wrap.clientHeight || 152;
          const scale = Math.min(0.45, Math.min((targetW - 20) / cw, (targetH - 18) / ch));
          const tx = Math.round((targetW - cw * scale) / 2 - minX * scale);
          const ty = Math.round((targetH - ch * scale) / 2 - minY * scale);
          world.style.transform = `matrix(${scale}, 0, 0, ${scale}, ${tx}, ${ty})`;
        }
      });

      container.querySelectorAll('[data-saved-project]').forEach((card) => {
        if (!(card instanceof HTMLElement)) return;
        card.addEventListener('click', (e) => {
          const target = e.target instanceof Element ? e.target : null;
          if (!target || target.closest('.card-tools')) return;
          const del = target.closest('[data-del-project]');
          if (del instanceof HTMLElement) {
            e.stopPropagation();
            const name = del.dataset.delProject ?? '';
            const delBtn = /** @type {HTMLElement & { _confirmTimer?: ReturnType<typeof setTimeout> }} */ (del);
            // Two-tap inline confirmation prevents accidental project deletion!
            if (delBtn.dataset.confirming !== '1') {
              delBtn.dataset.confirming = '1';
              delBtn.textContent = 'Del?';
              delBtn.style.width = 'auto';
              delBtn.style.padding = '0 8px';
              delBtn.style.background = '#E04B4B';
              clearTimeout(delBtn._confirmTimer);
              delBtn._confirmTimer = setTimeout(() => {
                if (delBtn.isConnected) {
                  delBtn.dataset.confirming = '0';
                  delBtn.textContent = '×';
                  delBtn.style.width = '';
                  delBtn.style.padding = '';
                  delBtn.style.background = '';
                }
              }, 2600);
              return;
            }
            if (projectKey(app._lastSavedDocName) === projectKey(name)) {
              cancelPendingSave();
              app._lastSavedDocName = null;
            }
            if (app.isNativeHost) /** @type {WebkitWindow} */ (window).webkit?.messageHandlers?.paperNative?.postMessage({ type: 'deleteProject', name });
            else deleteWebProject(name);
            app.showToast(`Deleted "${name}"`);
            return;
          }
          const name = card.dataset.savedProject;
          openProject(name ?? '');
        });
      });
    };

    // 1. Recents view -> Saved on this iPad strip (all unarchived projects)
    if (!items.length) {
      head.classList.add('hidden');
      grid.classList.add('hidden');
    } else {
      head.classList.remove('hidden');
      grid.classList.remove('hidden');
      grid.innerHTML = buildCardsHTML(items);
      hydrateSavedGrid(grid, items);
    }

    // 2. All Projects view -> User's own saved files ONLY + "+ New Blank File" card (distinct from Recents!)
    if (allGrid) {
      if (allHead) {
        const files = `${inFolder.length} ${inFolder.length === 1 ? 'file' : 'files'}`;
        const where = folders.find((f) => f.id === folder)?.name || (app.isNativeHost ? 'Saved on this iPad' : 'Saved in this browser');
        allHead.textContent = inFolder.length || folder ? `${where} · ${files}` : 'Your Workspace';
      }
      allGrid.innerHTML = buildCardsHTML(inFolder) + (terms.length ? '' : `
        <button class="new-file-card" id="btnAllProjNew">
          <span class="new-file-plus">+</span>
          <strong>New Blank File</strong>
          <span>Plain HTML &amp; CSS Flexbox</span>
        </button>
      `);
      hydrateSavedGrid(allGrid, inFolder);
      document.getElementById('btnAllProjNew')?.addEventListener('click', () => {
        document.getElementById('btnNewFile')?.click();
      });
    }

    // 3. Archive view
    const archiveGrid = document.getElementById('archivedProjectsGrid');
    if (archiveGrid) {
      archiveGrid.innerHTML = buildCardsHTML(archived);
      hydrateSavedGrid(archiveGrid, archived);
    }

    head.textContent = app.isNativeHost ? 'Saved on this iPad' : 'Saved in this browser';
    for (const id of ['templatesHead', 'projectsGrid']) document.getElementById(id)?.classList.toggle('hidden', Boolean(terms.length));
    const shown = app._home.tab === 'recents' ? items : app._home.tab === 'projects' ? inFolder : app._home.tab === 'archive' ? archived : null;
    const empty = document.getElementById('homeEmpty');
    if (empty) {
      empty.textContent = terms.length ? `Nothing matches "${query}"` : 'Archived projects are kept here until you restore or delete them.';
      empty.classList.toggle('hidden', !shown || Boolean(shown.length) || !(terms.length || app._home.tab === 'archive'));
    }
    renderHomeFolders(folders, all);
  };

  /** @param {string | Record<string, unknown>} json @returns {void} */
  const receiveHomeResources = (json) => {
    /** @type {HomeResource[] | undefined} */
    let resources;
    try {
      const parsed = /** @type {unknown} */ (typeof json === 'string' ? JSON.parse(json) : json);
      const list = parsed && typeof parsed === 'object' && 'resources' in parsed
        ? /** @type {{ resources?: unknown }} */ (parsed).resources
        : undefined;
      if (Array.isArray(list)) resources = /** @type {HomeResource[]} */ (list);
    } catch {}
    if (!resources) return;
    app._home.resources = resources;
    // Native sends the project list on its own as well. Until it has, this one is enough to show something.
    renderSavedProjectsList(JSON.stringify(app._savedProjectsCache?.length ? app._savedProjectsCache : resources.filter((r) => r.type !== 'folder')));
  };

  /**
   * Changes a folder, tag or archive state: native saves it and sends the new list back, the browser does both here
   * @param {string} type
   * @param {HomeActionPayload} payload
   * @returns {void}
   */
  const homeAction = (type, payload) => {
    if (app.isNativeHost) {
      /** @type {WebkitWindow} */ (window).webkit?.messageHandlers?.paperNative?.postMessage({ type, ...payload });
      return;
    }
    editHomeMeta((meta) => {
      if (type === 'createHomeFolder') {
        if (payload.name === undefined) return;
        meta.folders.push({ id: `folder-${Date.now().toString(36)}-${meta.folders.length}`, name: payload.name });
        return;
      }
      const resourceId = payload.resourceId;
      if (resourceId === undefined) return;
      const item = meta.items[resourceId] ||= {};
      if (type === 'moveHomeResource') item.parentId = payload.parentId;
      else if (type === 'archiveHomeResource') item.archived = payload.archived;
      else if (type === 'setResourceTags') item.tags = payload.tags;
    });
    renderSavedProjectsList(JSON.stringify(webProjects()));
  };

  const bindHome = () => {
    /** @param {string} id @returns {HTMLElement} */
    const byId = (id) => {
      const el = document.getElementById(id);
      if (!el) throw new Error(`Missing #${id}`);
      return el;
    };
    const rerender = () => renderSavedProjectsList(JSON.stringify(app._savedProjectsCache || []));
    byId('inpHomeSearch').addEventListener('input', (e) => {
      if (!(e.target instanceof HTMLInputElement)) return;
      app._home.query = e.target.value.trim();
      rerender();
    });
    byId('btnToggleFolders').addEventListener('click', (e) => {
      const open = byId('homeFoldersList').classList.toggle('hidden');
      if (e.currentTarget instanceof HTMLElement) e.currentTarget.setAttribute('aria-expanded', String(!open));
    });
    /**
     * Swaps in a text field, and passes on what was typed unless it was left empty or cancelled
     * @param {HTMLElement} host
     * @param {Record<string, string | number | boolean>} attrs
     * @param {(value: string) => void} done
     */
    const askInline = (host, attrs, done) => {
      const input = Object.assign(document.createElement('input'), { type: 'text', autocapitalize: 'off', spellcheck: false, ...attrs });
      host.append(input);
      input.focus();
      let finished = false;
      /** @param {boolean} keep */
      const finish = (keep) => {
        if (finished) return; // Removing the field blurs it, which ends up here again
        finished = true;
        const text = input.value.trim();
        input.remove();
        if (keep && text) done(text); else rerender();
      };
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') finish(true);
        else if (e.key === 'Escape') finish(false);
      });
      input.addEventListener('blur', () => finish(true));
    };
    byId('btnNewHomeFolder').addEventListener('click', () => {
      const list = byId('homeFoldersList');
      list.classList.remove('hidden');
      byId('btnToggleFolders').setAttribute('aria-expanded', 'true');
      list.querySelector('input')?.remove();
      askInline(list, { id: 'inpNewHomeFolder', className: 'p-text-in', placeholder: 'Folder name', maxLength: 60 }, (name) => homeAction('createHomeFolder', { name }));
    });
    byId('homeFoldersList').addEventListener('click', (e) => {
      const target = e.target instanceof Element ? e.target : null;
      const row = /** @type {HTMLElement | null} */ (target?.closest('[data-home-folder]') ?? null);
      if (row instanceof HTMLElement) app._setHomeTab?.('projects', row.dataset.homeFolder ?? null);
    });
    /**
     * @param {Event} e
     * @returns {{ box: HTMLElement, resourceId: string | undefined, tags: string[] } | null}
     */
    const tools = (e) => {
      const target = e.target instanceof Element ? e.target : null;
      const box = /** @type {HTMLElement | null} */ (target?.closest('.card-tools') ?? null);
      return box instanceof HTMLElement ? {
        box,
        resourceId: box.dataset.resourceId,
        tags: [.../** @type {NodeListOf<HTMLElement>} */ (box.querySelectorAll('[data-del-tag]'))].map((b) => b.dataset.delTag).filter((tag) => tag !== undefined)
      } : null;
    };
    const main = document.querySelector('.home-main');
    if (!main) return;
    main.addEventListener('click', (e) => {
      const card = tools(e);
      const target = e.target instanceof Element ? e.target : null;
      const button = card && target?.closest('button');
      if (!card || !(button instanceof HTMLElement)) return;
      const { box, resourceId, tags } = card;
      const delTag = button.dataset.delTag;
      const archive = button.dataset.archive;
      if (delTag) homeAction('setResourceTags', { resourceId, tags: tags.filter((t) => t !== delTag) });
      else if (archive) homeAction('archiveHomeResource', { resourceId, archived: archive === 'true' });
      else {
        button.remove();
        askInline(box, { className: 'card-tag-input', placeholder: 'tag', maxLength: 32 }, (text) => {
          homeAction('setResourceTags', { resourceId, tags: [...new Set([...tags, ...text.toLowerCase().split(',').map((t) => t.trim()).filter(Boolean)])].slice(0, 12) });
        });
      }
    });
    main.addEventListener('change', (e) => {
      if (!(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLSelectElement)) return;
      const target = e.target;
      if (!target.matches('[data-move-folder]')) return;
      const info = tools(e);
      if (!info) return;
      homeAction('moveHomeResource', { resourceId: info.resourceId, parentId: target.value || null });
    });
  };

  /** Home sidebar, shader gallery, project cards, profile menu and New File entry points. */
  const bindHomeShell = () => {
    // Home Sidebar Navigation: Recents | All Projects (your files only) | Shader Kit (real WebGL2 art captures, 0ms switch!)
    let homeShadersRendered = false;
    const ensureHomeShaderKit = () => {
      if (homeShadersRendered) return;
      homeShadersRendered = true;
      const grid = document.getElementById('homeShadersGrid');
      if (!grid) return;
      grid.innerHTML = SHADER_CATALOG.map((sh) => `
        <button class="project-card" data-launch-shader="${sh.id}">
          <div class="project-preview shader-prev">
            <img class="sh-prev-img" src="./assets/shaders/${sh.id}.jpg" alt="${sh.label}" loading="lazy" decoding="async" />
            <span class="prev-tag" style="position:absolute;bottom:8px;left:8px;">${sh.id}</span>
          </div>
          <div class="project-meta">
            <strong>${sh.componentName}</strong>
            <span>${sh.desc}</span>
          </div>
        </button>
      `).join('');

      /** @type {NodeListOf<HTMLElement>} */ (grid.querySelectorAll('[data-launch-shader]')).forEach((btn) => {
        btn.addEventListener('click', () => {
          openProject('Shader Kit', { templateKey: 'shaders', shaderId: btn.dataset.launchShader });
        });
      });
    };

    /** @param {HomeTab} tab @param {string | null} [folder] @returns {void} */
    const setHomeTab = (tab, folder = null) => {
      Object.assign(app._home, { tab, folder });
      if (app.isNativeHost && !app._home.resources) /** @type {WebkitWindow} */ (window).webkit?.messageHandlers?.paperNative?.postMessage({ type: 'listHomeResources' });
      /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.home-nav-item[data-hnav]')).forEach((b) => {
        b.classList.toggle('active', b.dataset.hnav === tab && !folder);
      });
      const titleEl = document.getElementById('homeTitle');
      const subEl = document.getElementById('homeSubtitle');
      const recentsSec = document.getElementById('homeProjectsSection');
      const allSec = document.getElementById('homeAllProjectsSection');
      const shSec = document.getElementById('homeShadersSection');

      recentsSec?.classList.toggle('hidden', tab !== 'recents');
      allSec?.classList.toggle('hidden', tab !== 'projects');
      shSec?.classList.toggle('hidden', tab !== 'shaders');
      document.getElementById('homeArchiveSection')?.classList.toggle('hidden', tab !== 'archive');
      document.getElementById('homeSearchRow')?.classList.toggle('hidden', tab === 'shaders');
      renderSavedProjectsList(JSON.stringify(app._savedProjectsCache || []));

      if (tab === 'shaders') {
        if (titleEl) titleEl.textContent = 'Shader Kit';
        if (subEl) subEl.textContent = `${SHADER_CATALOG.length} GLSL 300 es shaders. Tilt Apple Pencil to steer.`;
        ensureHomeShaderKit();
      } else if (tab === 'projects') {
        if (titleEl) titleEl.textContent = homeFolders().find((f) => f.id === folder)?.name || 'All Projects';
        if (subEl) subEl.textContent = 'Saved on this device.';
      } else if (tab === 'archive') {
        if (titleEl) titleEl.textContent = 'Archive';
        if (subEl) subEl.textContent = 'Archived projects. Restore any to move it back to Recents.';
      } else {
        if (titleEl) titleEl.textContent = 'Recents';
        if (subEl) subEl.textContent = 'HTML, CSS, and WebGL2 canvases on this device.';
      }
    };
    app._setHomeTab = setHomeTab;
    bindHome();
    /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.home-nav-item[data-hnav]')).forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.hnav;
        if (tab === 'recents' || tab === 'projects' || tab === 'archive' || tab === 'shaders') setHomeTab(tab);
      });
    });

    // Bottom-Left Minimal Account Menu (Pratik Rai)
    const profPop = document.getElementById('profilePopover');
    document.getElementById('btnHomeProfile')?.addEventListener('click', (e) => {
      e.stopPropagation();
      profPop?.classList.toggle('hidden');
    });
    document.getElementById('btnProfMcp')?.addEventListener('click', () => {
      profPop?.classList.add('hidden');
      document.getElementById('btnHomeMcp')?.click();
    });
    document.getElementById('projectsHome')?.addEventListener('click', (e) => {
      if (!(e.target instanceof Element) || !e.target.closest('.home-foot')) profPop?.classList.add('hidden');
    });

    /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[data-open-project]')).forEach((card) => {
      card.addEventListener('click', () => {
        const key = card.dataset.openProject;
        const name = key === 'sunlight' ? 'Sunlight App' : (key === 'shaders' ? 'Shader Kit' : 'Barley');
        openProject(name, { templateKey: key });
      });
    });
    document.getElementById('btnNewFile')?.addEventListener('click', () => createNewFile());
  };

  return {
    renderSavedProjectsList,
    homeMeta,
    editHomeMeta,
    webProjects,
    moveWebProject,
    deleteWebProject,
    withHomeMeta,
    homeFolders,
    receiveHomeResources,
    homeAction,
    renderHomeFolders,
    bindHome,
    bindHomeShell
  };
}
