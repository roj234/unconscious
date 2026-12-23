// Node-only. woff2.cjs and woff2.wasm: fonteditor-core 2.6.3 /woff2 (see LICENSE).
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
function convert(method, bytes) {
	return require('@roj234/ie-plugin-purge-iconfont/woff2/woff2.cjs')(method, bytes);
}

// Remix Icon uses BMP private-use codes. Read the Windows Unicode format 4 subtable.
function lookup(cmap, codes) {
	for (let i = 4; i < 4 + 8 * cmap.readUInt16BE(2); i += 8) {
		if (cmap.readUInt32BE(i) !== 0x30001) continue;
		const table = cmap.subarray(cmap.readUInt32BE(i + 4));
		if (table.readUInt16BE() !== 4) continue;
		const stride = table.readUInt16BE(6);
		const found = [];
		let end = 14;
		for (const cp of codes) {
			while (table.readUInt16BE(end) < cp) end += 2;
			const start = table.readUInt16BE(end + 2 + stride);
			if (cp < start) continue;
			const delta = table.readInt16BE(end + 2 + 2 * stride);
			const pos = end + 2 + 3 * stride;
			const offset = table.readUInt16BE(pos);
			const id = offset ? table.readUInt16BE(pos + offset + 2 * (cp - start)) : cp;
			if (id && ((id + delta) & 65535)) found.push([cp, (id + delta) & 65535]);
		}
		return found;
	}
	throw new Error('Expected a BMP format 4 cmap');
}

// Coalesce consecutive codes with the same glyph delta. Include the 0xffff sentinel.
function makeCmap(entries) {
	const runs = [];
	for (const [cp, id] of entries) {
		const prev = runs.at(-1);
		if (prev && prev.end + 1 === cp && prev.delta === id - cp) prev.end++;
		else runs.push({start:cp, end:cp, delta:id - cp});
	}
	runs.push({start:65535, end:65535, delta:1});
	const stride = runs.length * 2;
	const b = Buffer.alloc(12 + 16 + 4 * stride);
	b.writeUInt32BE(1, 0);
	b.writeUInt32BE(0x30001, 4);
	b.writeUInt32BE(12, 8);
	b.writeUInt16BE(4, 12);
	b.writeUInt16BE(b.length - 12, 14);
	searchHeader(b, 18, runs.length, 2);
	runs.forEach(({start, end, delta}, i) => {
		const at = 26 + 2 * i;
		b.writeUInt16BE(end, at);
		b.writeUInt16BE(start, at + 2 + stride);
		b.writeUInt16BE(delta & 65535, at + 2 + 2 * stride);
	});
	return b;
}

function searchHeader(b, at, count, unit) {
	const exp = Math.floor(Math.log2(count));
	const size = (1 << exp) * unit;
	b.writeUInt16BE(unit === 2 ? count * 2 : count, at);
	b.writeUInt16BE(size, at + 2);
	b.writeUInt16BE(exp, at + 4);
	b.writeUInt16BE(count * unit - size, at + 6);
}

function checksum(b) {
	let sum = 0;
	for (let i = 0; i < b.length; i += 4) sum += b.readUInt32BE(i);
	return sum >>> 0;
}

function pack(tables) {
	const tags = Object.keys(tables).sort();
	let pos = 12 + tags.length * 16;
	const size = n => (n + 3) & ~3;
	const out = Buffer.alloc(pos + tags.reduce((n, tag) => n + size(tables[tag].length), 0));
	out.writeUInt32BE(0x10000);
	searchHeader(out, 4, tags.length, 16);
	let adjust;
	tags.forEach((tag, index) => {
		const at = 12 + index * 16;
		const b = tables[tag];
		b.copy(out, pos);
		if (tag === 'head') {
			adjust = pos + 8;
			out.writeUInt32BE(0, adjust);
		}
		out.write(tag, at, 4, 'ascii');
		out.writeUInt32BE(checksum(out.subarray(pos, pos + size(b.length))), at + 4);
		out.writeUInt32BE(pos, at + 8);
		out.writeUInt32BE(b.length, at + 12);
		pos += size(b.length);
	});
	out.writeUInt32BE((0xb1b0afba - checksum(out)) >>> 0, adjust);
	return out;
}

export async function subsetIcons(source, codes) {
	const ttf = await convert('woff2Dec', source);
	const tables = Object.create(null);
	for (let i = 12; i < 12 + ttf.readUInt16BE(4) * 16; i += 16) {
		const start = ttf.readUInt32BE(i + 8);
		tables[ttf.toString('ascii', i, i + 4)] = ttf.subarray(start, start + ttf.readUInt32BE(i + 12));
	}
	const {head, hhea, maxp, name, post, loca, glyf, hmtx, 'OS/2': os2} = tables;
	const entries = lookup(tables.cmap, [...codes].filter(c => c >= 0xe000 && c <= 0xf8ff).sort((a,b) => a-b));
	if (!entries.length) return source;
	const ids = new Map([[0, 0]]); // .notdef
	for (const pair of entries) {
		if (!ids.has(pair[1])) ids.set(pair[1], ids.size);
		pair[1] = ids.get(pair[1]);
	}
	const offset = head.readUInt16BE(50) ? i => loca.readUInt32BE(4*i) : i => 2*loca.readUInt16BE(2*i);
	const metrics = hhea.readUInt16BE(34);
	const locations = Buffer.alloc(4 * (ids.size + 1));
	const widths = Buffer.alloc(4 * ids.size);
	const shapes = [];
	let pos = 0;
	for (const [old, id] of ids) {
		const shape = glyf.subarray(offset(old), offset(old+1));
		if (shape.length && shape.readInt16BE() < 0) throw new Error('Composite icons are not supported');
		locations.writeUInt32BE(pos, 4*id);
		shapes.push(shape);
		pos += shape.length;
		widths.writeUInt16BE(hmtx.readUInt16BE(4*Math.min(old, metrics-1)), 4*id);
		widths.writeInt16BE(hmtx.readInt16BE(old < metrics ? 4*old+2 : 2*(metrics+old)), 4*id+2);
	}
	locations.writeUInt32BE(pos, 4*ids.size);
	head.writeUInt16BE(1, 50);
	hhea.writeUInt16BE(ids.size, 34);
	maxp.writeUInt16BE(ids.size, 4);
	os2.writeUInt16BE(entries[0][0], 64);
	os2.writeUInt16BE(entries.at(-1)[0], 66);
	post.writeUInt32BE(0x30000);
	const font = pack({head, hhea, maxp, name, post:post.subarray(0,32), 'OS/2':os2,
		cmap:makeCmap(entries), loca:locations, glyf:Buffer.concat(shapes), hmtx:widths});
	return convert('woff2Enc', font);
}
