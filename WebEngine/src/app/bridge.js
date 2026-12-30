/**
 * Native Swift + Metal bridge contract (`window.__paperBridge`): project lifecycle replies,
 * camera/pointer telemetry, MCP writes and MCP inspection queries.
 * Public API: createBridge(app, hooks) -> { exposeNativeBridge }.
 * hooks: { receiveHomeResources, showHome, settleRename, finishOpening, seedProject,
 *          focusShader, saveCurrentProjectNow, applyPendingDeepLink, openFailed,
 *          isEditorVisible, flushPendingSave }.
 */
import { nodeSelector } from '../components.js';
import { applyStyles, invalidStyles } from '../scene.js';
import { getServerConfig, validateToolCall } from '../mcp-registry.js';
import { SHADER_TYPES } from '../shaders/gl-engine.js';
import { renderMcpSnippet } from './shared.js';

/** @typedef {import('../scene.js').PaperScene} PaperScene */

/**
 * @param {Element} el
 * @returns {DOMStringMap}
 */
const datasetOf = (el) => (el instanceof HTMLElement || el instanceof SVGElement ? el.dataset : {});
/** @typedef {import('../tools.js').PencilTools} PencilTools */
/** @typedef {import('../mcp-adapter.js').McpAdapter} McpAdapter */

/**
 * @typedef {Object} OpeningProject
 * @property {string} name
 * @property {string | null} templateKey
 * @property {string | null} shaderId
 * @property {ReturnType<typeof setTimeout>} timer
 */

/**
 * @typedef {Object} BridgeApp
 * @property {number} nativeHz
 * @property {string} mcpSessionToken
 * @property {string} mcpEndpointUrl
 * @property {HTMLElement} stageEl
 * @property {HTMLElement} worldEl
 * @property {{ tx: number, ty: number, scale: number }} camera
 * @property {string} activePage
 * @property {boolean} _allowAutoSave
 * @property {PaperScene} scene
 * @property {PencilTools} tools
 * @property {McpAdapter} agent
 * @property {() => void} [ _cancelPendingDrags]
 * @property {(listJSON: string) => void} renderSavedProjectsList
 * @property {() => void} applyCamera
 * @property {(stateJSON: string, diskName?: string | null) => boolean} restoreProjectState
 * @property {(message: string) => void} showToast
 * @property {() => string | null} agentEditBlocker
 * @property {(lines: string[]) => void} showAgentTrace
 * @property {(...args: any[]) => unknown} openDeepLink
 */

/**
 * @typedef {Object} BridgeHooks
 * @property {(json: string | Record<string, unknown>) => void} receiveHomeResources
 * @property {() => void} showHome
 * @property {(name: string, err?: string | null) => void} settleRename
 * @property {() => OpeningProject | null} finishOpening
 * @property {(name: string, templateKey?: string | null, shaderId?: string | null) => void} seedProject
 * @property {(shaderId?: string | null) => void} focusShader
 * @property {(opts?: { withThumbnail?: boolean }) => unknown} saveCurrentProjectNow
 * @property {() => void} applyPendingDeepLink
 * @property {(message: string) => void} openFailed
 * @property {() => boolean} isEditorVisible
 * @property {() => void} flushPendingSave
 */

/**
 * @param {BridgeApp} app
 * @param {BridgeHooks} hooks
 */
