import katex from 'katex'
import {mathMLFactory, MathParser, serialize, toMathML} from '../index.js'

const inputs = [
	'x', 'a^2+b^2=c^2', 'E=mc^2', 'f(x)=3.14x+2',
	String.raw`\alpha + \beta = \gamma`,
	String.raw`x=\frac{-b\pm\sqrt{b^2-4ac}}{2a}`,
	String.raw`\lim_{x\to 0}\frac{\sin x}{x}=1`,
	String.raw`\sum_{i=1}^{n}i=\frac{n(n+1)}{2}`,
	String.raw`\int_0^\infty e^{-x^2}dx=\frac{\sqrt{\pi}}{2}`,
	String.raw`\begin{pmatrix}a&b\\c&d\end{pmatrix}`,
	String.raw`\begin{aligned}x&=a+b\\y&=c+d\end{aligned}`,
	String.raw`f(x)=\begin{cases}x^2&x\ge0\\-x&x<0\end{cases}`,
	String.raw`\left(\frac{x_i^2}{1+x_i}\right)^{n+1}`,
	Array.from({length:20}, (_, i) => `x_{${i}}^2`).join('+')
]
const opts = {output:'mathml', displayMode:true}
const block = {display:true}
const runs = {
	KaTeX: s => katex.renderToString(s, opts),
	'Δ full': s => toMathML(s, block),
	'Δ flush/char': s => {
		const p = new MathParser(mathMLFactory, null, block)
		for (let i = 0; i < s.length; i++) p.write(s[i])
		return serialize(p.end())
	}
}

let sink = 0
function batch(run, count) {
	const start = performance.now()
	for (let i = 0; i < count; i++) for (const s of inputs) sink += run(s).length
	return (performance.now() - start) * 1000 / (count * inputs.length)
}

console.log(process.version, 'KaTeX', katex.version, inputs.length, 'formulas')
for (const s of inputs) {
	if (runs['Δ full'](s) !== runs['Δ flush/char'](s)) throw Error(s)
}
const cases = Object.entries(runs).map(([name, run]) => {
	batch(run, 100)
	return {name, run, count:Math.ceil(40000 / inputs.length / batch(run, 100)), times:[]}
})
for (let i = 0; i < 9; i++) {
	for (const c of cases) c.times.push(batch(c.run, c.count))
}
for (const c of cases) console.log(c.name, c.times.sort((a,b) => a-b)[4].toFixed(2), 'μs/formula')
if (!sink) throw Error('No output')
