import * as T from './tokens.js';
import {Inline} from './inline.js';
import {alignment, headerWidth, TableRow} from './table.js';
import {createCodeLeaf, createContainer, createLeaf, createLine, unescape} from './syntax.js';

/**
 * An open block whose content is still being collected.
 * @typedef {object} Leaf
 * @property {number} type
 * @property {import('./inline.js').Inline} [inline]
 * @property {Array<'' | 'left' | 'center' | 'right'>} [align]
 * @property {string[]} [blanks]
 * @property {string} [marker]
 * @property {number} [indent]
 * @property {number} [lines]
 * @property {number} [nesting]
 * @property {string} [text]
 * @property {{write: (text: string) => void}} [sink]
 * @property {boolean} [empty]
 * @property {number} [origin] Start of an independently replayable paragraph.
 * @property {boolean} [checked]
 */

/**
 * Bookkeeping for the line currently being consumed.
 * @typedef {object} LineState
 * @property {number} start
 * @property {number} [started] First offset after the decisive block prefix.
 * @property {string} [eol]
 * @property {{write: (text: string) => void, flush?: () => void}} [sink]
 * @property {string} raw
 */

/**
 * @typedef {object} Container
 * @property {number} type
 * @property {string} [delimiter] List marker.
 * @property {string} [name] HTML tag.
 * @property {number} indent
 */

/**
 * @param {Renderer} renderer
 * @param {ParserOptions} [options]
 * @returns {MarkdownParser}
 */
export const createMarkdownParser = (renderer, options) => new MarkdownParser(renderer, options);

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
 * @param {number} [limit=Infinity]
 * @param {number} [openDepth=0]
 * @returns {{depth: number, line: string, quoteIndent: number}}
 */
