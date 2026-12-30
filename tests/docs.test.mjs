/**
 * Documentation guard: keeps the architecture map and MCP parity matrix in sync with the repository.
 * Zero dependencies: runs under `node --test` like the rest of the suite.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { CANONICAL_TOOLS, LEGACY_TOOLS } from '../WebEngine/src/mcp-registry.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

function filesUnder(dir, extensions) {
  const out = [];
  (function walk(current) {
    for (const entry of readdirSync(current)) {
      const full = path.join(current, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (extensions.some((ext) => entry.endsWith(ext))) {
        out.push(path.relative(ROOT, full).split(path.sep).join('/'));
      }
    }
  })(path.join(ROOT, dir));
  return out.sort();
}

test('architecture doc maps every Swift and WebEngine source file', () => {
  const architecture = read('docs/ARCHITECTURE.md');
  const sources = [
    ...filesUnder('Sources', ['.swift', '.metal']),
    ...filesUnder('WebEngine/src', ['.js'])
  ];
  assert.ok(sources.length >= 25, `expected to find the full source tree, got ${sources.length} files`);
  for (const file of sources) {
    assert.ok(architecture.includes(file), `${file} is missing from docs/ARCHITECTURE.md`);
  }
});

test('parity matrix covers all 49 canonical tools and 5 legacy aliases', () => {
  const parity = read('docs/PARITY.md');
  assert.equal(CANONICAL_TOOLS.length, 49);
  assert.equal(LEGACY_TOOLS.length, 5);
  for (const tool of [...CANONICAL_TOOLS, ...LEGACY_TOOLS]) {
    const row = new RegExp(`^\\| \`${tool.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\` \\|`, 'm');
    assert.match(parity, row, `${tool.name} is missing from the docs/PARITY.md tool table`);
  }
  assert.match(parity, /\b49 canonical tools\b/);
  assert.match(parity, /\b5 legacy\b/);
});

test('README points contributors to the architecture, parity and contribution docs', () => {
  const readme = read('README.md');
  for (const rel of ['docs/ARCHITECTURE.md', 'docs/PARITY.md', 'docs/CONTRIBUTING.md', 'docs/ARCHITECTURE.md#add-or-change-an-mcp-tool']) {
    assert.ok(readme.includes(rel), `README.md should link ${rel}`);
  }
  assert.ok(read('.editorconfig').includes('root = true'));
});

test('package scripts and docs cover the dev-only lint, typecheck and type generation workflow', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.dependencies, undefined, 'the app runtime must stay zero-dependency');
  assert.ok(pkg.devDependencies?.typescript, 'typescript must stay a devDependency');
  assert.equal(pkg.scripts.lint, 'node scripts/lint.mjs');
  assert.equal(pkg.scripts.typecheck, 'tsc -p tsconfig.json');
  assert.equal(pkg.scripts['types:mcp'], 'node scripts/generate-mcp-types.mjs');
  assert.equal(pkg.scripts['types:mcp:check'], 'node scripts/generate-mcp-types.mjs --check');
  assert.equal(pkg.scripts['test:docs'], 'node --test tests/docs.test.mjs');
  assert.match(pkg.scripts['test:unit'], /tests\/docs\.test\.mjs/);

  const architecture = read('docs/ARCHITECTURE.md');
  for (const file of ['scripts/lint.mjs', 'scripts/generate-mcp-types.mjs', 'tsconfig.json', 'WebEngine/src/mcp/types.d.ts']) {
    assert.ok(architecture.includes(file), `docs/ARCHITECTURE.md should mention ${file}`);
  }
  for (const doc of ['README.md', 'docs/CONTRIBUTING.md', 'TESTING.md']) {
    const text = read(doc);
    for (const script of ['npm run lint', 'npm run typecheck', 'npm run types:mcp', 'npm run test:unit']) {
      assert.ok(text.includes(script), `${doc} should mention ${script}`);
    }
  }
});

test('parity doc records explicit nodeIds ordering for export_combined_pdf', () => {
  const parity = read('docs/PARITY.md');
  assert.match(parity, /explicit `nodeIds` order is preserved/);
  assert.match(parity, /sorting applies only when `nodeIds` is omitted/);
});

test('tsconfig keeps strict JS checking and WebEngine carries no TypeScript suppressions', () => {
  const tsconfig = JSON.parse(read('tsconfig.json'));
  assert.equal(tsconfig.compilerOptions.strict, true, 'tsconfig.json must keep strict: true');
  assert.equal(tsconfig.compilerOptions.checkJs, true, 'tsconfig.json must keep checkJs: true');
  assert.equal(tsconfig.compilerOptions.noEmit, true, 'tsconfig.json must keep noEmit: true');
  for (const file of filesUnder('WebEngine/src', ['.js', '.d.ts'])) {
    assert.doesNotMatch(read(file), /@ts-(?:ignore|nocheck)/, `${file} must not use @ts-ignore or @ts-nocheck`);
  }
});

test('CI workflow runs lint, typecheck and MCP type checks without a stale flat syntax glob', () => {
  const workflow = read('.github/workflows/deploy-pages.yml');
  assert.ok(workflow.includes('node scripts/lint.mjs'));
  assert.ok(workflow.includes('npm ci --ignore-scripts'));
  assert.ok(workflow.includes('npm run typecheck'));
  assert.ok(workflow.includes('npm run types:mcp:check'));
  assert.ok(!workflow.includes('WebEngine/src/*.js'));
});
