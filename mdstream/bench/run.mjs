import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {cpus, release} from 'node:os';
import {createHash} from 'node:crypto';
import {createMarkdownParser} from '../index.js';

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const hash = text => createHash('sha256').update(text).digest('hex');
const file = new URL('./baseline.local.json', import.meta.url);
const save = process.argv[2] === '--save';
const env = { cpu: cpus()[0]?.model, os: process.platform + ' ' + release(), arch: process.arch,
    node: process.version, suite: hash(read('./run.mjs').replaceAll('\r\n', '\n')) };
const base = !save && existsSync(file) ? JSON.parse(read('./baseline.local.json')) : null;
if (base && JSON.stringify(base.env) !== JSON.stringify(env)) {
    throw Error('Environment or suite changed. Archive baseline.local.json and run npm run bench:save locally.');
}
const result = { env, date: new Date().toISOString(), version: JSON.parse(read('../package.json')).version,
    source: hash(['index','parser','inline','table','syntax','tokens','source'].map(n => read(`../${n}.js`)).join('\n')), cases: {} };
const docs = {
    mixed: '# 增量渲染\n\n这是**“中文”**与 *English*，参考 [文档](https://example.org) 和 `write()`。\n\n> 示例 $a+b$\n\n- 一\n- 二\n\n'.repeat(220),
    code: '```js\n' + 'const answer = items.map(x => x.value);\n'.repeat(900) + '```\n',
    table: ('| key | value |\n|:---|---:|\n' + '| `id` | **42** |\n'.repeat(60) + '\n').repeat(30),
    fallback: '未完成的 **强调与 [链接](abc 以及 `代码\n\n'.repeat(650)
};
let chars = 0, discarded = 0;
const renderer = { beginToken() {}, commitToken() {}, attr() {},
    discardToken() { discarded++; }, append(s) { chars += s.length; } };
const median = a => [...a].sort((x,y) => x-y)[Math.floor(a.length/2)];
console.log(env.cpu, env.node, base ? `vs ${base.version} ${base.date}` : 'no comparison');
console.log('case/chunk         MB/s   ms/doc   MAD%   throughput change');
for (const [name, text] of Object.entries(docs)) {
    for (const size of [Infinity, 256, 16, 1]) {
        const key = name + '/' + (isFinite(size) ? size : 'full');
        const chunks = [];
        for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size));
        function run() {
            chars = discarded = 0;
            const parser = createMarkdownParser(renderer, { stream: true });
            for (const chunk of chunks) parser.write(chunk);
            parser.end();
        }
        function batch(n) {
            const start = performance.now();
            for (let i = 0; i < n; i++) run();
            return performance.now() - start;
        }
        batch(4);
        let n = 1;
        while (batch(n) < 30 && n < 4096) n *= 2;
        const samples = Array.from({length: 7}, () => batch(n) / n);
        if (!chars || (name === 'fallback' && !discarded)) throw Error('Unexpected events: ' + key);
        const ms = median(samples), bytes = Buffer.byteLength(text);
        const mbps = bytes / ms / 1000;
        const mad = median(samples.map(x => Math.abs(x-ms))) / ms * 100;
        result.cases[key] = { bytes, chunks: chunks.length, n, samples, ms, mbps, mad, chars, discarded };
        const old = base?.cases[key];
        const diff = old ? ((mbps / old.mbps - 1)*100).toFixed(1) + '%' : '-';
        console.log(key.padEnd(16), mbps.toFixed(2).padStart(7), ms.toFixed(3).padStart(8), mad.toFixed(1).padStart(6), diff.padStart(9));
    }
}
if (save) {
    writeFileSync(file, JSON.stringify(result, null, 2) + '\n');
    console.log('Saved bench/baseline.local.json');
} else if (!base) console.log('Run npm run bench:save to record a local baseline.');
