import test from 'node:test';
import assert from 'node:assert/strict';
import {
	createMarkdownParser,
	EQUATION_INLINE,
	HREF,
	HTML_ELEMENT,
	IMAGE,
	LINK,
	PARAGRAPH,
	TABLE_ROW
} from '@roj234/mdstream';
import {createHtmlRenderer, renderHtml} from '../html.js';

function parse(options, feed) {
	const renderer = createHtmlRenderer();
	const parser = createMarkdownParser(renderer, options);
	feed(parser);
	parser.end();
	return renderer.html;
}

test('固定种子：混合行内标记的逐字符和随机分片输出与整段一致', () => {
	// Keep input generation independent of how many cuts each case needs.
	function generator(seed) {
		return limit => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % limit;
	}
	const pick = generator(49);
	const cut = generator(2026);
	const parts = ['\n', '[', ']', '(u)', '*', '**', '***', '`', '$', '$$', '\\', 'a', ' ', '<p>', '</p>', '[x]', '|', 'https://x', '!', 'b', '_'];
	const options = { preserveLineBreaks: true, allowedTags: ['p'] };
	for (let i = 0; i < 15000; i++) {
		let source = 'a';
		for (let j = 0; j < 10; j++) source += parts[pick(parts.length)];
		const expected = renderHtml(source, options);
		for (const width of [1, 7]) {
			const chunks = [];
			for (let start = 0; start < source.length;) {
				const end = start + (width === 1 ? 1 : 1 + cut(width));
				chunks.push(source.slice(start, end));
				start = end;
			}
			const actual = parse({ ...options, stream: true }, parser => {
				for (const chunk of chunks) parser.write(chunk);
			});
			assert.equal(actual, expected, `case ${i}: ${JSON.stringify(chunks)}`);
		}
	}
});

test('rewind: 分片撤销、重写和失败后续写', () => {
	for (const stream of [false, true]) {
		for (const [before, remove, after, ok] of [
			['前文\n\n这是**重点', '**[链接](url)', '修改**', true],
			['- Hello', ' world', '!\n- next', true],
			['3. a\n4. **b', '**cd', 'e**\n5. f', true],
			['- [x] 已', '完成', '修改', true],
			['- [ ] 未', '完成', '修改', true],
			['- ', '正文', '追加', false],
			['# 标题', ' **未闭合[链接', '修改', true],
			['a'.repeat(520), 'b'.repeat(499), '🐈', true],
			['**', '原文', '新内容**', true],
			['', '旧段落', '# 新标题', true],
			['a\r', '###', '\nb', true],
			['a', '\n\n段落', '追加', false],
			['# ', '标题', '追加', false],
			['a\n', 'bcd', '追加', true],
			['old\r\n\r\na', 'bc\ndef', '追加', true],
			['a\nb', 'cd\nef', '**追加**', true],
			['a', 'b\n', '追加', true],
			['- [x] a\n  b', 'cd', '追加\n- item', true],
			['> a\n> b', 'cd', '追加', true],
			['a|b\n---|---\nx', '|**y', '|z', true],
			['a|b\n---|---\n', 'x|y|z', 'c|d', true],
			['```js\nabc', 'def', 'g\n```', !stream],
		]) {
			const html = parse({ stream }, p => {
				p.write(before);
				for (const c of remove) p.write(c);
				assert.equal(p.rewind(remove.length), ok);
				p.write(after);
			});
			assert.equal(html, renderHtml(before + (ok ? '' : remove) + after, { stream }));
		}
	}
});

test('rewind: 连续撤销和参数边界', () => {
	assert.equal(parse({ stream: true }, p => {
		p.write('abc🐈');
		for (const n of [-1, 1.5, NaN, Infinity, 6]) assert.equal(p.rewind(n), false);
		for (const n of [0, 2, 1]) assert.equal(p.rewind(n), true);
		p.write('d');
		p.end();
		assert.equal(p.rewind(0), false);
	}), renderHtml('abd'));
});

