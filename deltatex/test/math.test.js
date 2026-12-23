import test from 'node:test'
import assert from 'node:assert/strict'
import {mathMLFactory, MathParser, serialize, toMathML} from '../index.js'

const tex = String.raw
function stream() { return new MathParser(mathMLFactory) }

const cases = [
	tex`\frac{a_1+\beta}{\sqrt[3]{x+1}}`, tex`\frac12+\frac\alpha\beta+\sqrt\sqrt x`,
	tex`\int_0^\infty e^{-x^2}\,dx`, tex`\sum^{n}_{i=0} \binom{n}{i}`,
	tex`\left.\frac{d}{dx}f(x)\right|_{x=0}`, tex`\overline{AB}+\hat y+\vec v`,
	tex`\overset{a}{b} \underset{x}{\lim}`, tex`\mathbb{R}^{n\times n} \text{ 当 } x>0`,
	tex`\begin{pmatrix}1&\frac12\\3&\sqrt x\end{pmatrix}^{-1}`,
	tex`\begin{aligned}x&=1\\y&=2\end{aligned}`, tex`\begin{array}{lr}a&b\\c&d\end{array}`,
	tex`\text{a \{b\} <x> \& "中文"} + \unknown{abc}`, '😀+𝑥+123.456%abc\r\n+\\%',
	tex`\frac{\sqrt{\alpha`, tex`\frac34+\text{unfinished`, tex`\sqrt[3`, tex`x^`, 'x\\', '\\😀'
]

test('every UTF-16 split and per-character flush match one-shot output', () => {
	for (const s of cases) {
		const expected = toMathML(s)
		const p = stream()
		for (let i = 0; i <= s.length; i++) {
			const q = stream();
			q.write(s.slice(0,i));
			q.write(s.slice(i));
			assert.equal(serialize(q.end()), expected, `${s} at ${i}`)
			if (i < s.length) p.write(s[i]);
		}
		assert.equal(serialize(p.end()), expected, s)
	}
})

test('preallocated arguments and unfinished commands are visible before EOF', () => {
	const p = stream();

	assert.equal(serialize(p.write('\\fra')), '<math></math>')
	assert.equal(serialize(p.write('c{x')), '<math><mfrac><mrow><mi>x</mi></mrow><mrow></mrow></mfrac></math>')
	const root = p.write('}{y}');
	const frac = root.content[0]
	p.write('^2_i');
	assert.equal(root.content[0].tag, 'msubsup')
	assert.equal(root.content[0].content[0], frac)
	assert.equal(serialize(p.end()), toMathML(tex`\frac{x}{y}_i^2`))
	assert.equal(p.end(), root)
	assert.throws(() => p.write('x'))
})

test('single tokens, ordering and grouping', () => {
	assert.equal(toMathML(tex`\frac123`), '<math><mfrac><mrow><mn>1</mn></mrow><mrow><mn>2</mn></mrow></mfrac><mn>3</mn></math>')
	assert.equal(toMathML(tex`\sqrt[3]{x}`), '<math><mroot><mrow><mi>x</mi></mrow><mrow><mn>3</mn></mrow></mroot></math>')
	assert.equal(toMathML(tex`\overset{a}{b}`), '<math><mover><mrow><mi>b</mi></mrow><mrow><mi>a</mi></mrow></mover></math>')
	assert.equal(toMathML('x_i^2'), '<math><msubsup><mi>x</mi><mrow><mi>i</mi></mrow><mrow><mn>2</mn></mrow></msubsup></math>')
	assert.equal(toMathML('x^2_i'), toMathML('x_i^2'))
	assert.equal(toMathML(tex`\sum_i^n`, {display:true}), '<math display="block"><munderover><mo>∑</mo><mrow><mi>i</mi></mrow><mrow><mi>n</mi></mrow></munderover></math>')
	assert.match(toMathML(tex`\int_0^1`), /<msubsup>/)
})

test('environments and fonts', () => {
	const table = toMathML(tex`\begin{bmatrix}a&b\\c&d\end{bmatrix}`)
	assert.equal(table.replace(/ style="[^"]*"/g, ''), '<math><mrow><mo>[</mo><mtable><mtr><mtd><mi>a</mi></mtd><mtd><mi>b</mi></mtd></mtr><mtr><mtd><mi>c</mi></mtd><mtd><mi>d</mi></mtd></mtr></mtable><mo>]</mo></mrow></math>')
	assert.match(toMathML(tex`\mathbb{R} \mathbf{A} \mathcal{F}`), /ℝ.*𝐀.*ℱ/)
	assert.match(toMathML(tex`\begin{cases}x&x>0\\0&x\le0\end{cases}`), /<mo>{<\/mo>.*text-align:left.*≤/)
})

test('text escaping, unknown commands, depth bound and unfinished input', () => {
	assert.equal(toMathML(tex`\text{<a>\&"}`), '<math><mtext>&lt;a&gt;&amp;&quot;</mtext></math>')
	assert.equal(toMathML(tex`\constructor`), '<math><merror><mtext>\\constructor</mtext></merror></math>')
	assert.equal(toMathML('a% ignore\nb'), toMathML('ab'))
	assert.equal(toMathML(tex`\frac{x`), toMathML(tex`\frac{x}{}`))
	for (const part of ['{', '\\sqrt', '\\hat', '\\frac1', '\\left(']) {
		assert.match(toMathML(part.repeat(5000)), /…/)
	}
})

test('operator limits, decoration and sized fences', () => {
	assert.match(toMathML(tex`\sum\nolimits_i^n`), /<msubsup>/)
	assert.match(toMathML(tex`\int\limits_a^b`), /<munderover><mo movablelimits="false">∫/)
	assert.match(toMathML(tex`\operatorname*{argmax}_{x}`), /<munder><mo movablelimits="true">argmax/)
	assert.match(toMathML(tex`\boxed{\Bigl(x\Bigr)}`), /border:.*minsize="1.8em".*<mi>x<\/mi>.*maxsize="1.8em"/)
})
test('write shows a trailing decimal before end', () => {
	const p = stream()
	p.write(tex`\frac{47.522}{1.121}\approx42`)
	const node = p.root.content.at(-1)
	assert.equal(serialize(node), '<mn>42</mn>')
	p.write('.4')
	assert.equal(p.root.content.at(-1), node)
	assert.equal(serialize(node), '<mn>42.4</mn>')
	assert.ok(serialize(p.end()).endsWith('</mfrac><mo>≈</mo><mn>42.4</mn></math>'))
})

test('only update a continued number once per write, not on end', () => {
	const updates = []
	const p = new MathParser({...mathMLFactory, setText(node, text) {
		updates.push(text)
		mathMLFactory.setText(node, text)
	}})
	p.write('123+45')
	assert.deepEqual(updates, [])
	p.write('6.78+90')
	p.write('123')
	assert.equal(serialize(p.end()), toMathML('123+456.78+90123'))
	assert.deepEqual(updates, ['456.78', '90123'])
})

test('continued styled numbers support scripts with setText', () => {
	for (const factory of [mathMLFactory]) {
		const p = new MathParser(factory)
		p.write(tex`\mathbf{1`)
		p.write('2.3')
		assert.equal(serialize(p.end('^2}')), toMathML(tex`\mathbf{12.3^2}`))
	}
})
