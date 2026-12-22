
/**
 *
 * @param {string[]} tags
 * @param tree
 * @return {Map<string, string | 0>}
 */
export const createTrieTree = (tags, tree = new Map) => {
	tree.set("", 0);
	for (const tag of tags) {
		if (!tag) continue;
		for (let i = 0;;) {
			const end = ++i === tag.length;
			const prefix = tag.slice(0, i);
			if (end) { tree.set(prefix, tag); break; }
			if (!tree.has(prefix)) tree.set(prefix, 0);
		}
	}
	return tree;
};

export const
	DOCUMENT        =  1,
	PARAGRAPH       =  2,
	HEADING_1       =  3,
	HEADING_2       =  4,
	HEADING_3       =  5,
	HEADING_4       =  6,
	HEADING_5       =  7,
	HEADING_6       =  8,
	CODE_BLOCK      =  9,
	CODE_FENCE      = 10,
	CODE_INLINE     = 11,
	EMPHASIS        = 12,
	STRONG          = 13,
	STRIKE          = 14,
	LINK            = 15,
	RAW_URL         = 16,
	IMAGE           = 17,
	BLOCKQUOTE      = 18,
	LINE_BREAK      = 19,
	RULE            = 20,
	LIST_UNORDERED  = 21,
	LIST_ORDERED    = 22,
	LIST_ITEM       = 23,
	CHECKBOX        = 24,
	TABLE           = 25,
	TABLE_ROW       = 26,
	TABLE_CELL      = 27,
	EQUATION_BLOCK  = 28,
	EQUATION_INLINE = 29,
	HTML_ELEMENT    = 30,
	QUOTE           = 31;

export const
	HREF    = "href",
	SRC     = "src",
	LANG    = "lang",
	CHECKED = "checked",
	START   = "start",
	ALIGN   = "align";

const setOf = s => new Set(s.split(' '));
const NP_TAG = 'table thead tbody tfoot tr colgroup ul ol p summary h1 h2 h3 h4 h5 h6 pre';

export const VOID_TAGS = setOf("area base br col embed hr img input link meta source track wbr");
export const RAW_TEXT_TAGS = setOf('style script textarea pre');
export const NO_PARAGRAPH_TAGS = setOf(NP_TAG);
export const BLOCK_TAGS = setOf('address article aside blockquote center details div dl dt dd fieldset figure figcaption footer form header hr li main nav pre section caption th td '+NP_TAG);
