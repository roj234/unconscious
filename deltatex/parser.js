import {
	accents,
	aliases,
	arrows,
	boxes,
	brackets,
	exceptions,
	fences,
	fonts,
	functions,
	glyphs,
	limits,
	spaces,
	textStyles,
	variants
} from './data.js'

const frame = (row, close, font) => ({
	row,
	close,
	font,
	base: null,
	sub: null,
	sup: null,
	limits: false,
	movable: null,
	table: null
});

const greek = 'ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡϴΣΤΥΦΧΨΩ∇αβγδεζηθικλμνξοπρςστυφχψω∂ϵϑϰϕϱϖ'
const greekBases = new Map([[0x1d400, 0x1d6a8], [0x1d434, 0x1d6e2], [0x1d468, 0x1d71c]])
const negative = /*#__PURE__*/ new Map(/*#__PURE__*/ Array.from('=∈∋⊂⊃⊆⊇≡≤≥<>≈∃∣∥≃∼', (c,i) => [c, '≠∉∌⊄⊅⊈⊉≢≰≱≮≯≉∄∤∦≄≁'[i]]))

const dimension = text => {
	const dim = /^([+-]?(?:\d{1,5}(?:\.\d*)?|\.\d+))(em|ex|mu|pt|px|cm|mm|in)$/.exec(text.trim())
	return dim && (dim[2] === 'mu' ? Number(dim[1]) / 18 + 'em' : dim[1] + dim[2])
};

const compound = {limsup:'lim sup', liminf:'lim inf', injlim:'inj lim', projlim:'proj lim'}
const opSpaces = {',':'\u2009', ':':'\u205f', ';':'\u2005', ' ':'\xa0', quad:'\u2003', qquad:'\u2003\u2003', thinspace:'\u2009', '!':''}

const styled = (font, char) => {
	const base = greekBases.get(font[0])
	if (base && char.length === 1 && greek.includes(char)) return String.fromCodePoint(base + greek.indexOf(char))
	const special = exceptions.get(font[0])?.[char]
	if (special) return special

	const code = char.charCodeAt(0)
	if (code >= 65 && code <= 90) return String.fromCodePoint(font[0] + code - 65)
	if (code >= 97 && code <= 122) return String.fromCodePoint(font[1] + code - 97)
	if (font[2] && /[0-9]/.test(char)) return char.replace(/\d/g, d => String.fromCodePoint(font[2] + Number(d)))
	return char
};

export class MathParser {
	#f;
	#stack;
	#input = '';
	#number = '';
	#shownDigits = 0;
	#command = '';
	#pending = null;
	#comment = false;
	#overflow = false;
	#semantics;
	#source;

	constructor(factory, root, {display = false, annotation = false} = {}) {
		this.#f = factory;
		this.root = root ?? factory.create('math');
		if (display) factory.attr(this.root, 'display', 'block');
		let row = this.root
		if (annotation) {
			this.#source = ''
			this.#semantics = this.#child(row, 'semantics')
			row = this.#child(this.#semantics, 'mrow')
		}
		this.#stack = [frame(row, '', null)]
	}

