import * as MathState from './math-state.js';
import {Source} from './source.js';
import * as T from './tokens.js';
import {createInlineFrame, createPending, destination, flanking, punctuation, readTag} from './syntax.js';

/**
 * A node kept open on the inline stack, plus its per-type state.
 * @typedef {object} InlineFrame
 * @property {number} type
 * @property {number} start
 * @property {number} width
 * @property {string} [mark] Emphasis delimiter.
 * @property {string} [end] Closing math delimiter.
 * @property {string} [marker] Opening math delimiter.
 * @property {string} [name] HTML element name.
 * @property {boolean} [raw] Whether the element holds raw text.
 * @property {boolean} [leadingSpace] Code span whose content is trimmed.
 * @property {number} mathState
 * @property {boolean} [afterLabel] Link label closed, waiting for '('.
 * @property {number} [url] Offset where a link destination starts.
 * @property {number} [depth] Literal bracket depth in a label, then parenthesis depth in a destination.
 * @property {boolean} [escape]
 * @property {string} [quote]
 * @property {boolean} [hasBlockTag]
 */

/**
 * A delimiter run waiting for the next character to decide its meaning.
 * @typedef {object} Pending
 * @property {string} kind
 * @property {number} start
 * @property {boolean} [first]
 * @property {boolean} [literal]
 * @property {number} [space]
 * @property {string} [quote]
 * @property {boolean} [escape]
 */


/**
 * @param {string | undefined} c
 * @returns {boolean}
 */
const isBreak = c => !c || /[\s，。！？；：、（）“”‘’《》【】]/.test(c);
/**
 * @param {string | undefined} c
 * @returns {boolean}
 */
const isPriceBoundary = c => !c || !/[a-zA-Z0-9]/.test(c);
/**
 * @param {number} type
 * @returns {boolean}
 */
const isLink = type => type === T.LINK || type === T.IMAGE;
// Limit speculative nesting and the distance spent replaying failed openers.
/** @type {number} */
const MAX_NESTING = 32;

// Output boundary, independent of the source position (#atStart).
const BOUNDARY_INLINE = 0, BOUNDARY_BLOCK = 1, BOUNDARY_SOFT_BREAK = 2;

