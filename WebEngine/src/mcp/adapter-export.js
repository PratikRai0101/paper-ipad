/**
 * Code, SVG and raster file export for the canvas MCP adapter.
 */

import { ensureIds, isLayer, layerToJsx } from '../components.js';
import { serializeCode } from '../codegen.js';
import { exportScale, layerToSvg, rasterize } from '../exporter.js';
import {
  TEXT_EXPORTS, cropSvg, errorResult, fileName, isArtboard, layers, regionInside
} from './adapter-dom.js';
import { closePages, find, root } from './adapter-core.js';

/** @typedef {import('./adapter-core.js').AdapterContext} AdapterContext */
/** @typedef {import('./types.js').McpToolResult} McpToolResult */
/** @typedef {import('./types.js').McpContent} McpContent */

/**
 * The layers a read is about: the ones named, else the page named, else the selection, else the whole page.
 * @param {AdapterContext} adapter
 * @param {{ nodeId?: string, nodeIds?: string[], pageId?: string }} options
 * @param {boolean} [useSelection]
 * @returns {HTMLElement[]}
 */
export function targets(adapter, options, useSelection = true) {
  const { nodeId, nodeIds, pageId } = options;
  const ids = /** @type {string[]} */ ([...new Set([...(nodeIds || []), nodeId].filter(Boolean))]);
  if (ids.length) return ids.map((id) => find(adapter, id).el);
  const selected = adapter.app.scene.selectedEl;
  if (useSelection && !pageId && selected?.isConnected) return [selected];
  const boards = layers(root(adapter, pageId));
  if (!boards.length) throw new Error('This page is empty.');
  return boards;
}

/**
 * @param {AdapterContext} adapter
 * @param {HTMLElement} el
 * @param {{ includeRootPositioning?: boolean, expandInstances?: boolean }} [opts]
 * @returns {string}
 */
function inlineJsx(adapter, el, opts = {}) {
  return layerToJsx(el, {
    doc: /** @type {any} */ (adapter.document),
    scene: adapter.app.scene,
    includeRootPositioning: Boolean(opts.includeRootPositioning),
    expandInstances: Boolean(opts.expandInstances)
  });
}

/**
 * Returns JSX (inline or Tailwind classes) for the target layers.
 * @param {AdapterContext} adapter
 * @param {Record<string, any>} [args]
 * @returns {string}
 */
export function getJsx(adapter, args = {}) {
  const tailwind = args.styles === 'tailwind';
  const codeOptions = { includeRootPositioning: Boolean(args.includeRootPositioning) };
  return targets(adapter, args).map((el) => (tailwind ? serializeCode(el, 'tailwind', codeOptions) : inlineJsx(adapter, el, args))).join('\n\n');
}

/**
 * Exports JSX in inline-style form unless Tailwind classes were requested.
 * @param {AdapterContext} adapter
 * @param {Record<string, any>} [args]
 * @returns {string}
 */
export function exportJsx(adapter, args = {}) {
  const inline = args.styles === 'inline';
  return targets(adapter, args).map((el) => (inline ? inlineJsx(adapter, el, args) : serializeCode(el, 'tailwind'))).join('\n\n');
}

/**
 * An SVG of any layer. Shaders are drawn as they look right now.
 * @param {AdapterContext} adapter
 * @param {HTMLElement} el
 * @returns {{ svg: string, width: number, height: number }}
 */
export function layerSvg(adapter, el) {
  const rootEl = /** @type {HTMLElement} */ (el.closest('.canvas-world'));
  if (rootEl !== adapter.app.worldEl) adapter.app.scene.paintStills(rootEl);
  const styles = [...rootEl.querySelectorAll('style')].map((s) => s.textContent).join('\n');
  return layerToSvg(el, { engine: adapter.app.shaderEngine, tokens: adapter.app.scene.tokens, styles });
}

/**
 * Resolves export jobs for `get_screenshot` and `export` calls.
 * @param {AdapterContext} adapter
 * @param {string} name
 * @param {Record<string, any>} args
 * @returns {Array<Record<string, any>>}
 */
