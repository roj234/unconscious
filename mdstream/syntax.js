import * as MathState from './math-state.js';
import {VOID_TAGS} from './tokens.js';

// Only inspect a completed candidate. The caller tracks quotes while consuming
// input so a quoted '>' (or a pipe in a table) is not a delimiter.
/**
 * HTML标签判定
 * @param {string} source
 * @param {Map<string, string> | Set<string>} [allowed]
 * @returns {{name: string, close?: boolean, attrs?: Array<[string, string]>, empty?: boolean} | undefined}
 */
export const readTag = (source, allowed, voidTags = VOID_TAGS) => {
	const head = /^<(\/?)([a-zA-Z][\w:-]*)/.exec(source);
	if (!head) return;
	const name = head[2].toLowerCase();
	if (!allowed?.get(name)) return;
	if (head[1]) return source.slice(head[0].length, -1).trim() ? undefined : { name, close: true };

	const attrs = [];
	const attr = /\s+([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\s"'<=`>]+)))?/y;
	let pos = head[0].length;
	while (pos < source.length - 1) {
		attr.lastIndex = pos;
		const match = attr.exec(source);
		if (!match) break;

		let value = match[2] ?? match[3] ?? match[4] ?? '';
		if (!match[4]) value = value.replace(/\\([\\"'nrtbf])/g, (_, ch) => escapes[ch] ?? ch);
		attrs.push([match[1].toLowerCase(), value]);
		pos = attr.lastIndex;
	}

	const tail = source.slice(pos, -1).trim();
	if (tail && tail !== '/') return;
	return { name, attrs, empty: tail === '/' || voidTags.has(name) };
};

/** @type {Record<string, string>} */
const escapes = { n: '\n', r: '\r', b: '\b', f: '\f', t: '\t' };
/** @type {RegExp} */
export const punctuation = /[!-/:-@[-`{-~]/;
/**
 * @param {string} text
 * @returns {string}
 */
export const unescape = text => text.replace(/\\([!-/:-@[-`{-~])/g, '$1');

/**
 * URL 成立判定（括号平衡已经处理，但title没有）
 * @param {string} text
 * @returns {{path: string, title?: string} | undefined}
 */
export const destination = text => {
	const value = text.trim();
	let path, rest;
	if (value.startsWith('<')) {
		const angle = /^<((?:[^<>\\]|\\.)*)>/.exec(value);
		if (!angle) return;
		path = angle[1];
		rest = value.slice(angle[0].length);
	} else {
		path = /^\S*/.exec(value)[0];
		rest = value.slice(path.length);
	}

	let title;
	if (rest) {
		const match = /^\s+(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|\(((?:[^()\\]|\\.)*)\))$/.exec(rest);
		if (!match) return;
		title = unescape(match[1] ?? match[2] ?? match[3]);
	}
	return { path: unescape(path), title };
};

/**
 * 粗斜体闭合判定
 * @param {string} mark
 * @param {string} left
 * @param {string} right
 * @returns {{open: boolean, close: boolean}}
 */
export const flanking = (mark, left, right) => {
	const spaceL = !left || /\s/.test(left);
	const spaceR = !right || /\s/.test(right);
	// v1: punctuation and symbols are ordinary content next to asterisks.
	if (mark === '*') return { open: !spaceR, close: !spaceL };
	const isPunct = ch => /[\p{P}\p{S}]/u.test(ch);
	const punctL = isPunct(left);
	const punctR = isPunct(right);
	const open = !spaceR && (!punctR || spaceL || punctL);
	const close = !spaceL && (!punctL || spaceR || punctR);
	return mark === '_' ? { open: open && (!close || punctL), close: close && (!open || punctR) } : { open, close };
};

// 创建固定隐藏类的对象，在本解析器已经超级快的基础上提升 20-40% 的性能，V8赛高！！！

/** @returns {import('./parser.js').LineState} */
export const createLine = (start = 0, eol = '') => ({start, raw: '', started: 0, eol, sink: undefined});

/**
 * @param {number} type
 * @param {number} [indent]
 * @param {string} [name]
 * @param {string} [delimiter]
 * @returns {import('./parser.js').Container}
 */
export const createContainer = (type, indent = 0, name, delimiter) => ({type, indent, name, delimiter});

/**
 * @param {number} type
 * @param {import('./inline.js').Inline} [inline]
 * @param {import('./parser.js').Leaf['align']} [align]
 * @returns {import('./parser.js').Leaf}
 */
export const createLeaf = (type, inline, align) => ({type, inline, align, origin: undefined, checked: undefined});

/**
 * @param {number} type
 * @param {string} [marker]
 * @param {number} [indent]
 * @returns {import('./parser.js').Leaf}
 */
export const createCodeLeaf = (type, marker, indent) => ({
	type, marker, indent, blanks: marker === undefined ? [] : undefined,
	lines: 0, nesting: 0, text: '', sink: undefined, empty: false, checked: undefined
});

/** @returns {import('./inline.js').Pending} */
export const createPending = (kind, start, first = false, literal = false) => ({
	kind,
	start,
	first,
	literal,
	space: undefined,
	quote: undefined,
	escape: false
});

/**
 * @param {number} type
 * @param {number} start
 * @param {number} width
 * @param {Partial<import('./inline.js').InlineFrame>} [state]
 * @returns {import('./inline.js').InlineFrame}
 */
export const createInlineFrame = (type, start, width, state) => ({
	type, start, width, mark: state?.mark, marker: state?.marker, end: state?.end,
	name: state?.name, raw: state?.raw, leadingSpace: state?.leadingSpace,
	mathState: MathState.TEXT, afterLabel: false,
	url: undefined, depth: 0, escape: false, quote: state?.quote, hasBlockTag: false
});
