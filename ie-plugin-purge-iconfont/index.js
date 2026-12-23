import {subsetIcons} from './woff2/subset.js';
import postcss from 'postcss';
import valueParser from 'postcss-value-parser';

export const purgeIconFont = ({include = /(?:^|\/)remixicon(?:[.-][\w-]+)?\.woff2$/i} = {}) => ({
	name: 'purge-icon-font',
	enforce: 'post',

	async generateBundle(_, bundle) {
		const assets = Object.values(bundle).filter(a => a.type === 'asset');
		const fonts = assets.filter(a => include.test(a.fileName));
		if (!fonts.length) return;
		const codes = new Set();
		for (const asset of assets) {
			if (!asset.fileName.endsWith('.css')) continue;
			postcss.parse(Buffer.from(asset.source).toString()).walkDecls('content', decl => {
				valueParser(decl.value).walk(node => {
					if (node.type !== 'string') return;
					for (const [str, hex] of node.value.matchAll(/\\([\da-f]{1,6})\s?|./giu)) {
						const cp = hex ? parseInt(hex, 16) : str.codePointAt(0);
						if (cp >= 0xe000 && cp <= 0xf8ff) codes.add(cp);
					}
				});
			});
		}
		if (!codes.size) return;
		for (const asset of fonts) {
			const source = asset.source;
			const output = await subsetIcons(source, codes);
			if (output.length >= source.length) continue;
			asset.source = output;
			this.info(`${asset.fileName} 已压缩: ${source.length} -> ${output.length} bytes`);
		}
	}
});
