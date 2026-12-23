// Node adapter for the bundled fonteditor-core 2.6.3 woff2.wasm only.
// Heap offset, table size and Embind wire types belong to this specific build.
const {readFileSync} = require('node:fs');
const wasm = new WebAssembly.Module(readFileSync(require.resolve('./woff2.wasm')));
const memory = new WebAssembly.Memory({initial: 256});
const table = new WebAssembly.Table({initial: 352, maximum: 352, element: 'anyfunc'});
const heap = () => Buffer.from(memory.buffer);
heap().writeUInt32LE(5676992, 433920); // DYNAMICTOP_PTR = end of stack
const methods = Object.create(null);
let destroy;
const env = {
	memory, table, __table_base: 0,
	_llvm_log2_f64: Math.log2,
	// The encoder writes compression statistics to stderr. Discard them.
	___wasi_fd_write(fd, ptr, count, written) {
		const b = heap();
		let size = 0;
		for (let i = 0; i < count; i++) size += b.readUInt32LE(ptr + i * 8 + 4);
		b.writeUInt32LE(size, written);
		return 0;
	},
	_emscripten_get_heap_size: () => memory.buffer.byteLength,
	_emscripten_resize_heap(size) {
		memory.grow(Math.ceil((size - memory.buffer.byteLength) / 65536));
		return 1;
	},
	_emscripten_memcpy_big(dst, src, len) {
		heap().copyWithin(dst, src, src + len);
		return dst;
	},
	__embind_register_class(...args) { destroy = api.dynCall_vi.bind(null, args[12]); },
	__embind_register_function(ptr, count, types, signature, invoker, fn) {
		const b = heap();
		methods[b.toString('ascii', ptr, b.indexOf(0, ptr))] = api.dynCall_iiii.bind(null, invoker, fn);
	}
};
// No JS proxies, generic type registry or C++ exception runtime needed.
for (const {name, kind} of WebAssembly.Module.imports(wasm)) {
	if (kind !== 'function' || env[name]) continue;
	env[name] = name.startsWith('__embind_register_') || name === '___lock' || name === '___unlock'
		? () => {} : () => { throw new Error(`WOFF2: ${name}`); };
}
const api = new WebAssembly.Instance(wasm, {env, global: {Infinity}}).exports;
api.globalCtors();

module.exports = function convert(method, bytes) {
	// std::string uses a 32-bit length prefix; vector<uint8_t> starts with begin/end.
	const input = api._malloc(4 + bytes.length);
	if (!input) throw new Error('WOFF2: allocation failed');
	let vector;
	try {
		heap().writeUInt32LE(bytes.length, input);
		heap().set(bytes, input + 4);
		vector = methods[method](input, bytes.length);
		const b = heap();
		const start = b.readUInt32LE(vector), end = b.readUInt32LE(vector + 4);
		if (!vector || !start || end <= start || end > b.length) throw new Error(`${method} failed`);
		return Buffer.from(b.subarray(start, end));
	} finally {
		if (vector) destroy(vector);
		api._free(input);
	}
};
