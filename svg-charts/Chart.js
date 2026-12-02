import "./Chart.css";
import {$cleanup} from "unconscious";

/* viewBox 内部坐标空间；实际显示尺寸完全交给外层容器，SVG 等比无损缩放 */
const VB_W = 860;
const VB_H = 400;

const TICK_TARGET = 5;
const LOG_TICK_MAX = 6;

/**
 * 对数轴刻度候选：优先整数量级（10^n），
 * 数量级太少（例如 1~2 只跨 1 个数量级）时退而用 1/2/5 (或 1/2) 细分，
 * 保证任何值域下都有 3~6 条刻度，而不是只有两条。
 */
function logTicks(lo, hi) {
	const top = Math.pow(10, hi);
	const expStep = Math.max(1, Math.ceil((hi - lo) / (LOG_TICK_MAX - 1)));
	const build = mant => {
		const out = [];
		for (let e = lo; e <= hi; e += expStep) {
			for (const m of mant) {
				const v = m * Math.pow(10, e);
				if (v > top * (1 + 1e-9)) continue;
				out.push(+v.toPrecision(12));
			}
		}
		return out;
	};
	for (const mant of [[1, 2, 5], [1, 2], [1]]) {
		const vals = build(mant);
		if (vals.length <= LOG_TICK_MAX) return vals;
	}
	return build([1]);
}

/* “整齐”的步长：1 / 2 / 2.5 / 5 × 10^n */
function niceStep(raw) {
	if (!(raw > 0) || !Number.isFinite(raw)) return 1;
	const e = Math.floor(Math.log10(raw));
	const f = raw / Math.pow(10, e);
	const m = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
	return m * Math.pow(10, e);
}

const PALETTE = ["#4c8dff", "#f2994a", "#27ae60", "#eb5757", "#9b51e0", "#2d9cdb"];

/** style 支持：普通对象(camelCase/kebab/--var) 或真实 CSSStyleDeclaration */
function applyStyle(node, style) {
	if (!style || typeof style !== 'object') return;
	Object.assign(node.style, style);
}

let mctx = null;
function measure(text, font) {
	mctx ??= <canvas/>.getContext("2d");
	mctx.font = font;
	return mctx.measureText(String(text)).width;
}

function plain(v) {
	if (v == null || !Number.isFinite(v)) return "—";
	return v.toPrecision(2);
}

/**
 * @param {HTMLElement} el
 * @param {AiChat.ChartConfig} config
 * @return {{readonly svg: null, update(*): void, destroy(): void, readonly state: {hidden}}|{hidden: any[]}|null}
 */