function exportJobs(adapter, name, args) {
  if (name === 'get_screenshot') {
    const [el] = targets(adapter, args);
    return [{ el, format: 'png', scale: args.scale || 1, region: args.region }];
  }
  if (args.nodes === 'nodes-with-exports-only') {
    const rootEl = root(adapter, args.pageId);
    const marked = /** @type {HTMLElement[]} */ ([...rootEl.querySelectorAll('[data-export]')].filter(isLayer));
    const exportTargets = marked.length ? marked : /** @type {HTMLElement[]} */ (layers(rootEl).filter(isArtboard));
    return exportTargets.map((el) => ({ el, format: el.dataset.exportFormat || 'png', scale: el.dataset.exportScale || '2x' }));
  }
  return Object.entries(args.nodes).flatMap(([id, jobs]) => (Array.isArray(jobs) && jobs.length ? jobs : [{}])
    .map((job) => ({ el: find(adapter, id).el, format: job.format || 'png', scale: job.scale })));
}

/**
 * Runs `get_screenshot` or `export`, returning text results synchronously and raster results as a Promise.
 * @param {AdapterContext} adapter
 * @param {string} name
 * @param {Record<string, any>} args
 * @returns {McpToolResult | Promise<McpToolResult>}
 */
export function runExport(adapter, name, args) {
  adapter.app.syncDocument();
  ensureIds(adapter.app.worldEl);
  try {
    const files = exportJobs(adapter, name, args).map((job) => {
      const format = String(job.format).toLowerCase().replace('jpeg', 'jpg');
      const { el } = job;
      const file = { nodeIds: [el.dataset.nodeId], format, width: el.offsetWidth, height: el.offsetHeight };
      if (job.region) Object.assign(file, regionInside(job.region, file));
      const base = fileName(el.dataset.label);
      if (format === 'pdf') throw new Error('PDFs are made on the iPad. Pass nodeIds, or use export_combined_pdf.');
      if (!TEXT_EXPORTS[format]) {
        if (!['png', 'jpg', 'webp'].includes(format)) throw new Error(`Can't export "${job.format}".`);
        exportScale(job.scale, file.width, file.height);
        return /** @type {Record<string, any>} */ ({ ...file, fileName: `${base}.${format}`, svg: cropSvg(layerSvg(adapter, el), job.region && file), scale: job.scale });
      }
      const [ext, mimeType] = TEXT_EXPORTS[format];
      const text = format === 'svg' ? layerSvg(adapter, el).svg : serializeCode(el, format === 'jsx' ? 'tailwind' : format);
      return /** @type {Record<string, any>} */ ({ ...file, fileName: `${base}.${ext}`, mimeType, text });
    });
    closePages(adapter, false);
    if (files.every((file) => file.text != null)) return exportResult(files, name);
    return Promise.all(files.map(async (file) => (file.svg ? { ...file, ...(await rasterize(file.svg, file.format, file.scale)) } : file)))
      .then((done) => exportResult(done, name))
      .catch((err) => errorResult(/** @type {any} */ (err).message));
  } catch (err) {
    closePages(adapter, false);
    return errorResult(/** @type {any} */ (err).message);
  }
}

/**
 * Formats export rows as MCP text and image content blocks.
 * @param {Array<Record<string, any>>} files
 * @param {string} name
 * @returns {McpToolResult}
 */
function exportResult(files, name) {
  const rows = files.map(({ svg, scale, text, data, ...file }) => /** @type {Record<string, any>} */ ({ ...file, bytes: text != null ? new Blob([text]).size : Math.floor(data.length * 0.75) }));
  const contents = files.map((f) => /** @type {McpContent} */ (f.text != null ? { type: 'text', text: f.text } : { type: 'image', data: f.data, mimeType: f.mimeType }));
  if (name === 'get_screenshot') {
    return { content: [{ type: 'text', text: JSON.stringify({ ok: true, ...rows[0] }) }, ...contents] };
  }
  const exports = rows.map((row) => ({
    nodeId: row.nodeIds?.[0] ?? row.nodeId,
    nodeIds: row.nodeIds,
    filePath: row.fileName,
    fileName: row.fileName,
    format: row.format,
    mimeType: row.mimeType,
    width: row.width,
    height: row.height,
    bytes: row.bytes
  }));
  const summary = { ok: true, files: rows, exports };
  return { content: [{ type: 'text', text: JSON.stringify(summary) }, ...contents] };
}
