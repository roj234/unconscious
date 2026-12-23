import {readFile} from 'node:fs/promises'
import assert from 'node:assert/strict'

const LAYOUT_FEATURE_TAG = 6
const NO_HINTING = 1
const MEMORY_WRITABLE = 2

// One isolated WASM instance per build; only the copied SFNT leaves this scope.
export async function subset(sfnt, codepoints) {
	const wasm = new URL(import.meta.resolve('harfbuzzjs/dist/harfbuzz-subset.wasm'))
	const {instance} = await WebAssembly.instantiate(await readFile(wasm))
	const hb = instance.exports
	hb._initialize()
	const input = hb.hb_subset_input_create_or_fail()
	assert(input, 'Cannot create HarfBuzz subset input')
	const features = hb.hb_subset_input_set(input, LAYOUT_FEATURE_TAG)
	hb.hb_set_clear(features)
	hb.hb_set_invert(features) // Keep all layout features, not only the defaults.
	hb.hb_subset_input_set_flags(input, hb.hb_subset_input_get_flags(input) | NO_HINTING)
	const unicodes = hb.hb_subset_input_unicode_set(input)
	for (const cp of codepoints) hb.hb_set_add(unicodes, cp)

	const ptr = hb.malloc(sfnt.length)
	assert(ptr, 'Cannot allocate font buffer')
	new Uint8Array(hb.memory.buffer, ptr, sfnt.length).set(sfnt)
	const blob = hb.hb_blob_create(ptr, sfnt.length, MEMORY_WRITABLE, 0, 0)
	const face = hb.hb_face_create(blob, 0)
	const result = hb.hb_subset_or_fail(face, input)
	assert(result, 'HarfBuzz subsetting failed')
	const output = hb.hb_face_reference_blob(result)
	const offset = hb.hb_blob_get_data(output, 0)
	const length = hb.hb_blob_get_length(output)
	assert(length, 'Empty HarfBuzz subset')
	return Buffer.from(new Uint8Array(hb.memory.buffer, offset, length))
}
