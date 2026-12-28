/**
 * Paper for iPad: the 49 tools of Paper Desktop 0.5.20's MCP server, plus 5 older paper_* aliases.
 *
 * Pure JavaScript with no dependencies, so it runs in Node's test runner and in the iPad's WKWebView. Every call is checked
 * against the tool's schema first, and answers with a standard MCP result: `{ content: [...] }`, plus `isError: true` on failure.
 *
 * Schemas match Paper Desktop's, with two differences: `fileId` may be left out (it defaults to the open file; only open_file
 * needs it), and move_resources accepts `parentId: null` for the top level.
 *
 * Adapter contract
 * ────────────────
 * `createMcpDispatcher(adapter)` takes an object with any of these synchronous hooks, called with `(args, sessionId)`. The
 * arguments are the tool's own, and `html` is already sanitized:
 *
 *   document | doc | getDocument(sessionId)                       a PaperDocument
 *   getBasicInfo, getSelection, getTree, getScreenshot            what is on the canvas
 *   getNodeInfo({ nodeIds })        → { nodes, notFound }
 *   getChildren({ nodeIds })        → { parents, notFound }
 *   getTreeSummary({ nodeIds, depth }) → { summaries, notFound }
 *   getComputedStyles({ nodeIds })  → { nodes: [{ nodeId, styles }], notFound }
 *   findNodes(args)                 → { count, nodes, matches }
 *   getFillImage({ nodeId })        → { nodeId, image: { mimeType, data, … } | null }
 *   getFontFamilyInfo({ familyNames })
 *   createArtboard({ name, styles, pageId }), writeJsx / writeHtml({ html, targetNodeId, mode, slot })
 *   updateStyles / setTextContent / renameNodes / updateProps({ updates })
 *   duplicateNodes({ nodes }), moveNodes({ moves }), deleteNodes / resetOverrides / finishWorkingOnNodes({ nodeIds })
 *   writeJsxComponent, exportJsxComponent, setComponentLink, getJsx, exportJsx, export, exportCombinedPdf
 *   listResources, openFile, createFile, createFolder, renameResource, moveResources, archiveResources, unarchiveResources
 *   mcpGetTree, mcpGetSelection, mcpUpsertHtml, mcpUpdateStyles, mcpApplyShader   the older bridge
 *
 * Pages, tokens, comments, components and guides need only a document. Without canvas hooks, the layer tools read and edit the
 * markup of the document's pages directly.
 */

import { camel, escapeHtml, splitTopLevel } from './codegen.js';
import { isReservedId, PaperDocument } from './document.js';
import { getGuide, GUIDE_TOPICS } from './guides.js';
import { jsxToSafeHtml, parseJsxToAst, parseJsxComponentModule, SHADER_IDS, SHADER_TAGS } from './jsx-parser.js';

export const MCP_INSTRUCTIONS = getGuide('paper-mcp-instructions').content;

/* ─────────────────────────── schemas ─────────────────────────── */

const S = (description, extra = {}) => ({ type: 'string', description, ...extra });
const N = (description, extra = {}) => ({ type: 'number', description, ...extra });
const I = (description, extra = {}) => ({ type: 'integer', description, ...extra });
const B = (description) => ({ type: 'boolean', description });
const A = (description, items, extra = {}) => ({ type: 'array', description, items, ...extra });
const strict = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const mapOf = (values) => ({ type: 'object', propertyNames: { type: 'string' }, additionalProperties: values });
const FILE = { fileId: S('File to work in. Defaults to the open file.') };
/** Schema of a tool that works in a file */
const inFile = (properties = {}, required = []) => strict({ ...FILE, ...properties }, required);

const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const EDIT = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const REPLACE = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };
const tool = (name, title, annotations, description, inputSchema) => ({ name, title, description, inputSchema, annotations: { ...annotations } });

const nodeIds = (description, extra = {}) => A(description, S('Node id.'), extra);
const resourceIds = (description) => A(description, S('File or folder id.'), { minItems: 1 });
const cssValue = { type: ['string', 'number'], description: 'CSS value.' };
const CODE_STYLES = ['inline', 'tailwind'];
const TOKEN_TYPES = ['breakpoint', 'color', 'container', 'fontFamily', 'fontSize', 'fontWeight', 'letterSpacing', 'lineHeight', 'opacity', 'radius', 'spacing'];
const TOKEN_NAME = '^--[a-zA-Z0-9_-]+$';
const PAGE_ICONS = [
  'arrow', 'padlock', 'check', 'cross', 'info', 'question', 'design', 'vector', 'images', 'table', 'presentation', 'blueprint', 'swatches',
  'bar-chart', 'line-chart', 'pie-chart', 'paper'
];
const WRITE_MODES = ['insert-children', 'replace'];
const PROP_VALUE = { $ref: '#/$defs/__schema0' };

const updateProps = inFile({
  updates: A('One entry per group of instances that get the same change.', strict({
    nodeIds: nodeIds('Component instances or shaders to change.'),
    props: { ...mapOf(PROP_VALUE), description: 'Props to set. The others keep their value.' },
    resetProps: A('Props to put back to the component\'s default.', S('Prop name.'))
  }, ['nodeIds']))
}, ['updates']);
updateProps.$defs = {
  __schema0: { anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }, { type: 'null' }, { type: 'array', items: PROP_VALUE }, mapOf(PROP_VALUE)] }
};

