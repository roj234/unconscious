import {
	C2S_EVENT,
	C2S_RPC_RESULT,
	MOD_CAPTURE,
	MOD_ONCE,
	MOD_PASSIVE,
	MOD_PREVENT,
	MOD_SELF,
	MOD_STOP,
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

const NODE_ID = Symbol('vudom_node_id');
const SVG_NS = 'http://www.w3.org/2000/svg';
const SVG_TAGS = new Set([
	'svg', 'path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'ellipse',
	'g', 'defs', 'use', 'text', 'tspan', 'clipPath', 'mask', 'linearGradient',
	'radialGradient', 'stop', 'symbol', 'foreignObject',
]);

/** 直接走 DOM property 而非 setAttribute 的常用属性 */
const DOM_PROPS = new Set(['value', 'checked', 'selected', 'selectedIndex', 'indeterminate']);

/**
 * 提取可结构化克隆的事件快照
 * @param {Event} e
 */
function serializeEvent(e) {
	/** @type {Record<string, any>} */
	const data = {
		type: e.type,
		timeStamp: e.timeStamp,
	};

	if ('altKey' in e) {
		data.altKey = /** @type {any} */ (e).altKey;
		data.ctrlKey = /** @type {any} */ (e).ctrlKey;
		data.metaKey = /** @type {any} */ (e).metaKey;
		data.shiftKey = /** @type {any} */ (e).shiftKey;
	}
	if ('clientX' in e) {
		const me = /** @type {MouseEvent} */ (e);
		data.clientX = me.clientX;
		data.clientY = me.clientY;
		data.pageX = me.pageX;
		data.pageY = me.pageY;
		data.offsetX = me.offsetX;
		data.offsetY = me.offsetY;
		data.button = me.button;
		data.buttons = me.buttons;
	}
	if ('key' in e) {
		const ke = /** @type {KeyboardEvent} */ (e);
		data.key = ke.key;
		data.code = ke.code;
		data.repeat = ke.repeat;
	}
	if ('deltaY' in e) {
		const we = /** @type {WheelEvent} */ (e);
		data.deltaX = we.deltaX;
		data.deltaY = we.deltaY;
	}

	const t = /** @type {any} */ (e.target);
	if (t) {
		/** @type {Record<string, any>} */
		const target = {};
		if ('value' in t) target.value = t.value;
		if ('checked' in t) target.checked = t.checked;
		if ('selectedIndex' in t) target.selectedIndex = t.selectedIndex;
		if (t[NODE_ID] != null) target.nodeId = t[NODE_ID];
		data.target = target;
	}

	return data;
}

/**
 * 设置元素属性/样式/DOM property
 * @param {Element} el
 * @param {string} name
 * @param {any} val
 */
function applyAttr(el, name, val) {
	if (name === 'className') name = 'class';

	if (name === 'style') {
		const style = /** @type {HTMLElement} */ (el).style;
		if (val == null || val === false) {
			el.removeAttribute('style');
		} else if (typeof val === 'string') {
			style.cssText = val;
		} else if (typeof val === 'object') {
			for (const k in val) {
				style[k] = val[k] ?? '';
			}
		}
		return;
	}

	if (DOM_PROPS.has(name)) {
		/** @type {any} */ (el)[name] = val ?? '';
		return;
	}

	if (val == null || val === false) {
		el.removeAttribute(name);
	} else if (val === true) {
		el.setAttribute(name, '');
	} else {
		el.setAttribute(name, String(val));
	}
}

/**
 * 主线程（浏览器）渲染环境
 */
export class ClientEnvironment {
	/** @type {Map<string, HTMLElement>} */
	#slots = new Map();
	/** @type {Map<number, Node>} */
	#nodes = new Map();
	#send;
	/**
	 * @param {(packet: any, transfer?: Transferable[]) => void} send
	 */
	constructor(send) {
		this.#send = send;
	}

	/**
	 * 注册可挂载组件的 DOM 容器
	 * @param {string} id
	 * @param {HTMLElement} parent
	 */
	registerSlot(id, parent) {
		this.#slots.set(id, parent);
	}

	/**
	 * 接收来自 Server 的批处理指令包并执行
	 * @param {any[]} packet
	 */
	receive(packet) {
		if (!Array.isArray(packet)) return;
		for (let i = 0; i < packet.length; i++) {
			this.#exec(packet[i]);
		}
	}

	/** @param {any[]} cmd */
	#exec(cmd) {
		switch (cmd[0]) {
			case OP_CREATE_EL: {
				const [, id, tag] = cmd;
				const el = SVG_TAGS.has(tag)
					? document.createElementNS(SVG_NS, tag)
					: document.createElement(tag);
				/** @type {any} */ (el)[NODE_ID] = id;
				this.#nodes.set(id, el);
				break;
			}
			case OP_CREATE_TEXT: {
				const [, id, text] = cmd;
				const node = document.createTextNode(text);
				/** @type {any} */ (node)[NODE_ID] = id;
				this.#nodes.set(id, node);
				break;
			}
			case OP_CREATE_ANCHOR: {
				const [, id] = cmd;
				const node = document.createComment('');
				/** @type {any} */ (node)[NODE_ID] = id;
				this.#nodes.set(id, node);
				break;
			}
			case OP_SET_TEXT: {
				const [, id, text] = cmd;
				const node = /** @type {Text | undefined} */ (this.#nodes.get(id));
				if (node) node.data = text;
				break;
			}
			case OP_SET_ATTR: {
				const [, id, name, val] = cmd;
				const el = /** @type {Element | undefined} */ (this.#nodes.get(id));
				if (el) applyAttr(el, name, val);
				break;
			}
			case OP_APPEND: {
				const [, parentId, childId] = cmd;
				const parent = this.#nodes.get(parentId);
				const child = this.#nodes.get(childId);
				if (parent && child) parent.appendChild(child);
				break;
			}
			case OP_INSERT_BEFORE: {
				const [, parentId, childId, refId] = cmd;
				const parent = this.#nodes.get(parentId);
				const child = this.#nodes.get(childId);
				const ref = this.#nodes.get(refId) || null;
				if (parent && child) parent.insertBefore(child, ref);
				break;
			}
			case OP_REMOVE: {
				const [, id] = cmd;
				const node = this.#nodes.get(id);
				if (node) {
					if (node.parentNode) node.parentNode.removeChild(node);
					this.#cleanupSubtree(node);
				}
				break;
			}
			case OP_LISTEN: {
				const [, id, eventName, flags] = cmd;
				const node = this.#nodes.get(id);
				if (!node) break;
				const options = {
					capture: Boolean(flags & MOD_CAPTURE),
					once: Boolean(flags & MOD_ONCE),
					passive: Boolean(flags & MOD_PASSIVE),
				};
				node.addEventListener(eventName, (e) => {
					if ((flags & MOD_SELF) && e.target !== e.currentTarget) return;
					if (flags & MOD_PREVENT) e.preventDefault();
					if (flags & MOD_STOP) e.stopPropagation();
					this.#send([C2S_EVENT, id, eventName, serializeEvent(e)]);
				}, options);
				break;
			}
			case OP_MOUNT_SLOT: {
				const [, slotId, slotNodeId] = cmd;
				const parent = this.#slots.get(slotId);
				if (parent) {
					this.#nodes.set(slotNodeId, parent);
				}
				break;
			}
			case OP_RPC_CALL: {
				const [, callId, nodeId, action, args] = cmd;
				this.#handleRpc(callId, nodeId, action, args);
				break;
			}
			case OP_TRANSFER_CANVAS: {
				const [, callId, nodeId] = cmd;
				const canvas = /** @type {HTMLCanvasElement | undefined} */ (this.#nodes.get(nodeId));
				try {
					if (!canvas || typeof canvas.transferControlToOffscreen !== 'function') {
						throw new Error('Target node is not a transferable canvas');
					}
					const offscreen = canvas.transferControlToOffscreen();
					this.#send([C2S_RPC_RESULT, callId, true, offscreen], [offscreen]);
				} catch (err) {
					this.#send([C2S_RPC_RESULT, callId, false, err instanceof Error ? err.message : String(err)]);
				}
				break;
			}
		}
	}

	/**
	 * 递归清理已移除子树在 _nodes 中的引用
	 * @param {Node} node
	 */
	#cleanupSubtree(node) {
		const id = /** @type {any} */ (node)[NODE_ID];
		if (id != null) this.#nodes.delete(id);
		const children = node.childNodes;
		for (let i = 0; i < children.length; i++) {
			this.#cleanupSubtree(children[i]);
		}
	}

	/**
	 * 执行异步 RPC 调用并回传结果
	 * @param {number} callId
	 * @param {number} nodeId
	 * @param {string} action
	 * @param {any[]} args
	 */
	async #handleRpc(callId, nodeId, action, args) {
		try {
			const node = /** @type {any} */ (this.#nodes.get(nodeId));
			if (!node) throw new Error(`Node ${nodeId} not found`);
			const member = node[action];
			const result = typeof member === 'function'
				? await member.apply(node, args)
				: member;
			this.#send([C2S_RPC_RESULT, callId, true, result]);
		} catch (err) {
			this.#send([C2S_RPC_RESULT, callId, false, err instanceof Error ? err.message : String(err)]);
		}
	}
}
