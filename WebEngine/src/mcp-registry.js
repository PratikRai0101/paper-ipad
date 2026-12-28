/**
 * Paper for iPad — Canonical 49-Tool Paper MCP Registry + Legacy 5 Aliases
 *
 * Pure JavaScript and zero-dependency: usable from the Node test suite and the
 * iPad WKWebView MCP bridge. All tools validate arguments and return standard
 * MCP tool results `{ content: [{ type: 'text', text }] }` (plus `isError: true`
 * on failures).
 *
 * Adapter contract
 * ────────────────
 * `createMcpDispatcher(adapter)` accepts a plain object or class instance with
 * any of these optional synchronous hooks (camelCase or snake_case accepted via
 * the dispatcher). Hooks receive `(argsObject, sessionId)` unless noted:
 *
 *   document | doc | getDocument(sessionId)        PaperDocument instance
 *   getBasicInfo(args), getNodeInfo({ nodeId }), getChildren({ nodeId }),
 *   getTreeSummary(args), getTree(args), findNodes(args), getSelection(args),
 *   getComputedStyles({ nodeId, properties }), getFillImage({ nodeId }),
 *   getScreenshot(args), getFontFamilyInfo(args)
 *   createArtboard(args), writeJsx(args), writeHtml(args),
 *   updateStyles({ nodeId, styles }), setTextContent({ nodeId, text }),
 *   renameNodes({ updates }), deleteNodes({ nodeIds }),
 *   duplicateNodes(args), moveNodes(args), finishWorkingOnNodes({ nodeIds })
 *   writeJsxComponent(args), getJsxComponent(args), exportJsxComponent(args),
 *   updateProps({ nodeId, props }), resetOverrides({ nodeId }),
 *   setComponentLink({ componentId, link })
 *   getJsx(args), exportJsx(args), export(args), exportCombinedPdf(args)
 *   listResources(args), openFile(args), createFile(args), createFolder(args),
 *   renameResource(args), moveResources(args), archiveResources(args),
 *   unarchiveResources(args)
 *
 * Legacy bridge fallbacks are also honored on the adapter itself:
 *   mcpGetTree(), mcpGetSelection(), mcpUpsertHtml(id, name, html),
 *   mcpUpdateStyles(nodeId, styles), mcpApplyShader(nodeId, shader, angle, tilt)
 *
 * Document tools (pages, tokens, comments, components, guides) work even when
 * only `document`/`doc` is supplied. When write hooks are absent, write_jsx /
 * write_html / create_artboard fall back to appending a sanitized artboard to
 * the target page via PaperDocument so simple adapters work end-to-end.
 */

import { escapeHtml } from './codegen.js';
import { isReservedId, PaperDocument } from './document.js';
import { getGuide, GUIDE_TOPICS } from './guides.js';
import { jsxToSafeHtml, parseJsxToAst, parseJsxComponentModule, SHADER_IDS } from './jsx-parser.js';

export const MCP_INSTRUCTIONS = getGuide('paper-mcp-instructions').content;

const S = (description, extra = {}) => ({ type: 'string', description, ...extra });
const N = (description, extra = {}) => ({ type: 'number', description, ...extra });
const B = (description, extra = {}) => ({ type: 'boolean', description, ...extra });
const A = (description, items, extra = {}) => ({ type: 'array', description, ...(items ? { items } : {}), ...extra });
const O = (description, extra = {}) => ({ type: 'object', description, ...extra });
const schema = (properties = {}, required = []) => ({ type: 'object', properties, required });
const tool = (name, description, inputSchema) => ({ name, description, inputSchema });

