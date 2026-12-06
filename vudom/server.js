import {
	C2S_EVENT,
	C2S_RPC_RESULT,
	MOD_NONE,
	MODIFIER_MAP,
	OP_APPEND,
	OP_CREATE_ANCHOR,
	OP_CREATE_EL,
	OP_CREATE_TEXT,
	OP_INSERT_BEFORE,
	OP_LISTEN,
	OP_MOUNT_SLOT,
	OP_REMOVE,
	OP_RPC_CALL,
	OP_SET_ATTR,
	OP_SET_TEXT,
	OP_TRANSFER_CANVAS,
} from './protocol.js';
import {createScope, disposeScope, isReactive, onScopeDispose, runInScope, valueOf, watch,} from './reactive.js';

export * from './reactive.js';
export { jsx } from './jsx.js';

const FOREACH_MARKER = Symbol('foreach');

/** @type {ServerEnvironment | null} */
let activeServer = null;

/**
 * 获取当前单例 ServerEnvironment
 * @returns {ServerEnvironment}
 */
function getServer() {
	if (!activeServer) {
		throw new Error('ServerEnvironment has not been initialized');
	}
	return activeServer;
}

/**
 * 解析事件属性名（如 "onClick.stop.prevent" -> { eventName: "click", flags }）
 * @param {string} propName
 */
function parseEventProp(propName) {
	const parts = propName.slice(2).split('.');
	const eventName = parts[0].toLowerCase();
	let flags = MOD_NONE;
	for (let i = 1; i < parts.length; i++) {
		const bit = MODIFIER_MAP[parts[i]];
		if (bit) flags |= bit;
	}
	return { eventName, flags };
}

/**
 * 判断值是否为可直接作为文本节点渲染的原始值
 * @param {any} v
 */
function isPrimitiveText(v) {
	return typeof v === 'string' || typeof v === 'number';
}

/**
 * 创建按需更新的列表 stub，复用已有 DOM 节点
 * @template T, K, E
 * @param {T[] | { value: T[] }} list
 * @param {(item: T, index: number) => E} renderItem
 * @param {(item: T, index: number) => K} [keyFunc]
 */
export function foreach(list, renderItem, keyFunc = (item) => /** @type {any} */ (item)) {
	return {
		[FOREACH_MARKER]: true,
		list,
		renderItem,
		keyFunc,
	};
}

/**
 * Worker 侧渲染环境（单例）
 */
export class ServerEnvironment {
	#nextNodeId = 1;
	#nextCallId = 1;
	/** @type {any[]} */
	#queue = [];
	#flushScheduled = false;
	/** @type {Map<number, Map<string, Function>>} */
	#handlers = new Map();
	/** @type {Map<number, { resolve: Function, reject: Function }>} */
	#pendingRpc = new Map();
	#send;
	/**
	 * @param {(packet: any, transfer?: Transferable[]) => void} send
	 */
	constructor(send) {
		this.#send = send;

		activeServer = this;
	}

	/**
	 * 接收来自 Client 的数据包
	 * @param {any} packet
	 */
	receive(packet) {
		if (!Array.isArray(packet)) return;
		const op = packet[0];
		if (op === C2S_EVENT) {
			const [, nodeId, eventName, payload] = packet;
			const fn = this.#handlers.get(nodeId)?.get(eventName);
			if (fn) fn(payload);
		} else if (op === C2S_RPC_RESULT) {
			const [, callId, ok, data] = packet;
			const pending = this.#pendingRpc.get(callId);
			if (!pending) return;
			this.#pendingRpc.delete(callId);
			if (ok) pending.resolve(data);
			else pending.reject(new Error(String(data)));
		}
	}

	/**
	 * 将组件挂载到指定 slot，返回卸载函数
	 * @param {string} slotId
	 * @param {any} component
	 * @returns {() => void}
	 */
	attach(slotId, component) {
		const scope = createScope();
		const slotNodeId = this.#nextNodeId++;
		let closed = false;

		this.#emit([OP_MOUNT_SLOT, slotId, slotNodeId]);

		const rootIds = runInScope(scope, () => {
			const vnode = typeof component === 'function' ? component() : component;
			return this.#render(vnode, slotNodeId, 0);
		});

		return () => {
			if (closed) return;
			closed = true;
			disposeScope(scope);
			this.#removeIds(rootIds);
		};
	}

	/**
	 * 逃生舱：向主线程目标 DOM 节点发起异步 RPC（调用方法或读取属性）
	 * @param {number | { id: number }} target
	 * @param {string} action
	 * @param {...any} args
	 * @returns {Promise<any>}
	 */
	rpc(target, action, ...args) {
		const nodeId = typeof target === 'number' ? target : target.id;
		const callId = this.#nextCallId++;
		return new Promise((resolve, reject) => {
			this.#pendingRpc.set(callId, { resolve, reject });
			this.#emit([OP_RPC_CALL, callId, nodeId, action, args]);
		});
	}

