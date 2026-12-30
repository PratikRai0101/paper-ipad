#!/usr/bin/env node
/**
 * Generates `WebEngine/src/mcp/types.d.ts` from the MCP tool schemas in
 * `WebEngine/src/mcp-registry.js`. The output is deterministic and checked in;
 * run with `--check` in CI to make sure it stays in sync with the registry.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { CANONICAL_TOOLS, LEGACY_TOOLS } from '../WebEngine/src/mcp-registry.js';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, '..');
const OUTPUT_PATH = path.join(ROOT, 'WebEngine/src/mcp/types.d.ts');

/** `get_basic_info` -> `GetBasicInfo`; `paper_apply_shader` -> `PaperApplyShader` */
function pascalCase(name) {
  return name
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join('');
}

function propertyKey(name) {
  return /^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name);
}

function literal(value) {
  return JSON.stringify(value);
}

/** Resolve a local JSON Pointer ref like `#/$defs/__schema0` against the tool schema. */
function refPath(ref) {
  if (typeof ref !== 'string' || !ref.startsWith('#/')) return null;
  return ref
    .slice(2)
    .split('/')
    .map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'));
}

function resolveRef(ref, root) {
  const parts = refPath(ref);
  if (!parts) return null;
  let value = root;
  for (const part of parts) {
    if (!value || typeof value !== 'object') return null;
    value = value[part];
  }
  return value;
}

function indent(text, pad) {
  return text
    .split('\n')
    .map((line) => (line.trim() ? pad + line : line))
    .join('\n');
}

function uniqueTypes(types) {
  const seen = new Set();
  const result = [];
  for (const type of types) {
    if (!seen.has(type)) {
      seen.add(type);
      result.push(type);
    }
  }
  return result;
}

function unionOf(types) {
  const unique = uniqueTypes(types);
  if (unique.length === 0) return 'unknown';
  if (unique.length === 1) return unique[0];
  return unique.join(' | ');
}

function createContext(toolName, root) {
  return {
    toolName,
    root,
    defs: new Map(),
    defOrder: []
  };
}

function defName(ctx, pointer, key) {
  const base = `${pascalCase(ctx.toolName)}Def${pascalCase(key)}`;
  if (!ctx.defs.has(pointer)) {
    ctx.defs.set(pointer, base);
    ctx.defOrder.push({ pointer, key, base });
  }
  return base;
}

function schemaType(schema, ctx) {
  if (schema === true || schema == null) return 'unknown';
  if (schema === false) return 'never';
  if (typeof schema !== 'object') return 'unknown';

  if (typeof schema.$ref === 'string') {
    const parts = refPath(schema.$ref);
    const target = resolveRef(schema.$ref, ctx.root);
    if (!parts || !target) return 'unknown';
    if (parts[0] === '$defs' && parts.length === 2) {
      const name = defName(ctx, schema.$ref.slice(2), parts[1]);
      // Fill the alias on first encounter. The def map grows lazily as nested refs are seen.
      if (!ctx.defs.has(`resolved:${name}`)) {
        ctx.defs.set(`resolved:${name}`, true);
        const resolved = schemaType(target, ctx);
        ctx.resolvedDefs = ctx.resolvedDefs || new Map();
        ctx.resolvedDefs.set(name, resolved);
      }
      return name;
    }
    return schemaType(target, ctx);
  }

  if (schema.anyOf || schema.oneOf) {
    const branches = schema.anyOf || schema.oneOf;
    return unionOf(branches.map((branch) => schemaType(branch, ctx)));
  }

  if (Object.prototype.hasOwnProperty.call(schema, 'const')) return literal(schema.const);
  if (Array.isArray(schema.enum)) return unionOf(schema.enum.map((value) => literal(value)));

  const type = schema.type;
  if (Array.isArray(type)) return unionOf(type.map((item) => schemaType({ ...schema, type: item }, ctx)));

  if (type === 'string') return 'string';
  if (type === 'number' || type === 'integer') return 'number';
  if (type === 'boolean') return 'boolean';
  if (type === 'null') return 'null';
  if (type === 'array') {
    const itemType = schema.items === undefined ? 'unknown' : schemaType(schema.items, ctx);
    return `Array<${itemType}>`;
  }
  if (type === 'object' || schema.properties || schema.additionalProperties !== undefined) {
    const properties = schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
    const required = new Set(Array.isArray(schema.required) ? schema.required : []);
    const lines = [];
    for (const [key, propSchema] of Object.entries(properties)) {
      const optional = required.has(key) ? '' : '?';
      lines.push(`${propertyKey(key)}${optional}: ${schemaType(propSchema, ctx)};`);
    }
    const additional = schema.additionalProperties;
    if (additional === true) {
      lines.push('[key: string]: unknown;');
    } else if (additional && typeof additional === 'object') {
      lines.push(`[key: string]: ${schemaType(additional, ctx)};`);
    } else if (additional === undefined && lines.length === 0) {
      lines.push('[key: string]: unknown;');
    } else if (additional === undefined && !type) {
      lines.push('[key: string]: unknown;');
    }
    if (lines.length === 0) return 'Record<string, never>';
    if (lines.length === 1 && lines[0] === '[key: string]: unknown;') {
      return '{ [key: string]: unknown }';
    }
    return `{\n${indent(lines.join('\n'), '  ')}\n}`;
  }

  return 'unknown';
}

