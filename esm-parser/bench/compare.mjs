// Development only. Run with `node bench/compare.mjs [./other-parser.js ...]`.
// Requires acorn and esbuild in the development environment, not at runtime.
import {existsSync, readFileSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import {pathToFileURL} from 'node:url';
import * as acorn from 'acorn';
import * as esbuild from 'esbuild';

const root = new URL('../', import.meta.url);
const options = { ecmaVersion: 'latest', sourceType: 'module' };
const minify = src => esbuild.transformSync(src, { format: 'esm', target: 'esnext', minify: true }).code;
const read = url => readFileSync(url, 'utf8');
const modules = new Map([['index.js', new URL('index.js', root)]]);
const fix5 = new URL('index.fix5.js', root);
if (existsSync(fix5)) modules.set('index.fix5.js', fix5);
for (const file of process.argv.slice(2)) modules.set(file, pathToFileURL(file));
const parsers = new Map();
console.log(`Node ${process.version}, Acorn ${acorn.version}, esbuild ${esbuild.version}`);
for (const [id, url] of modules) {
  const { parseModule } = await import(url);
  if (typeof parseModule !== 'function') throw new Error(`${id} must export parseModule`);
  parsers.set(id, parseModule);
  const text = minify(read(url));
  console.log(`${id} (excluding dependencies): ${Buffer.byteLength(text)} B min, ${gzipSync(text).length} B min+gzip`);
}
const files = new Map(['index.js', 'test/esm-parser.test.js'].map(f => [f, new URL(f, root)]));
if (existsSync(fix5)) files.set('index.fix5.js', fix5);
for (const pkg of ['acorn', 'rollup', '@jridgewell/trace-mapping', '@jridgewell/sourcemap-codec', '@roj234/stream-json', '@roj234/shared']) {
  try {
    const url = new URL(import.meta.resolve(pkg));
    const path = pkg === 'rollup' ? new URL('./shared/node-entry.js', url) : url;
    read(path);
    files.set(pkg, path);
  } catch (e) { console.warn(`Skipping ${pkg}: ${e.message}`); }
}
const raw = Array.from(files, ([name, url]) => [name, read(url)]);
console.log('Corpus:', [...files.keys()].join(', '));

// Only compare kinds and effective ranges. This does not validate names, sources,
// attributes, export prefixes or any other field. Allow nested dynamic imports.
function expected(code) {
  const result = [];
  function visit(node) {
    if (!node?.type) return;
    let kind;
    switch (node.type) {
      case 'ImportDeclaration': kind = 'import'; break;
      case 'ExportAllDeclaration': case 'ExportNamedDeclaration': case 'ExportDefaultDeclaration': kind = 'export'; break;
      case 'ImportExpression': kind = 'importDynamic'; break;
      case 'MetaProperty': if (node.meta.name === 'import') kind = 'importMeta'; break;
    }
    if (kind) result.push(`${kind}:${node.start}:${node.end}`);
    for (const v of Object.values(node)) {
      if (Array.isArray(v)) v.forEach(visit);
      else if (v && typeof v === 'object') visit(v);
    }
  }
  visit(acorn.parse(code, options));
  return result.sort();
}

// This is a cost probe only. Raw regex matches include strings, comments, etc.
function stops(pattern) {
  return code => {
    pattern.lastIndex = 0;
    let hits = 0;
    while (pattern.test(code)) hits++;
    return hits;
  };
}
function measure(label, entries, run, reps) {
  const bytes = entries.reduce((n, [, code]) => n + Buffer.byteLength(code), 0);
  const samples = [];
  let count = 0;
  for (let r = 0; r < 9; r++) {
    const t0 = performance.now();
    for (let i = 0; i < reps; i++) for (const [, code] of entries) count += run(code);
    const ms = (performance.now() - t0) / reps;
    if (r >= 2) samples.push(ms);
  }
  const median = samples.sort((a, b) => a - b)[3];
  console.log(`${label}: ${(bytes / median / 1000).toFixed(1)} MB/s, ${median.toFixed(2)} ms, count=${count / reps / 9}`);
}
for (const [label, entries] of [['original', raw], ['esbuild minified', raw.map(([id, src]) => [id, minify(src)])]]) {
  const refs = entries.map(([, code]) => expected(code));
  console.log(`\n${label}: ${entries.length} files, ${entries.reduce((n, [, code]) => n + Buffer.byteLength(code), 0)} B, ${refs.flat().length} ESM nodes`);
  for (const [name, parse] of parsers) {
    let errors = 0, mismatches = 0;
    entries.forEach(([id, code], index) => {
      try {
        const actual = parse(code).map(n => `${n.type}:${n.start}:${n.statementEnd ?? n.end}`).sort();
        if (JSON.stringify(actual) !== JSON.stringify(refs[index])) {
          console.log(`${name} ${id}: type/range mismatch`);
          mismatches++;
        }
      } catch (e) {
        errors++;
        console.log(`${name} ${id}: ${e.message.split('\n')[0]}`);
      }
    });
    console.log(`${name} files: ${errors} rejected, ${mismatches} type/range mismatches`);
    if (!errors && !mismatches) measure(name, entries, s => parse(s).length, 6);
    else if (name === 'index.js') process.exitCode = 1;
  }
  measure('Acorn AST (no traversal)', entries, s => acorn.parse(s, options).body.length, 1);
  measure('regex only (top)', entries, stops(/\/[/*]?|['"`]|\b(?:import|export)\b/g), 8);
  measure('regex only (top + brackets)', entries, stops(/\/[/*]?|['"`(){}\[\]]|\b(?:import|export)\b/g), 8);
}
