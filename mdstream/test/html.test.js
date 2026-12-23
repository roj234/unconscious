import test from 'node:test';
import assert from 'node:assert/strict';
import {createMarkdownParser} from '@roj234/mdstream';
import {createHtmlRenderer, renderHtml} from '../html.js';

// The expected HTML is independent of chunking, including splits inside UTF-16 pairs.
function check(name, markdown, expected, options = {}) {
	test(name, () => {
		assert.equal(renderHtml(markdown, options), expected);
		for (let i = 0; i <= markdown.length; i++) {
			const renderer = createHtmlRenderer();
			const parser = createMarkdownParser(renderer, { ...options, stream: true });
			parser.write(markdown.slice(0, i));
			parser.write(markdown.slice(i));
			parser.end();
			assert.equal(renderer.html, expected, `split at ${i}`);
		}
	});
}

check('空文档', '', '');
check('行内和块级转义', '# 🐈 & "x"\n\n`<a>`', '<h1>🐈 &amp; &quot;x&quot;</h1>\n<p><code>&lt;a&gt;</code></p>\n');
check('代码语言取第一个词', '```js more\n1 < 2\n```', '<pre><code class="language-js">1 &lt; 2\n</code></pre>\n');
check('链接与图片标题', '[x](a?b&c "title") ![a&b](i "photo")', '<p><a href="a?b&amp;c" title="title">x</a> <img src="i" alt="a&amp;b" title="photo" /></p>\n');
check('回退未完成的链接', '/[abc](/', '<p>/[abc](/</p>\n');
check('回退时保留已闭合的子标记', '[**a**]', '<p>[<strong>a</strong>]</p>\n');
check('默认转义原始标签', '<b>x</b>', '<p>&lt;b&gt;x&lt;/b&gt;</p>\n');
check('允许的标签只输出支持的属性', '<b id="a" title="T&U">x</b>', '<p><b title="T&amp;U">x</b></p>\n', { allowedTags: ['b'] });
check('流结束时补齐未闭合标签', '<b>abc', '<p><b>abc</b></p>\n', { allowedTags: ['b'] });
check('折叠换行', 'a\nb', '<p>a b</p>\n');
check('未闭合强调回退时不提前输出换行', 'm*n\nabc', '<p>m*n<br />\nabc</p>\n', { preserveLineBreaks: true });
check('三重强调重排时只回放一次换行', 'a***x\ny* z**', '<p>a<strong><em>x<br />\ny</em> z</strong></p>\n', { preserveLineBreaks: true });
check('保留换行', 'a\r\nb', '<p>a<br />\nb</p>\n', { preserveLineBreaks: true });
check('中文引号与强调', '这就是**“我得到吨”**与商业**“比比拉布”**的典型差异。', '<p>这就是<strong>“我得到吨”</strong>与商业<strong>“比比拉布”</strong>的典型差异。</p>\n');
check('中文混合强调', '这就是*开源“我得到吨”*与**商业“比比拉布”**的典型差异。', '<p>这就是<em>开源“我得到吨”</em>与<strong>商业“比比拉布”</strong>的典型差异。</p>\n');
check('下划线斜体', 'a _斜体_ b', '<p>a <em>斜体</em> b</p>\n');
check('金额与行内公式', '苹果卖 $100, 但是橘子卖 $200', '<p>苹果卖 $100, 但是橘子卖 $200</p>\n');
check('行内公式', '$x+y$', '<p><span class="math-inline">x+y</span></p>\n');
check('裸链接', 'https://example.org', '<p><a href="https://example.org">https://example.org</a></p>\n');
check('跨行链接闭合后不再处于行首', '[x\n](u)https://x\nhttps://y', '<p><a href="u">x </a>https://x <a href="https://y">https://y</a></p>\n');
check('跨行链接之后不误开块公式', '[x\n](u)$$a$$', '<p><a href="u">x </a>$$a$$</p>\n');
check('块公式中单美元符和转义', '$$a$b\\$c$$', '<p><span class="math-block">a$b\\$c</span></p>\n');
check('行内公式转义与结束候选回退', '$a\\$b$ $a$b', '<p><span class="math-inline">a\\$b</span> $a$b</p>\n');
check('GFM 删除线', '~~abc~~', '<p><del>abc</del></p>\n');
check('任务列表', '- [x] done\n- [ ] todo', '<ul>\n<li><input type="checkbox" disabled checked /> done</li>\n<li><input type="checkbox" disabled /> todo</li>\n</ul>\n');
check('多行嵌套列表', '- a\n  - b\n- c', '<ul>\n<li>a\n<ul>\n<li>b</li>\n</ul>\n</li>\n<li>c</li>\n</ul>\n');
check('GFM 表格对齐和行尾空格', '| a | b | c |  \n| :--- | :---: | ---: |\n| x | y | z |  ', `<table>
<thead>
<tr>
<th align="left">a</th>
<th align="center">b</th>
<th align="right">c</th>
</tr>
</thead>
<tbody>
<tr>
<td align="left">x</td>
<td align="center">y</td>
<td align="right">z</td>
</tr>
</tbody>
</table>
`);

test('读取中间结果不会提交或重复尚未完成的 token', () => {
	const renderer = createHtmlRenderer();
	const parser = createMarkdownParser(renderer, { stream: true });
	parser.write('**hello');
	assert.match(renderer.html, /^<p><strong>hel/);
	parser.write('**');
	parser.end();
	assert.equal(renderer.html, '<p><strong>hello</strong></p>\n');
});
check('下划线加粗', '__加粗__', '<p><strong>加粗</strong></p>\n');
check('标点可以紧邻下划线强调', '(_a_)', '<p>(<em>a</em>)</p>\n');
check('单词内部下划线不触发强调', 'foo_bar_baz a__b__c', '<p>foo_bar_baz a__b__c</p>\n');
check('下划线和星号可嵌套', '_a **b** c_', '<p><em>a <strong>b</strong> c</em></p>\n');

// EOF without a trailing LF, plus the code span edge cases called out in README.
check('全空格的代码跨度保留空格', '` `', '<p><code> </code></p>\n');
check('未配对的双反引号按原文输出', '``', '<p>``</p>\n');
check('反引号长度不匹配时不能配对', '``a`', '<p>``a`</p>\n');
check('单独的 CR 也分行', 'x\ry', '<p>x y</p>\n');
check('解析引号保留原始标点', 'a "b" c', '<p>a <span class="quote">&quot;b&quot;</span> c</p>\n', { quotedText: true });
check('嵌套 HTML 标签', '<b><i>foo</i>bar</b>', '<p><b><i>foo</i>bar</b></p>\n', { allowedTags: ['b', 'i'] });
check('未允许的地址协议', '[x](ftp://example.org)', '<p><a href="">x</a></p>\n');
