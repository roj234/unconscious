import * as T from './tokens.js';
import {Inline} from './inline.js';
import {alignment, headerWidth, TableRow} from './table.js';
import {unescape} from './syntax.js';

/**
 * An open block whose content is still being collected.
 * @typedef {object} Leaf
 * @property {number} type
 * @property {import('./inline.js').Inline} [inline]
 * @property {number} [lineStart]
 * @property {Array<'' | 'left' | 'center' | 'right'>} [align]
 * @property {string[]} [blanks]
 * @property {string} [marker]
 * @property {number} [indent]
 * @property {number} [lines]
 * @property {number} [nesting]
 * @property {string} [text]
 * @property {{write: (text: string) => void}} [sink]
 * @property {boolean} [empty]
 */

/**
 * Bookkeeping for the line currently being consumed.
 * @typedef {object} LineState
 * @property {number} start
 * @property {boolean} [started]
 * @property {{write: (text: string) => void, flush?: () => void}} [sink]
 * @property {string} raw
 * @property {number} [heading]
 */

/**
 * One open list, used to compute indentation of the next item.
 * @typedef {object} ListFrame
 * @property {number} type
 * @property {string} delimiter
 * @property {number} indent
 */

/**
 * @param {Renderer} renderer
 * @param {ParserOptions} [options]
 * @returns {MarkdownParser}
 */
export function createMarkdownParser(renderer, options) {
	return new MarkdownParser(renderer, options);
}