function topLevelBody(schema, ctx) {
  const properties = schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  const lines = [];
  for (const [key, propSchema] of Object.entries(properties)) {
    const optional = required.has(key) ? '' : '?';
    lines.push(`${propertyKey(key)}${optional}: ${schemaType(propSchema, ctx)};`);
  }
  const additional = schema.additionalProperties;
  if (additional === true) {
    lines.push('[key: string]: unknown;');
  } else if (additional && typeof additional === 'object') {
    lines.push(`[key: string]: ${schemaType(additional, ctx)};`);
  } else if (additional === undefined) {
    // Legacy tools accept and ignore unknown arguments.
    lines.push('[key: string]: unknown;');
  }
  return lines;
}

function renderTool(tool, canonical) {
  const name = tool.name;
  const ctx = createContext(name, tool.inputSchema);
  const lines = topLevelBody(tool.inputSchema, ctx);
  const aliases = [];
  // Resolve definitions collected while rendering the body. A definition may reference another.
  const emitted = new Set();
  const emitDef = (entry) => {
    if (emitted.has(entry.base)) return;
    emitted.add(entry.base);
    const target = resolveRef(`#/${entry.pointer}`, ctx.root);
    const type = schemaType(target, ctx);
    aliases.push(`export type ${entry.base} = ${type};`);
  };
  // Keep resolving until no new defs appear (the recursive PropValue def adds itself once).
  let index = 0;
  while (index < ctx.defOrder.length) {
    emitDef(ctx.defOrder[index]);
    index += 1;
  }

  const header = canonical ? 'canonical' : 'legacy';
  const out = [];
  out.push(`/** Arguments for \`${name}\` (${header}). */`);
  if (lines.length === 0) {
    out.push(`export interface ${pascalCase(name)}Args {}`);
  } else {
    out.push(`export interface ${pascalCase(name)}Args {`);
    out.push(indent(lines.join('\n'), '  '));
    out.push('}');
  }
  if (aliases.length) {
    out.push('');
    out.push(...aliases);
  }
  return { types: out.join('\n'), argsName: `${pascalCase(name)}Args` };
}

