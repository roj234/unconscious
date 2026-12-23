import test from 'node:test';
import assert from 'node:assert/strict';
import {createMarkdownParser} from '@roj234/mdstream';
import {createTextRenderer, renderText} from '@roj234/mdstream/text';

for (const [input, expected] of [
	['# Title\n\n[**link**](url) ![alt](img)\n\n- [x] ok\n- [ ] todo', 'Title\nlink alt\n[x] ok\n[ ] todo'],
	['|A|B|\n|---|---|\n|x|**y**|', 'A\tB\nx\ty'],
	['a < b && c > d\n`**x**`\n\n```js\n  [a](b)\n```', 'a < b && c > d\n**x**\n  [a](b)'],
	['a $x_1$ and **unclosed', 'a x_1 and **unclosed'],
	['a\n\n$$\nx^2\n$$\n\nb', 'a\nx^2\nb'],
	['a $not closed', 'a $not closed']
]) test(`text: ${input.slice(0, 12)}`, () => {
	assert.equal(renderText(input), expected);
	const renderer = createTextRenderer();
	const parser = createMarkdownParser(renderer, {stream: true, preserveLineBreaks: true});
	for (const c of input) parser.write(c);
	parser.end();
	assert.equal(renderer.text, expected);
});

test('HTML wrappers, alt text and hidden content', () => {
	assert.equal(renderText('<p>a<br>b</p><p><img alt="图"></p><script>hidden</script>'), 'a\nb\n图');
});

test('formatMath receives only closed equations outside code', () => {
	const formatMath = (s, block) => `${block ? 'block' : 'inline'}:${s}`;
	assert.equal(renderText('`$a$` $b$\n\n$$\nc\n$$\n\n$d', {formatMath}), '$a$ inline:b\nblock:c\n$d');
});

test('rewind drops speculative text and separators', () => {
	const r = createTextRenderer();
	const p = createMarkdownParser(r, {stream: true});
	p.write('before\n\nfoo **bad');
	assert.ok(p.rewind(5));
	p.write('ok');
	p.end();
	assert.equal(r.text, 'before\nfoo ok');
});
