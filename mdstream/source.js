// Indexing or slicing a concatenated string can flatten its entire prefix.
// Bound that cost to one page, keeping absolute UTF-16 offsets for replay.
const PAGE = 512;

export class Source {
	// Most paragraphs and table rows fit in a single page.
	#first = '';
	#pages;
	length = 0;

	/** @param {string} text */
	append(text) {
		if (this.length + text.length <= PAGE) {
			this.#first += text;
			this.length += text.length;
			return;
		}

		if (!this.#pages) {
			this.#pages = this.length ? [this.#first] : [];
			this.#first = '';
		}

		let i = 0;
		const used = this.length % PAGE;
		if (used) {
			i = PAGE - used;
			this.#pages[this.#pages.length - 1] += text.slice(0, i);
		}
		for (; i < text.length; i += PAGE) this.#pages.push(text.slice(i, i + PAGE));
		this.length += text.length;
	}

	/** @param {number} index */
	char(index) {
		if (!this.#pages) return this.#first[index];
		return this.#pages[Math.floor(index / PAGE)]?.[index % PAGE];
	}

	/**
	 * @param {number} start
	 * @param {number} [end]
	 */
	slice(start, end = this.length) {
		if (!this.#pages) return this.#first.slice(start, end);
		if (start >= end) return '';

		const first = Math.floor(start / PAGE);
		const last = Math.floor((end - 1) / PAGE);
		if (first === last) return this.#pages[first].slice(start % PAGE, end - first * PAGE);

		const parts = this.#pages.slice(first, last + 1);
		parts[0] = parts[0].slice(start % PAGE);
		parts[last - first] = parts[last - first].slice(0, end - last * PAGE);
		return parts.join('');
	}
}