export function generateMcpTypes() {
  const canonicalTypes = [];
  const legacyTypes = [];
  const canonicalRows = [];
  const legacyRows = [];

  for (const tool of CANONICAL_TOOLS) {
    const rendered = renderTool(tool, true);
    canonicalTypes.push(rendered.types);
    canonicalRows.push({ name: tool.name, argsName: rendered.argsName });
  }
  for (const tool of LEGACY_TOOLS) {
    const rendered = renderTool(tool, false);
    legacyTypes.push(rendered.types);
    legacyRows.push({ name: tool.name, argsName: rendered.argsName });
  }

  const out = [];
  out.push('// This file is generated by scripts/generate-mcp-types.mjs. Do not edit by hand.');
  out.push('// Run `node scripts/generate-mcp-types.mjs` to regenerate it from the MCP tool schemas.');
  out.push('');
  out.push('/** The 49 canonical Paper Desktop MCP tool names. */');
  out.push('export type CanonicalMcpToolName =');
  CANONICAL_TOOLS.forEach((tool, index) => {
    const end = index === CANONICAL_TOOLS.length - 1 ? ';' : '';
    out.push(`  | ${literal(tool.name)}${end}`);
  });
  out.push('');
  out.push('/** The 5 legacy `paper_*` MCP tool aliases. */');
  out.push('export type LegacyMcpToolName =');
  LEGACY_TOOLS.forEach((tool, index) => {
    const end = index === LEGACY_TOOLS.length - 1 ? ';' : '';
    out.push(`  | ${literal(tool.name)}${end}`);
  });
  out.push('');
  out.push('/** Every MCP tool name the server exposes. */');
  out.push('export type McpToolName = CanonicalMcpToolName | LegacyMcpToolName;');
  out.push('');
  out.push('/** JSON Schema subset used by the MCP tool input schemas. */');
  out.push('export type McpJsonSchema = {');
  out.push('  type?: string | string[];');
  out.push('  description?: string;');
  out.push('  properties?: Record<string, McpJsonSchema>;');
  out.push('  required?: string[];');
  out.push('  items?: McpJsonSchema;');
  out.push('  additionalProperties?: boolean | McpJsonSchema;');
  out.push('  enum?: unknown[];');
  out.push('  const?: unknown;');
  out.push('  anyOf?: McpJsonSchema[];');
  out.push('  oneOf?: McpJsonSchema[];');
  out.push('  $ref?: string;');
  out.push('  $defs?: Record<string, McpJsonSchema>;');
  out.push('  [key: string]: unknown;');
  out.push('};');
  out.push('');
  out.push('/* ─────────────────────────── canonical tool args ─────────────────────────── */');
  out.push('');
  out.push(canonicalTypes.join('\n\n'));
  out.push('');
  out.push('/* ─────────────────────────── legacy tool args ─────────────────────────── */');
  out.push('');
  out.push(legacyTypes.join('\n\n'));
  out.push('');
  out.push('/* ─────────────────────────── tool registry ─────────────────────────── */');
  out.push('');
  out.push('/** Maps every tool name to its typed argument object. */');
  out.push('export interface McpToolArgsMap {');
  for (const row of [...canonicalRows, ...legacyRows]) out.push(`  ${propertyKey(row.name)}: ${row.argsName};`);
  out.push('}');
  out.push('');
  out.push('/** Typed arguments for a tool name. */');
  out.push('export type McpToolArgs<N extends McpToolName> = McpToolArgsMap[N];');
  out.push('');
  out.push('/** Text content block in an MCP tool result. */');
  out.push('export interface McpTextContent {');
  out.push("  type: 'text';");
  out.push('  text: string;');
  out.push('  [key: string]: unknown;');
  out.push('}');
  out.push('');
  out.push('/** Image content block in an MCP tool result. */');
  out.push('export interface McpImageContent {');
  out.push("  type: 'image';");
  out.push('  data: string;');
  out.push('  mimeType: string;');
  out.push('  [key: string]: unknown;');
  out.push('}');
  out.push('');
  out.push('/** Content block returned by an MCP tool. */');
  out.push('export type McpContent = McpTextContent | McpImageContent;');
  out.push('');
  out.push('/** Result returned by an MCP tool call. */');
  out.push('export interface McpToolResult {');
  out.push('  content: McpContent[];');
  out.push('  isError?: boolean;');
  out.push('  [key: string]: unknown;');
  out.push('}');
  out.push('');
  out.push('/** Tool annotations advertised by the MCP server. */');
  out.push('export interface McpToolAnnotations {');
  out.push('  readOnlyHint?: boolean;');
  out.push('  destructiveHint?: boolean;');
  out.push('  openWorldHint?: boolean;');
  out.push('  [key: string]: unknown;');
  out.push('}');
  out.push('');
  out.push('/** Tool descriptor returned from `listTools()`. */');
  out.push('export interface McpToolDescriptor {');
  out.push('  name: McpToolName;');
  out.push('  title: string;');
  out.push('  description: string;');
  out.push('  inputSchema: McpJsonSchema;');
  out.push('  annotations: McpToolAnnotations;');
  out.push('}');
  out.push('');
  out.push('/** Callable adapter hook accepted by the MCP dispatcher. */');
  out.push('export type McpHook = (args: Record<string, unknown>, sessionId?: string | null) => unknown;');
  out.push('');
  out.push('/** Adapter object passed to `createMcpDispatcher()`. */');
  out.push('export interface McpAdapter {');
  out.push('  document?: unknown;');
  out.push('  doc?: unknown;');
  out.push('  getDocument?: (sessionId?: string | null) => unknown;');
  out.push('  getPage?: (...args: unknown[]) => unknown;');
  out.push('  getTokens?: (...args: unknown[]) => unknown;');
  out.push('  pages?: unknown[];');
  out.push('  [hook: string]: unknown;');
  out.push('}');
  out.push('');
  out.push('/** Dispatcher returned by `createMcpDispatcher()`. */');
  out.push('export interface McpDispatcher {');
  out.push('  listTools(): McpToolDescriptor[];');
  out.push('  callTool(');
  out.push('    sessionId: string | null | undefined,');
  out.push('    name: McpToolName | string,');
  out.push('    args?: Record<string, unknown> | string | null');
  out.push('  ): McpToolResult;');
  out.push('  getWorkingNodes(sessionId?: string | null): string[];');
  out.push('  removeSession(sessionId?: string | null): void;');
  out.push('}');
  out.push('');
  return out.join('\n');
}

async function main() {
  const check = process.argv.includes('--check');
  const expected = generateMcpTypes();
  if (check) {
    let actual = '';
    try {
      actual = await readFile(OUTPUT_PATH, 'utf8');
    } catch {
      actual = '';
    }
    if (actual !== expected) {
      console.error(
        'WebEngine/src/mcp/types.d.ts is out of date. Run `node scripts/generate-mcp-types.mjs` to regenerate it.'
      );
      process.exit(1);
    }
    console.log('WebEngine/src/mcp/types.d.ts is up to date.');
    return;
  }
  await writeFile(OUTPUT_PATH, expected, 'utf8');
  console.log(`Generated ${path.relative(ROOT, OUTPUT_PATH)}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
