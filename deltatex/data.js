import {symbols} from './symbols.js'
import {immutableObjectMap} from "@roj234/shared/objects";

export const glyphs = symbols;
export const functions = /*#__PURE__*/ new Set(/*#__PURE__*/ ('sin cos tan cot sec csc arcsin arccos arctan sinh cosh tanh coth ' +
	'log ln lg exp arg deg dim hom ker Pr det gcd lim limsup liminf max min inf sup injlim projlim').split(' '));
export const limits = /*#__PURE__*/ new Set('Pr det gcd lim limsup liminf max min inf sup injlim projlim'.split(' '));
export const spaces =  immutableObjectMap({
	',':0.167, thinspace:0.167, ':':0.222, '>':0.222,
	';':0.278, '!':-0.167, ' ':0.333, space:0.333, quad:1, qquad:2, enspace:0.5
});
export const accents = immutableObjectMap({
	hat:'^', widehat:'^', tilde:'~', widetilde:'~',
	bar:'¯', overline:'¯', underline:'_', vec:'→', dot:'˙', ddot:'¨', dddot:'⃛',
	acute:'´', grave:'`', check:'ˇ', widecheck:'ˇ', overgroup:'⏠', undergroup:'⏡',
	overlinesegment:'¯', underlinesegment:'_', breve:'˘', overbrace:'⏞', underbrace:'⏟',
	overrightarrow:'→', overleftarrow:'←', overleftrightarrow:'↔', underrightarrow:'→'
});
export const fences =  immutableObjectMap({
	pmatrix:'()', bmatrix:'[]', Bmatrix:'{}',
	vmatrix:'||', Vmatrix:'‖‖', cases:'{', dcases:'{', rcases:['','}'], matrix:'', smallmatrix:'',
	subarray:'', substack:'',
	alignedat:'', alignat:'', aligned:'', align:'', split:'', gathered:'', gather:'', array:'', equation:''
});

// Unicode Mathematical Alphanumeric Symbols: capital A, lowercase a, digit 0.
export const fonts = immutableObjectMap({
	mathrm:[0,0], mathit:[0x1d434,0x1d44e],
	mathbf:[0x1d400,0x1d41a,0x1d7ce], mathbb:[0x1d538,0x1d552,0x1d7d8],
	mathcal:[0x1d49c,0x1d4b6], mathscr:[0x1d49c,0x1d4b6], mathfrak:[0x1d504,0x1d51e],
	mathsf:[0x1d5a0,0x1d5ba,0x1d7e2], mathtt:[0x1d670,0x1d68a,0x1d7f6],
	boldsymbol:[0x1d468,0x1d482], bm:[0x1d468,0x1d482]
});
export const exceptions = /*#__PURE__*/ new Map([
	[0x1d538,{C:'ℂ', H:'ℍ', N:'ℕ', P:'ℙ', Q:'ℚ', R:'ℝ', Z:'ℤ'}],
	[0x1d49c,{B:'ℬ', E:'ℰ', F:'ℱ', H:'ℋ', I:'ℐ', L:'ℒ', M:'ℳ', R:'ℛ', e:'ℯ', g:'ℊ', o:'ℴ'}],
	[0x1d504,{C:'ℭ', H:'ℌ', I:'ℑ', R:'ℜ', Z:'ℨ'}], [0x1d434,{h:'ℎ'}]
]);

export const arrows = immutableObjectMap({
	xrightarrow:'⟶', xleftarrow:'⟵', xleftrightarrow:'⟷', xRightarrow:'⟹', xLeftarrow:'⟸', xLeftrightarrow:'⟺',
	xmapsto:'⟼', xhookrightarrow:'↪', xhookleftarrow:'↩', xtwoheadrightarrow:'↠', xtwoheadleftarrow:'↞',
	xrightleftharpoons:'⇌', xleftrightharpoons:'⇋', xrightleftarrows:'⇄', xleftrightarrows:'⇆',
	xrightharpoonup:'⇀', xrightharpoondown:'⇁', xleftharpoonup:'↼', xleftharpoondown:'↽', xlongequal:'='
})
export const brackets = immutableObjectMap({bra:'⟨|', ket:'|⟩', braket:'⟨⟩', Braket:'⟨⟩', Set:'{}', set:'{}'})
export const variants = immutableObjectMap({varliminf:'_', varlimsup:'¯', varinjlim:'→', varprojlim:'←'})
export const aliases = immutableObjectMap({llbracket:'⟦', rrbracket:'⟧', coloneqq:'≔', eqqcolon:'≕', vcentcolon:'∶', idotsint:'∫⋯∫'})
const strike = dir => `linear-gradient(to ${dir},transparent calc(50% - .035em),currentColor calc(50% - .025em) calc(50% + .025em),transparent calc(50% + .035em))`
const cancel = 'padding:.22em .12em;background:'
export const boxes = immutableObjectMap({
	angl:'border-top:1px solid;border-right:1px solid;padding:0.08em', boxed:'border:1px solid;padding:0.15em',
	cancel:cancel+strike('bottom right'), bcancel:cancel+strike('top right'),
	xcancel:cancel+strike('bottom right')+','+strike('top right'), sout:'text-decoration:line-through',
	pmb:'text-shadow:0.035em 0 currentColor', mathrel:'padding-inline:0.278em', mathbin:'padding-inline:0.222em',
	mathinner:'padding-inline:0.167em', mathop:'padding-inline:0.167em', mathord:'padding:0'
})
export const textStyles = immutableObjectMap({
	textbf:'font-weight:bold', textit:'font-style:italic', textsf:'font-family:sans-serif', texttt:'font-family:monospace',
	textnormal:'font-style:normal;font-weight:normal', textrm:'font-family:serif'
})
