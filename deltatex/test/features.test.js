import test from 'node:test'
import assert from 'node:assert/strict'
import {mathMLFactory, MathParser, serialize, toMathML} from '../index.js'

test('annotated stream preserves source and presentation nodes', () => {
 const src = String.raw`{\color{red}a+b}+\textcolor{#08c}{c}<d&`
 const p = new MathParser(mathMLFactory, null, {annotation:true})
 for (const c of src.slice(0,-1)) p.write(c)
 const before = serialize(p.root)
 assert.ok(!before.includes('annotation'))
 const out = serialize(p.end('&'))
 assert.equal(out,toMathML(src,{annotation:true}))
 assert.ok(out.endsWith('<annotation encoding="application/x-tex">'+src.slice(0,-3)+'&lt;d&amp;</annotation></semantics></math>'))
 assert.ok(!toMathML(src).includes('semantics'))
})
test('color scopes, invalid CSS and right cases', () => {
 assert.match(toMathML('\\color{red}{x}+y'),/color:red.*<mi>y<\/mi><\/mrow><\/math>/)
 assert.match(toMathML('\\textcolor{#abc}{x}+y'),/color:#abc"><mi>x<\/mi><\/mrow><mo>\+/)
 assert.match(toMathML('\\colorbox{blue}{x}'),/background-color:blue/)
 assert.equal(toMathML('\\color{red;display:none}x'),toMathML('x'))
 assert.match(toMathML('\\begin{rcases}x\\end{rcases}'),/<\/mtable><mo>}<\/mo>/)
})

test('extended commands work across arbitrary stream boundaries', () => {
 const tex = String.raw
 for (const [src, expected] of [
  [tex`\boldsymbol{\alpha\theta\Sigma}`, /𝜶.*𝜽.*𝜮/],
  [tex`\mathbf{\beta}`, /𝛃/],
  [tex`A\xrightarrow[g]{f}B`, /<munderover>.*⟶.*>g<.*>f<.*<\/munderover><mi>B/],
  [tex`\xleftarrow{a}`, /<mover>.*⟵.*>a</],
  [tex`\not\in\not=\not\subset\not\equiv`, /∉.*≠.*⊄.*≢/],
  [tex`\not\to`, /↛/],
  [tex`\sum_{\substack{i=1\\j=2}}x`, /<mtable .*<\/mtr><mtr>.*<\/mtable>.*<\/munder><mi>x/],
  [tex`\begin{subarray}{l}a\\b\end{subarray}`, /scriptlevel="1".*text-align:left/],
  [tex`\begin{smallmatrix}a&b\end{smallmatrix}`, /scriptlevel="1".*border-spacing/],
  [tex`a\bmod b\mod c\pmod{n}\pod{3}`, />mod<.*>mod<.*>mod<.*>n<.*>3</],
  [tex`x\tag{1}\tag*{A}`, /<mtext>\(1\)<\/mtext>.*<mtext>A<\/mtext>/],
  [tex`{\scriptstyle x}{\scriptscriptstyle y}`, /scriptlevel="1".*scriptlevel="2"/]
 ]) {
  const out = toMathML(src)
  assert.match(out, expected, src + ': ' + out)
  for (let i=0; i<=src.length; i++) {
   const p = new MathParser(mathMLFactory)
   p.write(src.slice(0,i))
   assert.equal(serialize(p.end(src.slice(i))),out)
  }
 }
})

test('extra commands and error nodes survive character streaming', () => {
 const t = String.raw
 for (const [src, pattern] of [
  [t`\cfrac{1}{\Bbb{R}}`, /mfrac displaystyle="true".*ℝ/],
  [t`\xrightleftharpoons[b]{a}`, /munderover.*⇌.*>b<.*>a</],
  [t`\bra{x}\ket{y}`, /⟨.*x.*\|.*\|.*y.*⟩/],
  [t`\hphantom{x}\smash[b]{y}`, /height="0" depth="0".*mphantom.*mpadded depth="0"/],
  [t`\kern1em A\mkern6mu B`, /width="1em".*A.*width="0\.333.*B/],
  [t`\rule{2em}{1pt}\fcolorbox{red}{blue}{a}`, /width="2em" height="1pt".*solid red.*background-color:blue/],
  [t`\begin{array}{c|r}a&b\\\hline c&d\end{array}`, /border-left.*linear-gradient.*border-left/],
  [t`\begin{oops}x\end{oops}`, /merror.*begin.*<mi>x.*merror.*end/],
  [t`\hspace{1em;color:red}`, /<merror>/],
  [t`\unknown{x}`, /<merror>.*<mtext>\\unknown<\/mtext><\/merror><mrow>/]
 ]) {
  const p = new MathParser(mathMLFactory)
  for (const ch of src) p.write(ch)
  const out = serialize(p.end())
  assert.equal(out, toMathML(src))
  assert.match(out, pattern)
 }
})

test('operator spacing, row dimensions and compound relations are chunk independent', () => {
 const t = String.raw
 for (const [src, pattern] of [
  [t`\operatorname*{arg\,max}_x`, /arg\u2009max/],
  [t`\limsup\liminf\injlim\projlim`, /lim\s+sup.*lim\s+inf.*inj\s+lim.*proj\s+lim/],
  [t`\textnormal{if } x`, /if\xa0<\/mtext>/],
  [t`a\vcentcolon=b∶=c:=d`, /<mo>≔<\/mo>.*<mo>≔<\/mo>.*<mo>≔<\/mo>/],
  [t`\begin{array}{cc}a&b\\[1em]c&d\end{array}`, /calc\(.*\+ 1em\).*c<.*calc\(.*\+ 1em\).*d</],
  [t`\begin{alignedat}{2}a&=b&c&=d\end{alignedat}`, /text-align:left.*<mrow><\/mrow><mo>=/]
 ]) {
  const expected = toMathML(src)
  assert.match(expected, pattern)
  for (let i=0; i<=src.length; i++) {
   const parser = new MathParser(mathMLFactory)
   parser.write(src.slice(0,i))
   assert.equal(serialize(parser.end(src.slice(i))),expected)
  }
 }
})
