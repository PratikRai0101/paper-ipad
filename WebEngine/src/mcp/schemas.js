/**
 * Canonical Paper Desktop MCP tool definitions, descriptions and JSON schemas.
 * Kept separate from validation and dispatch so the public contract is easy to review.
 */

import { getGuide, GUIDE_TOPICS } from '../guides.js';

/** @typedef {import('./types.js').CanonicalMcpToolName} CanonicalMcpToolName */
/** @typedef {import('./types.js').LegacyMcpToolName} LegacyMcpToolName */
/** @typedef {import('./types.js').McpToolName} McpToolName */
/** @typedef {{ name: McpToolName, title: string, description: string, inputSchema: Record<string, any>, annotations: Record<string, boolean> }} McpToolDefinition */

export const MCP_INSTRUCTIONS = /** @type {any} */ (getGuide('paper-mcp-instructions')).content;

/* ─────────────────────────── schemas ─────────────────────────── */

/** @param {string} description @param {Record<string, any>} [extra] @returns {Record<string, any>} */
const S = (description, extra = {}) => ({ type: 'string', description, ...extra });
/** @param {string} description @param {Record<string, any>} [extra] @returns {Record<string, any>} */
const N = (description, extra = {}) => ({ type: 'number', description, ...extra });
/** @param {string} description @param {Record<string, any>} [extra] @returns {Record<string, any>} */
const I = (description, extra = {}) => ({ type: 'integer', description, ...extra });
/** @param {string} description @returns {Record<string, any>} */
const B = (description) => ({ type: 'boolean', description });
/** @param {string} description @param {any} items @param {Record<string, any>} [extra] @returns {Record<string, any>} */
const A = (description, items, extra = {}) => ({ type: 'array', description, items, ...extra });
/** @param {Record<string, any>} [properties] @param {string[]} [required] @returns {Record<string, any>} */
const strict = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
/** @param {Record<string, any>} values @returns {Record<string, any>} */
const mapOf = (values) => ({ type: 'object', propertyNames: { type: 'string' }, additionalProperties: values });
const FILE = { fileId: S('File to work in. Defaults to the open file.') };
/** Schema of a tool that works in a file */
/** @param {Record<string, any>} [properties] @param {string[]} [required] @returns {Record<string, any>} */
const inFile = (properties = {}, required = []) => strict({ ...FILE, ...properties }, required);

const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const EDIT = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const REPLACE = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };
/**
 * @param {McpToolName} name
 * @param {string} title
 * @param {Record<string, boolean>} annotations
 * @param {string} description
 * @param {Record<string, any>} inputSchema
 * @returns {McpToolDefinition}
 */
const tool = (name, title, annotations, description, inputSchema) => ({ name, title, description, inputSchema, annotations: { ...annotations } });

/** @param {string} description @param {Record<string, any>} [extra] @returns {Record<string, any>} */
const nodeIds = (description, extra = {}) => A(description, S('Node id.'), extra);
/** @param {string} description @returns {Record<string, any>} */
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

/** @type {McpToolDefinition[]} */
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
/** @param {Record<string, any>} [properties] @param {string[]} [required] @returns {Record<string, any>} */
const loose = (properties = {}, required = []) => ({ type: 'object', properties, required });

/** @type {McpToolDefinition[]} */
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

export const ALL_TOOLS = [...CANONICAL_TOOLS, ...LEGACY_TOOLS];
export const TOOL_BY_NAME = new Map(ALL_TOOLS.map((item) => [item.name, item]));
export const LEGACY_NAMES = new Set(LEGACY_TOOLS.map((item) => item.name));

export function getServerConfig() {
  return { instructions: MCP_INSTRUCTIONS, tools: [...ALL_TOOLS] };
}