	write(chunk) {
		if (this.#semantics) this.#source += chunk
		this.#input += chunk;
		this.#scan(false);
		if (this.#number) this.#syncNumber()
		return this.root;
	}

	end(chunk) {
		if (chunk) this.#input += chunk;
		this.#scan(true);
		if (this.#semantics) {
			const node = this.#child(this.#semantics, 'annotation', this.#source + (chunk ?? ''))
			this.#f.attr(node, 'encoding', 'application/x-tex')
			this.#source = this.#semantics = undefined
		}
		this.#stack.length = 0;
		this.#pending = null;
		return this.root
	}

	// Carry unfinished control words and surrogate pairs across arbitrary UTF-16 splits.
	#scan(eof) {
		const s = this.#input
		let i = 0
		while (i < s.length) {
			if (this.#comment) {
				while (i < s.length && s[i] !== '\n' && s[i] !== '\r') i++
				if (i === s.length) break
				this.#comment = false
				i++
				continue
			}

			if (!this.#command && s[i] === '\\') {
				this.#command = '\\'
				i++
			}
			if (this.#command) {
				const start = i
				while (i < s.length && /[a-zA-Z]/.test(s[i])) i++
				this.#command += s.slice(start, i)
				if (i === s.length) break
				if (this.#command.length > 1) {
					this.#token(this.#command)
					this.#command = ''
					continue
				}
			}

			if (!eof && i + 1 === s.length && /[\ud800-\udbff]/.test(s[i])) break
			const char = String.fromCodePoint(s.codePointAt(i))
			i += char.length
			if (!this.#command && char === '%') this.#comment = true
			else this.#token(this.#command + char)
			this.#command = ''
		}

		this.#input = s.slice(i)
		if (!eof) return
		if (this.#command) this.#token(this.#command)
		this.#command = ''
		this.#finishNumber()
		if (this.#pending) this.#resume(null)
	}

	#top() { return this.#stack[this.#stack.length - 1] }

	// A number can span writes. Its node remains the current base until the next token.
	#syncNumber() {
		const value = this.#number
		if (this.#shownDigits === value.length) return

		const ctx = this.#top()
		if (!this.#shownDigits) {
			this.#leaf(ctx, 'mn', value);
		} else {
			const text = ctx.font?.[0] ? styled(ctx.font, value) : value;
			this.#f.setText(ctx.base, text);
		}
		this.#shownDigits = value.length
	}

	#finishNumber() {
		if (!this.#number) return
		this.#syncNumber();
		this.#number = ''
		this.#shownDigits = 0;
	}

	#token(t) {
		if (this.#overflow) return
		if (this.#stack.length > 128) {
			this.#overflow = true
			this.#error(this.#top(), '…')
			return
		}

		if (this.#pending) {
			if (!this.#pending.depth && /^\s$/.test(t)) return
			if (this.#resume(t)) return
		}

		// Keep consumed single-token frames under any arguments they introduce.
		// This also bounds chains like \sqrt\sqrt... with no explicit braces.
		while (this.#top().close === 'done') this.#stack.pop()
		let ctx = this.#top()
		if (ctx.close !== 'arg' && (/^[0-9]$/.test(t) || (t === '.' && this.#number && !this.#number.includes('.')))) {
			this.#number += t
			return
		}
		this.#finishNumber()
		if (/^\s$/.test(t)) return

		// Missing arguments leave their preallocated rows empty, not the surrounding group open.
		while (ctx.close === 'done' || (ctx.close === 'arg' && /^(?:}|&|\\\\|\\end|\\right)$/.test(t))) {
			this.#stack.pop()
			ctx = this.#top()
		}
		if (ctx.close === 'arg') {
			if (t === '{') {
				ctx.close = '}'
				return
			}
			ctx.close = 'done'
		} else if (t === ctx.close) {
			this.#stack.pop()
			return
		}

		if (ctx.table && (t === '&' || t === '\\\\')) {
			if (t === '&') this.#cell(ctx, false)
			else this.#pending = {name:'rowbreak', ctx, text:''}
		} else if (t === '{') {
			this.#stack.push(frame(this.#add(ctx, 'mrow'), '}', ctx.font))
		} else if (t === '_' || t === '^' || t === "'") {
			this.#script(ctx, t)
		} else if (t[0] === '\\') {
			this.#control(ctx, t.slice(1))
		} else if (t === '∶' || t === ':') {
			this.#pending = {name:'colon', ctx, text:t}
		} else if (t === '~') {
			this.#space(ctx, 0.333)
		} else if (/^[0-9]$/.test(t)) {
			this.#leaf(ctx, 'mn', t)
		} else {
			this.#symbol(ctx, t === '-' ? '−' : t === '*' ? '∗' : t)
		}
	}

	#add(ctx, tag, text, movable = false) {
		const node = this.#f.create(tag, text)
		this.#f.append(ctx.row, node)
		ctx.base = node
		ctx.sub = ctx.sup = null
		ctx.limits = movable
		ctx.movable = null
		return node
	}

	#leaf(ctx, tag, value) {
		const font = ctx.font
		const node = this.#add(ctx, tag, font?.[0] ? styled(font, value) : value)
		if (tag === 'mi' && font?.[0] === 0) this.#f.attr(node, 'mathvariant', 'normal')
	}

	#symbol(ctx, glyph) {
		if (/^[\p{L}∂∇∞ℏ]$/u.test(glyph)) this.#leaf(ctx, 'mi', glyph)
		else {
			const big = /^[∑∏∐⋃⋂⋀⋁⨀⨁⨂⨄⨆]$/.test(glyph)
			const node = this.#add(ctx, 'mo', glyph, big)
			if (/^[()[\]{}|‖⌊⌋⌈⌉⟨⟩]$/.test(glyph)) this.#f.attr(node, 'stretchy', 'false')
		}
	}

	#space(ctx, width) {
		this.#f.attr(this.#add(ctx, 'mspace'), 'width', width + 'em')
	}

	#script(ctx, t) {
		if (!ctx.base) this.#add(ctx, 'mrow')
		const key = t === '_' ? 'sub' : 'sup'
		if (ctx[key]) {
			if (t === "'") this.#f.append(ctx.sup, this.#f.create('mo', '′'))
			else this.#error(ctx, t)
			return
		}

		if (ctx.limits && ctx.movable != null && !ctx.sub && !ctx.sup) {
			this.#f.attr(ctx.base, 'movablelimits', String(ctx.movable))
		}

		const slot = ctx[key] = this.#f.create('mrow')
		const tag = ctx.limits ? (ctx.sub ? ctx.sup ? 'munderover' : 'munder' : 'mover')
			: (ctx.sub ? ctx.sup ? 'msubsup' : 'msub' : 'msup')
		const node = this.#f.create(tag)
		this.#f.replaceLast(ctx.row, node)
		this.#f.append(node, ctx.base)
		if (ctx.sub) this.#f.append(node, ctx.sub)
		if (ctx.sup) this.#f.append(node, ctx.sup)

		if (t === "'") this.#f.append(slot, this.#f.create('mo', '′'))
		else this.#stack.push(frame(slot, 'arg', ctx.font))
	}

	#child(parent, tag, text) {
		const child = this.#f.create(tag, text)
		this.#f.append(parent, child)
		return child
	}

	#pair(ctx, node, reversed) {
		const a = frame(this.#child(node, 'mrow'), 'arg', ctx.font)
		const b = frame(this.#child(node, 'mrow'), 'arg', ctx.font)
		if (reversed) this.#stack.push(a, b)
		else this.#stack.push(b, a)
	}

	#error(ctx, text) {
		const node = this.#add(ctx, 'merror')
		//this.#f.attr(node, 'mathcolor', '#c62828')
		this.#child(node, 'mtext', text)
	}

	#control(ctx, name) {
		if (name === 'Bbb') name = 'mathbb'
		if (name === 'cfrac') name = 'dfrac'
		if (name === 'vcentcolon') {
			this.#pending = {name:'colon', ctx, text:'∶'}
		} else if (name === 'hline' && ctx.table) {
			if (!ctx.line) this.#f.attr(ctx.tr, 'style', 'background:linear-gradient(currentColor,currentColor) top/100% 1px no-repeat')
			ctx.line = true
		} else if (name === 'substack') {
			this.#environment(ctx, name)
			this.#top().close = 'arg'
		} else if (/^(mod|bmod|pmod|pod)$/.test(name)) {
			const row = this.#add(ctx, 'mrow')
			const parens = name.startsWith('p')
			if (name !== 'bmod') this.#f.attr(this.#child(row, 'mspace'), 'width', '1em')
			if (parens) this.#child(row, 'mo', '(')
			if (name !== 'pod') {
				const op = this.#child(row, 'mo', 'mod')
				this.#f.attr(op, 'lspace', name === 'bmod' ? '0.22em' : '0em')
				this.#f.attr(op, 'rspace', '0.22em')
			}
			if (parens) {
				this.#stack.push(frame(this.#child(row, 'mrow'), 'arg', ctx.font))
				this.#child(row, 'mo', ')')
			}
		} else if (name === 'scriptstyle' || name === 'scriptscriptstyle') {
			this.#declaration(ctx, 'scriptlevel', name === 'scriptstyle' ? '1' : '2')
			this.#f.attr(ctx.row, 'displaystyle', 'false')
		} else if (name === 'limits' || name === 'nolimits') {
			ctx.limits = name === 'limits'
			ctx.movable = false
		} else if (/^[dt]?(frac|binom)$/.test(name)) {
			const binom = name.endsWith('binom')
			const outer = this.#add(ctx, binom ? 'mrow' : 'mfrac')
			if (binom) this.#child(outer, 'mo', '(')
			const node = binom ? this.#child(outer, 'mfrac') : outer
			if (binom) {
				this.#f.attr(node, 'linethickness', '0')
				this.#child(outer, 'mo', ')')
			}
			if (name[0] === 'd' || name[0] === 't') this.#f.attr(outer, 'displaystyle', String(name[0] === 'd'))
			this.#pair(ctx, node, false)
		} else if (name === 'overset' || name === 'underset' || name === 'stackrel') {
			this.#pair(ctx, this.#add(ctx, name === 'underset' ? 'munder' : 'mover'), true)
		} else if (accents[name]) {
			const under = name.startsWith('under')
			const node = this.#add(ctx, under ? 'munder' : 'mover', null, name.endsWith('brace'))
			this.#f.attr(node, under ? 'accentunder' : 'accent', 'true')
			const slot = this.#child(node, 'mrow')
			this.#child(node, 'mo', accents[name])
			this.#stack.push(frame(slot, 'arg', ctx.font))
		} else if (brackets[name]) {
			const row = this.#add(ctx, 'mrow')
			const [left, right] = brackets[name]
			this.#child(row, 'mo', left)
			this.#stack.push(frame(this.#child(row, 'mrow'), 'arg', ctx.font))
			this.#child(row, 'mo', right)
		} else if (variants[name]) {
			const node = this.#add(ctx, name === 'varlimsup' ? 'mover' : 'munder', null, true)
			this.#child(node, 'mo', 'lim')
			this.#child(node, 'mo', variants[name])
		} else if (boxes[name]) {
			const row = this.#add(ctx, 'mrow', null, name === 'mathop')
			this.#f.attr(row, 'style', boxes[name])
			this.#stack.push(frame(row, 'arg', ctx.font))
		} else if (/^[hv]?phantom$/.test(name) || /^math[clr]lap$/.test(name)) {
			let node = this.#add(ctx, name === 'phantom' ? 'mphantom' : 'mpadded')
			if (name !== 'phantom') {
				if (name === 'hphantom') {
					this.#f.attr(node, 'height', '0')
					this.#f.attr(node, 'depth', '0')
				} else {
					this.#f.attr(node, 'width', '0')
				}
				if (name.endsWith('phantom')) node = this.#child(node, 'mphantom')
				else if (name !== 'mathrlap') {
					node = this.#child(node, 'mrow')
					this.#f.attr(node, 'style', 'transform:translateX(' + (name === 'mathclap' ? '-50%' : '-100%') + ')')
				}
			}
			this.#stack.push(frame(node, 'arg', ctx.font))
		} else if (fonts[name]) {
			this.#stack.push(frame(this.#add(ctx, 'mrow'), 'arg', fonts[name]))
		} else if (arrows[name] || textStyles[name] || /^(smash|kern|mkern|hspace|rule|raisebox|color|textcolor|colorbox|fcolorbox|sqrt|left|right|middle|begin|end|text|mbox|not|tag|operatorname|[bB]igg?[lrm]?)$/.test(name)) {
			this.#pending = {name, ctx, depth:0, text:''}
		} else if (functions.has(name)) {
			this.#add(ctx, 'mo', compound[name] ?? name, limits.has(name))
			if (ctx.limits) ctx.movable = true
		} else if (spaces[name] != null) {
			this.#space(ctx, spaces[name])
		} else if (aliases[name] || glyphs[name]) {
			this.#symbol(ctx, aliases[name] || glyphs[name])
		} else if (name === 'displaystyle' || name === 'textstyle') {
			this.#declaration(ctx, 'displaystyle', String(name === 'displaystyle'))
		} else {
			this.#error(ctx, '\\' + name)
		}
	}

	#declaration(ctx, key, value) {
		if ((ctx.styles ?? 0) >= 32) return
		ctx.styles = (ctx.styles ?? 0) + 1
		ctx.row = this.#child(ctx.row, 'mrow')
		this.#f.attr(ctx.row, key, value)
		ctx.base = null
	}

