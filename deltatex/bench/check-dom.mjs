import {DOMImplementation} from '@xmldom/xmldom'
import assert from 'node:assert/strict'
import {createDOMParser, toMathML} from '../index.js'

const ns = 'http://www.w3.org/1998/Math/MathML'
function start() {
	const doc = new DOMImplementation().createDocument(ns, 'math', null)
	return createDOMParser(doc.documentElement)
}

const p = start()
const root = p.write('\\frac{a')
const frac = root.firstChild
const a = frac.firstChild.firstChild
p.write('}{b}^2')
const exponent = root.firstChild.lastChild
p.end('_i')
assert.equal(root.firstChild.localName, 'msubsup')
assert.equal(root.firstChild.firstChild, frac)
assert.equal(frac.firstChild.firstChild, a)
assert.equal(root.firstChild.lastChild, exponent)
assert.equal(a.namespaceURI, ns)

function normalize(n) {
	assert.equal(n.namespaceURI, ns)
	let s = '<' + n.localName
	for (let i = 0; i < n.attributes.length; i++) {
		const {name, value} = n.attributes[i]
		s += ` ${name}="${value}"`
	}
	s += '>'
	for (let c = n.firstChild; c; c = c.nextSibling) {
		s += c.nodeType === 1 ? normalize(c) : c.data.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"','&quot;')
	}
	return s + '</' + n.localName + '>'
}

let seed = 17
const tokens = ['a','2','^','_','{','}','\\frac','\\sum','\\sqrt','\\overline','\\left(','\\right)',
	'\\begin{matrix}','&','\\\\','\\end{matrix}','\\alpha','[',']',"'",'\\text{<x>}', ' ']
for (let i = 0; i < 1000; i++) {
	let input = ''
	const parser = start()
	for (let j = 0; j < 25; j++) {
		seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
		const token = tokens[seed % tokens.length]
		input += token
		parser.write(token)
	}
	assert.equal(normalize(parser.end()), toMathML(input), input)
}
console.log('DOM namespace, reused nodes and 1000 split-input comparisons passed')
