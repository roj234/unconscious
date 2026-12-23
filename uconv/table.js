
const SINGLE = /^(windows-125[0-8]|windows-874|iso-8859-([2-8]|8-i|10|1[3-6])|koi8-[ru]|ibm866|macintosh|x-mac-cyrillic)$/;
const DOUBLE = {
	gbk: [[0x81, 0xfe]],
	big5: [[0x81, 0xfe]],
	//big5: [[0xa1, 0xfe]],
	shift_jis: [[0x81, 0x9f], [0xe0, 0xfc]],
	/*shift_jis: [
		[0x81, 0x9f],
		[0xe0, 0xec],
		[0xf0, 0xfc]
	],*/
	'euc-kr': [[0x81, 0xfe]],
};

const unmapped = (name, cp) => {
  throw new RangeError(name + ': unmapped U+' + cp.toString(16));
};

export const buildTable = label => {
	const decoder = new TextDecoder(label);
	const name = decoder.encoding;
	if (name === 'gb18030') return buildGB(decoder);
	if (!Object.hasOwn(DOUBLE, name) && !SINGLE.test(name)) throw new RangeError(`Unsupported encoding: ${name}`);

	const single = !DOUBLE[name];
	const bmp = single ? new Uint8Array(65536) : new Uint16Array(65536), extra = new Map();

	const add = (cp, code, width) => {
		if (cp === 0xfffd || width !== (cp > 0xffff ? 2 : 1)) return;
		if (cp > 0xffff) {
			if (!extra.has(cp)) extra.set(cp, code);
		} else {
          bmp[cp] ||= code;
        }
	};

	// Singles include NUL itself, so decode them independently.
	const one = new Uint8Array(1);
	for (let i = 0; i < 256; i++) {
		one[0] = i;
		const s = decoder.decode(one);
		add(s.codePointAt(0), i, s.length);
	}

	if (DOUBLE[name]) {
		const bytes = new Uint8Array(6144);
		let used = 0;

		function flush() {
			const s = decoder.decode(used === bytes.length ? bytes : bytes.subarray(0, used));
			let start = 0;
			for (let i = 0; i < used; i += 3) {
				const end = s.indexOf('\0', start);
				if (end < 0) throw new Error(`${name}: missing separator`);
				add(s.codePointAt(start), bytes[i] * 256 + bytes[i + 1], end - start);
				start = end + 1;
			}
			if (start !== s.length) throw new Error(`${name}: unexpected trailing data`);
			used = 0;
		}

		for (const [lo, hi] of DOUBLE[name]) {
			for (let a = lo; a <= hi; a++) {
				for (let b = 64; b <= 254; b++) {
					bytes[used] = a;
					bytes[used + 1] = b;
					used += 3;
					if (used === bytes.length) flush();
				}
			}
		}
		if (used) flush();

		if (name === 'gbk') {
			bmp[0x20ac] = 0x80;
		} else if (name === 'big5') {
			bmp[0x2550] = 0xf9f9;
			bmp[0x255e] = 0xf9e9;
			bmp[0x2561] = 0xf9eb;
			bmp[0x256a] = 0xf9ea;
			bmp[0x5341] = 0xa451;
			bmp[0x5345] = 0xa4ca;
		} else if (name === 'shift_jis') {
			bmp[0xa5] = 0x5c;
			bmp[0x203e] = 0x7e;
			bmp[0x2212] = bmp[0xff0d];
		}
	}

	const ascii = bmp.subarray(0, 128).every((v, i) => v === i);
	return {name, bmp, extra, single, ascii};
};

const write1 = ({name, bmp}, text, out, fatal) => {
	let i = 0, n = 0;
	while (i < text.length && n < out.length) {
		const c = text.charCodeAt(i);
		const code = bmp[c];
		if (code || c === 0) out[n++] = code;
		else {
			const cp = text.codePointAt(i);
			if (fatal) unmapped(name, cp);
			if (cp > 65535) i++;
			out[n++] = 63;
		}
		i++;
	}
	return {read: i, written: n};
};

export const writeInto = (table, text, out, fatal = false) => {
	if (table.name === 'gb18030') return writeGB(table, text, out, fatal);
	if (table.single) return write1(table, text, out, fatal);

	const {name, bmp, extra, ascii} = table;
	let i = 0, n = 0;
	while (i < text.length && n < out.length) {
		const c = text.charCodeAt(i);
		if (ascii && c < 128) { out[n++] = c; i++; continue; }

		let code = bmp[c], width = 1;
		if (!code && c !== 0) {
			const cp = text.codePointAt(i);
			if (cp > 65535) {
				code = extra.get(cp);
				width = 2;
			}

			if (!code) {
				if (fatal) unmapped(name, cp);
				code = 63;
			}
		}
		if (code > 255) {
			if (n + 2 > out.length) break;
			out[n++] = code >>> 8;
		}
		out[n++] = code;
		i += width;
	}
	return {read: i, written: n};
};

// 1-TAB2存初始映射，后面存指向BMP的指针，详见RojLib的GB18030.java（也许不详）。
const TAB2 = 126 * 191 + 1;
const put4 = (out, n, p) => {
	out[n] = 129 + Math.floor(p / 12600);
	out[n+1] = 48 + Math.floor(p / 1260) % 10;
	out[n+2] = 129 + Math.floor(p / 10) % 126;
	out[n+3] = 48 + p % 10;
};

const buildGB = decoder => {
	const bmp = new Uint16Array(65536), buf = new Uint8Array(8192);
	// Both ranges consist entirely of valid BMP sequences, including U+FFFD.
	for (const width of [4, 2]) {
		const count = width === 4 ? 39420 : 126 * 190;
		for (let start = 0; start < count;) {
			const len = Math.min(count - start, buf.length / width);
			for (let j = 0; j < len; j++) {
				const p = start + j;
				if (width === 4) put4(buf, j * 4, p);
				else {
					buf[j*2] = 129 + Math.floor(p / 190);
					buf[j*2+1] = 64 + p % 190 + (p % 190 >= 63);
				}
			}

			const s = decoder.decode(buf.subarray(0, len * width));
			if (s.length !== len) throw new RangeError('Unexpected GB18030 mapping');

			for (let j = 0; j < len; j++) {
				const cp = s.charCodeAt(j);
				if (width === 4) bmp[cp] = TAB2 + start + j;
				else if (cp !== 0xfffd) bmp[cp] = (buf[j*2]-129)*191 + buf[j*2+1]-63;
			}
			start += len;
		}
	}
	return {name: decoder.encoding, bmp, single: false, ascii: true};
};

const writeGB = ({name, bmp}, text, out, fatal) => {
	let i = 0, n = 0;
	while (i < text.length && n < out.length) {
		const c = text.charCodeAt(i);
		if (c < 128) { out[n++] = c; i++; continue; }

		const v = bmp[c];
		if (v && v < TAB2) {
			if (n + 2 > out.length) break;
			out[n++] = 129 + Math.floor((v - 1) / 191);
			out[n++] = 64 + (v - 1) % 191;
		} else {
			const cp = v ? c : text.codePointAt(i);
			if (!v && cp <= 65535) {
				if (fatal) unmapped(name, cp);
				out[n++] = 63;
			} else {
				if (n + 4 > out.length) break;
				put4(out, n, v ? v - TAB2 : cp + 123464);
				n += 4;
				if (!v) i++;
			}
		}
		i++;
	}
	return {read: i, written: n};
};
