
/**
 * 根据字符串和其中的索引计算所在行 / 列，并返回带定位箭头的多行字符串。
 */
export function locate(string: string, index: number): string;

export function escapeHtml(string: string): string;
export function escapeHtmlText(string: string): string;
export function escapeHtmlAttr(string: string): string;
export function cleanJSXText(string: string): string;

/**
 * 规范化所有的换行符为 LF
 * @param str
 */
export function normalizeLineTerminator(str: string): string;

export function escapeRegexp(string: string): string;
export function createMatcher(patterns: (string | RegExp)[]): (s: string) => boolean;

/**
 * 将命令行字符串拆分为参数数组，支持转义字符（\n, \t 等）和引号（'、"）
 * @param cmd 原始命令行字符串
 * @returns 解析后的参数数组
 */
export declare function tokenize(cmd: string): string[];