import * as esbuild from 'esbuild';
import {fileURLToPath} from 'node:url';
import {mkdir} from "node:fs/promises";

process.chdir(fileURLToPath(new URL('.', import.meta.url)));

// Reviewed internal fields only. Never rename Parser.end, renderer methods,
// public options, or token attribute strings like 'start' and 'checked'.
const markdownFields = /^(paragraphUnwrapped|type|start|width|mark|marker|mathState|leadingSpace|afterLabel|url|depth|escape|quote|hasBlockTag|kind|first|literal|space|inline|align|blanks|indent|lines|nesting|text|sink|empty|origin|checked|started|eol|raw|delimiter|lineStart|closing|blocks|multiline|container|pipes)$/;

await mkdir('dist', { recursive: true });
await esbuild.build({bundle: true, format: 'esm', minify: true, charset: 'utf8', outdir: 'dist', entryPoints: ['index.js'], mangleProps: markdownFields});
