import path from 'node:path';
import {readdir, readFile, stat} from 'node:fs/promises';
import {ZipWriter} from "@roj234/jszip/io";
import {packageResolve} from "../utils/packageResolve.js";
import {safeStat} from "../utils/serveFile.js";
import os from "node:os";

/**
 * 删除JS代码中的注释
 * @param {string} code
 * @return {string}
 */
export function stripComments(code) {
	let output = '';

	let escaped, inQuotes, inComment;

	let prev = 0;
	for (let i = 0; i < code.length; i++) {
		if (escaped) {
			escaped = false;
			continue;
		}

		const char = code[i];
		if (inComment) {
			if (inComment === '/') {
				if (char === '\n') {
					inComment = null;
				}
			} else if (char === '*' && code[i + 1] === '/') {
				inComment = null;
				i++;
			}

			prev = i + 1;
			continue;
		}

		if (char === '"' || char === "'" || char === '`') {
			if (inQuotes == null) {
				inQuotes = char;
			} else if (inQuotes === char) {
				inQuotes = null;
			}
		} else if (inQuotes) {
			if (char === '\\') {
				escaped = true;
			}
		} else if (char === '/' && code[i - 1] !== '\\') {
			const next = code[i + 1];
			if (next === '/' || next === '*') {
				let j = i + 2;
				while (code[j] === ' ' || code[j] === '\t') j++;

				const nextNext = code[j];
				if (nextNext !== '#' && nextNext !== '@') {
					let j = i;
					while (j > 0 && (code[j - 1] === ' ' || code[j - 1] === '\t')) j--;

					output += code.slice(prev, j);
					prev = i + 2;
					inComment = next;
				}
				i++;
			}
		}
	}

	output += code.slice(prev);
	return output;
}

/**
 * 简单正则解析导出（按你的需求，只支持命名导出和默认导出）
 */
function parseExports(code) {
	const names = new Set();

	const namedExports = /export\s+(const|let|var|function|class|default|\{)\s+([a-zA-Z_$][\w$]*)/g;
	let match;
	while ((match = namedExports.exec(code))) {
		if (match[1] === 'default' || match[1] === '{')
			throw new Error(`[config-proxy] export { ... } and/or export default are not supported yet`);

		names.add(match[2]);
	}

	names.delete("reload");
	return Array.from(names);
}

export function configProxy(options = {}) {
	const {include, exclude} = options;

	return {
		name: 'my-config-proxy',
		async load(id) {
			if (exclude?.test(id)) return;
			if (!include?.test(id)) return;

			const code = stripComments(await readFile(id, 'utf8'));

			let exportNames;
			try {
				exportNames = parseExports(code, id);
			} catch (err) {
				this.error(err.message);
			}

			return `
// ======== Auto-generated proxy module for ${id} ========
${exportNames.map(n => `export let ${n};`).join('\n')}
async function _reload(path) {
  const mod = await import(path);
  if (mod.reload) reload = mod.reload;
${exportNames.map(n => `if (mod.${n} !== undefined) ${n} = mod.${n};`).join('\n')}
  return mod;
}
export let reload = _reload;
`;
		}
	};
}

export function nodeResolve({removeComment = true, basePath} = {}) {
	return {
		name: 'node-resolve',
		async resolveId(id, importer) {
			// node 自带模块
			if (id.startsWith('node:')) return { id, external: true };
			// 导入的
			if (id.startsWith('.')) return;
			if (id[0] === '/') {
				const f = path.join(basePath, id);
				if (os.platform() === 'win32' || (await safeStat(f)).isFile()) return { id: f };
			}
			if (path.isAbsolute(id)) return { id };
			return packageResolve(id);
		},
		/**
		 *
		 * @param {string} code
		 * @param {string} id
		 * @return {Promise<{code: string, map: null}>}
		 */
		async transform(code, id) {
			code = code
				.replaceAll('\r\n', '\n')
				.replaceAll('\r', '\n')
				.replaceAll(
				/!import\.meta\.env\?\.MODE/g,
				'true'
			);

			if (!removeComment) return { code, map: null };
			return { code: '// '+path.relative(basePath, id)+"\n"+stripComments(code).replaceAll(/\n\n\n+/g, '\n\n').trim(), map: null };
		}
	};
}

/**
 * 递归遍历文件夹，根据 filter 决定是否添加文件到 Zip
 * @param {ReturnType<typeof ZipWriter>} zipWriter - 已初始化的 ZipWriter 实例
 * @param {string} folderPath - 源文件夹绝对路径
 * @param {(relativePath: string) => number | boolean | null | undefined} filter
 *        接收相对于 folderPath 的文件路径（统一使用 '/'），
 *        返回压缩方式（0/8/94/true）或 false/null/undefined 跳过该文件
 * @returns {Promise<void>}
 */
export async function makeBrotliZip(zipWriter, folderPath, filter) {
	const promises = [];

	/**
	 * 递归遍历子目录
	 * @param {string} dir - 当前扫描的绝对路径
	 */
	async function walk(dir) {
		const entries = await readdir(dir, { withFileTypes: true });
		for (const entry of entries) {
			const fullPath = path.join(dir, entry.name);
			// 统一使用 '/' 作为 Zip 内路径分隔符
			const relPath = path.relative(folderPath, fullPath).split(path.sep).join('/');

			if (entry.isDirectory()) {
				await walk(fullPath);
			} else if (entry.isFile() || entry.isSymbolicLink()) {
				const compression = filter(relPath);
				// 明确返回 false / null / undefined 则跳过
				if (compression === false || compression == null) continue;

				const stats = await stat(fullPath);
				const content = await readFile(fullPath);
				// Buffer 继承自 Uint8Array，可直接传入
				promises.push(zipWriter.add(relPath, content, {
					lastModified: stats.mtimeMs,
					compression,
				}));
			}
			// 符号链接、socket 等其他类型自动忽略
		}
	}

	await walk(folderPath);
	await Promise.all(promises);
}