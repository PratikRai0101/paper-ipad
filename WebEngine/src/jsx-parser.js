/**
 * Paper for iPad — Zero-Dependency Safe JSX Parser & Renderer
 *
 * Pure JavaScript, no DOM, no eval, no new Function. Runs identically in Node
 * tests and inside the iPad WKWebView. The implementation is split into
 * cycle-free ES modules under `./jsx/`:
 *
 *  - `jsx/constants.js`     shared sets, error type and shader tag catalog
 *  - `jsx/scan.js`          quote/template, delimiter and top-level scanners
 *  - `jsx/text.js`          entity decoding, JSX text cleanup, import aliases
 *  - `jsx/eval.js`          safe static expression evaluator
 *  - `jsx/ast.js`           JSX/HTML parser and AST builder
 *  - `jsx/styles.js`        CSS sanitizing and declaration output
 *  - `jsx/components.js`    component defs, templates and local declarations
 *  - `jsx/module-meta.js`   static component-module / prop metadata extraction
 *  - `jsx/render.js`        sanitized HTML renderer
 *
 * This entry point preserves the complete public API:
 *  - `parseJsxToAst()`
 *  - `jsxToSafeHtml()`
 *  - `parseJsxComponentModule()`
 *  - `SHADER_TAGS`, `SHADER_IDS`, `JsxParseError`
 */

export { SHADER_TAGS, SHADER_IDS, JsxParseError } from './jsx/constants.js';
export { parseJsxToAst } from './jsx/ast.js';
export { jsxToSafeHtml } from './jsx/render.js';
export { parseJsxComponentModule } from './jsx/module-meta.js';
