/**
 * Paper for iPad: the 49 tools of Paper Desktop 0.5.20's MCP server, plus 5 older paper_* aliases.
 *
 * The contract is split into focused modules:
 * - `mcp/schemas.js`            tool names, descriptions, schemas and instructions
 * - `mcp/validate.js`           JSON Schema subset validation
 * - `mcp/results.js`            MCP result formatting and adapter hook helpers
 * - `mcp/markup-layers.js`      DOM-free page markup model + rich-text sanitizer
 * - `mcp/component-source.js`   component module serialization helpers
 *
 * This file owns the dispatcher: it resolves the current PaperDocument, routes each tool to an adapter hook or the
 * DOM-free fallback, enforces per-session working nodes, and restores page markup when a call fails midway.
 * Schemas match Paper Desktop's, with two intentional differences: `fileId` may be left out (defaults to the open file;
 * only `open_file` needs it), and `move_resources` accepts `parentId: null` for the top level.
 */

import { PaperDocument } from './document.js';
import { getGuide, GUIDE_TOPICS } from './guides.js';
import { jsxToSafeHtml, parseJsxToAst, parseJsxComponentModule, SHADER_IDS, SHADER_TAGS } from './jsx-parser.js';
import { CANONICAL_TOOLS, LEGACY_TOOLS, ALL_TOOLS, TOOL_BY_NAME, LEGACY_NAMES, MCP_INSTRUCTIONS, getServerConfig } from './mcp/schemas.js';
import { validateArgs, validateToolCall, isPlainObject, has } from './mcp/validate.js';
import { okResult, errorResult, formatHookOutput, imageResult, getFailure, mutationFailure, nonEmptyString, getHook, invokeHook, pageSummary, uniqueIds, wildcardMatch } from './mcp/results.js';
import { plainText, nodeIdOf, isBoard, layersOf, cleanStyles, MarkupLayers } from './mcp/markup-layers.js';
import { componentModule, isModuleSource, componentInfo } from './mcp/component-source.js';

/** @typedef {import('./mcp/types.js').McpToolName} McpToolName */
/** @typedef {import('./mcp/types.js').McpToolResult} McpToolResult */
/** @typedef {import('./mcp/types.js').McpDispatcher} McpDispatcher */
/** @typedef {import('./document/pages.js').Page} Page */
/** @typedef {import('./document/components.js').ComponentRecord} ComponentRecord */
/** @typedef {{ workingNodes: Set<string>, nodes: Map<string, Record<string, any>> }} SessionState */

export { MCP_INSTRUCTIONS, CANONICAL_TOOLS, LEGACY_TOOLS, getServerConfig, validateArgs, validateToolCall };

/** @type {Record<string, string[]>} */
const RESOURCE_HOOKS = {
  list_resources: ['listResources'],
  open_file: ['openFile'],
  create_file: ['createFile'],
  create_folder: ['createFolder'],
  rename_resource: ['renameResource'],
  move_resources: ['moveResources'],
  archive_resources: ['archiveResources'],
  unarchive_resources: ['unarchiveResources']
};


/**
 * @param {Record<string, any>} [adapter]
 * @returns {McpDispatcher}
 */
