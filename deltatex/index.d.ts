export interface Options {
	/** Set display="block" on the root. */
	display?: boolean
	/** Store the original TeX in a semantics annotation at end(). */
	annotation?: boolean
}

export interface NodeFactory<N> {
	create(tag: string, text?: string | null): N
	append(parent: N, child: N): void
	replaceLast(parent: N, child: N): void
	attr(node: N, key: string, value: string): void
	setText(node: N, text: string): void
}

export class MathParser<N> {
	constructor(factory: NodeFactory<N>, root?: N | null, options?: Options)
	readonly root: N
	write(chunk: string): N
	end(chunk?: string): N
}

export interface HTMLNode {
	tag: string
	attrs: string
	content: string | HTMLNode[]
}

export const mathMLFactory: NodeFactory<HTMLNode>
export function serialize(node: HTMLNode): string
export function toMathML(source: string, options?: Options): string

export function domFactory(doc?: Document): NodeFactory<MathMLElement>
export function createDOMParser(root?: MathMLElement | null, options?: Options): MathParser<MathMLElement>
export function toDOM(source: string, options?: Options): MathMLElement
