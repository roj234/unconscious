import * as M from './tokens.js';
import {createMarkdownParser} from './parser.js';

const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const entity = char => entities[char];
const escape = value => /[&<>"]/.test(value) ? String(value).replace(/[&<>"]/g, entity) : String(value ?? '');
const emptyAttrs = Object.freeze(Object.create(null));
const safeTags = new Set('a b br code del details em hr i kbd mark p pre s small span strong sub summary sup u'.split(' '));

const safeUrl = value => {
	const source = String(value ?? '').trim();
	const compact = source.replace(/[\x00-\x20]/g, '');
	if (/^[a-z][a-z\d+.-]*:/i.test(compact) && !/^(?:https?|mailto):/i.test(compact)) return '';
	return escape(source.toWellFormed().replace(/[^a-z0-9;/?:@&=+$,\-_.!~*'()#%]+/gi, encodeURIComponent));
};

const titleAttr = attr => attr.title == null ? '' : ` title="${escape(attr.title)}"`;

const frame = voidTags => ({
	token: M.DOCUMENT,
	marker: undefined,
	attr: emptyAttrs,
	html: '',
	head: '',
	inAlt: false,
	header: false,
	voidTags
});

const block = (parent, html) => {
	const separator = parent.token === M.LIST_ITEM && !parent.html.endsWith('\n') ? '\n' : '';
	return separator + html + '\n';
};

function render(node, parent) {
	const { token, attr, html } = node;
	if (token >= M.HEADING_1 && token <= M.HEADING_6) {
		const level = token - M.HEADING_1 + 1;
		return block(parent, `<h${level}>${html}</h${level}>`);
	}

	switch (token) {
		case M.PARAGRAPH: return block(parent, `<p>${html}</p>`);
		case M.EMPHASIS: return `<em>${html}</em>`;
		case M.STRONG: return `<strong>${html}</strong>`;
		case M.STRIKE: return `<del>${html}</del>`;
		case M.CODE_INLINE: return `<code>${html}</code>`;

		case M.CODE_BLOCK:
		case M.CODE_FENCE: {
			const language = (attr[M.LANG] ?? '').trim().split(/\s+/, 1)[0];
			const klass = language ? ` class="language-${escape(language)}"` : '';
			const eol = html || 'empty-line' in attr ? '\n' : '';
			return block(parent, `<pre><code${klass}>${html}${eol}</code></pre>`);
		}

		case M.LINK:
		case M.RAW_URL:
			return `<a href="${safeUrl(attr[M.HREF])}"${titleAttr(attr)}>${html}</a>`;
		case M.IMAGE:
			return `<img src="${safeUrl(attr[M.SRC])}" alt="${html}"${titleAttr(attr)} />`;

		case M.BLOCKQUOTE: return block(parent, `<blockquote>\n${html}</blockquote>`);
		case M.LINE_BREAK: return '<br />\n';
		case M.RULE: return block(parent, '<hr />');

		case M.LIST_UNORDERED: return block(parent, `<ul>\n${html}</ul>`);
		case M.LIST_ORDERED: {
			const start = attr[M.START] != null && +attr[M.START] !== 1 ? ` start="${escape(attr[M.START])}"` : '';
			return block(parent, `<ol${start}>\n${html}</ol>`);
		}
		case M.LIST_ITEM: return `<li>${html}</li>\n`;
		case M.CHECKBOX: return `<input type="checkbox" disabled${M.CHECKED in attr ? ' checked' : ''} />`;

		case M.TABLE: {
			const head = node.head ? `<thead>\n${node.head}</thead>\n` : '';
			const body = html ? `<tbody>\n${html}</tbody>\n` : '';
			return block(parent, `<table>\n${head}${body}</table>`);
		}
		case M.TABLE_ROW: return `<tr>\n${html}</tr>\n`;
		case M.TABLE_CELL: {
			const tag = parent.header ? 'th' : 'td';
			const align = attr[M.ALIGN] ? ` align="${escape(attr[M.ALIGN])}"` : '';
			return `<${tag}${align}>${html}</${tag}>\n`;
		}

		case M.EQUATION_INLINE: return `<span class="math-inline">${html}</span>`;
		case M.EQUATION_BLOCK: return `<span class="math-block">${html}</span>`;
		case M.QUOTE: return `<span class="quote">${html}</span>`;

		case M.HTML_ELEMENT: {
			const name = String(node.marker ?? '').toLowerCase();
			if (!safeTags.has(name)) return html;
			if (node.voidTags.has(name)) return `<${name} />`;
			const href = name === 'a' && attr[M.HREF] != null ? ` href="${safeUrl(attr[M.HREF])}"` : '';
			return `<${name}${titleAttr(attr)}${href}>${html}</${name}>`;
		}
		default: return html;
	}
}

function append(parent, node) {
	if (parent.inAlt) {
		// In an image, keep only the already escaped text of inline descendants.
		parent.html += node.token === M.LINE_BREAK ? '\n' : node.html;
	} else if (node.header) {
		parent.head = render(node, parent);
	} else {
		parent.html += render(node, parent);
	}
}

/** Keep open nodes separate from their already committed contents. */
export function createHtmlRenderer({ voidTags = M.VOID_TAGS } = {}) {
	// Reuse a frame per open depth; never retain a closed subtree.
	const stack = [frame(voidTags)];
	let depth = 0;

	function pop(commit) {
		if (!depth) return;
		const node = stack[depth--];
		if (commit) append(stack[depth], node);

		node.attr = emptyAttrs;
		node.marker = undefined;
		node.html = node.head = '';
	}

	return {
		get html() {
			// Close the open path on copies, including any unfinished table row.
			let node = stack[depth];
			for (let i = depth - 1; i >= 0; i--) {
				const parent = { ...stack[i] };
				append(parent, node);
				node = parent;
			}
			return node.html;
		},

		beginToken(token, marker) {
			const parent = stack[depth];
			const node = stack[++depth] ??= frame(voidTags);
			node.token = token;
			node.marker = marker;
			node.inAlt = token === M.IMAGE || parent.inAlt;
			node.header = token === M.TABLE_ROW && !parent.head;
		},

		append(text) {
			stack[depth].html += escape(text);
		},

		attr(name, value) {
			const node = stack[depth];
			if (node.attr === emptyAttrs) node.attr = Object.create(null);
			node.attr[name] = value;
		},

		commitToken() { pop(true); },
		discardToken(token, distance) {
			if (distance !== undefined) {
				const index = depth - distance;
				const node = stack[index];
				// Forward the committed prefix verbatim; the open descendants still own their frames.
				stack[index - 1].html += node.html;
				stack.copyWithin(index, index + 1, depth + 1);
				stack[depth] = node;
			}
			pop(false);
		}
	};
}

export function renderHtml(markdown, options) {
	const renderer = createHtmlRenderer(options);
	const parser = createMarkdownParser(renderer, options);
	parser.write(markdown);
	parser.end();
	return renderer.html;
}