function check(name, markdown, expected, options = {}) {
	test(name, () => {
		for (const stream of [false, true]) {
			const config = { ...options, stream };
			const run = (mode, feed) => {
				assert.equal(parse(config, feed), expected, `stream=${stream}, ${mode}`);
			};
			assert.equal(renderHtml(markdown, config), expected, `stream=${stream}, 整段`);

			// 用 UTF-16 下标而非 for...of，也切开代理对、CRLF 和连续反斜杠。
			run('逐字 write', parser => {
				for (let i = 0; i < markdown.length; i++) parser.write(markdown[i]);
			});
			for (let i = 0; i <= markdown.length; i++) {
				run(`write 切点 ${i}`, parser => {
					parser.write(markdown.slice(0, i));
					parser.write(markdown.slice(i));
				});
			}
		}
	});
}

test('链接剪枝：能确定下标时不创建节点，缺少后继字符时仍然预测', () => {
	const renderer = createHtmlRenderer();
	const events = [];
	const parser = createMarkdownParser({
		...renderer,
		beginToken(type, marker) {
			if (type === LINK) events.push('open');
			renderer.beginToken(type, marker);
		},
		discardToken(type, depth) {
			if (type === LINK) events.push('discard');
			renderer.discardToken(type, depth);
		}
	}, { stream: true });
	parser.write('arr[0] + arr[index]. ');
	assert.deepEqual(events, []);
	parser.write('arr[0]');
	assert.deepEqual(events, ['open']);
	parser.write('(x)');
	parser.end();
	assert.deepEqual(events, ['open']);
	assert.equal(renderer.html, '<p>arr[0] + arr[index]. arr<a href="x">0</a></p>\n');
});

check('链接剪枝：嵌套下标保留外层标签', '[arr[0] + arr[1]](x)', '<p><a href="x">arr[0] + arr[1]</a></p>\n');
check('链接剪枝：转义及代码内的右括号不结束标签', '[a\\]b`]`c](x)', '<p><a href="x">a]b<code>]</code>c</a></p>\n');
check('链接剪枝：外层预测失败后重放', '**[0] test', '<p>**[0] test</p>\n');

// 只排版已给定的期望单元格，不从输入推导列数、内容或对齐。
function table(header, rows, align = []) {
	function row(tag, cells) {
		const html = cells.map((content, i) => {
			const attr = align[i] ? ` align="${align[i]}"` : '';
			return `<${tag}${attr}>${content}</${tag}>\n`;
		}).join('');
		return `<tr>\n${html}</tr>\n`;
	}
	return `<table>\n<thead>\n${row('th', header)}</thead>\n` +
		`<tbody>\n${rows.map(cells => row('td', cells)).join('')}</tbody>\n</table>\n`;
}

const header = '| A | B |\n| --- | --- |\n';
test('已确定的非图片和表后正文不创建临时节点，未完成的图片仍预测', () => {
	const renderer = createHtmlRenderer();
	const opened = [];
	const parser = createMarkdownParser({
		...renderer,
		beginToken(type, marker) {
			if (type === IMAGE || type === TABLE_ROW) opened.push(type);
			renderer.beginToken(type, marker);
		}
	}, { stream: true });
	parser.write(header + '正文 ![说明]。\n');
	assert.deepEqual(opened, [TABLE_ROW]);
	parser.write('图 ![说明]');
	assert.deepEqual(opened, [TABLE_ROW, IMAGE]);
	parser.write('(url)');
	parser.end();
});

check('非图片嵌套及外层回退', '**[图 ![说明]。](x)', '<p>**<a href="x">图 ![说明]。</a></p>\n');
const two = (...rows) => table(['A', 'B'], rows);

for (const row of ['a | b', '| a | b', 'a | b |', '| a | b |']) {
	check(`EOF 提交末格：${row}`, header + row, two(['a', 'b']));
}
check('混用首尾管道，上一行末格不能丢失或并入下一行',
	header + '| a | b\n| c | d |\ne | f |  \ng | h\n',
	two(['a', 'b'], ['c', 'd'], ['e', 'f'], ['g', 'h']));
check('表头和分隔行均无首尾管道', 'A | B\n--- | ---\n🐈 | 乙', two(['🐈', '乙']));
check('无首管道的表头按顶层管道计列',
	'`a|b` | **c|d** |\n| :--- | ---: |\nx | y',
	table(['<code>a|b</code>', '<strong>c|d</strong>'], [['x', 'y']], ['left', 'right']));
