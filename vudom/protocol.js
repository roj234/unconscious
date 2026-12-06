/**
 * Server -> Client 指令操作码（微任务批处理数组中的每条元组首元素）
 */
export const OP_CREATE_EL = 1;
export const OP_CREATE_TEXT = 2;
export const OP_CREATE_ANCHOR = 3;
export const OP_SET_TEXT = 4;
export const OP_SET_ATTR = 5;
export const OP_APPEND = 6;
export const OP_INSERT_BEFORE = 7;
export const OP_REMOVE = 8;
export const OP_LISTEN = 9;
export const OP_MOUNT_SLOT = 10;
export const OP_RPC_CALL = 11;
export const OP_TRANSFER_CANVAS = 12;
export const OP_UNMOUNT_SLOT = 13;

/**
 * Client -> Server 消息操作码（实时单发）
 */
export const C2S_EVENT = 1;
export const C2S_RPC_RESULT = 2;

/**
 * 事件修饰符位掩码
 */
export const MOD_NONE = 0;
export const MOD_PREVENT = 1 << 0;
export const MOD_STOP = 1 << 1;
export const MOD_SELF = 1 << 2;
export const MOD_CAPTURE = 1 << 3;
export const MOD_ONCE = 1 << 4;
export const MOD_PASSIVE = 1 << 5;

/** @type {Record<string, number>} */
export const MODIFIER_MAP = Object.freeze({
	prevent: MOD_PREVENT,
	stop: MOD_STOP,
	self: MOD_SELF,
	capture: MOD_CAPTURE,
	once: MOD_ONCE,
	passive: MOD_PASSIVE,
});
