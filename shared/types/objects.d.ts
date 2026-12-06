
// 反序列化时应当使用的对象原型：仅提供toString
export const betterObject: Record<never, never>;

// 语义正确的 lookup
export function immutableObjectMap<T extends Record<any, any>>(input: T): Readonly<T>;

/**
 * Deep equality comparison with support for objects, arrays, Maps, Sets,
 * ArrayBuffer views, RegExp, valueOf/toString custom objects, and NaN.
 *
 * Optionally ignores specified keys on plain objects.
 *
 * This function is a modified version of https://www.npmjs.com/package/fast-deep-equal
 *
 * @param a - First value to compare.
 * @param b - Second value to compare.
 * @param ignoredKeys - A Set of property names to ignore when comparing top-level objects.
 * @returns `true` if values are deeply equal, otherwise `false`.
 */
export function deepEqual(
    a: any,
    b: any,
    ignoredKeys?: ReadonlySet<string>
): boolean;

type RepOp<T>   = { readonly $: '='; readonly v: T };
type SpliceOp   = { readonly $: '['; readonly v: [[start: number, deleteCount: number, ...rest: unknown[]], expectedLength: number] };
type StringOp   = { readonly $: 's'; readonly v: [start: number, deleteCount: number, substring: string, expectedLength: number] };
type DelOp      = { readonly $: '-' };

type DeltaOp<T = unknown> = RepOp<T> | SpliceOp | StringOp | DelOp;

/* ── 递归差异类型 ── */
type Delta<T> =
// 1️⃣ 数组
    T extends readonly (infer U)[] ?
        | { [K in number]?: Delta<U> }   // 按索引修改
        | DeltaOp<T>                     // 整体替换 / splice / 删除
        // 2️⃣ 对象（含纯对象、类实例等）
        : T extends object ?
            | { [K in keyof T]?: Delta<T[K]> }   // 按属性修改
            | DeltaOp<T>                         // 整体替换 / 删除
            // 3️⃣ 原始类型
            : T | DeltaOp<T>;                       // 直接替换 或 操作符

/**
 * 返回一个覆盖值为 newVal 的 delta
 * @param newVal
 */
export function rep<T>(newVal: T): RepOp<T>;

/**
 * 计算两个同类型值的差异。
 * 无变化时返回 undefined。
 */
export function delta<T>(oldVal: T, newVal: T, ignoredKeys?: ReadonlySet<string>): Delta<T> | undefined;

/**
 * 将差异应用到对象，返回新值。
 * This function is idempotent. (patch same object multiple times is safe)
 */
export function patch<T>(obj: T, diff: Delta<T>): T;