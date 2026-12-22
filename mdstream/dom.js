import * as T from '@roj234/mdstream';

/**
 * @param {HTMLElement} root
 * @return {import("@roj234/mdstream").Renderer}
 */
export function createDomRenderer(root) {
	/**
	 * @type {HTMLElement[]}
	 */
	const nodes = [root];
	let alt;

	return {
		beginToken(type, marker) {
			// The image label is plain text. Give each nested candidate its own
			// buffer so an undo never creates or loads a detached DOM subtree.
			if (alt) { alt.push(''); return; }

			let parent = nodes.at(-1);

			/** @type {HTMLElement} */
			let slot;

			switch (type) {
				case T.DOCUMENT: return;
				case T.BLOCKQUOTE:    slot = <blockquote />;break
				case T.PARAGRAPH:     slot = <p />         ;break
				case T.LINE_BREAK:    slot = <br />        ;break
				case T.RULE:          slot = <hr />        ;break

				case T.HEADING_1:     slot = <h1 />        ;break
				case T.HEADING_2:     slot = <h2 />        ;break
				case T.HEADING_3:     slot = <h3 />        ;break
				case T.HEADING_4:     slot = <h4 />        ;break
				case T.HEADING_5:     slot = <h5 />        ;break
				case T.HEADING_6:     slot = <h6 />        ;break

				case T.EMPHASIS:      slot = <em />        ;break
				case T.STRONG:        slot = <strong />    ;break
				case T.STRIKE:        slot = <s />         ;break
				case T.CODE_INLINE:   slot = <kbd />      ;break

				case T.RAW_URL:
				case T.LINK:          slot = <a target="_blank" rel="noopener noreferrer" />;break
				case T.IMAGE:
					alt = [''];
					slot = <img referrerPolicy="no-referrer" />;
					break

				case T.LIST_UNORDERED:slot = <ul />;break
				case T.LIST_ORDERED:  slot = <ol />;break
				case T.LIST_ITEM:     slot = <li /> ;break
				case T.CHECKBOX:      slot = <input type="checkbox" className={"checkbox"} />; break

				case T.CODE_BLOCK:
				case T.CODE_FENCE:
					slot = <code />;
					parent = parent.appendChild(<pre />);
				break

				case T.TABLE: slot = <table/>; break;
				case T.TABLE_ROW:
					switch (parent.children.length) {
						case 0: parent = parent.appendChild(<thead/>); break;
						case 1: parent = parent.appendChild(<tbody/>); break;
						default: parent = parent.children[1];
					}
					slot = <tr />
				break
				case T.TABLE_CELL:
					slot = document.createElement(parent.parentElement?.tagName === "THEAD" ? "th" : "td")
				break;

				case T.EQUATION_BLOCK:
				case T.EQUATION_INLINE:
					slot = <math />;
					slot._marker = marker;
				break;

				case T.HTML_ELEMENT:
					slot = document.createElement(marker);
				break;
				case T.QUOTE: slot = <q />;
			}

			nodes.push(parent.appendChild(slot));
		},

		discardToken(type, distance) {
			if (alt) {
				if (alt.length > 1) { alt.pop(); return; }
				alt = undefined;
			}

			if (distance !== undefined) {
				// Unwrap the paragraph without dropping its open HTML descendants.
				const [wrapper] = nodes.splice(-1 - distance, 1);
				while (wrapper.firstChild) wrapper.before(wrapper.firstChild);
				wrapper.remove();
				return;
			}

			const node = nodes.pop();
			const parent = node.parentElement;
			node.remove();
			// The section wrapper is created by this renderer, not the parser.
			if (type === T.TABLE_ROW && !parent.childElementCount) parent.remove();
		},

		commitToken(type) {
			if (alt) {
				if (alt.length > 1) {
					const text = alt.pop();
					alt[alt.length - 1] += text;
					return;
				}
				alt = undefined;
			}
			nodes.pop();
		},

		append(text, token) {
			if (alt) { alt[alt.length - 1] += text; return; }

			const node = nodes.at(-1);
			switch (token) {
				case T.EQUATION_BLOCK:
				case T.EQUATION_INLINE: {
					node._value = (node._value || "") + text;

					const marker = node._marker;
					const displayMode = token === T.EQUATION_BLOCK;
					const closing = marker === '\\(' ? '\\)' : marker === '\\[' ? '\\]' : marker;
					const text_ = node.textContent = marker + node._value + closing;

					return;
				}
				case T.CODE_FENCE: {
					// highlight or do other things
				}
			}

			const lastChild = node.lastChild;
			if (lastChild?.nodeType !== Node.TEXT_NODE) node.appendChild(new Text(text));
			else lastChild.appendData(text);
		},

		attr(name, value) {
			// simple filter
			if (/^on|empty-line/i.test(name) || alt?.length > 1) return;

			if (alt && name === T.SRC) {
				this.attr('alt', alt[0]);
				if (!nodes.at(-1).hasAttribute('title')) this.attr('title', alt[0]);
			}

			const node = nodes.at(-1);
			node.setAttribute(name, value);
		}
	}
}
