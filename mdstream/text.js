import * as T from './index.js';

// Keep boundaries separate from literal newlines (notably in code). They are
// resolved only on read, so a rollback only needs to truncate the output.
const boundary = Symbol('block');
const tags = T.createTrieTree([...T.BLOCK_TAGS, ...'a b br code em hr i img kbd mark q s script small span strong style sub sup u'.split(' ')]);

/**
 * @param {import('./types/text.js').TextOptions} [options]
 * @return {import('./types/index.js').Renderer & { readonly text: string }}
 */
export const createTextRenderer = ({math, blockTags = T.BLOCK_TAGS} = {}) => {
	const parts = [], stack = [];
	return {
		get text() {
			let result = '', separate = false;
			for (const part of parts) {
				if (part === boundary) { separate = true; continue; }
				if (!part) continue;
				if (separate && result && !result.endsWith('\n') && !part.startsWith('\n')) result += '\n';
				separate = false;
				result += part;
			}
			return result;
		},
		beginToken(type, marker) {
			const tag = type === T.HTML_ELEMENT ? marker : undefined;
			const block = type === T.PARAGRAPH || type >= T.HEADING_1 && type <= T.CODE_FENCE ||
				type === T.LIST_ITEM || type === T.TABLE_ROW || type === T.EQUATION_BLOCK ||
				type === T.RULE || tag && (blockTags.has(tag) || tag === 'hr');
			const start = parts.length;
			if (block) parts.push(boundary);
			if (type === T.TABLE_CELL) {
				const row = stack.at(-1);
				if (row.cells++) parts.push('\t');
			}
			stack.push({start, block, tag, cells: 0, checked: false});
		},
		append(text) { parts.push(text); },
		attr(name, value) {
			const frame = stack.at(-1);
			if (name === T.CHECKED) frame.checked = true;
			if (frame.tag === 'img' && name === 'alt') parts.push(value);
		},
		commitToken(type) {
			const {start, tag, block, checked} = stack.pop();
			if (tag === 'script' || tag === 'style') parts.length = start;
			else if (type === T.LINE_BREAK || tag === 'br') parts.push('\n');
			else if (type === T.CHECKBOX) parts.push(checked ? '[x]' : '[ ]');
			else if (type === T.EQUATION_INLINE || type === T.EQUATION_BLOCK) {
				const source = parts.splice(start + (block ? 1 : 0)).join('').trim();
				parts.push(math ? math(source, type === T.EQUATION_BLOCK) : source);
			}
			if (block) parts.push(boundary);
		},
		discardToken(type, depth) {
			if (depth == null) parts.length = stack.pop().start;
			else stack.splice(-1 - depth, 1);
		}
	};
};

/**
 * @param {string} markdown
 * @param {import('./types/text.js').TextOptions} [options]
 * @return {string}
 */
export const renderText = (markdown, options = {}) => {
	const renderer = createTextRenderer(options);
	const parser = T.createMarkdownParser(renderer, {allowedTags: tags, preserveLineBreaks: true, ...options});
	parser.write(markdown);
	parser.end();
	return renderer.text;
};