export function createMcpDispatcher(adapter = {}) {
  /** @type {Map<string, SessionState>} */
  const sessions = new Map();
  /** @type {PaperDocument | null} */
  let fallbackDoc = null;

  /**
   * @param {string | null | undefined} sessionId
   * @returns {SessionState}
   */
  function sessionState(sessionId) {
    const key = sessionId == null ? 'default' : String(sessionId);
    let state = sessions.get(key);
    if (!state) {
      state = { workingNodes: new Set(), nodes: new Map() };
      sessions.set(key, state);
    }
    return state;
  }

  /**
   * @param {string | null | undefined} sessionId
   * @returns {PaperDocument}
   */
  function resolveDocument(sessionId) {
    if (adapter) {
      if (typeof adapter.getDocument === 'function') {
        const doc = adapter.getDocument(sessionId);
        if (doc && typeof doc.getPage === 'function') return /** @type {PaperDocument} */ (doc);
      }
      if (adapter.document && typeof adapter.document.getPage === 'function') return /** @type {PaperDocument} */ (adapter.document);
      if (adapter.doc && typeof adapter.doc.getPage === 'function') return /** @type {PaperDocument} */ (adapter.doc);
      if (typeof adapter.getPage === 'function' && typeof adapter.getTokens === 'function') return /** @type {PaperDocument} */ (adapter);
      if (typeof adapter.getPage === 'function' && Array.isArray(adapter.pages)) return /** @type {PaperDocument} */ (adapter);
    }
    if (!fallbackDoc) fallbackDoc = new PaperDocument();
    return fallbackDoc;
  }

  /**
   * An id for an artboard that neither this session nor the document has yet
   * @param {SessionState} state
   * @param {PaperDocument} doc
   * @returns {string}
   */
  function nextLocalId(state, doc) {
    const used = new MarkupLayers(doc).ids();
    let n = 1;
    while (used.has(`mcp-${n}`) || state.nodes.has(`mcp-${n}`)) n += 1;
    return `mcp-${n}`;
  }

  /** @param {import('./document/tokens.js').TokenRecord} token @returns {Record<string, any>} */
  function paperTokenSummary(token) {
    return {
      name: token.name,
      type: token.type,
      value: token.value,
      ...(token.description ? { description: token.description } : {})
    };
  }

  /** @param {PaperDocument} doc @returns {Array<Record<string, any>>} */
  function paperPages(doc) {
    return (doc.pages || []).map((page) => (
      page.divider
        ? { type: 'divider', id: page.id }
        : {
            type: 'page', id: page.id, name: page.title, icon: page.icon ?? null,
            isActive: page.id === doc.activePageId, title: page.title, divider: false
          }
    ));
  }

  /**
   * @param {PaperDocument} doc
   * @param {SessionState} state
   * @param {string | null | undefined} [pageId]
   * @returns {Record<string, any>}
   */
  function buildBasicInfo(doc, state, pageId = null) {
    const page = doc.getPage(pageId);
    const active = pageId && page && !page.divider ? pageId : doc.activePageId;
    const activePage = doc.getPage(active);
    const components = doc.listComponents ? doc.listComponents() : [];
    const tokenItems = (doc.tokens || []).map(paperTokenSummary);
    const url = `paper://open/${encodeURIComponent(doc.name || 'Untitled')}?page=${encodeURIComponent(active || 'page1')}`;
    /** @type {Record<string, any>} */
    const info = {
      ok: true,
      app: 'Paper for iPad',
      name: doc.name,
      fileName: doc.name,
      theme: doc.theme,
      activePage: doc.activePageId,
      activePageId: doc.activePageId,
      pageId: active,
      pageName: activePage ? activePage.title : null,
      rootNodeId: active,
      url,
      pages: paperPages(doc),
      tokens: { items: tokenItems },
      tokensCount: tokenItems.length,
      counts: {
        pages: (doc.pages || []).length,
        tokens: (doc.tokens || []).length,
        components: doc.components ? doc.components.size : 0,
        commentThreads: doc.commentThreads ? doc.commentThreads.size : 0
      },
      ...(components.length ? { guides: ['components/using'] } : {}),
      workingNodes: [...state.workingNodes]
    };
    if (adapter) {
      if (typeof adapter.getPencilTelemetry === 'function') {
        try { info.pencil = adapter.getPencilTelemetry(); } catch { /* optional */ }
      } else if (adapter.pencilTelemetry) {
        info.pencil = adapter.pencilTelemetry;
      }
    }
    return info;
  }

  /**
   * What the older paper_* tools drew through a bridge that can't be asked about it
   * @param {SessionState} state
   * @param {string} id
   * @param {Record<string, any>} details
   * @returns {void}
   */
  function rememberSyntheticNode(state, id, details) {
    state.nodes.set(id, { ...(state.nodes.get(id) || { styles: {} }), ...details, nodeId: id, id });
  }

  /**
   * @param {(...args: any[]) => any} fn
   * @param {any} thisArg
   * @param {any[]} argsList
   * @returns {any}
   */
  function callLegacyBridge(fn, thisArg, argsList) {
    const result = fn.apply(thisArg, argsList);
    if (result && typeof result.then === 'function') {
      throw new Error('Legacy adapter bridge returned a Promise; the MCP dispatcher is synchronous.');
    }
    return result;
  }

  /**
   * @param {string} method
   * @param {any[]} argsList
   * @param {string} notFoundMessage
   * @param {boolean} [allowTrue]
   * @returns {{ used: boolean, failure?: string, result?: any }}
   */
  function callLegacy(method, argsList, notFoundMessage, allowTrue = false) {
    if (!adapter || typeof adapter[method] !== 'function') return { used: false };
    const result = callLegacyBridge(adapter[method], adapter, argsList);
    if (result === false) return { used: true, failure: notFoundMessage };
    if (typeof result === 'string' && result.trim() !== '' && !(allowTrue && result === 'true')) return { used: true, failure: result };
    return { used: true, result };
  }

  /**
   * @param {SessionState} state
   * @param {string} nodeId
   * @param {string} shader
   * @param {number} angle
   * @param {number} tilt
   * @returns {void}
   */
  function rememberSyntheticShader(state, nodeId, shader, angle, tilt) {
    const synthetic = state.nodes.get(nodeId);
    if (!synthetic) return;
    synthetic.shader = shader === 'none' ? null : shader;
    synthetic.shaderAngle = angle;
    synthetic.shaderTilt = tilt;
  }

  /**
   * @param {string} name
   * @param {Record<string, any>} args
   * @param {string} sessionId
   * @param {SessionState} state
   * @param {PaperDocument} doc
   * @returns {McpToolResult}
   */
  function runTool(name, args, sessionId, state, doc) {
    /** @param {unknown} message @returns {McpToolResult} */
    const fail = (message) => errorResult(message);
    const layers = new MarkupLayers(doc);
    /** @param {string[]} ids @returns {void} */
    const touch = (ids) => { for (const id of ids) if (nonEmptyString(id)) state.workingNodes.add(id); };
    /** @param {string} source @returns {string} */
    const sanitize = (source) => jsxToSafeHtml(source, { components: doc.listComponents(), slotMarkers: Boolean(adapter?.slotMarkers) || !getHook(adapter, ['writeHtml', 'writeJsx', 'mcpUpsertHtml']) });

    /**
     * Runs a hook when the adapter has one, or else `fallback`. Returns an MCP result; `format` turns a plain answer into one.
     * @param {string[]} names
     * @param {Record<string, any>} hookArgs
     * @param {{ fallback?: () => any, edits?: boolean, format?: (result: any) => any, done?: (result: any) => any }} [options]
     */
    const viaHook = (names, hookArgs, { fallback, edits = false, format = formatHookOutput, done } = {}) => {
      const hook = getHook(adapter, names);
      if (!hook && !fallback) return fail(`${name} is unavailable: adapter.${names[0]} is required.`);
      const result = hook ? invokeHook(hook, hookArgs, sessionId) : /** @type {() => any} */ (fallback)();
      const failure = edits ? mutationFailure(result) : getFailure(result);
      if (failure) return fail(failure);
      if (!edits && (result === null || result === false)) return fail(`${name} found nothing.`);
      const extra = done?.(result);
      if (extra && (result === undefined || isPlainObject(result))) return format({ ok: true, ...(isPlainObject(result) ? result : {}), ...extra });
      return format(result);
    };

    /**
     * Reads several nodes, and lists the ones that don't exist
     * @param {string[]} ids
     * @param {string} key
     * @param {(id: string) => any} read
     * @returns {Record<string, any>}
     */
    const readEach = (ids, key, read) => {
      /** @type {any[]} */
      const found = [];
      /** @type {string[]} */
      const notFound = [];
      for (const id of uniqueIds(ids)) {
        const target = read(id);
        if (target) found.push(target);
        else notFound.push(id);
      }
      return { ok: true, [key]: found, notFound };
    };

    /* ── Inspection ─────────────────────────────────────────────────── */

    if (name === 'get_basic_info') {
      const base = buildBasicInfo(doc, state, args.pageId);
      const hook = getHook(adapter, ['getBasicInfo']);
      let merged;
      if (!hook) {
        const page = layers.page(args.pageId);
        const artboards = layersOf(layers.root(page)).filter(isBoard).map((node) => layers.describe({ page, node }));
        merged = { ...base, pageId: page.id, rootNodeId: page.id, artboards, components: doc.listComponents().map(({ id, name: title, slots }) => ({ id, name: title, slots })) };
      } else {
        const result = invokeHook(hook, args, sessionId);
        const failure = mutationFailure(result);
        if (failure) return fail(failure);
        merged = isPlainObject(result) ? { ...base, ...result } : (result ?? base);
      }
      if (!isPlainObject(merged)) return okResult(merged);
      // Make sure every Paper Desktop field is present even when an adapter returned a partial object.
      const artboards = Array.isArray(merged.artboards) ? merged.artboards : [];
      const components = Array.isArray(merged.components) ? merged.components : (doc.listComponents ? doc.listComponents().map(({ id, name }) => ({ id, name })) : []);
      const normalized = {
        ...base,
        ...merged,
        fileName: merged.fileName ?? merged.name ?? doc.name,
        pageName: merged.pageName ?? (doc.getPage(merged.pageId || base.pageId)?.title ?? null),
        rootNodeId: merged.rootNodeId ?? merged.pageId ?? base.pageId,
        url: merged.url ?? base.url,
        nodeCount: merged.nodeCount ?? (Array.isArray(merged.nodes) ? merged.nodes.length : (artboards.reduce((n, a) => n + 1 + (Number(a.childCount) || 0), 0) + 1)),
        artboardCount: merged.artboardCount ?? artboards.length,
        artboards,
        pages: Array.isArray(merged.pages) && merged.pages.length ? merged.pages : base.pages,
        tokens: isPlainObject(merged.tokens) ? merged.tokens : { items: (doc.tokens || []).map(paperTokenSummary) },
        components,
        ...(components.length ? { guides: merged.guides ?? ['components/using'] } : {}),
        workingNodes: [...state.workingNodes]
      };
      return okResult(normalized);
    }

    if (name === 'get_node_info') {
      return viaHook(['getNodeInfo'], args, {
        fallback: () => readEach(args.nodeIds, 'nodes', (id) => { const found = layers.lookup(id); return found && layers.describe(found); })
      });
    }

    /**
     * @param {string} key
     * @returns {(result: any) => undefined}
     */
    const rejectAllMissing = (key) => (result) => {
      if (isPlainObject(result) && Array.isArray(result[key]) && result[key].length === 0
        && Array.isArray(result.notFound) && result.notFound.length > 0) {
        throw new Error(`Node not found: ${result.notFound.join(', ')}`);
      }
      return undefined;
    };

    if (name === 'get_children') {
      return viaHook(['getChildren'], args, {
        done: rejectAllMissing('parents'),
        fallback: () => readEach(args.nodeIds, 'parents', (id) => {
          const target = layers.target(id);
          return target && { nodeId: id, pageId: target.page.id, children: layersOf(target.node).map((node) => layers.describe({ page: target.page, node })) };
        })
      });
    }

    if (name === 'get_tree_summary') {
      const depth = Math.max(0, Math.min(10, args.depth ?? 3));
      return viaHook(['getTreeSummary'], args, {
        done: rejectAllMissing('summaries'),
        fallback: () => readEach(args.nodeIds, 'summaries', (id) => { const target = layers.target(id); return target && layers.summary(target, depth); })
      });
    }

    if (name === 'find_nodes') {
      if (!['name', 'textValue', 'filters', 'componentId'].some((key) => args[key] !== undefined)) {
        return fail('find_nodes needs at least one of name, textValue, filters or componentId.');
      }
      if (/** @type {Array<{ styleName?: string, styleValue?: string }> | undefined} */ (args.filters)?.some((filter) => !filter.styleName && !filter.styleValue)) return fail('Each filter needs a styleName, a styleValue or both.');
      return viaHook(['findNodes'], args, {
        fallback: () => {
          const nodes = layers.search(args);
          return { ok: true, count: nodes.length, nodes: nodes.slice(0, 100), ...(nodes.length > 100 && { truncated: true }) };
        }
      });
    }

    if (name === 'get_selection') {
      const selected = adapter?.selection ?? null;
      return viaHook(['getSelection'], args, {
        fallback: () => ({ ok: true, page: doc.activePageId, selected, selection: selected, workingNodes: [...state.workingNodes] })
      });
    }

    if (name === 'get_computed_styles') {
      const styleResult = viaHook(['getComputedStyles'], args, {
        fallback: () => {
          /** @type {Array<Record<string, any>>} */
          const found = [];
          /** @type {string[]} */
          const notFound = [];
          /** @type {Record<string, any>} */
          const styles = {};
          for (const id of uniqueIds(args.nodeIds)) {
            const target = layers.lookup(id);
            if (target) {
              const entry = { nodeId: id, styles: layers.styles(target) };
              found.push(entry);
              styles[id] = entry.styles;
            } else {
              notFound.push(id);
              styles[id] = null;
            }
          }
          return { ok: true, nodes: found, notFound, styles };
        }
      });
      if (!styleResult.isError) {
        try {
          const parsed = JSON.parse(styleResult.content?.[0]?.text ?? '');
          if (isPlainObject(parsed) && !isPlainObject(parsed.styles) && Array.isArray(parsed.nodes)) {
            /** @type {Record<string, any>} */
            const styles = {};
            const nodesById = new Map(parsed.nodes.map((node) => [node.nodeId, node.styles]));
            for (const id of uniqueIds(args.nodeIds)) styles[id] = nodesById.get(id) ?? null;
            parsed.styles = styles;
            styleResult.content[0].text = JSON.stringify(parsed, null, 2);
          }
        } catch { /* non-JSON text stays untouched */ }
      }
      return styleResult;
    }

    if (name === 'get_fill_image') {
      return viaHook(['getFillImage'], args, { format: imageResult, fallback: () => layers.fillImage(layers.find(args.nodeId)) });
    }

    if (name === 'get_screenshot') return viaHook(['getScreenshot'], args);

    if (name === 'get_font_family_info') {
      const system = ['SF Pro Text', 'SF Pro Display', 'New York', 'SF Mono', 'Helvetica Neue', 'Georgia', 'Menlo'];
      return viaHook(['getFontFamilyInfo'], args, {
        fallback: () => ({
          ok: true,
          families: /** @type {string[]} */ (args.familyNames).map((family) => {
            const known = system.find((item) => item.toLowerCase() === family.trim().toLowerCase());
            return { family: known ?? family, available: Boolean(known), source: known ? 'system' : 'unavailable' };
          }),
          fontFamilies: system
        })
      });
    }

    /* ── Creation & mutation ────────────────────────────────────────── */

    if (name === 'create_artboard') {
      return viaHook(['createArtboard'], args, {
        edits: true,
        done: (result) => { touch([result?.nodeId ?? result?.id]); },
        fallback: () => {
          const page = layers.page(args.pageId);
          const { nodeId } = layers.addBoard(page, { name: args.name.trim(), declarations: cleanStyles(args.styles) });
          return { ok: true, ...layers.describe(layers.find(nodeId)), id: nodeId };
        }
      });
    }

    if (name === 'write_jsx' || name === 'write_html') {
      const source = name === 'write_jsx' ? args.jsx : args.html;
      let html;
      try { html = sanitize(source); } catch (err) { return fail(`Invalid ${name === 'write_jsx' ? 'JSX' : 'HTML'}: ${/** @type {any} */ (err).message}`); }
      if (!html.trim()) return fail('There was nothing to draw in that markup.');
      const names = name === 'write_jsx' ? ['writeJsx', 'writeHtml'] : ['writeHtml'];
      return viaHook(names, { ...args, html }, {
        edits: true,
        done: (result) => {
          // What was replaced is gone, so nobody is working on it any more
          if (args.mode === 'replace' && !args.slot && result?.nodeId && result.nodeId !== args.targetNodeId) state.workingNodes.delete(args.targetNodeId);
          touch([result?.nodeId, ...(result?.nodeIds || [])]);
        },
        fallback: () => ({ ok: true, ...layers.write(/** @type {{ targetNodeId: string, mode?: string, slot?: string | null }} */ (args), html) })
      });
    }

    if (name === 'update_styles') {
      if (!args.updates.length) return fail('Argument "updates" must have at least 1 item.');
      const updates = /** @type {Array<{ nodeIds: string[], styles: Record<string, any> }>} */ (args.updates);
      const empty = updates.findIndex((update) => !Object.keys(update.styles).length);
      if (empty !== -1) return fail(`Argument "updates[${empty}].styles" must be a non-empty object of CSS properties.`);
      return viaHook(['updateStyles'], args, {
        edits: true,
        done: () => touch(updates.flatMap((update) => update.nodeIds)),
        fallback: () => ({ ok: true, updated: updates.flatMap((update) => update.nodeIds.map((id) => layers.setStyles(id, update.styles))) })
      });
    }

    if (name === 'set_text_content') {
      if (!args.updates.length) return fail('Argument "updates" must have at least 1 item.');
      const updates = /** @type {Array<{ nodeId: string, html?: string, textContent?: string }>} */ (args.updates);
      return viaHook(['setTextContent'], args, {
        edits: true,
        done: () => touch(updates.map((update) => update.nodeId)),
        fallback: () => ({
          ok: true,
          updated: updates.map((update) => layers.setText(update.nodeId, update.html !== undefined ? update.html : update.textContent))
        })
      });
    }

    if (name === 'rename_nodes') {
      if (!args.updates.length) return fail('Argument "updates" must have at least 1 item.');
      const updates = /** @type {Array<{ nodeId: string, name: string }>} */ (args.updates);
      const ids = updates.map((update) => update.nodeId);
      return viaHook(['renameNodes'], args, {
        edits: true,
        done: () => touch(ids),
        fallback: () => {
          for (const update of updates) layers.rename(update.nodeId, update.name);
          return { ok: true, renamed: ids };
        }
      });
    }

    if (name === 'delete_nodes') {
      const ids = uniqueIds(args.nodeIds);
      if (!ids.length) return fail('Argument "nodeIds" must have at least 1 item.');
      return viaHook(['deleteNodes'], { ...args, nodeIds: ids }, {
        edits: true,
        done: () => { for (const id of ids) { state.workingNodes.delete(id); state.nodes.delete(id); } },
        fallback: () => {
          ids.forEach((id) => layers.find(id));
          for (const id of ids) if (layers.lookup(id)) layers.remove(id); // Gone already when its parent was in the list
          return { ok: true, deleted: ids };
        }
      });
    }

    if (name === 'duplicate_nodes') {
      if (!args.nodes.length) return fail('Argument "nodes" must have at least 1 item.');
      return viaHook(['duplicateNodes'], args, {
        edits: true,
        done: (result) => touch(result?.nodeIds || []),
        fallback: () => {
          const nodes = /** @type {Array<{ id: string, parentId?: string }>} */ (args.nodes);
          const copies = nodes.map((node) => layers.duplicate(node));
          return {
            ok: true,
            duplicated: nodes.map((node) => node.id),
            nodeIds: copies.map((copy) => copy.result.nodeId),
            nodes: copies.map((copy) => copy.result),
            idMap: Object.assign({}, ...copies.map((copy) => copy.idMap))
          };
        }
      });
    }

    if (name === 'move_nodes') {
      const inputMoves = /** @type {Array<{ nodeId: string, before?: string | null, after?: string | null, parentId?: string | null, index?: number }>} */ (args.moves);
      const moved = inputMoves.map((move) => move.nodeId);
      return viaHook(['moveNodes'], args, {
        edits: true,
        done: () => touch(moved),
        fallback: () => {
          const moves = inputMoves.map((move) => layers.move(move));
          const affectedParents = [...new Set(moves.flatMap((move) => move.parents))].map((id) => [id, layers.target(id)]).filter(([, target]) => target)
            .map(([parentId, target]) => ({ parentId, childIds: layersOf(target.node).map(nodeIdOf) }));
          return { ok: true, results: moves.map((move) => move.result), moved, affectedParents };
        }
      });
    }

    if (name === 'finish_working_on_nodes') {
      const only = args.nodeIds ? new Set(uniqueIds(args.nodeIds)) : null;
      const finished = [...state.workingNodes].filter((id) => !only || only.has(id));
      return viaHook(['finishWorkingOnNodes'], { ...args, nodeIds: finished }, {
        edits: true,
        fallback: () => ({ ok: true }),
        done: () => {
          finished.forEach((id) => state.workingNodes.delete(id));
          return { finished, count: finished.length };
        }
      });
    }

    /* ── Components ─────────────────────────────────────────────────── */

    if (name === 'write_jsx_component') {
      const target = args.componentId === undefined ? null : doc.getComponent(args.componentId.trim());
      if (args.componentId !== undefined && !target) return fail(`Component not found: ${args.componentId}`);
      const isModule = isModuleSource(args.jsx);
      let parsed;
      try {
        if (isModule) parsed = parseJsxComponentModule(args.jsx);
        else if (target) {
          parseJsxToAst(args.jsx);
          parsed = { name: target.name, jsx: args.jsx.trim(), defaults: {} };
        } else throw new Error('Write the component as a function, e.g. function Card({ title = "Hi" }) { return <article>{title}</article>; }');
      } catch (err) {
        return fail(`Invalid component source: ${/** @type {any} */ (err).message}`);
      }
      const namesake = doc.getComponent(parsed.name);
      if (target && namesake && namesake !== target) return fail(`Another component is already called ${parsed.name}.`);
      const previous = target ?? namesake;
      const hook = getHook(adapter, ['writeJsxComponent']);
      const instances = previous && !hook ? layers.instancesOf(previous) : [];
      /** @type {ComponentRecord | undefined} */
      let comp;
      const undo = () => {
        if (!comp) return;
        if (previous) doc.components.set(previous.id, previous);
        else doc.removeComponent(comp.id);
      };
      try {
        comp = doc.upsertComponent({
          ...(previous && { id: previous.id }), name: parsed.name, jsx: parsed.jsx, props: parsed.defaults,
          ...(isModule && { propMeta: parsed.propMeta, declarations: parsed.declarations })
        });
        if (isModule) {
          // The function says everything there is to the component, so props and slots it no longer has are gone
          for (const key of Object.keys(comp.props)) if (!(/** @type {string[]} */ (parsed.propNames)).includes(key)) delete comp.props[key];
          comp.slots = comp.slots.filter((slot) => /** @type {string[]} */ (parsed.slots).includes(slot));
        }
        if (hook) {
          const failure = mutationFailure(invokeHook(hook, {
            ...args, componentId: comp.id, id: comp.id, name: comp.name, jsx: comp.jsx, props: comp.props, slots: comp.slots,
            propMeta: comp.propMeta, declarations: comp.declarations
          }, sessionId));
          if (failure) throw new Error(failure);
        } else {
          layers.draw(comp, {}); // Fails now rather than on first use
          for (const { nodeId, own, filled } of instances) layers.redraw(nodeId, comp, own, filled);
        }
      } catch (err) {
        undo();
        return fail(comp ? /** @type {any} */ (err).message : `Could not register component: ${/** @type {any} */ (err).message}`);
      }
      return okResult({ ok: true, ...componentInfo(comp), defaultProps: parsed.defaults, propNames: parsed.propNames ?? Object.keys(comp.props) });
    }

    if (name === 'get_jsx_component') {
      const comp = doc.getComponent(args.componentId.trim());
      return comp ? okResult({ ok: true, ...componentInfo(comp) }) : fail(`Component not found: ${args.componentId}`);
    }

    if (name === 'export_jsx_component') {
      const comp = doc.getComponent(args.componentId.trim());
      if (!comp) return fail(`Component not found: ${args.componentId}`);
      return viaHook(['exportJsxComponent'], { ...args, componentId: comp.id, name: comp.name }, { fallback: () => componentModule(comp) });
    }

    if (name === 'update_props') {
      if (!args.updates.length) return fail('Argument "updates" must have at least 1 item.');
      const updates = /** @type {Array<{ nodeIds: string[], props?: Record<string, any>, resetProps?: string[] }>} */ (args.updates);
      const empty = updates.findIndex((update) => !Object.keys(update.props || {}).length && !update.resetProps?.length);
      if (empty !== -1) return fail(`Argument "updates[${empty}]" needs a non-empty object of props, or resetProps.`);
      return viaHook(['updateProps'], args, {
        edits: true,
        done: () => touch(updates.flatMap((update) => update.nodeIds)),
        fallback: () => ({ ok: true, updated: updates.flatMap((update) => update.nodeIds.map((id) => layers.setProps(id, update.props, update.resetProps))) })
      });
    }

    if (name === 'reset_overrides') {
      const ids = uniqueIds(args.nodeIds);
      if (!ids.length) return fail('Argument "nodeIds" must have at least 1 item.');
      const hook = getHook(adapter, ['resetOverrides']);
      const snapshot = doc.overrides instanceof Map
        ? new Map([...doc.overrides].map(([instanceId, parts]) => [instanceId, new Map(parts)]))
        : null;
      const restoreOverrides = () => {
        if (!snapshot) return;
        doc.overrides.clear();
        for (const [instanceId, parts] of snapshot) doc.overrides.set(instanceId, parts);
      };
      try {
        if (!hook) ids.forEach((id) => layers.resetInstance(id));
        const hadOverrides = ids.filter((id) => doc.resetOverrides(id));
        const result = viaHook(['resetOverrides'], { ...args, nodeIds: ids }, {
          edits: true, fallback: () => ({ ok: true }), done: () => { touch(ids); return { reset: ids, hadOverrides }; }
        });
        if (result.isError) restoreOverrides();
        return result;
      } catch (err) {
        restoreOverrides();
        throw err;
      }
    }

    if (name === 'set_component_link') {
      const comp = doc.getComponent(args.componentId.trim());
      if (!comp) return fail(`Component not found: ${args.componentId}`);
      const { link } = args;
      const before = comp.link;
      doc.setComponentLink(comp.id, link);
      const result = viaHook(['setComponentLink'], { componentId: comp.id, name: comp.name, link }, {
        edits: true, fallback: () => ({ ok: true }), done: () => ({ componentId: comp.id, name: comp.name, link: /** @type {ComponentRecord} */ (doc.getComponent(comp.id)).link })
      });
      if (result.isError) doc.setComponentLink(comp.id, before);
      return result;
    }

    /* ── Export ─────────────────────────────────────────────────────── */

    if (name === 'get_jsx' || name === 'export_jsx') {
      return viaHook(name === 'get_jsx' ? ['getJsx'] : ['exportJsx'], args, {
        fallback: () => {
          if (args.styles === 'tailwind') throw new Error('Tailwind classes need the canvas. Use styles: "inline".');
          return layers.jsx(args.nodeId.trim(), args);
        }
      });
    }

    if (name === 'export') return viaHook(['export'], args);

    if (name === 'export_combined_pdf') return viaHook(['exportCombinedPdf'], args);

    /* ── Pages ──────────────────────────────────────────────────────── */

    const pageList = () => ({ pages: doc.pages.map(pageSummary), activePage: doc.activePageId });

    if (name === 'create_page') {
      const page = doc.createPage({ name: args.name, icon: args.icon });
      return okResult({ ok: true, pageId: page.id, id: page.id, page, ...pageList() });
    }

    if (name === 'update_pages') {
      if (!args.updates.length) return fail('Argument "updates" must have at least 1 item.');
      const updates = /** @type {Array<{ pageId: string, name?: string }>} */ (args.updates);
      const blank = updates.findIndex((update) => update.name !== undefined && !update.name.trim());
      if (blank !== -1) return fail(`Argument "updates[${blank}].name" must not be empty.`);
      const missing = updates.find((update) => !doc.getPage(update.pageId));
      if (missing) return fail(`Unknown page: ${missing.pageId}`);
      const updated = doc.updatePages(updates);
      return okResult({ ok: true, updated: updated.map((page) => page.id), ...pageList() });
    }

    if (name === 'arrange_pages') {
      const removed = new Set(args.removeDividerIds || []);
      for (const id of removed) {
        const page = doc.getPage(id);
        if (!page) return fail(`Unknown divider: ${id}`);
        if (!page.divider) return fail(`"${page.title}" (${id}) is a page, not a divider, so it can't be removed here.`);
        if (args.order.includes(id)) return fail(`Divider ${id} is both in the order and in removeDividerIds.`);
      }
      const missing = doc.pages.find((page) => page.divider && !removed.has(page.id) && !args.order.includes(page.id));
      if (missing) return fail(`The order is missing divider: ${missing.id}. Add it, or list it in removeDividerIds.`);
      doc.arrangePages({ order: args.order, removeDividerIds: [...removed] });
      return okResult({ ok: true, ...pageList() });
    }

    /* ── Tokens ─────────────────────────────────────────────────────── */

    if (name === 'get_tokens') {
      const format = args.format || 'json';
      const result = doc.getTokens({ format, types: args.types, namePattern: args.namePattern });
      if (format !== 'json') return okResult(result);
      const items = (Array.isArray(result) ? result : []).map(paperTokenSummary);
      return okResult({ ok: true, tokens: items });
    }

    if (name === 'create_tokens') {
      const tokens = /** @type {Array<Record<string, any>>} */ (args.tokens);
      const blank = tokens.findIndex((token) => typeof token.value === 'string' && !token.value.trim());
      if (blank !== -1) return fail(`Argument "tokens[${blank}].value" must not be empty.`);
      /** @type {import('./document/tokens.js').PublicToken[]} */
      const created = [];
      /** @type {Array<{ name?: string, result: string, message?: string }>} */
      const results = [];
      for (const token of tokens) {
        try {
          const [made] = doc.createTokens([token]);
          created.push(made);
          results.push({ name: made.name, result: 'created' });
        } catch (err) {
          results.push({ result: 'error', message: /** @type {any} */ (err)?.message ?? String(err) });
        }
      }
      return okResult({ ok: true, tokens: results, count: results.length, created, allTokens: doc.getTokens({ format: 'json' }) });
    }

    if (name === 'set_tokens') {
      // A name may be one an earlier update in the same call has just given a token
      const tokens = /** @type {Array<Record<string, any>>} */ (args.tokens);
      const known = new Set(doc.tokens.flatMap((token) => [token.name, token.cssVar]));
      for (const [i, token] of tokens.entries()) {
        if (!known.has(token.name)) return fail(`Unknown token: ${token.name}. create_tokens adds new ones.`);
        if (typeof token.value === 'string' && !token.value.trim() && !token.delete) return fail(`Argument "tokens[${i}].value" must not be empty. Use delete: true to delete the token.`);
        if (!token.delete && ['value', 'newName', 'description'].every((key) => token[key] === undefined)) return fail(`Argument "tokens[${i}]" changes nothing. Give a value, newName, description or delete.`);
        if (token.newName) known.add(token.newName);
      }
      const result = doc.setTokens(tokens);
      const results = tokens.map((token) => (
        token.delete
          ? { name: token.name, result: 'deleted' }
          : { name: token.newName || token.name, result: 'updated' }
      ));
      return okResult({ ok: true, ...result, tokens: results, count: results.length, allTokens: result.tokens });
    }

    /* ── Comments ───────────────────────────────────────────────────── */

    if (name === 'list_comment_threads') {
      const page = doc.listCommentThreadsPage(args);
      const previewLength = args.previewLength ?? 240;
      const commentThreads = page.threads.map((thread) => doc.commentThreadSummary(thread, previewLength));
      return okResult({
        ok: true,
        commentThreads,
        threads: commentThreads,
        count: page.count,
        offset: page.offset,
        ...(page.truncated ? {
          truncated: true,
          truncatedMessage: `Showing ${commentThreads.length} of ${page.count} matching comment threads. Increase offset to see more.`
        } : {})
      });
    }

    if (name === 'list_comment_thread_authors') {
      const authors = doc.listCommentThreadAuthors(args);
      return okResult({ ok: true, authors, count: authors.length });
    }

    if (name === 'get_comment_thread' || name === 'set_comment_thread_status') {
      const id = args.commentThreadId.trim();
      const thread = doc.getCommentThread(id);
      if (!thread) return fail(`Comment thread not found: ${id}`);
      if (name === 'get_comment_thread') return okResult(doc.commentThreadDetail(thread));
      doc.setCommentThreadStatus(id, args.status);
      return okResult({ ok: true, commentThreadId: thread.id, status: thread.status });
    }

    /* ── Resources ──────────────────────────────────────────────────── */

    if (RESOURCE_HOOKS[name]) return viaHook(RESOURCE_HOOKS[name], args, { edits: name !== 'list_resources' });

    /* ── Guides ─────────────────────────────────────────────────────── */

    if (name === 'get_guide') {
      const guide = getGuide(args.topic);
      if (!guide) return fail(`Unknown guide topic "${args.topic}". Available topics: ${GUIDE_TOPICS.join(', ')}`);
      return okResult(guide.content);
    }

    /* ── Legacy aliases ─────────────────────────────────────────────── */

    if (name === 'paper_get_tree') {
      const hook = getHook(adapter, ['mcpGetTree']);
      if (hook) {
        const result = invokeHook(hook, args, sessionId);
        const failure = getFailure(result);
        if (failure) return fail(failure);
        return formatHookOutput(result);
      }
      const summaryHook = getHook(adapter, ['getTreeSummary']);
      if (summaryHook) {
        const result = invokeHook(summaryHook, args, sessionId);
        const failure = getFailure(result);
        if (failure) return fail(failure);
        return formatHookOutput(result);
      }
      return okResult({
        ok: true,
        page: doc.activePageId,
        count: state.nodes.size,
        nodes: [...state.nodes.values()]
      });
    }

    if (name === 'paper_get_selection') {
      const hook = getHook(adapter, ['mcpGetSelection', 'getSelection']);
      if (hook) {
        const result = invokeHook(hook, args, sessionId);
        const failure = getFailure(result);
        if (failure) return fail(failure);
        return formatHookOutput(result);
      }
      const selected = adapter && adapter.selection !== undefined ? adapter.selection : null;
      return okResult({ ok: true, page: doc.activePageId, selected, selection: selected });
    }

    if (name === 'paper_write_html') {
      let safeHtml;
      try {
        safeHtml = sanitize(args.html);
      } catch (err) {
        return fail(`Invalid HTML: ${/** @type {any} */ (err).message}`);
      }
      const id = nonEmptyString(args.id) ? args.id.trim() : nextLocalId(state, doc);
      const name = args.name;
      const standardHook = getHook(adapter, ['writeHtml']);
      if (standardHook) {
        const result = invokeHook(standardHook, { ...args, id, name, html: safeHtml }, sessionId);
        const failure = mutationFailure(result);
        if (failure) return fail(failure);
        state.workingNodes.add(id);
        rememberSyntheticNode(state, id, {
          label: name, name, tag: 'article', type: 'artboard', html: safeHtml, text: plainText(safeHtml)
        });
        if (result && typeof result === 'object') return okResult({ ok: true, action: 'paper_write_html', id, nodeId: id, name, ...result });
        return okResult({ ok: true, action: 'paper_write_html', id, nodeId: id, name, html: safeHtml });
      }
      const bridge = callLegacy('mcpUpsertHtml', [id, name, safeHtml], 'Node not found or canvas unavailable.');
      if (bridge.used) {
        if (bridge.failure) return fail(bridge.failure);
        state.workingNodes.add(id);
        rememberSyntheticNode(state, id, {
          label: name, name, tag: 'article', type: 'artboard', html: safeHtml, text: plainText(safeHtml)
        });
        return okResult({ ok: true, action: 'paper_write_html', id, nodeId: id, name, html: safeHtml });
      }
      const existing = layers.lookup(id);
      if (existing) {
        layers.splice(existing.page, existing.node.openEnd, existing.node.closeStart, '');
        layers.insert(layers.find(id), layers.withIds(safeHtml).html);
        layers.rename(id, name);
      } else layers.addBoard(layers.page(), { id, name, html: safeHtml });
      state.workingNodes.add(id);
      return okResult({ ok: true, action: 'paper_write_html', id, nodeId: id, name, html: layers.outer(layers.find(id)) });
    }

    if (name === 'paper_update_styles') {
      const nodeId = args.nodeId.trim();
      if (Object.keys(args.styles).length === 0) {
        return fail('Argument "styles" must be a non-empty object of CSS properties.');
      }
      const hook = getHook(adapter, ['updateStyles']);
      if (hook) {
        const result = invokeHook(hook, { nodeId, styles: args.styles }, sessionId);
        const failure = mutationFailure(result);
        if (failure) return fail(failure);
        state.workingNodes.add(nodeId);
        if (result && typeof result === 'object') return okResult({ ok: true, action: 'paper_update_styles', nodeId, ...result });
        if (typeof result === 'string') return okResult(result);
        return okResult({ ok: true, action: 'paper_update_styles', nodeId, styles: args.styles });
      }
      const bridge = callLegacy('mcpUpdateStyles', [nodeId, args.styles], `Node not found: ${nodeId}`, true);
      if (bridge.used) {
        if (bridge.failure) return fail(bridge.failure);
        state.workingNodes.add(nodeId);
        const synthetic = state.nodes.get(nodeId);
        if (synthetic) synthetic.styles = { ...(synthetic.styles || {}), ...args.styles };
        return okResult({ ok: true, action: 'paper_update_styles', nodeId, styles: args.styles });
      }
      layers.setStyles(nodeId, args.styles);
      state.workingNodes.add(nodeId);
      return okResult({ ok: true, action: 'paper_update_styles', nodeId, styles: args.styles });
    }

    if (name === 'paper_apply_shader') {
      const nodeId = args.nodeId.trim();
      const shader = args.shader.trim();
      if (shader !== 'none' && !SHADER_IDS.includes(shader)) {
        return fail(`Unknown shader "${shader}". Use "none" or one of: ${SHADER_IDS.join(', ')}`);
      }
      const angle = args.angle !== undefined ? Number(args.angle) : 132;
      const tilt = args.tilt !== undefined ? Number(args.tilt) : 58;
      const hook = getHook(adapter, ['applyShader']);
      if (hook) {
        const result = invokeHook(hook, { nodeId, shader, angle, tilt }, sessionId);
        const failure = mutationFailure(result);
        if (failure) return fail(failure);
        state.workingNodes.add(nodeId);
        rememberSyntheticShader(state, nodeId, shader, angle, tilt);
        if (result && typeof result === 'object') return okResult({ ok: true, action: 'paper_apply_shader', nodeId, shader, angle, tilt, ...result });
        if (typeof result === 'string') return okResult(result);
        return okResult({ ok: true, action: 'paper_apply_shader', nodeId, shader, angle, tilt });
      }
      const bridge = callLegacy('mcpApplyShader', [nodeId, shader, angle, tilt], `Node not found: ${nodeId}`, true);
      if (bridge.used) {
        if (bridge.failure) return fail(bridge.failure);
        state.workingNodes.add(nodeId);
        rememberSyntheticShader(state, nodeId, shader, angle, tilt);
        return okResult({ ok: true, action: 'paper_apply_shader', nodeId, shader, angle, tilt });
      }
      layers.setAttrs(layers.find(nodeId), shader === 'none'
        ? { 'data-shader': null, 'data-shader-angle': null, 'data-shader-tilt': null }
        : { 'data-shader': shader, 'data-shader-angle': String(angle), 'data-shader-tilt': String(tilt) });
      state.workingNodes.add(nodeId);
      return okResult({ ok: true, action: 'paper_apply_shader', nodeId, shader, angle, tilt });
    }

    return fail(`Unknown tool: ${name}`);
  }

  return {
    listTools() {
      return ALL_TOOLS.map((item) => ({
        name: item.name,
        title: item.title,
        description: item.description,
        inputSchema: item.inputSchema,
        annotations: item.annotations
      }));
    },
    callTool(sessionId, name, args) {
      if (!TOOL_BY_NAME.has(/** @type {McpToolName} */ (name))) return errorResult(`Unknown tool: ${name}`);
      const key = sessionId == null ? 'default' : String(sessionId);
      /** @type {Array<[Page, string]>} */
      let pages = [];
      /** @type {PaperDocument | null} */
      let doc = null;
      let result;
      try {
        const problem = validateToolCall(name, args);
        if (problem) return errorResult(problem);
        doc = resolveDocument(key);
        pages = (doc.pages || []).map((page) => /** @type {[Page, string]} */ ([page, page.html]));
        result = runTool(name, /** @type {Record<string, any>} */ (args ?? {}), key, sessionState(key), doc);
      } catch (err) {
        result = errorResult(/** @type {any} */ (err)?.message || String(err));
      }
      // A call that fails halfway leaves the layers as they were
      if (result.isError) for (const [page, html] of pages) if (page.html !== html) /** @type {PaperDocument} */ (doc).setPageHtml(page.id, html);
      return result;
    },
    /** Nodes a session is editing, or every session's when no id is given. */
    getWorkingNodes(sessionId) {
      const states = sessionId == null ? [...sessions.values()] : [sessions.get(String(sessionId))];
      return [...new Set(states.flatMap((state) => (state ? [...state.workingNodes] : [])))];
    },
    removeSession(sessionId) {
      const key = sessionId == null ? 'default' : String(sessionId);
      sessions.delete(key);
    }
  };
}
