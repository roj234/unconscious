import {cleanJSXText} from "@roj234/shared/strings";
import {immutableObjectMap} from "@roj234/shared/objects";

const ENT = immutableObjectMap({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' });
function decodeEntity(b) {
	if (b.charCodeAt(0) === 35) {
		let hex = b.charCodeAt(1) === 120 || b.charCodeAt(1) === 88;
		let cp = parseInt(b.slice(hex ? 2 : 1), hex ? 16 : 10);
		return cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) ? '\ufffd' : String.fromCodePoint(cp);
	}
	return ENT[b];
}
const decodeEntities = s => {
	let i = s.indexOf('&');
	if (i < 0) return s;

	let out = '', last = 0;
	while (i >= 0) {
		let end = s.indexOf(';', i + 1);
		if (end < 0) end = i + 1;
		else if (end - i < 16) {
			const v = decodeEntity(s.slice(i + 1, end));
			if (v) {
				out += s.slice(last, i) + v;
				last = end + 1;
			}
		}

		i = s.indexOf('&', end + 1);
	}
	return out + s.slice(last);
};

const TAB = 9, LF = 10, CR = 13, SP = 32, DQUOT = 34, SQUOT = 39;
const SLASH = 47, DOT = 46, LT = 60, EQ = 61, GT = 62;

const HOLE = -1;
const EOF = -2;

const textNode = (raw, hasPrev) => decodeEntities(cleanJSXText(raw));

/**
 * @param {string[]} strings
 * @param {Object[]} values
 */
export function jsx(strings, ...values) {
	const holes = values.length;
	let si = 0;
	let i = 0;
	let isFragment;

	const fail = m => {throw new SyntaxError('JSX Parser: '+m+' ('+si+':'+i+')');};

	const peek = () => {
		const s = strings[si];
		return i < s.length ? s.charCodeAt(i) : (si < holes ? HOLE : EOF);
	};

	const skip = () => {
		const s = strings[si];
		while (i < s.length) {
			const c = s.charCodeAt(i);
			if (c !== SP && c !== TAB && c !== LF && c !== CR) return;
			i++;
		}
	};

	const parseChildren = (tagName) => {
		const children = [];
		for (;;) {
			let c = peek();
			if (c === EOF) {
				if (tagName === null) break;
				fail('unterminated <'+tagName+'>');
			}

			if (c === LT) {
				let s = strings[si];
				if (s.charCodeAt(i + 1) === SLASH) {
					if (tagName === null) fail('unexpected closing tag');

					i += 2;
					skip();
					let close = null;
					if (peek() === HOLE) {
						si++;
						i = 0;
						skip();
					}  // </${X}> 不校验
					else {
						s = strings[si];
						let cs = i;
						while (i < s.length) {
							c = s.charCodeAt(i);
							if (c === SP || c === TAB || c === LF || c === CR || c === GT) break;
							i++;
						}
						close = s.slice(cs, i);
						skip();
					}
					if (peek() !== GT) fail('expected ">" closing <'+tagName+'>');
					i++;
					if (close !== null && tagName !== close) {
						fail('expected </'+tagName+'> but got </'+close+'>');
					}
					break;
				}
				children.push(element(tagName));
				continue;
			}

			if (c === HOLE) { children.push(values[si]); si++; i = 0; continue; }

			const next = strings[si], nextClose = next.indexOf('<', i);
			const prevI = i;
			i = nextClose < 0 ? next.length : nextClose;
			const text = textNode(next.slice(prevI, i), children.length > 0);
			if (text) children.push(text);
		}

		return children;
	}

	function element(upper) {
		i++;
		skip();
		let tag, c = peek();

		if (c === GT && upper === null) { i++; tag = null; } // <>
		else if (c === HOLE) { tag = values[si]; si++; i = 0; } // <${C}>
		else if (c === EOF) fail('unexpected EOF');
		else {
			let s = strings[si], st = i;
			while (i < s.length) {
				c = s.charCodeAt(i);
				if (c === SP || c === TAB || c === LF || c === CR ||
					c === LT || c === GT || c === SLASH ||
					c === EQ || c === DQUOT || c === SQUOT) break;
				i++;
			}
			tag = s.slice(st, i);
			if (!tag) fail('empty tag name');
		}

		let props = null, selfClose = false;
		let sep = false; // 上一个属性之后是否要求空白分隔

		if (tag !== null) for (;;) {
			let wsStart = i;
			skip();
			c = peek();
			if (c === EOF) fail('unterminated <'+tag+'>');
			if (c === GT) { i++; break; }
			if (c === SLASH) {
				let s2 = strings[si];
				if (i+1 < s2.length && s2.charCodeAt(i+1) === GT) { i += 2; selfClose = true; break; }
				fail('unexpected "/" in <'+tag+'>');
			}
			if (c === HOLE) fail('unexpected ${} in <'+tag+'>');
			if (c === DQUOT || c === SQUOT) fail('unexpected quote in <'+tag+'>');
			if (c === LT) fail('unexpected "<" in <'+tag+'>');
			// 属性之间/标签名与属性之间必须有空白分隔（<div a="1"b="2"> 视为语法错误）
			if (sep && i === wsStart) fail('expected whitespace before attribute in <'+tag+'>');

			let s = strings[si], st, k;

			// <div ...${props}>
			if (i+3 <= s.length && s.charCodeAt(i) === DOT && s.charCodeAt(i+1) === DOT && s.charCodeAt(i+2) === DOT) {
				i += 3;
				skip();
				if (peek() !== HOLE) fail('expected ${} after "..."');
				let obj = values[si]; si++; i = 0;
				props ??= Object.create(null);
				Object.assign(props, obj);
				sep = true;
				continue;
			}

			st = i; // 属性
			while (i < s.length) {
				c = s.charCodeAt(i);
				if (c === SP || c === TAB || c === LF || c === CR ||
					c === EQ || c === SLASH || c === GT ||
					c === DQUOT || c === SQUOT || c === LT) break;
				i++;
			}
			if (i === st) fail('expected attribute name in <'+tag+'>');
			let name = s.slice(st, i);
			skip();

			let val = true;
			if (peek() === EQ) {
				i++; skip();
				c = peek();
				if (c === DQUOT || c === SQUOT) {
					i++;
					let parts = null, buf = '';
					for (;;) { // 引号可跨 hole
						s = strings[si];
						st = i;
						while (i < s.length && s.charCodeAt(i) !== c) i++;
						if (i > st) buf += s.slice(st, i);
						if (i < s.length) { i++; break; }   // 找到收尾引号
						if (si >= holes) fail('unterminated attribute string');
						if (buf) { (parts || (parts = [])).push(buf); buf = ''; }
						(parts || (parts = [])).push(values[si]);
						si++; i = 0;
					}
					if (buf) (parts || (parts = [])).push(buf);
					if (!parts) val = '';
					else if (parts.length === 1) {
						val = typeof parts[0] === 'string' ? decodeEntities(parts[0]) : parts[0];
					} else {
						for (let j = 0; j < parts.length; j++) {
							let p = parts[j];
							parts[j] = p == null ? '' : (typeof p === 'string' ? decodeEntities(p) : String(p));
						}
						val = parts.join('');
					}
				} else if (c === HOLE) { val = values[si]; si++; i = 0; }
				else fail('expected attribute value for "'+name+'"');
			}
			props ??= Object.create(null);
			props[name] = val;
			sep = true;
		} else {
			isFragment = true;
			return parseChildren("");
		}

		if (selfClose) return {tag, props};
		return {tag, props, children: parseChildren(tag)};
	}

	const children = parseChildren(null);
	return isFragment ? children[0] : children;
}