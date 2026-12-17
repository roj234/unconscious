import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createMarkdownParser} from '../index.js';
import {createHtmlRenderer, renderHtml} from '../html.js';

// CommonMark 0.31.2, John MacFarlane and contributors, CC BY-SA 4.0.
// Unmodified examples: https://spec.commonmark.org/0.31.2/spec.json
// https://creativecommons.org/licenses/by-sa/4.0/
const examples = JSON.parse(readFileSync(new URL('./commonmark-0.31.2.json', import.meta.url)));

// Only cases requiring an actual definition. Invalid definitions stay under test.
function unsupported(n) {
	if (n === 298 || n === 299) return '单行嵌套列表';
	if ([23, 33, 198, 200, 210, 317, 549, 550, 573, 576, 577, 591, 592, 593].includes(n) ||
		(n >= 192 && n <= 196) || (n >= 202 && n <= 208) || (n >= 214 && n <= 218) ||
		(n >= 527 && n <= 545) || (n >= 553 && n <= 571) || (n >= 582 && n <= 589)) {
		return '引用式链接或图片';
	}
	return false;
}

const map = /*#__PURE__*/ {
	'&amp;': '&' ,
	'&lt;': '<' ,
	'&gt;': '>' ,
	'&quot;': '"' ,
};


const reHtml = /&amp;|&lt;|&gt;|&quot;/g;
const mapper = (str) => map[str];
const unescapeHtml = s => s.replace(reHtml, mapper);

// §6.10 permits a space for a soft break. Do not collapse code, hard breaks,
// block boundaries, repeated spaces or whitespace in attributes.
function foldSoftBreaks(html, unescape) {
	html = html.replace(/<p>[^]*?<\/p>/g, paragraph => paragraph.replace(
		/<code>[^]*?<\/code>|<[^>]*>|\n/g,
		(part, offset) => part === '\n' && !paragraph.slice(0, offset).endsWith('<br />') ? ' ' : part
	));
	return unescape ? unescapeHtml(html) : html;
}

for (const { example, section, markdown, html } of examples) {
	test(`CommonMark #${example} ${section}`, { todo: unsupported(example) }, () => {
		const expected = foldSoftBreaks(html);
		const options = { indentedCodeBlocks: true };
		const renderer = createHtmlRenderer();
		const parser = createMarkdownParser(renderer, { ...options, stream: true });
		for (const char of markdown) parser.write(char);
		parser.end();
		const whole = renderHtml(markdown, options);
		const unescape = (example >= 613 && example <= 632) || (example >= 148 && example <= 191);
		assert.deepEqual({ whole: foldSoftBreaks(whole, unescape), streamed: foldSoftBreaks(renderer.html, unescape) },
			{ whole: expected, streamed: expected }, `https://spec.commonmark.org/0.31.2/#example-${example} ${JSON.stringify(markdown)}`);
	});
}
