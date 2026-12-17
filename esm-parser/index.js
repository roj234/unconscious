import {locate} from '@roj234/shared/strings';
import {immutableObjectMap} from "@roj234/shared/objects";

export class ESMParseError extends SyntaxError {
	constructor(message, code, offset) {
		super(`${message}\n` + locate(code, offset));
		this.name = 'ESMParseError';
		this.offset = offset;
	}
}

// 热路径只取 token 的类别和必要的上下文，不构建 token 列表或 AST。
const LINE = /[\r\n\u2028\u2029]/g;
const HAS_LINE = /[\r\n\u2028\u2029]/;
const SPACE = /\s/u;
const TEMPLATE = /[`\\]|\$\{/g;
const IDENTIFIER = /[$_\p{ID_Start}][$\u200C\u200D\p{ID_Continue}]*/uy;
const IDENTIFIER1 = /^[$_\p{ID_Start}][$\u200C\u200D\p{ID_Continue}]*$/u;
const ESCAPED_ID = /(?:[$\u200C\u200D\p{ID_Continue}]|\\u(?:[\da-fA-F]{4}|\{[\da-fA-F]+\}))+/uy;
const NUMBER = /(?:0[xX][\da-fA-F_]+n?|0[bB][01_]+n?|0[oO][0-7_]+n?|(?:[\d_]+(?:\.[\d_]*)?|\.[\d_]+)(?:[eE][+-]?[\d_]+)?n?)/y;
const VAR = /^(?:var|let|const)$/;
const DECL = /^(?:async|function|class|var|let|const)$/;
const CONTROL = /^(?:if|while|for|with|switch|catch)$/;
const BEFORE_EXPR = /^(?:return|throw|case|typeof|void|delete|new|in|instanceof|await|yield|extends|else|do|default|debugger|break|continue|function|class|const|var)$/;

const WS = 1, ID = 2, DIGIT = 4, FLAG = 8;
const traits = new Uint8Array(128);
for (const [chars, bit] of [[' \t\v\f\r\n', WS], ['abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_$', ID], ['0123456789', DIGIT], ['dgimsuvy', FLAG]]) {
	for (const c of chars) traits[c.charCodeAt(0)] |= bit;
}
const isLine = c => c === 10 || c === 13 || c === 0x2028 || c === 0x2029;
const map = immutableObjectMap({n:'\n', r:'\r', t:'\t', v:'\v', f:'\f', b:'\b', 0:'\0'});

// / 的词法目标：刚读完操作数、需要表达式、暂不确定。未知不能降级成任一读法。
const VALUE = 0, EXPR = 1, UNKNOWN = 2;
// 普通括号直接存右括号字符码，特殊括号存用途。
const HEAD = 1, FOR = 2, DYNAMIC = 3, SUBST = 4, BLOCK = 5, OBJECT = 6, CLASS = 7;
const CLOSE = [0, 41, 41, 41, 125, 125, 125, 125];

/** 扫描标准 JS 模块，返回的区间始终指向原始字符串。 */
export function parseModule(code) {
	const length = code.length;
	const nodes = [], stack = [], dynamic = [];
	let i = 0, depth = 0, goal = EXPR, prev = '', lastEnd = 0;
	let pending = null, binding = false, bodies = 0, bareBinding = false;
	const variables = []; // 各层 let/var 的声明列表；逗号后可以再次出现无初始化器的名字。
	// 顶层的函数/类声明在 } 处结束；作为初始化表达式时还可以继续运算。
	let declarationBody = false;
	const fail = (message, at = i) => { throw new ESMParseError(message, code, at); };

	const lineEnd = at => {
		LINE.lastIndex = at;
		return LINE.test(code) ? LINE.lastIndex - 1 : length;
	};
	const nextToken = p => {
		while (p < length) {
			const c = code.charCodeAt(p);
			if (traits[c] & WS || c > 127 && SPACE.test(code[p])) p++;
			else if (c === 47 && code[p + 1] === '/') p = lineEnd(p + 2);
			else if (c === 47 && code[p + 1] === '*') {
				const end = code.indexOf('*/', p + 2);
				if (end < 0) fail('未闭合的块注释', p);
				p = end + 2;
			} else break;
		}
		return p;
	};

	// esbuild 默认会把非 ASCII 的名字输出成 Unicode 转义。
	const escapedName = at => {
		ESCAPED_ID.lastIndex = at;
		if (!ESCAPED_ID.test(code)) fail('无效的标识符转义', at);
		const name = code.slice(at, i = ESCAPED_ID.lastIndex).replace(/\\u(\{[\da-fA-F]+\}|[\da-fA-F]{4})/g, (_, hex) => {
			const cp = parseInt(hex[0] === '{' ? hex.slice(1, -1) : hex, 16);
			if (cp > 0x10ffff) fail('无效的 Unicode 码点', at);
			return String.fromCodePoint(cp);
		});
		if (!IDENTIFIER1.test(name) || code[i] === '\\') fail('无效的标识符转义', at);
		return name;
	};
	const readIdentifier = () => {
		IDENTIFIER.lastIndex = i = nextToken(i);
		if (code[i] === '\\') return escapedName(i);
		if (!IDENTIFIER.test(code)) return null;
		return code[IDENTIFIER.lastIndex] === '\\' ? escapedName(i) : code.slice(i, i = IDENTIFIER.lastIndex);
	};
	const matchString = (quote, from) => {
		for (let p = from + 1; p < length; p++) {
			const c = code.charCodeAt(p);
			if (c === quote) return p + 1;
			if (c === 92) {
				if (code.charCodeAt(++p) === 13 && code.charCodeAt(p + 1) === 10) p++;
			} else if (c === 10 || c === 13) break;
		}
		fail('未闭合的字符串字面量', from);
	};
	// 仅对需要返回的字符串解码。JS 的转义（包括续行）不等同于 JSON。
	const readString = () => {
		const at = nextToken(i), quote = code.charCodeAt(at);
		if (quote !== 39 && quote !== 34) return null;
		i = matchString(quote, at);
		const raw = code.slice(at + 1, i - 1);
		if (!raw.includes('\\')) return raw;
		return raw.replace(/\\(\r\n|x[\da-fA-F]{2}|u(?:[\da-fA-F]{4}|\{[\da-fA-F]+\})|[\s\S])/g, (_, esc, pos) => {
			if (isLine(esc.charCodeAt(0))) return '';
			if (esc[0] === 'u' || esc[0] === 'x') {
				const n = parseInt(esc[1] === '{' ? esc.slice(2, -1) : esc.slice(1), 16);
				if (!(n <= 0x10ffff)) fail('无效的字符串转义', at + 1 + pos);
				return String.fromCodePoint(n);
			}
			if (/[1-9]/.test(esc) || esc === '0' && /\d/.test(raw[pos + 2])) fail('无效的数字转义', at + 1 + pos);
			return map[esc] ?? esc;
		});
	};

	const readPunctuation = char => {
		const at = nextToken(i);
		if (code[at] !== char) return false;
		i = at + 1;
		return true;
	};

	const readStringRequired = () => readString() ?? fail('期望字符串');
	const readIdentifierRequired = () => readIdentifier() ?? fail('期望标识符');

	/** `from '…'` → 模块说明符 */
	const from = () => {
		if (readIdentifier() !== 'from') fail('期望 from');
		return readStringRequired();
	};

	/** `as ns` → ns */
	const ns = () => {
		if (readIdentifier() !== 'as') fail('期望 as');
		return readIdentifierRequired();
	};

	/** 语句语法上已经结束：吃掉紧跟的 `;`，返回结束位置 */
	const endStmt = () => {
		const at = nextToken(i);
		if (code[at] === ';') i = at + 1;
		return i;
	};

	const endNode = (node, end) => {
		node.end = end;
		return node;
	};

	/**
	 * @param {boolean} exp
	 * @return {{name:string, alias:string}[]}
	 */
	const specs = (exp) => {
		const specifiers = [];
		while (!readPunctuation('}')) {
			const get = () => readIdentifier() ?? readString() ?? fail('期望字符串或标识符');
			const name = get();
			let alias = name;

			const w = readIdentifier();
			if (w === 'as') alias = exp ? get() : readIdentifierRequired();
			else if (w) fail("期望 as");

			specifiers.push({name, alias});
			if (!readPunctuation(',') && code[nextToken(i)] !== '}') fail('期望 , 或 }');
		}
		return specifiers;
	};

	/** with { type: 'json' } */
	const attrs = node => {
		const save = i;
		const keyword = readIdentifier();
		if ((keyword !== 'with' && keyword !== 'assert') || !readPunctuation('{')) {
			i = save;
			return;
		}

		const entries = {};
		while (!readPunctuation('}')) {
			const key = readIdentifier() ?? readString() ?? fail('未闭合的 import attributes');
			if (!readPunctuation(':')) fail('期望 :');
			if (Object.hasOwn(entries, key)) fail('重复的 import attribute');
			Object.defineProperty(entries, key, {value: readStringRequired(), enumerable: true, writable: true, configurable: true});
			if (!readPunctuation(',') && code[nextToken(i)] !== '}') fail('期望 , 或 }');
		}
		node.attribute = {keyword, entries};
	};
	//endregion

	/**
	 * @param {number} start
	 */
	function parseImport(start) {
		const node = { type: 'import', start };
		let w;

		if (readPunctuation('*')) { // import * as ns from 'x'
			node.namespace = ns();
			node.source = from();
		} else if (readPunctuation('{')) { // import {a as b} from 'x'
			node.specifiers = specs();
			node.source = from();
		} else if ((w = readString()) !== null) { // import 'x'
			node.source = w;
		} else if ((w = readIdentifier()) !== null) { // import a [, * as ns | { … }] from 'x'
			node.default = w;
			if (readPunctuation(',')) {
				if (readPunctuation('*')) node.namespace = ns();
				else if (readPunctuation('{')) node.specifiers = specs();
				else fail('期望 * 或 {');
			}
			node.source = from();
		} else {
			return;
		}

		attrs(node);
		return endNode(node, endStmt());
	}

	/**
	 * @param {number} start
	 */
	function parseExport(start) {
		const node = {
			type: 'export', start,
			default: false,
			names: []
		};
		let prefixEnd = start + 6;

		if (readPunctuation('*')) {
			let keyword = readIdentifier();
			if (keyword === 'as') {
				node.namespace = readIdentifier() ?? readString() ?? fail("期望标识符或字符串");
				keyword = readIdentifier();
			}
			if (keyword !== 'from') fail('期望 from');
			node.source = readStringRequired();
			attrs(node);
			return endNode(node, node.statementEnd = endStmt());
		}

		if (readPunctuation('{')) {
			node.specifiers = specs(true);
			const save = i;
			if (readIdentifier() === 'from') {
				node.source = readStringRequired();
				attrs(node);
			} else {
				i = save;
			}
			return endNode(node, node.statementEnd = endStmt());
		}

		let kind = readIdentifier();
		if (kind === null) fail('期望导出声明', start);

		if (kind === 'default') {
			node.default = true;
			prefixEnd = i;
			kind = readIdentifier();
		}
		if (kind === 'async') {
			const after = i;
			if (readIdentifier() !== 'function' || HAS_LINE.test(code.slice(after, i))) kind = null;
		}
		if (node.default && kind !== 'class' && kind !== 'function' && kind !== 'async') {
			i = prefixEnd;
			node.declaration = 'default';
		} else {
			if (!DECL.test(kind)) fail('不支持的导出声明', start);
			node.declaration = kind;
			if (VAR.test(kind)) binding = true;
			else {
				bodies = 1;
				declarationBody = true;
				if (kind !== 'class') readPunctuation('*');
				const save = i, name = readIdentifier();
				if (name === 'extends' || name === null) i = save;
				else node.names.push(name);
			}
		}
		return endNode(node, prefixEnd);
	}

	const finish = end => {
		if (binding || bodies || end <= pending.end || goal === EXPR) fail('不完整的导出声明', pending.start);
		pending.statementEnd = end;
		pending = null;
		declarationBody = false;
	};
	const continued = at => {
		const c = code[at];
		if (c === '+' || c === '-') return code[at + 1] !== c;
		if (c === '!') return code[at + 1] === '=';
		if (c === '.') return !(traits[code.charCodeAt(at + 1)] & DIGIT);
		if (c === 'i') {
			IDENTIFIER.lastIndex = at;
			const word = IDENTIFIER.exec(code)[0];
			return word === 'in' || word === 'instanceof';
		}
		return '([`*/%&|^<>=?:,;'.includes(c);
	};
	const regexpEnd = at => {
		let cls = false;
		for (let p = at + 1; p < length; p++) {
			const c = code.charCodeAt(p);
			if (isLine(c)) break;
			if (c === 92) {
				if (isLine(code.charCodeAt(++p))) break;
			} else if (c === 91) cls = true;
			else if (c === 93) cls = false;
			else if (c === 47 && !cls) {
				while (traits[code.charCodeAt(++p)] & FLAG) {}
				if (traits[code.charCodeAt(p)] & (ID | DIGIT) || code[p] === '\\') fail('未知的正则标志', p);
				return p;
			}
		}
		fail('未闭合的正则字面量', at);
	};
	// 模板原文与插值表达式共用括号栈。遇 ${ 就回到普通扫描。
	const template = at => {
		TEMPLATE.lastIndex = at + 1;
		while (TEMPLATE.test(code)) {
			i = TEMPLATE.lastIndex;
			if (code[i - 1] === '\\') { TEMPLATE.lastIndex++; continue; }
			if (code[i - 1] === '`') { goal = VALUE; return 'value'; }
			stack[depth++] = SUBST;
			goal = EXPR;
			return '${';
		}
		fail('未闭合的模板字面量', at);
	};

	if (code.startsWith('#!')) i = lineEnd(2);
	while (i < length) {
		let c = code.charCodeAt(i);
		if (traits[c] & WS || c === 47 || c > 127) {
			i = nextToken(i);
			if (i === length) break;
			c = code.charCodeAt(i);
		}
		const at = i, mask = traits[c];
		const newline = at > lastEnd && (pending && !depth || bareBinding || prev === 'break' || prev === 'continue' || c === 43 || c === 45 || c === 47)
			&& HAS_LINE.test(code.slice(lastEnd, at));
		// 无初始化器的声明换行后，除 =、逗号或分号外都必须另起语句。
		const bareList = bareBinding === 2;
		const endBinding = bareBinding && newline && c !== 61 && c !== 44 && c !== 59;
		bareBinding = false;
		if (pending && !depth && !binding && !bodies && newline && goal !== EXPR && (endBinding || !continued(at))) {
			finish(lastEnd);
			prev = ';';
			goal = EXPR;
		} else if (endBinding) goal = bareList ? UNKNOWN : EXPR;
		if (endBinding) variables[depth] = false;

		let token;
		if (mask & ID || c > 127 || c === 92) {
			let p = at;
			if (mask & ID) while (traits[code.charCodeAt(++p)] & (ID | DIGIT)) {}
			if (code.charCodeAt(p) > 127) {
				IDENTIFIER.lastIndex = at;
				if (!IDENTIFIER.test(code)) fail('无法识别的字符', at);
				p = IDENTIFIER.lastIndex;
			}
			i = p;
			token = code.charCodeAt(p) === 92 ? escapedName(at) : p === at + 1 && !binding ? 'id' : code.slice(at, p);
			if (prev === '.' || prev === '#') {
				token = 'property';
				goal = VALUE;
			} else if (binding) {
				pending.names.push(token);
				bareBinding = pending.declaration !== 'const';
				binding = false;
				goal = VALUE;
			} else if (token === 'import' || token === 'export') {
				const next = nextToken(i);
				if (token === 'import' && code[next] === '(') {
					i = next + 1;
					const startArg = i;
					if (code[nextToken(i)] === ')' && !depth) fail('import() 缺少参数', at);
					let source = readString();
					if (source !== null) {
						const end = code[nextToken(i)];
						if (end !== ',' && end !== ')') source = null;
					}
					dynamic.push({node: {type: 'importDynamic', start: at, source, sourceEnd: source === null ? startArg : i}, heritage: prev === 'extends'});
					stack[depth++] = DYNAMIC;
					goal = i === startArg ? EXPR : VALUE;
					token = goal === VALUE ? 'value' : '(';
				} else if (token === 'import' && code[next] === '.') {
					i = next + 1;
					if (readIdentifier() !== 'meta') fail('期望 import.meta', at);
					nodes.push({type: 'importMeta', start: at, end: i});
					goal = VALUE;
					token = 'value';
				} else if (depth) {
					if (!'(:=;},'.includes(code[next]) && !(stack[depth - 1] === CLASS && HAS_LINE.test(code.slice(i, next)))) fail('非顶层的 import/export 语句', at);
					goal = VALUE;
				} else {
					if (pending) fail('无法确定上一条 export 的结束位置', at);
					const node = token === 'import' ? parseImport(at) : parseExport(at);
					if (!node) fail('无法解析模块声明', at);
					nodes.push(node);
					if (node.declaration) pending = node;
					token = node.declaration ?? ';';
					goal = EXPR;
				}
			} else {
				if (pending && !depth && (token === 'class' || token === 'function')) bodies++;
				if (prev === 'class' && token !== 'extends') token = ':className';
				if (token === 'var' || token === 'let') variables[depth] = true;
				bareBinding = prev === ',' && variables[depth] ? 2 : prev === 'var' || prev === 'let';
				if (token === 'of' && prev !== 'let' && stack[depth - 1] === FOR && goal !== EXPR) {
					stack[depth - 1] = HEAD;
					goal = EXPR;
				}
				else if (!newline && (prev === 'break' || prev === 'continue')) goal = UNKNOWN;
				else goal = token !== 'id' && BEFORE_EXPR.test(token) ? EXPR : VALUE;
				if (prev === 'for' && token === 'await') token = 'for';
			}
		} else if (mask & DIGIT || c === 46 && traits[code.charCodeAt(i + 1)] & DIGIT) {
			NUMBER.lastIndex = i;
			if (!NUMBER.test(code)) fail('无法识别数字');
			i = NUMBER.lastIndex;
			token = 'value';
			goal = VALUE;
		} else {
			token = code[i++];
			if (binding && (c === 123 || c === 91)) {
				pending.uncertain = 'd';
				binding = false;
			}
			switch (c) {
				case 39: case 34:
					i = matchString(c, at);
					goal = VALUE;
					break;
				case 96: token = template(at); break;
				case 47:
					if (goal === UNKNOWN) fail('无法判定正则字面量或除法', at);
					if (goal === EXPR) {
						i = regexpEnd(at);
						goal = VALUE;
						token = 'value';
					} else goal = EXPR;
					break;
				case 40:
					stack[depth++] = prev === 'for' ? FOR : CONTROL.test(prev) ? HEAD : 41;
					goal = EXPR;
					break;
				case 91:
					stack[depth++] = 93;
					goal = EXPR;
					break;
				case 123:
					if (bodies && !depth && prev === 'extends') bodies++;
					stack[depth++] = prev === 'class' || prev === ':className' ? CLASS :
						prev === '=' || prev === '(' || prev === '[' || prev === ',' || prev === '${' || prev === '...' || prev === 'extends' ? OBJECT :
						prev === ':head' || prev === 'else' || prev === 'do' || prev === 'try' || prev === 'finally' || prev === 'catch' || prev === ';' || !prev ? BLOCK : 125;
					goal = EXPR;
					break;
				case 41: case 93: case 125: {
					if (variables[depth]) variables[depth] = false;
					const top = stack[--depth];
					if (top !== c && CLOSE[top] !== c) fail('括号不匹配', at);
					goal = VALUE;
					if (top === HEAD || top === FOR) {
						token = ':head';
						goal = EXPR;
					} else if (top === DYNAMIC) {
						const {node, heritage} = dynamic.pop();
						const next = nextToken(i);
						const body = stack[depth - 1];
						const method = code[next] === '{' && !heritage && node.source === null &&
							(body === OBJECT || body === CLASS || !HAS_LINE.test(code.slice(i, next)));
						if (!method) nodes.push(endNode(node, i));
					} else if (top === SUBST) token = template(at);
					else if (c === 125) {
						if (!depth && bodies) {
							if (--bodies === 0 && declarationBody) {
								finish(endStmt());
								goal = EXPR;
								token = ';';
							}
						} else goal = top === BLOCK ? EXPR : top === OBJECT ? VALUE : UNKNOWN;
					}
					break;
				}
				case 59:
					if (!depth && pending) finish(i);
					variables[depth] = false;
					if (stack[depth - 1] === FOR) stack[depth - 1] = HEAD;
					goal = EXPR;
					break;
				case 44:
					if (!depth && pending) binding = VAR.test(pending.declaration);
					goal = EXPR;
					break;
				case 43: case 45:
					if (code[i] === token) {
						i++;
						if (newline) goal = EXPR;
					} else goal = EXPR;
					break;
				case 46:
					if (code.startsWith('..', i)) { i += 2; token = '...'; }
					goal = EXPR;
					break;

				default: goal = EXPR;
			}
		}
		prev = token;
		lastEnd = i;
	}
	if (depth) fail('未闭合的括号或模板插值', length);
	if (pending) finish(lastEnd);
	return nodes;
}

