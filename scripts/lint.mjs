#!/usr/bin/env node
/**
 * Zero-dependency lint and formatting check for Paper for iPad.
 *
 * 1. `node --check` on every JS/MJS file under WebEngine/src, scripts and tests.
 * 2. `bash -n` on every shell script under scripts.
 * 3. `.editorconfig` hygiene (valid UTF-8, LF endings, final newline, no trailing
 *    whitespace in code/config) on Swift, Metal, WebEngine, scripts, tests, docs
 *    and root project files. Markdown keeps trailing spaces for hard breaks.
 * 4. Generated MCP type drift check when scripts/generate-mcp-types.mjs exists.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/');
const byPath = (a, b) => rel(a).localeCompare(rel(b));
const unique = (files) => [...new Set(files)].sort(byPath);

function walk(dir, match, out = []) {
  const start = path.join(ROOT, dir);
  if (!existsSync(start)) return out;
  for (const entry of readdirSync(start, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = path.join(start, entry.name);
    if (entry.isDirectory()) walk(path.relative(ROOT, full), match, out);
    else if (entry.isFile() && match(rel(full))) out.push(full);
  }
  return out;
}

function rootMarkdown() {
  return readdirSync(ROOT, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => path.join(ROOT, entry.name));
}

const jsFiles = unique([
  ...walk('WebEngine/src', (file) => /\.m?js$/.test(file)),
  ...walk('scripts', (file) => /\.mjs$/.test(file)),
  ...walk('tests', (file) => /\.mjs$/.test(file))
]);

const shellFiles = unique(walk('scripts', (file) => /\.sh$/.test(file)));

const textFiles = unique([
  ...walk('Sources', (file) => /\.(?:swift|metal)$/.test(file)),
  ...walk('WebEngine', (file) => /\.(?:js|html|css)$/.test(file)),
  ...walk('scripts', (file) => /\.(?:mjs|sh)$/.test(file)),
  ...walk('tests', (file) => /\.(?:mjs|swift)$/.test(file)),
  ...walk('docs', (file) => file.endsWith('.md')),
  ...rootMarkdown(),
  ...['project.yml', 'package.json']
    .map((name) => path.join(ROOT, name))
    .filter((file) => existsSync(file))
]);

function run(command, args) {
  const result = spawnSync(command, args, { cwd: ROOT, encoding: 'utf8' });
  if (result.error) return result.error.message;
  if (result.status !== 0) return (result.stderr || result.stdout || `exited with status ${result.status}`).trim();
  return null;
}

function checkTextFile(file) {
  const name = rel(file);
  const errors = [];
  const bytes = readFileSync(file);
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return [`${name}: invalid UTF-8`];
  }

  const carriage = text.indexOf('\r');
  if (carriage !== -1) {
    const line = text.slice(0, carriage).split('\n').length;
    errors.push(`${name}:${line}: carriage return found (use LF line endings)`);
  }
  if (text.length > 0 && !text.endsWith('\n')) errors.push(`${name}: missing final newline`);

  // .editorconfig disables trim_trailing_whitespace for Markdown so hard breaks stay valid.
  if (!name.endsWith('.md')) {
    const lines = text.split('\n');
    for (let index = 0; index < lines.length; index += 1) {
      if (/[ \t]+$/.test(lines[index])) errors.push(`${name}:${index + 1}: trailing whitespace`);
    }
  }
  return errors;
}

const errors = [];

for (const file of jsFiles) {
  const problem = run(process.execPath, ['--check', rel(file)]);
  if (problem) errors.push(`syntax ${rel(file)}:\n${problem}`);
}

for (const file of shellFiles) {
  const problem = run('bash', ['-n', rel(file)]);
  if (problem) errors.push(`shell syntax ${rel(file)}:\n${problem}`);
}

for (const file of textFiles) errors.push(...checkTextFile(file));

const typegen = path.join(ROOT, 'scripts/generate-mcp-types.mjs');
let mcpTypesChecked = false;
if (existsSync(typegen)) {
  mcpTypesChecked = true;
  const problem = run(process.execPath, ['scripts/generate-mcp-types.mjs', '--check']);
  if (problem) errors.push(`MCP types:\n${problem}`);
}

if (errors.length > 0) {
  console.error(`Lint failed (${errors.length} issue${errors.length === 1 ? '' : 's'}):`);
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}

const parts = [
  `${jsFiles.length} JS/MJS syntax`,
  `${shellFiles.length} shell syntax`,
  `${textFiles.length} formatting`
];
if (mcpTypesChecked) parts.push('MCP types up to date');
console.log(`Lint passed: ${parts.join(', ')}.`);
