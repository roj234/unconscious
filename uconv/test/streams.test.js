import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import iconv from '@roj234/uconv';
import * as web from '@roj234/uconv/web';

async function nodePipe(parts, stream) {
	const out = [];
	await pipeline(Readable.from(parts), stream, async source => {
		for await (const chunk of source) out.push(chunk);
	});
	return out;
}

async function webPipe(parts, stream) {
	const out = [];
	await new ReadableStream({
		start(c) {
			parts.forEach(x => c.enqueue(x));
			c.close();
		}
	})
		.pipeThrough(stream).pipeTo(new WritableStream({
			write(x) {
				out.push(x);
			}
		}));
	return out;
}

test('Node Buffer, aliases and encodeInto boundaries', () => {
	assert.deepEqual(iconv.encode('中文', 'gb2312'), Buffer.from('d6d0cec4', 'hex'));
	const enc = new web.TextEncoder('gb2312');
	assert.equal(enc.encoding, 'gbk');
	const out = new Uint8Array(2);
	assert.deepEqual(enc.encodeInto('A中', out), {read: 1, written: 1});
	assert.deepEqual([...out], [65, 0]);
	assert.deepEqual(enc.encodeInto('😀', out), {read: 2, written: 1});
});
for (const [name, api, pipe] of [['Node', iconv, nodePipe], ['Web', web, webPipe]]) {
	test(name + ' byte splits and output types', async () => {
		for (const [label, text] of [['gbk', '中文'], ['big5', '繁體'], ['shift_jis', '日本語'], ['windows-1251', 'Привет'], ['koi8-r', 'Привет'], ['ibm866', 'Привет'], ['utf-8', '😀']]) {
			const parts = await pipe(text.split(''), api.encodeStream(label));
			assert.ok(parts.every(x => name === 'Node' ? Buffer.isBuffer(x) : x instanceof Uint8Array));
			const bytes = Buffer.concat(parts);
			assert.deepEqual(bytes, iconv.encode(text, label));
			const decoded = await pipe([...bytes].map(b => Uint8Array.of(b)), api.decodeStream(label));
			assert.ok(decoded.every(x => typeof x === 'string'));
			assert.equal(decoded.join(''), text);
		}
	});
	test(name + ' split surrogate and flush', async () => {
		const chunks = await pipe(['A\ud83d', '', '\ude00\ud83d'], api.encodeStream('gbk'));
		assert.equal(Buffer.concat(chunks).toString(), 'A??');
		assert.equal((await pipe([Uint8Array.of(214)], api.decodeStream('gbk'))).join(''), '�');
	});
	test(name + ' strict errors propagate', async () => {
		await assert.rejects(pipe(['\ud83d'], api.encodeStream('gbk', {fatal: true})), RangeError);
		await assert.rejects(pipe([Uint8Array.of(214)], api.decodeStream('gbk', {fatal: true})), TypeError);
	});
}
test('fast path: NUL, surrogate, capacity and fatal isolation', () => {
	for (const name of ['gbk', 'shift_jis', 'big5', 'windows-1251', 'koi8-r', 'ibm866']) {
		const e = new web.TextEncoder(name), out = new Uint8Array(3);
		assert.deepEqual(e.encodeInto('A\0😀B', out), {read: 4, written: 3});
		assert.deepEqual([...out], [65, 0, 63]);
		assert.throws(() => iconv.encode('😀', name, {fatal: true}), RangeError);
		assert.equal(iconv.encode('😀', name).toString(), '?');
	}
	assert.equal(iconv.decode(Buffer.of(0xd6), 'gbk'), '�');
	assert.equal(iconv.decode(Buffer.of(0x41), 'gbk'), 'A');
});
test('short outputs survive scratch reuse, errors and size cutoff', () => {
	const saved = iconv.encode('中文', 'gbk');
	for (const n of [0, 1, 2047, 2048, 2049]) {
		const text = '你'.repeat(n);
		const bytes = iconv.encode(text, 'gbk');
		assert.equal(bytes.length, n * 2);
		assert.equal(iconv.decode(bytes, 'gbk'), text);
	}
	assert.throws(() => iconv.encode('ABC😀', 'gbk', {fatal: true}), RangeError);
	assert.deepEqual(saved, Buffer.from('d6d0cec4', 'hex'));
	assert.deepEqual(iconv.encode('😀', 'utf8'), Buffer.from('😀'));
});
