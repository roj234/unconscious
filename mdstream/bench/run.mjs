import {readFileSync} from 'node:fs';
import {createMarkdownParser} from '../index.js';
import {createHtmlRenderer} from '../html.js';

const file = name => new URL(name, import.meta.url);
const read = name => readFileSync(file(name), 'utf8').replaceAll('\r\n', '\n');
const {version} = JSON.parse(read('../package.json'));
const {dependencies} = JSON.parse(read('package.json'));

const mixed = read('../README.md').repeat(10).slice(0, 10000);
const long = ('这是**中文**与 *English*，参考 [文档](https://example.org) 和 `write()`，公式 $a+b$。 '+'明显自相矛盾的描述'.repeat(10)).repeat(50).slice(0, mixed.length);
const docs = {full: [mixed], multi: mixed.match(/[\s\S]{1,8}/g), long: long.match(/[\s\S]{1,8}/g)};
const median = data => [...data].sort((a, b) => a - b)[Math.floor(data.length / 2)];

let result;

function measure(run, version) {
	const cases = {};
	for (const [key, chunks] of Object.entries(docs)) {
		function batch(n) {
			const start = performance.now();
			for (let i = 0; i < n; i++) if (!run(chunks)) throw Error(`Empty output: ${key}`);
			return performance.now() - start;
		}

		batch(4);
		let n = 1;
		while (batch(n) < 30 && n < 8192) n *= 2;
		const batchMs = Array.from({length: 7}, () => batch(n));
		cases[key] = {n, batchMs, msPerDoc: median(batchMs) / n};
	}

	const cells = Object.keys(cases).map(key => {
		const ms = cases[key].msPerDoc;
		return `${ms.toFixed(3)} (${(result ? ms / result.cases[key].msPerDoc : 1).toFixed(2)}×)`;
	});
	console.log(`| ${version} | ${cells.join(' | ')} |`);
	return {version, cases};
}

console.log('| 解析器 | 全量写入 | 多段流式 | 长单段流式 |\n|---|---:|---:|---:|');

result = measure(chunks => {
	const hr = createHtmlRenderer();
	let count = 0;
    const parser = createMarkdownParser(hr, {stream: true});
    for (const chunk of chunks) {
		parser.write(chunk);
		count += hr.html.length;
	}
    parser.end();
	count += hr.html.length;
    return count;
}, 'mdstream '+version);

for (const [name, pinned] of Object.entries(dependencies)) {
	let v;
	try {
		v = JSON.parse(read(`node_modules/${name}/package.json`)).version;
	} catch { continue }

	if (v !== pinned) throw Error(`Wrong version: ${name}`);
	const lib = await import(name);
	if (name === '@paulrichez/streaming-markdown') {
		let count;
		const renderer = {
			add_token() {},
            end_token() {},
            set_attr() {},
            add_text(_, text) {
				count += text.length;
			}
		};
		measure(chunks => {
			count = 0;
			const parser = lib.parser(renderer);
			for (const chunk of chunks) lib.parser_write(parser, chunk);
			lib.parser_end(parser);
			return count;
		}, name+" "+pinned);
	} else if (name === '@pierre/words') {
		measure(chunks => {
			if (chunks.length === 1) return lib.renderToHtml(chunks[0]).length;
			const session = lib.createHtmlSession();
			let text = '', last = 0;
			for (const chunk of chunks) {
				last += session.render(text += chunk).html.length;
			}
			return last;
		}, name+" "+pinned);
	} else if (name === 'marked') {
		measure(chunks => {
			let text = '', tokens = 0;
			for (const chunk of chunks) tokens += lib.marked(text += chunk).length;
			return tokens;
		}, name+" "+pinned);
	} else throw Error(`Missing adapter: ${name}`);
}
