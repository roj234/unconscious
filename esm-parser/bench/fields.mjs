// Small field-level acceptance checks for a future parser, independent of npm test.
// Run: node bench/fields.mjs ./index.fix5.js
import {strict as assert} from 'node:assert';
import {pathToFileURL} from 'node:url';
import {transformSync} from 'esbuild';
import {parse} from 'acorn';

const file = process.argv[2] ?? './index.js';
const { parseModule } = await import(pathToFileURL(file));
const cases = [
  ['literal and options', `export const load = () => import('./foo.js', {with: {type: 'json'}});`, './foo.js'],
  ['computed path', `export const load = name => import('./pages/' + name + '.js');`, null],
  ['template expression', 'export const load = name => import(`./pages/${name}.js`)', null],
  ['continued expression', `export const ready = value\n  instanceof Promise\nexport const version = 1`],
];
let failed = 0;
for (const [title, raw, source] of cases) {
  const compact = transformSync(raw, { minify: true, target: 'esnext', format: 'esm' }).code;
  for (const [mode, code] of [['original', raw], ['minified', compact]]) {
    const expected = parse(code, { ecmaVersion: 'latest', sourceType: 'module' }).body
      .filter(n => n.type === 'ExportNamedDeclaration').map(n => [n.start, n.end]);
    try {
      const nodes = parseModule(code);
      const exports = nodes.filter(n => n.type === 'export').map(n => [n.start, n.statementEnd]).sort(([a], [b]) => a - b);
      assert.deepEqual(exports, expected);
      const sources = nodes.filter(n => n.type === 'importDynamic').map(n => n.source);
      assert.deepEqual(sources, source === undefined ? [] : [source]);
      console.log('OK', title, mode);
    } catch (e) {
      failed++;
      console.error('FAIL', title, mode, e.message);
    }
  }
}
console.log(`${file}: ${failed} failed out of ${cases.length * 2} normal inputs`);
if (failed) process.exitCode = 1;