export const CANONICAL_TOOLS = [
  /* ── 1. Inspection (10) ─────────────────────────────────────────────── */
  tool('get_basic_info',
    'Return document metadata, active page, page list, token/component/comment counts, and per-session working nodes.',
    schema({}, [])),
  tool('get_node_info',
    'Inspect one node by explicit nodeId: tag, label, geometry, text, props, shader, and optional computed styles.',
    schema({
      nodeId: S('Exact nodeId of the layer to inspect.'),
      includeStyles: B('Include computed styles when available.')
    }, ['nodeId'])),
  tool('get_children',
    'List direct child nodes of an existing nodeId in document order.',
    schema({
      nodeId: S('Exact parent nodeId.'),
      depth: N('Optional descendant depth to include.')
    }, ['nodeId'])),
  tool('get_tree_summary',
    'Return a compact summary of the current page tree, pages, components, and counts.',
    schema({
      pageId: S('Optional page id; defaults to the active page.'),
      maxDepth: N('Optional maximum tree depth.')
    }, [])),
  tool('find_nodes',
    'Search canvas nodes by label, text, tag, nodeId, type, or active shader.',
    schema({
      query: S('Text query matched against nodeId, label, text, tag, type, and shader.'),
      tag: S('Optional exact tag filter, e.g. "article" or "button".'),
      type: S('Optional node type filter, e.g. "artboard", "component", "text".'),
      shader: S('Optional shader id filter, e.g. "fluted-glass".'),
      limit: N('Maximum number of matches to return.')
    }, ['query'])),
  tool('get_selection',
    'Return the currently selected node, selection geometry, and live Apple Pencil 2 telemetry if available.',
    schema({}, [])),
  tool('get_computed_styles',
    'Read computed CSS styles for a nodeId, optionally limited to a list of property names.',
    schema({
      nodeId: S('Exact nodeId to read styles from.'),
      properties: A('Optional CSS property names to return.', S('CSS property name, e.g. "backgroundColor" or "gap".'))
    }, ['nodeId'])),
  tool('get_fill_image',
    'Return the fill image metadata (or data URL) attached to a nodeId, if any.',
    schema({
      nodeId: S('Exact nodeId to inspect for a fill image.'),
      includeData: B('Include base64/data URL image data when available.')
    }, ['nodeId'])),
  tool('get_screenshot',
    'Capture a PNG/JPEG screenshot of a node or the canvas through the native screenshot hook.',
    schema({
      nodeId: S('Optional nodeId to capture; defaults to the active canvas or selection.'),
      format: S('Image format.', { enum: ['png', 'jpeg'] }),
      scale: N('Optional pixel scale multiplier.'),
      includeImage: B('Return image content alongside metadata when supported.')
    }, [])),
  tool('get_font_family_info',
    'Return available font families on the host, optionally filtered by a requested family name.',
    schema({
      fontFamily: S('Optional font family name to look up.'),
      family: S('Alias for fontFamily.')
    }, [])),

  /* ── 2. Creation & Mutation (10) ────────────────────────────────────── */
  tool('create_artboard',
    'Create a new named artboard on a page at the given position and size.',
    schema({
      name: S('Artboard name/label.'),
      x: N('Canvas X position in px.'), y: N('Canvas Y position in px.'),
      width: N('Artboard width in px.'), height: N('Artboard height in px.'),
      background: S('Background CSS color.'),
      pageId: S('Target page id; defaults to the active page.'),
      parentId: S('Optional parent nodeId.'),
      html: S('Optional sanitized HTML placed inside the artboard.')
    }, ['name'])),
  tool('write_jsx',
    'Parse safe JSX into sanitized HTML and write it into a target node, new artboard, or parent container.',
    schema({
      jsx: S('JSX source to parse. Scripts, styles, events, and unsafe URLs are stripped.'),
      nodeId: S('Optional existing nodeId to replace/write into.'),
      parentId: S('Optional parent nodeId to append into.'),
      name: S('Optional artboard/node label when creating.'),
      id: S('Optional explicit node id when creating.'),
      pageId: S('Target page id; defaults to the active page.'),
      x: N('Optional X position when creating.'), y: N('Optional Y position when creating.'),
      width: N('Optional width when creating.'), height: N('Optional height when creating.')
    }, ['jsx'])),
  tool('write_html',
    'Sanitize plain HTML/JSX and write it into a target node, new artboard, or parent container.',
    schema({
      html: S('HTML/JSX source. Sanitized before it reaches the canvas.'),
      nodeId: S('Optional existing nodeId to replace/write into.'),
      parentId: S('Optional parent nodeId to append into.'),
      name: S('Optional artboard/node label when creating.'),
      id: S('Optional explicit node id when creating.'),
      pageId: S('Target page id; defaults to the active page.'),
      x: N('Optional X position when creating.'), y: N('Optional Y position when creating.'),
      width: N('Optional width when creating.'), height: N('Optional height when creating.')
    }, ['html'])),
  tool('update_styles',
    'Apply CSS property updates (camelCase or kebab-case) to an existing nodeId.',
    schema({
      nodeId: S('Exact nodeId to update.'),
      styles: O('Object of CSS properties, e.g. { "gap": 12, "backgroundColor": "#fff" }.')
    }, ['nodeId', 'styles'])),
  tool('set_text_content',
    'Set the plain text content of an existing nodeId.',
    schema({
      nodeId: S('Exact nodeId whose text content changes.'),
      text: S('Replacement text content.')
    }, ['nodeId', 'text'])),
  tool('rename_nodes',
    'Rename one or more nodes. Accepts an updates array or a single nodeId + name.',
    schema({
      updates: A('Array of { nodeId, name } rename updates.', O('Rename entry: { nodeId, name }.')),
      nodeId: S('Single nodeId to rename (with name).'),
      name: S('New label for single-node rename.')
    }, [])),
  tool('delete_nodes',
    'Delete one or more nodes by explicit nodeIds.',
    schema({
      nodeIds: A('Array of nodeIds to delete.', S('Node id.')),
      nodeId: S('Single nodeId to delete.')
    }, [])),
  tool('duplicate_nodes',
    'Duplicate one or more nodes, optionally offsetting the copies.',
    schema({
      nodeIds: A('Array of nodeIds to duplicate.', S('Node id.')),
      nodeId: S('Single nodeId to duplicate.'),
      offsetX: N('Horizontal offset for duplicated nodes.'),
      offsetY: N('Vertical offset for duplicated nodes.'),
      dx: N('Alias for offsetX.'), dy: N('Alias for offsetY.')
    }, [])),
  tool('move_nodes',
    'Move one or more nodes to a parent/index or new x/y coordinates.',
    schema({
      nodeIds: A('Array of nodeIds to move.', S('Node id.')),
      nodeId: S('Single nodeId to move.'),
      parentId: S('Target parent nodeId.'),
      index: N('Insertion index within the parent.'),
      x: N('Target X position.'), y: N('Target Y position.'),
      offsetX: N('Relative horizontal offset.'), offsetY: N('Relative vertical offset.')
    }, [])),
  tool('finish_working_on_nodes',
    'Finish a batch of edits: clears the tracked working nodes of this session, or only the given nodeIds.',
    schema({
      nodeIds: A('Optional subset of nodeIds being finished.', S('Node id.'))
    }, [])),

  /* ── 3. Components & Shaders (6) ────────────────────────────────────── */
  tool('write_jsx_component',
    'Register or update a safe JSX component module and extract its name, props, defaults, and slots.',
    schema({
      jsx: S('Component source, e.g. export function Card({ title = "Hi" }) { return (<article>...</article>); }'),
      id: S('Optional component id.'),
      componentId: S('Alias for id.'),
      name: S('Optional component name override.'),
      props: O('Optional prop default overrides.'),
      slots: A('Optional slot names.', S('Slot name.')),
      link: { type: ['string', 'object', 'null'], description: 'Optional component link (resource/node reference).' }
    }, ['jsx'])),
  tool('get_jsx_component',
    'Read a registered component definition (jsx, props, defaults, slots, link) by id or name.',
    schema({
      componentId: S('Component id.'),
      id: S('Alias for componentId.'),
      name: S('Component name.')
    }, [])),
  tool('export_jsx_component',
    'Export a registered component as JSX source or a full component module.',
    schema({
      componentId: S('Component id.'),
      id: S('Alias for componentId.'),
      name: S('Component name.'),
      format: S('Export format.', { enum: ['jsx', 'module'] })
    }, [])),
  tool('update_props',
    'Update runtime props on a component instance node.',
    schema({
      nodeId: S('Instance nodeId.'),
      instanceId: S('Alias for nodeId.'),
      props: O('Props object to apply to the instance.')
    }, ['props'])),
  tool('reset_overrides',
    'Reset recorded overrides for a component instance (or part) nodeId.',
    schema({
      nodeId: S('Instance nodeId or part nodeId whose overrides reset.'),
      instanceId: S('Alias for nodeId. One of the two is required.')
    }, [])),
  tool('set_component_link',
    'Associate or clear a link reference on a registered component.',
    schema({
      componentId: S('Component id.'),
      id: S('Alias for componentId.'),
      name: S('Component name.'),
      link: { type: ['string', 'object', 'null'], description: 'Link reference (or null to clear).' }
    }, ['link'])),

  /* ── 4. Export (4) ──────────────────────────────────────────────────── */
  tool('get_jsx',
    'Return JSX source for a nodeId or the current canvas selection through the adapter.',
    schema({
      nodeId: S('Optional nodeId to serialize as JSX.'),
      pageId: S('Optional page id.')
    }, [])),
  tool('export_jsx',
    'Export JSX for one node, multiple nodes, or a page.',
    schema({
      nodeId: S('Optional nodeId to export.'),
      nodeIds: A('Optional array of nodeIds to export.', S('Node id.')),
      pageId: S('Optional page id to export.'),
      format: S('Optional JSX format hint.')
    }, [])),
  tool('export',
    'Export the document or selection as HTML, JSX, CSS, Tailwind, PDF, PNG, JPG, WebP, or SVG via the native export hook.',
    schema({
      format: S('Export format.', { enum: ['html', 'jsx', 'css', 'tailwind', 'pdf', 'png', 'jpg', 'jpeg', 'webp', 'svg'] }),
      nodeId: S('Optional nodeId to export.'),
      nodeIds: A('Optional multiple nodeIds to export.', S('Node id.')),
      nodes: O('Optional map of nodeId to a list of { format, scale } jobs.'),
      scale: S('Optional raster size: "2x", or a target like "512w", "512h" or "720p".', { type: ['string', 'number'] }),
      pageId: S('Optional page id to export.'),
      filename: S('Optional output filename.'),
      path: S('Optional output path.')
    }, [])),
  tool('export_combined_pdf',
    'Export multiple pages into a single combined PDF via the native PDF hook.',
    schema({
      pageIds: A('Optional page ids to combine; defaults to all pages.', S('Page id.')),
      filename: S('Optional output filename.'),
      path: S('Optional output path.')
    }, [])),

  /* ── 5. Pages (3) ───────────────────────────────────────────────────── */
  tool('create_page',
    'Create a new page with a name and optional icon/background divider settings.',
    schema({
      name: S('Page title/name.'),
      icon: S('Optional emoji or icon name.'),
      background: S('Optional page background color.'),
      divider: B('Create as a divider/organizational row.'),
      html: S('Optional initial page HTML.'),
      activate: B('Switch the active page to the new page.')
    }, ['name'])),
  tool('update_pages',
    'Update page titles, icons, backgrounds, divider flags, or HTML for existing pages.',
    schema({
      updates: A('Array of page updates with id/pageId and fields to change.', O('Page update.')),
      pages: A('Alias for updates.', O('Page update.'))
    }, [])),
  tool('arrange_pages',
    'Reorder pages and optionally remove divider rows by id.',
    schema({
      order: A('Ordered array of page ids (unlisted pages retain their relative order).', S('Page id.')),
      removeDividerIds: A('Divider page ids to remove.', S('Divider page id.'))
    }, [])),

  /* ── 6. Tokens (3) ──────────────────────────────────────────────────── */
  tool('get_tokens',
    'Read design tokens as JSON, CSS custom properties, or a Tailwind @theme block.',
    schema({
      format: S('Output format.', { enum: ['json', 'css', 'tailwind'] }),
      types: A('Optional token type filter, e.g. ["color", "spacing"].', S('Token type.')),
      namePattern: S('Optional name pattern (glob such as "color-*" or regex).')
    }, [])),
  tool('create_tokens',
    'Create one or more typed design tokens (name, type, value, description, aliasOf).',
    schema({
      tokens: A('Tokens to create.', O('Token: { name, cssVar?, type, value, description?, aliasOf? }.'))
    }, ['tokens'])),
  tool('set_tokens',
    'Update, rename, alias, or delete design tokens. A null/empty value deletes the token. A cssVar with a new name renames it.',
    schema({
      updates: A('Token updates/deletions.', O('Token update; value null/"" deletes.')),
      tokens: A('Alias for updates.', O('Token update.'))
    }, [])),

  /* ── 7. Comments (4) ────────────────────────────────────────────────── */
  tool('list_comment_threads',
    'List structured comment threads, optionally filtered by page, node, status, or author.',
    schema({
      pageId: S('Optional page id filter.'),
      nodeId: S('Optional nodeId filter.'),
      status: S('Optional status filter.', { enum: ['open', 'resolved', 'all'] }),
      author: S('Optional author filter.')
    }, [])),
  tool('get_comment_thread',
    'Get a single comment thread with all replies by thread id.',
    schema({
      threadId: S('Comment thread id.'),
      id: S('Alias for threadId.')
    }, [])),
  tool('list_comment_thread_authors',
    'List unique authors who have posted threads or replies, optionally on one page.',
    schema({
      pageId: S('Optional page id filter.')
    }, [])),
  tool('set_comment_thread_status',
    'Resolve or reopen a comment thread.',
    schema({
      threadId: S('Comment thread id.'),
      id: S('Alias for threadId.'),
      status: S('New thread status.', { enum: ['open', 'resolved'] })
    }, ['status'])),

  /* ── 8. Resources (8) ───────────────────────────────────────────────── */
  tool('list_resources',
    'List project/document resources and folders through the native resources hook.',
    schema({
      folderId: S('Optional folder/resource id.'),
      path: S('Optional folder path.'),
      includeArchived: B('Include archived resources.'),
      types: A('Optional resource type filter.', S('Resource type.'))
    }, [])),
  tool('open_file',
    'Open a resource file in Paper by resource/file id or path via the native resources hook.',
    schema({
      fileId: S('Resource/file id.'),
      resourceId: S('Alias for fileId.'),
      id: S('Alias for fileId.'),
      path: S('Optional resource path.')
    }, [])),
  tool('create_file',
    'Create a new resource file in a folder via the native resources hook.',
    schema({
      name: S('File name.'),
      folderId: S('Optional parent folder id.'),
      parentId: S('Alias for folderId.'),
      content: S('Optional file content.'),
      mimeType: S('Optional MIME type.')
    }, ['name'])),
  tool('create_folder',
    'Create a new resource folder via the native resources hook.',
    schema({
      name: S('Folder name.'),
      parentId: S('Optional parent folder id.'),
      folderId: S('Alias for parentId.')
    }, ['name'])),
  tool('rename_resource',
    'Rename a resource file or folder via the native resources hook.',
    schema({
      resourceId: S('Resource id.'),
      fileId: S('Alias for resourceId.'),
      id: S('Alias for resourceId.'),
      name: S('New resource name.'),
      newName: S('Alias for name.')
    }, [])),
  tool('move_resources',
    'Move one or more resources into a target folder.',
    schema({
      resourceIds: A('Resource ids to move.', S('Resource id.')),
      ids: A('Alias for resourceIds.', S('Resource id.')),
      targetFolderId: S('Target folder id.'),
      folderId: S('Alias for targetFolderId.')
    }, [])),
  tool('archive_resources',
    'Archive one or more resources.',
    schema({
      resourceIds: A('Resource ids to archive.', S('Resource id.')),
      ids: A('Alias for resourceIds.', S('Resource id.'))
    }, [])),
  tool('unarchive_resources',
    'Restore one or more archived resources.',
    schema({
      resourceIds: A('Resource ids to unarchive.', S('Resource id.')),
      ids: A('Alias for resourceIds.', S('Resource id.'))
    }, [])),

  /* ── 9. Guides (1) ──────────────────────────────────────────────────── */
  tool('get_guide',
    'Read local-first guidance for Paper MCP workflows, mobile status bars, components, shaders, Figma import, and image generation.',
    schema({
      topic: S(`Guide topic. Canonical topics: ${GUIDE_TOPICS.join(', ')}.`)
    }, ['topic']))
];

export const LEGACY_TOOLS = [
  tool('paper_get_tree',
    'Legacy alias: inspect the live DOM layers, artboards, components, and shaders on Paper for iPad.',
    schema({}, [])),
  tool('paper_get_selection',
    'Legacy alias: inspect the currently selected/hovered node, computed CSS, and live Apple Pencil 2 telemetry.',
    schema({}, [])),
  tool('paper_write_html',
    'Legacy alias: create or update a sanitized HTML/CSS Flexbox artboard live on the canvas.',
    schema({
      id: S('Optional artboard id.'),
      name: S('Artboard name.'),
      html: S('Sanitized HTML/JSX source.')
    }, ['name', 'html'])),
  tool('paper_update_styles',
    'Legacy alias: mutate inline CSS styles on an explicit nodeId.',
    schema({
      nodeId: S('Exact nodeId to update.'),
      styles: O('CSS property map.')
    }, ['nodeId', 'styles'])),
  tool('paper_apply_shader',
    'Legacy alias: attach a live WebGL2 Paper shader (or "none") with angle and tilt to an explicit nodeId.',
    schema({
      nodeId: S('Exact nodeId to apply the shader to.'),
      shader: S('Shader id (fluted-glass, liquid-metal, ...) or "none".'),
      angle: N('Shader direction in degrees (default 132).'),
      tilt: N('Shader tilt 0-100 (default 58).')
    }, ['nodeId', 'shader']))
];