check('少列补空、保留中间空格子、多列截断且不影响下一行',
	'| A | B | C |\n| --- | --- | --- |\n| a | b |\nc || e\n| f | g | h | **多余** |\ni | j',
	table(['A', 'B', 'C'], [['a', 'b', ''], ['c', '', 'e'], ['f', 'g', 'h'], ['i', 'j', '']]));
check('空行分开的表格独立计算列数和对齐',
	'| A | B |\n| :--- | ---: |\n| a | b\n\n| C | D | E |\n| --- | :---: | --- |\n| c | d | e |\n\n尾声',
	table(['A', 'B'], [['a', 'b']], ['left', 'right']) +
	table(['C', 'D', 'E'], [['c', 'd', 'e']], ['', 'center', '']) + '<p>尾声</p>\n');
check('多列表格后没有顶层管道的正文无需空行',
	header + '| a | b |\n这是**正文**。\n下一句',
	two(['a', 'b']) + '<p>这是<strong>正文</strong>。 下一句</p>\n');
check('正文仅有行内管道和转义管道也结束多列表格',
	header + 'a | b\n`x|y` 和 a\\|b',
	two(['a', 'b']) + '<p><code>x|y</code> 和 a|b</p>\n');

check('代码跨度按起始反引号长度闭合，内部管道和反斜杠保留',
	header + '| `a``|b` | ``c`\\|d`` |',
	two(['<code>a``|b</code>', '<code>c`\\|d</code>']));
check('行内公式中的管道不分列，LaTeX 反斜杠保留',
	header + String.raw`| $x|y$ | $\|z\|$ |`,
	two(['<span class="math-inline">x|y</span>', '<span class="math-inline">\\|z\\|</span>']));
check('强调内的管道不分列', header + '*a|b* | **c|d**',
	two(['<em>a|b</em>', '<strong>c|d</strong>']));
check('链接文字和目标中的管道不分列', header + '| [a|b](u) | [c](x|y) |',
	two(['<a href="u">a|b</a>', '<a href="x%7Cy">c</a>']));
check('HTML 属性不做 Markdown 反斜杠转义', header + '| <b title="a\\|b">x</b> | y |',
	two(['<b title="a\\|b">x</b>', 'y']), { allowedTags: ['b'] });

for (const [kind, broken, valid, html] of [
	['代码', '`a', '`c|d`', '<code>c|d</code>'],
	['公式', '$a', '$c|d$', '<span class="math-inline">c|d</span>'],
	['强调', '*a', '*c|d*', '<em>c|d</em>'],
	['链接', '[a', '[c|d](u)', '<a href="u">c|d</a>']
]) {
	check(`行末未闭合的${kind}只在本行回退，恢复分列`,
		header + `| ${broken} | b\n| ${valid} | e |`, two([broken, 'b'], [html, 'e']));
}
check('EOF 回退未完成的链接，保留末格中已闭合的强调',
	header + '| a | [**b**](url', two(['a', '[<strong>b</strong>](url']));
check('EOF 回退整组未匹配的反引号', header + '| ``a` | b', two(['``a`', 'b']));

check('无效分隔行降级为段落，首字符仍能开启强调',
	'**甲** | 乙\n--- | 不是分隔符', '<p><strong>甲</strong> | 乙 --- | 不是分隔符</p>\n');
check('分隔行列数不匹配时保留原管道',
	'| A | B |\n| --- | --- | --- |', '<p>| A | B | | --- | --- | --- |</p>\n');
check('只有候选表头就到 EOF', '| *甲* | 乙', '<p>| <em>甲</em> | 乙</p>\n');
check('管道前奇数反斜杠转义、偶数反斜杠仍分列', header + String.raw`| a\|b | c
| d\\|e
| f\\\|g | h
| i\\\\|j`, two(['a|b', 'c'], ['d\\', 'e'], ['f\\|g', 'h'], ['i\\\\', 'j']));
check('普通段落中的转义管道和 EOF 反斜杠', '甲\\|乙\\', '<p>甲|乙\\</p>\n');
check('单独 CR 和跨块 CRLF 各算一次换行', '甲\r乙\r\n丙',
	'<p>甲<br />\n乙<br />\n丙</p>\n', { preserveLineBreaks: true });
check('单独 CR 也能分隔表格行和空行',
	'| A | B |\r| --- | --- |\r| a | b\r| c | d |\r\r正文',
	two(['a', 'b'], ['c', 'd']) + '<p>正文</p>\n');

