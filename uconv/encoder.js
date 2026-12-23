import {buildTable, writeInto} from './table.js';

const SHARED_UTF8_ENCODER = new TextEncoder();
const cache = new Map();

class TEWrapper {
	#codec;
	#fatal;

	constructor(name, fatal) {
		if (!cache.has(name)) cache.set(name, buildTable(name));
		this.#codec = cache.get(name);
		this.#fatal = fatal;
	}

	get encoding() {
		return this.#codec.name ?? this.#codec.encoding;
	}

	encode(input) {
		const out = new Uint8Array(input.length * (this.#codec.single ? 1 : this.encoding === 'gb18030' ? 4 : 2));
		const {written} = writeInto(this.#codec, input, out, this.#fatal);
		return written === out.length ? out : out.subarray(0, written);
	}

	encodeInto(input, destination) {
		if (!(destination instanceof Uint8Array)) throw new TypeError('Expected Uint8Array');
		return writeInto(this.#codec, input, destination, this.#fatal);
	}
}

export function createTextEncoder(label = 'utf-8', {fatal = false} = {}) {
	const name = new TextDecoder(label).encoding;
	if (name === 'utf-8') return SHARED_UTF8_ENCODER;
	return new TEWrapper(name, fatal);
};

export const streamize = encoder => {
	let tail = '';
	return (chunk, final = false) => {
		let text = tail + chunk;
		tail = '';

		const last = text.charCodeAt(text.length - 1);
		if (!final && last >= 0xd800 && last <= 0xdbff) {
			tail = text.slice(-1);
			text = text.slice(0, -1);
		}
		return encoder.encode(text);
	};
};