const ALL_TOOLS = [...CANONICAL_TOOLS, ...LEGACY_TOOLS];
const TOOL_BY_NAME = new Map(ALL_TOOLS.map((item) => [item.name, item]));

export function getServerConfig() {
  return {
    instructions: MCP_INSTRUCTIONS,
    tools: [...CANONICAL_TOOLS, ...LEGACY_TOOLS]
  };
}

/* ─────────────────────────── validation helpers ─────────────────────────── */

const isPlainObject = (value) =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function matchesSchemaType(typeSpec, value) {
  const types = Array.isArray(typeSpec) ? typeSpec : [typeSpec];
  for (const type of types) {
    if (type === 'string' && typeof value === 'string') return true;
    if (type === 'number' && typeof value === 'number' && Number.isFinite(value)) return true;
    if (type === 'integer' && Number.isInteger(value)) return true;
    if (type === 'boolean' && typeof value === 'boolean') return true;
    if (type === 'array' && Array.isArray(value)) return true;
    if (type === 'object' && isPlainObject(value)) return true;
    if (type === 'null' && value === null) return true;
  }
  return false;
}

const ID_KEYS = ['id', 'nodeId', 'parentId', 'targetParentId', 'pageId', 'componentId', 'instanceId'];
const ID_LIST_KEYS = ['nodeIds', 'pageIds', 'order', 'removeDividerIds'];

/** The first id in `args` that is a reserved object key, which a saved project couldn't hold reliably */
function findReservedId(args) {
  const entries = [args, ...[args.updates, args.pages].filter(Array.isArray).flat().filter(isPlainObject)];
  const ids = entries.flatMap((entry) => ID_KEYS.map((key) => entry[key]));
  for (const key of ID_LIST_KEYS) if (Array.isArray(args[key])) ids.push(...args[key]);
  return ids.find(isReservedId);
}

function validateToolArguments(toolDef, rawArgs) {
  const args = rawArgs === undefined || rawArgs === null ? {} : rawArgs;
  if (typeof args !== 'object' || Array.isArray(args)) return 'Arguments must be a JSON object.';
  const properties = toolDef.inputSchema.properties || {};
  for (const key of toolDef.inputSchema.required || []) {
    const spec = properties[key];
    if (!(key in args) || args[key] === undefined) return `Missing required argument "${key}".`;
    if (args[key] === null) {
      const types = spec && spec.type ? (Array.isArray(spec.type) ? spec.type : [spec.type]) : [];
      if (!types.includes('null')) return `Missing required argument "${key}".`;
      continue;
    }
    if (spec && (spec.type === 'string' || (Array.isArray(spec.type) && spec.type.includes('string')))) {
      if (typeof args[key] === 'string' && args[key].trim() === '') {
        return `Argument "${key}" must not be empty.`;
      }
    }
  }
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined || value === null) continue;
    const spec = properties[key];
    if (!spec || !spec.type) continue;
    if (!matchesSchemaType(spec.type, value)) {
      const expected = Array.isArray(spec.type) ? spec.type.join(' or ') : spec.type;
      return `Argument "${key}" must be of type ${expected}.`;
    }
    if (Array.isArray(spec.enum) && !spec.enum.includes(value)) {
      return `Argument "${key}" must be one of: ${spec.enum.join(', ')}.`;
    }
  }
  const reserved = findReservedId(args);
  if (reserved !== undefined) return `"${String(reserved).trim()}" is a reserved name and can't be used as an id.`;
  return null;
}

function okResult(value) {
  let text;
  if (typeof value === 'string') text = value;
  else if (value === undefined) text = 'OK';
  else {
    try { text = JSON.stringify(value, null, 2); } catch { text = String(value); }
  }
  return { content: [{ type: 'text', text }] };
}

function errorResult(message) {
  return { isError: true, content: [{ type: 'text', text: String(message) }] };
}

function formatHookOutput(result) {
  if (result === undefined) return okResult({ ok: true });
  if (result && typeof result === 'object' && Array.isArray(result.content)) return result;
  if (result && typeof result === 'object' && typeof result.base64 === 'string' && typeof result.mimeType === 'string' && result.mimeType.startsWith('image/')) {
    return {
      content: [
        { type: 'image', data: result.base64, mimeType: result.mimeType },
        { type: 'text', text: JSON.stringify({ ok: true, mimeType: result.mimeType, bytes: result.base64.length }) }
      ]
    };
  }
  if (typeof result === 'string') return okResult(result);
  return okResult(result);
}

function mutationFailure(result) {
  if (result === false || result === null) return 'Operation failed.';
  if (result && typeof result === 'object' && result.ok === false) {
    return String(result.error || result.message || 'Operation failed.');
  }
  return null;
}