// Until the first ordinary character, a prefix may still be a rule, a list
// marker, an empty checkbox, a table separator, or a container prefix.
const prefix = /[ \t>#+*_~`\d.)\[\]|:\-]/;
const rule = /^(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const listMarker = /^([-+*]|(\d{1,9})[.)])([ \t]+|$)/;
const heading = /^(#{1,6})(?:[ \t]+|$)/;
const fence = /^(`{3,}|~{3,})(.*)$/s;

/**
 * @param {string} s
 * @returns {{width: number, text: string}}
 */
function indentOf(s) {
	let i = 0, width = 0;
	while (s[i] === ' ' || s[i] === '\t') {
		width += s[i++] === '\t' ? 4 - width % 4 : 1;
	}
	return { width, text: s.slice(i) };
}

/**
 * @param {string} s
 * @param {number} count
 * @returns {string}
 */
function unindent(s, count) {
	let i = 0, width = 0;
	while (width < count && (s[i] === ' ' || s[i] === '\t')) {
		width += s[i++] === '\t' ? 4 - width % 4 : 1;
	}
	return ' '.repeat(Math.max(width - count, 0)) + s.slice(i);
}

/**
 * @param {string} line
 * @param {number} [limit]
 * @returns {{depth: number, line: string}}
 */
function quotation(line, limit = Infinity) {
	let depth = 0;
	while (depth < limit) {
		const match = /^ {0,3}>[ \t]?/.exec(line);
		if (!match) break;
		depth++;
		line = line.slice(match[0].length);
	}
	return { depth, line };
}

/**
 * Streaming block parser driving inline parsers and the renderer.
 */
class MarkdownParser {
	/** @type {Renderer} */
	#renderer;
	/** @type {ParserOptions} */
	#options;
	#previous = '';
	/** @type {number} */
	#cursor = 0;
	/** @type {LineState} */
	#line = { start: 0, raw: '' };
	/** @type {number} */
	#quotes = 0;
	/** @type {ListFrame[]} */
	#lists = [];
	/** @type {Leaf | undefined} */
	#leaf;

	/**
	 * @param {Renderer} renderer
	 * @param {ParserOptions} [options]
	 * @returns {void}
	 */
	constructor(renderer, options = {}) {
		this.#renderer = renderer;
		const tags = options.allowedTags;
		this.#options = { ...options, allowedTags: Array.isArray(tags) ? T.createTrieTree(tags) : tags };
	}

	/**
	 * @param {string} chunk
	 * @returns {void}
	 */
	write(chunk) {
		if (!this.#line) throw new Error('Cannot write after end()');
		this.#consume(chunk);
	}

	/**
	 * @param {string} input
	 * @returns {void}
	 */
	#consume(input) {
		const line = this.#line;
		const eol = /[\r\n]/g;
		let start = 0;
		while (eol.test(input)) {
			const i = eol.lastIndex - 1;
			if (input[i] !== '\n' || (i ? input[i-1] : this.#previous) !== '\r') {
				this.#finishLine(input.slice(start, i));
			}
			start = eol.lastIndex;
			line.start = this.#cursor + start;
			line.started = false;
			line.raw = '';
			line.sink = line.heading = undefined;
		}
		// Only an undecided prefix or a speculative table row needs replay.
		let sent = start;
		for (let i = start; !line.started && i < input.length; i++) {
			if (this.#ready(input[i], i ? input[i-1] : this.#previous)) {
				line.started = true;
				this.#begin(line.raw + input.slice(start, i+1), false);
				sent = i+1;
			}
		}
		if (!line.sink || line.sink instanceof TableRow) line.raw += input.slice(start);
		else line.raw = '';
		if (line.sink && sent < input.length) line.sink.write(input.slice(sent));
		this.#cursor += input.length;
		if (input.length) this.#previous = input[input.length - 1];
		if (this.#options.stream) {
			this.#line.sink?.flush?.();
			this.#flushCode();
		}
	}

	/**
	 * @param {string} c
	 * @param {string} previous
	 * @returns {boolean}
	 */
	#ready(c, previous) {
		// An established table does not need to wait for a non-numeric
		// character to distinguish a row from an ordered list or a rule.
		if (this.#leaf?.type === T.TABLE && !this.#lists.length && !this.#quotes) {
			return !/[ \t>]/.test(c);
		}
		if (prefix.test(c)) return false;
		return !((c === 'x' || c === 'X') && previous === '[');
	}

	/**
	 * @returns {void}
	 */
	end() {
		if (!this.#line) return;
		if (this.#line.start < this.#cursor) this.#finishLine('');
		this.#closeLeaf();
		this.#closeLists(0);
		this.#setQuotes(0);
		this.#line = undefined;
	}

	// A line acquires exactly one sink once its block prefix is settled. From
	// then on only newly arrived text is forwarded, even on frame boundaries.
	/**
	 * @param {{write: (text: string) => void}} sink
	 * @param {string} text
	 * @returns {void}
	 */
	#start(sink, text) {
		this.#line.sink = sink;
		if (text) sink.write(text);
	}

	/** @param {string} tail */
	#finishLine(tail) {
		const line = this.#line;
		if (!line.sink) this.#begin(line.raw + tail, true);
		else if (tail) line.sink.write(tail);
		if (line.sink instanceof TableRow) {
			const keep = line.sink.end(this.#options.allowSingleCellRows || this.#leaf.align.length === 1);
			if (!keep) {
				this.#closeLeaf();
				line.sink = undefined;
				this.#begin(line.raw + tail, true);
			}
		}
		if (line.heading) {
			line.sink.end();
			this.#renderer.commitToken(line.heading);
		}
		if (this.#options.stream) this.#leaf?.inline?.flush();
	}

	/**
	 * @param {string} raw
	 * @param {boolean} complete
	 * @returns {void}
	 */
	#begin(raw, complete) {
		const leaf = this.#leaf;
		if (leaf?.inline && raw && !prefix.test(raw[0]) && !this.#quotes) {
			this.#continue(raw);
			return;
		}
		const inFence = leaf?.type === T.CODE_FENCE;
		const { depth, line } = quotation(raw, inFence ? this.#quotes : Infinity);
		const { width, text } = indentOf(line);
		const item = this.#lists.at(-1);
		const base = item?.indent ?? 0;
		const same = depth === this.#quotes;

		if (inFence && same && (!text || width >= base)) {
			this.#fenceLine(leaf, unindent(line, base));
			return;
		}
		if (leaf?.inline?.multiline && same) {
			this.#continue(line);
			return;
		}
		if (leaf?.type === T.CODE_BLOCK && same) {
			if (!text) { leaf.blanks.push(unindent(line, base + 4)); return; }
			if (width >= base + 4) {
				for (const blank of leaf.blanks) this.#codeLine(leaf, blank);
				leaf.blanks.length = 0;
				this.#codeLine(leaf, unindent(line, base + 4));
				return;
			}
		}
		if (leaf?.type === T.TABLE) {
			if (same && text && width >= base) {
				this.#start(new TableRow(this.#renderer, this.#options, leaf.align), text);
				return;
			}
			this.#closeLeaf();
		}
		if (!text) {
			this.#closeLeaf();
			this.#setQuotes(depth);
			return;
		}
		if (complete && same && leaf?.type === T.PARAGRAPH && this.#tryTable(text)) return;

		const code = width >= base + 4 && this.#options.indentedCodeBlocks && !leaf?.inline;
		const marker = !code && fence.exec(text);
		const title = !code && heading.exec(text);
		const hr = !code && rule.test(text);
		let list = !code && !hr && listMarker.exec(text);
		if (list && leaf?.type === T.PARAGRAPH && (list[0] === text || list[2] && +list[2] !== 1)) list = null;
		const isFence = marker && !(marker[1][0] === '`' && marker[2].includes('`'));
		// A backtick later in the info string can invalidate an opening fence.
		if (!complete && (isFence || (list && fence.test(text.slice(list[0].length))))) return;
		const indented = this.#options.indentedCodeBlocks && width >= base + 4;
		if (depth <= this.#quotes && leaf?.inline && (indented || (!isFence && !title && !hr && !list))) {
			this.#continue(text);
			return;
		}

		this.#closeLeaf();
		this.#setQuotes(depth);
		if (list) {
			this.#listItem(width, text, list);
			return;
		}
		while (this.#lists.length && width < this.#lists.at(-1).indent) this.#closeLists(this.#lists.length - 1);
		const indent = this.#lists.at(-1)?.indent ?? 0;
		if (code) {
			this.#renderer.beginToken(T.CODE_BLOCK);
			this.#leaf = { type: T.CODE_BLOCK, blanks: [], lines: 0 };
			this.#codeLine(this.#leaf, unindent(line, indent + 4));
		} else if (isFence) {
			this.#openFence(marker, width - indent);
		} else if (title) {
			const type = T.HEADING_1 + title[1].length - 1;
			this.#renderer.beginToken(type);
			this.#line.heading = type;
			this.#start(new Inline(this.#renderer, this.#options, type), text.slice(title[0].length));
		} else if (hr) {
			this.#renderer.beginToken(T.RULE);
			this.#renderer.commitToken(T.RULE);
		} else {
			this.#renderer.beginToken(T.PARAGRAPH);
			this.#inline(T.PARAGRAPH, text);
		}
	}

	/**
	 * @param {number} type
	 * @param {string} text
	 * @returns {void}
	 */
	#inline(type, text) {
		const inline = new Inline(this.#renderer, this.#options, type);
		this.#leaf = { type, inline, lineStart: 0 };
		this.#start(inline, text);
	}

	/**
	 * @param {string} text
	 * @returns {void}
	 */
	#continue(text) {
		this.#leaf.inline.write('\n');
		this.#leaf.lineStart = this.#leaf.inline.source.length;
		this.#start(this.#leaf.inline, text);
	}

	/**
	 * @param {string} text
	 * @returns {boolean}
	 */
	#tryTable(text) {
		const { inline, lineStart } = this.#leaf;
		const align = alignment(text);
		if (!align) return false;
		const header = inline.source.slice(lineStart);
		if (!header.includes('|')) return false;
		inline.end();
		if (headerWidth(inline, lineStart) !== align.length) return false;
		this.#renderer.discardToken(T.PARAGRAPH);
		// A model may omit the blank line before a table. Only the still-open
		// paragraph is replaceable; earlier blocks are never revisited.
		if (lineStart) {
			this.#renderer.beginToken(T.PARAGRAPH);
			const before = new Inline(this.#renderer, this.#options, T.PARAGRAPH);
			before.write(inline.source.slice(0, lineStart - 1));
			before.end();
			this.#renderer.commitToken(T.PARAGRAPH);
		}
		this.#renderer.beginToken(T.TABLE);
		this.#leaf = { type: T.TABLE, align };
		const row = new TableRow(this.#renderer, this.#options, align);
		row.write(header);
		row.end(true);
		return true;
	}

	/**
	 * @returns {void}
	 */
	#closeLeaf() {
		const leaf = this.#leaf;
		if (!leaf) return;
		leaf.inline?.end();
		this.#flushCode();
		if (leaf.lines === 1 && leaf.empty) this.#renderer.attr('empty-line', '');
		// List items own their inline text directly, and can still receive
		// child blocks after that text has finished.
		if (leaf.type !== T.LIST_ITEM) this.#renderer.commitToken(leaf.type);
		this.#leaf = undefined;
	}

	/**
	 * @param {number} depth
	 * @returns {void}
	 */
	#setQuotes(depth) {
		if (this.#quotes === depth) return;
		this.#closeLists(0);
		while (this.#quotes > depth) {
			this.#renderer.commitToken(T.BLOCKQUOTE);
			this.#quotes--;
		}
		while (this.#quotes < depth) {
			this.#renderer.beginToken(T.BLOCKQUOTE);
			this.#quotes++;
		}
	}

	/**
	 * @param {number} keep
	 * @returns {void}
	 */
	#closeLists(keep) {
		while (this.#lists.length > keep) {
			this.#renderer.commitToken(T.LIST_ITEM);
			this.#renderer.commitToken(this.#lists.pop().type);
		}
	}

	/**
	 * @param {number} width
	 * @param {string} text
	 * @param {RegExpExecArray} match
	 * @returns {void}
	 */
	#listItem(width, text, match) {
		const [, marker, number] = match;
		const type = number ? T.LIST_ORDERED : T.LIST_UNORDERED;
		const delimiter = marker.at(-1);
		let level = this.#lists.length;
		while (level && width < this.#lists[level-1].indent) level--;
		const same = this.#lists[level]?.delimiter === delimiter;
		this.#closeLists(level + Number(same));
		if (same) this.#renderer.commitToken(T.LIST_ITEM);
		else {
			this.#renderer.beginToken(type);
			if (number && +number !== 1) this.#renderer.attr(T.START, String(+number));
			this.#lists.push({ type, delimiter });
		}
		this.#lists[level].indent = width + Math.max(match[0].length, marker.length + 1);
		this.#renderer.beginToken(T.LIST_ITEM);
		let content = text.slice(match[0].length);
		const task = /^\[([ xX])\](?=\s|$)/.exec(content);
		if (task) {
			this.#renderer.beginToken(T.CHECKBOX);
			if (task[1] !== ' ') this.#renderer.attr(T.CHECKED, '');
			this.#renderer.commitToken(T.CHECKBOX);
			content = content.slice(task[0].length);
		}
		const block = fence.exec(content);
		if (block) this.#openFence(block, 0);
		else this.#inline(T.LIST_ITEM, content);
	}

	/**
	 * @param {RegExpExecArray} match
	 * @param {number} indent
	 * @returns {void}
	 */
	#openFence(match, indent) {
		const marker = match[1];
		this.#renderer.beginToken(T.CODE_FENCE);
		const info = unescape(match[2].trim());
		if (info) this.#renderer.attr(T.LANG, info);
		this.#leaf = { type: T.CODE_FENCE, marker, indent, lines: 0, nesting: 0 };
	}

	/**
	 * @param {Leaf} block
	 * @param {string} line
	 * @returns {void}
	 */
	#fenceLine(block, line) {
		const match = /^ {0,3}(`+|~+)(.*)$/s.exec(line);
		if (match && match[1].startsWith(block.marker)) {
			if (!match[2].trim()) {
				if (!block.nesting) { this.#closeLeaf(); return; }
				block.nesting--;
			} else if (this.#options.allowNestedBacktickFences && block.marker === '```' && match[1] === '```') {
				block.nesting++;
			}
		}
		this.#codeLine(block, unindent(line, block.indent));
	}

	/**
	 * @param {Leaf} block
	 * @param {string} line
	 * @returns {void}
	 */
	#codeLine(block, line) {
		// A DOM renderer can re-highlight the entire fence on `append`. Batch
		// every line of the current write rather than highlighting per line.
		if (!block.lines) {
			block.text = '';
			block.sink = { write(text) { block.text += text; } };
		} else block.text += '\n';
		block.lines++;
		block.empty = !line;
		this.#start(block.sink, line);
	}

	/**
	 * @returns {void}
	 */
	#flushCode() {
		const block = this.#leaf;
		if (!block?.text) return;
		this.#renderer.append(block.text, block.type);
		block.text = '';
	}
}