	// Return false to replay a lookahead token through the normal grammar.
	#resume(t) {
		const p = this.#pending
		const {name, ctx} = p
		this.#pending = null
		if (name === 'colon') {
			this.#symbol(ctx, t === '=' ? '≔' : p.text)
			return t === '='
		}
		if (name === 'rowbreak') {
			if (!p.option && t === '[') {
				p.option = true
				this.#pending = p
				return true
			}
			if (p.option && t && t !== ']' && p.text.length < 24 && /^[a-z0-9+.\-]$/i.test(t)) {
				p.text += t
				this.#pending = p
				return true
			}
			ctx.gap = p.option && dimension(p.text)
			this.#cell(ctx, true)
			if (p.option && !ctx.gap) this.#error(ctx, '[' + p.text + (t === ']' ? ']' : ''))
			return p.option && t === ']'
		}
		if (name === 'not') {
			const glyph = t?.startsWith('\\') ? glyphs[t.slice(1)] : t
			if (!glyph || /^(?:[{}&_^]|\\\\|\\end|\\right)$/.test(t)) {
				this.#error(ctx, '\\not')
				return false
			}
			this.#add(ctx, 'mo', negative.get(glyph) ?? glyph + '\u0338')
			return true
		}
		if (arrows[name]) {
			const lower = t === '['
			const node = this.#add(ctx, lower ? 'munderover' : 'mover')
			this.#f.attr(this.#child(node, 'mo', arrows[name]), 'stretchy', 'true')
			const label = close => {
				const row = this.#child(node, 'mrow')
				this.#f.attr(this.#child(row, 'mspace'), 'width', '0.3em')
				const slot = frame(this.#child(row, 'mrow'), close, ctx.font)
				this.#f.attr(this.#child(row, 'mspace'), 'width', '0.3em')
				return slot
			}
			const below = lower && label(']')
			this.#stack.push(label('arg'))
			if (lower) this.#stack.push(below)
			return lower
		}
		if ((name === 'operatorname' || name === 'tag') && !p.star && !p.depth && t === '*') {
			p.star = true
			this.#pending = p
			return true
		}

		if (name === 'smash') {
			if (!p.option && t === '[') {
				p.option = true
				this.#pending = p
				return true
			}
			if (p.option && t && t !== ']' && /^[bt]$/.test(t)) {
				p.text += t
				this.#pending = p
				return true
			}
			const node = this.#add(ctx, 'mpadded')
			if (p.text !== 'b') this.#f.attr(node, 'height', '0')
			if (p.text !== 't') this.#f.attr(node, 'depth', '0')
			this.#stack.push(frame(node, 'arg', ctx.font))
			return p.option && t === ']'
		}
		if ((name === 'kern' || name === 'mkern') && !p.depth && t !== '{') {
			if (t && /^[+\-.0-9a-z]$/.test(t) && p.text.length < 24) {
				p.text += t
				if (!/[a-z]{2}$/.test(p.text)) {
					this.#pending = p
					return true
				}
			} else {
				this.#error(ctx, '\\' + name + p.text)
				return false
			}
			t = null
		}
		if (name === 'sqrt') {
			if (t === '[') {
				this.#pair(ctx, this.#add(ctx, 'mroot'), true)
				this.#top().close = ']'
				return true
			}
			this.#stack.push(frame(this.#add(ctx, 'msqrt'), 'arg', ctx.font))
			return false
		}

		if (/^[bB]ig/.test(name)) {
			if (t && t !== '.') {
				const glyph = t[0] === '\\' ? aliases[t.slice(1)] ?? glyphs[t.slice(1)] ?? t : t
				const node = this.#add(ctx, 'mo', glyph)
				const size = ({big:'1.2em', Big:'1.8em', bigg:'2.4em', Bigg:'3em'})[name.replace(/[lrm]$/, '')]
				this.#f.attr(node, 'stretchy', 'true')
				this.#f.attr(node, 'minsize', size)
				this.#f.attr(node, 'maxsize', size)
			}
			return true
		}

		if (name === 'left' || name === 'right' || name === 'middle') {
			const row = name === 'left' ? this.#add(ctx, 'mrow') : ctx.row
			if (t && t !== '.') {
				const glyph = t[0] === '\\' ? aliases[t.slice(1)] ?? glyphs[t.slice(1)] ?? t : t
				this.#f.attr(this.#child(row, 'mo', glyph), 'stretchy', 'true')
			}
			if (name === 'left') this.#stack.push(frame(row, 'right', ctx.font))
			else if (name === 'right' && ctx.close === 'right') this.#stack.pop()
			else ctx.base = null
			return true
		}

		if (t === '{') p.depth++
		else if (t === '}' && p.depth) p.depth--
		else if (t != null) p.text += /^\\[{}%$&#_]$/.test(t) ? t[1] : t
		if (p.depth && t != null) {
			this.#pending = p
			return true
		}

		const text = p.text
		if (/^(kern|mkern|hspace|rule|raisebox)$/.test(name)) {
			const size = dimension(text)
			if (!size) this.#error(ctx, '\\' + name + '{' + text + '}')
			else {
				if (name === 'rule' && !p.width) this.#pending = {...p, width:size, text:''}
				else if (name === 'rule') {
					const node = this.#add(ctx, 'mspace')
					this.#f.attr(node, 'width', p.width)
					this.#f.attr(node, 'height', size)
					this.#f.attr(node, 'style', 'background:currentColor')
				} else if (name === 'raisebox') {
					const node = this.#add(ctx, 'mpadded')
					this.#f.attr(node, 'voffset', size)
					this.#stack.push(frame(node, 'arg', ctx.font))
				} else if (size.startsWith('-')) this.#f.attr(this.#add(ctx, 'mspace'), 'style', 'margin-right:' + size)
				else this.#f.attr(this.#add(ctx, 'mspace'), 'width', size)
			}
		} else if (name === 'pairs') {
			// alignedat uses explicit & separators, not the pair count, for layout.
			if (!/^\d+$/.test(text)) this.#error(ctx, text)
		} else if (name === 'color' || name === 'textcolor' || name === 'colorbox' || name === 'fcolorbox') {
			const color = text.trim()
			// Never interpolate arbitrary TeX into CSS. Prefer named colors over bare hex.
			const value = /^[a-zA-Z]{1,32}$/.test(color) ? color
				: /^#?(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(color) ? '#' + color.replace(/^#/, '') : null
			if (!value) return true
			if (name === 'fcolorbox' && !p.border) this.#pending = {...p, border:value, text:''}
			else if (name === 'color') this.#declaration(ctx, 'style', 'color:' + value)
			else {
				const row = this.#add(ctx, 'mrow')
				this.#f.attr(row, 'style', (p.border ? 'border:1px solid '+p.border+';padding:0.15em;' : '') + (name.endsWith('box') ? 'background-color:' : 'color:') + value)
				this.#stack.push(frame(row, 'arg', ctx.font))
			}
		} else if (name === 'tag') {
			this.#space(ctx, 2)
			this.#add(ctx, 'mtext', p.star ? text : '(' + text + ')')
		} else if (name === 'begin') {
			const env = text.replace(/\*$/, '')
			if (fences[env] == null) this.#error(ctx, `\\begin{${text}}`)
			else this.#environment(ctx, env)
		} else if (name === 'end') {
			if (ctx.table && ctx.env === text.replace(/\*$/, '')) this.#stack.pop()
			else this.#error(ctx, `\\end{${text}}`)
		} else if (name === 'columns') {
			ctx.columns = text.replace(/[^lrc]/g, '')
			ctx.rules = new Set()
			let col = 0
			for (const c of text) {
				if (c === '|') ctx.rules.add(col)
				else if (/[lrc]/.test(c)) col++
			}
			this.#align(ctx)
		} else {
			const operator = name === 'operatorname'
			const content = operator ? text.replace(/\\(thinspace|qquad|quad|[,;:! ])/g, (_, key) => opSpaces[key])
				: text.replace(/^ +| +$/g, spaces => '\xa0'.repeat(spaces.length))
			const node = this.#add(ctx, operator ? 'mo' : 'mtext', content, !!p.star)
			if (p.star) ctx.movable = true
			if (textStyles[name]) this.#f.attr(node, 'style', textStyles[name])
		}
		return true
	}

	#environment(parent, env) {
		const pair = fences[env]
		const row = this.#add(parent, 'mrow')
		if (pair[0]) this.#child(row, 'mo', pair[0])
		const ctx = frame(null, 'end', parent.font)
		ctx.table = this.#child(row, 'mtable')
		ctx.env = env
		if (env === 'smallmatrix' || env === 'substack' || env === 'subarray') {
			this.#f.attr(ctx.table, 'scriptlevel', '1')
			this.#f.attr(ctx.table, 'displaystyle', 'false')
			this.#f.attr(ctx.table, 'style', 'border-spacing:0.25em 0.08em')
		}
		if (!/^(smallmatrix|substack|subarray)$/.test(env)) this.#f.attr(ctx.table, 'style', 'border-spacing:0')
		if (env === 'dcases') this.#f.attr(ctx.table, 'displaystyle', 'true')
		if (pair[1]) this.#child(row, 'mo', pair[1])

		this.#stack.push(ctx)
		this.#cell(ctx, true)
		if (env === 'alignedat' || env === 'alignat') this.#pending = {name:'pairs', ctx, depth:0, text:''}
		if (env === 'array' || env === 'subarray') this.#pending = {name:'columns', ctx, depth:0, text:''}
	}