export function createBridge(app, hooks) {
  const {
    receiveHomeResources, showHome, settleRename, finishOpening, seedProject,
    focusShader, saveCurrentProjectNow, applyPendingDeepLink, openFailed,
    isEditorVisible, flushPendingSave
  } = hooks;

  /** Native Swift + Metal 120Hz Bridge Contract */
  const exposeNativeBridge = () => {
    /** @type {Window & { __paperBridge?: Record<string, (...args: any[]) => unknown> }} */ (window).__paperBridge = {
      setNativeMetrics: (hz, mcpUrl, mcpToken, mcpLive = true) => {
        app.nativeHz = hz;
        const hudHz = document.getElementById('hudHz');
        if (hudHz) hudHz.textContent = `${Math.round(hz)}Hz`;
        if (mcpToken) app.mcpSessionToken = mcpToken;
        if (mcpUrl) {
          app.mcpEndpointUrl = mcpUrl;
          renderMcpSnippet(app);
          const footLabel = document.getElementById('mcpFootLabel');
          if (footLabel) footLabel.textContent = mcpLive ? 'MCP live' : 'MCP offline';
        }
      },
      receiveProjectsList: (listJSON) => app.renderSavedProjectsList(listJSON),
      homeResourcesList: (json) => receiveHomeResources(json),
      enterProjectsHome: (listJSON) => {
        showHome();
        if (listJSON) app.renderSavedProjectsList(listJSON);
      },
      finishCapture: () => {
        app.stageEl.classList.remove('capturing-thumb');
      },
      renameSucceeded: (newName) => settleRename(newName),
      renameFailed: (oldName, err) => settleRename(oldName, err || 'Rename failed'),
      openNewProject: (name) => {
        const opening = finishOpening();
        app._allowAutoSave = true;
        seedProject(name, opening?.templateKey, opening?.shaderId);
        focusShader(opening?.shaderId);
        saveCurrentProjectNow();
        applyPendingDeepLink();
      },
      openProjectFailed: (message) => openFailed(message),
      camera: (tx, ty, scale) => {
        app.camera.tx = tx; app.camera.ty = ty; app.camera.scale = scale;
        app.applyCamera();
      },
      panZoom: (dx, dy, scaleFactor, clientX, clientY) => {
        const sr = app.stageEl.getBoundingClientRect();
        const cx = clientX - sr.left;
        const cy = clientY - sr.top;
        const nextScale = Math.min(3.5, Math.max(0.25, app.camera.scale * scaleFactor));
        if (scaleFactor !== 1.0) {
          app.camera.tx = cx - (cx - app.camera.tx) * (nextScale / app.camera.scale);
          app.camera.ty = cy - (cy - app.camera.ty) * (nextScale / app.camera.scale);
          app.camera.scale = nextScale;
        }
        app.camera.tx += dx;
        app.camera.ty += dy;
        app.applyCamera();
      },
      hover: (x, y, z, altDeg, azDeg, phase) => app.tools.handleHover(x, y, z, altDeg, azDeg, phase),
      forceDrill: (x, y, normForce, phase) => {
        if (phase === 'began' || phase === 'moved') {
          app._cancelPendingDrags?.();
          const sensorEl = document.getElementById('pencilSensorLive');
          if (sensorEl) sensorEl.textContent = `force ${Math.round(normForce * 100)}% · drilling layers`;
        }
        app.tools.handleForceDrill(x, y, normForce, phase, false);
      },
      forceTelemetry: (normForce, rawForce) => {
        const sensorEl = document.getElementById('pencilSensorLive');
        if (sensorEl) sensorEl.textContent = `force ${Math.round(normForce * 100)}% (${rawForce.toFixed(2)}) · press ≥28% to drill`;
      },
      doubleTap: (x, y) => app.tools.toggleRadial(x, y),
      commitStroke: (flatCoords, tool) => app.tools.commitNativeStroke(flatCoords, tool),
      // The iPad's tap gestures also fire on Projects Home, where the canvas is out of sight
      undo: () => isEditorVisible() && app.scene.undo(),
      redo: () => isEditorVisible() && app.scene.redo(),
      restoreProject: (stateJSON, diskName) => {
        const opening = finishOpening();
        flushPendingSave();
        if (!app.restoreProjectState(stateJSON, diskName)) {
          openFailed(`Could not read "${diskName || 'project'}". Its files were left unchanged`);
          return;
        }
        app._allowAutoSave = true;
        focusShader(opening?.shaderId);
        applyPendingDeepLink();
      },
      enableAutoSave: () => { app._allowAutoSave = true; },
      insertImage: (dataURL) => {
        app.scene.insertImageDataURL(dataURL);
        app.showToast('Photo imported onto canvas');
      },
      pasteContent: (rawText) => {
        app.scene.pasteClipboardText(rawText);
        app.showToast('Pasted from clipboard onto canvas');
      },
      showToast: (msg) => app.showToast(msg),
      // Agent writes return true, false (node not found), or a string explaining why nothing was changed
      mcpUpsertHtml: (id, name, html) => {
        const blocked = app.agentEditBlocker();
        if (blocked) return blocked;
        const t0 = performance.now();
        app.scene.upsertHtmlArtboard(id, name, html);
        const ms = (performance.now() - t0).toFixed(1);
        app.showAgentTrace([`✓ mcp.write_html("${name}") · ${ms}ms`, `✓ sanitized DOM live`]);
        return true;
      },
      mcpUpdateStyles: (nodeId, styles) => {
        const blocked = app.agentEditBlocker();
        if (blocked) return blocked;
        if (!nodeId || !styles) return false;
        const el = app.worldEl.querySelector(nodeSelector(nodeId));
        if (!el) return false;
        if (!Object.keys(styles).length) return 'Nothing was changed. No styles were given.';
        const invalid = invalidStyles(styles);
        if (invalid.length) return `Nothing was changed. Not valid CSS here: ${invalid.join('; ')}`;
        app.scene.snapshot();
        applyStyles(el, styles);
        app.scene.select(el);
        app.showAgentTrace([`✓ mcp.update_styles("${datasetOf(el).label || nodeId}")`, `✓ keys: ${Object.keys(styles).join(', ')}`]);
        return true;
      },
      mcpApplyShader: (nodeId, shader, angle = 132, tilt = 58) => {
        const blocked = app.agentEditBlocker();
        if (blocked) return blocked;
        if (!nodeId) return false;
        const el = app.worldEl.querySelector(nodeSelector(nodeId));
        if (!el) return false;
        if (shader !== 'none' && !SHADER_TYPES.includes(shader)) {
          return `Nothing was changed. Unknown shader "${shader}". Use one of: ${SHADER_TYPES.join(', ')}, none`;
        }
        app.scene.applyShaderToNode(el, shader, angle, tilt);
        app.scene.select(el);
        app.showAgentTrace([`✓ mcp.apply_shader("${shader}", { angle: ${Math.round(angle)} })`, `✓ WebGL2 live on iPad Pro`]);
        return true;
      },
      mcpGetServerConfig: () => getServerConfig(),
      mcpValidateTool: (name, argsJSON) => {
        let args = argsJSON ?? {};
        if (typeof args === 'string') {
          try { args = args.trim() ? JSON.parse(args) : {}; } catch { return 'Arguments are not valid JSON.'; }
        }
        if (!args || typeof args !== 'object' || Array.isArray(args)) return 'Arguments must be a JSON object.';
        try {
          return validateToolCall(String(name), args);
        } catch (err) {
          const message = err && typeof err === 'object' && 'message' in err
            ? /** @type {{ message?: unknown }} */ (err).message
            : null;
          return message ? String(message) : String(err);
        }
      },
      /** `argsJSON` is a JSON string or an object. Returns an MCP result, or a Promise of one when an image has to be drawn. */
      mcpCallTool: (sessionId, name, argsJSON) => app.agent.callTool(sessionId, name, argsJSON),
      openDeepLink: (...args) => app.openDeepLink(...args),
      mcpRemoveSession: (sessionId) => {
        app.agent.removeSession(sessionId);
        return true;
      },
      /** Where a layer is on screen, and in `world` on the canvas. Null when it isn't on the page being shown. */
      mcpGetNodeRect: (nodeId) => {
        const el = app.worldEl.querySelector(nodeSelector(nodeId));
        if (!el) return null;
        const r = el.getBoundingClientRect();
        const base = app.worldEl.getBoundingClientRect();
        const { scale } = app.camera;
        return {
          x: r.left, y: r.top, width: r.width, height: r.height, left: r.left, top: r.top, w: r.width, h: r.height,
          world: { x: (r.left - base.left) / scale, y: (r.top - base.top) / scale, width: r.width / scale, height: r.height / scale }
        };
      },
      mcpGetTree: () => {
        const nodes = app.scene.getNodeTree().map((n) => {
          const r = n.el.getBoundingClientRect();
          return {
            nodeId: n.id,
            label: n.label,
            depth: n.depth,
            tag: n.el.tagName.toLowerCase(),
            isArtboard: n.isArtboard,
            isComponent: n.isComponent,
            shader: datasetOf(n.el).shader || null,
            width: Math.round(r.width / app.camera.scale),
            height: Math.round(r.height / app.camera.scale)
          };
        });
        return JSON.stringify({ ok: true, page: app.activePage, count: nodes.length, nodes });
      },
      mcpGetSelection: () => {
        const sel = app.scene.selectedEl;
        const hv = app.tools.hoverState;
        /** @param {HTMLElement | null} el */
        const describe = (el) => {
          if (!el || !el.isConnected) return null;
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          return {
            nodeId: el.dataset.nodeId || null,
            label: el.dataset.label || el.tagName.toLowerCase(),
            tag: el.tagName.toLowerCase(),
            text: (el.children.length === 0 ? el.textContent?.trim()?.slice(0, 140) : null) || null,
            width: Math.round(r.width / app.camera.scale),
            height: Math.round(r.height / app.camera.scale),
            shader: el.dataset.shader || null,
            computedStyles: {
              display: cs.display,
              flexDirection: cs.flexDirection,
              gap: cs.gap,
              padding: cs.padding,
              backgroundColor: cs.backgroundColor,
              color: cs.color,
              borderRadius: cs.borderRadius,
              fontSize: cs.fontSize
            }
          };
        };
        return JSON.stringify({
          ok: true,
          page: app.activePage,
          activeTool: app.tools.activeTool,
          selected: describe(sel),
          pencilHover: {
            active: Boolean(hv?.active),
            zMm: app.tools.displayMm,
            tiltDeg: Math.round(hv?.alt || 0),
            azimuthDeg: Math.round((((hv?.az || 0) % 360) + 360) % 360),
            hoveredNodeId: hv?.target?.dataset?.nodeId || null,
            hoveredLabel: hv?.target?.dataset?.label || null
          }
        });
      }
    };
  };

  return { exposeNativeBridge };
}
