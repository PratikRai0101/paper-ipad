/**
 * Editor chrome UI bindings outside the Inspector and canvas: Home/Editor navigation,
 * document rename, focus mode, pages, page color, component insert, tools, clipboard,
 * MCP card, feedback, radial wheel, agent prompt and code drawer.
 * Public API: createUI(app, hooks) -> { bindUI }.
 * hooks: { afterTitleCommitted, goHome, showEditor, createNewFile, setDocTitle, requestRename,
 *          scheduleAutoSave, showPageColor, library, inspector }.
 */
import { renderMcpSnippet, parseHex, THEME_PAGE_HEX } from './shared.js';

/** @typedef {Window & { webkit?: { messageHandlers?: { paperNative?: { postMessage(message: any): void } } } }} WebkitWindow */
/**
 * @typedef {Object} UIHooks
 * @property {(fn: () => void) => void} afterTitleCommitted
 * @property {() => void} goHome
 * @property {() => void} showEditor
 * @property {() => void} createNewFile
 * @property {(name: string) => void} setDocTitle
 * @property {(name: string) => void} requestRename
 * @property {() => void} scheduleAutoSave
 * @property {() => void} showPageColor
 * @property {any} library
 * @property {any} inspector
 */

/**
 * @param {any} app
 * @param {UIHooks} hooks
 * @returns {{ bindUI: () => void }}
 */
