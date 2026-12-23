import type {ParserOptions, Renderer} from './index.js';

export interface TextOptions extends ParserOptions {
    /** Convert a closed equation without delimiters. Defaults to the TeX source. */
    math?: (source: string, display: boolean) => string;
}

export function createTextRenderer(options?: TextOptions): Renderer & {readonly text: string};
export function renderText(markdown: string, options?: TextOptions): string;
