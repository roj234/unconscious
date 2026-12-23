import {MathParser} from './parser.js'
import {escapeHtml} from "@roj234/shared/strings";

export {MathParser}

const NS = 'http://www.w3.org/1998/Math/MathML'

// Nodes are opaque. replaceLast detaches the old wrapper before its children are reused.
export const domFactory = (doc = document) => ({
	create(tag, text) {
		const node = doc.createElementNS(NS, tag)
		if (text != null) node.textContent = text
		return node
	},
	setText(node, text) { node.textContent = text },
	append(parent, child) { parent.appendChild(child) },
	replaceLast(parent, child) { parent.replaceChild(child, parent.lastChild) },
	attr(node, key, value) { node.setAttribute(key, value) }
});

export const createDOMParser = (root, options) => new MathParser(domFactory(root?.ownerDocument), root, options);

export const toDOM = (source, options) => createDOMParser(null, options).end(source);

export const mathMLFactory = {
	create(tag, text) {
		const content = text == null ? []
			: text.length === 1 && text !== '&' && text !== '<' && text !== '>' && text !== '"'
				? text : escapeHtml(text)
		return {tag, attrs: '', content}
	},
	setText(node, text) { node.content = escapeHtml(text) },
	append(parent, child) { parent.content.push(child) },
	replaceLast(parent, child) { parent.content[parent.content.length - 1] = child },
	attr(node, key, value) { node.attrs += ` ${key}="${escapeHtml(value)}"` }
}

export function serialize({tag, attrs, content}) {
	let out = '<'+tag+attrs+'>';
	if (typeof content === 'string') out += content
	else for (let i = 0; i < content.length; i++) out += serialize(content[i])
	return out + '</' + tag + '>'
}

export const toMathML = (source, options) => serialize(new MathParser(mathMLFactory, null, options).end(source));