export function renderChart(el, config) {
	let cfg = {
		labels: [],
		series: [],
		scales: {},
		legend: true,
		tooltip: {},
		emptyText: "所有系列已隐藏",
		hidden: [],
		...config
	};

	el.classList.add("dv");
	applyStyle(el, cfg.style);

	const scaleOf = ax => ((cfg.scales && cfg.scales[ax]) || {});
	/* 系列默认值：log 由系列自行声明，同轴任一 log 系列即整轴对数 */
	const normSeries = () => (cfg.series || []).map((s, i) => ({
		type: "line",
		axis: "left",
		fill: false,
		color: PALETTE[i % PALETTE.length],
		...s
	}));

	const series = normSeries();
	const labels = cfg.labels || [];
	const n = labels.length;
	const W = VB_W, H = VB_H;

	const fam = getComputedStyle(el).fontFamily || "system-ui";
	const tickFont = `24px ${fam}`;
	const labelFont = `24px ${fam}`;
	const LH = 12;          // 标签行高
	const mT = 18;

	const axisActive = ax => series.some(s => s.axis === ax);
	const axisLog = ax => !!scaleOf(ax).log;
	const axisColor = ax => scaleOf(ax).color ?? series.find(s => s.axis === ax)?.color ?? "var(--dv-dim)";

	/* 刻度数值格式化：scales[ax].fmt -> cfg.fmt -> 原样输出 */
	function fmtNum(v, ax) {
		const sc = scaleOf(ax);
		const f = typeof sc.fmt === "function" ? sc.fmt : cfg.fmt;
		if (typeof f === "function") return String(f(v, !!sc.log));
		return plain(v, !!sc.log);
	}

	/* —— 值域 —— */
	function extent(ax) {
		const vals = series.filter(s => s.axis === ax).flatMap(s => s.data);
		if (!vals.length) return [0, 1];

		if (axisLog(ax)) {
			const pos = vals.filter(v => v > 0);
			if (!pos.length) return [0, 1];
			let lo = Math.floor(Math.log10(Math.min(...pos)));
			let hi = Math.ceil(Math.log10(Math.max(...pos)));
			if (hi - lo < 1) hi = lo + 1; // 至少一个数量级，配合 1/2/5 细分
			return [lo, hi];
		}

		let lo = Math.min(...vals), hi = Math.max(...vals);
		if (lo > 0) lo = 0;           // 全正数序列从 0 起，柱状图才有基线
		if (!(hi > lo)) hi = lo + 1;
		const step = niceStep((hi - lo) / TICK_TARGET);
		return [Math.floor(lo / step) * step, Math.ceil(hi / step) * step];
	}

	/* 按整齐步长反推刻度：返回 [{ v: 真实值, p: 0~1 归一化位置 }] */
	function axisTicks(ax) {
		const [lo, hi] = extent(ax);
		const out = [];
		if (axisLog(ax)) {
			const dec = hi - lo;
			for (const v of logTicks(lo, hi)) {
				out.push({ v, p: (Math.log10(v) - lo) / dec });
			}
		} else {
			const step = niceStep((hi - lo) / TICK_TARGET);
			const cnt = Math.max(Math.round((hi - lo) / step), 1);
			for (let i = 0; i <= cnt; i++) {
				out.push({ v: +(lo + i * step).toPrecision(12), p: i / cnt });
			}
		}
		return out;
	}


	const extents = {
		left: extent('left'),
		right: extent('right')
	}

	const makeY = (ax, ih) => {
		const [lo, hi] = extents[ax];
		return v => {
			const t = axisLog(ax) ? Math.log10(Math.max(v, 1e-9)) : v;
			return ih - ((t - lo) / (hi - lo)) * ih;
		};
	};

	const tickVal = (ax, p) => {
		const [lo, hi] = extents[ax];
		const t = lo + p * (hi - lo);
		return axisLog(ax) ? Math.pow(10, t) : t;
	};

	/* —— 左右留白：按刻度文字实测宽度自适应（viewBox 内部布局，随 SVG 一起缩放） —— */
	const actL = axisActive("left"), actR = axisActive("right");
	const ticksL = actL ? axisTicks("left") : [];
	const ticksR = actR ? axisTicks("right") : [];
	let mL = 16, mR = 16;
	if (actL) {
		const wMax = Math.max(0, ...ticksL.map(t => measure(fmtNum(t.v, "left"), tickFont)));
		mL = Math.ceil(wMax) + 14;
	}
	if (actR) {
		const wMax = Math.max(0, ...ticksR.map(t => measure(fmtNum(t.v, "right"), tickFont)));
		mR = Math.ceil(wMax) + 14;
	}

	const iw = Math.max(W - mL - mR, 20);
	const stepX = iw / Math.max(n, 1);

	/* —— 标签自动倾斜：0°→45° 找最小可行角度 —— */
	const widest = labels.reduce((a, t) => Math.max(a, measure(t, labelFont)), 0);
	const footprint = (w, hh, deg) => {
		const r = deg * Math.PI / 180;
		return w * Math.cos(r) + hh * Math.sin(r);
	};
	let angle = 45;
	for (let a = 0; a <= 45; a += 3) {
		if (footprint(widest, LH, a) <= stepX - 4) { angle = a; break; }
	}
	const rad = angle * Math.PI / 180;
	const vExtent = angle > 0 ? widest * Math.sin(rad) + LH * Math.cos(rad) : LH;
	const mB = Math.ceil(12 + vExtent);
	const ih = Math.max(H - mT - mB, 20);

	const yTop = mT, yBot = mT + ih;
	const clamp = v => Math.max(yTop, Math.min(yBot, v));
	const defs = <defs />;
	const groups = series.map((v, i) => <g style="transition:opacity 0.1s ease"/>);
	const labelsGroup = <g/>;
	const tickGroup = <g/>;

	/* 网格 + 双轴刻度（轴无可见系列则整条不画） */
	const updateTicks = () => {
		tickGroup.replaceChildren();

		for (const t of ticksL) {
			const y = yTop + ih * (1 - t.p);
			tickGroup.append(<line x1={mL} y1={y} x2={mL + iw} y2={y} style={{ stroke: "var(--dv-grid)" }} stroke-width="1" />);
			tickGroup.append(<text x={mL - 8} y={y + 4} className="-axis -l" text-anchor="end" style={{ fill: axisColor("left") }}>{fmtNum(t.v, "left")}</text>);
		}
		for (const t of ticksR) {
			const y = yTop + ih * (1 - t.p);
			tickGroup.append(<text x={mL + iw + 8} y={y + 4} className="-axis -r" style={{ fill: axisColor("right") }}>{fmtNum(t.v, "right")}</text>);
		}

		tickGroup.append(<line x1={mL} y1={yBot} x2={mL + iw} y2={yBot} style={{ stroke: "var(--dv-axis)" }} />);
	};
	updateTicks();

	/* X 轴标签（自动倾斜） */
	labels.forEach((lb, i) => {
		const x = mL + stepX * (i + 0.5);
		const node = angle > 0
			? <text className="-label -twist" text-anchor="end" style={{ fill: "var(--dv-dim)" }} transform={`translate(${x},${yBot + 12}) rotate(-${angle})`}>{lb}</text>
			: <text className="-label -straight" x={x} y={yBot + 20} text-anchor="middle" style={{ fill: "var(--dv-dim)" }}>{lb}</text>;
		applyStyle(node, cfg.labelStyle);
		labelsGroup.append(node);
	});

	/* 柱状图 */
	series.forEach((s, j) => {
		if (s.type !== "bar") return;
		const y = makeY(s.axis, ih), bw = stepX * 0.55;
		const baseVal = axisLog(s.axis) ? tickVal(s.axis, 0) : 0;
		const y0 = clamp(yTop + y(baseVal));
		s.data.forEach((v, i) => {
			if (v === extents[s.axis][0]) return;
			const x = mL + stepX * (i + 0.5) - bw / 2;
			const yv = clamp(yTop + y(v));
			const top = Math.min(y0, yv);
			const hgt = Math.max(Math.abs(y0 - yv), 0.5);
			const bar = <rect x={x} y={top} width={bw} height={hgt} rx="2" fill={s.color} />;
			applyStyle(bar, s.style);
			applyStyle(bar, s.styles?.[i]);
			groups[j].append(bar);
		});
	});

	/* 面积填充（先全部填充，再画线） */
	series.forEach((s, idx) => {
		if (s.type !== "line") return;
		const fill = s.fill;
		if (!fill || !s.data.length) return;
		const y = makeY(s.axis, ih);
		const baseVal = axisLog(s.axis) ? tickVal(s.axis, 0) : 0;
		const by = clamp(yTop + y(baseVal));
		const pts = s.data.map((v, i) => [mL + stepX * (i + 0.5), clamp(yTop + y(v))]);
		let d = `M ${pts[0][0]} ${pts[0][1]}`;
		for (let i = 1; i < pts.length; i++) d += ` L ${pts[i][0]} ${pts[i][1]}`;
		d += ` L ${pts[pts.length - 1][0]} ${by} L ${pts[0][0]} ${by} Z`;

		const useOpacity = s.opacity ?? 0.85;

		if (useOpacity) {
			defs.append(
				<linearGradient id={`dv-fill-${idx}`} x1="0" y1="0" x2="0" y2="1">
					<stop offset="0%" stop-color={s.color}  stop-opacity={useOpacity} />
					<stop offset="100%" stop-color={s.color} stop-opacity="0" />
				</linearGradient>
			);
			groups[idx].append(<path d={d} fill={`url(#dv-fill-${idx})`} />);
		} else {
			const filler = <path d={d} />;
			if (typeof fill === 'string') filler.style.fill = s.fill;
			else applyStyle(filler, fill);
			groups[idx].append(filler);
		}
	});

	/* 折线 + 数据点 */
	series.forEach((s, idx) => {
		if (s.type !== "line") return;
		if (!s.data.length) return;
		const y = makeY(s.axis, ih);

		const strokeWidth = s.style?.strokeWidth ?? 3;
		if (strokeWidth > 0) {
			const pts = s.data.map((v, i) => `${mL + stepX * (i + 0.5)},${clamp(yTop + y(v))}`).join(" ");
			const pl = <polyline points={pts} fill="none" stroke={s.color} stroke-width={strokeWidth} stroke-linejoin="round" stroke-linecap="round"/>;
			applyStyle(pl, s.style);
			groups[idx].append(pl);
		}

		const pointRadius = s.pointStyle?.r ?? 3.5;
		if (pointRadius > 0) {
			s.data.forEach((v, i) => {
				const cr = <circle cx={mL + stepX * (i + 0.5)} cy={clamp(yTop + y(v))} style={{ fill: "var(--dv-card)", r: pointRadius }} stroke={s.color} stroke-width="2" />;
				applyStyle(cr, s.pointStyle);
				groups[idx].append(cr);
			});
		}
	});

	/* 组装 SVG：只给 viewBox，尺寸交给外层容器 */
	const svg = (
		<svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet" role="img">
			{defs}
			{tickGroup}
			{labelsGroup}
			{...groups}
		</svg>
	);

	const emptyEl = <div className="dv-empty" style={{ display: series.length ? "none" : "flex" }}>{cfg.emptyText}</div>;
	const plot = <div className="dv-plot">{svg}{emptyEl}</div>;

	const legendEl = cfg.legend ? (
		<div className="dv-legend">
			{series.map((s, i) => (<span onClick={(ev) => {
				const off = ev.target.classList.toggle('off');
				groups[i].classList.toggle('off', off);
			}}><i className="dv-dot" style={{ background: s.color }} />{s.name}</span>))}
		</div>
	) : null;

	const head = (cfg.title || cfg.sub) ? (
		<div className="dv-head">
			{cfg.title ? <h3 className="dv-title">{cfg.title}</h3> : null}
			{cfg.sub ? <p className="dv-sub">{cfg.sub}</p> : null}
		</div>
	) : null;

	el.replaceChildren(...[head, legendEl, plot].filter(Boolean));

	/* —— tooltip —— */
	if (cfg.tooltip !== false) {
		/* tooltip 挂 body，避免被容器裁切 */
		const tip = <div className="dv-tip" />;

		tip.style.cssText = "";
		const css = getComputedStyle(el);
		const bg = css.getPropertyValue("--dv-tip-bg").trim();
		const bd = css.getPropertyValue("--dv-tip-bd").trim();
		const tc = css.getPropertyValue("--dv-tip-text").trim() || css.getPropertyValue("--text").trim();
		if (bg) tip.style.background = bg;
		if (bd) tip.style.borderColor = bd;
		if (tc) tip.style.color = tc;

		const opt = cfg.tooltip || {};
		applyStyle(tip, opt.style);

		const labelFmt = opt.labelFmt;

		svg.addEventListener("mousemove", e => {
			const r = svg.getBoundingClientRect();
			if (!r.width) return;
			const px = (e.clientX - r.left) * (W / r.width);
			const i = Math.floor((px - mL) / stepX);
			if (i < 0 || i >= n) { tip.remove(); return; }

			const vis = series;
			const label = labelFmt ? labelFmt(labels[i], i) : labels[i];
			tip.replaceChildren(
				<b>{label}</b>,
				...(vis.length
					? vis.map(s => (
						<div className="-row">
							<i style={{ background: s.color }} />
							{`${s.name}：`}
							<b>{fmtNum(s.data[i], s.axis)}</b>
						</div>
					))
					: [<div className="-row">无可见系列</div>])
			);
			const tw = tip.offsetWidth;
			let left = e.clientX + 16;
			if (left + tw > innerWidth - 8) left = e.clientX - tw - 16;
			tip.style.left = left + "px";
			tip.style.top = (e.clientY + 16) + "px";
			if (!tip.isConnected) document.body.append(tip);
		});
		svg.addEventListener("mouseleave", () => { tip.remove(); });

		$cleanup(svg, () => tip.remove());
	}

	return {
		update(patch) {
			if (!patch) return;
			const next = { ...cfg, ...patch };
			/* scales 按轴浅合并，避免只改 right 把 left 冲掉 */
			if (patch.scales) {
				next.scales = {
					left: { ...(cfg.scales || {}).left, ...patch.scales.left },
					right: { ...(cfg.scales || {}).right, ...patch.scales.right }
				};
			}
			cfg = next;
			if (patch.hidden) state.hidden = new Set(patch.hidden);
			if (patch.style) applyStyle(el, patch.style);
			paint();
		},
	};
}