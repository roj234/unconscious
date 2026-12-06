const REACTIVE_META = Symbol('reactive_meta');

/** @typedef {{ getValue: () => any, subs: Set<WatchEntry> }} ReactiveMeta */
/** @typedef {{ listener: Function, run: () => void, dispose: () => void }} WatchEntry */
/** @typedef {{ cleanups: Set<() => void>, disposed: boolean }} EffectScope */

/** @type {Set<ReactiveMeta>[]} */
const trackerStack = [];

/** @type {EffectScope | null} */
let activeScope = null;

/** @param {ReactiveMeta} meta */
function track(meta) {
	const top = trackerStack[trackerStack.length - 1];
	if (top) top.add(meta);
}

/** @param {ReactiveMeta} meta */
function notify(meta) {
	// 复制快照，避免回调中增删订阅导致迭代异常
	const list = [...meta.subs];
	for (let i = 0; i < list.length; i++) {
		list[i].run();
	}
}

/**
 * 创建一个用于自动回收监听器的作用域
 * @returns {EffectScope}
 */
export function createScope() {
	return { cleanups: new Set(), disposed: false };
}

/**
 * 在指定作用域内执行函数
 * @template T
 * @param {EffectScope} scope
 * @param {() => T} fn
 * @returns {T}
 */
export function runInScope(scope, fn) {
	const prev = activeScope;
	activeScope = scope;
	try {
		return fn();
	} finally {
		activeScope = prev;
	}
}

/**
 * 向当前活跃作用域注册销毁回调
 * @param {() => void} fn
 */
export function onScopeDispose(fn) {
	if (activeScope && !activeScope.disposed) {
		activeScope.cleanups.add(fn);
	}
}

/**
 * 销毁作用域并执行所有注册的清理函数
 * @param {EffectScope} scope
 */
export function disposeScope(scope) {
	if (scope.disposed) return;
	scope.disposed = true;
	for (const fn of scope.cleanups) {
		fn();
	}
	scope.cleanups.clear();
}

/**
 * 判断对象是否为响应式变量
 * @param {any} object
 * @returns {boolean}
 */
export function isReactive(object) {
	return object != null && typeof object === 'object' && object[REACTIVE_META] != null;
}

/**
 * 获取响应式变量的底层值（非响应式则原样返回）
 * @template T
 * @param {T} object
 * @returns {T}
 */
export function valueOf(object) {
	if (isReactive(object)) {
		const meta = object[REACTIVE_META];
		track(meta);
		return meta.getValue();
	}
	return object;
}

/**
 * 创建浅层响应式变量：对象返回 Proxy（同时支持 .value 与属性访问），原始值通过 .value 访问
 * @template T
 * @param {T} initial
 * @returns {T & { value: T }}
 */
export function state(initial) {
	if (isReactive(initial)) return initial;

	let raw = initial;
	/** @type {Set<WatchEntry>} */
	const subs = new Set();
	/** @type {ReactiveMeta} */
	const meta = {
		getValue: () => raw,
		subs,
	};

	if (raw != null && typeof raw === 'object') {
		return new Proxy(raw, {
			get(target, prop, receiver) {
				if (prop === REACTIVE_META) return meta;
				if (prop === 'value') {
					track(meta);
					return raw;
				}
				track(meta);
				return Reflect.get(raw, prop, receiver);
			},
			set(target, prop, val, receiver) {
				if (prop === 'value') {
					if (val !== raw) {
						raw = val;
						notify(meta);
					}
					return true;
				}
				const ok = Reflect.set(raw, prop, val, receiver);
				notify(meta);
				return ok;
			},
			deleteProperty(target, prop) {
				const ok = Reflect.deleteProperty(raw, prop);
				notify(meta);
				return ok;
			},
		});
	}

	return {
		[REACTIVE_META]: meta,
		get value() {
			track(meta);
			return raw;
		},
		set value(val) {
			if (val !== raw) {
				raw = val;
				notify(meta);
			}
		},
	};
}

/**
 * 监听一个或多个响应式变量的变化
 * @param {any | any[]} objects
 * @param {() => (Function | void)} listener
 * @param {boolean} [triggerNow=false]
 */
