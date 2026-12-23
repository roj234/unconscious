import {mkdir, readFile} from 'node:fs/promises';
import * as esbuild from 'esbuild';
import {fileURLToPath} from 'node:url';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));

// sub/sup are also read through ctx[key]. Do not touch data.js or symbols.js:
// their property names are looked up dynamically by TeX command name.
const mathFields = /^(row|close|font|base|limits|movable|table|text|option|col|env|depth|star|styles|rules|gap|columns|tr|line|border|width)$/;
const mathPlugin = {
	name: 'deltatex-frames',
	setup(build) {
		build.onLoad({filter: /[\\/]parser\.js$/}, async ({path}) => {
			const {code} = await esbuild.transform(await readFile(path, 'utf8'), {
				mangleProps: mathFields, sourcefile: path
			});
			return {contents: code};
		});
	}
};

await mkdir('dist', { recursive: true });
await esbuild.build({
	entryPoints: ['index.js'], outdir: 'dist', bundle: true, format: 'esm',
	minify: true, charset: 'utf8', packages: 'external', plugins: [mathPlugin]
});
