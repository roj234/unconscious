export type Reactive<T> = T extends object ? T & { value: T } : { value: T };

export function isReactive<T>(object: T): object is Reactive<T>;
export function valueOf<T>(object: Reactive<T> | T): T;
export function state<T>(object: T): Reactive<T>;

export function watch(
	objects: Reactive<any> | Reactive<any>[],
	listener: () => Function | void,
	triggerNow?: boolean
): void;

export function unwatch(object: Reactive<any>, listener: Function): void;

export function computed<T>(
	callback: (oldValue?: T) => T,
	dependencies?: Reactive<any>[],
	passthrough?: boolean
): Readonly<Reactive<T>>;

export function update(objects: Reactive<any> | Reactive<any>[]): void;