export function watch(objects, listener, triggerNow = false) {
	const list = !isReactive(objects) ? objects : [objects];
	/** @type {ReactiveMeta[]} */
	const metas = [];
	for (let i = 0; i < list.length; i++) {
		if (isReactive(list[i])) {
			metas.push(list[i][REACTIVE_META]);
		}
	}

	/** @type {Function | null} */
	let cleanup = null;
	let active = true;

	const runCleanup = () => {
		if (cleanup) {
			const fn = cleanup;
			cleanup = null;
			fn();
		}
	};

	/** @type {WatchEntry} */
	const entry = {
		listener,
		run() {
			if (!active) return;
			runCleanup();
			const ret = listener();
			if (typeof ret === 'function') cleanup = ret;
		},
		dispose() {
			if (!active) return;
			active = false;
			runCleanup();
			for (let i = 0; i < metas.length; i++) {
				metas[i].subs.delete(entry);
			}
		},
	};

	for (let i = 0; i < metas.length; i++) {
		metas[i].subs.add(entry);
	}

	onScopeDispose(entry.dispose);

	if (triggerNow) {
		entry.run();
	}
}

/**
 * 主动移除监听
 * @param {any} object
 * @param {Function} listener
 */
export function unwatch(object, listener) {
	if (!isReactive(object)) return;
	/** @type {ReactiveMeta} */
	const meta = object[REACTIVE_META];
	for (const entry of meta.subs) {
		if (entry.listener === listener) {
			entry.dispose();
			break;
		}
	}
}

/**
 * 创建只读计算属性；省略 dependencies 时自动追踪依赖，分支变化自动解绑旧依赖
 * @template T
 * @param {(oldValue?: T) => T} callback
 * @param {any[]} [dependencies]
 * @param {boolean} [passthrough=false]
 * @returns {Readonly<{ value: T }>}
 */
export function computed(callback, dependencies, passthrough = false) {
	const autoTrack = dependencies === undefined;
	/** @type {Set<WatchEntry>} */
	const subs = new Set();
	/** @type {Set<ReactiveMeta>} */
	let depMetas = new Set();
	let raw;
	let initialized = false;
	let active = true;

	/** @type {ReactiveMeta} */
	const meta = {
		getValue: () => raw,
		subs,
	};

	const recompute = () => {
		if (!active) return;
		const oldValue = raw;
		let nextValue;

		if (autoTrack) {
			/** @type {Set<ReactiveMeta>} */
			const nextDeps = new Set();
			trackerStack.push(nextDeps);
			try {
				nextValue = callback(oldValue);
			} finally {
				trackerStack.pop();
			}

			// 取消不再访问的旧依赖
			for (const dep of depMetas) {
				if (!nextDeps.has(dep)) dep.subs.delete(depEntry);
			}
			// 订阅新增的依赖
			for (const dep of nextDeps) {
				if (!depMetas.has(dep)) dep.subs.add(depEntry);
			}
			depMetas = nextDeps;
		} else {
			nextValue = callback(oldValue);
		}

		const changed = !initialized || nextValue !== oldValue;
		raw = nextValue;
		initialized = true;

		if (changed || passthrough) {
			notify(meta);
		}
	};

	/** @type {WatchEntry} */
	const depEntry = {
		listener: recompute,
		run: recompute,
		dispose() {
			if (!active) return;
			active = false;
			for (const dep of depMetas) {
				dep.subs.delete(depEntry);
			}
			depMetas.clear();
		},
	};

	if (!autoTrack && dependencies) {
		for (let i = 0; i < dependencies.length; i++) {
			if (isReactive(dependencies[i])) {
				const dMeta = dependencies[i][REACTIVE_META];
				depMetas.add(dMeta);
				dMeta.subs.add(depEntry);
			}
		}
	}

	// 初始求值
	recompute();
	onScopeDispose(depEntry.dispose);

	return {
		[REACTIVE_META]: meta,
		get value() {
			track(meta);
			return raw;
		},
		set value(_) {
			throw new TypeError('Cannot assign to readonly computed value');
		},
	};
}

/**
 * 手动触发一个或多个响应式变量的更新
 * @param {any | any[]} objects
 */
export function update(objects) {
	if (isReactive(objects)) return notify(objects[REACTIVE_META]);
	if (!Array.isArray(objects)) return;
	for (let i = 0; i < objects.length; i++) {
		notify(objects[i][REACTIVE_META]);
	}
}