test('renderer 事件与当前栈顶一致，撤销父节点不泄漏已闭合的子树', () => {
	const stack = [{ text: '' }];
	const top = () => stack.at(-1);
	function pop(token) {
		assert.ok(stack.length > 1);
		assert.equal(token, top().type);
		return stack.pop();
	}

	// 只在确认时合并文本，不依赖文本分批、候选节点或撤销次数。
	const renderer = {
		beginToken(type, marker) {
			assert.ok(arguments.length <= 2);
			assert.ok(Number.isInteger(type));
			if (type === HTML_ELEMENT) assert.equal(marker, 'b');
			else if (type === EQUATION_INLINE) assert.equal(marker, '$');
			else assert.equal(marker, undefined);
			stack.push({ type, text: '' });
		},
		append(text, token) {
			assert.equal(arguments.length, 2);
			assert.equal(typeof text, 'string');
			assert.ok(stack.length > 1);
			assert.equal(token, top().type);
			top().text += text;
		},
		attr(name, value) {
			assert.equal(arguments.length, 2);
			assert.ok(stack.length > 1);
			assert.equal(typeof name, 'string');
			assert.equal(typeof value, 'string');
			if (name === HREF) top().href = value;
		},
		commitToken(token) {
			assert.equal(arguments.length, 1);
			const node = pop(token);
			top().text += token === LINK ? `${node.text}(${node.href})` : node.text;
		},
		discardToken(token) {
			assert.equal(arguments.length, 1);
			pop(token);
		}
	};
	const parser = createMarkdownParser(renderer, { stream: true, allowedTags: ['b'] });
	for (const char of '前<b>甲</b> $x$ [乙](u) [**丙**](') parser.write(char);
	parser.end();
	assert.equal(stack.length, 1);
	assert.equal(top().text, '前甲 x 乙(u) [丙](');
});

check('正文和表格之间可以没有空行，只替换表头',
	'**说明**\nA | B\n---|---\na | b', '<p><strong>说明</strong></p>\n' + two(['a', 'b']));
check('允许无管道的数据行时只填第一格', header + '甲\n乙 | 丙',
	two(['甲', ''], ['乙', '丙']), { allowSingleCellRows: true });
check('链接内的行内公式和带括号的链接目标', '[$a|b$](https://example.org/a_(b) "标题")',
	'<p><a href="https://example.org/a_(b)" title="标题"><span class="math-inline">a|b</span></a></p>\n');
test('美元剪枝：不创建已知会失败的公式，未确定的价格仍然预测', () => {
	const renderer = createHtmlRenderer();
	let opened = 0;
	const parser = createMarkdownParser({
		...renderer,
		beginToken(type, marker) {
			if (type === EQUATION_INLINE) opened++;
			renderer.beginToken(type, marker);
		}
	}, { stream: true });
	parser.write('$10 和 $20，合计 $30');
	assert.equal(opened, 1);
	parser.write('$。');
	parser.end();
	assert.equal(renderer.html, '<p>$10 和 $20，合计 <span class="math-inline">30</span>。</p>\n');
});

check('美元剪枝：保留正文格式和数字开头的公式', '价格 $10 **或** $20，公式 $2+3$',
	'<p>价格 $10 <strong>或</strong> $20，公式 <span class="math-inline">2+3</span></p>\n');
check('美元剪枝：右侧数字、转义与外层回退', '**标价 $10$20，公式 $10 \\$5$',
	'<p>**标价 $10$20，公式 <span class="math-inline">10 \\$5</span></p>\n');

check('中文标点之后直接接下文', '**注意：**后文', '<p><strong>注意：</strong>后文</p>\n');
check('列表项直接以代码围栏开头', '- ```js\n  abc\n  ```\n- 下一项',
	'<ul>\n<li>\n<pre><code class="language-js">abc\n</code></pre>\n</li>\n<li>下一项</li>\n</ul>\n');
check('引用中的嵌套代码围栏保留里层语言', '> ```md\n> ```js\n> x\n> ```\n> ```',
	'<blockquote>\n<pre><code class="language-md">```js\nx\n```\n</code></pre>\n</blockquote>\n',
	{ allowNestedBacktickFences: true });
const span = { allowedTags: ['span'] };
check('跨块 HTML 保留同行前文，不强制分段', '前**文**<span>甲\n\n乙</span>丙',
	'前<strong>文</strong><span>甲<p>乙</p>\n</span><p>丙</p>\n', span);