/**
 * 这个名字能不能不加引号直接写进代码
 * @param {string} name
 * @returns {boolean}
 */
export const isIdentifierName = name => IDENTIFIER1.test(name);

/**
 * 按 [start, end) 替换源码片段，区间之外逐字节保留。
 *
 * @param {string} code 原始源码
 * @param {Iterable<{start: number, end: number, text?: string|null}>} edits
 *   顺序任意；`text` 为 null/undefined 的项跳过
 * @returns {string}
 * @throws {TypeError} `start`/`end` 不是整数
 * @throws {RangeError} 区间越界或重叠（重叠还硬拼只会悄悄生成一堆垃圾）
 */
export function applyEdits(code, edits) {
	const list = [];
	for (const edit of edits) {
		if (edit.text == null) continue;
		list.push(edit);
	}

	list.sort((a, b) => a.start - b.start || a.end - b.end);

	let out = '';
	let pos = 0;
	for (const edit of list) {
		const {start, end} = edit;
		if (!Number.isInteger(start) || !Number.isInteger(end)) throw new TypeError(`替换区间不是整数: [${start}, ${end})`);
		if (start < pos || end < start || end > code.length) throw new RangeError(`替换区间非法或重叠: [${start}, ${end})`);

		out += code.slice(pos, start) + edit.text;
		pos = end;
	}
	return out + code.slice(pos);
}