	#cell(ctx, newline) {
		if (newline) {
			ctx.tr = this.#child(ctx.table, 'mtr')
			ctx.col = 0
			ctx.line = false
		} else ctx.col++

		ctx.styles = 0
		ctx.row = this.#child(ctx.tr, 'mtd')
		ctx.base = null
		if (ctx.columns != null || !/^(array|subarray)$/.test(ctx.env)) this.#align(ctx)
	}

	#align(ctx) {
		let align = ctx.columns?.[ctx.col]
		const aligned = /^(alignedat|alignat|aligned|align|split)$/.test(ctx.env)
		if (aligned) align = ctx.col % 2 ? 'l' : 'r'
		if (ctx.env.endsWith('cases')) align = 'l'

		const styles = []

		const small = /^(smallmatrix|substack|subarray)$/.test(ctx.env)
		const top = small ? '.08em' : '.26em'
		const horizontal = aligned || small ? '0' : '.5em'
		styles.push(`padding:${ctx.gap ? `calc(${top} + ${ctx.gap})` : top} ${horizontal} ${top}`)

		if (aligned && ctx.col % 2) this.#child(ctx.row, 'mrow')
		if (aligned && ctx.col && !(ctx.col % 2) && !ctx.env.endsWith('at')) styles.push('padding-left:2em')
		if (align === 'l' || align === 'r') styles.push(align === 'l' ? 'text-align:left' : 'text-align:right')

		if (ctx.rules?.has(ctx.col)) styles.push('border-left:1px solid')
		if (ctx.col + 1 === ctx.columns?.length && ctx.rules?.has(ctx.col + 1)) styles.push('border-right:1px solid')

		if (styles.length) this.#f.attr(ctx.row, 'style', styles.join(';'))
	}
}
