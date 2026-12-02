// Chart.jsx 的类型声明
// 尺寸不在这里配置：SVG 只带 viewBox，等比缩放，实际大小由外层容器决定。

export type ChartAxis = "left" | "right";
export type ChartSeriesType = "line" | "bar";

/** camelCase、kebab-case、--var 均可；也接受真实 CSSStyleDeclaration */
export type ChartStyle =
	| Partial<CSSStyleDeclaration>
	| Record<string, string | number>;

export interface ChartSeries {
	/** 系列名，同时作为图例文案与 hidden 的键 */
	name: string;
	/** 数值，长度应与 labels 一致（不足处显示为 —） */
	data: readonly number[];
	/** 颜色，缺省按内置色板依次取 */
	color?: string;
	/** 缺省 "line" */
	type?: ChartSeriesType | (string & {});
	/** 绑定的 Y 轴，缺省 "left" */
	axis?: ChartAxis;
	/** 仅 type="line" 有效：折线下方填充渐变面积 */
	fill?: boolean;
}

/**
 * 单轴配置。
 * fmt 收到的是刻度/数据点的原始数值（对数轴上已经是 10^t，不是指数 t），
 * 第二个参数是该轴当前是否对数刻划。
 */
export interface ChartScaleConfig {
	/** 该轴是否对数刻划，缺省 false */
	log?: boolean;
	/** 该轴数值格式化，优先于全局 fmt */
	fmt?: ((value: number, isLog: boolean) => string) | null;
}

export interface ChartScalesConfig {
	left?: ChartScaleConfig;
	right?: ChartScaleConfig;
}

export interface ChartLegendConfig {
	/** 图例容器内联样式 */
	style?: ChartStyle | null;
}

export interface ChartTooltipConfig {
	/** tooltip 容器内联样式（在主题变量之后叠加，可覆盖） */
	style?: ChartStyle | null;
	/** X 轴标签文案格式化 */
	labelFmt?: ((label: string, index: number) => string) | null;
}

export interface ChartConfig {
	/** 头部主标题 */
	title?: string;
	/** 头部副标题 */
	sub?: string;
	/** X 轴刻度标签 */
	labels?: readonly string[];
	/** 数据系列 */
	series?: readonly ChartSeries[];
	/** 左右 Y 轴配置（log / fmt） */
	scales?: ChartScalesConfig;
	/** 作用在容器元素上的内联样式（不是 SVG 尺寸） */
	style?: ChartStyle | null;
	/** 是否渲染图例，或图例配置；缺省 true */
	legend?: boolean | ChartLegendConfig;
	/** tooltip 配置；false 关闭悬浮提示 */
	tooltip?: ChartTooltipConfig | false;
	/** 全部系列隐藏时的占位文案 */
	emptyText?: string;
	/** 全局数值格式化兜底，scales.left/right.fmt 优先 */
	fmt?: ((value: number, isLog: boolean) => string) | null;
	/** 初始隐藏的系列名 */
	hidden?: readonly string[];
}

/** update 的补丁：scales 按轴浅合并，其余字段整体替换 */
export type ChartPatch = Partial<ChartConfig>;

export interface ChartState {
	hidden: string[];
}

export interface ChartHandle {
	update(patch?: ChartPatch | null): void;
	/** 移除 tooltip、清空容器、撤销 .dv 与内联样式 */
	destroy(): void;
	/** 当前 SVG（每次重绘都是新节点） */
	readonly svg: SVGSVGElement | null;
	readonly state: ChartState;
}

export declare function renderChart(el: HTMLElement, config?: ChartConfig): ChartHandle;