export function createUI(app, hooks) {
  const {
    afterTitleCommitted, goHome, showEditor, createNewFile, setDocTitle,
    requestRename, scheduleAutoSave, showPageColor, library, inspector
  } = hooks;

  const bindUI = () => {
    /** @type {HTMLElement} */ (document.getElementById('btnGoHome')).addEventListener('click', () => afterTitleCommitted(() => goHome()));

    // Rename project in-place on disk (reverts on collision/invalid name)
    const docNameEl = document.getElementById('docName');
    if (docNameEl) {
      app._lastSavedDocName = docNameEl.textContent?.trim() || 'Barley';
      docNameEl.addEventListener('focus', () => { app._renamingDoc = true; });
      docNameEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          docNameEl.blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          docNameEl.textContent = app._lastSavedDocName || '';
          docNameEl.blur();
        }
      });
      docNameEl.addEventListener('blur', () => {
        if (!app._renamingDoc) return;
        app._renamingDoc = false;
        const next = (docNameEl.textContent || '').replace(/\s+/g, ' ').trim();
        // Reject blank, ".", "..", or dot-only names locally before sending to native (allow legacy "/" which native maps to "-")
        if (!next || /^\.+$/.test(next)) {
          setDocTitle(app._lastSavedDocName || '');
          if (next) app.showToast(`Invalid project name "${next}"`);
          return;
        }
        setDocTitle(next);
        requestRename(next);
      });
    }

    // Focus Mode (Collapse / Restore Sidebars)
    const toggleFocus = () => {
      const ed = /** @type {HTMLElement} */ (document.getElementById('paperEditor'));
      const isFocus = ed.classList.toggle('focus-mode');
      /** @type {HTMLElement} */ (document.getElementById('btnRestorePanels')).classList.toggle('hidden', !isFocus);
      /** @type {WebkitWindow} */ (window).webkit?.messageHandlers?.paperNative?.postMessage({ type: 'panelsChanged', hidden: isFocus });
      setTimeout(() => app.tools.renderOverlay(), 190);
    };
    /** @type {HTMLElement} */ (document.getElementById('btnCollapsePanels')).addEventListener('click', toggleFocus);
    /** @type {HTMLElement} */ (document.getElementById('btnRestorePanels')).addEventListener('click', toggleFocus);

    // Pages Switcher (Page 1 <-> Shader Kit gallery + Add Blank Page)
    /** @type {HTMLElement} */ (document.getElementById('pagesList')).addEventListener('click', (e) => {
      const row = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('.page-row[data-page]'));
      if (row) app.switchPage(row.dataset.page);
    });
    /** @type {HTMLElement} */ (document.getElementById('btnAddPage')).addEventListener('click', () => {
      const doc = app.document;
      const number = /** @type {Array<{ divider?: boolean }>} */ (doc.pages).filter((p) => !p.divider).length + 1;
      let n = number;
      while (n === 2 || doc.getPage(`page${n}`)) n += 1; // An unopened page2 is the Shader Kit
      doc.createPage({ id: `page${n}`, title: `Page ${number}` });
      app.pagesChanged();
      app.switchPage(`page${n}`);
    });

    // Editable Page Background Color (Unselected State)
    /** @param {string} hexStr */
    const setPageCanvasColor = (hexStr) => {
      const clean = parseHex(hexStr);
      if (clean?.length === 7) {
        // Picking the theme's own color goes back to following the theme
        if (clean === `#${THEME_PAGE_HEX.light}`) delete app.pageColors[app.activePage];
        else app.pageColors[app.activePage] = clean;
        scheduleAutoSave();
      }
      showPageColor();
    };
    /** @type {HTMLElement} */ (document.getElementById('inpPageBgColor')).addEventListener('input', (e) => {
      if (e.target instanceof HTMLInputElement) setPageCanvasColor(e.target.value);
    });
    /** @type {HTMLElement} */ (document.getElementById('inpPageBgHex')).addEventListener('change', (e) => {
      if (e.target instanceof HTMLInputElement) setPageCanvasColor(e.target.value);
    });

    // Left Tabs
    /** @type {HTMLElement} */ (document.getElementById('leftTabs')).addEventListener('click', (e) => {
      const b = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('button[data-ltab]'));
      if (b) app.setLeftTab(b.dataset.ltab);
    });

    // Components Insert
    /** @type {HTMLElement} */ (document.getElementById('compList')).addEventListener('click', (e) => {
      const target = /** @type {Element} */ (e.target);
      const b = /** @type {HTMLElement | null} */ (target.closest('[data-insert-comp]'));
      if (b) app.scene.insertComponent(b.dataset.insertComp);
      const own = /** @type {HTMLElement | null} */ (target.closest('[data-insert-user-comp]'));
      if (own) library.insertInstance(own.dataset.insertUserComp);
    });
    /** @type {HTMLElement} */ (document.getElementById('btnCreateComponent')).addEventListener('click', () => library.createComponent());
    /** @type {HTMLElement} */ (document.getElementById('btnResetOverrides')).addEventListener('click', () => {
      inspector.redrawSelected((/** @type {Element} */ instance) => app.agent.resetInstance(instance));
      app.showToast('Overrides reset');
    });
    /** @type {HTMLElement} */ (document.getElementById('instanceProps')).addEventListener('change', (e) => {
      if (!(e.target instanceof HTMLInputElement)) return;
      const target = e.target;
      const { instProp } = target.dataset;
      if (!instProp) return;
      const v = target.type === 'checkbox' ? target.checked : target.type === 'number' ? Number(target.value) || 0 : target.value;
      inspector.redrawSelected((/** @type {Element} */ instance) => app.agent.setProps(instance, { [instProp]: v }));
    });

    // Vertical Tool Rail
    /** @type {HTMLElement} */ (document.getElementById('toolRail')).addEventListener('click', (e) => {
      const b = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-tool]'));
      if (b) app.tools.setTool(b.dataset.tool);
    });
    /** @type {HTMLElement} */ (document.getElementById('btnRailCode')).addEventListener('click', () => {
      /** @type {HTMLElement} */ (document.getElementById('codeDrawer')).classList.toggle('hidden');
      app.renderCodeDrawer();
      app.syncNativeExclusions();
    });

    // Native Photo Picker (iPadOS PHPickerViewController) + Web File Input Fallback
    /** @type {HTMLElement} */ (document.getElementById('btnRailImage')).addEventListener('click', () => {
      if (app.isNativeHost) {
        /** @type {WebkitWindow} */ (window).webkit?.messageHandlers?.paperNative?.postMessage({ type: 'pickPhoto' });
      } else {
        /** @type {HTMLElement} */ (document.getElementById('webPhotoInput')).click();
      }
    });
    /** @type {HTMLElement} */ (document.getElementById('webPhotoInput')).addEventListener('change', (e) => {
      if (!(e.target instanceof HTMLInputElement)) return;
      const target = e.target;
      const file = target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') app.scene.insertImageDataURL(reader.result);
      };
      reader.readAsDataURL(file);
      target.value = '';
    });

    // Paste HTML / SVG / Text from iPadOS UIPasteboard or Browser Clipboard
    /** @type {HTMLElement} */ (document.getElementById('btnRailPaste')).addEventListener('click', async () => {
      if (app.isNativeHost) {
        /** @type {WebkitWindow} */ (window).webkit?.messageHandlers?.paperNative?.postMessage({ type: 'pasteClipboard' });
      } else {
        try {
          const txt = await navigator.clipboard.readText();
          if (txt) app.scene.pasteClipboardText(txt);
        } catch (err) {
          app.showToast(`Could not paste from clipboard: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    });

    // Universal Single-Protocol MCP Connect Card (1 URL -> Claude Code, T3 Code, Codex, OpenCode, Pi, Cursor, Any MCP)
    const toggleMcpCard = () => {
      /** @type {HTMLElement} */ (document.getElementById('mcpCalloutCard')).classList.toggle('hidden');
      renderMcpSnippet(app);
      app.syncNativeExclusions();
    };
    /** @type {HTMLElement} */ (document.getElementById('btnOpenMcpModal')).addEventListener('click', toggleMcpCard);
    /** @type {HTMLElement} */ (document.getElementById('btnInspConnectAgent')).addEventListener('click', toggleMcpCard);
    /** @type {HTMLElement} */ (document.getElementById('btnHomeMcp')).addEventListener('click', () => {
      // Without an open project (it was deleted or couldn't be read) nothing drawn here, by hand or by an agent, would be saved
      if (app._allowAutoSave && !app._lastSavedDocName) createNewFile();
      showEditor();
      /** @type {HTMLElement} */ (document.getElementById('mcpCalloutCard')).classList.remove('hidden');
      renderMcpSnippet(app);
      app.syncNativeExclusions();
    });
    /** @type {HTMLElement} */ (document.getElementById('btnDismissMcp')).addEventListener('click', () => {
      /** @type {HTMLElement} */ (document.getElementById('mcpCalloutCard')).classList.add('hidden');
      app.syncNativeExclusions();
    });
    /** @type {HTMLElement} */ (document.getElementById('btnCopyMcpUrl')).addEventListener('click', () => {
      const url = app.mcpEndpointUrl || 'http://127.0.0.1:4318/mcp';
      navigator.clipboard?.writeText(url);
      /** @type {HTMLElement} */ (document.getElementById('btnCopyMcpUrl')).textContent = 'Copied!';
      app.showToast(`Copied universal MCP URL: ${url}`);
      setTimeout(() => { /** @type {HTMLElement} */ (document.getElementById('btnCopyMcpUrl')).textContent = 'Copy URL'; }, 1200);
    });
    document.getElementById('btnCopyMcpJson')?.addEventListener('click', () => {
      const url = app.mcpEndpointUrl || 'http://127.0.0.1:4318/mcp';
      const tok = app.mcpSessionToken || 'paper_local';
      const jsonCfg = JSON.stringify({
        mcpServers: {
          'paper-ipad': {
            type: 'http',
            url,
            headers: { Authorization: `Bearer ${tok}` }
          }
        }
      }, null, 2);
      navigator.clipboard?.writeText(jsonCfg);
      /** @type {HTMLElement} */ (document.getElementById('btnCopyMcpJson')).textContent = 'Copied!';
      app.showToast('Copied MCP JSON config with session token');
      setTimeout(() => { /** @type {HTMLElement} */ (document.getElementById('btnCopyMcpJson')).textContent = 'Copy Config'; }, 1200);
    });

    // Left Thumb Modifier Rail
    /** @type {HTMLElement} */ (document.getElementById('thumbRail')).addEventListener('click', (e) => {
      const modBtn = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-mod]'));
      if (modBtn) {
        const m = modBtn.dataset.mod;
        if (!m) return;
        if (m === 'alt') {
          const dup = app.scene.duplicateSelected();
          if (dup) app.tools.emitAudio('commit');
          return;
        }
        app.tools.modifiers[m] = !app.tools.modifiers[m];
        modBtn.classList.toggle('active', app.tools.modifiers[m]);
        if (m === 'agent' && app.tools.modifiers[m]) app.tools.setTool('agent');
      }
    });
    /** @type {HTMLElement} */ (document.getElementById('btnUndo')).addEventListener('click', () => app.scene.undo());
    /** @type {HTMLElement} */ (document.getElementById('btnRedo')).addEventListener('click', () => app.scene.redo());
    /** @type {HTMLElement} */ (document.getElementById('btnRailRadial')).addEventListener('click', () => app.tools.toggleRadial());

    // Tactile Feedback & Pencil Sensor Popover (default: authentic Apple iOS 1157 picker-wheel micro-tick!)
    const fbPop = /** @type {HTMLElement} */ (document.getElementById('feedbackPopover'));
    let soundProfile = 'system';

    /** @param {string | null} [previewKind] */
    const pushAudioSettings = (previewKind = null) => {
      /** @type {WebkitWindow} */ (window).webkit?.messageHandlers?.paperNative?.postMessage({
        type: 'audioSettings',
        enabled: soundProfile !== 'off',
        profile: soundProfile,
        previewKind
      });
    };
    /** @type {HTMLElement} */ (document.getElementById('btnTelemetry')).addEventListener('click', (e) => {
      e.stopPropagation();
      fbPop.classList.toggle('hidden');
      app.syncNativeExclusions();
    });
    /** @type {HTMLElement} */ (document.getElementById('btnCloseFeedback')).addEventListener('click', () => {
      fbPop.classList.add('hidden');
      app.syncNativeExclusions();
    });
    document.getElementById('soundProfileSeg')?.addEventListener('click', (e) => {
      const b = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-sprof]'));
      if (!b) return;
      const sprof = b.dataset.sprof;
      if (!sprof) return;
      soundProfile = sprof;
      document.querySelectorAll('#soundProfileSeg button').forEach((x) => x.classList.toggle('active', x === b));
      pushAudioSettings(soundProfile === 'system' ? 'snap' : null);
    });

    // Delegated Layer Stack / Force-to-Drill Modal Interactions (instant on first Pencil OR finger tap!)
    const drillPopEl = document.getElementById('drillPopover');
    const drillBackdropEl = document.getElementById('drillBackdrop');
    /** @param {HTMLElement} row */
    const selectDrillRow = (row) => {
      const idx = Number(row.dataset.didx);
      const target = app.tools.drillState.stack?.[idx];
      if (target && target.isConnected) {
        app.scene.select(target);
        app.tools.emitAudio('commit');
        app.showToast(`Selected ${target.dataset.label || target.tagName.toLowerCase()}`);
      }
      app.tools.closeDrillModal();
      app.syncNativeExclusions();
    };
    drillPopEl?.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      const row = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('.drill-row[data-didx]'));
      if (row) {
        e.preventDefault();
        selectDrillRow(row);
      }
    });
    drillBackdropEl?.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      app.tools.closeDrillModal();
      app.syncNativeExclusions();
    });

    // Desktop mouse-only hover tooltips (on iPadOS native UIHoverGestureRecognizer handles tooltips)
    document.addEventListener('pointerover', (e) => {
      if (app.isNativeHost || e.pointerType !== 'mouse') return;
      const target = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest?.('[data-tip]'));
      if (!target) return;
      const tip = /** @type {HTMLElement} */ (document.getElementById('pencilTooltip'));
      const r = target.getBoundingClientRect();
      tip.textContent = target.dataset.tip ?? '';
      const placeRight = r.left < window.innerWidth - 240;
      tip.style.left = placeRight ? `${Math.round(r.right + 10)}px` : `${Math.round(Math.max(12, r.left - (tip.offsetWidth || 120) - 10))}px`;
      tip.style.top = `${Math.round(r.top + r.height / 2)}px`;
      tip.classList.add('visible');
    });
    document.addEventListener('pointerout', (e) => {
      if (app.isNativeHost || e.pointerType !== 'mouse') return;
      if (/** @type {Element} */ (e.target).closest?.('[data-tip]')) {
        document.getElementById('pencilTooltip')?.classList.remove('visible');
      }
    });

    // Radial Palette Modal Interactions (instant Pencil/finger tap + customizable 6 slots!)
    const radialPalEl = document.getElementById('radialPalette');
    const radialBackdropEl = document.getElementById('radialBackdrop');
    radialPalEl?.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      const item = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('.radial-item[data-rtool]'));
      if (item) {
        e.preventDefault();
        app.tools.executeRadialAction(item.dataset.rtool);
        return;
      }
      if (/** @type {Element} */ (e.target).closest('#btnEditRadial')) {
        e.preventDefault();
        app.tools.openRadialEditor();
        app.syncNativeExclusions();
        return;
      }
      // Tapping anywhere inside a wedge slice (even outside the label text!) activates that slice cleanly
      const r = radialPalEl.getBoundingClientRect();
      const dx = e.clientX - (r.left + r.width / 2);
      const dy = e.clientY - (r.top + r.height / 2);
      const dist = Math.hypot(dx, dy);
      if (dist >= 32 && dist <= 106) {
        e.preventDefault();
        const n = app.tools.radialSlots.length;
        const deg = ((Math.atan2(dy, dx) * 180 / Math.PI) + 90 + 360) % 360;
        const idx = Math.floor(((deg + 180 / n) % 360) / (360 / n)) % n;
        const actionId = app.tools.radialSlots[idx];
        if (actionId) app.tools.executeRadialAction(actionId);
      }
    });
    radialBackdropEl?.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      app.tools.hideRadial();
    });
    document.getElementById('radialSlotList')?.addEventListener('change', (e) => {
      const sel = /** @type {HTMLSelectElement | null} */ (/** @type {Element} */ (e.target).closest('select[data-slot-idx]'));
      if (!sel) return;
      const idx = Number(sel.dataset.slotIdx);
      const next = [...app.tools.radialSlots];
      next[idx] = sel.value;
      app.tools.saveRadialSlots(next);
    });
    document.getElementById('btnResetRadialSlots')?.addEventListener('click', () => {
      app.tools.resetRadialSlots();
      app.showToast('Radial wheel reset to defaults');
    });
    document.getElementById('btnDoneRadialEditor')?.addEventListener('click', () => {
      app.tools.hideRadial();
      app.showToast('Saved Radial Wheel slots');
    });
    document.getElementById('btnCloseRadialEditor')?.addEventListener('click', () => {
      app.tools.hideRadial();
    });

    // Circle-to-Prompt Send
    const sendPrompt = () => app.tools.runAgentPrompt(/** @type {HTMLInputElement} */ (document.getElementById('agentPromptInput')).value);
    /** @type {HTMLElement} */ (document.getElementById('btnAgentSend')).addEventListener('click', sendPrompt);
    /** @type {HTMLElement} */ (document.getElementById('agentPromptInput')).addEventListener('keydown', (e) => {
      if (e.key === 'Enter') sendPrompt();
      if (e.key === 'Escape') {
        /** @type {HTMLElement} */ (document.getElementById('agentPromptBar')).classList.add('hidden');
        app.syncNativeExclusions();
      }
    });
    /** @type {HTMLElement} */ (document.getElementById('btnCloseTrace')).addEventListener('click', () => {
      /** @type {HTMLElement} */ (document.getElementById('mcpTraceCard')).classList.add('hidden');
      app.syncNativeExclusions();
    });

    // Code Drawer
    /** @type {HTMLElement} */ (document.getElementById('codeTabs')).addEventListener('click', (e) => {
      const b = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-ctab]'));
      if (!b) return;
      app.codeTab = b.dataset.ctab;
      document.querySelectorAll('#codeTabs .code-tab').forEach((t) => t.classList.toggle('active', t === b));
      app.renderCodeDrawer();
    });
    /** @type {HTMLElement} */ (document.getElementById('btnCloseCode')).addEventListener('click', () => {
      /** @type {HTMLElement} */ (document.getElementById('codeDrawer')).classList.add('hidden');
      app.syncNativeExclusions();
    });
    /** @type {HTMLElement} */ (document.getElementById('btnCopyCode')).addEventListener('click', () => {
      navigator.clipboard?.writeText(/** @type {HTMLElement} */ (document.getElementById('codeOutput')).textContent);
      /** @type {HTMLElement} */ (document.getElementById('btnCopyCode')).textContent = 'Copied';
      setTimeout(() => { /** @type {HTMLElement} */ (document.getElementById('btnCopyCode')).textContent = 'Copy'; }, 1000);
    });
  };

  return { bindUI };
}
