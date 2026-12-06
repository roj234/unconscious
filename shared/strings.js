import {immutableObjectMap} from "./objects.js";

const wideRe = /[\u1100-\u115F\u2329-\u232A\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/;
const getStringWidth = (s) => { let w = 0; for (const ch of s) w += ch === '\t' ? 4 : wideRe.test(ch) ? 2 : 1; return w; };
const digitCount = (n) => String(n).length;

/**
 * 根据字符串和其中的索引计算所在行 / 列，并返回带定位箭头的多行字符串。
 * @param {string} string
 * @param {number} index
 * @returns {string}
 */
export function locate(string, index) {
	if (!Number.isSafeInteger(index) || index < 0) throw new TypeError("locate: index 必须是非负整数");

	const len = string.length;
	const limit = index < len ? index : len;

	let line = 1;
	let lineStart = 0;
	let p = string.indexOf("\n");
	while (p !== -1 && p < limit) {
		line++;
		lineStart = p + 1;
		p = string.indexOf("\n", lineStart);
	}
	const column = index - lineStart;

	let lineEnd = string.indexOf("\n", lineStart);
	if (lineEnd === -1) lineEnd = len;
	const lineContent = string.substring(lineStart, lineEnd);

	let k = `Line ${line}: `;
	if (column < 0 || column > lineContent.length || lineContent.length > 220) {
		k += `Column: ${column}`;
	} else {
		k += lineContent + "\n";
		k += "-".repeat(7 + digitCount(line) + getStringWidth(lineContent.substring(0, column))) + "^";
	}
	k += `\nOffset: ${index}`;
	return k;
}

const map = /*#__PURE__*/ immutableObjectMap({
	'&': '&amp;',
	'<': '&lt;',
	'>': '&gt;',
	'"': '&quot;',
});

const reHtml = /[&<>"]/g;
const reText = /[&<]/g;
const reAttr = /[&"]/g;
const reLT = /\r\n?|[\u2028\u2029]/g;
const reRe = /[.*+?^${}()|[\]\\]/g;
const mapper = (str) => map[str];

export const escapeHtml = s => s.replace(reHtml, mapper);
export const escapeHtmlText = s => s.replace(reText, mapper);
export const escapeHtmlAttr = s => s.replace(reAttr, mapper);
export const normalizeLineTerminator = s => s.replace(reLT, '\n');
export const escapeRegexp = s => s.replace(reRe, '\\$&');

/**
 * @param {(string | RegExp)[]} items
 * @return {(function(string): (boolean))}
 */
export function createMatcher(items/*, exact = true*/) {
	const groups = Object.create(null);
	const literals = new Set(); // exact 模式下字面串走 Set，比正则快

	for (const item of items) {
		if (typeof item === 'string') {
			literals.add(item);
			//else (groups[""] ??= []).push(escapeRegexp(item));
			continue;
		}
		(groups[item.flags.replace(/[gy]/g, '')] ??= []).push(item.source);
	}

	const regexes = Object.entries(groups).map(([flags, srcs]) => new RegExp(`(?:${srcs.join('|')})`, flags));

	return function match(s) {
		if (literals.has(s)) return true;
		for (let i = 0; i < regexes.length; i++) if (regexes[i].test(s)) return true;
		return false;
	};
}

const isWS = c => c === 32 || c === 9;   // ' ' | '\t'

/**
 * @param {string} value
 * @return {string}
 */
export function cleanJSXText(value) {
	// 大肥鱼说经过benchmark这个比charCode快……
	if (value.indexOf("\n") < 0 && value.indexOf("\r") < 0 && value.indexOf("\t") < 0) {
		return value;
	}

	const n = value.length;

	const lines = [];
	let p = 0, lineStart = 0;
	while (p < n) {
		const c = value.charCodeAt(p);
		if (c === 10 || c === 13) {
			lines.push(value.slice(lineStart, p));
			if (c === 13 && p + 1 < n && value.charCodeAt(p + 1) === 10) p++;  // \r\n
			lineStart = p + 1;
		}
		p++;
	}
	lines.push(value.slice(lineStart, n));

	const L = lines.length;
	const out = [];
	for (let i = 0; i < L; i++) {
		let line = lines[i];
		if (line.indexOf("\t") >= 0) line = line.split("\t").join(" ");

		const b = line.length;
		let a = 0;
		while (a < b && isWS(line.charCodeAt(a))) a++;
		if (a === b) {
			if (L === 1) out.push(line); // 单行时保留
			continue;                    // 多行时丢弃
		}
		let e = b;
		while (e > a && isWS(line.charCodeAt(e - 1))) e--;

		// 首行保留行首空白、末行保留行尾空白
		const s = i === 0 ? 0 : a;
		const t = i === L - 1 ? b : e;
		out.push(s === 0 && t === b ? line : line.slice(s, t));
	}
	return out.join(" ");
}

/**
 * 将命令行字符串拆分为参数数组，支持转义字符和引号
 * @param {string} cmd 原始命令行字符串
 * @returns {string[]} 解析后的参数数组
 */
export function tokenize(cmd) {
	const args = [];
	let currentToken = "";
	let inQuotes = null; // 记录当前在哪个引号内: '"', "'", 或 null
	let escaped = false; // 记录当前字符是否被转义
	let hasContent = false; // 用于处理空字符串引号 ""

	for (let i = 0; i < cmd.length; i++) {
		const char = cmd[i];

		// 1. 处理转义状态
		if (escaped) {
			switch (char) {
				case 'b': currentToken += '\b'; break;
				case 'f': currentToken += '\f'; break;
				case 'n': currentToken += '\n'; break;
				case 'r': currentToken += '\r'; break;
				case 't': currentToken += '\t'; break;
				default:  currentToken += char; break;
			}
			escaped = false;
			hasContent = true;
			continue;
		}

		// 2. 遇到转义符号 \
		if (inQuotes && char === '\\') {
			escaped = true;
			continue;
		}

		// 3. 处理引号
		if (char === '"' || char === "'") {
			if (inQuotes === null) {
				// 进入引号
				inQuotes = char;
				hasContent = true; // 即使是 "" 也标记为有内容，以便推入数组
			} else if (inQuotes === char) {
				// 退出相同类型的引号
				inQuotes = null;
			} else {
				// 在双引号里遇到单引号，或者反之，作为普通字符
				currentToken += char;
			}
			continue;
		}

		// 4. 处理空格（分隔符）
		if (char === ' ' || char === '\t' || char === '\n' || char === '\r') {
			if (inQuotes === null) {
				// 不在引号内，遇到空格说明当前 token 结束
				if (currentToken.length > 0 || hasContent) {
					args.push(currentToken);
					currentToken = "";
					hasContent = false;
				}
			} else {
				// 在引号内，空格作为普通字符
				currentToken += char;
			}
			continue;
		}

		// 5. 普通字符
		currentToken += char;
		hasContent = true;
	}

	// 处理最后一个 token
	if (currentToken.length > 0 || hasContent) {
		args.push(currentToken);
	}

	return args;
}