function getFailure(result) {
  if (result && typeof result === 'object' && result.ok === false) {
    return String(result.error || result.message || 'Operation failed.');
  }
  return null;
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function stripTags(html) {
  return String(html ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function getHook(adapter, names) {
  if (!adapter) return null;
  const containers = [adapter];
  if (adapter.hooks && typeof adapter.hooks === 'object') containers.push(adapter.hooks);
  if (adapter.bridge && typeof adapter.bridge === 'object') containers.push(adapter.bridge);
  for (const container of containers) {
    for (const name of names) {
      if (typeof container[name] === 'function') return { fn: container[name], thisArg: container, name };
    }
  }
  return null;
}

function invokeHook(hook, args, sessionId) {
  const result = hook.fn.call(hook.thisArg, args, sessionId);
  if (result && typeof result.then === 'function') {
    throw new Error(`Adapter hook "${hook.name}" returned a Promise; the MCP dispatcher is synchronous.`);
  }
  return result;
}

function flattenTree(tree) {
  const nodes = [];
  const visit = (node, depth) => {
    if (node == null) return;
    if (typeof node === 'string') { try { visit(JSON.parse(node), depth); } catch { /* ignore */ } return; }
    if (Array.isArray(node)) { for (const child of node) visit(child, depth); return; }
    if (typeof node !== 'object') return;
    if (Array.isArray(node.nodes) && !node.nodeId && !node.id && !node.children) {
      for (const item of node.nodes) visit(item, depth);
      return;
    }
    if (node.nodeId || node.id || node.label || node.tag || node.type) {
      nodes.push({ ...node, depth: node.depth ?? depth });
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) visit(child, depth + 1);
    }
    if (Array.isArray(node.layers)) {
      for (const child of node.layers) visit(child, depth + 1);
    }
  };
  visit(tree, 0);
  return nodes;
}

function getTreeFromAdapter(adapter, sessionId, args = {}, hookNames = null) {
  const hook = getHook(adapter, hookNames || ['getTree', 'get_tree']);
  if (hook) {
    const result = invokeHook(hook, args, sessionId);
    if (typeof result === 'string') {
      try { return JSON.parse(result); } catch { return result; }
    }
    return result;
  }
  if (adapter && adapter.tree) return adapter.tree;
  if (adapter && adapter.nodes instanceof Map) return [...adapter.nodes.values()];
  if (adapter && adapter.nodes && typeof adapter.nodes === 'object') return Object.values(adapter.nodes);
  return null;
}

function extractNodeId(result, fallback = null) {
  if (typeof result === 'string') {
    if (/^[A-Za-z0-9_.:-]+$/.test(result) && !result.includes(' ')) return result;
    return fallback || null;
  }
  if (result && typeof result === 'object') {
    for (const key of ['nodeId', 'id', 'artifactId', 'instanceId']) {
      if (typeof result[key] === 'string' && result[key].trim()) return result[key];
    }
    if (result.node && typeof result.node === 'object') {
      if (typeof result.node.nodeId === 'string') return result.node.nodeId;
      if (typeof result.node.id === 'string') return result.node.id;
    }
    if (Array.isArray(result.nodeIds) && typeof result.nodeIds[0] === 'string') return result.nodeIds[0];
  }
  return fallback || null;
}

function pageSummary(page) {
  return {
    id: page.id,
    title: page.title,
    icon: page.icon ?? null,
    divider: Boolean(page.divider),
    background: page.background ?? null
  };
}

function normalizeNodeIds(args) {
  const ids = [];
  if (Array.isArray(args.nodeIds)) {
    for (const id of args.nodeIds) if (nonEmptyString(id)) ids.push(String(id).trim());
  }
  if (nonEmptyString(args.nodeId)) ids.push(String(args.nodeId).trim());
  return [...new Set(ids)];
}

function normalizeComponentIdentifier(args) {
  for (const key of ['componentId', 'id', 'name']) {
    if (nonEmptyString(args[key])) return String(args[key]).trim();
  }
  return null;
}

/* ─────────────────────────── dispatcher ─────────────────────────── */

export function createMcpDispatcher(adapter = {}) {
  const sessions = new Map();
  let fallbackDoc = null;

  function sessionState(sessionId) {
    const key = sessionId == null ? 'default' : String(sessionId);
    let state = sessions.get(key);
    if (!state) {
      state = { workingNodes: new Set(), nodes: new Map(), seq: 0 };
      sessions.set(key, state);
    }
    return state;
  }

  function resolveDocument(sessionId) {
    if (adapter) {
      if (typeof adapter.getDocument === 'function') {
        const doc = adapter.getDocument(sessionId);
        if (doc && typeof doc.getPage === 'function') return doc;
      }
      if (adapter.document && typeof adapter.document.getPage === 'function') return adapter.document;
      if (adapter.doc && typeof adapter.doc.getPage === 'function') return adapter.doc;
      if (typeof adapter.getPage === 'function' && typeof adapter.getTokens === 'function') return adapter;
      if (typeof adapter.getPage === 'function' && Array.isArray(adapter.pages)) return adapter;
    }
    if (!fallbackDoc) fallbackDoc = new PaperDocument();
    return fallbackDoc;
  }

  function nextLocalId(state, prefix = 'mcp') {
    let n = state.seq + 1;
    while (state.nodes.has(`${prefix}-${n}`)) n += 1;
    state.seq = n;
    return `${prefix}-${n}`;
  }

  function buildBasicInfo(doc, state) {
    const info = {
      ok: true,
      app: 'Paper for iPad',
      name: doc.name,
      theme: doc.theme,
      activePage: doc.activePageId,
      pages: (doc.pages || []).map(pageSummary),
      counts: {
        pages: (doc.pages || []).length,
        tokens: (doc.tokens || []).length,
        components: doc.components ? doc.components.size : 0,
        commentThreads: doc.commentThreads ? doc.commentThreads.size : 0
      },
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

  function lookupNode(nodeId, state, sessionId) {
    if (adapter) {
      if (adapter.nodes instanceof Map && adapter.nodes.has(nodeId)) return adapter.nodes.get(nodeId);
      if (adapter.nodes && typeof adapter.nodes === 'object' && !(adapter.nodes instanceof Map)
        && Object.prototype.hasOwnProperty.call(adapter.nodes, nodeId)) {
        return adapter.nodes[nodeId];
      }
      const getNode = getHook(adapter, ['getNode']);
      if (getNode) {
        const result = invokeHook(getNode, nodeId, sessionId);
        if (result !== undefined && result !== null) return result;
      }
      const infoHook = getHook(adapter, ['getNodeInfo']);
      if (infoHook) {
        const result = invokeHook(infoHook, { nodeId }, sessionId);
        if (result !== undefined && result !== null) return result;
      }
    }
    if (state.nodes.has(nodeId)) return state.nodes.get(nodeId);
    const tree = getTreeFromAdapter(adapter, sessionId, {});
    if (tree) {
      const flat = flattenTree(tree);
      const found = flat.find((node) => (node.nodeId || node.id) === nodeId);
      if (found) return found;
    }
    return null;
  }

  function rememberSyntheticNode(state, id, details = {}) {
    const existing = state.nodes.get(id);
    if (existing) {
      Object.assign(existing, details, { nodeId: id, id });
      return existing;
    }
    const node = {
      nodeId: id,
      id,
      label: details.label || details.name || id,
      name: details.name || details.label || id,
      tag: details.tag || 'div',
      type: details.type || 'node',
      pageId: details.pageId || null,
      parentId: details.parentId || null,
      text: details.text || '',
      html: details.html || '',
      styles: details.styles || {},
      props: details.props || {},
      children: details.children || [],
      ...details,
      nodeId: id,
      id
    };
    state.nodes.set(id, node);
    return node;
  }

  function appendHtmlToDoc(doc, args, safeHtml, state) {
    const pageId = args.pageId || doc.activePageId;
    const page = doc.getPage(pageId);
    if (!page) throw new Error(`Unknown page: ${pageId}`);
    if (page.divider) throw new Error(`"${page.title}" is a divider, not a page.`);
    const id = nonEmptyString(args.id) ? args.id.trim()
      : (nonEmptyString(args.nodeId) ? args.nodeId.trim() : nextLocalId(state, 'mcp'));
    const name = nonEmptyString(args.name) ? args.name.trim() : 'MCP Artboard';
    const x = Number.isFinite(Number(args.x)) ? Number(args.x) : 60;
    const y = Number.isFinite(Number(args.y)) ? Number(args.y) : 60;
    const width = Number.isFinite(Number(args.width)) ? Number(args.width) : 340;
    const minHeight = Number.isFinite(Number(args.height)) ? Number(args.height) : 120;
    const background = typeof args.background === 'string' && args.background ? args.background : '#FFFFFF';
    const snippet = `<article class="paper-artboard" data-node-id="${escapeHtml(id)}" data-label="${escapeHtml(name)}" style="left: ${x}px; top: ${y}px; width: ${width}px; min-height: ${minHeight}px; background-color: ${escapeHtml(background)}; border-radius: 16px; padding: 16px; display: flex; flex-direction: column; gap: 10px;">${safeHtml}</article>`;
    const current = typeof page.html === 'string' ? page.html : '';
    doc.setPageHtml(page.id, current.trim() ? `${current}\n${snippet}` : snippet);
    rememberSyntheticNode(state, id, {
      label: name,
      name,
      tag: 'article',
      type: 'artboard',
      pageId: page.id,
      parentId: args.parentId ?? null,
      html: safeHtml,
      text: stripTags(safeHtml)
    });
    return { ok: true, nodeId: id, id, name, pageId: page.id, html: safeHtml };
  }

  function finalizeWriteResult(result, args, safeHtml, state) {
    const failure = mutationFailure(result);
    if (failure) return errorResult(failure);
    const id = extractNodeId(result, nonEmptyString(args.nodeId) ? args.nodeId.trim()
      : (nonEmptyString(args.id) ? args.id.trim() : null));
    if (id) {
      state.workingNodes.add(id);
      rememberSyntheticNode(state, id, {
        label: args.name || id,
        name: args.name || id,
        tag: 'div',
        html: safeHtml,
        text: stripTags(safeHtml),
        pageId: args.pageId || null,
        parentId: args.parentId || null
      });
    }
    if (typeof result === 'string') {
      if (id) return okResult({ ok: true, nodeId: id, id, name: args.name || null, html: safeHtml });
      return okResult(result);
    }
    if (result && typeof result === 'object') return okResult(result);
    return okResult({ ok: true, nodeId: id, id, name: args.name || null, html: safeHtml });
  }

  function callLegacyBridge(fn, thisArg, argsList) {
    const result = fn.apply(thisArg, argsList);
    if (result && typeof result.then === 'function') {
      throw new Error('Legacy adapter bridge returned a Promise; the MCP dispatcher is synchronous.');
    }
    return result;
  }

  function runTool(name, args, sessionId, state, doc) {
    const fail = (message) => errorResult(message);

    /* ── Inspection ─────────────────────────────────────────────────── */

    if (name === 'get_basic_info') {
      const hook = getHook(adapter, ['getBasicInfo']);
      const base = buildBasicInfo(doc, state);
      if (hook) {
        const result = invokeHook(hook, args, sessionId);
        const failure = mutationFailure(result);
        if (failure) return fail(failure);
        if (typeof result === 'string') return okResult(result);
        if (result && typeof result === 'object' && !Array.isArray(result)) {
          return okResult({ ...base, ...result, workingNodes: [...state.workingNodes] });
        }
      }
      return okResult(base);
    }

    if (name === 'get_node_info') {
      const nodeId = args.nodeId.trim();
      const hook = getHook(adapter, ['getNodeInfo', 'get_node_info']);
      let info;
      if (hook) {
        info = invokeHook(hook, { nodeId, includeStyles: Boolean(args.includeStyles) }, sessionId);
        const failure = getFailure(info);
        if (failure) return fail(failure);
      } else {
        info = lookupNode(nodeId, state, sessionId);
      }
      if (info === undefined || info === null || info === false) return fail(`Node not found: ${nodeId}`);
      if (typeof info === 'string') return okResult(info);
      return okResult(info);
    }

    if (name === 'get_children') {
      const nodeId = args.nodeId.trim();
      const hook = getHook(adapter, ['getChildren', 'get_children']);
      if (hook) {
        const result = invokeHook(hook, { ...args, nodeId }, sessionId);
        const failure = getFailure(result);
        if (failure) return fail(failure);
        if (result === undefined || result === null || result === false) return fail(`Node not found: ${nodeId}`);
        return okResult(result);
      }
      const node = lookupNode(nodeId, state, sessionId);
      if (!node) return fail(`Node not found: ${nodeId}`);
      const children = Array.isArray(node.children) ? node.children : [];
      return okResult({ nodeId, children });
    }

    if (name === 'get_tree_summary') {
      const hook = getHook(adapter, ['getTreeSummary', 'get_tree_summary']);
      if (hook) {
        const result = invokeHook(hook, args, sessionId);
        const failure = getFailure(result);
        if (failure) return fail(failure);
        if (result === undefined) return okResult(buildBasicInfo(doc, state));
        return okResult(result);
      }
      const tree = getTreeFromAdapter(adapter, sessionId, args, ['getTree', 'get_tree']);
      if (tree) return okResult(tree);
      return okResult({
        ok: true,
        page: doc.activePageId,
        pages: doc.pages.map(pageSummary),
        components: doc.listComponents().map((comp) => ({ id: comp.id, name: comp.name, slots: comp.slots })),
        counts: {
          pages: doc.pages.length,
          tokens: doc.tokens.length,
          components: doc.components.size,
          comments: doc.commentThreads.size
        }
      });
    }

    if (name === 'find_nodes') {
      const query = args.query.trim();
      const hook = getHook(adapter, ['findNodes', 'find_nodes']);
      if (hook) {
        const result = invokeHook(hook, args, sessionId);
        const failure = getFailure(result);
        if (failure) return fail(failure);
        return okResult(result === undefined ? { query, matches: [] } : result);
      }
      const tree = getTreeFromAdapter(adapter, sessionId, args);
      if (!tree) return fail('find_nodes is unavailable: adapter.findNodes or adapter.getTree is required.');
      const flat = flattenTree(tree);
      const q = query.toLowerCase();
      const tagFilter = nonEmptyString(args.tag) ? args.tag.trim().toLowerCase() : null;
      const typeFilter = nonEmptyString(args.type) ? args.type.trim().toLowerCase() : null;
      const shaderFilter = nonEmptyString(args.shader) ? args.shader.trim() : null;
      let matches = flat.filter((node) => {
        if (tagFilter && String(node.tag || '').toLowerCase() !== tagFilter) return false;
        if (typeFilter && String(node.type || node.kind || '').toLowerCase() !== typeFilter) return false;
        if (shaderFilter && String(node.shader || '') !== shaderFilter) return false;
        const hay = [node.nodeId, node.id, node.label, node.name, node.text, node.tag, node.type, node.kind, node.shader]
          .filter((v) => v != null).join(' ').toLowerCase();
        return hay.includes(q);
      });
      if (Number.isFinite(Number(args.limit)) && Number(args.limit) > 0) {
        matches = matches.slice(0, Math.floor(Number(args.limit)));
      }
      return okResult({ query: args.query, count: matches.length, matches });
    }

    if (name === 'get_selection') {
      const hook = getHook(adapter, ['getSelection', 'get_selection']);
      if (hook) {
        const result = invokeHook(hook, args, sessionId);
        const failure = getFailure(result);
        if (failure) return fail(failure);
        return formatHookOutput(result);
      }
      const selected = adapter && adapter.selection !== undefined ? adapter.selection : null;
      return okResult({
        ok: true,
        page: doc.activePageId,
        selected,
        selection: selected,
        workingNodes: [...state.workingNodes]
      });
    }

    if (name === 'get_computed_styles') {
      const nodeId = args.nodeId.trim();
      const hook = getHook(adapter, ['getComputedStyles', 'get_computed_styles', 'getStyles']);
      if (hook) {
        const result = invokeHook(hook, { nodeId, properties: args.properties }, sessionId);
        const failure = getFailure(result);
        if (failure) return fail(failure);
        if (result === undefined || result === null) return fail(`Node not found: ${nodeId}`);
        return okResult(result);
      }
      const node = lookupNode(nodeId, state, sessionId);
      if (!node) return fail(`Node not found: ${nodeId}`);
      let styles = node.computedStyles || node.styles;
      if (!styles || typeof styles !== 'object') styles = {};
      if (Array.isArray(args.properties) && args.properties.length) {
        const filtered = {};
        for (const property of args.properties) {
          if (typeof property !== 'string') continue;
          if (Object.prototype.hasOwnProperty.call(styles, property)) filtered[property] = styles[property];
        }
        styles = filtered;
      }
      return okResult({ nodeId, styles });
    }

    if (name === 'get_fill_image') {
      const nodeId = args.nodeId.trim();
      const hook = getHook(adapter, ['getFillImage', 'get_fill_image']);
      if (hook) {
        const result = invokeHook(hook, { nodeId, includeData: args.includeData }, sessionId);
        const failure = getFailure(result);
        if (failure) return fail(failure);
        if (result !== undefined && result !== null && result !== false) return okResult(result);
      }
      const node = lookupNode(nodeId, state, sessionId);
      if (!node) return fail(`Node not found: ${nodeId}`);
      const image = node.fillImage ?? (node.fill && node.fill.image) ?? null;
      return okResult({ nodeId, image });
    }

    if (name === 'get_screenshot') {
      const hook = getHook(adapter, ['getScreenshot', 'get_screenshot']);
      if (!hook) return fail('get_screenshot is unavailable: adapter.getScreenshot hook is required.');
      const result = invokeHook(hook, args, sessionId);
      const failure = mutationFailure(result);
      if (failure) return fail(failure);
      if (result === undefined) return okResult({ ok: true, format: args.format || 'png' });
      return formatHookOutput(result);
    }

    if (name === 'get_font_family_info') {
      const hook = getHook(adapter, ['getFontFamilyInfo', 'get_font_family_info']);
      if (hook) {
        const result = invokeHook(hook, args, sessionId);
        const failure = getFailure(result);
        if (failure) return fail(failure);
        return okResult(result === undefined ? { ok: true } : result);
      }
      return okResult({
        ok: true,
        requested: args.fontFamily || args.family || null,
        fontFamilies: ['-apple-system', 'SF Pro Text', 'SF Pro Display', 'New York', 'SF Mono', 'Georgia', 'Inter']
      });
    }

    /* ── Creation & Mutation ────────────────────────────────────────── */

    if (name === 'create_artboard') {
      const hook = getHook(adapter, ['createArtboard', 'create_artboard']);
      if (hook) {
        const result = invokeHook(hook, args, sessionId);
        const failure = mutationFailure(result);
        if (failure) return fail(failure);
        const id = extractNodeId(result, nonEmptyString(args.id) ? args.id.trim() : null);
        if (id) {
          state.workingNodes.add(id);
          if (!state.nodes.has(id)) {
            rememberSyntheticNode(state, id, {
              label: args.name,
              name: args.name,
              tag: 'article',
              type: 'artboard',
              pageId: args.pageId || doc.activePageId,
              parentId: args.parentId ?? null,
              html: '',
              styles: { left: args.x, top: args.y, width: args.width, height: args.height }
            });
          }
        }
        if (typeof result === 'string') return okResult({ ok: true, nodeId: id, id, name: args.name });
        if (result && typeof result === 'object') return okResult(result);
        return okResult({ ok: true, nodeId: id, id, name: args.name });
      }
      let safeHtml = '';
      if (typeof args.html === 'string' && args.html.trim()) {
        try { safeHtml = jsxToSafeHtml(args.html, { components: doc.listComponents(), slotMarkers: Boolean(adapter?.slotMarkers) }); }
        catch (err) { return fail(`Invalid artboard HTML: ${err.message}`); }
      }
      const info = appendHtmlToDoc(doc, args, safeHtml, state);
      state.workingNodes.add(info.nodeId);
      return okResult(info);
    }

    if (name === 'write_jsx') {
      let safeHtml;
      try {
        safeHtml = jsxToSafeHtml(args.jsx, { components: doc.listComponents(), slotMarkers: Boolean(adapter?.slotMarkers) });
      } catch (err) {
        return fail(`Invalid JSX: ${err.message}`);
      }
      const payload = { ...args, html: safeHtml };
      let hook = getHook(adapter, ['writeJsx', 'write_jsx']);
      let result;
      if (hook) result = invokeHook(hook, payload, sessionId);
      else {
        hook = getHook(adapter, ['writeHtml', 'write_html']);
        if (hook) result = invokeHook(hook, payload, sessionId);
        else {
          const info = appendHtmlToDoc(doc, args, safeHtml, state);
          state.workingNodes.add(info.nodeId);
          return okResult(info);
        }
      }
      return finalizeWriteResult(result, args, safeHtml, state);
    }

    if (name === 'write_html') {
      let safeHtml;
      try {
        safeHtml = jsxToSafeHtml(args.html, { components: doc.listComponents(), slotMarkers: Boolean(adapter?.slotMarkers) });
      } catch (err) {
        return fail(`Invalid HTML: ${err.message}`);
      }
      const payload = { ...args, html: safeHtml };
      const hook = getHook(adapter, ['writeHtml', 'write_html']);
      if (!hook) {
        const info = appendHtmlToDoc(doc, args, safeHtml, state);
        state.workingNodes.add(info.nodeId);
        return okResult(info);
      }
      const result = invokeHook(hook, payload, sessionId);
      return finalizeWriteResult(result, args, safeHtml, state);
    }

    if (name === 'update_styles') {
      const nodeId = args.nodeId.trim();
      if (!isPlainObject(args.styles) || Object.keys(args.styles).length === 0) {
        return fail('Argument "styles" must be a non-empty object of CSS properties.');
      }
      const hook = getHook(adapter, ['updateStyles', 'update_styles', 'applyStyles']);
      if (hook) {
        const result = invokeHook(hook, { nodeId, styles: args.styles }, sessionId);
        const failure = mutationFailure(result);
        if (failure) return fail(failure);
        state.workingNodes.add(nodeId);
        if (typeof result === 'string') return okResult(result);
        if (result && typeof result === 'object') return okResult(result);
        return okResult({ ok: true, nodeId, styles: args.styles });
      }
      const node = state.nodes.get(nodeId);
      if (!node) return fail(`Node not found: ${nodeId}`);
      node.styles = { ...(node.styles || {}), ...args.styles };
      state.workingNodes.add(nodeId);
      return okResult({ ok: true, nodeId, styles: node.styles });
    }

    if (name === 'set_text_content') {
      const nodeId = args.nodeId.trim();
      const text = args.text;
      const hook = getHook(adapter, ['setTextContent', 'set_text_content', 'setText']);
      if (hook) {
        const result = invokeHook(hook, { nodeId, text }, sessionId);
        const failure = mutationFailure(result);
        if (failure) return fail(failure);
        state.workingNodes.add(nodeId);
        if (typeof result === 'string') return okResult(result);
        if (result && typeof result === 'object') return okResult(result);
        return okResult({ ok: true, nodeId, text });
      }
      const node = state.nodes.get(nodeId);
      if (!node) return fail(`Node not found: ${nodeId}`);
      node.text = text;
      node.textContent = text;
      state.workingNodes.add(nodeId);
      return okResult({ ok: true, nodeId, text });
    }

    if (name === 'rename_nodes') {
      const updates = [];
      if (Array.isArray(args.updates)) {
        for (const entry of args.updates) {
          if (!isPlainObject(entry)) return fail('Each rename update must be an object with nodeId and name.');
          const nodeId = entry.nodeId ?? entry.id;
          const label = entry.name ?? entry.label ?? entry.title;
          if (!nonEmptyString(nodeId) || typeof label !== 'string') return fail('Each rename update needs a nodeId and name.');
          updates.push({ nodeId: String(nodeId).trim(), name: label });
        }
      } else if (nonEmptyString(args.nodeId) || nonEmptyString(args.id)) {
        const nodeId = args.nodeId ?? args.id;
        const label = args.name ?? args.label;
        if (typeof label !== 'string') return fail('rename_nodes requires nodeId and name.');
        updates.push({ nodeId: String(nodeId).trim(), name: label });
      }
      if (!updates.length) return fail('rename_nodes requires an updates array or nodeId + name.');

      const hook = getHook(adapter, ['renameNodes', 'rename_nodes']);
      if (hook) {
        const result = invokeHook(hook, { updates }, sessionId);
        const failure = mutationFailure(result);
        if (failure) return fail(failure);
        for (const entry of updates) {
          state.workingNodes.add(entry.nodeId);
          const synthetic = state.nodes.get(entry.nodeId);
          if (synthetic) { synthetic.label = entry.name; synthetic.name = entry.name; }
        }
        if (typeof result === 'string') return okResult(result);
        if (result && typeof result === 'object') return okResult(result);
        return okResult({ ok: true, renamed: updates.map((u) => u.nodeId), updates });
      }
      let allKnown = true;
      for (const entry of updates) {
        const node = state.nodes.get(entry.nodeId);
        if (!node) { allKnown = false; break; }
        node.label = entry.name;
        node.name = entry.name;
        state.workingNodes.add(entry.nodeId);
      }
      if (!allKnown) return fail('rename_nodes requires adapter.renameNodes or known in-memory nodes.');
      return okResult({ ok: true, renamed: updates.map((u) => u.nodeId), updates });
    }

    if (name === 'delete_nodes') {
      const nodeIds = normalizeNodeIds(args);
      if (!nodeIds.length) return fail('delete_nodes requires nodeIds or nodeId.');
      const hook = getHook(adapter, ['deleteNodes', 'delete_nodes']);
      if (hook) {
        const result = invokeHook(hook, { ...args, nodeIds }, sessionId);
        const failure = mutationFailure(result);
        if (failure) return fail(failure);
        for (const id of nodeIds) {
          state.workingNodes.delete(id);
          state.nodes.delete(id);
        }
        if (typeof result === 'string') return okResult(result);
        if (result && typeof result === 'object') return okResult(result);
        return okResult({ ok: true, deleted: nodeIds });
      }
      const known = nodeIds.every((id) => state.nodes.has(id));
      if (!known) return fail('delete_nodes requires adapter.deleteNodes or known in-memory nodes.');
      for (const id of nodeIds) {
        state.workingNodes.delete(id);
        state.nodes.delete(id);
      }
      return okResult({ ok: true, deleted: nodeIds });
    }

    if (name === 'duplicate_nodes') {
      const nodeIds = normalizeNodeIds(args);
      if (!nodeIds.length) return fail('duplicate_nodes requires nodeIds or nodeId.');
      const hook = getHook(adapter, ['duplicateNodes', 'duplicate_nodes']);
      if (hook) {
        const result = invokeHook(hook, { ...args, nodeIds }, sessionId);
        const failure = mutationFailure(result);
        if (failure) return fail(failure);
        const created = [];
        if (result && typeof result === 'object') {
          if (Array.isArray(result.nodeIds)) {
            for (const id of result.nodeIds) if (typeof id === 'string') created.push(id);
          }
          if (!created.length && typeof result.nodeId === 'string') created.push(result.nodeId);
          if (!created.length && typeof result.id === 'string') created.push(result.id);
        } else if (typeof result === 'string' && !result.includes(' ')) {
          created.push(result);
        }
        for (const id of created) state.workingNodes.add(id);
        if (typeof result === 'string') return okResult(result);
        if (result && typeof result === 'object') return okResult(result);
        return okResult({ ok: true, duplicated: nodeIds, nodeIds: created });
      }
      const newIds = [];
      for (const id of nodeIds) {
        const original = state.nodes.get(id);
        if (!original) return fail(`Node not found: ${id}`);
        const copyId = nextLocalId(state, `${id}-copy`);
        const copy = JSON.parse(JSON.stringify(original));
        copy.nodeId = copyId;
        copy.id = copyId;
        copy.label = `${original.label || original.name || id} Copy`;
        copy.name = copy.label;
        state.nodes.set(copyId, copy);
        state.workingNodes.add(copyId);
        newIds.push(copyId);
      }
      return okResult({ ok: true, duplicated: nodeIds, nodeIds: newIds });
    }

    if (name === 'move_nodes') {
      const nodeIds = normalizeNodeIds(args);
      if (!nodeIds.length) return fail('move_nodes requires nodeIds or nodeId.');
      const targetParent = args.parentId ?? args.targetParentId;
      const hasPlacement = targetParent !== undefined || args.index !== undefined
        || args.x !== undefined || args.y !== undefined
        || args.offsetX !== undefined || args.offsetY !== undefined;
      if (!hasPlacement) return fail('move_nodes requires parentId, index, x, y, offsetX, or offsetY.');
      const hook = getHook(adapter, ['moveNodes', 'move_nodes']);
      if (hook) {
        const result = invokeHook(hook, { ...args, nodeIds }, sessionId);
        const failure = mutationFailure(result);
        if (failure) return fail(failure);
        for (const id of nodeIds) state.workingNodes.add(id);
        if (typeof result === 'string') return okResult(result);
        if (result && typeof result === 'object') return okResult(result);
        return okResult({ ok: true, moved: nodeIds });
      }
      for (const id of nodeIds) {
        const node = state.nodes.get(id);
        if (!node) return fail(`Node not found: ${id}`);
        if (targetParent !== undefined) node.parentId = targetParent;
        if (args.index !== undefined) node.index = args.index;
        if (args.x !== undefined) node.x = args.x;
        if (args.y !== undefined) node.y = args.y;
        if (args.offsetX !== undefined) node.x = (Number(node.x) || 0) + Number(args.offsetX);
        if (args.offsetY !== undefined) node.y = (Number(node.y) || 0) + Number(args.offsetY);
        state.workingNodes.add(id);
      }
      return okResult({ ok: true, moved: nodeIds });
    }

    if (name === 'finish_working_on_nodes') {
      const only = Array.isArray(args.nodeIds) ? new Set(normalizeNodeIds(args)) : null;
      const finished = [...state.workingNodes].filter((id) => !only || only.has(id));
      const clearFinished = () => finished.forEach((id) => state.workingNodes.delete(id));
      const hook = getHook(adapter, ['finishWorkingOnNodes', 'finish_working_on_nodes']);
      if (hook) {
        const result = invokeHook(hook, { ...args, nodeIds: finished }, sessionId);
        const failure = mutationFailure(result);
        if (failure) return fail(failure);
        if (result && typeof result === 'object' && result.ok === true) {
          clearFinished();
          return okResult({ ...result, finished, count: finished.length });
        }
      }
      clearFinished();
      return okResult({ ok: true, finished, count: finished.length });
    }

    /* ── Components & Shaders ───────────────────────────────────────── */

    if (name === 'write_jsx_component') {
      const source = args.jsx;
      const moduleLike = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+[A-Za-z_$][\w$]*\s*\(/.test(source.trim())
        || /^(?:export\s+)?(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=/.test(source.trim());
      let parsed;
      try {
        if (moduleLike) {
          parsed = parseJsxComponentModule(source);
        } else if (nonEmptyString(args.name)) {
          parseJsxToAst(source);
          parsed = {
            name: args.name.trim(),
            props: [],
            propNames: [],
            defaults: {},
            propDefs: [],
            jsx: source.trim()
          };
        } else {
          throw new Error('Component source must be a function module or provide a name for a raw JSX template.');
        }
      } catch (err) {
        return fail(`Invalid component source: ${err.message}`);
      }

      const identifier = args.id || args.componentId || args.name || parsed.name;
      const existedBefore = Boolean(doc.getComponent(identifier));
      let comp;
      try {
        comp = doc.upsertComponent({
          id: args.id || args.componentId,
          name: args.name || parsed.name,
          jsx: parsed.jsx,
          props: { ...parsed.defaults, ...(isPlainObject(args.props) ? args.props : {}) },
          slots: args.slots,
          link: args.link
        });
      } catch (err) {
        return fail(`Could not register component: ${err.message}`);
      }
      const hook = getHook(adapter, ['writeJsxComponent', 'write_jsx_component']);
      if (hook) {
        try {
          const result = invokeHook(hook, {
            ...args,
            componentId: comp.id,
            id: comp.id,
            name: comp.name,
            jsx: comp.jsx,
            props: comp.props,
            slots: comp.slots
          }, sessionId);
          const failure = mutationFailure(result);
          if (failure) {
            if (!existedBefore) doc.removeComponent(comp.id);
            return fail(failure);
          }
        } catch (err) {
          if (!existedBefore) doc.removeComponent(comp.id);
          return fail(err.message);
        }
      }
      return okResult({
        ok: true,
        componentId: comp.id,
        id: comp.id,
        name: comp.name,
        props: comp.props,
        defaultProps: parsed.defaults,
        propNames: parsed.propNames,
        slots: comp.slots,
        jsx: comp.jsx,
        link: comp.link
      });
    }

    if (name === 'get_jsx_component') {
      const identifier = normalizeComponentIdentifier(args);
      if (!identifier) return fail('get_jsx_component requires componentId, id, or name.');
      const comp = doc.getComponent(identifier);
      if (comp) {
        return okResult({
          ok: true,
          componentId: comp.id,
          id: comp.id,
          name: comp.name,
          jsx: comp.jsx,
          props: comp.props,
          slots: comp.slots,
          link: comp.link
        });
      }
      const hook = getHook(adapter, ['getJsxComponent', 'get_jsx_component']);
      if (hook) {
        const result = invokeHook(hook, { ...args, componentId: identifier }, sessionId);
        const failure = getFailure(result);
        if (failure) return fail(failure);
        if (result !== undefined && result !== null && result !== false) return okResult(result);
      }
      return fail(`Component not found: ${identifier}`);
    }

    if (name === 'export_jsx_component') {
      const identifier = normalizeComponentIdentifier(args);
      if (!identifier) return fail('export_jsx_component requires componentId, id, or name.');
      const comp = doc.getComponent(identifier);
      const hook = getHook(adapter, ['exportJsxComponent', 'export_jsx_component']);
      if (hook) {
        const result = invokeHook(hook, {
          ...args,
          componentId: comp ? comp.id : identifier,
          name: comp ? comp.name : args.name
        }, sessionId);
        const failure = mutationFailure(result);
        if (failure) return fail(failure);
        if (result !== undefined) return formatHookOutput(result);
      }
      if (!comp) return fail(`Component not found: ${identifier}`);
      if (args.format === 'module') {
        const params = Object.entries(comp.props || {})
          .filter(([key]) => /^[A-Za-z_$][\w$]*$/.test(key)) // Anything else can't be destructured, or used in the template
          .map(([key, value]) => (value === undefined ? key : `${key} = ${JSON.stringify(value)}`));
        const param = params.length ? `{ ${params.join(', ')} }` : '';
        return okResult(`export function ${comp.name}(${param}) {\n  return (\n    ${comp.jsx}\n  );\n}`);
      }
      return okResult(comp.jsx);
    }

    if (name === 'update_props') {
      const nodeId = nonEmptyString(args.nodeId) ? args.nodeId.trim()
        : (nonEmptyString(args.instanceId) ? args.instanceId.trim() : null);
      if (!nodeId) return fail('update_props requires nodeId or instanceId.');
      if (!isPlainObject(args.props) || Object.keys(args.props).length === 0) {
        return fail('Argument "props" must be a non-empty object.');
      }
      const hook = getHook(adapter, ['updateProps', 'update_props']);
      if (hook) {
        const result = invokeHook(hook, { nodeId, instanceId: nodeId, props: args.props }, sessionId);
        const failure = mutationFailure(result);
        if (failure) return fail(failure);
        state.workingNodes.add(nodeId);
        const synthetic = state.nodes.get(nodeId);
        if (synthetic) synthetic.props = { ...(synthetic.props || {}), ...args.props };
        if (typeof result === 'string') return okResult(result);
        if (result && typeof result === 'object') return okResult(result);
        return okResult({ ok: true, nodeId, props: args.props });
      }
      const node = state.nodes.get(nodeId);
      if (!node) return fail(`Node not found: ${nodeId}`);
      node.props = { ...(node.props || {}), ...args.props };
      state.workingNodes.add(nodeId);
      return okResult({ ok: true, nodeId, props: node.props });
    }

    if (name === 'reset_overrides') {
      const nodeId = [args.nodeId, args.instanceId].find(nonEmptyString)?.trim();
      if (!nodeId) return fail('reset_overrides requires nodeId or instanceId.');
      const hadOverrides = doc.resetOverrides(nodeId);
      const hook = getHook(adapter, ['resetOverrides', 'reset_overrides']);
      if (hook) {
        const result = invokeHook(hook, { nodeId }, sessionId);
        const failure = mutationFailure(result);
        if (failure) return fail(failure);
        if (typeof result === 'string') return okResult(result);
        if (result && typeof result === 'object') {
          return okResult({ ...result, nodeId, reset: true, hadOverrides });
        }
      }
      return okResult({ ok: true, nodeId, reset: true, hadOverrides });
    }

    if (name === 'set_component_link') {
      const identifier = normalizeComponentIdentifier(args);
      if (!identifier) return fail('set_component_link requires componentId, id, or name.');
      const comp = doc.getComponent(identifier);
      const link = args.link === undefined ? null : args.link;
      if (!comp) return fail(`Component not found: ${identifier}`);
      doc.setComponentLink(comp.id, link);
      const hook = getHook(adapter, ['setComponentLink', 'set_component_link']);
      if (hook) {
        const result = invokeHook(hook, { componentId: comp.id, name: comp.name, link }, sessionId);
        const failure = mutationFailure(result);
        if (failure) return fail(failure);
      }
      const updated = doc.getComponent(comp.id);
      return okResult({
        ok: true,
        componentId: updated.id,
        id: updated.id,
        name: updated.name,
        link: updated.link
      });
    }

    /* ── Export ─────────────────────────────────────────────────────── */

    if (name === 'get_jsx') {
      const hook = getHook(adapter, ['getJsx', 'get_jsx']);
      if (hook) {
        const result = invokeHook(hook, args, sessionId);
        const failure = getFailure(result);
        if (failure) return fail(failure);
        if (result === undefined || result === null) return fail('No JSX was produced.');
        return formatHookOutput(result);
      }
      const nodeId = nonEmptyString(args.nodeId) ? args.nodeId.trim() : null;
      if (!nodeId) return fail('get_jsx requires adapter.getJsx or a nodeId.');
      const node = lookupNode(nodeId, state, sessionId);
      if (!node) return fail(`Node not found: ${nodeId}`);
      if (typeof node.jsx === 'string') return okResult(node.jsx);
      if (typeof node.html === 'string') return okResult(node.html);
      return fail(`No JSX source available for node: ${nodeId}`);
    }

    if (name === 'export_jsx') {
      const hook = getHook(adapter, ['exportJsx', 'export_jsx']);
      if (hook) {
        const result = invokeHook(hook, args, sessionId);
        const failure = getFailure(result);
        if (failure) return fail(failure);
        if (result === undefined || result === null) return fail('No JSX was exported.');
        return formatHookOutput(result);
      }
      if (Array.isArray(args.nodeIds) && args.nodeIds.length) {
        const parts = [];
        for (const id of args.nodeIds) {
          if (!nonEmptyString(id)) continue;
          const node = lookupNode(id.trim(), state, sessionId);
          if (!node) return fail(`Node not found: ${id}`);
          if (typeof node.jsx === 'string') parts.push(node.jsx);
          else if (typeof node.html === 'string') parts.push(node.html);
        }
        if (!parts.length) return fail('No JSX sources available for the requested nodeIds.');
        return okResult(parts.join('\n'));
      }
      const nodeId = nonEmptyString(args.nodeId) ? args.nodeId.trim() : null;
      if (nodeId) {
        const node = lookupNode(nodeId, state, sessionId);
        if (!node) return fail(`Node not found: ${nodeId}`);
        if (typeof node.jsx === 'string') return okResult(node.jsx);
        if (typeof node.html === 'string') return okResult(node.html);
        return fail(`No JSX source available for node: ${nodeId}`);
      }
      return fail('export_jsx requires adapter.exportJsx or nodeId/nodeIds.');
    }

    if (name === 'export') {
      const hook = getHook(adapter, ['exportDocument', 'export_document', 'export']);
      if (!hook) return fail('export requires adapter.export (native export/share hook).');
      const result = invokeHook(hook, args, sessionId);
      const failure = mutationFailure(result);
      if (failure) return fail(failure);
      if (result === undefined) return okResult({ ok: true, format: args.format || 'html' });
      return formatHookOutput(result);
    }

    if (name === 'export_combined_pdf') {
      const hook = getHook(adapter, ['exportCombinedPdf', 'export_combined_pdf', 'exportPDF', 'exportPdf']);
      if (!hook) return fail('export_combined_pdf requires adapter.exportCombinedPdf (native PDF hook).');
      const result = invokeHook(hook, args, sessionId);
      const failure = mutationFailure(result);
      if (failure) return fail(failure);
      if (result === undefined) return okResult({ ok: true, format: 'pdf', pageIds: args.pageIds || doc.pages.map((p) => p.id) });
      return formatHookOutput(result);
    }

    /* ── Pages ──────────────────────────────────────────────────────── */

    if (name === 'create_page') {
      let page;
      try {
        page = doc.createPage({
          name: args.name,
          icon: args.icon,
          background: args.background,
          divider: Boolean(args.divider),
          html: typeof args.html === 'string' ? args.html : '',
          id: args.id
        });
        if (args.activate === true) doc.setActivePage(page.id);
      } catch (err) {
        return fail(err.message);
      }
      const hook = getHook(adapter, ['onPagesChanged', 'pagesChanged']);
      if (hook) {
        try { invokeHook(hook, { action: 'create', page }, sessionId); } catch { /* optional notification */ }
      }
      return okResult({
        ok: true,
        page,
        pageId: page.id,
        id: page.id,
        pages: doc.pages.map(pageSummary),
        activePage: doc.activePageId
      });
    }

    if (name === 'update_pages') {
      const updates = Array.isArray(args.updates) ? args.updates
        : (Array.isArray(args.pages) ? args.pages : null);
      if (!updates || !updates.length) return fail('update_pages requires a non-empty updates (or pages) array.');
      let updated;
      try { updated = doc.updatePages(updates); }
      catch (err) { return fail(err.message); }
      const hook = getHook(adapter, ['onPagesChanged', 'pagesChanged']);
      if (hook) {
        try { invokeHook(hook, { action: 'update', updates }, sessionId); } catch { /* optional */ }
      }
      return okResult({
        ok: true,
        updated: updated.map((page) => page.id),
        pages: doc.pages.map(pageSummary),
        activePage: doc.activePageId
      });
    }

    if (name === 'arrange_pages') {
      if (args.order === undefined && args.removeDividerIds === undefined) {
        return fail('arrange_pages requires order and/or removeDividerIds.');
      }
      let pages;
      try {
        pages = doc.arrangePages({
          order: args.order || [],
          removeDividerIds: args.removeDividerIds || []
        });
      } catch (err) {
        return fail(err.message);
      }
      const hook = getHook(adapter, ['onPagesChanged', 'pagesChanged']);
      if (hook) {
        try { invokeHook(hook, { action: 'arrange', order: args.order || [] }, sessionId); } catch { /* optional */ }
      }
      return okResult({
        ok: true,
        pages: pages.map(pageSummary),
        activePage: doc.activePageId
      });
    }

    /* ── Tokens ─────────────────────────────────────────────────────── */

    if (name === 'get_tokens') {
      let result;
      try {
        result = doc.getTokens({
          format: args.format || 'json',
          types: args.types,
          namePattern: args.namePattern
        });
      } catch (err) {
        return fail(err.message);
      }
      if (typeof result === 'string') return okResult(result);
      return okResult(result);
    }

    if (name === 'create_tokens') {
      if (!Array.isArray(args.tokens) || !args.tokens.length) {
        return fail('create_tokens requires a non-empty tokens array.');
      }
      let created;
      try { created = doc.createTokens(args.tokens); }
      catch (err) { return fail(err.message); }
      const hook = getHook(adapter, ['onTokensChanged', 'tokensChanged']);
      if (hook) {
        try { invokeHook(hook, { action: 'create', tokens: created }, sessionId); } catch { /* optional */ }
      }
      return okResult({ ok: true, created, tokens: doc.getTokens({ format: 'json' }) });
    }

    if (name === 'set_tokens') {
      const updates = Array.isArray(args.updates) ? args.updates
        : (Array.isArray(args.tokens) ? args.tokens : null);
      if (!updates || !updates.length) return fail('set_tokens requires a non-empty updates (or tokens) array.');
      let result;
      try { result = doc.setTokens(updates); }
      catch (err) { return fail(err.message); }
      const hook = getHook(adapter, ['onTokensChanged', 'tokensChanged']);
      if (hook) {
        try { invokeHook(hook, { action: 'set', updates }, sessionId); } catch { /* optional */ }
      }
      return okResult({ ok: true, ...result });
    }

    /* ── Comments ───────────────────────────────────────────────────── */

    if (name === 'list_comment_threads') {
      const filters = {};
      for (const key of ['pageId', 'nodeId', 'status', 'author']) {
        if (args[key] !== undefined) filters[key] = args[key];
      }
      return okResult(doc.listThreads(filters));
    }

    if (name === 'get_comment_thread') {
      const threadId = nonEmptyString(args.threadId) ? args.threadId.trim()
        : (nonEmptyString(args.id) ? args.id.trim() : null);
      if (!threadId) return fail('get_comment_thread requires threadId or id.');
      const thread = doc.getThread(threadId);
      if (!thread) return fail(`Comment thread not found: ${threadId}`);
      return okResult(thread);
    }

    if (name === 'list_comment_thread_authors') {
      return okResult(doc.listAuthors(args.pageId));
    }

    if (name === 'set_comment_thread_status') {
      const threadId = nonEmptyString(args.threadId) ? args.threadId.trim()
        : (nonEmptyString(args.id) ? args.id.trim() : null);
      if (!threadId) return fail('set_comment_thread_status requires threadId or id.');
      let thread;
      try { thread = doc.setThreadStatus(threadId, args.status); }
      catch (err) { return fail(err.message); }
      if (!thread) return fail(`Comment thread not found: ${threadId}`);
      return okResult({ ok: true, id: thread.id, threadId: thread.id, status: thread.status, thread });
    }

    /* ── Resources ──────────────────────────────────────────────────── */

    if (name === 'list_resources') {
      const hook = getHook(adapter, ['listResources', 'list_resources']);
      if (!hook) return fail('list_resources requires adapter.listResources (native resources bridge).');
      const result = invokeHook(hook, args, sessionId);
      const failure = getFailure(result);
      if (failure) return fail(failure);
      return formatHookOutput(result);
    }

    if (name === 'open_file') {
      const identifier = args.fileId || args.resourceId || args.id || args.path;
      if (!nonEmptyString(identifier)) return fail('open_file requires fileId, resourceId, id, or path.');
      const hook = getHook(adapter, ['openFile', 'open_file']);
      if (!hook) return fail('open_file requires adapter.openFile (native resources bridge).');
      const result = invokeHook(hook, {
        ...args,
        resourceId: args.resourceId || args.fileId || args.id || null,
        fileId: args.fileId || args.resourceId || args.id || null
      }, sessionId);
      const failure = getFailure(result);
      if (failure) return fail(failure);
      return formatHookOutput(result);
    }

    if (name === 'create_file') {
      const hook = getHook(adapter, ['createFile', 'create_file']);
      if (!hook) return fail('create_file requires adapter.createFile (native resources bridge).');
      const result = invokeHook(hook, args, sessionId);
      const failure = mutationFailure(result);
      if (failure) return fail(failure);
      return formatHookOutput(result);
    }

    if (name === 'create_folder') {
      const hook = getHook(adapter, ['createFolder', 'create_folder']);
      if (!hook) return fail('create_folder requires adapter.createFolder (native resources bridge).');
      const result = invokeHook(hook, args, sessionId);
      const failure = mutationFailure(result);
      if (failure) return fail(failure);
      return formatHookOutput(result);
    }

    if (name === 'rename_resource') {
      const resourceId = args.resourceId || args.fileId || args.id;
      const newName = args.name ?? args.newName;
      if (!nonEmptyString(resourceId)) return fail('rename_resource requires resourceId, fileId, or id.');
      if (!nonEmptyString(newName)) return fail('rename_resource requires name or newName.');
      const hook = getHook(adapter, ['renameResource', 'rename_resource']);
      if (!hook) return fail('rename_resource requires adapter.renameResource (native resources bridge).');
      const result = invokeHook(hook, { ...args, resourceId, name: newName }, sessionId);
      const failure = mutationFailure(result);
      if (failure) return fail(failure);
      return formatHookOutput(result);
    }

    if (name === 'move_resources') {
      const resourceIds = Array.isArray(args.resourceIds) ? args.resourceIds
        : (Array.isArray(args.ids) ? args.ids : null);
      if (!resourceIds || !resourceIds.length || resourceIds.some((id) => !nonEmptyString(id))) {
        return fail('move_resources requires a non-empty resourceIds (or ids) array.');
      }
      const targetFolderId = args.targetFolderId ?? args.folderId;
      if (targetFolderId === undefined) return fail('move_resources requires targetFolderId or folderId.');
      const hook = getHook(adapter, ['moveResources', 'move_resources']);
      if (!hook) return fail('move_resources requires adapter.moveResources (native resources bridge).');
      const result = invokeHook(hook, { ...args, resourceIds, targetFolderId }, sessionId);
      const failure = mutationFailure(result);
      if (failure) return fail(failure);
      return formatHookOutput(result);
    }

    if (name === 'archive_resources' || name === 'unarchive_resources') {
      const resourceIds = Array.isArray(args.resourceIds) ? args.resourceIds
        : (Array.isArray(args.ids) ? args.ids : null);
      if (!resourceIds || !resourceIds.length || resourceIds.some((id) => !nonEmptyString(id))) {
        return fail(`${name} requires a non-empty resourceIds (or ids) array.`);
      }
      const hookNames = name === 'archive_resources'
        ? ['archiveResources', 'archive_resources']
        : ['unarchiveResources', 'unarchive_resources'];
      const hook = getHook(adapter, hookNames);
      if (!hook) return fail(`${name} requires adapter.${hookNames[0]} (native resources bridge).`);
      const result = invokeHook(hook, { ...args, resourceIds }, sessionId);
      const failure = mutationFailure(result);
      if (failure) return fail(failure);
      return formatHookOutput(result);
    }

    /* ── Guides ─────────────────────────────────────────────────────── */

    if (name === 'get_guide') {
      const guide = getGuide(args.topic);
      if (!guide) {
        return fail(`Unknown guide topic "${args.topic}". Available topics: ${GUIDE_TOPICS.join(', ')}`);
      }
      return okResult(guide.content);
    }

    /* ── Legacy aliases ─────────────────────────────────────────────── */

    if (name === 'paper_get_tree') {
      const hook = getHook(adapter, ['mcpGetTree', 'paperGetTree', 'getTree', 'get_tree']);
      if (hook) {
        const result = invokeHook(hook, args, sessionId);
        const failure = getFailure(result);
        if (failure) return fail(failure);
        return formatHookOutput(result);
      }
      const summaryHook = getHook(adapter, ['getTreeSummary', 'get_tree_summary']);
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
      const hook = getHook(adapter, ['mcpGetSelection', 'paperGetSelection', 'getSelection', 'get_selection']);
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
        safeHtml = jsxToSafeHtml(args.html, { components: doc.listComponents(), slotMarkers: Boolean(adapter?.slotMarkers) });
      } catch (err) {
        return fail(`Invalid HTML: ${err.message}`);
      }
      const id = nonEmptyString(args.id) ? args.id.trim() : nextLocalId(state, 'mcp');
      const name = args.name;
      const standardHook = getHook(adapter, ['writeHtml', 'write_html']);
      if (standardHook) {
        const result = invokeHook(standardHook, { ...args, id, name, html: safeHtml }, sessionId);
        const failure = mutationFailure(result);
        if (failure) return fail(failure);
        state.workingNodes.add(id);
        rememberSyntheticNode(state, id, {
          label: name, name, tag: 'article', type: 'artboard', html: safeHtml, text: stripTags(safeHtml)
        });
        if (result && typeof result === 'object') return okResult({ ok: true, action: 'paper_write_html', id, nodeId: id, name, ...result });
        return okResult({ ok: true, action: 'paper_write_html', id, nodeId: id, name, html: safeHtml });
      }
      let legacyResult;
      let usedLegacy = false;
      if (adapter && typeof adapter.mcpUpsertHtml === 'function') {
        legacyResult = callLegacyBridge(adapter.mcpUpsertHtml, adapter, [id, name, safeHtml]);
        usedLegacy = true;
      } else if (adapter && adapter.bridge && typeof adapter.bridge.mcpUpsertHtml === 'function') {
        legacyResult = callLegacyBridge(adapter.bridge.mcpUpsertHtml, adapter.bridge, [id, name, safeHtml]);
        usedLegacy = true;
      }
      if (usedLegacy) {
        if (legacyResult === false) return fail('Node not found or canvas unavailable.');
        if (typeof legacyResult === 'string' && legacyResult.trim() !== '') return fail(legacyResult);
        state.workingNodes.add(id);
        rememberSyntheticNode(state, id, {
          label: name, name, tag: 'article', type: 'artboard', html: safeHtml, text: stripTags(safeHtml)
        });
        return okResult({ ok: true, action: 'paper_write_html', id, nodeId: id, name, html: safeHtml });
      }
      const info = appendHtmlToDoc(doc, { ...args, id, name }, safeHtml, state);
      state.workingNodes.add(info.nodeId);
      return okResult({ ok: true, action: 'paper_write_html', ...info });
    }

    if (name === 'paper_update_styles') {
      const nodeId = args.nodeId.trim();
      if (!isPlainObject(args.styles) || Object.keys(args.styles).length === 0) {
        return fail('Argument "styles" must be a non-empty object of CSS properties.');
      }
      const hook = getHook(adapter, ['updateStyles', 'update_styles']);
      if (hook) {
        const result = invokeHook(hook, { nodeId, styles: args.styles }, sessionId);
        const failure = mutationFailure(result);
        if (failure) return fail(failure);
        state.workingNodes.add(nodeId);
        if (result && typeof result === 'object') return okResult({ ok: true, action: 'paper_update_styles', nodeId, ...result });
        if (typeof result === 'string') return okResult(result);
        return okResult({ ok: true, action: 'paper_update_styles', nodeId, styles: args.styles });
      }
      let legacyResult;
      let usedLegacy = false;
      if (adapter && typeof adapter.mcpUpdateStyles === 'function') {
        legacyResult = callLegacyBridge(adapter.mcpUpdateStyles, adapter, [nodeId, args.styles]);
        usedLegacy = true;
      } else if (adapter && adapter.bridge && typeof adapter.bridge.mcpUpdateStyles === 'function') {
        legacyResult = callLegacyBridge(adapter.bridge.mcpUpdateStyles, adapter.bridge, [nodeId, args.styles]);
        usedLegacy = true;
      }
      if (usedLegacy) {
        if (legacyResult === false) return fail(`Node not found: ${nodeId}`);
        if (typeof legacyResult === 'string' && legacyResult !== 'true' && legacyResult.trim() !== '') return fail(legacyResult);
        state.workingNodes.add(nodeId);
        const synthetic = state.nodes.get(nodeId);
        if (synthetic) synthetic.styles = { ...(synthetic.styles || {}), ...args.styles };
        return okResult({ ok: true, action: 'paper_update_styles', nodeId, styles: args.styles });
      }
      const node = state.nodes.get(nodeId);
      if (!node) return fail(`Node not found: ${nodeId}`);
      node.styles = { ...(node.styles || {}), ...args.styles };
      state.workingNodes.add(nodeId);
      return okResult({ ok: true, action: 'paper_update_styles', nodeId, styles: node.styles });
    }

    if (name === 'paper_apply_shader') {
      const nodeId = args.nodeId.trim();
      const shader = args.shader.trim();
      if (shader !== 'none' && !SHADER_IDS.includes(shader)) {
        return fail(`Unknown shader "${shader}". Use "none" or one of: ${SHADER_IDS.join(', ')}`);
      }
      const angle = args.angle !== undefined ? Number(args.angle) : 132;
      const tilt = args.tilt !== undefined ? Number(args.tilt) : 58;
      const hook = getHook(adapter, ['applyShader', 'apply_shader']);
      if (hook) {
        const result = invokeHook(hook, { nodeId, shader, angle, tilt }, sessionId);
        const failure = mutationFailure(result);
        if (failure) return fail(failure);
        state.workingNodes.add(nodeId);
        const synthetic = state.nodes.get(nodeId);
        if (synthetic) {
          synthetic.shader = shader === 'none' ? null : shader;
          synthetic.shaderAngle = angle;
          synthetic.shaderTilt = tilt;
        }
        if (result && typeof result === 'object') return okResult({ ok: true, action: 'paper_apply_shader', nodeId, shader, angle, tilt, ...result });
        if (typeof result === 'string') return okResult(result);
        return okResult({ ok: true, action: 'paper_apply_shader', nodeId, shader, angle, tilt });
      }
      let legacyResult;
      let usedLegacy = false;
      if (adapter && typeof adapter.mcpApplyShader === 'function') {
        legacyResult = callLegacyBridge(adapter.mcpApplyShader, adapter, [nodeId, shader, angle, tilt]);
        usedLegacy = true;
      } else if (adapter && adapter.bridge && typeof adapter.bridge.mcpApplyShader === 'function') {
        legacyResult = callLegacyBridge(adapter.bridge.mcpApplyShader, adapter.bridge, [nodeId, shader, angle, tilt]);
        usedLegacy = true;
      }
      if (usedLegacy) {
        if (legacyResult === false) return fail(`Node not found: ${nodeId}`);
        if (typeof legacyResult === 'string' && legacyResult !== 'true' && legacyResult.trim() !== '') return fail(legacyResult);
        state.workingNodes.add(nodeId);
        const synthetic = state.nodes.get(nodeId);
        if (synthetic) {
          synthetic.shader = shader === 'none' ? null : shader;
          synthetic.shaderAngle = angle;
          synthetic.shaderTilt = tilt;
        }
        return okResult({ ok: true, action: 'paper_apply_shader', nodeId, shader, angle, tilt });
      }
      const node = state.nodes.get(nodeId);
      if (!node) return fail(`Node not found: ${nodeId}`);
      node.shader = shader === 'none' ? null : shader;
      node.shaderAngle = angle;
      node.shaderTilt = tilt;
      state.workingNodes.add(nodeId);
      return okResult({ ok: true, action: 'paper_apply_shader', nodeId, shader, angle, tilt });
    }

    return fail(`Unknown tool: ${name}`);
  }

  return {
    listTools() {
      return ALL_TOOLS.map((item) => ({
        name: item.name,
        description: item.description,
        inputSchema: item.inputSchema
      }));
    },
    callTool(sessionId, name, args) {
      const toolDef = TOOL_BY_NAME.get(name);
      if (!toolDef) return errorResult(`Unknown tool: ${name}`);
      const validationError = validateToolArguments(toolDef, args);
      if (validationError) return errorResult(validationError);
      const normalizedArgs = args === undefined || args === null ? {} : args;
      const key = sessionId == null ? 'default' : String(sessionId);
      const state = sessionState(key);
      const doc = resolveDocument(key);
      try {
        const result = runTool(name, normalizedArgs, key, state, doc);
        if (result && typeof result.then === 'function') {
          return errorResult('Async tool execution is not supported by the synchronous MCP dispatcher.');
        }
        return result;
      } catch (err) {
        return errorResult(err && err.message ? err.message : String(err));
      }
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