	/**
	 * 逃生舱：将主线程 <canvas> 控制权转移为 OffscreenCanvas 传回 Worker
	 * @param {number | { id: number }} target
	 * @returns {Promise<OffscreenCanvas>}
	 */
	transferCanvas(target) {
		const nodeId = typeof target === 'number' ? target : target.id;
		const callId = this.#nextCallId++;
		return new Promise((resolve, reject) => {
			this.#pendingRpc.set(callId, { resolve, reject });
			this.#emit([OP_TRANSFER_CANVAS, callId, nodeId]);
		});
	}

	/** @param {any[]} cmd */
	#emit(cmd) {
		this.#queue.push(cmd);
		if (!this.#flushScheduled) {
			this.#flushScheduled = true;
			queueMicrotask(() => this.#flush());
		}
	}

	#flush() {
		this.#flushScheduled = false;
		if (this.#queue.length === 0) return;
		const batch = this.#queue;
		this.#queue = [];
		this.#send(batch);
	}

	/**
	 * @param {number} parentId
	 * @param {number} childId
	 * @param {number} anchorId
	 */
	#insert(parentId, childId, anchorId) {
		if (parentId === 0) return;
		if (anchorId) {
			this.#emit([OP_INSERT_BEFORE, parentId, childId, anchorId]);
		} else {
			this.#emit([OP_APPEND, parentId, childId]);
		}
	}

	/** @param {number[]} ids */
	#removeIds(ids) {
		for (let i = 0; i < ids.length; i++) {
			this.#emit([OP_REMOVE, ids[i]]);
		}
	}

	/**
	 * 创建元素句柄，供 ref 回调使用
	 * @param {number} id
	 */
	#createStub(id) {
		return {
			id,
			rpc: (action, ...args) => this.rpc(id, action, ...args),
			transferCanvas: () => this.transferCanvas(id),
		};
	}

	/**
	 * 将任意可渲染节点递归转换为 DOM 指令并返回顶层节点 ID 列表
	 * @param {any} input
	 * @param {number} parentId
	 * @param {number} anchorId
	 * @returns {number[]}
	 */
	#render(input, parentId, anchorId) {
		if (input == null || typeof input === 'boolean') {
			return [];
		}

		if (isPrimitiveText(input)) {
			const id = this.#nextNodeId++;
			this.#emit([OP_CREATE_TEXT, id, String(input)]);
			this.#insert(parentId, id, anchorId);
			return [id];
		}

		if (Array.isArray(input)) {
			/** @type {number[]} */
			const ids = [];
			for (let i = 0; i < input.length; i++) {
				const childIds = this.#render(input[i], parentId, anchorId);
				for (let j = 0; j < childIds.length; j++) ids.push(childIds[j]);
			}
			return ids;
		}

		if (input[FOREACH_MARKER]) {
			return this.#renderForeach(input, parentId, anchorId);
		}

		if (isReactive(input)) {
			return this.#renderReactive(input, parentId, anchorId);
		}

		if (typeof input === 'object' && 'tag' in input) {
			return this.#renderElement(input, parentId, anchorId);
		}

		return [];
	}

	/**
	 * 渲染响应式插槽（文本走原地 SET_TEXT 快速路径，子树走 scope 替换）
	 * @param {any} reactiveVal
	 * @param {number} parentId
	 * @param {number} anchorId
	 * @returns {number[]}
	 */
	#renderReactive(reactiveVal, parentId, anchorId) {
		const slotAnchor = this.#nextNodeId++;
		this.#emit([OP_CREATE_ANCHOR, slotAnchor]);
		this.#insert(parentId, slotAnchor, anchorId);

		/** @type {import('./reactive.js').EffectScope | null} */
		let childScope = null;
		/** @type {number[]} */
		let childIds = [];
		let isSingleText = false;

		const updateSlot = () => {
			const val = valueOf(reactiveVal);

			// 文本快速路径：原地更新文本节点，不销毁重建
			if (isSingleText && isPrimitiveText(val)) {
				this.#emit([OP_SET_TEXT, childIds[0], String(val)]);
				return;
			}

			if (childScope) {
				disposeScope(childScope);
				childScope = null;
			}
			if (childIds.length > 0) {
				this.#removeIds(childIds);
				childIds = [];
			}

			isSingleText = isPrimitiveText(val);
			childScope = createScope();
			childIds = runInScope(childScope, () => this.#render(val, parentId, slotAnchor));
		};

		watch(reactiveVal, updateSlot, true);

		onScopeDispose(() => {
			if (childScope) disposeScope(childScope);
			this.#removeIds(childIds);
		});

		return [slotAnchor];
	}

	/**
	 * 渲染 foreach 列表
	 * @param {{ list: any, renderItem: Function, keyFunc: Function }} stub
	 * @param {number} parentId
	 * @param {number} anchorId
	 * @returns {number[]}
	 */
	#renderForeach(stub, parentId, anchorId) {
		const listAnchor = this.#nextNodeId++;
		this.#emit([OP_CREATE_ANCHOR, listAnchor]);
		this.#insert(parentId, listAnchor, anchorId);

		/** @type {Map<any, { ids: number[], scope: import('./reactive.js').EffectScope }>} */
		const entries = new Map();

		const reconcile = () => {
			const arr = valueOf(stub.list) || [];
			/** @type {any[]} */
			const newKeys = new Array(arr.length);
			/** @type {Set<any>} */
			const newKeySet = new Set();

			for (let i = 0; i < arr.length; i++) {
				const k = stub.keyFunc(arr[i], i);
				newKeys[i] = k;
				newKeySet.add(k);
			}

			// 卸载已移除的项
			for (const [k, entry] of entries) {
				if (!newKeySet.has(k)) {
					disposeScope(entry.scope);
					this.#removeIds(entry.ids);
					entries.delete(k);
				}
			}

			// 从后往前对齐顺序，复用已有节点并插入新节点
			let nextAnchor = listAnchor;
			for (let i = arr.length - 1; i >= 0; i--) {
				const k = newKeys[i];
				let entry = entries.get(k);
				if (entry) {
					for (let j = 0; j < entry.ids.length; j++) {
						this.#insert(parentId, entry.ids[j], nextAnchor);
					}
				} else {
					const scope = createScope();
					const ids = runInScope(scope, () =>
						this.#render(stub.renderItem(arr[i], i), parentId, nextAnchor)
					);
					entry = { ids, scope };
					entries.set(k, entry);
				}
				if (entry.ids.length > 0) {
					nextAnchor = entry.ids[0];
				}
			}
		};

		reconcile();
		if (isReactive(stub.list)) {
			watch(stub.list, reconcile);
		}

		onScopeDispose(() => {
			for (const entry of entries.values()) {
				disposeScope(entry.scope);
				this.#removeIds(entry.ids);
			}
			entries.clear();
		});

		return [listAnchor];
	}

	/**
	 * 渲染 JSX 元素或函数组件
	 * @param {{ tag: any, props: Record<string, any> | null, children?: any[] }} vnode
	 * @param {number} parentId
	 * @param {number} anchorId
	 * @returns {number[]}
	 */
	#renderElement(vnode, parentId, anchorId) {
		const { tag, props, children } = vnode;

		if (typeof tag === 'function') {
			const compProps = props ? { ...props, children } : { children };
			return this.#render(tag(compProps), parentId, anchorId);
		}

		const nodeId = this.#nextNodeId++;
		this.#emit([OP_CREATE_EL, nodeId, tag]);

		if (props) {
			for (const key in props) {
				const val = props[key];
				if (key === 'ref') {
					const stub = this.#createStub(nodeId);
					if (typeof val === 'function') val(stub);
					else if (val && typeof val === 'object') val.value = stub;
					continue;
				}

				if (key.length > 2 && key.startsWith('on') && typeof val === 'function') {
					const { eventName, flags } = parseEventProp(key);
					let map = this.#handlers.get(nodeId);
					if (!map) {
						map = new Map();
						this.#handlers.set(nodeId, map);
						onScopeDispose(() => this.#handlers.delete(nodeId));
					}
					map.set(eventName, val);
					this.#emit([OP_LISTEN, nodeId, eventName, flags]);
					continue;
				}

				if (isReactive(val)) {
					watch(val, () => {
						this.#emit([OP_SET_ATTR, nodeId, key, valueOf(val)]);
					}, true);
				} else {
					this.#emit([OP_SET_ATTR, nodeId, key, val]);
				}
			}
		}

		if (children) {
			this.#render(children, nodeId, 0);
		}

		this.#insert(parentId, nodeId, anchorId);
		return [nodeId];
	}
}

/**
 * 单例便捷函数：将组件挂载到指定 slot
 * @param {string} slotId
 * @param {any} component
 */
export const attach = (slotId, component) => getServer().attach(slotId, component);

/**
 * 单例便捷函数：异步 RPC 逃生舱
 * @param {number | { id: number }} target
 * @param {string} action
 * @param {...any} args
 */
export const rpc = (target, action, ...args) => getServer().rpc(target, action, ...args);

/**
 * 单例便捷函数：OffscreenCanvas 逃生舱
 * @param {number | { id: number }} target
 */
export const transferCanvas = target => getServer().transferCanvas(target);