check('跨块 HTML 保留原有的显式换行', '甲\n<span>\n乙\n</span>',
	'甲<br />\n<span><p>乙</p>\n</span>', { ...span, preserveLineBreaks: true });
check('多层 HTML 跨块时仅移除祖先段落，保留前文和后续兄弟', '前<span><b>甲\n\n乙</b></span>后',
	'前<span><b>甲<p>乙</p>\n</b></span><p>后</p>\n', { allowedTags: ['span', 'b'] });

test('HTML 移交块栈不重放文字、属性或元素，打开的后代继续接收内容', () => {
	const target = createHtmlRenderer();
	const events = [];
	const renderer = {
		...target,
		beginToken(type, marker) {
			if (type === HTML_ELEMENT) events.push(marker);
			target.beginToken(type, marker);
		},
		attr(key, value) { events.push([key, value]); target.attr(key, value); },
		append(text, token) { events.push(text); target.append(text, token); },
		discardToken(type, depth) { events.push([type, depth]); target.discardToken(type, depth); }
	};
	const parser = createMarkdownParser(renderer, { stream: true, allowedTags: ['span', 'b'] });
	parser.write('前<span title="x"><b>甲');
	assert.equal(target.html, '<p>前<span title="x"><b>甲</b></span></p>\n');
	parser.write('\n\n');
	assert.equal(target.html, '前<span title="x"><b>甲</b></span>');
	parser.write('乙</b></span>');
	parser.end();
	assert.deepEqual(events, ['前', 'span', ['title', 'x'], 'b', '甲', [PARAGRAPH, 2], '乙']);
	assert.equal(target.html, '前<span title="x"><b>甲<p>乙</p>\n</b></span>');
});
check('HTML 容器内的围栏走块解析', '<span>\n\n```js\nconst a=1;\n```\n\n</span>',
	'<span><pre><code class="language-js">const a=1;\n</code></pre>\n</span>', span);
check('HTML 直接接收行内内容和列表，行内代码里的标签不闭合容器', '<span>**甲**\n- `</span>`乙</span>丙',
	'<span><strong>甲</strong><ul>\n<li><code>&lt;/span&gt;</code>乙</li>\n</ul>\n</span><p>丙</p>\n', span);
check('rawText 中 Markdown 不生效，关闭后恢复', '<b>**x**</b> **y**',
	'<p><b>**x**</b> <strong>y</strong></p>\n', { allowedTags: ['b'], rawText: new Set(['b']) });
check('带引号的属性、反斜杠和文本不互相影响', String.raw`<b title='a > b'>\*x\*</b>`,
	'<p><b title="a &gt; b">*x*</b></p>\n', { allowedTags: ['b'] });
check('未闭合的代码围栏不添加多余空行', '```js\nabc\n',
	'<pre><code class="language-js">abc\n</code></pre>\n');