// Skip only ordinary runs. Leave trailing whitespace to the break/cell logic.
const plain = /(?![ \t])(?:[^\n\x60*_~\\!$\[\]<|#"“”h]|h(?!t|$))+/y;

// Only skip a whole, plain bracket pair. Require a real character after ']':
// at a chunk boundary the next write could still start with '('.
const notLink = /!?\[(?:[^\n\x60*_~\\!$\[\]<|#"“”h]|h(?!t)){0,48}\](?=[^(])/y;

// Only the first unescaped dollar can close inline math. Leave escapes to #math.
const dollarEnd = /[^\\$\n]{1,48}\$/y;

/**
 * @param {string} chunk
 * @param {number} offset
 */
const failedDollarEnd = (chunk, offset) => {
	dollarEnd.lastIndex = offset;
	if (!dollarEnd.test(chunk)) return 0;
	const end = dollarEnd.lastIndex;
	if (/\s/.test(chunk[end - 2])) return end;
	return isPriceBoundary(chunk[end]) ? 0 : end + 1;
};

// One logical inline region: a paragraph, a heading, or a single table row.
// Positions refer to this region after stripping container prefixes. Only open
// candidates can be rewound. Closing a block releases all its inline state.
/**
 * Incremental inline parser for one logical region.
 */
export class Inline {
	/** @type {Renderer} */
	#renderer;
	/** @type {ParserOptions} */
	#options;
	/** @type {number} */
	#parent;
	/** @type {(() => boolean) | undefined} */
	#pipe;
	#source = new Source();
	/** @type {number} */
	#cursor = 0;
	/** @type {InlineFrame[]} */
	#stack = [];
	/** @type {Pending | undefined} */
	#pending;
	/** @type {string} */
	#text = '';
	/** @type {string} */
	#spaces = '';
	/** @type {boolean} */
	#atStart = true;
	#output = BOUNDARY_INLINE;
	/** @type {Map<number, number>} */
	#failed;
	/** @type {number} */
	#replayed = 0;
	/** @type {number} */
	#literalUntil = 0;
	/** @type {number[]} */
	#pipes = [];
	lineStart = 0;
	/** @type {number | undefined} Offset of a closing tag owned by the block parser. */
	closing;
	/** @type {{name?: string}[] | undefined} */
	blocks;
	// Propagate only committed descendants; rollback drops the frame's flag.
	hasBlockTag = false;
	paragraphUnwrapped = false;

	/**
	 * @param {Renderer} renderer
	 * @param {ParserOptions} options
	 * @param {number} parent Enclosing block token type.
	 * @param {(() => boolean) | undefined} [pipe] Table cell boundary callback.
	 * @returns {void}
	 */
	constructor(renderer, options, parent, pipe) {
		this.#renderer = renderer;
		this.#options = options;
		this.#parent = parent;
		this.#pipe = pipe;
	}

	/**
	 * @returns {boolean}
	 */
	get multiline() {
		return this.#stack.some(f => f.type === T.EQUATION_BLOCK || f.raw);
	}
	get container() {
		const first = this.#stack[0];
		if (first?.name && !this.multiline && this.blocks?.length + this.#stack.length <= MAX_NESTING) return first;
	}
	get #htmlPath() { return this.#stack.every(f => f.name && !f.raw); }
	hasElement(name) { return this.#stack.some(f => f.name === name); }

	/**
	 * @returns {number[]}
	 */
	get pipes() { return this.#pipes; }
	get #top() { return this.#stack.length ? this.#stack[this.#stack.length - 1] : undefined; }
	/**
	 * @returns {Source}
	 */
	get source() { return this.#source; }

	// Abandon open predictions without resolving them at EOF.
	discard() {
		while (this.#stack.length) this.#renderer.discardToken(this.#stack.pop().type);
	}

	/**
	 * @param {string} text
	 * @returns {void}
	 */
	write(text) {
		const start = this.#source.length;
		this.#source.append(text);
		this.#parse(text, start);
	}

	/**
	 * @returns {void}
	 */
	flush() {
		if (!this.#text) return;
		this.#boundary(false);
		this.#renderer.append(this.#text, this.#top?.type ?? this.#parent);
		this.#text = '';
	}

	/**
	 * @param {boolean} [keepHtml]
	 */
	end(keepHtml = false) {
		while (this.closing == null) {
			this.#parse();
			if (this.#pending) this.#resolve('', this.#source.length);
			if (this.#cursor < this.#source.length) continue;

			const top = this.#top;
			if (!top || keepHtml && this.#htmlPath) break;
			if (top.type === T.RAW_URL) this.#endUrl(this.#cursor);
			else if (top.type === T.HTML_ELEMENT && !this.#pipe) this.#close();
			else if (top.mathState === MathState.INLINE_END) this.#close();
			else this.#rollback();
		}

		this.#spaces = '';
		this.flush();
		return this.#stack;
	}

	/**
	 * @param {string} chunk
	 * @param {number} [start]
	 * @returns {void}
	 */
	#parse(chunk, start = this.#source.length) {
		while (this.closing == null && this.#cursor < this.#source.length) {
			const i = this.#cursor;
			if (i >= start && !this.#pending && !this.#stack.length && i + 4 < this.#source.length) {
				plain.lastIndex = i - start;
				if (plain.test(chunk)) {
					let end = plain.lastIndex;
					while (chunk[end-1] === ' ' || chunk[end-1] === '\t') end--;
					this.#text += this.#spaces + chunk.slice(i - start, end);
					this.#spaces = chunk.slice(end, plain.lastIndex);
					this.#atStart = false;
					this.#cursor = start + plain.lastIndex;
					continue;
				}
			}

			this.#cursor++;
			// Reading directly from the appended chunk avoids flattening the
			// entire accumulated string on every write of a single character.
			this.#step(i < start ? this.#source.char(i) : chunk[i - start], i, chunk, start);
			if (this.#cursor === i) throw new Error(`Inline parser stalled at ${i}`);
		}
	}

	/**
	 * @param {number} type
	 * @param {number} start
	 * @param {number} width
	 * @param {Partial<InlineFrame>} [state]
	 * @param {string} [marker]
	 * @returns {void}
	 */
	#open(type, start, width, state, marker) {
		this.flush();
		const block = type === T.HTML_ELEMENT && this.#options.blockTags.has(marker);
		this.#boundary(block);
		// A leading block opener cannot be lost to an enclosing inline rollback.
		// Drop the provisional paragraph before mounting the element, not at EOF.
		if (block && start === 0 && this.#parent === T.PARAGRAPH && !this.paragraphUnwrapped) {
			this.#renderer.discardToken(T.PARAGRAPH, 0);
			this.paragraphUnwrapped = true;
		}
		this.#renderer.beginToken(type, marker);
		this.#stack.push(createInlineFrame(type, start, width, state));
	}

	/**
	 * @returns {void}
	 */
	#close() {
		this.flush();
		const frame = this.#stack.pop();
		const block = this.#options.blockTags.has(frame.name);
		if (block || frame.hasBlockTag) (this.#top ?? this).hasBlockTag = true;
		this.#boundary(block);
		this.#renderer.commitToken(frame.type);
	}

	/**
	 * @returns {void}
	 */
	#rollback() {
		const frame = this.#stack.pop();
		this.#renderer.discardToken(frame.type);
		// Replay the body, but treat the failed opener as literal text.
		const resume = frame.start + frame.width;
		this.#chargeReplay(frame.start, frame.width, this.#cursor);
		this.#resumeBody(resume);
		this.#text = this.#literal(frame.start, resume);
	}

	// Both literal fallback and delimiter reordering replay from just after an opener.
	#resumeBody(cursor) {
		this.#cursor = cursor;
		this.#text = '';
		this.#spaces = '';
		this.#pending = undefined;

		// #open already resolved the preceding boundary. Any pending break
		// belongs to the discarded body and will be parsed again on replay.
		this.#output = BOUNDARY_INLINE;
		this.#atStart = false;
	}

	#chargeReplay(start, width, end) {
		// Only an enclosing frame can replay this opener. Even top-level
		// failures must count toward the budget for inputs like '[a]('.repeat(n).
		if (this.#top) (this.#failed ??= new Map()).set(start, width);
		this.#replayed += end - (start + width);
		if (this.#replayed > 1024 + 8 * end) this.#literalUntil = Math.max(this.#literalUntil, end);
	}

	/**
	 * @param {number} start
	 * @param {number} end
	 * @returns {string}
	 */
	#literal(start, end) {
		// A failed nested label still owns its matching ']' on every replay.
		const parent = this.#top;
		if (parent && isLink(parent.type) && (this.#source.char(start) === '[' || this.#source.slice(start, end) === '![')) {
			parent.depth++;
		}
		// An unmatched LaTeX opener is an ordinary Markdown escape.
		return this.#source.slice(start + Number(this.#source.char(start) === '\\'), end);
	}

	/**
	 * @param {string} c
	 * @param {number} i
	 * @param {string} chunk
	 * @param {number} start
	 * @returns {void}
	 */
	#step(c, i, chunk, start) {
		if (this.#pending && this.#resolve(c, i, chunk, start)) return;
		let top = this.#top;
		// The character after a closing '$' or bare URL belongs to the
		// parent (for example the ']' in [$x$](url)).
		if (top?.mathState === MathState.INLINE_END) {
			if (!isPriceBoundary(c)) { this.#rollback(); return; }
			this.#close();
			top = this.#top;
		}
		if (top?.type === T.RAW_URL && !/[a-zA-Z0-9%/!@#$&*()_+~=,.?';:-]/.test(c)) {
			this.#endUrl(i);
			top = this.#top;
		}

		if (top) {
			switch (top.type) {
				case T.CODE_INLINE:
					if (c === '`') this.#pending = createPending('`', i);
					else if (!top.leadingSpace) this.#text += c === '\n' ? ' ' : c;
					return;
				case T.EQUATION_BLOCK:
				case T.EQUATION_INLINE:
					if (this.#math(top, c, i)) return;
					break;
				case T.LINK:
				case T.IMAGE:
					if (this.#link(top, c, i)) return;
					break;
				case T.RAW_URL:
					this.#text += c;
					return;
				case T.HTML_ELEMENT:
					if (top.raw && c !== '<') {
						this.#text += c;
						return;
					}
					break;
			}
		}

		// Whitespace belongs to syntax, not the output buffer. Keep it until
		// the next character distinguishes a hard break, cell edge or text.
		if (c === ' ' || c === '\t') {
			if (!(this.#pipe && this.#atStart)) this.#spaces += c;
			return;
		}
		if (c === '\n') {
			this.#break(this.#spaces.endsWith('  '));
			return;
		}

		// An ATX closing run is optional and only disappears at the end.
		if (c === '#' && (this.#atStart || this.#spaces) && !top &&
			this.#parent >= T.HEADING_1 && this.#parent <= T.HEADING_6) {
			this.#pending = createPending('#', i);
			return;
		}

		if (c === '|' && (!top || top.start < this.lineStart && this.#htmlPath)) {
			this.#pipes.push(i);
			if (this.#pipe) {
				this.#spaces = '';
				this.flush();
				this.#atStart = true;
				if (!this.#pipe()) this.#cursor = this.#source.length;
				return;
			}
		}

		this.#text += this.#spaces;
		this.#spaces = '';
		const first = this.#atStart;
		this.#atStart = false;

		const failed = this.#failed?.get(i);
		if (failed) {
			this.#cursor = i + failed;
			this.#text += this.#literal(i, this.#cursor);
			return;
		}
		if (i < this.#literalUntil || this.#stack.length >= MAX_NESTING) {
			if (c === '\\') this.#pending = createPending(c, i, false, true);
			else this.#text += c;
			return;
		}

		switch (c) {
			case '`': case '*': case '_': case '~': case '\\':
				this.#pending = createPending(c, i);
				return;
			case '$':
				if (first || isBreak(this.#source.char(i-1)) || /[(*|\[]/.test(this.#source.char(i-1))) {
					this.#pending = createPending(c, i, first);
					return;
				}
				break;
			case '!': case '[':
				// 链接和图像剪枝，跳过不可能产生链接的文本，避免撤销
				if (i >= start && i + 2 < this.#source.length) {
					notLink.lastIndex = i - start;
					if (notLink.test(chunk)) {
						// Consume both brackets, leaving any enclosing label's depth intact.
						this.#text += chunk.slice(i - start, notLink.lastIndex);
						this.#cursor = start + notLink.lastIndex;
						// Match the budget of a split write failing on the character after ']'.
						this.#chargeReplay(i, c === '!' ? 2 : 1, this.#cursor + 1);
						return;
					}
				}

				if (c === '!') this.#pending = createPending(c, i);
				else this.#open(T.LINK, i, 1);
				return;
			case '<':
				this.#pending = createPending(c, i);
				return;
			case 'h':
				if ((first || isBreak(this.#source.char(i-1))) && !this.#stack.some(f => isLink(f.type))) {
					this.#pending = createPending(c, i);
					return;
				}
				break;
			case '"': case '“': case '”':
				if (this.#options.quotedText) {
					if (this.#top?.quote === c) {
						this.#text += c;
						this.#close();
						return;
					}
					if (c !== '”') this.#open(T.QUOTE, i, 1, { quote: c === '“' ? '”' : c });
				}
		}
		this.#text += c;
	}

	// Wait for the next resolved token: a tag can span multiple writes.
	#boundary(block) {
		if (this.#output === BOUNDARY_SOFT_BREAK && !block) {
			this.#renderer.beginToken(T.LINE_BREAK);
			this.#renderer.commitToken(T.LINE_BREAK);
		}
		this.#output = block ? BOUNDARY_BLOCK : BOUNDARY_INLINE;
	}

	/**
	 * @param {boolean} hard
	 * @returns {void}
	 */
	#break(hard) {
		this.#spaces = '';
		if (hard || this.#options.preserveLineBreaks) {
			this.flush();
			if (hard || this.#output !== BOUNDARY_BLOCK) this.#output = BOUNDARY_SOFT_BREAK;
			if (hard) this.#boundary(false);
		} else this.#text += ' ';
		this.#atStart = true;
	}

	// A pending prefix owns the next character only if it returns true.
	// Otherwise dispatch that character in the newly resolved context.
	/**
	 * @param {string | undefined} c
	 * @param {number} i
	 * @param {string} [chunk]
	 * @param {number} [chunkStart]
	 * @returns {boolean}
	 */
	#resolve(c, i, chunk, chunkStart) {
		const p = this.#pending;
		const { kind, start } = p;
		this.#pending = undefined;

		switch (kind) {
			case '#':
				if (!c) return true;
				if (c === '#' && !p.space || c === ' ' || c === '\t') {
					if (c !== '#') p.space ??= i;
					this.#pending = p;
					return true;
				}
				this.#text += this.#spaces + this.#source.slice(start, p.space ?? i);
				this.#spaces = p.space ? this.#source.slice(p.space, i) : '';
				this.#atStart = false;
				return false;
			case '\\':
				if (c === '\n') this.#break(true);
				else if (!p.literal && (c === '(' || c === '[')) this.#openMath('\\' + c, start);
				else if (punctuation.test(c)) this.#text += c;
				else { this.#text += '\\'; return false; }
				return true;
			case '!':
				if (c === '[') { this.#open(T.IMAGE, start, 2); return true; }
				this.#text += '!';
				return false;
			case '$':
				if (c === '$' && (p.first || this.#options.allowInlineBlockEquations)) {
					this.#openMath('$$', start);
					return true;
				}
				if (!c || /[\s$]/.test(c)) { this.#text += '$'; return false; }

				// 公式剪枝，避免无效预测
				const end = i >= chunkStart && i + 1 < this.#source.length && failedDollarEnd(chunk, i - chunkStart);
				if (end) {
					// Preserve the soft-break boundary that #open would have resolved.
					this.flush();
					this.#boundary(false);

					// Match rollback's budget, but parse the body as Markdown just once.
					this.#chargeReplay(start, 1, chunkStart + end);
					this.#text += '$';
				} else {
					this.#openMath('$', start);
				}
				return false;
			case 'h': {
				const prefix = this.#source.slice(start, i) + c;
				if (prefix === 'http://' || prefix === 'https://') {
					this.#open(T.RAW_URL, start, prefix.length);
					this.#text = prefix;
				} else if (c && ('http://'.startsWith(prefix) || 'https://'.startsWith(prefix))) {
					this.#pending = p;
				} else {
					this.#text += this.#source.slice(start, i);
					return false;
				}
				return true;
			}
			case '<': return this.#tag(p, c, i);
			default:
				if (kind === c) { this.#pending = p; return true; }
				if (kind === '`') this.#ticks(start, i, c);
				else this.#emphasis(kind, start, i, c);
				return this.#cursor < i;
		}
	}

	/**
	 * @param {number} start
	 * @param {number} i
	 * @param {string | undefined} next
	 * @returns {void}
	 */
	#ticks(start, i, next) {
		const width = i - start;
		const top = this.#top;
		if (top?.type !== T.CODE_INLINE) {
			if (!next) this.#text += this.#source.slice(start, i);
			else this.#open(T.CODE_INLINE, start, width, { leadingSpace: next === ' ' || next === '\n' });
		} else if (width === top.width) {
			// Only a leading space makes the span depend on its final character.
			if (top.leadingSpace) {
				const value = this.#source.slice(top.start + width, start).replaceAll('\n', ' ');
				this.#text = value.endsWith(' ') && /[^ ]/.test(value) ? value.slice(1, -1) : value;
			}
			this.#close();
		} else if (!top.leadingSpace) this.#text += this.#source.slice(start, i);
	}

	/**
	 * @param {string} mark
	 * @param {number} start
	 * @param {number} i
	 * @param {string | undefined} next
	 * @returns {void}
	 */
	#emphasis(mark, start, i, next) {
		const { open, close } = flanking(mark, this.#source.char(start-1) ?? '', next);
		let left = i - start;
		while (close && left) {
			const top = this.#top;
			const parent = this.#stack.length > 1 ? this.#stack[this.#stack.length - 2] : undefined;
			if (top?.mark && top.mark !== mark && parent?.mark === mark && parent.width <= left) {
				// *foo _bar* baz_: the first closer wins; replay the inner '_'.
				this.#rollback();
				return;
			}
			if (!open && left === 1 && top?.mark === mark && top.width === 2 &&
				parent?.mark === mark && parent.width === 1 && parent.start + 1 === top.start) {
				// ***foo* bar**: the first closer determines which delimiter
				// is inside. Swap the two open nodes and replay their content.
				this.#resumeBody(parent.start + 3);
				this.#renderer.discardToken(this.#stack.pop().type);
				this.#renderer.discardToken(this.#stack.pop().type);
				this.#open(T.STRONG, parent.start, 2, { mark });
				this.#open(T.EMPHASIS, parent.start + 2, 1, { mark });
				return;
			}
			if (top?.mark !== mark || top.width > left) break;
			if (open && top.width === 1 && left === 2) break;
			this.#close();
			left -= top.width;
		}

		if (!left) return;
		if (!open || this.#stack.length >= MAX_NESTING || (mark === '~' && left !== 2)) {
			this.#text += mark.repeat(left);
			return;
		}

		// Limit a run to one outer and one inner delimiter. The rest is
		// literal, so a line of thousands of '*' cannot create a deep tree.
		if (left > 3) { this.#text += mark.repeat(left - 3); left = 3; }
		if (left === 3) {
			this.#open(T.EMPHASIS, i-3, 1, { mark });
			left = 2;
		}
		const type = mark === '~' ? T.STRIKE : left === 2 ? T.STRONG : T.EMPHASIS;
		this.#open(type, i-left, left, { mark });
	}

	/**
	 * @param {string} marker
	 * @param {number} start
	 * @returns {void}
	 */
	#openMath(marker, start) {
		const block = marker === '$$' || marker === '\\[';
		this.#open(block ? T.EQUATION_BLOCK : T.EQUATION_INLINE, start, marker.length,
			{ marker, end: block ? ']' : ')' }, marker);
	}

	/**
	 * @param {InlineFrame} frame
	 * @param {string} c
	 * @param {number} i
	 * @returns {boolean}
	 */
	#math(frame, c, i) {
		if (frame.type === T.EQUATION_INLINE && c === '\n') {
			this.#rollback();
			if (this.#cursor !== i) return true;
			this.#cursor++;
			return false;
		}

		if (frame.mathState === MathState.ESCAPE) {
			frame.mathState = MathState.TEXT;
			if (frame.marker[0] === '\\' && c === frame.end) this.#close();
			else this.#text += '\\' + c;
			return true;
		}
		if (frame.mathState === MathState.BLOCK_DOLLAR) {
			frame.mathState = MathState.TEXT;
			if (c === '$') { this.#close(); return true; }
			this.#text += '$';
		}

		if (c === '\\') frame.mathState = MathState.ESCAPE;
		else if (c === '$' && frame.marker === '$$') frame.mathState = MathState.BLOCK_DOLLAR;
		else if (c === '$' && frame.marker === '$') {
			if (/\s/.test(this.#source.char(i-1))) this.#rollback();
			else frame.mathState = MathState.INLINE_END;
		} else this.#text += c;
		return true;
	}

	/**
	 * @param {InlineFrame} frame
	 * @param {string} c
	 * @param {number} i
	 * @returns {boolean}
	 */
	#link(frame, c, i) {
		if (frame.afterLabel) {
			if (c !== '(') this.#rollback();
			else {
				frame.afterLabel = false;
				frame.url = i+1;
				frame.depth = 0;
			}
			return true;
		}

		if (!frame.url) {
			if (c !== ']') return false;
			if (frame.depth) { frame.depth--; return false; }
			this.#text += this.#spaces;
			this.#spaces = '';
			// A line-leading ']' bypasses the ordinary character path.
			this.#atStart = false;
			frame.afterLabel = true;
			return true;
		}

		if (c === '\n') this.#rollback();
		else if (frame.escape) frame.escape = false;
		else if (c === '\\') frame.escape = true;
		else if (frame.quote) {
			if (c === frame.quote) frame.quote = undefined;
		} else if (c === '<' && i === frame.url) frame.quote = '>';
		else if ((c === '"' || c === "'") && /\s/.test(this.#source.char(i-1))) frame.quote = c;
		else if (c === '(') frame.depth++;
		else if (c === ')' && frame.depth-- === 0) {
			const dest = destination(this.#source.slice(frame.url, i));
			if (!dest) this.#rollback();
			else {
				this.flush();
				if (dest.title != null) this.#renderer.attr('title', dest.title);
				this.#renderer.attr(frame.type === T.LINK ? T.HREF : T.SRC, dest.path);
				this.#close();
			}
		}
		return true;
	}

	/**
	 * @param {number} end
	 */
	#endUrl(end) {
		const { start } = this.#top;
		this.#renderer.attr(T.HREF, this.#source.slice(start, end));
		this.#close();
	}

	/**
	 * @param {Pending} p
	 * @param {string} c
	 * @param {number} i
	 * @returns {boolean}
	 */
	#tag(p, c, i) {
		const top = this.#top;
		if (c === '>' && !p.quote) {
			const source = this.#source.slice(p.start, i+1);
			const tag = readTag(source, this.#options.allowedTags, this.#options.voidTags);
			if (tag?.close) {
				const index = this.#stack.findLastIndex(f => f.name === tag.name);
				if (index >= 0 && (!top.raw || top.name === tag.name)) {
					while (this.#stack.length > index) this.#close();
					return true;
				}

				if (!top?.raw && this.blocks?.some(f => f.name === tag.name)) {
					while (this.#stack.length) this.#close();
					this.closing = p.start;
					return true;
				}
			} else if (tag && !top?.raw) {
				const { name } = tag;
				const raw = this.#options.rawText.has(name);
				this.#open(T.HTML_ELEMENT, p.start, source.length, { name, raw }, name);
				for (const [key, value] of tag.attrs) this.#renderer.attr(key, value);
				if (tag.empty) this.#close();
				return true;
			} else if (!top?.raw && /^<https?:\/\/[^\s<>]+>$/i.test(source)) {
				this.#open(T.LINK, p.start, 1);
				this.#text = source.slice(1, -1);
				this.#renderer.attr(T.HREF, this.#text);
				this.#close();
				return true;
			}
		} else if (c && c !== '\n' && (c !== '<' || p.quote) && (i !== p.start+1 || /[a-z/]/i.test(c))) {
			if (p.escape) p.escape = false;
			else if (p.quote) {
				if (c === p.quote) p.quote = undefined;
				else if (c === '\\') p.escape = true;
			} else if (c === '"' || c === "'") p.quote = c;
			this.#pending = p;
			return true;
		}
		// Invalid tags are ordinary Markdown, including pipes and escapes.
		this.#text += '<';
		if (i === p.start+1) return false;
		this.#cursor = p.start+1;
		return true;
	}
}
