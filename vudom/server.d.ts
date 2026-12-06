import type {Reactive} from './reactive.js';

export * from './reactive.js';

export interface VNode {
	tag: string | ((props: Record<string, any>) => Renderable);
	props: Record<string, any> | null;
	children?: Renderable[];
}

export interface VNodeStub {
	readonly id: number;
	rpc<R = any>(action: string, ...args: any[]): Promise<R>;
	transferCanvas(): Promise<OffscreenCanvas>;
}

export interface ForeachStub {
	list: any;
	renderItem: Function;
	keyFunc: Function;
}

export type Renderable =
	| VNode
	| ForeachStub
	| Reactive<any>
	| string
	| number
	| boolean
	| null
	| undefined
	| Renderable[];

export type SendFunction = (packet: any, transfer?: Transferable[]) => void;

export function jsx(strings: TemplateStringsArray, ...values: any[]): VNode | Renderable[];

export function foreach<T, K = T, E extends Renderable = Renderable>(
	list: T[] | Reactive<T[]>,
	renderItem: (item: T, index: number) => E,
	keyFunc?: (item: T, index: number) => K
): ForeachStub;

export class ServerEnvironment {
	constructor(send: SendFunction);
	receive(packet: any): void;
	attach(slotId: string, component: Renderable | (() => Renderable)): () => void;
	rpc<R = any>(target: number | VNodeStub, action: string, ...args: any[]): Promise<R>;
	transferCanvas(target: number | VNodeStub): Promise<OffscreenCanvas>;
}

export function attach(slotId: string, component: Renderable | (() => Renderable)): () => void;
export function rpc<R = any>(target: number | VNodeStub, action: string, ...args: any[]): Promise<R>;
export function transferCanvas(target: number | VNodeStub): Promise<OffscreenCanvas>;