test('已提交的段落只渲染一次，表格、行内代码和围栏可以逐帧显示', () => {
	const renderer = createHtmlRenderer();
	const text = [];
	const parser = createMarkdownParser({
		...renderer,
		append(value, token) { text.push(value); renderer.append(value, token); }
	}, { stream: true });
	parser.write('已经提交\n\n' + header + '| `abc');
	assert.match(renderer.html, /<td><code>abc<\/code><\/td>/);
	parser.write('` | xy\n\n```js\nlet a');
	assert.match(renderer.html, /<td>xy<\/td>/);
	assert.match(renderer.html, /language-js">let a/);
	parser.write(' = 123;\n```');
	parser.end();
	parser.end();
	assert.equal(text.join('').split('已经提交').length, 2);
	assert.equal(renderer.html, '<p>已经提交</p>\n' + two(['<code>abc</code>', 'xy']) +
		'<pre><code class="language-js">let a = 123;\n</code></pre>\n');
});

test('长串失败候选按原文输出，不能影响下一段', () => {
	for (const unit of ['[a](', '[', '*a ', '“']) {
		const broken = unit.repeat(4000);
		const expected = `<p>${broken.trimEnd()}</p>\n<p><strong>ok</strong></p>\n`;
		const source = broken + '\n\n**ok**';
		assert.equal(renderHtml(source, { quotedText: true }), expected);
		assert.equal(parse({ stream: true, quotedText: true }, parser => {
			for (let i = 0; i < source.length; i += 37) parser.write(source.slice(i, i + 37));
		}), expected);
	}
});

test('标题和全数字表格行不用等到换行才显示', () => {
	const renderer = createHtmlRenderer();
	const parser = createMarkdownParser(renderer, { stream: true });
	parser.write('## 进度');
	assert.equal(renderer.html, '<h2>进度</h2>\n');
	parser.write(' ###\n' + header + '| 123 | 456');
	assert.equal(renderer.html, '<h2>进度</h2>\n' + two(['123', '456']));
	parser.end();
	assert.equal(renderer.html, '<h2>进度</h2>\n' + two(['123', '456']));
});

check('未闭合白名单标签在表格行内退回文本，不能吞下一格',
	header + '| <b>x | y |\n| <b>a|b</b> | c |',
	two(['&lt;b&gt;x', 'y'], ['<b>a|b</b>', 'c']), { allowedTags: ['b'] });

test('soft breaks around block HTML survive arbitrary chunk boundaries', async () => {
	const { createMarkdownParser, LINE_BREAK } = await import('../index.js');
	const { createHtmlRenderer } = await import('../html.js');
	for (const [source, expected] of [
		['<div>\n<p>X</p>\n<p>Y</p>\n</div>', 0],
		['A\n<p>X</p>\nB', 0],
		['<span>A</span>\n<span>B</span>', 1],
		['A\nB', 1], ['A  \n<p>B</p>', 1], ['A\n<unknown>', 1],
	]) {
		for (const chunks of [[source], [...source]]) {
			const renderer = createHtmlRenderer();
			let breaks = 0;
			const parser = createMarkdownParser({ ...renderer, beginToken(type, marker) {
				if (type === LINE_BREAK) breaks++;
				renderer.beginToken(type, marker);
			}}, { allowedTags: ['div', 'p', 'span'], preserveLineBreaks: true });
			for (const chunk of chunks) parser.write(chunk);
			parser.end();
			if (breaks !== expected) throw Error(source + ': ' + breaks);
		}
	}
});

test('块级 HTML 只解包当前段落，保留显式标签和空行分段', async () => {
	const { strictEqual } = await import('node:assert');
	const { createMarkdownParser } = await import('../index.js');
	const { createHtmlRenderer } = await import('../html.js');
	for (const [source, expected] of [
		['A<p>X</p>B', 'A<p>X</p>B'],
		['<p>X</p>\n<p>Y</p>', '<p>X</p><p>Y</p>'],
		['<span>X</span>', '<p><span>X</span></p>'],
		['A\n\n<p>X</p>\n\nB', '<p>A</p><p>X</p><p>B</p>'],
		['<summary>\nX\n</summary>', '<summary>X</summary>'],
		['<details>\n<summary>X</summary>\n\nHello\n\n</details>', '<details><summary>X</summary><p>Hello</p></details>'],
	]) {
		for (const chunks of [[source], [...source]]) {
			const renderer = createHtmlRenderer();
			const parser = createMarkdownParser(renderer, { allowedTags: ['p','span','details','summary'], preserveLineBreaks: true });
			for (const chunk of chunks) parser.write(chunk);
			parser.end();
			strictEqual(renderer.html.replaceAll('\n', ''), expected, source);
		}
	}
});


test('stream: summary is a direct child of details before the closing tag', () => {
	const renderer = createHtmlRenderer();
	const parser = createMarkdownParser(renderer, {allowedTags: ['details', 'summary', 'kbd'], preserveLineBreaks: true});
	for (const c of '<details>\n<summary>') parser.write(c);
	const html = () => renderer.html.replaceAll('\n', '');
	assert.equal(html(), '<details><summary></summary></details>');
	for (const c of '展开查看 HTML 示例</summary>') {
		parser.write(c);
		assert.ok(html().startsWith('<details><summary>'), html());
	}
	parser.write('\n\n使用 <kbd>Ctrl</kbd> + <kbd>V</kbd> 粘贴内容。\n\n</details>');
	parser.end();
	assert.equal(html(), '<details><summary>展开查看 HTML 示例</summary><p>使用 <kbd>Ctrl</kbd> + <kbd>V</kbd> 粘贴内容。</p></details>');
});