function quotation(line, limit, openDepth) {
	let quoteIndent = 0;
	let depth = 0;
	while (depth < limit) {
		const match = /^ {0,3}>[ \t]?/.exec(line);
		if (!match) break;
		if (depth === openDepth) quoteIndent = match[0].indexOf('>');
		depth++;
		line = line.slice(match[0].length);
	}
	return { depth, line, quoteIndent };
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
	#lastCR = -1;
	/** @type {number} */
	#cursor = 0;
	/** @type {LineState} */
	#line = createLine();
	/** @type {number} */
	#quotes = 0;
	/** @type {Container[]} */
	#blocks = [createContainer(T.DOCUMENT)];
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
		this.#options = {
			...options,
			allowedTags: Array.isArray(tags) ? T.createTrieTree(tags) : tags,
			blockTags: options.blockTags ?? T.BLOCK_TAGS,
			noParagraphTags: options.noParagraphTags ?? T.NO_PARAGRAPH_TAGS,
			voidTags: options.voidTags ?? T.VOID_TAGS,
			rawText: options.rawText ?? T.RAW_TEXT_TAGS
		};

		this.#renderer.beginToken(T.DOCUMENT);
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
	 * @param {number} count
	 */
	rewind(count) {
		const line = this.#line;
		if (!line || !Number.isInteger(count) || count < 0) return false;
		if (count === 0) return true;

		const end = this.#cursor - count;
		const { sink, started, start } = line;
		const leaf = this.#leaf;

		if (!started && end >= start) {
			line.raw = line.raw.slice(0, -count);
			this.#previous = line.raw.at(-1) ?? line.eol ?? '';
		} else if (sink instanceof TableRow) {
			// The table is already open. Re-detect the row from its raw prefix.
			if (end < start) return false;

			sink.discard();
			this.#line = createLine(start, line.eol);
			this.#cursor = start;
			this.#previous = line.eol ?? '';
			this.#consume(line.raw.slice(0, -count));
			return true;
		} else if (sink && sink === leaf?.sink) {
			if (end < started || count > leaf.text.length) return false;
			leaf.text = leaf.text.slice(0, -count);
			this.#previous = leaf.text.at(-1) ?? '';
		} else if (started && !sink && end >= started) {
			line.raw = line.raw.slice(0, -count);
			this.#previous = line.raw.at(-1);
		} else {
			const inline = leaf?.inline;
			if (!inline || inline.paragraphUnwrapped || (started && inline !== sink)) return false;

			const {source} = inline;
			// Replay across lines only when the logical source still matches
			// the original input (no stripped prefixes or normalized CRs).
			const restart = !started || end < started;
			const { origin } = leaf;
			if (restart && (origin == null || end < origin || this.#lastCR >= origin ||
				origin + source.length !== (started ? this.#cursor : start - 1))) return false;

			const text = source.slice(0, restart ? end - origin : source.length - count);
			inline.discard();
			this.#renderer.discardToken(leaf.type);

			if (restart) {
				this.#leaf = undefined;
				this.#line = createLine(origin);
				this.#cursor = origin;
				this.#previous = '';
				this.#consume(text);
				return true;
			}

			const lines = text.split('\n');
			if (leaf.type === T.LIST_ITEM) this.#itemBody(lines[0], leaf.checked);
			else this.#inline(lines[0], leaf.type);
			this.#leaf.origin = origin;
			for (let i = 1; i < lines.length; i++) this.#inline(lines[i]);
			if (this.#options.stream) this.#leaf.inline.flush();
			this.#previous = text.at(-1) ?? '';
		}

		this.#cursor = end;
		return true;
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
			line.started = 0;
			line.eol = input[i];
			if (input[i] === '\r') this.#lastCR = line.start - 1;
			line.raw = '';
			line.sink = undefined;
		}

		// Only an undecided prefix or a speculative table row needs replay.
		let sent = start;
		for (let i = start; !line.started && i < input.length; i++) {
			if (this.#ready(input[i], i ? input[i-1] : this.#previous)) {
				line.started = this.#cursor + i + 1;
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
		if (c === '<' && this.#options.allowedTags) return false;
		// An established table does not need to wait for a non-numeric
		// character to distinguish a row from an ordered list or a rule.
		if (this.#leaf?.type === T.TABLE && this.#blocks.length === 1) {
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
		this.#popTo(0);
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

		// An inline HTML closer may belong to the block stack.
		while (line.sink instanceof Inline && line.sink.closing != null) {
			const rest = line.sink.source.slice(line.sink.closing);
			line.sink = undefined;
			this.#begin(rest, true);
		}

		if (this.#leaf?.type >= T.HEADING_1 && this.#leaf.type <= T.HEADING_6) this.#closeLeaf();
		if (this.#options.stream) this.#leaf?.inline?.flush();
	}

	/**
	 * @param {string} raw
	 * @param {boolean} complete
	 * @returns {void}
	 */
	#begin(raw, complete) {
		const independent = !this.#leaf && this.#blocks.length === 1;
		const inline = this.#leaf?.inline;
		const tag = inline?.container;
		if (tag && tag.start === inline.lineStart && !inline.source.slice(tag.start + tag.width).trim()) {
			this.#closeLeaf(true);
		}

		const leaf = this.#leaf;
		if (leaf?.inline && raw && !prefix.test(raw[0]) && !this.#quotes && !raw.startsWith('</')) return this.#inline(raw);

		const inFence = leaf?.type === T.CODE_FENCE;
		const { depth, line, quoteIndent } = quotation(raw, inFence || leaf?.inline?.multiline ? this.#quotes : Infinity, this.#quotes);
		const { width, text } = indentOf(line);
		const base = this.#blocks.at(-1)?.indent ?? 0;
		const same = depth === this.#quotes;

		if (inFence && same && (!text || width >= base)) return this.#fenceLine(leaf, unindent(line, base));
		if (leaf?.inline?.multiline && same) return this.#inline(line);
		if (leaf?.type === T.CODE_BLOCK && same) {
			if (!text) { leaf.blanks.push(unindent(line, base + 4)); return; }
			if (width >= base + 4) {
				for (const blank of leaf.blanks) this.#codeLine(leaf, blank);
				leaf.blanks.length = 0;
				this.#codeLine(leaf, unindent(line, base + 4));
				return;
			}
		}

		// A closer also ends a list or table, but never interrupts literal content above.
		if (text.startsWith('</') && this.#blocks.length > 1 && this.#options.allowedTags) {
			if (!complete) return;
			const close = /^<\/([\w:-]+)\s*>\s*/.exec(text);
			const name = close?.[1].toLowerCase();
			const index = name ? this.#blocks.findLastIndex(f => f.name === name) : -1;
			if (index >= 0 && !leaf?.inline?.hasElement(name)) {
				this.#closeLeaf();
				this.#popTo(index);
				if (text.length > close[0].length) this.#begin(text.slice(close[0].length), true);
				return;
			}
		}

		if (leaf?.type === T.TABLE) {
			if (!complete && !same) return;
			if (same && text && width >= base) {
				// A complete pipe-free line cannot continue a multi-column table by default.
				if (complete && leaf.align.length > 1 && !this.#options.allowSingleCellRows && !text.includes('|')) {
					this.#closeLeaf();
					return this.#begin(raw, true);
				}

				this.#start(new TableRow(this.#renderer, this.#options, leaf.align), text);
				return;
			}
			this.#closeLeaf();
		}
		if (complete && same && leaf?.type === T.PARAGRAPH && this.#tryTable(text)) return;

		const indented = this.#options.indentedCodeBlocks && width >= base + 4;
		const code = indented && (!leaf?.inline || tag);
		const marker = !code && fence.exec(text);
		const title = !code && heading.exec(text);
		const hr = !code && rule.test(text);

		let list = !code && !hr && listMarker.exec(text);
		if (list && !tag && leaf?.type === T.PARAGRAPH && (list[0] === text || list[2] && +list[2] !== 1)) list = null;

		const isFence = marker && !(marker[1][0] === '`' && marker[2].includes('`'));
		// A backtick later in the info string can invalidate an opening fence.
		if (!complete && (isFence || (list && fence.test(text.slice(list[0].length))))) return;

		if (text && !code && depth <= this.#quotes && leaf?.inline && (indented || (!isFence && !title && !hr && !list))) {
			return this.#inline(text);
		}

		this.#closeLeaf(true);
		if (!same) {
			while (this.#quotes > depth) this.#popTo(this.#blocks.length - 1);
			// A new quote can be a child of an indented list item.
			while (this.#quotes < depth && this.#blocks.at(-1)?.delimiter && quoteIndent < this.#blocks.at(-1).indent) {
				this.#popTo(this.#blocks.length - 1);
			}
			while (this.#quotes < depth) {
				this.#renderer.beginToken(T.BLOCKQUOTE);
				this.#blocks.push(createContainer(T.BLOCKQUOTE));
				this.#quotes++;
			}
		}
		if (!text) return;

		let level = this.#blocks.length;
		while (level > 1 && width < this.#blocks[level-1].indent) level--;
		if (list) return this.#listItem(level, width, text, list);
		this.#popTo(level);

		const indent = this.#blocks.at(-1)?.indent ?? 0;
		if (code) {
			this.#renderer.beginToken(T.CODE_BLOCK);
			this.#leaf = createCodeLeaf(T.CODE_BLOCK);
			this.#codeLine(this.#leaf, unindent(line, indent + 4));
		} else if (isFence) {
			this.#openFence(marker, width - indent);
		} else if (title) {
			this.#inline(text.slice(title[0].length), T.HEADING_1 + title[1].length - 1);
		} else if (hr) {
			this.#renderer.beginToken(T.RULE);
			this.#renderer.commitToken(T.RULE);
		} else {
			this.#inline(text, T.PARAGRAPH);
			if (independent && text === raw) this.#leaf.origin = this.#line.start;
		}
	}

	/**
	 * @param {string} text
	 * @param {number} [type] Omit to continue the open paragraph or item.
	 */
	#inline(text, type) {
		if (type) {
			if (type !== T.LIST_ITEM) this.#renderer.beginToken(type);
			const inline = new Inline(this.#renderer, this.#options, type);
			inline.blocks = this.#blocks;
			this.#leaf = createLeaf(type, inline);
		} else {
			const { inline } = this.#leaf;
			inline.write('\n');
			inline.lineStart = inline.source.length;
		}
		this.#start(this.#leaf.inline, text);
	}

	/**
	 * @param {string} text
	 * @returns {boolean}
	 */
	#tryTable(text) {
		const inline = this.#leaf.inline;
		const align = alignment(text);
		if (!align) return false;

		const { lineStart, container } = inline;
		const header = inline.source.slice(lineStart);
		if (!header.includes('|') || inline.paragraphUnwrapped) return false;
		if (!container || container.start >= lineStart) inline.end();
		if (headerWidth(inline, lineStart) !== align.length) return false;

		// Only the last paragraph line becomes the table header.
		this.#splitParagraph(inline, lineStart);
		this.#renderer.beginToken(T.TABLE);
		this.#leaf = createLeaf(T.TABLE, undefined, align);

		const row = new TableRow(this.#renderer, this.#options, align);
		row.write(header);
		row.end(true);
		return true;
	}

	// Replay only the unfinished paragraph before the new block.
	#splitParagraph(inline, start) {
		inline.end();
		this.#renderer.discardToken(T.PARAGRAPH);
		if (start) {
			this.#inline(inline.source.slice(0, start).replace(/\n$/, ''), T.PARAGRAPH);
			this.#closeLeaf(true);
			this.#line.sink = undefined;
		}
	}

	/** @param {boolean} [interrupt] Keep HTML ancestors across a block break. */
	#closeLeaf(interrupt = false) {
		const leaf = this.#leaf;
		if (!leaf) return;

		const { inline } = leaf;
		const frames = inline?.end(interrupt && !!inline.container);
		const unwrap = leaf.type === T.PARAGRAPH &&
			(frames?.length || inline.hasBlockTag || this.#options.noParagraphTags.has(this.#blocks.at(-1)?.name));
		if (unwrap && !inline.paragraphUnwrapped) this.#renderer.discardToken(T.PARAGRAPH, frames?.length ?? 0);

		// Keep open HTML elements on the block stack across paragraph boundaries.
		for (const { type, name } of frames ?? []) {
			this.#blocks.push(createContainer(type, this.#blocks.at(-1)?.indent, name));
		}

		this.#flushCode();
		if (leaf.lines === 1 && leaf.empty) this.#renderer.attr('empty-line', '');
		// A list item or promoted HTML element stays open for its child blocks.
		if (!unwrap && !frames?.length && leaf.type !== T.LIST_ITEM) this.#renderer.commitToken(leaf.type);
		this.#leaf = undefined;
	}

	/**
	 * @param {number} keep
	 * @returns {void}
	 */
	#popTo(keep) {
		while (this.#blocks.length > keep) {
			const { type, delimiter } = this.#blocks.pop();
			if (delimiter) this.#renderer.commitToken(T.LIST_ITEM);
			if (type === T.BLOCKQUOTE) this.#quotes--;
			this.#renderer.commitToken(type);
		}
	}

	/**
	 * @param {number} level
	 * @param {number} width
	 * @param {string} text
	 * @param {RegExpExecArray} match
	 * @returns {void}
	 */
	#listItem(level, width, text, match) {
		const [, marker, number] = match;
		const type = number ? T.LIST_ORDERED : T.LIST_UNORDERED;
		const delimiter = marker.at(-1);
		const same = this.#blocks[level]?.delimiter === delimiter;

		this.#popTo(level + Number(same));
		if (same) this.#renderer.commitToken(T.LIST_ITEM);
		else {
			this.#renderer.beginToken(type);
			if (number && +number !== 1) this.#renderer.attr(T.START, String(+number));
			this.#blocks.push(createContainer(type, 0, undefined, delimiter));
		}
		this.#blocks[level].indent = width + Math.max(match[0].length, marker.length + 1);

		const content = text.slice(match[0].length);
		const task = /^\[([ xX])\](?=\s|$)/.exec(content);
		this.#itemBody(task ? content.slice(task[0].length) : content, task ? task[1] !== ' ' : undefined);
	}

	/**
	 * @param {string} content
	 * @param {boolean} [checked]
	 */
	#itemBody(content, checked) {
		this.#renderer.beginToken(T.LIST_ITEM);
		if (checked !== undefined) {
			this.#renderer.beginToken(T.CHECKBOX);
			if (checked) this.#renderer.attr(T.CHECKED, '');
			this.#renderer.commitToken(T.CHECKBOX);
		}

		const block = fence.exec(content);
		if (block) this.#openFence(block, 0);
		else this.#inline(content, T.LIST_ITEM);
		if (checked !== undefined) this.#leaf.checked = checked;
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
		this.#leaf = createCodeLeaf(T.CODE_FENCE, marker, indent);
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
