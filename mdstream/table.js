import * as T from './tokens.js';
import {Inline} from './inline.js';

/**
 * The separator is the only line in a table without inline syntax.
 * @param {string} line
 * @returns {Array<'' | 'left' | 'center' | 'right'> | undefined}
 */
export function alignment(line) {
	const cells = line.trim().split('|');
	if (cells.length < 2) return;
	if (!cells[0]) cells.shift();
	if (!cells.at(-1)) cells.pop();

	const align = [];
	for (const cell of cells) {
		const s = cell.trim();
		if (!/^:?-+:?$/.test(s)) return;
		const left = s.startsWith(':');
		align.push(s.endsWith(':') ? (left ? 'center' : 'right') : (left ? 'left' : ''));
	}
	if (align.length) return align;
}

/**
 * The first line was rendered as a paragraph. Only replace it if the number
 * of *top-level* separators agrees with the next line.
 * @param {import('./inline.js').Inline} inline
 * @param {number} start
 * @returns {number}
 */
export function headerWidth(inline, start) {
	const pipes = inline.pipes.filter(position => position >= start);
	if (!pipes.length) return 0;
	return pipes.length + 1 - (pipes[0] === start) - (pipes.at(-1) === start + inline.source.slice(start).trimEnd().length - 1);
}

/**
 * One table row, parsed cell by cell through a nested inline parser.
 */
export class TableRow {
	/** @type {Renderer} */
	#out;
	/** @type {Array<'' | 'left' | 'center' | 'right'>} */
	#align;
	/** @type {number} */
	#column = 0;
	/** @type {import('./inline.js').Inline} */
	#inline;
	/** @type {boolean | null} */
	#leading;

	/**
	 * @param {Renderer} out
	 * @param {ParserOptions} options
	 * @param {Array<'' | 'left' | 'center' | 'right'>} align
	 * @returns {void}
	 */
	constructor(out, options, align) {
		this.#out = out;
		this.#align = align;
		out.beginToken(T.TABLE_ROW);
		this.#cell();
		this.#inline = new Inline(out, options, T.TABLE_CELL, () => this.#next());
	}

	/**
	 * @returns {void}
	 */
	#cell() {
		this.#out.beginToken(T.TABLE_CELL);
		const align = this.#align[this.#column];
		if (align) this.#out.attr(T.ALIGN, align);
	}

	/**
	 * @returns {boolean}
	 */
	#next() {
		this.#out.commitToken(T.TABLE_CELL);
		if (++this.#column === this.#align.length) return false;
		this.#cell();
		return true;
	}

	/**
	 * @param {string} text
	 * @returns {void}
	 */
	write(text) {
		if (this.#leading == null) {
			this.#leading = text.startsWith('|');
			if (this.#leading) text = text.slice(1);
		}
		if (this.#column < this.#align.length) this.#inline.write(text);
	}

	/**
	 * @returns {void}
	 */
	flush() { this.#inline.flush(); }

	discard() {
		this.#inline.discard();
		if (this.#column < this.#align.length) this.#out.discardToken(T.TABLE_CELL);
		this.#out.discardToken(T.TABLE_ROW);
	}

	/**
	 * @param {boolean} [allowPlain]
	 * @returns {boolean}
	 */
	end(allowPlain) {
		this.#inline.end();
		const keep = allowPlain || this.#leading || this.#inline.pipes.length > 0;
		if (keep) {
			while (this.#column < this.#align.length) this.#next();
			this.#out.commitToken(T.TABLE_ROW);
		} else {
			this.#out.commitToken(T.TABLE_CELL);
			this.#out.discardToken(T.TABLE_ROW);
		}
		return keep;
	}
}
