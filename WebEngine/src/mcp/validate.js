/**
 * JSON Schema subset validation for MCP tool arguments.
 */

import { isReservedId } from '../document.js';
import { TOOL_BY_NAME, LEGACY_NAMES } from './schemas.js';

export const isPlainObject = (value) =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
export const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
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

