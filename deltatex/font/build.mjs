import {readFile, writeFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {subset} from './subset.mjs'
import {create} from 'fontkit'
import convert from '@roj234/ie-plugin-purge-iconfont/woff2/woff2.cjs'
import {accents, aliases, arrows, brackets, fences, glyphs, variants} from '../data.js'

const local = path => new URL(path, import.meta.url)
const source = await readFile(local('node_modules/@fontsource/stix-two-math/files/stix-two-math-latin-400-normal.woff2'))
const decode = async bytes => Buffer.from(await convert('woff2Dec', bytes))
const sfnt = await decode(source)
const original = create(sfnt)
const chars = new Set()
for (const map of [glyphs, accents, arrows, brackets, aliases, variants, fences]) {
	for (const value of Object.values(map).flat()) for (const c of value) chars.add(c)
}
// Also keep literal operators, special alphabet exceptions and negated forms.
for (const file of ['parser.js', 'data.js']) {
	for (const c of await readFile(local('../'+file), 'utf8')) if (c.codePointAt(0) > 127) chars.add(c)
}
const common = /[\u0020-\u00ff\u0300-\u03ff\u2000-\u218f\u2190-\u22ff\u{1d400}-\u{1d7ff}]/u
const extended = /[\p{Sm}\u25a0-\u25ff\u27c0-\u27ff\u2900-\u2aff]/u
const profile = process.argv[2] ?? 'math'
assert(['full','math','common'].includes(profile))
const input = original.characterSet.filter(cp => {
	const c = String.fromCodePoint(cp)
	return profile === 'full' || chars.has(c) || common.test(c) || (profile === 'math' && extended.test(c))
})
// HarfBuzz follows MATH variants, assemblies, GSUB and composite glyph dependencies.
const result = Buffer.from(await convert('woff2Enc', await subset(sfnt, input)))
const font = create(await decode(result))
for (const key of ['MATH','GSUB','GPOS','GDEF']) assert(font.directory.tables[key],key)
for (const cp of input) {
	const a = original.glyphForCodePoint(cp), b = font.glyphForCodePoint(cp)
	assert.equal(b.advanceWidth, a.advanceWidth)
	assert.ok(a.path.toSVG() === b.path.toSVG(), 'outline U+' + cp.toString(16))
}
console.log(profile, result.length, 'bytes;', font.numGlyphs, 'glyphs;', input.length, '/', original.characterSet.length, 'codepoints; MATH',font.directory.tables.MATH.length)
if (process.argv[3]) await writeFile(process.argv[3],result)