export const CANONICAL_TOOLS = [
  /* ── 1. Inspection (10) ─────────────────────────────────────────────── */
  tool('get_basic_info', 'Get basic info', READ,
    'Read the open file: its pages, artboards, components, fonts and counts, and the nodes this session is working on.',
    inFile({ pageId: S('Page whose artboards to list. Defaults to the page being viewed.') })),
  tool('get_node_info', 'Get node info', READ,
    'Read the name, type, size, position, text, parent and children of up to 100 nodes. Ids that don\'t exist come back in notFound.',
    inFile({ nodeIds: nodeIds('Nodes to read.', { minItems: 1, maxItems: 100 }) }, ['nodeIds'])),
  tool('get_children', 'Get children', READ,
    'List the direct children of up to 50 nodes or pages, in layer order.',
    inFile({ nodeIds: nodeIds('Parent nodes, or page ids.', { minItems: 1, maxItems: 50 }) }, ['nodeIds'])),
  tool('get_tree_summary', 'Get tree summary', READ,
    'Outline the layers below up to 20 nodes.',
    inFile({
      nodeIds: nodeIds('Nodes to outline, or page ids.', { minItems: 1, maxItems: 20 }),
      depth: N('How many levels to include. Default 3, at most 10.')
    }, ['nodeIds'])),
  tool('find_nodes', 'Find nodes', READ,
    'Find nodes by name, text, style or component. Every filter given must match. Names, texts and styles accept * as a wildcard. Searches all pages unless pageId or nodeId is given.',
    inFile({
      name: S('Layer name, e.g. "Frame*".'),
      textValue: S('Text of the layer, e.g. "*sign up*".'),
      filters: A('Styles the node must have.', strict({
        styleName: S('CSS property, e.g. "backgroundColor" or "border*".'),
        styleValue: S('Value, e.g. "#FF0000", "16px" or a token such as "--color-primary".')
      }), { minItems: 1 }),
      componentId: S('Only instances of this component.'),
      nodeId: S('Search only inside this node.'),
      pageId: S('Search only this page.')
    })),
  tool('get_selection', 'Get selection', READ,
    'Read what the user has selected, with live Apple Pencil hover data when there is any.',
    inFile()),
  tool('get_computed_styles', 'Get computed styles', READ,
    'Read the CSS of up to 100 nodes.',
    inFile({ nodeIds: nodeIds('Nodes to read.', { minItems: 1, maxItems: 100 }) }, ['nodeIds'])),
  tool('get_fill_image', 'Get fill image', READ,
    'Get the image a node is filled with, as an image block when its data is stored in the file.',
    inFile({ nodeId: S('Node with an image fill, or an image.') }, ['nodeId'])),
  tool('get_screenshot', 'Get screenshot', READ,
    'See a node as an image, or part of it.',
    inFile({
      nodeId: S('Node to capture.'),
      region: {
        ...strict({
          x: N('Left edge, in px from the node\'s left.', { minimum: 0 }),
          y: N('Top edge, in px from the node\'s top.', { minimum: 0 }),
          width: N('Width in px.', { exclusiveMinimum: 0 }),
          height: N('Height in px.', { exclusiveMinimum: 0 })
        }, ['x', 'y', 'width', 'height']),
        description: 'Capture only this part of the node.'
      },
      scale: N('Pixels per px. Default 1.')
    }, ['nodeId'])),
  tool('get_font_family_info', 'Get font family info', READ,
    'Check whether font families can be used, and in which weights and styles.',
    inFile({ familyNames: A('Font family names to look up.', S('Font family name, e.g. "Inter".')) }, ['familyNames'])),

  /* ── 2. Creation & mutation (10) ────────────────────────────────────── */
  tool('create_artboard', 'Create artboard', EDIT,
    'Add an artboard beside the ones already on the page.',
    inFile({
      name: S('Artboard name.'),
      styles: {
        type: 'object',
        description: 'CSS of the artboard. Width and height are required.',
        properties: { width: S('CSS width, e.g. "390px".'), height: S('CSS height, e.g. "844px" or "fit-content".') },
        required: ['width', 'height'],
        additionalProperties: { type: ['string', 'number'] }
      },
      pageId: S('Page to add it to. Defaults to the page being viewed.')
    }, ['name', 'styles'])),
  tool('write_jsx', 'Write JSX', REPLACE,
    'Draw JSX on the canvas, inside a node or in its place. Styles may be inline objects. Registered components and shaders can be used as tags. Scripts and event handlers are removed.',
    inFile({
      jsx: S('JSX to draw.'),
      targetNodeId: S('Node to write into or replace. A page id adds a new artboard to that page.'),
      mode: S('Add to the target\'s children, or take the target\'s place.', { enum: WRITE_MODES }),
      slot: S('Slot to fill, when the target is a component instance.')
    }, ['jsx', 'targetNodeId', 'mode'])),
  tool('write_html', 'Write HTML', REPLACE,
    'Draw HTML on the canvas, inside a node or in its place. Scripts and event handlers are removed.',
    inFile({
      html: S('HTML to draw.'),
      targetNodeId: S('Node to write into or replace. A page id adds a new artboard to that page.'),
      mode: S('Add to the target\'s children, or take the target\'s place.', { enum: WRITE_MODES })
    }, ['html', 'targetNodeId', 'mode'])),
  tool('update_styles', 'Update styles', EDIT,
    'Set CSS on nodes. Properties that aren\'t named keep their value.',
    inFile({
      updates: A('One entry per group of nodes that get the same styles.', strict({
        nodeIds: nodeIds('Nodes to style.'),
        styles: { ...mapOf(cssValue), description: 'CSS properties in camelCase or kebab-case, e.g. { "gap": 12 }.' }
      }, ['nodeIds', 'styles']))
    }, ['updates'])),
  tool('set_text_content', 'Set text content', REPLACE,
    'Replace the text of nodes. Inline tags such as <b> are kept.',
    inFile({
      updates: A('One entry per node.', {
        anyOf: [
          strict({ nodeId: S('Text node to change.'), html: S('New text, as HTML.') }, ['nodeId', 'html']),
          strict({ nodeId: S('Text node to change.'), textContent: S('New plain text content.') }, ['nodeId', 'textContent'])
        ]
      })
    }, ['updates'])),
  tool('rename_nodes', 'Rename nodes', EDIT,
    'Rename layers.',
    inFile({ updates: A('One entry per node.', strict({ nodeId: S('Node to rename.'), name: S('New name.') }, ['nodeId', 'name'])) }, ['updates'])),
  tool('delete_nodes', 'Delete nodes', REPLACE,
    'Delete nodes and everything in them.',
    inFile({ nodeIds: nodeIds('Nodes to delete.') }, ['nodeIds'])),
  tool('duplicate_nodes', 'Duplicate nodes', EDIT,
    'Copy nodes. Answers with the new ids.',
    inFile({
      nodes: A('Nodes to copy.', strict({ id: S('Node to copy.'), parentId: S('Where to put the copy. Defaults to next to the original.') }, ['id']))
    }, ['nodes'])),
  tool('move_nodes', 'Move nodes', EDIT,
    'Move nodes in the layer tree: next to a sibling, or into a parent. Moves are made in order.',
    inFile({
      moves: A('Moves to make.', {
        anyOf: [
          strict({ nodeId: S('Node to move.'), before: S('Node to put it in front of.') }, ['nodeId', 'before']),
          strict({ nodeId: S('Node to move.'), after: S('Node to put it behind.') }, ['nodeId', 'after']),
          strict({
            nodeId: S('Node to move.'),
            parentId: S('New parent, or a page id.'),
            index: I('Position among the parent\'s children. Defaults to last.', { minimum: 0, maximum: Number.MAX_SAFE_INTEGER })
          }, ['nodeId', 'parentId'])
        ]
      }, { minItems: 1 })
    }, ['moves'])),
  tool('finish_working_on_nodes', 'Finish working on nodes', EDIT,
    'Say that you are done, which removes the outline from the nodes you worked on.',
    inFile({ nodeIds: nodeIds('Only these nodes. Defaults to all of this session\'s.') })),

  /* ── 3. Components (6) ──────────────────────────────────────────────── */
  tool('write_jsx_component', 'Write JSX component', REPLACE,
    'Create a component, or change one and redraw its instances. JSDoc tags on its props (@control, @option, @min, @max, @step) decide how they are edited.',
    inFile({
      jsx: S('Component function, e.g. function Card({ title = "Hi" }) { return <article>{title}</article>; }'),
      componentId: S('Component to change. Defaults to the one with the function\'s name, or else a new one is made.')
    }, ['jsx'])),
  tool('get_jsx_component', 'Get JSX component', READ,
    'Read a component: its source, props with their defaults and controls, slots and link.',
    inFile({ componentId: S('Component id.') }, ['componentId'])),
  tool('export_jsx_component', 'Export JSX component', READ,
    'Get a component as a module for a codebase, with its props documented.',
    inFile({ componentId: S('Component id.') }, ['componentId'])),
  tool('update_props', 'Update props', EDIT,
    'Set or reset the props of component instances and shaders.',
    updateProps),
  tool('reset_overrides', 'Reset overrides', REPLACE,
    'Undo what was changed by hand inside component instances. Their props stay.',
    inFile({ nodeIds: nodeIds('Component instances to reset.') }, ['nodeIds'])),
  tool('set_component_link', 'Set component link', EDIT,
    'Link a component to its source code, or clear the link.',
    inFile({
      componentId: S('Component id.'),
      link: {
        description: 'Where the component lives in code, or null to clear the link.',
        anyOf: [
          strict({
            exportName: S('Name it is exported under.'),
            importSource: S('Module it is imported from, e.g. "@acme/ui".'),
            filePath: S('Path of its file in the repository.'),
            repoUrl: S('Repository URL.'),
            commit: S('Commit it was read at.'),
            version: S('Package version.')
          }, ['exportName']),
          { type: 'null' }
        ]
      }
    }, ['componentId', 'link'])),

  /* ── 4. Export (4) ──────────────────────────────────────────────────── */
  tool('get_jsx', 'Get JSX', READ,
    'Read a node as JSX, ready to edit and write back.',
    inFile({
      nodeId: S('Node to read.'),
      styles: S('Inline style objects or Tailwind classes. Default inline.', { enum: CODE_STYLES }),
      includeRootPositioning: B('Keep the node\'s own position on the canvas.'),
      expandInstances: B('Write out component instances as plain layers.')
    }, ['nodeId'])),
  tool('export_jsx', 'Export JSX', READ,
    'Get a node as JSX for a codebase.',
    inFile({ nodeId: S('Node to export.'), styles: S('Inline style objects or Tailwind classes. Default Tailwind.', { enum: CODE_STYLES }) }, ['nodeId'])),
  tool('export', 'Export', READ,
    'Export nodes as image, PDF or video files. What can be written depends on where Paper runs.',
    inFile({
      nodes: {
        description: 'Files to make for each node id, or "nodes-with-exports-only" for the nodes that have export settings.',
        anyOf: [
          { type: 'string', const: 'nodes-with-exports-only' },
          mapOf(A('Files to make.', strict({
            format: S('File format.', { enum: ['avif', 'jpg', 'mp4', 'pdf', 'png', 'svg', 'webm', 'webp'] }),
            scale: S('Size: a multiplier ("2x"), or a width ("512w"), height ("512h") or short side ("720p") in px.', { pattern: '^\\d+(\\.\\d+)?(x|w|h|p)$' }),
            pdfQuality: S('Image quality in PDFs.', { enum: ['low', 'medium', 'high'], default: 'high' }),
            pdfResampling: S('How images are resized in PDFs.', { enum: ['detailed', 'basic'], default: 'detailed' }),
            durationSeconds: N('Length of a video.', { minimum: 1, maximum: 300, default: 10 })
          }, ['format', 'scale'])))
        ]
      },
      type: S('With "nodes-with-exports-only": only images or only videos.', { enum: ['image', 'video'] }),
      pageId: S('With "nodes-with-exports-only": the page to look on.')
    }, ['nodes'])),
  tool('export_combined_pdf', 'Export combined PDF', READ,
    'Export nodes as one PDF, a page for each.',
    inFile({ nodeIds: nodeIds('Nodes in page order.', { minItems: 1 }) }, ['nodeIds'])),

  /* ── 5. Pages (3) ───────────────────────────────────────────────────── */
  tool('create_page', 'Create page', EDIT,
    'Add an empty page after the one being viewed. The user stays where they are.',
    inFile({ name: S('Page name. Defaults to "Page 2" and so on.'), icon: S('Icon in the page list.', { enum: PAGE_ICONS }) })),
  tool('update_pages', 'Update pages', EDIT,
    'Rename pages, or change or clear their icons.',
    inFile({
      updates: A('One entry per page.', strict({
        pageId: S('Page to change.'),
        name: S('New name.'),
        icon: { description: 'New icon, or null for none.', anyOf: [{ type: 'string', enum: PAGE_ICONS }, { type: 'null' }] }
      }, ['pageId']))
    }, ['updates'])),
  tool('arrange_pages', 'Arrange pages', REPLACE,
    'Put pages in a new order, and add or remove dividers. The order must name every page and divider that stays, once.',
    inFile({
      order: A('All pages and dividers in their new order.', {
        anyOf: [S('Id of a page or divider.'), { ...strict({ type: { type: 'string', const: 'divider' } }, ['type']), description: 'A new divider.' }]
      }),
      removeDividerIds: A('Dividers to remove.', S('Divider id.'))
    }, ['order'])),

  /* ── 6. Tokens (3) ──────────────────────────────────────────────────── */
  tool('get_tokens', 'Get tokens', READ,
    'Read the design tokens as JSON, CSS variables or a Tailwind theme.',
    inFile({
      format: S('Default json.', { enum: ['json', 'css', 'tailwind'] }),
      types: A('Only these types.', S('Token type.', { enum: TOKEN_TYPES })),
      namePattern: S('Only names that match, e.g. "--color-*".')
    })),
  tool('create_tokens', 'Create tokens', EDIT,
    'Add design tokens. A value of var(--other-token) makes an alias.',
    inFile({
      tokens: A('Tokens to add.', strict({
        type: S('What the token is for.', { enum: TOKEN_TYPES }),
        name: S('CSS variable name, e.g. "--color-primary".', { pattern: TOKEN_NAME }),
        value: cssValue,
        description: S('What it is used for.', { maxLength: 1024 })
      }, ['type', 'name', 'value']), { minItems: 1 })
    }, ['tokens'])),
  tool('set_tokens', 'Set tokens', REPLACE,
    'Change, rename or delete design tokens that exist. Layers follow, and keep their look when a token is deleted.',
    inFile({
      tokens: A('Tokens to change.', strict({
        name: S('Current name, e.g. "--color-primary".', { pattern: TOKEN_NAME }),
        newName: S('New name.', { pattern: TOKEN_NAME }),
        value: cssValue,
        description: S('What it is used for.', { maxLength: 1024 }),
        delete: B('Delete the token.')
      }, ['name']), { minItems: 1 })
    }, ['tokens'])),

  /* ── 7. Comments (4) ────────────────────────────────────────────────── */
  tool('list_comment_threads', 'List comment threads', READ,
    'List comment threads with a preview of each. Lists open ones unless status says otherwise.',
    inFile({
      status: S('Default open.', { enum: ['open', 'resolved', 'all'] }),
      pageId: S('Only threads on this page.'),
      currentPageOnly: B('Only threads on the page being viewed.'),
      nodeId: S('Only threads on this node.'),
      search: S('Only threads that contain this text.'),
      searchScope: S('Search first messages only, or replies too. Default all-messages.', { enum: ['first-message', 'all-messages'] }),
      threadAuthorUserId: S('Only threads started by this user, or "current-user".'),
      participantUserId: S('Only threads this user wrote in, or "current-user".'),
      sortField: S('Default page.', { enum: ['page', 'createdAt', 'updatedAt'] }),
      sortDirection: S('Default asc.', { enum: ['asc', 'desc'] }),
      limit: I('Most threads to return. Default 50.', { minimum: 1, maximum: 200 }),
      offset: I('Threads to skip.', { minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
      previewLength: I('Characters in each preview. Default 240.', { minimum: 20, maximum: 1000 })
    })),
  tool('get_comment_thread', 'Get comment thread', READ,
    'Read a comment thread with all its replies.',
    inFile({ commentThreadId: S('Comment thread id.', { minLength: 1 }) }, ['commentThreadId'])),
  tool('list_comment_thread_authors', 'List comment thread authors', READ,
    'List who has commented, with their user ids and how much they wrote.',
    inFile({ pageId: S('Only this page.') })),
  tool('set_comment_thread_status', 'Set comment thread status', EDIT,
    'Resolve or reopen a comment thread.',
    inFile({ commentThreadId: S('Comment thread id.', { minLength: 1 }), status: S('New status.', { enum: ['open', 'resolved'] }) }, ['commentThreadId', 'status'])),

  /* ── 8. Resources (8) ───────────────────────────────────────────────── */
  tool('list_resources', 'List resources', READ,
    'List files and folders.',
    strict({
      parentId: S('Folder to list. Defaults to the top level.'),
      includeArchived: B('Include archived files and folders.'),
      limit: I('Most to return.', { minimum: 1, maximum: 200 })
    })),
  tool('open_file', 'Open file', EDIT,
    'Open a file for the user.',
    strict({ fileId: S('File to open.', { minLength: 1 }), pageId: S('Page to show.') }, ['fileId'])),
  tool('create_file', 'Create file', EDIT,
    'Create an empty file, or a copy of another.',
    strict({ name: S('File name.'), parentId: S('Folder to put it in. Defaults to the top level.'), cloneFileId: S('File to copy.') })),
  tool('create_folder', 'Create folder', EDIT,
    'Create a folder.',
    strict({ name: S('Folder name.'), parentId: S('Folder to put it in. Defaults to the top level.') })),
  tool('rename_resource', 'Rename resource', EDIT,
    'Rename a file or folder.',
    strict({ resourceId: S('File or folder id.'), name: S('New name.') }, ['resourceId', 'name'])),
  tool('move_resources', 'Move resources', EDIT,
    'Move files and folders into a folder.',
    strict({
      resourceIds: resourceIds('Files and folders to move.'),
      parentId: { type: ['string', 'null'], description: 'Folder to move them to, or null for the top level.' }
    }, ['resourceIds', 'parentId'])),
  tool('archive_resources', 'Archive resources', REPLACE,
    'Archive files and folders. unarchive_resources brings them back.',
    strict({ resourceIds: resourceIds('Files and folders to archive.') }, ['resourceIds'])),
  tool('unarchive_resources', 'Unarchive resources', EDIT,
    'Bring back archived files and folders.',
    strict({ resourceIds: resourceIds('Files and folders to bring back.') }, ['resourceIds'])),

  /* ── 9. Guides (1) ──────────────────────────────────────────────────── */
  tool('get_guide', 'Get guide', READ,
    'Read how to do something in Paper. Start with "paper-mcp-instructions".',
    strict({ topic: S(`One of: ${GUIDE_TOPICS.join(', ')}.`) }, ['topic']))
];

/** Older names, kept for agents that were set up with them. They ignore arguments they don't know. */
const loose = (properties = {}, required = []) => ({ type: 'object', properties, required });

export const LEGACY_TOOLS = [
  tool('paper_get_tree', 'Get tree (legacy)', READ, 'Older alias: list the layers on the page.', loose()),
  tool('paper_get_selection', 'Get selection (legacy)', READ, 'Older alias: read the selected layer and live Apple Pencil hover data.', loose()),
  tool('paper_write_html', 'Write HTML artboard (legacy)', REPLACE,
    'Older alias: create an artboard from HTML, or replace the one with this id.',
    loose({ id: S('Artboard id.'), name: S('Artboard name.'), html: S('HTML to draw.') }, ['name', 'html'])),
  tool('paper_update_styles', 'Update styles (legacy)', EDIT,
    'Older alias: set CSS on one node.',
    loose({ nodeId: S('Node to style.'), styles: { type: 'object', description: 'CSS properties.' } }, ['nodeId', 'styles'])),
  tool('paper_apply_shader', 'Apply shader (legacy)', EDIT,
    'Older alias: put a live shader on a node, or remove it with "none".',
    loose({
      nodeId: S('Node to put the shader on.'),
      shader: S('Shader id such as "fluted-glass", or "none".'),
      angle: N('Direction in degrees. Default 132.'),
      tilt: N('Tilt from 0 to 100. Default 58.')
    }, ['nodeId', 'shader']))
];

const ALL_TOOLS = [...CANONICAL_TOOLS, ...LEGACY_TOOLS];
const TOOL_BY_NAME = new Map(ALL_TOOLS.map((item) => [item.name, item]));
const LEGACY_NAMES = new Set(LEGACY_TOOLS.map((item) => item.name));

export function getServerConfig() {
  return { instructions: MCP_INSTRUCTIONS, tools: [...ALL_TOOLS] };
}

/* ─────────────────────────── validation ─────────────────────────── */

const isPlainObject = (value) =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const MAX_DEPTH = 100;

const TYPE_CHECKS = {
  string: (value) => typeof value === 'string',
  number: (value) => typeof value === 'number' && Number.isFinite(value),
  integer: (value) => Number.isInteger(value),
  boolean: (value) => typeof value === 'boolean',
  array: Array.isArray,
  object: isPlainObject,
  null: (value) => value === null
};
const typesOf = (schema) => (schema.type === undefined ? [] : [].concat(schema.type));
const matchesType = (schema, value) => !schema.type || typesOf(schema).some((type) => TYPE_CHECKS[type]?.(value));

function resolveRef(schema, root) {
  let current = schema;
  for (let hops = 0; current?.$ref && hops < MAX_DEPTH; hops += 1) {
    current = current.$ref.replace(/^#\/?/, '').split('/').filter(Boolean)
      .reduce((at, key) => at?.[key.replace(/~1/g, '/').replace(/~0/g, '~')], root);
  }
  if (!current || current.$ref) throw new Error(`Unknown schema reference: ${schema.$ref}`);
  return current;
}

const at = (path, key) => {
  if (typeof key === 'number') return `${path}[${key}]`;
  if (!/^[\w$-]+$/.test(key)) return `${path}[${JSON.stringify(key)}]`;
  return path ? `${path}.${key}` : key;
};

/**
 * Checks a value against a JSON Schema. Returns null when it fits, or a sentence that names the argument at fault, e.g.
 * `Missing required argument "updates[0].styles".` Covers the parts of JSON Schema that tool schemas use.
 */
export function validateArgs(schema, value, path = '', root = schema, depth = 0) {
  const subject = path ? `Argument "${path}"` : 'The arguments';
  if (depth > MAX_DEPTH) return `${subject} is nested too deeply.`;
  const spec = resolveRef(schema, root);
  const check = (child, childValue, childPath) => validateArgs(child, childValue, childPath, root, depth + 1);

  if (!matchesType(spec, value)) return `${subject} must be of type ${typesOf(spec).join(' or ')}.`;
  if (has(spec, 'const') && value !== spec.const) return `${subject} must be ${JSON.stringify(spec.const)}.`;
  if (spec.enum && !spec.enum.includes(value)) return `${subject} must be one of: ${spec.enum.join(', ')} (got ${JSON.stringify(value)}).`;

  for (const key of ['anyOf', 'oneOf']) {
    if (!spec[key]) continue;
    const results = spec[key].map((branch) => ({ branch: resolveRef(branch, root), problem: check(branch, value, path) }));
    const fitting = results.filter((result) => !result.problem).length;
    if (key === 'oneOf' && fitting > 1) return `${subject} matches more than one of the allowed forms.`;
    if (fitting) continue;
    const near = results.filter(({ branch }) => matchesType(branch, value));
    if (!near.length) return `${subject} must be of type ${[...new Set(results.flatMap(({ branch }) => typesOf(branch)))].join(' or ')}.`;
    if (near.length === 1) return near[0].problem;
    return `${subject} doesn't match any allowed form. ${[...new Set(near.map((result) => result.problem))].join(' Or: ')}`;
  }

  if (typeof value === 'string') {
    const length = [...value].length;
    if (spec.minLength !== undefined && length < spec.minLength) {
      return spec.minLength === 1 ? `${subject} must not be empty.` : `${subject} must have at least ${spec.minLength} characters.`;
    }
    if (spec.maxLength !== undefined && length > spec.maxLength) return `${subject} must have at most ${spec.maxLength} characters.`;
    if (spec.pattern !== undefined && !new RegExp(spec.pattern, 'u').test(value)) return `${subject} must match the pattern ${spec.pattern}.`;
  }

  if (typeof value === 'number') {
    if (spec.minimum !== undefined && value < spec.minimum) return `${subject} must be at least ${spec.minimum}.`;
    if (spec.maximum !== undefined && value > spec.maximum) return `${subject} must be at most ${spec.maximum}.`;
    if (spec.exclusiveMinimum !== undefined && value <= spec.exclusiveMinimum) return `${subject} must be more than ${spec.exclusiveMinimum}.`;
    if (spec.exclusiveMaximum !== undefined && value >= spec.exclusiveMaximum) return `${subject} must be less than ${spec.exclusiveMaximum}.`;
  }

  if (Array.isArray(value)) {
    const count = (n) => `${n} item${n === 1 ? '' : 's'}`;
    if (spec.minItems !== undefined && value.length < spec.minItems) return `${subject} must have at least ${count(spec.minItems)}.`;
    if (spec.maxItems !== undefined && value.length > spec.maxItems) return `${subject} must have at most ${count(spec.maxItems)}.`;
    for (let i = 0; spec.items && i < value.length; i += 1) {
      const problem = check(spec.items, value[i], at(path, i));
      if (problem) return problem;
    }
  }

  if (isPlainObject(value)) {
    const properties = spec.properties || {};
    for (const key of spec.required || []) {
      if (!has(value, key) || value[key] === undefined) return `Missing required argument "${at(path, key)}".`;
    }
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) continue;
      if (spec.propertyNames && check(spec.propertyNames, key, at(path, key))) return `"${key}" can't be used as a name in ${subject.toLowerCase()}.`;
      const known = has(properties, key);
      if (!known && spec.additionalProperties === false) {
        return `Unknown argument "${at(path, key)}". Allowed: ${Object.keys(properties).join(', ') || 'none'}.`;
      }
      const child = known ? properties[key] : spec.additionalProperties;
      const problem = isPlainObject(child) ? check(child, item, at(path, key)) : null;
      if (problem) return problem;
    }
  }
  return null;
}

/** Arguments that hold ids. An id becomes an object key in a saved project, where some names already mean something. */
const ID_KEYS = new Set([
  'id', 'nodeId', 'parentId', 'targetNodeId', 'pageId', 'componentId', 'before', 'after', 'commentThreadId', 'fileId', 'resourceId', 'cloneFileId',
  'nodeIds', 'order', 'removeDividerIds', 'resourceIds'
]);
const ENTRY_KEYS = ['updates', 'moves', 'nodes'];

function findReservedId(args) {
  for (const [key, value] of Object.entries(args)) {
    if (ID_KEYS.has(key)) {
      const found = [].concat(value).find(isReservedId);
      if (found !== undefined) return found;
    } else if (ENTRY_KEYS.includes(key) && Array.isArray(value)) {
      for (const entry of value) {
        const found = isPlainObject(entry) ? findReservedId(entry) : undefined;
        if (found !== undefined) return found;
      }
    } else if (key === 'nodes' && isPlainObject(value)) {
      const found = Object.keys(value).find(isReservedId);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** What is wrong with the arguments of a call, or null */
export function validateToolCall(name, rawArgs) {
  const tool = TOOL_BY_NAME.get(name);
  if (!tool) return `Unknown tool: ${name}`;
  const { inputSchema } = tool;
  let args = rawArgs ?? {};
  if (!isPlainObject(args)) return 'Arguments must be a JSON object.';
  if (LEGACY_NAMES.has(name)) args = Object.fromEntries(Object.entries(args).filter(([, value]) => value !== null));
  const problem = validateArgs(inputSchema, args);
  if (problem) return problem;
  const blank = inputSchema.required.find((key) => typeof args[key] === 'string' && !args[key].trim());
  if (blank) return `Argument "${blank}" must not be empty.`;
  const reserved = findReservedId(args);
  return reserved === undefined ? null : `"${reserved.trim()}" is a reserved name and can't be used as an id.`;
}

/* ─────────────────────────── results and hooks ─────────────────────────── */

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
  return okResult(result);
}

/** An image block when the image's data is at hand, and what is known about it either way */
function imageResult(result) {
  const image = isPlainObject(result) ? result.image : null;
  const embedded = /^data:([^;,]+);base64,(.+)$/is.exec(image?.src ?? image?.url ?? '');
  const mimeType = image?.mimeType ?? embedded?.[1];
  const data = image?.data ?? embedded?.[2];
  if (!data || !/^image\//.test(mimeType ?? '')) return okResult(result);
  const { data: _data, src: _src, url: _url, ...about } = image;
  return {
    content: [
      { type: 'image', data, mimeType },
      { type: 'text', text: JSON.stringify({ ...result, image: { ...about, mimeType } }) }
    ]
  };
}

function getFailure(result) {
  if (result && typeof result === 'object' && result.ok === false) {
    return String(result.error || result.message || 'Operation failed.');
  }
  return null;
}

function mutationFailure(result) {
  return result === false || result === null ? 'Operation failed.' : getFailure(result);
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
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

function pageSummary(page) {
  return {
    id: page.id,
    title: page.title,
    icon: page.icon ?? null,
    divider: Boolean(page.divider),
    background: page.background ?? null
  };
}

const uniqueIds = (ids) => [...new Set(ids.map((id) => id.trim()).filter(Boolean))];

function wildcardMatch(pattern, value) {
  const source = String(pattern).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*+/g, '[\\s\\S]*');
  return new RegExp(`^${source}$`, 'i').test(String(value ?? ''));
}

/* ─────────────────────────── page markup, without a DOM ─────────────────────────── */

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const CHILDLESS_TAGS = new Set([...VOID_TAGS, 'svg', 'video', 'canvas']);
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: '\u00A0' };
const UNITLESS = /^(?:opacity|z-index|flex|flex-grow|flex-shrink|order|font-weight|line-height|zoom|scale|aspect-ratio|column-count|orphans|widows|grid-(?:row|column|area).*|(?:fill|stroke|stop|flood)-opacity|animation-iteration-count|-webkit-line-clamp|--.*)$/;
const kebab = (prop) => (prop.startsWith('--') ? prop : prop.replace(/^(webkit|moz)(?=[A-Z])/i, '-$1').replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`).toLowerCase());

const decodeHtml = (text) => String(text ?? '').replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => {
  if (name) return ENTITIES[name.toLowerCase()] ?? all;
  const code = parseInt(hex ?? dec, hex ? 16 : 10);
  return code <= 0x10FFFF ? String.fromCodePoint(code) : all;
});
const plainText = (html) => decodeHtml(String(html ?? '').replace(/<!--[\s\S]*?-->|<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

/** Where every element of some markup starts and ends. `attrs` holds the attributes as they are written, still encoded. */
function parseMarkup(html) {
  const root = { tag: '', attrs: new Map(), children: [], parent: null, start: 0, openEnd: 0, closeStart: html.length, end: html.length };
  let open = root;
  for (const match of html.matchAll(/<!--[\s\S]*?-->|<(\/?)([a-z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/gi)) {
    const [text, closing, name, rest] = match;
    if (!name) continue;
    const tag = name.toLowerCase();
    const end = match.index + text.length;
    if (closing) {
      let target = open;
      while (target !== root && target.tag !== tag) target = target.parent;
      if (target === root) continue;
      for (; open !== target; open = open.parent) open.closeStart = open.end = match.index;
      target.closeStart = match.index;
      target.end = end;
      open = target.parent;
      continue;
    }
    const attrs = new Map();
    for (const [, key, double, single, bare] of rest.matchAll(/([^\s=/"'>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) attrs.set(key, double ?? single ?? bare ?? '');
    const node = { tag, name, attrs, children: [], parent: open, start: match.index, openEnd: end, closeStart: end, end };
    open.children.push(node);
    node.selfClosed = /\/\s*$/.test(rest);
    if (!VOID_TAGS.has(tag) && !node.selfClosed) open = node;
  }
  for (; open !== root; open = open.parent) open.closeStart = open.end = html.length;
  return root;
}

const attr = (node, name) => (node.attrs.has(name) ? decodeHtml(node.attrs.get(name)) : null);
const nodeIdOf = (node) => attr(node, 'data-node-id');
const classesOf = (node) => (attr(node, 'class') || '').split(/\s+/).filter(Boolean);
const isBoard = (node) => classesOf(node).includes('paper-artboard');
/** Parts of the app that sit between the layers */
const isChrome = (node) => node.tag === 'canvas' || node.attrs.has('data-shader-chip') || classesOf(node).some((name) => name === 'ab-label' || name === 'comment-pin');

function* descendants(node) {
  for (const child of node.children) {
    if (isChrome(child)) continue;
    yield child;
    if (child.tag !== 'svg') yield* descendants(child);
  }
}

/** The nearest elements below a node that have an id */
const layersOf = (node) => (node.tag === 'svg' ? [] : node.children.filter((child) => !isChrome(child))
  .flatMap((child) => (nodeIdOf(child) ? [child] : layersOf(child))));

/** The opening tag again, with some attributes changed. null removes one. */
function openingTag(node, changes) {
  const attrs = new Map(node.attrs);
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) attrs.delete(key);
    else attrs.set(key, escapeHtml(value));
  }
  const written = [...attrs].map(([key, value]) => ` ${key}="${value.replace(/"/g, '&quot;')}"`).join('');
  return `<${node.name}${written}${node.selfClosed ? ' /' : ''}>`;
}

const readStyle = (css) => new Map(splitTopLevel(css || '', ';').map((part) => {
  const colon = part.indexOf(':');
  return [part.slice(0, colon).trim(), part.slice(colon + 1).trim()];
}).filter(([prop, value]) => prop && value));
const writeStyle = (style) => [...style].map(([prop, value]) => `${prop}: ${value};`).join(' ') || null;

/** Styles from an agent as CSS declarations. Refuses what the sanitizer would drop. */
function cleanStyles(styles) {
  return Object.entries(styles).map(([key, value]) => {
    const prop = kebab(key);
    const text = typeof value === 'number' && value !== 0 && !UNITLESS.test(prop) ? `${value}px` : String(value).trim();
    if (!text) return [prop, null];
    const kept = /^(?:--)?[\w-]+$/.test(prop)
      ? readStyle(attr(parseMarkup(jsxToSafeHtml(`<i style="${escapeHtml(`${prop}: ${text}`)}"></i>`)).children[0], 'style'))
      : new Map();
    if (kept.size !== 1 || !kept.has(prop)) throw new Error(`Nothing was changed. Not valid CSS here: ${key}: ${value}`);
    return [prop, kept.get(prop)];
  });
}

function applyCss(style, declarations) {
  for (const [prop, value] of declarations) {
    if (value === null) style.delete(prop);
    else style.set(prop, value);
  }
  return style;
}

const INLINE_TEXT_TAGS = new Set(['b', 'strong', 'em', 'i', 'span', 'a', 'code', 'small', 'mark', 'br']);
const RICH_TEXT_TAGS = new Set(['b', 'strong', 'i', 'em', 'u', 's', 'span', 'a', 'code', 'small', 'sub', 'sup', 'mark', 'br', 'p']);
const RICH_TEXT_DROP = new Set([
  'img', 'svg', 'canvas', 'video', 'audio', 'iframe', 'object', 'embed', 'picture', 'source', 'input',
  'textarea', 'select', 'button', 'form', 'template', 'script', 'style', 'link', 'meta', 'hr'
]);
const RICH_TEXT_STYLES = new Set([
  'color', 'font', 'font-family', 'font-size', 'font-weight', 'font-style', 'font-variant',
  'letter-spacing', 'line-height', 'text-transform', 'text-decoration', 'text-decoration-color',
  'text-decoration-style', 'text-underline-offset', 'background-clip', '-webkit-background-clip',
  '-webkit-text-fill-color', '-webkit-text-stroke', '-webkit-text-stroke-width', '-webkit-text-stroke-color',
  'white-space', 'opacity'
]);

/** Strips block tags and non-text CSS from rich HTML sent to set_text_content, without a DOM. */
function sanitizeRichTextHtml(html) {
  const source = String(html ?? '');
  const root = parseMarkup(source);
  const filterStyle = (raw) => {
    const kept = [];
    for (const decl of splitTopLevel(raw || '', ';')) {
      const colon = decl.indexOf(':');
      if (colon <= 0) continue;
      const prop = decl.slice(0, colon).trim().toLowerCase();
      const value = decl.slice(colon + 1).trim();
      if (!value || !RICH_TEXT_STYLES.has(prop)) continue;
      if (/url\s*\(|expression\s*\(|javascript:|vbscript:|@import|-moz-binding|behavior\s*:/i.test(value)) continue;
      kept.push(`${prop}: ${value}`);
    }
    return kept.length ? `${kept.join('; ')};` : null;
  };
  const childrenHtml = (container) => {
    let out = '';
    let cursor = container.openEnd;
    for (const child of container.children) {
      out += source.slice(cursor, child.start);
      out += nodeHtml(child);
      cursor = child.end;
    }
    out += source.slice(cursor, container.closeStart);
    return out;
  };
  const nodeHtml = (node) => {
    if (RICH_TEXT_DROP.has(node.tag)) return '';
    const inner = childrenHtml(node);
    if (!RICH_TEXT_TAGS.has(node.tag)) return inner;
    const attrs = [];
    if (node.tag === 'a') {
      for (const name of ['href', 'target', 'rel']) {
        const value = attr(node, name);
        if (value != null) attrs.push(`${name}="${escapeHtml(value)}"`);
      }
    }
    const style = filterStyle(attr(node, 'style'));
    if (style) attrs.push(`style="${escapeHtml(style)}"`);
    const joined = attrs.length ? ` ${attrs.join(' ')}` : '';
    if (VOID_TAGS.has(node.tag)) return `<${node.tag}${joined} />`;
    return `<${node.tag}${joined}>${inner}</${node.tag}>`;
  };
  return childrenHtml(root);
}

function hasDirectTextNode(html, node) {
  let cursor = node.openEnd;
  const isText = (chunk) => Boolean(decodeHtml(String(chunk).replace(/<!--[\s\S]*?-->/g, '')).trim());
  for (const child of node.children) {
    if (isText(html.slice(cursor, child.start))) return true;
    cursor = child.end;
  }
  return isText(html.slice(cursor, node.closeStart));
}

const pxOf = (value) => (/^-?[\d.]+(?:px)?$/.test(value ?? '') ? parseFloat(value) : null);

/** Layers of a document that has no canvas: reads and edits the markup of its pages */
class MarkupLayers {
  constructor(doc) { this.doc = doc; }

  pages() { return this.doc.pages.filter((page) => !page.divider); }

  page(pageId) {
    const page = this.doc.getPage(pageId ?? this.doc.activePageId);
    if (!page) throw new Error(`Page not found: ${pageId}`);
    if (page.divider) throw new Error(`"${page.title}" is a divider, not a page.`);
    return page;
  }

  root(page) { return parseMarkup(page.html || ''); }

  lookup(nodeId) {
    for (const page of this.pages()) {
      if (!page.html?.includes('data-node-id')) continue;
      for (const node of descendants(this.root(page))) if (nodeIdOf(node) === nodeId) return { page, node };
    }
    return null;
  }

  find(nodeId) {
    const found = this.lookup(nodeId.trim());
    if (!found) throw new Error(`Node not found: ${nodeId}`);
    return found;
  }

  ids() {
    return new Set(this.pages().flatMap((page) => [...descendants(this.root(page))].map(nodeIdOf).filter(Boolean)));
  }

  /** Replaces part of a page's markup */
  splice(page, start, end, text) {
    this.doc.setPageHtml(page.id, page.html.slice(0, start) + text + page.html.slice(end));
  }

  setAttrs({ page, node }, changes) { this.splice(page, node.start, node.openEnd, openingTag(node, changes)); }

  outer({ page, node }) { return page.html.slice(node.start, node.end); }

  inner({ page, node }) { return page.html.slice(node.openEnd, node.closeStart); }

  /** Gives every layer in some new markup an id no other layer has. `fresh` renews the ones it came with. */
  withIds(html, fresh = false) {
    const used = this.ids();
    const idMap = {};
    let n = 0;
    let out = html;
    const renamed = [];
    for (const node of descendants(parseMarkup(html))) {
      const id = nodeIdOf(node);
      if (id && !fresh && !used.has(id) && !isReservedId(id)) { used.add(id); continue; }
      do n += 1; while (used.has(`mcp-${n}`));
      if (id) idMap[id] = `mcp-${n}`;
      renamed.push([node, `mcp-${n}`]);
    }
    for (const [node, id] of renamed.reverse()) out = out.slice(0, node.start) + openingTag(node, { 'data-node-id': id }) + out.slice(node.openEnd);
    return { html: out, idMap, roots: layersOf(parseMarkup(out)).map(nodeIdOf) };
  }

  describe({ page, node }) {
    const ref = attr(node, 'data-component-ref');
    const comp = ref ? this.doc.getComponent(ref) : null;
    const kids = layersOf(node);
    const style = readStyle(attr(node, 'style'));
    const label = attr(node, 'data-label') || comp?.name || node.tag;
    const innerHtml = page.html.slice(node.openEnd, node.closeStart);
    const contentChildren = node.children.filter((child) => !isChrome(child));
    const mixedInlineText = kids.length > 0 && hasDirectTextNode(page.html, node) && contentChildren.length > 0
      && contentChildren.every((child) => INLINE_TEXT_TAGS.has(child.tag));
    const text = CHILDLESS_TAGS.has(node.tag) || (kids.length && !mixedInlineText) ? '' : plainText(innerHtml);
    const shader = attr(node, 'data-shader');
    let parent = node.parent;
    while (parent.parent && !nodeIdOf(parent)) parent = parent.parent;
    const type = attr(node, 'data-slot') ? 'slot' : comp ? 'component-instance' : isBoard(node) ? 'artboard' : shader ? 'shader'
      : node.tag === 'img' ? 'image' : node.tag === 'svg' ? 'svg' : text ? 'text' : 'frame';
    const size = Object.fromEntries([['x', 'left'], ['y', 'top'], ['width', 'width'], ['height', 'height']]
      .map(([key, prop]) => [key, pxOf(style.get(prop))]).filter(([, value]) => value !== null));
    return {
      nodeId: nodeIdOf(node), name: label, label, type, tag: node.tag, pageId: page.id, parentId: nodeIdOf(parent) || page.id,
      ...size,
      ...(text && { text: text.slice(0, 200), textContent: text.slice(0, 200) }),
      ...(shader && { shader }),
      ...(comp && { componentId: comp.id, component: comp.name, props: this.instanceProps(node, 'data-props') }),
      childCount: kids.length, childIds: kids.map(nodeIdOf)
    };
  }

  instanceProps(node, name) {
    try { return JSON.parse(attr(node, name) || '{}'); } catch { return {}; }
  }

  styles({ node }) {
    return Object.fromEntries([...readStyle(attr(node, 'style'))].map(([prop, value]) => [prop.startsWith('--') ? prop : camel(prop), value]));
  }

  /** A node, or a whole page as if it were one */
  target(id) {
    const page = this.doc.getPage(id);
    return page && !page.divider ? { page, node: this.root(page), isPage: true } : this.lookup(id);
  }

  summary({ page, node, isPage }, depth) {
    const kids = layersOf(node);
    const about = isPage ? { nodeId: page.id, name: page.title, type: 'page', pageId: page.id } : this.describe({ page, node });
    delete about.childIds;
    return depth <= 0
      ? { ...about, ...(kids.length && { truncatedChildrenCount: kids.length }) }
      : { ...about, children: kids.map((kid) => this.summary({ page, node: kid }, depth - 1)) };
  }

  search({ name, textValue, filters = [], componentId, nodeId, pageId }) {
    const scopes = nodeId ? [this.target(nodeId) ?? this.find(nodeId)] : (pageId ? [this.page(pageId)] : this.pages()).map((page) => ({ page, node: this.root(page) }));
    const nodes = scopes.flatMap(({ page, node }) => [...(nodeIdOf(node) ? [node] : []), ...descendants(node)].map((item) => ({ page, node: item })));
    return nodes.filter((item) => nodeIdOf(item.node)).map((item) => ({ item, info: this.describe(item) })).filter(({ item, info }) => {
      if (name && !wildcardMatch(name, info.name)) return false;
      if (textValue && !(info.text && wildcardMatch(textValue, info.text))) return false;
      if (componentId && info.componentId !== componentId && info.component !== componentId) return false;
      const style = [...readStyle(attr(item.node, 'style'))];
      const nameMatch = (styleName, prop) => {
        if (!styleName) return true;
        if (wildcardMatch(styleName, prop) || wildcardMatch(styleName, camel(prop))) return true;
        const wanted = kebab(styleName);
        if (!styleName.includes('*') && wanted.startsWith(`${prop}-`)) return true;
        return false;
      };
      const tokenOf = (styleValue) => {
        const raw = String(styleValue ?? '').trim();
        const match = raw.match(/^var\(\s*(--[\w-]+)\s*\)$/);
        return match ? match[1] : raw;
      };
      return filters.every(({ styleName, styleValue }) => {
        const token = styleValue != null && tokenOf(styleValue).startsWith('--') ? tokenOf(styleValue) : null;
        return style.some(([prop, value]) => {
          if (!nameMatch(styleName, prop)) return false;
          if (!styleValue) return true;
          if (token) return value.includes(token) || value.includes(`var(${token})`);
          return wildcardMatch(styleValue, value);
        });
      });
    }).map(({ info }) => info);
  }

  /* ── editing ── */

  freeSpot(page) {
    const boards = this.root(page).children.filter(isBoard).map((node) => readStyle(attr(node, 'style')));
    if (!boards.length) return { left: 60, top: 60 };
    return {
      left: Math.max(...boards.map((style) => (pxOf(style.get('left')) || 0) + (pxOf(style.get('width')) || 390))) + 40,
      top: Math.min(...boards.map((style) => pxOf(style.get('top')) || 0))
    };
  }

  addBoard(page, { id, name = 'Artboard', x, y, declarations = [], html = '' }) {
    if (id && this.ids().has(id)) throw new Error(`A node with id "${id}" already exists.`);
    const spot = this.freeSpot(page);
    const style = applyCss(new Map([
      ['left', `${x ?? spot.left}px`], ['top', `${y ?? spot.top}px`], ['width', '390px'], ['background-color', '#FFFFFF'], ['display', 'flex'], ['flex-direction', 'column']
    ]), declarations);
    const shell = `<article class="paper-artboard"${id ? ` data-node-id="${escapeHtml(id)}"` : ''} data-label="${escapeHtml(name)}" style="${escapeHtml(writeStyle(style))}">${html}</article>`;
    const made = this.withIds(shell);
    const before = page.html?.trim() ? `${page.html}\n` : '';
    this.doc.setPageHtml(page.id, before + made.html);
    return { nodeId: made.roots[0], html: made.html };
  }

  setStyles(nodeId, styles) {
    const declarations = cleanStyles(styles);
    const found = this.find(nodeId);
    this.setAttrs(found, { style: writeStyle(applyCss(readStyle(attr(found.node, 'style')), declarations)) });
    return { nodeId, styles };
  }

  /** What an element holds besides layers, which stays when its content is replaced */
  chromeOf({ page, node }) { return node.children.filter(isChrome).map((child) => page.html.slice(child.start, child.end)).join(''); }

  setText(nodeId, html) {
    const found = this.find(nodeId);
    if (CHILDLESS_TAGS.has(found.node.tag)) throw new Error(`${nodeId} is a <${found.node.tag}>, which has no text.`);
    const source = html == null ? '' : String(html);
    const markup = /<[a-z!/]/i.test(source);
    if (layersOf(found.node).length && !markup) throw new Error(`${nodeId} contains other layers. Set the text of the layer inside it: ${layersOf(found.node).map(nodeIdOf).join(', ')}`);
    const content = markup ? this.withIds(sanitizeRichTextHtml(jsxToSafeHtml(source))).html : escapeHtml(source);
    this.splice(found.page, found.node.openEnd, found.node.closeStart, this.chromeOf(found) + content);
    return { nodeId, text: plainText(content) };
  }

  rename(nodeId, name) {
    if (!name.trim()) throw new Error('A layer name can\'t be empty.');
    const found = this.find(nodeId);
    const tab = found.node.children.find((child) => classesOf(child).includes('ab-label'));
    if (tab) this.splice(found.page, tab.openEnd, tab.closeStart, escapeHtml(name.trim()));
    this.setAttrs(found, { 'data-label': name.trim() });
  }

  remove(nodeId) {
    const { page, node } = this.find(nodeId);
    this.splice(page, node.start, node.end, '');
  }

  /** Where children of a node go: into the slot, for a component instance */
  container(target, slot) {
    if (target.isPage) return target;
    const { page, node } = target;
    if (CHILDLESS_TAGS.has(node.tag)) throw new Error(`A <${node.tag}> can't hold other layers.`);
    if (!attr(node, 'data-component-ref')) {
      if (slot) throw new Error(`Slot "${slot}" not found: target ${nodeIdOf(node)} is not a component instance.`);
      return target;
    }
    const slots = [...descendants(node)].filter((item) => attr(item, 'data-slot'));
    const named = (names) => slots.find((item) => names.includes(attr(item, 'data-slot')));
    const wanted = slot ? named(/^(?:default|children)$/.test(slot) ? ['default', 'children'] : [slot]) : named(['default', 'children']) ?? (slots.length === 1 ? slots[0] : null);
    if (slot && !wanted) throw new Error(`Slot "${slot}" not found on component instance ${nodeIdOf(node)}.`);
    return wanted ? { page, node: wanted } : target;
  }

  /** Markup of a layer for its new place: artboards have a position on the page, other layers don't */
  fitted(html, page, { onPage, name }) {
    const [node] = parseMarkup(html).children;
    if (!node || onPage === isBoard(node)) return html;
    const style = readStyle(attr(node, 'style'));
    for (const prop of ['left', 'top', 'position']) style.delete(prop);
    if (onPage) {
      const { left, top } = this.freeSpot(page);
      applyCss(style, [['left', `${left}px`], ['top', `${top}px`]]);
    }
    const classes = classesOf(node).filter((item) => item !== 'paper-artboard').concat(onPage ? 'paper-artboard' : []);
    const label = onPage ? { 'data-label': attr(node, 'data-label') || name || 'Frame' } : {};
    return openingTag(node, { class: classes.join(' ') || null, style: writeStyle(style), ...label }) + html.slice(node.openEnd);
  }

  insert(target, html, index = Infinity) {
    const kids = layersOf(target.node);
    this.splice(target.page, ...(index < kids.length ? [kids[index].start, kids[index].start] : [target.node.closeStart, target.node.closeStart]), html);
  }

  write({ targetNodeId, mode, slot }, safeHtml) {
    const target = this.target(targetNodeId.trim()) ?? this.find(targetNodeId);
    const { page, node, isPage } = target;
    if (!parseMarkup(safeHtml).children.length && !safeHtml.trim()) throw new Error('There was nothing to draw in that markup.');
    if (isPage) {
      const made = this.withIds(safeHtml);
      const [only] = parseMarkup(made.html).children;
      if (made.roots.length === 1 && only.attrs.has('data-component-ref') && only.end - only.start === made.html.trim().length) {
        const html = this.fitted(made.html, page, { onPage: true, name: this.doc.getComponent(attr(only, 'data-component-ref'))?.name });
        this.doc.setPageHtml(page.id, page.html?.trim() ? `${page.html}\n${html}` : html);
        return { nodeId: made.roots[0], nodeIds: made.roots, pageId: page.id, html };
      }
      const board = this.addBoard(page, { html: safeHtml });
      return { nodeId: board.nodeId, nodeIds: [board.nodeId], pageId: page.id, html: board.html };
    }
    const about = { pageId: page.id };
    if (slot || mode !== 'replace') {
      const place = this.container(target, slot);
      const made = this.withIds(safeHtml);
      // Whatever a slot shows by default makes way for the first thing written into it
      if (place.node !== node && (mode === 'replace' || !this.customSlots(target).has(attr(place.node, 'data-slot')))) {
        this.splice(page, place.node.openEnd, place.node.closeStart, made.html);
      } else this.insert(place, made.html);
      return { nodeId: made.roots[0] ?? targetNodeId, nodeIds: made.roots, parentId: targetNodeId, ...(slot && { slot }), ...about, html: made.html };
    }
    this.splice(page, node.start, node.end, '');
    const made = this.withIds(safeHtml);
    let html = made.html;
    let ids = made.roots;
    if (isBoard(node)) {
      // An artboard's place is taken by another artboard, at the same spot
      const style = readStyle(attr(node, 'style'));
      const single = ids.length === 1 && parseMarkup(html).children.length === 1;
      if (single) {
        html = this.fitted(html, page, { onPage: true, name: attr(node, 'data-label') });
        const [board] = parseMarkup(html).children;
        const kept = readStyle(attr(board, 'style'));
        for (const prop of ['width', 'height', 'min-height', 'background-color', 'background']) {
          if (style.get(prop) && !kept.get(prop)) kept.set(prop, style.get(prop));
        }
        html = openingTag(board, { style: writeStyle(kept) }) + html.slice(board.openEnd);
      } else html = `${openingTag(node, {})}${html}</${node.name}>`;
      const [board] = parseMarkup(html).children;
      const next = applyCss(readStyle(attr(board, 'style')), ['left', 'top'].map((prop) => [prop, style.get(prop) ?? null]));
      html = openingTag(board, { style: writeStyle(next) }) + html.slice(board.openEnd);
      ids = [nodeIdOf(board)];
    }
    this.splice(page, node.start, node.start, html);
    return { nodeId: ids[0] ?? null, nodeIds: ids, replacedNodeId: targetNodeId, ...about, html };
  }

  duplicate({ id, parentId }) {
    const source = this.find(id);
    const copy = this.withIds(this.outer(source), true);
    const parent = parentId ? this.target(parentId.trim()) ?? this.find(parentId) : null;
    let { html } = copy;
    if (isBoard(source.node) && (!parent || parent.isPage)) {
      const page = parent?.page ?? source.page;
      const { left, top } = this.freeSpot(page);
      const [node] = parseMarkup(html).children;
      html = openingTag(node, {
        'data-label': `${attr(node, 'data-label') || 'Frame'} Copy`,
        style: writeStyle(applyCss(readStyle(attr(node, 'style')), [['left', `${left}px`], ['top', `${top}px`]]))
      }) + html.slice(node.openEnd);
    } else if (parent) html = this.fitted(html, parent.page, { onPage: Boolean(parent.isPage) });
    if (parent) this.insert(this.container(parent), html);
    else this.splice(source.page, source.node.end, source.node.end, html);
    const nodeId = copy.idMap[id];
    return { result: { sourceId: id, nodeId, parentId: this.describe(this.find(nodeId)).parentId }, idMap: copy.idMap };
  }

  move({ nodeId, before, after, parentId, index }) {
    const source = this.find(nodeId);
    const anchorId = before ?? after ?? parentId;
    const anchor = before ?? after ? this.find(anchorId) : this.target(anchorId.trim()) ?? this.find(anchorId);
    if (before === nodeId || after === nodeId) throw new Error('Cannot move a node relative to itself.');
    if (anchor.page === source.page && !anchor.isPage && anchor.node.start >= source.node.start && anchor.node.end <= source.node.end) {
      throw new Error('A layer can\'t be moved into itself.');
    }
    if (parentId && !anchor.isPage) this.container(anchor);
    const oldParent = this.describe(source).parentId;
    const html = this.outer(source);
    this.splice(source.page, source.node.start, source.node.end, '');
    // Offsets have shifted, so the destination is looked up again
    const place = parentId ? this.container(this.target(anchorId.trim())) : this.find(anchorId);
    const onPage = parentId ? Boolean(place.isPage) : !place.node.parent.parent;
    const fitted = this.fitted(html, place.page, { onPage });
    if (parentId) this.insert(place, fitted, index);
    else {
      const offset = before ? place.node.start : place.node.end;
      this.splice(place.page, offset, offset, fitted);
    }
    const now = this.describe(this.find(nodeId));
    const siblings = layersOf(this.target(now.parentId).node).map(nodeIdOf);
    return { result: { nodeId, parentId: now.parentId, index: siblings.indexOf(nodeId), pageId: now.pageId }, parents: [oldParent, now.parentId] };
  }

  setShader(nodeId, props, resetProps = []) {
    const found = this.find(nodeId);
    const names = {
      type: 'data-shader', angle: 'data-shader-angle', tilt: 'data-shader-tilt', speed: 'data-shader-speed', intensity: 'data-shader-intensity',
      scale: 'data-shader-scale', tintHex: 'data-shader-tint'
    };
    const unknown = [...Object.keys(props), ...resetProps].filter((key) => !has(names, key));
    if (unknown.length) throw new Error(`Shaders have no "${unknown.join('", "')}". Use ${Object.keys(names).join(', ')}.`);
    const id = props.type ? SHADER_TAGS[props.type] ?? props.type : attr(found.node, 'data-shader');
    const tag = Object.keys(SHADER_TAGS).find((name) => SHADER_TAGS[name] === id);
    if (!tag) throw new Error(`Unknown shader "${id}". Use one of: ${SHADER_IDS.join(', ')}`);
    const [drawn] = parseMarkup(jsxToSafeHtml(`<${tag} {...${JSON.stringify(props)}} />`)).children;
    this.setAttrs(found, Object.fromEntries([...Object.keys(props), ...resetProps].map((key) => [names[key], attr(drawn, names[key])])));
    return { nodeId, props };
  }

  setProps(nodeId, props = {}, resetProps = []) {
    const { node } = this.find(nodeId);
    const comp = this.doc.getComponent(attr(node, 'data-component-ref'));
    if (!comp) {
      if (!attr(node, 'data-shader')) throw new Error(`${nodeId} is not a component instance or a shader.`);
      return this.setShader(nodeId, props, resetProps);
    }
    const unknown = [...Object.keys(props), ...resetProps].filter((key) => !has(comp.props || {}, key) && !new RegExp(`\\b${key.replace(/[^\w$]/g, '')}\\b`).test(comp.jsx));
    if (unknown.length) throw new Error(`${comp.name} has no "${unknown.join('", "')}". Its props: ${Object.keys(comp.props || {}).join(', ') || 'none'}`);
    const own = { ...this.instanceProps(node, 'data-own-props'), ...props };
    for (const key of resetProps) delete own[key];
    this.redraw(nodeId, comp, own);
    return { nodeId, componentId: comp.id, props: { ...comp.props, ...own } };
  }

  draw(comp, own) {
    return jsxToSafeHtml(`<${comp.name} {...${JSON.stringify(own)}} />`, { components: this.doc.listComponents(), slotMarkers: true });
  }

  /** The slots of an instance that hold something else than the component puts there, with their content */
  customSlots({ page, node }) {
    const comp = this.doc.getComponent(attr(node, 'data-component-ref'));
    if (!comp) return new Map();
    const slots = (html, root) => new Map([...descendants(root)].filter((item) => attr(item, 'data-slot'))
      .map((item) => [attr(item, 'data-slot'), html.slice(item.openEnd, item.closeStart)]));
    const bare = (html) => [...descendants(parseMarkup(html))].reverse()
      .reduce((out, item) => out.slice(0, item.start) + openingTag(item, { 'data-node-id': null }) + out.slice(item.openEnd), html);
    const html = this.draw(comp, this.instanceProps(node, 'data-own-props'));
    const plain = slots(html, parseMarkup(html));
    return new Map([...slots(page.html, node)].filter(([name, content]) => bare(content) !== bare(plain.get(name) ?? '')));
  }

  /** Instances of a component that are drawn on their own, so not the fixed parts of other instances */
  instancesOf(comp) {
    return this.pages().flatMap((page) => [...descendants(this.root(page))].filter((node) => {
      if (!nodeIdOf(node) || this.doc.getComponent(attr(node, 'data-component-ref')) !== comp) return false;
      let up = node.parent;
      while (up.parent && !up.attrs.has('data-slot') && !up.attrs.has('data-component-ref')) up = up.parent;
      return !up.attrs.has('data-component-ref') || up.attrs.has('data-slot');
    }).map((node) => ({ nodeId: nodeIdOf(node), own: this.instanceProps(node, 'data-own-props'), filled: this.customSlots({ page, node }) })));
  }

  /** Draws an instance again from its component. What was put in its slots stays. */
  redraw(nodeId, comp, own, filled = this.customSlots(this.find(nodeId))) {
    const found = this.find(nodeId);
    let html = this.draw(comp, own);
    for (const [name, content] of filled) {
      const slot = [...descendants(parseMarkup(html))].find((item) => attr(item, 'data-slot') === name);
      if (slot) html = html.slice(0, slot.start) + html.slice(slot.start, slot.openEnd) + content + html.slice(slot.closeStart);
    }
    this.splice(found.page, found.node.start, found.node.end, '');
    const [drawn] = parseMarkup(html).children;
    const old = readStyle(attr(found.node, 'style'));
    const style = applyCss(readStyle(attr(drawn, 'style')), ['left', 'top'].filter((prop) => old.has(prop)).map((prop) => [prop, old.get(prop)]));
    const { html: next } = this.withIds(openingTag(drawn, {
      'data-node-id': nodeId, class: attr(found.node, 'class'), 'data-label': attr(found.node, 'data-label'), style: writeStyle(style)
    }) + html.slice(drawn.openEnd));
    this.splice(found.page, found.node.start, found.node.start, next);
  }

  resetInstance(nodeId) {
    const { node } = this.find(nodeId);
    const comp = this.doc.getComponent(attr(node, 'data-component-ref'));
    if (!comp) throw new Error(`${nodeId} is not a component instance.`);
    this.redraw(nodeId, comp, this.instanceProps(node, 'data-own-props'));
  }

  /** A node as JSX with inline styles */
  jsx(nodeId, { includeRootPositioning = false, expandInstances = false } = {}) {
    const { page, node } = this.find(nodeId);
    const text = (from, to) => decodeHtml(page.html.slice(from, to).replace(/<!--[\s\S]*?-->/g, '')).replace(/[{}<>]/g, (c) => `{'${c}'}`);
    const write = (item, isRoot) => {
      const comp = expandInstances ? null : this.doc.getComponent(attr(item, 'data-component-ref'));
      if (comp && !this.customSlots({ page, node: item }).size) {
        const props = Object.entries(this.instanceProps(item, 'data-own-props')).map(([key, value]) => ` ${key}=${typeof value === 'string' && !/["\\\n&]/.test(value) ? `"${value}"` : `{${JSON.stringify(value)}}`}`);
        return `<${comp.name}${props.join('')} />`;
      }
      const attrs = [...item.attrs.keys()].filter((key) => !/^data-(?:node-id|own-props|props|component-ref)$/.test(key)).map((key) => {
        if (key === 'style') {
          const style = [...readStyle(attr(item, key))].filter(([prop]) => !isRoot || includeRootPositioning || !/^(?:left|top|position)$/.test(prop));
          return style.length ? ` style={${JSON.stringify(Object.fromEntries(style.map(([prop, value]) => [prop.startsWith('--') ? prop : camel(prop), value])))}}` : '';
        }
        return ` ${{ class: 'className', for: 'htmlFor' }[key] ?? key}={${JSON.stringify(attr(item, key))}}`;
      }).join('');
      let inner = '';
      let from = item.openEnd;
      for (const child of item.children) {
        inner += text(from, child.start) + (isChrome(child) ? '' : write(child, false));
        from = child.end;
      }
      inner += text(from, item.closeStart);
      return inner ? `<${item.name}${attrs}>${inner}</${item.name}>` : `<${item.name}${attrs} />`;
    };
    return write(node, true);
  }

  fillImage({ page, node }) {
    const nodeId = nodeIdOf(node);
    const src = node.tag === 'img' ? attr(node, 'src') : /url\(\s*["']?(.*?)["']?\s*\)/.exec(attr(node, 'style') || '')?.[1];
    if (!src) return { ok: true, nodeId, pageId: page.id, image: null };
    const embedded = /^data:([^;,]+);base64,(.+)$/s.exec(src);
    return { ok: true, nodeId, pageId: page.id, image: embedded ? { embedded: true, mimeType: embedded[1], data: embedded[2] } : { embedded: false, src } };
  }
}

/* ─────────────────────────── component modules ─────────────────────────── */

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/** A component as a module that can be pasted into a codebase, or back into Paper */
function componentModule(comp) {
  const props = comp.props || {};
  const meta = comp.propMeta || {};
  const names = [...new Set([...Object.keys(props), ...Object.keys(meta)])].filter((name) => IDENTIFIER.test(name)); // Anything else can't be destructured
  const comment = (text) => String(text).replace(/\*\//g, '* /').replace(/\s+/g, ' ').trim();
  const docs = names.flatMap((name) => {
    const about = meta[name] || {};
    const value = props[name] ?? about.defaultValue;
    const type = about.type || (Array.isArray(value) ? 'array' : value == null ? 'string' : typeof value);
    // The signature below holds the exact default. Here it is only shown when it can't be mistaken for the end of the tag.
    const shown = value == null || typeof value === 'object' || /[\]\n]|\*\//.test(String(value)) ? '' : `=${JSON.stringify(value)}`;
    const control = about.control || { boolean: 'toggle', number: 'text', string: 'text', color: 'color' }[type];
    return [
      ` * @param {${comment(type)}} [props.${name}${shown}]${about.description ? ` - ${comment(about.description)}` : ''}`,
      ...(control ? [` * @control ${comment(control)}`] : []),
      ...(about.options || []).map((option) => ` * @option ${comment(JSON.stringify(option))}`),
      ...['min', 'max', 'step'].filter((key) => about[key] != null).map((key) => ` * @${key} ${about[key]}`)
    ];
  });
  const params = names.map((name) => (props[name] === undefined ? name : `${name} = ${JSON.stringify(props[name])}`));
  const locals = (comp.declarations || []).map((item) => (item.kind === 'function'
    ? `  function ${item.name}(${(item.params || []).join(', ')}) { return ${item.expression}; }\n`
    : `  const ${item.name} = ${item.expression};\n`)).join('');
  return `${docs.length ? `/**\n${docs.join('\n')}\n */\n` : ''}export function ${comp.name}(${params.length ? `{ ${params.join(', ')} }` : ''}) {\n${locals}  return (\n    ${comp.jsx}\n  );\n}`;
}

const isModuleSource = (source) => /^(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)*(?:export\s+)?(?:default\s+)?(?:(?:async\s+)?function\s+[A-Za-z_$][\w$]*\s*\(|(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*(?::[^=]+)?=)/.test(source);

const componentInfo = (comp) => ({
  componentId: comp.id, id: comp.id, name: comp.name, jsx: comp.jsx, props: comp.props, slots: comp.slots,
  propMeta: comp.propMeta || {}, declarations: comp.declarations || [], link: comp.link
});

const RESOURCE_HOOKS = {
  list_resources: ['listResources', 'list_resources'],
  open_file: ['openFile', 'open_file'],
  create_file: ['createFile', 'create_file'],
  create_folder: ['createFolder', 'create_folder'],
  rename_resource: ['renameResource', 'rename_resource'],
  move_resources: ['moveResources', 'move_resources'],
  archive_resources: ['archiveResources', 'archive_resources'],
  unarchive_resources: ['unarchiveResources', 'unarchive_resources']
};

/* ─────────────────────────── dispatcher ─────────────────────────── */

export function createMcpDispatcher(adapter = {}) {
  const sessions = new Map();
  let fallbackDoc = null;

  function sessionState(sessionId) {
    const key = sessionId == null ? 'default' : String(sessionId);
    let state = sessions.get(key);
    if (!state) {
      state = { workingNodes: new Set(), nodes: new Map() };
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

  /** An id for an artboard that neither this session nor the document has yet */
  function nextLocalId(state, doc) {
    const used = new MarkupLayers(doc).ids();
    let n = 1;
    while (used.has(`mcp-${n}`) || state.nodes.has(`mcp-${n}`)) n += 1;
    return `mcp-${n}`;
  }

  function paperTokenSummary(token) {
    return {
      name: token.name,
      type: token.type,
      value: token.value,
      ...(token.description ? { description: token.description } : {})
    };
  }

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

  function buildBasicInfo(doc, state, pageId = null) {
    const active = pageId && doc.getPage(pageId) && !doc.getPage(pageId).divider ? pageId : doc.activePageId;
    const activePage = doc.getPage(active);
    const components = doc.listComponents ? doc.listComponents() : [];
    const tokenItems = (doc.tokens || []).map(paperTokenSummary);
    const url = `paper://open/${encodeURIComponent(doc.name || 'Untitled')}?page=${encodeURIComponent(active || 'page1')}`;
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

  /** What the older paper_* tools drew through a bridge that can't be asked about it */
  function rememberSyntheticNode(state, id, details) {
    state.nodes.set(id, { ...(state.nodes.get(id) || { styles: {} }), ...details, nodeId: id, id });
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
    const layers = new MarkupLayers(doc);
    const touch = (ids) => { for (const id of ids) if (nonEmptyString(id)) state.workingNodes.add(id); };
    const sanitize = (source) => jsxToSafeHtml(source, { components: doc.listComponents(), slotMarkers: Boolean(adapter?.slotMarkers) || !getHook(adapter, ['writeHtml', 'write_html', 'writeJsx', 'write_jsx', 'mcpUpsertHtml']) });

    /** Runs a hook when the adapter has one, or else `fallback`. Returns an MCP result; `format` turns a plain answer into one. */
    const viaHook = (names, hookArgs, { fallback, edits = false, format = formatHookOutput, done } = {}) => {
      const hook = getHook(adapter, names);
      if (!hook && !fallback) return fail(`${name} is unavailable: adapter.${names[0]} is required.`);
      const result = hook ? invokeHook(hook, hookArgs, sessionId) : fallback();
      const failure = edits ? mutationFailure(result) : getFailure(result);
      if (failure) return fail(failure);
      if (!edits && (result === null || result === false)) return fail(`${name} found nothing.`);
      const extra = done?.(result);
      if (extra && (result === undefined || isPlainObject(result))) return format({ ok: true, ...(isPlainObject(result) ? result : {}), ...extra });
      return format(result);
    };

    /** Reads several nodes, and lists the ones that don't exist */
    const readEach = (ids, key, read) => {
      const found = [];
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
      return viaHook(['getNodeInfo', 'get_node_info'], args, {
        fallback: () => readEach(args.nodeIds, 'nodes', (id) => { const found = layers.lookup(id); return found && layers.describe(found); })
      });
    }

    const rejectAllMissing = (key) => (result) => {
      if (isPlainObject(result) && Array.isArray(result[key]) && result[key].length === 0
        && Array.isArray(result.notFound) && result.notFound.length > 0) {
        throw new Error(`Node not found: ${result.notFound.join(', ')}`);
      }
      return undefined;
    };

    if (name === 'get_children') {
      return viaHook(['getChildren', 'get_children'], args, {
        done: rejectAllMissing('parents'),
        fallback: () => readEach(args.nodeIds, 'parents', (id) => {
          const target = layers.target(id);
          return target && { nodeId: id, pageId: target.page.id, children: layersOf(target.node).map((node) => layers.describe({ page: target.page, node })) };
        })
      });
    }

    if (name === 'get_tree_summary') {
      const depth = Math.max(0, Math.min(10, args.depth ?? 3));
      return viaHook(['getTreeSummary', 'get_tree_summary'], args, {
        done: rejectAllMissing('summaries'),
        fallback: () => readEach(args.nodeIds, 'summaries', (id) => { const target = layers.target(id); return target && layers.summary(target, depth); })
      });
    }

    if (name === 'find_nodes') {
      if (!['name', 'textValue', 'filters', 'componentId'].some((key) => args[key] !== undefined)) {
        return fail('find_nodes needs at least one of name, textValue, filters or componentId.');
      }
      if (args.filters?.some((filter) => !filter.styleName && !filter.styleValue)) return fail('Each filter needs a styleName, a styleValue or both.');
      return viaHook(['findNodes', 'find_nodes'], args, {
        fallback: () => {
          const nodes = layers.search(args);
          return { ok: true, count: nodes.length, nodes: nodes.slice(0, 100), ...(nodes.length > 100 && { truncated: true }) };
        }
      });
    }

    if (name === 'get_selection') {
      const selected = adapter?.selection ?? null;
      return viaHook(['getSelection', 'get_selection'], args, {
        fallback: () => ({ ok: true, page: doc.activePageId, selected, selection: selected, workingNodes: [...state.workingNodes] })
      });
    }

    if (name === 'get_computed_styles') {
      const styleResult = viaHook(['getComputedStyles', 'get_computed_styles', 'getStyles'], args, {
        fallback: () => {
          const found = [];
          const notFound = [];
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
      return viaHook(['getFillImage', 'get_fill_image'], args, { format: imageResult, fallback: () => layers.fillImage(layers.find(args.nodeId)) });
    }

    if (name === 'get_screenshot') return viaHook(['getScreenshot', 'get_screenshot'], args);

    if (name === 'get_font_family_info') {
      const system = ['SF Pro Text', 'SF Pro Display', 'New York', 'SF Mono', 'Helvetica Neue', 'Georgia', 'Menlo'];
      return viaHook(['getFontFamilyInfo', 'get_font_family_info'], args, {
        fallback: () => ({
          ok: true,
          families: args.familyNames.map((family) => {
            const known = system.find((item) => item.toLowerCase() === family.trim().toLowerCase());
            return { family: known ?? family, available: Boolean(known), source: known ? 'system' : 'unavailable' };
          }),
          fontFamilies: system
        })
      });
    }

    /* ── Creation & mutation ────────────────────────────────────────── */

    if (name === 'create_artboard') {
      return viaHook(['createArtboard', 'create_artboard'], args, {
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
      try { html = sanitize(source); } catch (err) { return fail(`Invalid ${name === 'write_jsx' ? 'JSX' : 'HTML'}: ${err.message}`); }
      if (!html.trim()) return fail('There was nothing to draw in that markup.');
      const names = name === 'write_jsx' ? ['writeJsx', 'write_jsx', 'writeHtml', 'write_html'] : ['writeHtml', 'write_html'];
      return viaHook(names, { ...args, html }, {
        edits: true,
        done: (result) => {
          // What was replaced is gone, so nobody is working on it any more
          if (args.mode === 'replace' && !args.slot && result?.nodeId && result.nodeId !== args.targetNodeId) state.workingNodes.delete(args.targetNodeId);
          touch([result?.nodeId, ...(result?.nodeIds || [])]);
        },
        fallback: () => ({ ok: true, ...layers.write(args, html) })
      });
    }

    if (name === 'update_styles') {
      if (!args.updates.length) return fail('Argument "updates" must have at least 1 item.');
      const empty = args.updates.findIndex((update) => !Object.keys(update.styles).length);
      if (empty !== -1) return fail(`Argument "updates[${empty}].styles" must be a non-empty object of CSS properties.`);
      return viaHook(['updateStyles', 'update_styles', 'applyStyles'], args, {
        edits: true,
        done: () => touch(args.updates.flatMap((update) => update.nodeIds)),
        fallback: () => ({ ok: true, updated: args.updates.flatMap((update) => update.nodeIds.map((id) => layers.setStyles(id, update.styles))) })
      });
    }

    if (name === 'set_text_content') {
      if (!args.updates.length) return fail('Argument "updates" must have at least 1 item.');
      return viaHook(['setTextContent', 'set_text_content', 'setText'], args, {
        edits: true,
        done: () => touch(args.updates.map((update) => update.nodeId)),
        fallback: () => ({
          ok: true,
          updated: args.updates.map((update) => layers.setText(update.nodeId, update.html !== undefined ? update.html : update.textContent))
        })
      });
    }

    if (name === 'rename_nodes') {
      if (!args.updates.length) return fail('Argument "updates" must have at least 1 item.');
      const ids = args.updates.map((update) => update.nodeId);
      return viaHook(['renameNodes', 'rename_nodes'], args, {
        edits: true,
        done: () => touch(ids),
        fallback: () => {
          for (const update of args.updates) layers.rename(update.nodeId, update.name);
          return { ok: true, renamed: ids };
        }
      });
    }

    if (name === 'delete_nodes') {
      const ids = uniqueIds(args.nodeIds);
      if (!ids.length) return fail('Argument "nodeIds" must have at least 1 item.');
      return viaHook(['deleteNodes', 'delete_nodes'], { ...args, nodeIds: ids }, {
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
      return viaHook(['duplicateNodes', 'duplicate_nodes'], args, {
        edits: true,
        done: (result) => touch(result?.nodeIds || []),
        fallback: () => {
          const copies = args.nodes.map((node) => layers.duplicate(node));
          return {
            ok: true,
            duplicated: args.nodes.map((node) => node.id),
            nodeIds: copies.map((copy) => copy.result.nodeId),
            nodes: copies.map((copy) => copy.result),
            idMap: Object.assign({}, ...copies.map((copy) => copy.idMap))
          };
        }
      });
    }

    if (name === 'move_nodes') {
      const moved = args.moves.map((move) => move.nodeId);
      return viaHook(['moveNodes', 'move_nodes'], args, {
        edits: true,
        done: () => touch(moved),
        fallback: () => {
          const moves = args.moves.map((move) => layers.move(move));
          const affectedParents = [...new Set(moves.flatMap((move) => move.parents))].map((id) => [id, layers.target(id)]).filter(([, target]) => target)
            .map(([parentId, target]) => ({ parentId, childIds: layersOf(target.node).map(nodeIdOf) }));
          return { ok: true, results: moves.map((move) => move.result), moved, affectedParents };
        }
      });
    }

    if (name === 'finish_working_on_nodes') {
      const only = args.nodeIds ? new Set(uniqueIds(args.nodeIds)) : null;
      const finished = [...state.workingNodes].filter((id) => !only || only.has(id));
      return viaHook(['finishWorkingOnNodes', 'finish_working_on_nodes'], { ...args, nodeIds: finished }, {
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
        return fail(`Invalid component source: ${err.message}`);
      }
      const namesake = doc.getComponent(parsed.name);
      if (target && namesake && namesake !== target) return fail(`Another component is already called ${parsed.name}.`);
      const previous = target ?? namesake;
      const hook = getHook(adapter, ['writeJsxComponent', 'write_jsx_component']);
      const instances = previous && !hook ? layers.instancesOf(previous) : [];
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
          for (const key of Object.keys(comp.props)) if (!parsed.propNames.includes(key)) delete comp.props[key];
          comp.slots = comp.slots.filter((slot) => parsed.slots.includes(slot));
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
        return fail(comp ? err.message : `Could not register component: ${err.message}`);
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
      return viaHook(['exportJsxComponent', 'export_jsx_component'], { ...args, componentId: comp.id, name: comp.name }, { fallback: () => componentModule(comp) });
    }

    if (name === 'update_props') {
      if (!args.updates.length) return fail('Argument "updates" must have at least 1 item.');
      const empty = args.updates.findIndex((update) => !Object.keys(update.props || {}).length && !update.resetProps?.length);
      if (empty !== -1) return fail(`Argument "updates[${empty}]" needs a non-empty object of props, or resetProps.`);
      return viaHook(['updateProps', 'update_props'], args, {
        edits: true,
        done: () => touch(args.updates.flatMap((update) => update.nodeIds)),
        fallback: () => ({ ok: true, updated: args.updates.flatMap((update) => update.nodeIds.map((id) => layers.setProps(id, update.props, update.resetProps))) })
      });
    }

    if (name === 'reset_overrides') {
      const ids = uniqueIds(args.nodeIds);
      if (!ids.length) return fail('Argument "nodeIds" must have at least 1 item.');
      const hook = getHook(adapter, ['resetOverrides', 'reset_overrides']);
      if (!hook) ids.forEach((id) => layers.resetInstance(id));
      const hadOverrides = ids.filter((id) => doc.resetOverrides(id));
      return viaHook(['resetOverrides', 'reset_overrides'], { ...args, nodeIds: ids }, {
        edits: true, fallback: () => ({ ok: true }), done: () => { touch(ids); return { reset: ids, hadOverrides }; }
      });
    }

    if (name === 'set_component_link') {
      const comp = doc.getComponent(args.componentId.trim());
      if (!comp) return fail(`Component not found: ${args.componentId}`);
      const { link } = args;
      const before = comp.link;
      doc.setComponentLink(comp.id, link);
      const result = viaHook(['setComponentLink', 'set_component_link'], { componentId: comp.id, name: comp.name, link }, {
        edits: true, fallback: () => ({ ok: true }), done: () => ({ componentId: comp.id, name: comp.name, link: doc.getComponent(comp.id).link })
      });
      if (result.isError) doc.setComponentLink(comp.id, before);
      return result;
    }

    /* ── Export ─────────────────────────────────────────────────────── */

    if (name === 'get_jsx' || name === 'export_jsx') {
      return viaHook(name === 'get_jsx' ? ['getJsx', 'get_jsx'] : ['exportJsx', 'export_jsx'], args, {
        fallback: () => {
          if (args.styles === 'tailwind') throw new Error('Tailwind classes need the canvas. Use styles: "inline".');
          return layers.jsx(args.nodeId.trim(), args);
        }
      });
    }

    if (name === 'export') return viaHook(['exportDocument', 'export_document', 'export'], args);

    if (name === 'export_combined_pdf') return viaHook(['exportCombinedPdf', 'export_combined_pdf', 'exportPDF', 'exportPdf'], args);

    /* ── Pages ──────────────────────────────────────────────────────── */

    const tell = (names, change) => {
      const hook = getHook(adapter, names);
      if (hook) try { invokeHook(hook, change, sessionId); } catch { /* It is only told, it has no say */ }
    };
    const pageChanges = ['onPagesChanged', 'pagesChanged'];
    const tokenChanges = ['onTokensChanged', 'tokensChanged'];
    const pageList = () => ({ pages: doc.pages.map(pageSummary), activePage: doc.activePageId });

    if (name === 'create_page') {
      const page = doc.createPage({ name: args.name, icon: args.icon });
      tell(pageChanges, { action: 'create', page });
      return okResult({ ok: true, pageId: page.id, id: page.id, page, ...pageList() });
    }

    if (name === 'update_pages') {
      if (!args.updates.length) return fail('Argument "updates" must have at least 1 item.');
      const blank = args.updates.findIndex((update) => update.name !== undefined && !update.name.trim());
      if (blank !== -1) return fail(`Argument "updates[${blank}].name" must not be empty.`);
      const missing = args.updates.find((update) => !doc.getPage(update.pageId));
      if (missing) return fail(`Unknown page: ${missing.pageId}`);
      const updated = doc.updatePages(args.updates);
      tell(pageChanges, { action: 'update', updates: args.updates });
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
      tell(pageChanges, { action: 'arrange', order: args.order });
      return okResult({ ok: true, ...pageList() });
    }

    /* ── Tokens ─────────────────────────────────────────────────────── */

    if (name === 'get_tokens') {
      const format = args.format || 'json';
      const result = doc.getTokens({ format, types: args.types, namePattern: args.namePattern });
      if (format !== 'json') return okResult(result);
      const items = (Array.isArray(result) ? result : []).map((token) => ({
        name: token.name,
        type: token.type,
        value: token.value,
        ...(token.description ? { description: token.description } : {})
      }));
      return okResult({ ok: true, tokens: items });
    }

    if (name === 'create_tokens') {
      const blank = args.tokens.findIndex((token) => typeof token.value === 'string' && !token.value.trim());
      if (blank !== -1) return fail(`Argument "tokens[${blank}].value" must not be empty.`);
      const created = [];
      const results = [];
      for (const token of args.tokens) {
        try {
          const [made] = doc.createTokens([token]);
          created.push(made);
          results.push({ name: made.name, result: 'created' });
        } catch (err) {
          results.push({ result: 'error', message: err?.message ?? String(err) });
        }
      }
      tell(tokenChanges, { action: 'create', tokens: created });
      return okResult({ ok: true, tokens: results, count: results.length, created, allTokens: doc.getTokens({ format: 'json' }) });
    }

    if (name === 'set_tokens') {
      // A name may be one an earlier update in the same call has just given a token
      const known = new Set(doc.tokens.flatMap((token) => [token.name, token.cssVar]));
      for (const [i, token] of args.tokens.entries()) {
        if (!known.has(token.name)) return fail(`Unknown token: ${token.name}. create_tokens adds new ones.`);
        if (typeof token.value === 'string' && !token.value.trim() && !token.delete) return fail(`Argument "tokens[${i}].value" must not be empty. Use delete: true to delete the token.`);
        if (!token.delete && ['value', 'newName', 'description'].every((key) => token[key] === undefined)) return fail(`Argument "tokens[${i}]" changes nothing. Give a value, newName, description or delete.`);
        if (token.newName) known.add(token.newName);
      }
      const result = doc.setTokens(args.tokens);
      const results = args.tokens.map((token) => (
        token.delete
          ? { name: token.name, result: 'deleted' }
          : { name: token.newName || token.name, result: 'updated' }
      ));
      tell(tokenChanges, { action: 'set', updates: args.tokens });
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
        safeHtml = sanitize(args.html);
      } catch (err) {
        return fail(`Invalid HTML: ${err.message}`);
      }
      const id = nonEmptyString(args.id) ? args.id.trim() : nextLocalId(state, doc);
      const name = args.name;
      const standardHook = getHook(adapter, ['writeHtml', 'write_html']);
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
      if (!TOOL_BY_NAME.has(name)) return errorResult(`Unknown tool: ${name}`);
      const key = sessionId == null ? 'default' : String(sessionId);
      let pages = [];
      let doc;
      let result;
      try {
        const problem = validateToolCall(name, args);
        if (problem) return errorResult(problem);
        doc = resolveDocument(key);
        pages = (doc.pages || []).map((page) => [page, page.html]);
        result = runTool(name, args ?? {}, key, sessionState(key), doc);
      } catch (err) {
        result = errorResult(err?.message || String(err));
      }
      // A call that fails halfway leaves the layers as they were
      if (result.isError) for (const [page, html] of pages) if (page.html !== html) doc.setPageHtml(page.id, html);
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
