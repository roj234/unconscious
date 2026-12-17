import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {moduleURL, normalizeModuleError} from '../worker/source.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const href = 'https://example.org/assets/worker-a1.js';
const options = {absWorkingDir: root, bundle: true, write: false, define: {'import.meta.env.DEV': 'false'}};
// Expose the real host transformer without the Vite Worker constructor.
const host = await build({...options, format: 'esm', external: ['*?worker'], stdin: {
	contents: (await readFile(new URL('../index.js', import.meta.url), 'utf8')).replace(/^import SandboxWorker .*$/m, '') + '\nexport {bundleModule};', resolveDir: root
}});
const {bundleModule} = await import('data:text/javascript;base64,' + Buffer.from(host.outputFiles[0].contents).toString('base64'));

for (const minify of [false, true]) test(`worker RPC stack (minify=${minify})`, async () => {
	const worker = await build({...options, entryPoints: ['worker/sandbox.js'], minify});
	let receive, result;
	const context = vm.createContext({
		self: {location: {href}, postMessage: data => { result = structuredClone(data); }},
		addEventListener: (name, callback) => { if (name === 'message') receive = callback; },
		structuredClone, performance, Request, Response, FormData, TextEncoder, TextDecoder, URL, URLSearchParams,
		Blob, Headers, fetch, crypto, atob, btoa, console, setTimeout, clearTimeout, setInterval, clearInterval,
		OffscreenCanvas: null, createImageBitmap: null, fonts: null, FontFace: null
	});
	Object.assign(context, context.self);
	context.self = context;
	vm.runInContext(worker.outputFiles[0].text, context, {filename: href});
	async function execute(path, code) {
		result = undefined;
		await receive({data: {id: 1, method: 'eval', args: [path, bundleModule(path, code, true)]}});
		assert.ok(result?.error?.stack);
		assert.ok(!result.error.stack.includes(href), result.error.stack);
		return result.error.stack;
	}
	assert.match(await execute(undefined, 'throw Error("first")'), /workerbox:\/\/\/inline.js:1:7/);
	assert.match(await execute('dir/a b.js', 'export const x = import.meta.url // hi\nexport {\nx as name\n};\nthrow Error(x)'), /workerbox:\/\/\/dir\/a%20b.js:5:7/);
	assert.match(await execute('lib.cjs', 'module.exports = {};\nthrow Error("cjs")'), /workerbox:\/\/\/lib.cjs:2:7/);
	context._imp = async () => context.dep;
	await receive({data: {id: 2, method: 'eval', args: ['lib.js', bundleModule('lib.js', 'globalThis.dep = {fail() {\nthrow Error("dependency")\n}}')]}});
	const trace = await execute('main.js', 'import {\n fail\n} from "lib.js";\nfail()');
	assert.match(trace, /workerbox:\/\/\/lib.js:2:7/);
	assert.match(trace, /workerbox:\/\/\/main.js:4:1/);
});

test('module URLs cannot break out of comments and unrelated stacks are unchanged', () => {
	assert.equal(moduleURL('a\nb/(x).js'), 'workerbox:///a%0Ab/%28x%29.js');
	const e = new Error('internal');
	const before = e.stack;
	assert.equal(normalizeModuleError(e, href).stack, before);
});
