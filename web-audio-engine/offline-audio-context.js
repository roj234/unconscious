/* ============================================================================
 *  offline-audio-context.js —— 纯 JS 实现的 Web Audio 子集
 *
 *  为什么要它：node的 web-audio-context 存在多个bug，无法正常使用
 *
 *  未实现：实时 AudioContext、PannerNode/Spatial、ChannelSplitter/Merger、MediaStream、PeriodicWave 的 disableNormalization 等
 *  缺陷：通道数上限是立体声（2）。
 *
 *  静态图：startRendering / resume 时编译依赖、声道和起止事件。
 *  普通 DSP 可合批；处理器、卷积和振荡器选表仍遵循 128 帧量子。
 * ==========================================================================*/

import {fft, ifft} from './fft.js';

export const RENDER_QUANTUM = 128;
const Q = RENDER_QUANTUM;
const channels = (n, size) => Array.from({ length: n }, () => new Float32Array(size));
const EMPTY_OUT = [];

const clampNum = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const dB2lin = (db) => Math.exp(db * (Math.LN10 / 20));

/* ==========================================================================
 *  AudioParam —— 值 + 自动化曲线 + 音频速率调制输入
 * ==========================================================================*/
class AudioParam {
  #events = [];
  #k = 0;
  #seg;
  constructor(context, defaultValue, minValue = -3.4028235e38, maxValue = 3.4028235e38) {
    this.context = context instanceof AudioNode ? context.context : context;
    if (context instanceof AudioNode) context._params.push(this);
    this.defaultValue = this._intrinsic = defaultValue;
    this.minValue = minValue;
    this.maxValue = maxValue;
    this._inputs = [];
    this._mods = null;
    this._buf = null;
    this.#reset();
  }

  /* ---------------------------------------------------------- 属性 */
  get value() {
    return this.#events.length ? this._valueAtSlow(this.context.currentTime) : this._intrinsic;
  }
  set value(v) {
    const x = clampNum(Number(v), this.minValue, this.maxValue);
    this._intrinsic = Number.isFinite(x) ? x : this.defaultValue;
    this.#reset();
  }

  /* ------------------------------------------------------ 自动化写入 */
  setValueAtTime(v, t) { this.#add({ type: 'set', time: t, value: v }); return this; }
  linearRampToValueAtTime(v, t) { this.#add({ type: 'ramp', ramp: 'lin', time: t, value: v }); return this; }
  exponentialRampToValueAtTime(v, t) { this.#add({ type: 'ramp', ramp: 'exp', time: t, value: v }); return this; }
  setTargetAtTime(v, t, tc) { this.#add({ type: 'target', time: t, value: v, tc: Math.max(1e-9, tc) }); return this; }
  setValueCurveAtTime(curve, t, dur) {
    const c = Float32Array.from(curve);
    this.#add({ type: 'curve', time: t, value: c, curve: c, dur: Math.max(1e-9, dur) });
    return this;
  }
  cancelScheduledValues(t) {
    this.#events = this.#events.filter((e) => e.time < t);
    this.#reset();
    return this;
  }
  cancelAndHoldAtTime(t) {
    const v = this._valueAtSlow(t);
    this.cancelScheduledValues(t);
    return this.setValueAtTime(v, t);
  }

  #add(e) {
    e.time = Math.max(0, Number(e.time) || 0);
    const ev = this.#events;
    let i = ev.length;
    while (i > 0 && ev[i - 1].time > e.time) i--;
    ev.splice(i, 0, e);
    this.#reset();
  }

  #reset() {
    this.#seg = { kind: 'hold', v: this._intrinsic, t0: 0 };
    this.#k = 0;
  }

  get _constant() { return !this.#events.length && !this._inputs.length; }

  /* --------------------------------------------------- 曲线求值（精确） */
  #evalSeg(s, t) {
    switch (s.kind) {
      case 'hold': return s.v;
      case 'linear': {
        const f = (t - s.t0) / (s.t1 - s.t0);
        return f <= 0 ? s.v0 : f >= 1 ? s.v1 : s.v0 + (s.v1 - s.v0) * f;
      }
      case 'exp': {
        if (t <= s.t0) return s.v0;
        if (t >= s.t1) return s.v1;
        const f = (t - s.t0) / (s.t1 - s.t0);
        if (s.v0 <= 0 || s.v1 <= 0) return s.v0 + (s.v1 - s.v0) * f;    // 规范禁止指数穿越 0
        return s.v0 * Math.pow(s.v1 / s.v0, f);
      }
      case 'target': {
        const d = t - s.t0;
        return d <= 0 ? s.v0 : s.v1 + (s.v0 - s.v1) * Math.exp(-d / s.tc);
      }
      case 'curve': {
        const c = s.curve, x = (t - s.t0) / s.dur;
        if (x <= 0) return c[0];
        if (x >= 1) return c[c.length - 1];
        const p = x * (c.length - 1), i = Math.floor(p);
        return c[i] + (c[i + 1] - c[i]) * (p - i);
      }
      default: return s.v;
    }
  }

  /**
   * 处理第 i 个事件之后，参数处于哪一段曲线。
   * 段的定义：从"上一个事件时刻"到"下一个事件时刻"之间如何取值。
   * 下一个事件是 ramp → 本段是斜坡；否则按事件本身的类型（保持 / 指数逼近 / 曲线）。
   */
  #segAfter(prevSeg, i) {
    const ev = this.#events, e = ev[i];
    const vAt = this.#evalSeg(prevSeg, e.time);          // 事件时刻的当前值
    let seg;
    if (e.type === 'set' || e.type === 'ramp') {
      seg = { kind: 'hold', v: e.value, t0: e.time };
    } else if (e.type === 'target') {
      seg = { kind: 'target', t0: e.time, v0: vAt, v1: e.value, tc: e.tc, k: Math.exp(-(1 / this.context.sampleRate) / e.tc) };
    } else if (e.type === 'curve') {
      seg = { kind: 'curve', t0: e.time, curve: e.curve, dur: e.dur };
    } else {
      seg = prevSeg;
    }
    // 下一个事件是斜坡 → 本段就是从本事件时刻出发的斜坡
    const nx = ev[i + 1];
    if (nx && nx.type === 'ramp') {
      const v0 = this.#evalSeg(seg, e.time);
      const span = nx.time - e.time;
      const dt = 1 / this.context.sampleRate;
      if (nx.ramp === 'lin' || span <= 0 || v0 <= 0 || nx.value <= 0) {
        // 规范禁止指数斜坡穿越 0；这里退化成线性，避免 NaN
        seg = { kind: 'linear', t0: e.time, v0, v1: nx.value, t1: nx.time, d: span > 0 ? (nx.value - v0) * dt / span : 0 };
      } else {
        seg = { kind: 'exp', t0: e.time, v0, v1: nx.value, t1: nx.time, r: Math.pow(nx.value / v0, dt / span) };
      }
    }
    return seg;
  }

  /** 从零开始求 t 时刻的值（给 get value() 用，慢但精确，不依赖递推状态） */
  _valueAtSlow(t) {
    const ev = this.#events;
    let seg = { kind: 'hold', v: this._intrinsic, t0: 0 };
    for (let i = 0; i < ev.length && ev[i].time <= t; i++) seg = this.#segAfter(seg, i);
    return clampNum(this.#evalSeg(seg, t), this.minValue, this.maxValue);
  }

  // 每批只在段首求一次精确值；事件时间按原有的 frame * dt 比较，
  // 不能简单 round(time * sr)，否则音头可能早/晚一帧。
  _block(start, len) {
    if (this._constant) return null;
    const b = this._buf, ev = this.#events, dt = 1 / this.context.sampleRate;
    const lo = this.minValue, hi = this.maxValue;
    let i = 0;
    while (i < len) {
      const t = (start + i) * dt;
      while (this.#k < ev.length && ev[this.#k].time <= t) this.#seg = this.#segAfter(this.#seg, this.#k++);
      const s = this.#seg, next = ev[this.#k]?.time ?? Infinity;
      let end = len;
      if ((start + len - 1) * dt >= next) {
        end = Math.max(i + 1, Math.ceil(next / dt) - start);
        while ((start + end - 1) * dt >= next) end--;
        while ((start + end) * dt < next) end++;
      }
      let v = this.#evalSeg(s, t);
      switch (s.kind) {
        case 'hold': b.fill(clampNum(v, lo, hi), i, end); i = end; break;
        case 'linear': for (; i < end; i++, v += s.d) b[i] = clampNum(v, lo, hi); break;
        case 'exp': for (; i < end; i++, v *= s.r) b[i] = clampNum(v, lo, hi); break;
        case 'target': for (; i < end; i++) {
          b[i] = clampNum(v, lo, hi);
          v = s.v1 + (v - s.v1) * s.k;
        } break;
        case 'curve': for (; i < end; i++) b[i] = clampNum(this.#evalSeg(s, (start + i) * dt), lo, hi); break;
      }
    }
    for (const { src, port } of this._mods) {
      const o = src._ports[port], a = o[0], r = o[1];
      if (!r) for (let j = 0; j < len; j++) b[j] += a[j];
      else for (let j = 0; j < len; j++) b[j] += (a[j] + r[j]) * 0.5;
    }
    return b;
  }
}

/* ==========================================================================
 *  InputHist —— 卷积节点保存输入历史用的环形缓冲
 *  按"绝对采样位置"读写，早于 0 的位置读出来是 0。
 * ==========================================================================*/
class InputHist {
  constructor(len) { this.n = len; this.d = new Float32Array(len); this.end = 0; }

  push(src, start, len) {
    const d = this.d, n = this.n;
    let w = ((start % n) + n) % n;
    for (let i = 0; i < len; i++) { d[w] = src[i]; if (++w === n) w = 0; }
    this.end = start + len;
  }

  /** 读 [a, b) 到 dest[off..]，a 可以是负数（补 0） */
  read(a, b, dest, off) {
    const n = this.n, d = this.d;
    if (a < 0) {
      const pad = Math.min(b, 0) - a;
      for (let i = 0; i < pad; i++) dest[off + i] = 0;
      a = 0; off += pad;
    }
    if (b <= a) return;
    let r = a % n;
    const len = b - a;
    const first = Math.min(len, n - r);
    dest.set(d.subarray(r, r + first), off);
    if (len > first) dest.set(d.subarray(0, len - first), off + first);
  }
}

/* ==========================================================================
 *  AudioNode 只描述接线、参数和跨批次的 DSP 状态。边同时登记在两端。
 * ==========================================================================*/
class AudioNode {
  constructor(context, channelCount = 1) {
    this.context = context;
    this.numberOfInputs = this.numberOfOutputs = 1;
    this.channelCount = channelCount;
    this.channelCountMode = 'max';
    this.channelInterpretation = 'speakers';
    this._inputs = [];
    this._outputs = [];
    this._params = [];
    this._channels = 1;
    this._ports = null;
    this._tail = this._tailUntil = 0;
  }

  connect(dest, port = 0, input = 0) {
    if (!(dest instanceof AudioNode || dest instanceof AudioParam)) throw new TypeError('connect(): 目标必须是 AudioNode 或 AudioParam');
    const edge = { src: this, dest, port: port >>> 0, input: input >>> 0 };
    this._outputs.push(edge);
    dest._inputs.push(edge);
    return dest;
  }

  disconnect(dest, port, input) {
    if (typeof dest === 'number') { port = dest; dest = undefined; }
    this._outputs = this._outputs.filter(e => {
      if ((dest !== undefined && dest !== e.dest) || (port !== undefined && port !== e.port) ||
          (input !== undefined && input !== e.input)) return true;
      const edges = e.dest._inputs;
      edges.splice(edges.indexOf(e), 1);
      return false;
    });
  }

  _outChannels() { return this._channels; }
  _process(start, len, inp, out) {
    for (let c = 0; c < out.length; c++) out[c].set(inp[c]);
  }
}

// 把单入、单出的增益直接折进总线。仍在乘法后取 float32，保留原混音顺序。
function mixGain(dst, src, gain, start, len) {
  const b = gain._block(start, len), g = gain._intrinsic;
  for (let c = 0; c < dst.length; c++) {
    const d = dst[c], s = src[c] || src[0];
    if (b) for (let i = 0; i < len; i++) d[i] += Math.fround(s[i] * b[i]);
    else for (let i = 0; i < len; i++) d[i] += Math.fround(s[i] * g);
  }
}

/** 把一个块的 src（1~2 声道）混合进 dst（nch 声道） */
function mixInto(dst, src, len) {
  const dn = dst.length, sn = src.length;
  if (sn === 1) {
    const s = src[0];
    if (dn === 1) { const d = dst[0]; for (let i = 0; i < len; i++) d[i] += s[i]; }
    else { const d0 = dst[0], d1 = dst[1]; for (let i = 0; i < len; i++) { const v = s[i]; d0[i] += v; d1[i] += v; } }
  } else if (dn === 1) {
    const s0 = src[0], s1 = src[1], d = dst[0];
    for (let i = 0; i < len; i++) d[i] += (s0[i] + s1[i]) * 0.5;
  } else {
    for (let c = 0; c < dn; c++) {
      const s = src[Math.min(c, sn - 1)], d = dst[c];
      for (let i = 0; i < len; i++) d[i] += s[i];
    }
  }
}

/* ---------------------------------------------------------------------------
 * 内置波形：Chromium 风格的带限波表
 *   · 每个八度一张 4096 点表，谐波数按该八度最高基频截断到奈奎斯特（不混叠）
 *   · 读取用线性插值 —— 浏览器也是这么做的，插值带来的高频自然滚降就是参照物的样子
 *   · 表用 IFFT 合成：把 spec 里四个内置波形的正弦级数系数直接填进频谱
 * 之前用 polyBLEP 解析波形：数学上更"干净"，但 2kHz 以上比浏览器亮 2~3dB，
 * 和 晨光_Morning-Light (1).wav 的频段对不上，所以换成和浏览器同一套做法。
 * ------------------------------------------------------------------------- */
const TABLE_N = 4096;
const tableCache = new Map();

/** 四个内置波形的正弦级数系数 b_k：x(φ) = Σ b_k·sin(2πkφ)（φ=0 处为 0，正弦相位） */
function harmonicAmp(type, k) {
  switch (type) {
    case 'sine': return k === 1 ? 1 : 0;
    case 'square': return (k & 1) ? 4 / (Math.PI * k) : 0;
    case 'sawtooth': return (2 / (Math.PI * k)) * ((k & 1) ? 1 : -1);
    case 'triangle': return (k & 1) ? (8 / (Math.PI * Math.PI * k * k)) * ((((k - 1) >> 1) & 1) ? -1 : 1) : 0;
    default: return 0;
  }
}

/** 用 IFFT 合成一张表：只填 k ≤ maxH 的谐波 */
function buildWavetable(amp, maxH) {
  const N = TABLE_N;
  const re = new Float64Array(N), im = new Float64Array(N);
  const kMax = Math.min(maxH, N / 2 - 1);
  for (let k = 1; k <= kMax; k++) {
    const b = amp(k);
    if (b === 0) continue;
    im[k] = -(N / 2) * b;          // 逆变换：x[n] = (1/N)Σ X[k]e^{+i…}
    im[N - k] = (N / 2) * b;
  }
  ifft(re, im);
  const t = new Float32Array(N + 1);
  for (let i = 0; i < N; i++) t[i] = re[i];
  t[N] = t[0];
  return t;
}

/** 按基频选八度表（同八度共表：与浏览器一致，也避免每个音重建表） */
function tableFor(type, f, sr) {
  const band = Math.max(0, Math.min(14, Math.floor(Math.log2(Math.max(f, 1e-3) / 8.1758))));
  const key = `${sr}:${type}:${band}`;
  let t = tableCache.get(key);
  if (t) return t;
  const fTop = 8.1758 * Math.pow(2, band + 1);           // 该八度的最高基频
  const maxH = Math.max(1, Math.floor(sr / 2 / fTop));   // 该八度统一的谐波上限
  t = buildWavetable((k) => harmonicAmp(type, k), maxH);
  tableCache.set(key, t);
  return t;
}

/** 线性插值读表（表尾补了 t[N]=t[0]，所以不用判环绕） */
function sampleTable(t, x) {
  const i = x | 0;
  const f = x - i;
  return t[i] + (t[i + 1] - t[i]) * f;
}

/* ==========================================================================
 *  AudioDestinationNode —— 渲染的终点，把所有上游混成 numberOfChannels 声道
 * ==========================================================================*/
class AudioDestinationNode extends AudioNode {
  constructor(context, numberOfChannels) {
    super(context, numberOfChannels);
    this.numberOfOutputs = 0;
    this.maxChannelCount = numberOfChannels;
  }
  _outChannels() { return this.channelCount; }
  _process(start, len, inp, out) {
    for (const d of out) d.fill(0);
    mixInto(out, inp, len);
  }
}

/* ==========================================================================
 *  GainNode
 * ==========================================================================*/
class GainNode extends AudioNode {
  constructor(context) { super(context, 1); this.gain = new AudioParam(this, 1); }

  _process(start, len, inp, out) {
    const nch = inp.length;
    const gb = this.gain._block(start, len);
    const g0 = gb ? 0 : this.gain._intrinsic;
    for (let c = 0; c < nch; c++) {
      const s = inp[c], d = out[c];
      if (gb) for (let i = 0; i < len; i++) d[i] = s[i] * gb[i];
      else if (g0 === 1) { if (d !== s) d.set(s); }
      else for (let i = 0; i < len; i++) d[i] = s[i] * g0;
    }
  }
}

/* ==========================================================================
 *  OscillatorNode（含 PeriodicWave）
 * ==========================================================================*/
class OscillatorNode extends AudioNode {
  #imag;
  #phase;
  #real;
  constructor(context) {
    super(context, 1);
    this.type = 'sine';
    this.frequency = new AudioParam(this, 440, -context.sampleRate / 2, context.sampleRate / 2);
    this.detune = new AudioParam(this, 0, -153600, 153600);
    this.#phase = 0;
    this._start = Infinity;
    this._stop = Infinity;
    this.#real = null;
    this.#imag = null;
  }

  setPeriodicWave(w) { this.#real = w.real; this.#imag = w.imag; this.type = 'custom'; }
  start(when = 0) { this._start = Math.max(0, Number(when) || 0); if (!isFinite(this._stop)) this._stop = Infinity; }
  stop(when = 0) { this._stop = Math.max(this._start, Math.max(0, Number(when) || 0)); }


  /** 自定义波形（PeriodicWave）也走同一套带限波表：按八度缓存 */
  #customTable(f, sr) {
    const band = Math.max(0, Math.min(14, Math.floor(Math.log2(Math.max(f, 1e-3) / 8.1758))));
    const key = `custom:${sr}:${band}:${this.#real.length}:${this.#imag.length}`;
    let t = tableCache.get(key);
    if (t) return t;
    const real = this.#real, imag = this.#imag;
    const amp = (k) => (imag[k] || 0) + (real[k] || 0) * 0;      // 只取正弦分量（够用）
    const fTop = 8.1758 * Math.pow(2, band + 1);
    t = buildWavetable(amp, Math.max(1, Math.floor(sr / 2 / fTop)));
    tableCache.set(key, t);
    return t;
  }


  _process(start, len, inp, out) {
    const sr = this.context.sampleRate, dt = TABLE_N / sr, o = out[0];
    const from = clampNum(Math.ceil(this._start * sr) - start, 0, len);
    const to = clampNum(Math.ceil(this._stop * sr) - start, 0, len);
    if (from) o.fill(0, 0, from);
    if (to < len) o.fill(0, to, len);
    const fb = this.frequency._block(start, len), db = this.detune._block(start, len);
    const f0 = this.frequency._intrinsic, d0 = this.detune._intrinsic;
    const pick = f => this.type === 'custom' ? this.#customTable(f, sr) : tableFor(this.type, f, sr);
    const half = sr / 2, scale = Math.pow(2, d0 / 1200);
    let ph = this.#phase;
    if (!fb && !db) {
      const table = pick(f0), inc = clampNum(f0 * scale, -half, half) * dt;
      for (let i = from; i < to; i++) {
        o[i] = sampleTable(table, ph);
        ph += inc;
        if (ph >= TABLE_N) ph -= TABLE_N; else if (ph < 0) ph += TABLE_N;
      }
    } else {
      // 调频时按原始 128 帧量子选表，不受合批大小影响。
      const table = fb ? null : pick(f0);
      for (let q = from - from % Q; q < to; q += Q) {
        const tab = table || pick(fb[q]), end = Math.min(q + Q, to);
        for (let i = Math.max(q, from); i < end; i++) {
          const f = fb ? clampNum(fb[i], -half, half) : f0;
          const rate = db ? Math.exp(db[i] * (Math.LN2 / 1200)) : scale;
          o[i] = sampleTable(tab, ph);
          ph += clampNum(f * rate, -half, half) * dt;
          if (ph >= TABLE_N) ph -= TABLE_N; else if (ph < 0) ph += TABLE_N;
        }
      }
    }
    this.#phase = ph;
  }
}

/* ==========================================================================
 *  ConstantSourceNode
 * ==========================================================================*/
class ConstantSourceNode extends AudioNode {
  constructor(context) {
    super(context, 1);
    this.offset = new AudioParam(this, 1);
    this._start = Infinity;
    this._stop = Infinity;
  }
  start(when = 0) { this._start = Math.max(0, Number(when) || 0); }
  stop(when = 0) { this._stop = Math.max(this._start, Math.max(0, Number(when) || 0)); }

  _process(start, len, inp, out) {
    const sr = this.context.sampleRate, o = out[0];
    const from = clampNum(Math.ceil(this._start * sr) - start, 0, len);
    const to = clampNum(Math.ceil(this._stop * sr) - start, 0, len);
    const ob = this.offset._block(start, len);
    o.fill(0);
    if (ob) for (let i = from; i < to; i++) o[i] = ob[i];
    else o.fill(this.offset._intrinsic, from, to);
  }
}

/* ==========================================================================
 *  AudioBufferSourceNode —— 支持 loop / playbackRate / detune
 * ==========================================================================*/
class AudioBufferSourceNode extends AudioNode {
  constructor(context) {
    super(context, 1);
    this.buffer = null;
    this.loop = false;
    this.loopStart = 0;
    this.loopEnd = 0;
    this.playbackRate = new AudioParam(this, 1);
    this.detune = new AudioParam(this, 0, -153600, 153600);
    this._start = Infinity;
    this._stop = Infinity;
    this._pos = 0;
  }
  _outChannels() { return this.buffer ? Math.min(2, this.buffer.numberOfChannels) : 1; }
  start(when = 0, offset = 0, duration) {
    this._start = Math.max(0, Number(when) || 0);
    this._pos = Math.max(0, Number(offset) || 0) * this.context.sampleRate;
    if (duration !== undefined) this._stop = this._start + Number(duration);
  }
  stop(when = 0) { this._stop = Math.max(this._start, Math.max(0, Number(when) || 0)); }
  _process(start, len, inp, out) {
    for (const d of out) d.fill(0);
    const buf = this.buffer, sr = this.context.sampleRate;
    if (!buf) return;
    const from = Math.max(0, Math.ceil(this._start * sr) - start);
    const to = Math.min(len, Math.ceil(this._stop * sr) - start);
    const nch = out.length;
    const L = buf.length;
    const d0 = buf.getChannelData(0);
    const d1 = nch > 1 ? buf.getChannelData(1) : d0;
    const rb = this.playbackRate._block(start, len), db = this.detune._block(start, len);
    const r0 = this.playbackRate._intrinsic, t0v = this.detune._intrinsic;
    const loop = this.loop;
    const ls = Math.max(0, this.loopStart) * sr;
    const le = (this.loopEnd > 0 ? this.loopEnd : buf.duration) * sr;
    let pos = this._pos;
    // 失谐恒定时把 Math.pow(2, x/1200) 提到循环外
    const p2 = db === null ? Math.pow(2, t0v / 1200) : 0;
    if (!loop && !rb && !db && r0 * p2 === 1 && Number.isInteger(pos)) {
      const count = Math.max(0, Math.min(to - from, L - pos));
      if (count) for (let c = 0; c < nch; c++) out[c].set(buf.getChannelData(c).subarray(pos, pos + count), from);
      this._pos += count;
      return;
    }
    for (let i = from; i < to; i++) {
      const rate = db === null
        ? (rb ? rb[i] : r0) * p2
        : (rb ? rb[i] : r0) * Math.pow(2, db[i] / 1200);
      let p = pos;
      if (loop && le > ls + 1) {
        const span = le - ls;
        if (p >= le || p < ls) p = ls + ((p - ls) % span + span) % span;
      }
      if (p >= 0 && p < L) {
        const i0 = p | 0;
        const i1 = i0 + 1 < L ? i0 + 1 : L - 1;
        const fr = p - i0;
        out[0][i] = d0[i0] * (1 - fr) + d0[i1] * fr;
        if (nch > 1) out[1][i] = d1[i0] * (1 - fr) + d1[i1] * fr;
      } else if (!loop) {
        break;                                        // 非循环且放完了
      }
      pos += rate;
    }
    this._pos = pos;
  }
}

/* ==========================================================================
 *  BiquadFilterNode —— RBJ Audio EQ Cookbook 系数
 *  调制参数每 16 帧更新一次系数。
 * ==========================================================================*/
const BIQUAD_TYPES = new Set(['lowpass', 'highpass', 'bandpass', 'lowshelf', 'highshelf',
  'peaking', 'notch', 'allpass']);

class BiquadFilterNode extends AudioNode {
  #cf = new Float64Array(5);
  #z;
  constructor(context) {
    super(context, 1);
    this.type = 'lowpass';
    this.frequency = new AudioParam(this, 350, 0, context.sampleRate / 2);
    this.detune = new AudioParam(this, 0, -153600, 153600);
    this.Q = new AudioParam(this, 1);
    this.gain = new AudioParam(this, 0);
    this.#z = [];                      // 每通道 [z1, z2]
    this._tail = 0.5;                  // 输出停后滤波器还能振一会儿
  }

  #coefsInto(dst, f, Q, gainDb) {
    const sr = this.context.sampleRate;
    const w0 = 2 * Math.PI * clampNum(f, 1e-3, sr * 0.49) / sr;
    const cw = Math.cos(w0), sw = Math.sin(w0);
    const alpha = sw / (2 * Math.max(1e-4, Q));
    const A = Math.pow(10, gainDb / 40);
    let b0, b1, b2, a0, a1, a2;
    switch (this.type) {
      case 'lowpass': b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = b0; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
      case 'highpass': b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = b0; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
      case 'bandpass': b0 = alpha; b1 = 0; b2 = -alpha; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
      case 'notch': b0 = 1; b1 = -2 * cw; b2 = 1; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
      case 'allpass': b0 = 1 - alpha; b1 = -2 * cw; b2 = 1 + alpha; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
      case 'peaking': b0 = 1 + alpha * A; b1 = -2 * cw; b2 = 1 - alpha * A;
        a0 = 1 + alpha / A; a1 = -2 * cw; a2 = 1 - alpha / A; break;
      case 'lowshelf': {
        const sa = sw / 2 * Math.SQRT2, sA = Math.sqrt(A);
        b0 = A * ((A + 1) - (A - 1) * cw + 2 * sA * sa);
        b1 = 2 * A * ((A - 1) - (A + 1) * cw);
        b2 = A * ((A + 1) - (A - 1) * cw - 2 * sA * sa);
        a0 = (A + 1) + (A - 1) * cw + 2 * sA * sa;
        a1 = -2 * ((A - 1) + (A + 1) * cw);
        a2 = (A + 1) + (A - 1) * cw - 2 * sA * sa;
        break;
      }
      case 'highshelf': {
        const sa = sw / 2 * Math.SQRT2, sA = Math.sqrt(A);
        b0 = A * ((A + 1) + (A - 1) * cw + 2 * sA * sa);
        b1 = -2 * A * ((A - 1) + (A + 1) * cw);
        b2 = A * ((A + 1) + (A - 1) * cw - 2 * sA * sa);
        a0 = (A + 1) - (A - 1) * cw + 2 * sA * sa;
        a1 = 2 * ((A - 1) - (A + 1) * cw);
        a2 = (A + 1) - (A - 1) * cw - 2 * sA * sa;
        break;
      }
      default: b0 = 1; b1 = 0; b2 = 0; a0 = 1; a1 = 0; a2 = 0;
    }
    if (!Number.isFinite(a0) || Math.abs(a0) < 1e-20) { dst[0] = 1; dst[1] = 0; dst[2] = 0; dst[3] = 0; dst[4] = 0; return; }
    dst[0] = b0 / a0; dst[1] = b1 / a0; dst[2] = b2 / a0; dst[3] = a1 / a0; dst[4] = a2 / a0;
  }

  _process(start, len, inp, out) {
    const nch = inp.length;
    if (!BIQUAD_TYPES.has(this.type)) this.type = 'lowpass';
    const fA = this.frequency._block(start, len), qA = this.Q._block(start, len);
    const gA = this.gain._block(start, len), dA = this.detune._block(start, len);
    const step = (fA || qA || gA || dA) ? 16 : len, cf = this.#cf;
    for (let i = 0; i < len; i += step) {
      const f = (fA ? fA[i] : this.frequency._intrinsic) * Math.pow(2, (dA ? dA[i] : this.detune._intrinsic) / 1200);
      this.#coefsInto(cf, f, qA ? qA[i] : this.Q._intrinsic, gA ? gA[i] : this.gain._intrinsic);
      const b0 = cf[0], b1 = cf[1], b2 = cf[2], a1 = cf[3], a2 = cf[4];
      for (let c = 0; c < nch; c++) {
        const st = this.#z[c] ??= [0, 0];
        let z1 = st[0], z2 = st[1];
        const s = inp[c], d = out[c];
        for (let j = i; j < i + step; j++) {
          const x = s[j], y = b0 * x + z1;
          z1 = b1 * x - a1 * y + z2;
          z2 = b2 * x - a2 * y;
          d[j] = y;
        }
        st[0] = Math.abs(z1) < 1e-100 ? 0 : z1;
        st[1] = Math.abs(z2) < 1e-100 ? 0 : z2;
      }
    }
  }
}

/* ==========================================================================
 *  DelayNode
 *  长延时环拆为读历史、写输入两步。简单的 delay → gain → delay
 *  直接在环形缓冲中逐样本回授，不限制整图批长。
 * ==========================================================================*/
class DelayNode extends AudioNode {
  #ring = [];
  constructor(context, maxDelayTime = 1) {
    super(context, 1);
    this._tail = Math.max(0, Number(maxDelayTime) || 0);
    this.delayTime = new AudioParam(this, 0, 0, this._tail);
  }

  _write(start, len, inp) {
    for (let c = 0; c < inp.length; c++) {
      const r = this.#ring[c], s = inp[c];
      let w = start % r.length;
      for (let i = 0; i < len; i++) { r[w] = s[i]; if (++w === r.length) w = 0; }
    }
  }

  _process(start, len, inp, out, feedback) {
    const sr = this.context.sampleRate, cap = Math.ceil(this._tail * sr) + 2;
    const db = this.delayTime._block(start, len), delay = this.delayTime._intrinsic * sr;
    // 和未融合的图相同：反馈边按单声道下混，增益后再送回左右两路。
    if (feedback !== undefined && out.length === 2) {
      const l = this.#ring[0] ??= new Float32Array(cap), r = this.#ring[1] ??= new Float32Array(cap);
      const id = Math.floor(delay), f = delay - id;
      let w = start % cap, a = (w - id + cap) % cap, b = (a + cap - 1) % cap;
      for (let i = 0; i < len; i++) {
        out[0][i] = l[a] * (1 - f) + l[b] * f;
        out[1][i] = r[a] * (1 - f) + r[b] * f;
        const fb = Math.fround(Math.fround((out[0][i] + out[1][i]) * 0.5) * feedback);
        l[w] = inp[0][i] + fb;
        r[w] = inp[1][i] + fb;
        if (++a === cap) a = 0;
        if (++b === cap) b = 0;
        if (++w === cap) w = 0;
      }
      return;
    }
    for (let c = 0; c < out.length; c++) {
      const r = this.#ring[c] ??= new Float32Array(cap), d = out[c];
      const s = inp && inp[c];
      let w = start % cap;
      if (!db && delay >= 1) {
        const id = Math.floor(delay), f = delay - id;
        let a = (w - id + cap) % cap, b = (a + cap - 1) % cap;
        for (let i = 0; i < len; i++) {
          d[i] = r[a] * (1 - f) + r[b] * f;
          if (s) r[w] = feedback === undefined ? s[i] : s[i] + Math.fround(d[i] * feedback);
          if (++a === cap) a = 0;
          if (++b === cap) b = 0;
          if (++w === cap) w = 0;
        }
      } else {
        for (let i = 0; i < len; i++) {
          const v = db ? clampNum(db[i], 0, this._tail) * sr : delay;
          const id = Math.floor(v), f = v - id, a = (w + cap - id) % cap;
          r[w] = s[i];
          d[i] = r[a] * (1 - f) + r[a ? a - 1 : cap - 1] * f;
          if (++w === cap) w = 0;
        }
      }
    }
  }
}

/* ==========================================================================
 *  StereoPannerNode（等功率声像；单声道输入用 cos/sin 曲线，
 *  立体声输入用线性平衡曲线，与规范一致）
 * ==========================================================================*/
class StereoPannerNode extends AudioNode {
  constructor(context) { super(context, 2); this.pan = new AudioParam(this, 0, -1, 1); }

  _outChannels() { return 2; }

  _process(start, len, inp, out) {
    const nch = inp.length;
    const L = out[0], R = out[1];
    const pb = this.pan._block(start, len);
    const p0 = clampNum(this.pan._intrinsic, -1, 1);
    if (pb === null) {
      /* 声像恒定（最常见）→ 把每采样的两次三角函数 / 分支提到循环外 */
      if (nch === 1) {
        const s = inp[0];
        const p = clampNum(p0, -1, 1), x = (p + 1) * 0.5;
        const cg = Math.cos(x * Math.PI / 2), sg = Math.sin(x * Math.PI / 2);
        for (let i = 0; i < len; i++) { const v = s[i]; L[i] = v * cg; R[i] = v * sg; }
      } else {
        const l = inp[0], r = inp[1];
        const p = clampNum(p0, -1, 1);
        if (p <= 0) { const x = p + 1, o = 1 - x; for (let i = 0; i < len; i++) { L[i] = l[i] + r[i] * o; R[i] = r[i] * x; } }
        else { const x = 1 - p, o = 1 - x; for (let i = 0; i < len; i++) { L[i] = l[i] * x; R[i] = r[i] + l[i] * o; } }
      }
      return;
    }
    if (nch === 1) {
      const s = inp[0];
      for (let i = 0; i < len; i++) {
        const p = clampNum(pb ? pb[i] : p0, -1, 1);
        const x = (p + 1) * 0.5;
        const v = s[i];
        L[i] = v * Math.cos(x * Math.PI / 2);
        R[i] = v * Math.sin(x * Math.PI / 2);
      }
    } else {
      const l = inp[0], r = inp[1];
      for (let i = 0; i < len; i++) {
        const p = clampNum(pb ? pb[i] : p0, -1, 1);
        if (p <= 0) { const x = p + 1; L[i] = l[i] + r[i] * (1 - x); R[i] = r[i] * x; }
        else { const x = 1 - p; L[i] = l[i] * x; R[i] = r[i] + l[i] * (1 - x); }
      }
    }
  }
}

/* ==========================================================================
 *  WaveShaperNode（曲线查表 + 线性插值；oversample 参数接受但不做上采样）
 * ==========================================================================*/
class WaveShaperNode extends AudioNode {
  constructor(context) {
    super(context, 1);
    this.curve = null;
    this.oversample = 'none';
  }
  _process(start, len, inp, out) {
    const nch = inp.length;
    const curve = this.curve;
    if (!curve || curve.length < 2) {
      for (let c = 0; c < nch; c++) out[c].set(inp[c].subarray(0, len));
      return;
    }
    const n = curve.length - 1;
    for (let c = 0; c < nch; c++) {
      const s = inp[c], d = out[c];
      for (let i = 0; i < len; i++) {
        const x = clampNum(s[i], -1, 1) * 0.5 + 0.5;
        const p = x * n, i0 = Math.floor(p), fr = p - i0;
        d[i] = curve[i0] + (curve[Math.min(i0 + 1, n)] - curve[i0]) * fr;
      }
    }
  }
}

/* ==========================================================================
 *  DynamicsCompressorNode —— 前馈式、立体声联动、软拐点
 *  （母线胶合压缩 + 安全限幅用；不追求与某个具体内核实测一致）
 * ==========================================================================*/
class DynamicsCompressorNode extends AudioNode {
  #gr;
  constructor(context) {
    super(context, 2);
    this.threshold = new AudioParam(this, -24, -100, 0);
    this.knee = new AudioParam(this, 30, 0, 40);
    this.ratio = new AudioParam(this, 12, 1, 20);
    this.attack = new AudioParam(this, 0.003, 0, 1);
    this.release = new AudioParam(this, 0.25, 0, 1);
    this.reduction = 0;
    this.#gr = 0;                                     // 当前增益衰减（dB，≤ 0）
  }

  _process(start, len, inp, out) {
    const nch = inp.length;
    const sr = this.context.sampleRate;
    const th = this.threshold._intrinsic, knee = Math.max(0, this.knee._intrinsic);
    const ratio = Math.max(1, this.ratio._intrinsic);
    const atkC = Math.exp(-1 / (sr * Math.max(1e-4, this.attack._intrinsic)));
    const relC = Math.exp(-1 / (sr * Math.max(1e-4, this.release._intrinsic)));
    const floor = dB2lin(th - knee / 2) - 1e-12;
    let gr = this.#gr;
    for (let i = 0; i < len; i++) {
      let peak = 0;
      for (let c = 0; c < nch; c++) { const a = Math.abs(inp[c][i]); if (a > peak) peak = a; }
      const over = peak < floor ? -Infinity : 20 * Math.log10(peak + 1e-12) - th;
      let target = 0;
      if (over > knee / 2) target = over * (1 / ratio - 1);
      else if (over > -knee / 2 && knee > 0) { const x = over + knee / 2; target = (1 / ratio - 1) * x * x / (2 * knee); }
      gr = target + (gr - target) * (target < gr ? atkC : relC);
      const g = dB2lin(gr);
      for (let c = 0; c < nch; c++) out[c][i] = inp[c][i] * g;
    }
    this.#gr = gr;
    this.reduction = gr;
  }
}

/* ==========================================================================
 *  ConvSlice —— 一段 IR 的分块快速卷积（UPOLS：均匀分块 overlap-save）
 *
 *  数学：把 IR 切成 J 块（每块 B 点），第 j 块只与"当前输出块往前数 j 块"的输入
 *  做卷积。因为 h 的每一块只有 B 点，取 2B 长度的循环卷积的后 B 点，正好等于线性
 *  卷积里跟当前输出块对齐的那一段（overlap-save 的经典结论）。于是
 *
 *      y_k = IFFT( Σ_{j=0..J-1} X_{k-j} · H_j ) 的后 B 点
 *
 *  每个输出块只需要：1 次正向 FFT（输入窗 2B 点）+ J 次"频域复数乘加"+ 1 次 IFFT。
 *  每分块的频域乘法是 2B 次复数乘 = 每采样 2 次复数乘，与 B 无关；所以分块越少越快。
 *  B 越大，"输入块必须完整到手"造成的固有延时越大，因此第一段用 B = 128（零延时），
 *  后面的尾巴用大块（见 ConvolverNode.#prepare）。
 * ==========================================================================*/
class ConvSlice {
  /**
   * @param {Float32Array} ir       本段 IR（会被读成 J*B 点，尾部补零）
   * @param {number} B              分块大小（128 的整数倍）
   * @param {number} delayBlk       本段 IR 起点 / B（即输出需要延后的块数）
   */
  constructor(ir, B, delayBlk) {
    this.B = B;
    this.N2 = B * 2;
    this.delayBlk = delayBlk | 0;
    this.J = Math.max(1, Math.ceil(ir.length / B));
    this.Hre = [];
    this.Him = [];
    const buf = new Float64Array(this.N2);
    for (let j = 0; j < this.J; j++) {
      buf.fill(0);
      const off = j * B;
      const n = Math.max(0, Math.min(B, ir.length - off));
      for (let i = 0; i < n; i++) buf[i] = ir[off + i];
      const re = Float64Array.from(buf), im = new Float64Array(this.N2);
      fft(re, im);                                   // 前 B 点为 IR 分块，后 B 点补零
      this.Hre.push(re);
      this.Him.push(im);
    }
    this.pipe = [];
  }

  /** 每条（输入）通道一条独立流水线 */
  #pipeFor(ch) {
    let p = this.pipe[ch];
    if (p) return p;
    const J = this.J, N2 = this.N2, B = this.B;
    p = this.pipe[ch] = {
      xr: new Float64Array(J * N2),          // 最近 J 个输入块的频谱（环形）
      xi: new Float64Array(J * N2),
      yr: new Float64Array(N2),              // 频域累加器
      yi: new Float64Array(N2),
      win: new Float32Array(N2),             // 时域输入窗
      nextZ: 0,                              // 下一个要算的 z 块号
      buf: new Float32Array(2 * B),          // 输出滑动窗
      ostart: this.delayBlk * B,             // 输出流起点（绝对采样位置）
      olen: 0,
    };
    return p;
  }

  /**
   * 把 [start, start+len) 的输出叠加到 dest
   * @param {InputHist} hist 输入历史（hist.end = 已写入的绝对位置上界）
   */
  stream(ch, start, len, dest, hist, availUpTo) {
    const p = this.#pipeFor(ch);
    const B = this.B, N2 = this.N2, J = this.J;

    while (p.ostart + p.olen < start + len) {
      if (p.olen + B > p.buf.length) {               // 滑窗：丢掉最旧的一块
        p.buf.copyWithin(0, B, p.buf.length);
        p.ostart += B;
        p.olen -= B;
      }
      const k = p.nextZ;
      if ((k + 1) * B > availUpTo) break;            // 输入还没到手（正常不会发生）
      // ① 输入窗 [kB - B, (k+1)B) → X_k 存进环形槽
      hist.read(k * B - B, (k + 1) * B, p.win, 0);
      const slot = (k % J) * N2;
      const xr = p.xr, xi = p.xi;
      for (let i = 0; i < N2; i++) { xr[slot + i] = p.win[i]; xi[slot + i] = 0; }
      fft(xr.subarray(slot, slot + N2), xi.subarray(slot, slot + N2));
      // ② Y = Σ_j X_{k-j} · H_j
      const yr = p.yr, yi = p.yi;
      yr.fill(0); yi.fill(0);
      for (let j = 0; j < J; j++) {
        const s = (((k - j) % J) + J) % J * N2;
        const hr = this.Hre[j], hi = this.Him[j];
        for (let i = 0; i < N2; i++) {
          const ar = xr[s + i], ai = xi[s + i], br = hr[i], bi = hi[i];
          yr[i] += ar * br - ai * bi;
          yi[i] += ar * bi + ai * br;
        }
      }
      // ③ 逆变换，取后 B 点写进输出窗
      ifft(yr, yi);
      const o = p.olen;
      p.buf.set(yr.subarray(B, N2), o);
      p.olen += B;
      p.nextZ++;
    }

    const a = Math.max(start, p.ostart);
    const b = Math.min(start + len, p.ostart + p.olen);
    if (b > a) {
      const off = a - start;
      for (let i = a; i < b; i++) dest[off + (i - a)] += p.buf[i - p.ostart];
    }
  }
}

/* ==========================================================================
 *  ConvolverNode —— 真正的 FFT 卷积混响
 *  通道矩阵（与规范表一致）：
 *    1 入 1 IR → 1 出               1 入 2 IR → L = in⊛ir0, R = in⊛ir1
 *    2 入 1 IR → L = L⊛ir0, R = R⊛ir0（对角）
 *    2 入 2 IR → L = L⊛ir0, R = R⊛ir1（对角）
 * ==========================================================================*/
class ConvolverNode extends AudioNode {
  #buffer;
  #end;
  #hist;
  #histLen;
  #prepared;
  constructor(context) {
    super(context, 2);
    this.normalize = true;
    this.#buffer = null;
    this.#prepared = null;
    this.#hist = [];
    this.#histLen = 0;
    this.#end = 0;
  }

  get buffer() { return this.#buffer; }
  set buffer(b) {
    this.#buffer = b;
    this.#prepare();
  }

  _outChannels() { return Math.max(this._channels, Math.min(2, this.#buffer?.numberOfChannels || 1)); }

  #prepare() {
    const b = this.#buffer;
    this.#prepared = null;
    this.#hist = [];
    this.#end = 0;
    this._tail = 0;
    if (!b || !b.length || !b.numberOfChannels) { this.#histLen = 4 * Q; return; }

    const nchIR = Math.min(2, b.numberOfChannels);
    const irs = [];
    let ms = 0, cnt = 0;
    for (let c = 0; c < nchIR; c++) {
      const d = Float32Array.from(b.getChannelData(c));   // 拷一份，之后与 AudioBuffer 脱钩
      irs.push(d);
      for (let i = 0; i < d.length; i++) { ms += d[i] * d[i]; cnt++; }
    }
    if (this.normalize) {
      // normalize = true（默认）时按 RMS 归一化，并除以 √sampleRate：
      // 卷积输出的增益正比于 √(采样率 × 拖尾时长)，除掉 √sr 后同一段 IR 在任何
      // 采样率下电平一致 —— 规范里 normalize 的作用就是这个量级修正。
      // 想完全自己控制电平（例如按能量归一化到"与干声等响"）就设 normalize = false。
      const rms = Math.sqrt(ms / Math.max(1, cnt));
      if (rms > 1e-6) {
        const s = 1 / (rms * Math.sqrt(this.context.sampleRate));
        for (const d of irs) for (let i = 0; i < d.length; i++) d[i] *= s;
      }
    }

    const B1 = Q, SPAN1 = 32 * B1;          // 前 32 块 = 4096 采样 ≈ 93ms：零延时段
    const B2 = 4096;                        // 剩余尾巴：大分块（延时用分块对齐补回来）
    const slices = [];
    let maxB = B1;
    for (const d of irs) {
      const list = [new ConvSlice(d.length <= SPAN1 ? d : d.subarray(0, SPAN1), B1, 0)];
      if (d.length > SPAN1) {
        list.push(new ConvSlice(d.subarray(SPAN1), B2, SPAN1 / B2));
        maxB = B2;
      }
      slices.push(list);
    }
    this.#histLen = Math.max(4 * maxB, 4 * Q);
    this.#prepared = { slices, nchIR };
    this._tail = b.duration;
  }

  #histFor(c, len) {
    let h = this.#hist[c];
    if (!h || h.n !== len) h = this.#hist[c] = new InputHist(len);
    return h;
  }

  _process(start, len, inp, out) {
    for (const d of out) d.fill(0);
    const prep = this.#prepared;
    if (!prep) return;
    const nin = inp.length, nout = out.length;
    const hl = this.#histLen;
    for (let c = 0; c < nin; c++) this.#histFor(c, hl).push(inp[Math.min(c, inp.length - 1)], start, len);
    this.#end = start + len;
    for (let c = 0; c < nout; c++) {
      const ic = Math.min(c, nin - 1);
      const ir = Math.min(c, prep.nchIR - 1);
      const h = this.#histFor(ic, hl);
      const list = prep.slices[ir];
      for (let s = 0; s < list.length; s++) list[s].stream(c, start, len, out[c], h, this.#end);
    }
  }
}

/* ==========================================================================
 *  AnalyserNode —— 直通 + 时域环形缓冲 + FFT 频谱分析
 *
 *  离线引擎里它就是一个"带记忆的直通"：每个渲染块把混好的输入原样输出，
 *  同时写进长度 fftSize 的环形缓冲（保留最近 fftSize 个采样）。读取时对
 *  最近 fftSize 个采样加 Blackman 窗做一次 FFT：
 *    · 取线性幅度 (k>0 单边谱 ×2)/fftSize；满幅正弦 → 0 dB 附近
 *    · 按 smoothingTimeConstant 在"线性幅度域"做时间平滑
 *      （规范/Chromium 都是平滑幅度、不是平滑 dB）
 *    · getFloat* 输出 dB，夹在 [minDecibels, maxDecibels]
 *    · getByte*  线性映射到 0..255
 *
 *  一个离线场景下的便利：createAnalyser() 出来的节点会被渲染循环当成
 *  "旁路根"单独调度，所以不连到 destination 也能拿到数据（见 startRendering）。
 *  FFT 与平滑都是"读取时按需算"，所以平滑是随读取次数推进的 —— 想拿稳态谱，
 *  要么多读几次，要么把 smoothingTimeConstant 设 0。
 * ==========================================================================*/
const ANALYSER_SIZES = new Set([32, 64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384, 32768]);

class AnalyserNode extends AudioNode {
  #fftSize;
  #im;
  #magAt;
  #re;
  #ring;
  #smooth;
  #snap;
  #snapAt;
  constructor(context) {
    super(context, 2);
    this.minDecibels = -100;
    this.maxDecibels = -30;
    this.smoothingTimeConstant = 0.8;
    this.#fftSize = 2048;
    this.#ring = new Float64Array(this.#fftSize);
    this.#smooth = new Float64Array(this.#fftSize >> 1);
    this._pos = 0;
    this.#re = null;
    this.#im = null;
    this.#snap = null;
    this.#snapAt = -1;
    this.#magAt = -1;
  }

  get fftSize() { return this.#fftSize; }
  set fftSize(v) {
    const n = Number(v) | 0;
    if (!ANALYSER_SIZES.has(n)) throw new Error('AnalyserNode.fftSize 必须是 32..32768 的 2 的幂');
    this.#fftSize = n;
    this.#ring = new Float64Array(n);
    this.#smooth = new Float64Array(n >> 1);
    this.#re = null; this.#im = null;
    this.#snap = null; this.#snapAt = -1; this.#magAt = -1;
  }
  get frequencyBinCount() { return this.#fftSize >> 1; }

  _process(start, len, inp, out) {
    const nch = inp.length;
    super._process(start, len, inp, out);
    const N = this.#fftSize, r = this.#ring;
    let w = ((start % N) + N) % N;
    if (nch < 2) {
      const s = inp[0];
      for (let i = 0; i < len; i++) { r[w] = s[i]; if (++w === N) w = 0; }
    } else {
      const a = inp[0], b = inp[1];
      for (let i = 0; i < len; i++) { r[w] = (a[i] + b[i]) * 0.5; if (++w === N) w = 0; }
    }
    this._pos = start + len;
  }

  /** 最近 fftSize 个采样（下混成单声道），早于 0 的位置补 0 */
  #snapshot() {
    if (this.#snapAt === this._pos && this.#snap) return this.#snap;
    const N = this.#fftSize, r = this.#ring, out = new Float32Array(N);
    const s0 = this._pos - N;
    for (let i = 0; i < N; i++) {
      const idx = s0 + i;
      if (idx >= 0) out[i] = r[((idx % N) + N) % N];
    }
    this.#snap = out; this.#snapAt = this._pos;
    return out;
  }

  getFloatTimeDomainData(dest) {
    const t = this.#snapshot(), N = t.length, n = Math.min(dest.length, N);
    dest.set(t.subarray(N - n), 0);
  }
  getByteTimeDomainData(dest) {
    const t = this.#snapshot(), N = t.length, n = Math.min(dest.length, N);
    for (let i = 0; i < n; i++) {
      const v = Math.round(t[N - n + i] * 128 + 128);
      dest[i] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
  }

  /** 平滑后的线性幅度（同一采样位置只算一次 FFT） */
  #magnitudes() {
    if (this.#magAt === this._pos) return this.#smooth;
    const N = this.#fftSize, bins = N >> 1, t = this.#snapshot();
    if (!this.#re || this.#re.length !== N) { this.#re = new Float64Array(N); this.#im = new Float64Array(N); }
    const re = this.#re, im = this.#im;
    for (let i = 0; i < N; i++) {
      const w = 0.42 - 0.5 * Math.cos(2 * Math.PI * i / N) + 0.08 * Math.cos(4 * Math.PI * i / N);
      re[i] = t[i] * w; im[i] = 0;
    }
    fft(re, im);
    const sm = this.#smooth, tau = clampNum(this.smoothingTimeConstant, 0, 1), k1 = 1 - tau;
    for (let k = 0; k < bins; k++) {
      const m = (k === 0 ? 1 : 2) * Math.hypot(re[k], im[k]) / N;
      sm[k] = tau * sm[k] + k1 * m;
    }
    this.#magAt = this._pos;
    return sm;
  }

  getFloatFrequencyData(dest) {
    const m = this.#magnitudes(), bins = this.#fftSize >> 1;
    const lo = this.minDecibels, hi = this.maxDecibels;
    for (let k = 0, n = Math.min(dest.length, bins); k < n; k++) {
      dest[k] = clampNum(20 * Math.log10(m[k] + 1e-20), lo, hi);
    }
  }
  getByteFrequencyData(dest) {
    const m = this.#magnitudes(), bins = this.#fftSize >> 1;
    const lo = this.minDecibels, hi = this.maxDecibels, span = Math.max(1e-6, hi - lo);
    for (let k = 0, n = Math.min(dest.length, bins); k < n; k++) {
      const b = Math.round(255 / span * (20 * Math.log10(m[k] + 1e-20) - lo));
      dest[k] = b < 0 ? 0 : b > 255 ? 255 : b;
    }
  }
}

/* ==========================================================================
 *  ScriptProcessorNode —— 已废弃、但老代码里仍然常见的"JS 回调处理块"
 *
 *  规范里它每 bufferSize 个采样回调一次 onaudioprocess。真实引擎跑在独立音频
 *  线程，离线引擎没有第二个线程，这里同样做成"逐渲染块调用、结果可复现"：
 *    · 输入先攒进一个 bufferSize 长的缓冲；攒满的**那一块**同步派发事件
 *      （inputBuffer / outputBuffer 都是 AudioBuffer，跟规范同名同形）；
 *    · 处理器写进 outputBuffer 的内容从**下一块**开始播出 —— 正好是真实
 *      Web Audio 的一个 bufferSize 延时，离线渲染里逐采样确定。
 *    · bufferSize ∈ {256…16384}（都是 128 的整数倍），所以事件永远落在渲染块
 *      边界上；bufferSize 传 0 时自动取 SP_DEFAULT_SIZE。
 *
 *  处理器可以凭空造声，整条时间线都按 128 帧调度。
 * ==========================================================================*/
const SP_SIZES = new Set([256, 512, 1024, 2048, 4096, 8192, 16384]);
const SP_DEFAULT_SIZE = 2048;
const SP_MAX_CH = 2;                       // 本引擎每路最多立体声

function spError(name, msg) { const e = new Error(msg); e.name = name; return e; }

/** 事件对象：与规范同名，带 playbackTime / inputBuffer / outputBuffer */
class AudioProcessingEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.playbackTime = init.playbackTime ?? 0;
    this.inputBuffer = init.inputBuffer ?? null;
    this.outputBuffer = init.outputBuffer ?? null;
    this.target = init.target ?? null;
    this.currentTarget = this.target;
  }
}

class ScriptProcessorNode extends AudioNode {
  #acc;
  #fill;
  #listeners;
  #nIn;
  #nOut;
  #outQueue;
  #size;
  constructor(context, bufferSize, numberOfInputChannels, numberOfOutputChannels) {
    const nIn = numberOfInputChannels === undefined ? 2 : Math.trunc(numberOfInputChannels);
    const nOut = numberOfOutputChannels === undefined ? 2 : Math.trunc(numberOfOutputChannels);
    if (!(nIn >= 0) || !(nOut >= 0)) throw spError('IndexSizeError', 'ScriptProcessorNode: 声道数必须是 >= 0 的整数');
    if (nIn === 0 && nOut === 0) throw spError('IndexSizeError', 'ScriptProcessorNode: 输入/输出声道数不能同时为 0');
    if (nIn > SP_MAX_CH || nOut > SP_MAX_CH) {
      throw spError('NotSupportedError', `ScriptProcessorNode: 本引擎每路最多 ${SP_MAX_CH} 声道（立体声），收到 ${nIn}/${nOut}`);
    }
    const size = (bufferSize === undefined || bufferSize === 0) ? SP_DEFAULT_SIZE : Math.trunc(bufferSize);
    if (!SP_SIZES.has(size)) {
      throw spError('IndexSizeError', `createScriptProcessor: bufferSize 必须是 0 或 ${[...SP_SIZES].join('/')}，收到 ${bufferSize}`);
    }
    super(context, Math.max(1, nOut || nIn));
    this.numberOfInputs = nIn > 0 ? 1 : 0;
    this.numberOfOutputs = nOut > 0 ? 1 : 0;
    this.onaudioprocess = null;
    this._lastError = null;
    this.#nIn = nIn;
    this.#nOut = nOut;
    this.#size = size;
    this.#fill = 0;
    this.#acc = [];
    for (let c = 0; c < nIn; c++) this.#acc.push(new Float32Array(size));
    this.#outQueue = [];
    this.#listeners = [];
  }

  /** 只读（与规范一致） */
  get bufferSize() { return this.#size; }

  addEventListener(type, fn) {
    if (type === 'audioprocess' && typeof fn === 'function' && !this.#listeners.includes(fn)) this.#listeners.push(fn);
  }
  removeEventListener(type, fn) {
    if (type !== 'audioprocess') return;
    const i = this.#listeners.indexOf(fn); if (i >= 0) this.#listeners.splice(i, 1);
  }

  _outChannels() { return Math.max(1, this.#nOut); }

  /** 把已产出、还没播出的 outputBuffer 数据按块拷进 out（不足补 0，保持"先出后进"） */
  #drain(out, len) {
    let need = len, o = 0;
    const q = this.#outQueue, nOut = this.#nOut;
    while (need > 0 && q.length) {
      const head = q[0];
      const take = Math.min(need, head.data[0].length - head.pos);
      for (let c = 0; c < nOut; c++) {
        const src = head.data[Math.min(c, head.data.length - 1)];
        out[c].set(src.subarray(head.pos, head.pos + take), o);
      }
      head.pos += take; o += take; need -= take;
      if (head.pos >= head.data[0].length) q.shift();
    }
  }

  #fire(start, len) {
    const size = this.#size, nIn = this.#nIn, nOut = this.#nOut, sr = this.context.sampleRate;
    let inputBuffer = null;
    if (nIn > 0) {
      inputBuffer = new AudioBuffer(nIn, size, sr);
      for (let c = 0; c < nIn; c++) inputBuffer.getChannelData(c).set(this.#acc[c]);
    }
    const outputBuffer = nOut > 0 ? new AudioBuffer(nOut, size, sr) : null;
    const ev = new AudioProcessingEvent('audioprocess', {
      playbackTime: (start + len) / sr,      // 这一块处理完、输出开始播的时刻
      inputBuffer, outputBuffer, target: this,
    });
    try {
      if (typeof this.onaudioprocess === 'function') this.onaudioprocess(ev);
      for (let i = 0; i < this.#listeners.length; i++) this.#listeners[i](ev);
    } catch (err) {
      this._lastError = err;                 // 不因用户回调抛错而中断整段渲染
      if (typeof console !== 'undefined') console.error('ScriptProcessorNode 的 onaudioprocess 抛错：', err);
    }
    if (outputBuffer && this.#outQueue.length < 8) {
      const data = [];
      for (let c = 0; c < nOut; c++) data.push(outputBuffer.getChannelData(c));
      this.#outQueue.push({ data, pos: 0 });
    }
    if (nIn > 0) for (let c = 0; c < nIn; c++) this.#acc[c].fill(0);
  }

  _process(start, len, inp, out) {
    for (const d of out) d.fill(0);
    if (this.#nOut > 0) this.#drain(out, len);            // ① 先播出上一块产出的输出
    if (this.#nIn > 0) {                                  // ② 再攒这一块的输入
      const nch = inp.length;
      for (let c = 0; c < this.#nIn; c++) {
        const src = inp[Math.min(c, nch - 1)], dst = this.#acc[c];
        for (let i = 0; i < len; i++) dst[this.#fill + i] = src[i];
      }
    }
    this.#fill += len;
    if (this.#fill >= this.#size) {                       // ③ 攒满 → 同步派发 onaudioprocess
      this.#fire(start, len);
      this.#fill = 0;
    }
  }
}

/* ==========================================================================
 *  AudioWorklet —— 进程内实现的 AudioWorkletNode / AudioWorkletProcessor
 *
 *  真实浏览器里处理器跑在独立音频线程、靠 MessagePort 通信。离线引擎没有第二个
 *  线程，这里是"同一线程、逐渲染块调用 process()"的确定性模拟：
 *    · ctx.audioWorklet.addModule(...) 接受 代码字符串 / 注册回调 / {name: 类} /
 *      URL（先 fetch，不行再 import）。走代码路径需要 eval 权限
 *      （RunJS 沙箱里给 permissions: ["eval"]）。
 *    · 每个渲染块把 inputs / outputs / parameters 交给 processor.process()，
 *      返回值 false 表示处理器结束（之后输出静音）。
 *    · 处理器模块里用 class X extends AudioWorkletProcessor + registerProcessor()。
 *    · MessagePort 只实现 onmessage / postMessage / close；消息在每个渲染块边界
 *      按固定顺序派发（处理器 → 主线程在本块 process() 之后，主线程 → 处理器在
 *      下一块 process() 之前），顺序确定、结果可复现。
 *
 *  取舍：
 *   · **端口**：numberOfInputs / numberOfOutputs 任意（≤32）。`connect(dest, outIdx, inIdx)`
 *     把连线接到指定端口，端口之间各自混音、互不影响；没连线的输入端口是空数组 []。
 *     多输出节点下游用 `worklet.connect(dest, outIdx)` 选中要读哪一路。
 *   · **通道数**：每路仍是 1/2（单声道/立体声）。inputs[p] 就是 [L, R]，输出用
 *     outputChannelCount: [2, ...] 即可；explicit 模式按 channelCount 上混/下混
 *     （引擎同一套矩阵）。>2 声道需要重写下混矩阵，未支持，会抛说明。
 *   · 处理器默认 tail = ∞（可能自生成拖尾，剪枝不敢跳），传 { tail: 秒 } 可恢复剪枝。
 * ==========================================================================*/
class AudioParamMap extends Map {}

/** 极简 MessagePort：onmessage / postMessage / close，消息按块边界派发 */
class MiniMessagePort {
  constructor() { this.onmessage = null; this._inbox = []; this._peer = null; }
  postMessage(data) { if (this._peer) this._peer._inbox.push({ data }); }
  start() {}
  close() { if (this._peer) { this._peer._peer = null; this._peer = null; } }
  _flush() {
    while (this._inbox.length && typeof this.onmessage === 'function') {
      const ev = this._inbox.shift();
      this.onmessage(ev);
    }
  }
}

class AudioWorkletProcessor {
  constructor() {
    this.port = AudioWorkletProcessor._pendingPort || new MiniMessagePort();
  }
}
AudioWorkletProcessor._pendingPort = null;

class AudioWorklet {
  #ctx;
  constructor(context) { this.#ctx = context; this._processors = new Map(); }

  #register(name, ctor) {
    if (typeof name !== 'string' || !name) throw new TypeError('registerProcessor: 名字必须是非空字符串');
    if (typeof ctor !== 'function') throw new TypeError(`registerProcessor("${name}"): 第二个参数必须是类`);
    if (this._processors.has(name)) throw new Error(`registerProcessor: "${name}" 已经注册过`);
    this._processors.set(name, ctor);
  }

  /** 在"注册作用域"里求值一段 worklet 源码（registerProcessor 同时挂到 globalThis） */
  #evalSource(src) {
    const ctx = this.#ctx, reg = (n, c) => this.#register(n, c);
    const g = globalThis;
    const savedReg = g.registerProcessor, savedAWP = g.AudioWorkletProcessor;
    g.registerProcessor = reg;
    if (savedAWP === undefined) g.AudioWorkletProcessor = AudioWorkletProcessor;
    try {
      // eslint-disable-next-line no-new-func
      const fn = new Function('registerProcessor', 'AudioWorkletProcessor', 'sampleRate',
        'currentTime', 'currentFrame', 'globalThis', src);
      fn(reg, AudioWorkletProcessor, ctx.sampleRate, ctx.currentTime, 0, g);
    } finally {
      if (savedReg === undefined) delete g.registerProcessor; else g.registerProcessor = savedReg;
      if (savedAWP === undefined) delete g.AudioWorkletProcessor; else g.AudioWorkletProcessor = savedAWP;
    }
  }

  async addModule(input) {
    if (typeof input === 'function') {
      if (input.prototype && typeof input.prototype.process === 'function') {
        this.#register(input.processorName || input.name, input);       // 直接给处理器类
      } else {
        input({ registerProcessor: (n, c) => this.#register(n, c), AudioWorkletProcessor,
          sampleRate: this.#ctx.sampleRate, currentTime: this.#ctx.currentTime, currentFrame: 0 });
      }
      return;
    }
    if (input && typeof input === 'object' && !(input instanceof ArrayBuffer)) {
      for (const [n, c] of Object.entries(input)) this.#register(n, c);
      return;
    }
    const src = String(input);
    if (/[\n;{}]|=>|\bclass\b|\bfunction\b|\bregisterProcessor\b/.test(src)) { this.#evalSource(src); return; }

    // 当作 URL / 路径：先 fetch，失败再动态 import（用 globalThis 上的临时 shim）
    let text = null;
    if (typeof fetch === 'function') {
      try { const r = await fetch(src); if (r.ok) text = await r.text(); } catch { /* 落到 import */ }
    }
    if (text !== null) { this.#evalSource(text); return; }

    const g = globalThis;
    const savedReg = g.registerProcessor, savedAWP = g.AudioWorkletProcessor;
    g.registerProcessor = (n, c) => this.#register(n, c);
    if (savedAWP === undefined) g.AudioWorkletProcessor = AudioWorkletProcessor;
    try { await import(/* @vite-ignore */ src); }
    finally {
      if (savedReg === undefined) delete g.registerProcessor; else g.registerProcessor = savedReg;
      if (savedAWP === undefined) delete g.AudioWorkletProcessor; else g.AudioWorkletProcessor = savedAWP;
    }
  }
}

class AudioWorkletNode extends AudioNode {
  #constParams;
  #done;
  #nodePort;
  #occ;
  #procPort;
  constructor(context, name, options = {}) {
    const wl = context && context.audioWorklet;
    const Ctor = wl && wl._processors.get(name);
    if (typeof Ctor !== 'function') {
      throw new Error(`AudioWorkletNode: 处理器 "${name}" 未注册（先 await ctx.audioWorklet.addModule(...)）`);
    }
    const nIn = options.numberOfInputs === undefined ? 1 : (options.numberOfInputs | 0);
    const nOut = options.numberOfOutputs === undefined ? 1 : (options.numberOfOutputs | 0);
    if (nIn < 0 || nOut < 0) throw new Error('AudioWorkletNode: numberOfInputs/Outputs 不能为负');
    if (nIn > 32 || nOut > 32) throw new Error('AudioWorkletNode: numberOfInputs/Outputs 上限 32');
    const cc = options.channelCount === undefined ? 2 : (options.channelCount | 0);
    if (cc > 2) throw new Error('AudioWorkletNode: channelCount 上限 2（本引擎每路最多立体声）');
    super(context, cc);
    this.name = name;
    this.numberOfInputs = nIn;
    this.numberOfOutputs = nOut;
    this.channelCountMode = options.channelCountMode || 'max';
    this.channelInterpretation = options.channelInterpretation || 'speakers';
    this.onprocessorerror = null;

    // 每个输出端口各自 1/2 声道：outputChannelCount[o] 给定，否则跟随输入
    const occ = options.outputChannelCount;
    if (occ !== undefined && !Array.isArray(occ)) throw new TypeError('AudioWorkletNode: outputChannelCount 必须是数组');
    this.#occ = null;
    if (Array.isArray(occ) && occ.length) {
      if (occ.length !== nOut) {
        throw new Error(`AudioWorkletNode: outputChannelCount 长度(${occ.length})必须等于 numberOfOutputs(${nOut})`);
      }
      const a = new Array(Math.max(1, nOut));
      for (let o = 0; o < a.length; o++) {
        const k = Math.max(1, occ[o] | 0);
        if (k > 2) throw new Error('AudioWorkletNode: 本引擎每路最多 2 声道（立体声）');
        a[o] = k;
      }
      this.#occ = a;
    }

    this.#procPort = new MiniMessagePort();
    this.#nodePort = new MiniMessagePort();
    this.#procPort._peer = this.#nodePort;
    this.#nodePort._peer = this.#procPort;
    this.port = this.#nodePort;

    this.parameters = new AudioParamMap();
    for (const d of Ctor.parameterDescriptors || []) {
      const p = new AudioParam(this,
        d.defaultValue === undefined ? 0 : d.defaultValue,
        d.minValue === undefined ? -3.4028235e38 : d.minValue,
        d.maxValue === undefined ? 3.4028235e38 : d.maxValue);
      p.automationRate = d.automationRate === 'k-rate' ? 'k-rate' : 'a-rate';
      this.parameters.set(d.name, p);
    }

    AudioWorkletProcessor._pendingPort = this.#procPort;
    let proc;
    try { proc = new Ctor(options); }
    finally { AudioWorkletProcessor._pendingPort = null; }
    if (!proc || typeof proc.process !== 'function') {
      throw new Error(`AudioWorkletNode: 处理器 "${name}" 没有 process() 方法`);
    }
    this._proc = proc;
    this.#done = false;
    this.#constParams = {};
    this._tail = typeof options.tail === 'number' ? Math.max(0, options.tail) : Infinity;
    context._nodes.push(this);
  }

  /** 第 o 个输出端口的通道数（1/2；静态，供下游推导输入通道数） */
  _outChannels(o = 0) {
    if (this.numberOfOutputs === 0) return 1;
    if (this.#occ) return this.#occ[Math.min(o, this.#occ.length - 1)] || 1;
    if (this.numberOfInputs > 0) return this._channels;
    return 1;
  }

  _process(start, len, inputs) {
    const outsAll = this._ports;
    for (const port of outsAll) for (const d of port) d.fill(0);
    if (this.#done) return;
    const params = {};
    for (const [nm, p] of this.parameters) {
      const b = p._block(start, len);
      if (p.automationRate === 'k-rate') params[nm] = new Float32Array([b ? b[0] : p._intrinsic]);
      else if (b) params[nm] = b;
      else {
        const a = this.#constParams[nm] || (this.#constParams[nm] = new Float32Array(len));
        a.fill(p._intrinsic);
        params[nm] = a;
      }
    }

    this.#procPort._flush();                       // 主线程 → 处理器
    let keep = true;
    try { keep = this._proc.process(inputs, this.numberOfOutputs === 0 ? EMPTY_OUT : outsAll, params); }
    catch (err) {
      this.#done = true;
      for (const port of outsAll) for (const d of port) d.fill(0);
      const ev = { type: 'processorerror', error: err };
      if (typeof this.onprocessorerror === 'function') { try { this.onprocessorerror(ev); } catch { /* 忽略用户回调异常 */ } }
      else if (typeof console !== 'undefined') console.error(`AudioWorkletProcessor "${this.name}" 的 process() 抛错：`, err);
      return;
    }
    this.#nodePort._flush();                       // 处理器 → 主线程
    if (keep === false) this.#done = true;         // 当块输出仍有效，只是之后不再处理
  }
}

/* ==========================================================================
 *  AudioBuffer
 * ==========================================================================*/
class AudioBuffer {
  #data;
  constructor(numberOfChannels = 1, length = 0, sampleRate = 44100) {
    this.numberOfChannels = Math.max(1, numberOfChannels | 0);
    this.length = Math.max(0, length | 0);
    this.sampleRate = sampleRate;
    this.#data = [];
    for (let c = 0; c < this.numberOfChannels; c++) this.#data.push(new Float32Array(this.length));
  }
  get duration() { return this.length / this.sampleRate; }
  getChannelData(channel) {
    const d = this.#data[channel];
    if (!d) throw new Error(`getChannelData: 通道 ${channel} 不存在`);
    return d;
  }
  copyFromChannel(dest, channel, start = 0) {
    const src = this.getChannelData(channel);
    dest.set(src.subarray(start, start + dest.length));
  }
  copyToChannel(src, channel, start = 0) {
    this.getChannelData(channel).set(src, start);
  }
}

/* ==========================================================================
 *  decodeAudioData —— 内置 WAV + 懒加载通用解码器（audio-decode）
 *
 *  · 内置 WAV（零依赖、离线可用）：PCM 8/16/24/32bit、IEEE float 32/64bit、
 *    WAVE_FORMAT_EXTENSIBLE；按规范线性重采样到 context.sampleRate。
 *  · 其它格式（mp3 / ogg / opus / flac / aiff / caf / m4a…）：第一次遇到非 WAV
 *    数据时**动态 import** npm 包 `audio-decode`（WASM 封装 mpg123 / ogg-vorbis /
 *    opus / flac…），之后缓存复用。import 是 defer 的 —— 只用 WAV 就永远不联网；
 *    导入失败直接抛异常（沙箱里需要 permissions:["eval"]，联网再加 "network"）。
 *
 *  之所以不内置 MP3：lame / lamejs 只做 MP3 编码，不含解码器（解码在 mpg123 /
 *  mpglib 那边，lamejs 没有暴露），而 audio-decode 是现成的 WASM 封装。
 *
 *  解码结果接受两种形状：
 *    · { sampleRate, channelData: Float32Array[] }         length 取 channelData[0].length
 *    · 一个与 AudioBuffer 同形的对象（sampleRate / numberOfChannels / getChannelData）
 * ==========================================================================*/

/** WAV 特征：RIFF....WAVE */
const sniffWav = (u8) => u8.length >= 12 &&
  u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x46 &&    // "RIFF"
  u8[8] === 0x57 && u8[9] === 0x41 && u8[10] === 0x56 && u8[11] === 0x45;    // "WAVE"

let audioDecodePromise = null;               // audio-decode 的 import 缓存

/** 懒加载 audio-decode 的解码函数（失败不缓存，下次可重试） */
function loadAudioDecode() {
  if (!audioDecodePromise) {
    audioDecodePromise = import(/* @vite-ignore */ 'audio-decode').then((m) => {
      return m.default ?? m.decode ?? m.decodeAudio;
    }).catch((err) => { audioDecodePromise = null; throw err; });
  }
  return audioDecodePromise;
}

/** 内置 WAV 优先；其余交给懒加载的 audio-decode */
async function decodeAny(bytes) {
  if (sniffWav(bytes)) {
    try { return decodeWav(bytes); }
    catch { /* WAV 的不常见变体（ADPCM / A-law 等）落到通用解码器 */ }
  }
  let decode = await loadAudioDecode();
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return decode(ab);
}

/** 按 (format, bits) 选出该帧的取数函数；不支持返回 null */
function wavSampleReader(format, bits) {
  if (format === 3) {                          // IEEE float
    if (bits === 32) return (dv, o) => dv.getFloat32(o, true);
    if (bits === 64) return (dv, o) => dv.getFloat64(o, true);
  } else if (format === 1) {                   // PCM（整数）
    if (bits === 8) return (dv, o) => dv.getUint8(o) / 128 - 1;            // 8bit 是无符号
    if (bits === 16) return (dv, o) => dv.getInt16(o, true) / 32768;
    if (bits === 24) return (dv, o) => {
      let x = dv.getUint8(o) | (dv.getUint8(o + 1) << 8) | (dv.getUint8(o + 2) << 16);
      if (x & 0x800000) x -= 0x1000000;
      return x / 8388608;
    };
    if (bits === 32) return (dv, o) => dv.getInt32(o, true) / 2147483648;
  }
  return null;
}

/** RIFF/WAVE → { sampleRate, numberOfChannels, channelData, length } */
function decodeWav(u8) {
  if (!sniffWav(u8)) throw new Error('WAV: 缺少 RIFF/WAVE 头');
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let fmt = null, dataOff = -1, dataLen = 0;
  for (let p = 12; p + 8 <= u8.byteLength;) {
    const id = String.fromCharCode(u8[p], u8[p + 1], u8[p + 2], u8[p + 3]);
    const size = dv.getUint32(p + 4, true);
    const body = p + 8;
    if (id === 'fmt ') {
      fmt = {
        format: dv.getUint16(body, true),
        channels: dv.getUint16(body + 2, true),
        sampleRate: dv.getUint32(body + 4, true),
        blockAlign: dv.getUint16(body + 12, true),
        bits: dv.getUint16(body + 14, true),
      };
      // WAVE_FORMAT_EXTENSIBLE：真正的格式码在 SubFormat GUID 的前 2 字节
      if (fmt.format === 0xFFFE && size >= 40) fmt.format = dv.getUint16(body + 24, true);
    } else if (id === 'data') {
      dataOff = body;
      dataLen = (size === 0 || size === 0xFFFFFFFF) ? u8.byteLength - body
        : Math.min(size, u8.byteLength - body);
    }
    if (fmt && dataOff >= 0) break;
    if (size === 0xFFFFFFFF) break;
    p = body + size + (size & 1);              // 块是偶数字节对齐
  }
  if (!fmt) throw new Error('WAV: 缺 fmt 块');
  if (dataOff < 0) throw new Error('WAV: 缺 data 块');
  const nch = fmt.channels;
  if (!(nch >= 1)) throw new Error('WAV: 声道数非法');
  if (!(fmt.sampleRate > 0)) throw new Error('WAV: 采样率非法');
  const read = wavSampleReader(fmt.format, fmt.bits);
  if (!read) throw new Error(`WAV: 不支持的格式 ${fmt.format} / ${fmt.bits}bit（只支持 PCM 与 IEEE float）`);
  const bps = Math.max(1, Math.ceil(fmt.bits / 8));
  const frameBytes = fmt.blockAlign || nch * bps;
  const frames = Math.max(0, Math.floor(dataLen / frameBytes));
  const channelData = [];
  for (let c = 0; c < nch; c++) channelData.push(new Float32Array(frames));
  for (let i = 0; i < frames; i++) {
    const base = dataOff + i * frameBytes;
    for (let c = 0; c < nch; c++) {
      const v = read(dv, base + c * bps);
      channelData[c][i] = v < -1 ? -1 : v > 1 ? 1 : v;
    }
  }
  return { sampleRate: fmt.sampleRate, numberOfChannels: nch, channelData, length: frames };
}

/** 把 audioData 参数统一成 Uint8Array（规范允许 ArrayBuffer / TypedArray） */
function audioDataToBytes(d) {
  if (d instanceof Uint8Array) return d;
  if (ArrayBuffer.isView(d)) return new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
  if (d instanceof ArrayBuffer) return new Uint8Array(d);
  if (typeof SharedArrayBuffer !== 'undefined' && d instanceof SharedArrayBuffer) return new Uint8Array(d);
  throw new TypeError('decodeAudioData: audioData 必须是 ArrayBuffer 或 TypedArray');
}

/** 线性插值重采样（离线引擎不追求最贵的 sinc，够用且逐采样确定） */
function resampleChannels(channelData, srcRate, dstRate) {
  if (!(srcRate > 0) || srcRate === dstRate) return channelData;
  const n = channelData[0] ? channelData[0].length : 0;
  const outLen = Math.max(0, Math.round(n * dstRate / srcRate));
  const step = srcRate / dstRate;
  const out = [];
  for (let c = 0; c < channelData.length; c++) {
    const s = channelData[c], d = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const x = i * step, i0 = x | 0, f = x - i0;
      const a = i0 < s.length ? s[i0] : 0;
      const b = i0 + 1 < s.length ? s[i0 + 1] : a;
      d[i] = a + (b - a) * f;
    }
    out.push(d);
  }
  return out;
}

/** 任意解码结果 → AudioBuffer（重采样到 targetRate） */
function decodedToAudioBuffer(res, targetRate) {
  let rate, channelData;
  if (res instanceof AudioBuffer || (res && typeof res.getChannelData === 'function' && res.numberOfChannels > 0)) {
    rate = res.sampleRate;
    channelData = [];
    for (let c = 0; c < res.numberOfChannels; c++) channelData.push(res.getChannelData(c));
  } else {
    if (!res || typeof res !== 'object') throw new Error('解码器必须返回 AudioBuffer 或 { sampleRate, channelData }');
    rate = res.sampleRate;
    channelData = res.channelData ?? res.channels;
    if (!Array.isArray(channelData) || !channelData.length) throw new Error('解码器返回值缺少 channelData');
    channelData = channelData.map((a) => a instanceof Float32Array ? a : Float32Array.from(a));
  }
  if (!(rate > 0)) rate = targetRate;
  const chans = resampleChannels(channelData, rate, targetRate);
  const len = chans[0] ? chans[0].length : 0;
  const buf = new AudioBuffer(chans.length, len, targetRate);
  for (let c = 0; c < chans.length; c++) {
    buf.getChannelData(c).set(chans[c].subarray(0, Math.min(chans[c].length, len)), 0);
  }
  return buf;
}

/* ==========================================================================
 *  OfflineAudioContext
 * ==========================================================================*/
// 显式栈的后序遍历：深链不占用 JS 调用栈。enter 返回需要先访问的边。
function walk(roots, enter, leave) {
  const seen = new Set(), stack = [];
  for (const root of roots) {
    stack.push({src: root});
    while (stack.length) {
      const {src, done} = stack.pop();
      if (done) { leave(src); continue; }
      if (seen.has(src)) continue;
      seen.add(src);
      const edges = enter(src);
      stack.push({src, done: true});
      for (let i = edges.length - 1; i >= 0; i--) stack.push(edges[i]);
    }
  }
}

// 编译一段不可变的图。音频输入和参数输入都是依赖；只有音频边
// 传播声道和发声区间。长延时可以先读历史，写入推迟到批末。
function compileGraph(ctx, roots, begin, end) {
  const sr = ctx.sampleRate, ops = new Map(), order = [], writes = [];
  let size = 2048;
  walk(roots, n => {
    const op = { n, edges: n._inputs, from: Infinity, to: -Infinity, feedback: undefined, split: false };
    ops.set(n, op);
    n._channels = 1;
    if (n instanceof AudioWorkletNode || n instanceof ScriptProcessorNode || n instanceof ConvolverNode) size = Q;
    if (n instanceof DelayNode && n.delayTime._constant && n.delayTime.value * sr >= Q) {
      const back = n._inputs.find(({src: g}) => g instanceof GainNode && g.gain._constant &&
        g._inputs.length === 1 && g._inputs[0].src === n && g._outputs.length === 1);
      if (back && n._inputs.length === 2) {
        op.feedback = back.src.gain.value;
        op.edges = n._inputs.filter(e => e !== back);
      } else op.delay = Math.floor(n.delayTime.value * sr / Q) * Q;
    }
    op.deps = op.edges;
    for (const p of n._params) if (p._inputs.length) op.deps = op.deps.concat(p._inputs);
    return op.deps;
  }, n => {
    // 保留原引擎的声道规则：沿输入取最大声道数，反馈边默认 mono。
    const op = ops.get(n);
    let count = 1;
    for (const {src, port} of op.edges) count = Math.max(count, src._outChannels(port));
    n._channels = count;
    // 上游还没完成说明遇到了回边。沿路径传到可拆的延时处；纯前馈
    // 延时可直接读写，不应让所有音符的批次都变短。
    op.pending = op.deps.some(({src}) => ops.get(src).pending !== false);
    if (op.delay && op.pending) {
      op.split = true;
      op.pending = false;
      writes.push(op);
      size = Math.min(size, op.delay);
    }
  });

  // 拆开长延时后排序。无可用延时的环沿用原有的静音回边，不能读到池内旧数据。
  const ready = e => ops.get(e.src).index !== undefined;
  walk(ops.keys(), n => {
    const op = ops.get(n);
    return op.split ? [] : op.deps;
  }, n => {
    const op = ops.get(n);
    if (!op.split && !op.edges.every(ready)) op.edges = op.edges.filter(ready);
    for (const p of n._params) p._mods = p._inputs.length ? p._inputs.filter(ready) : p._inputs;
    if (n instanceof ScriptProcessorNode || n instanceof AudioDestinationNode || n instanceof AnalyserNode ||
        (n instanceof AudioWorkletNode && (!n.numberOfInputs || n._tail === Infinity)) ||
        op.split || op.feedback !== undefined || !ctx._prune) {
      op.from = begin; op.to = end;
    } else if (n._start !== undefined) {
      op.from = Math.ceil(n._start * sr); op.to = Math.ceil(n._stop * sr);
      if (n instanceof AudioBufferSourceNode && !n.loop && n.buffer && n.playbackRate._constant && n.detune._constant) {
        const rate = n.playbackRate.value * Math.pow(2, n.detune.value / 1200);
        if (rate > 0) op.to = Math.min(op.to, Math.max(begin, op.from) + Math.ceil((n.buffer.length - n._pos) / rate) + 1);
      }
    } else for (const {src} of op.edges) {
      const up = ops.get(src);
      if (up.from < up.to) {
        op.from = Math.min(op.from, up.from);
        op.to = Math.max(op.to, up.to);
      }
    }
    op.inputEnd = op.to;
    if (n._tail) {
      op.to += Math.ceil(n._tail * sr);
      if (n._tailUntil > begin) { op.from = begin; op.to = Math.max(op.to, n._tailUntil); }
    }
    op.index = order.length;
    order.push(op);
  });

  // 以批为单位的开关事件；执行循环只遍历已排序的活跃指令。
  // 大扇入总线的混音边也参与调度，保持 connect 顺序，不扫整首歌。
  const events = [], active = [], pool = [[], [], []];
  const silent = [[], channels(1, size), channels(2, size)];
  const outputs = ctx.destination.channelCount;
  if (outputs > 2) { pool[outputs] = []; silent[outputs] = channels(outputs, size); }
  const scratch = [[], channels(1, size), channels(2, size)], params = [];
  function schedule(list, item, span) {
    const first = Math.floor((Math.max(begin, span.from) - begin) / size);
    const last = Math.ceil((Math.min(end, span.to) - begin) / size);
    if (first >= last) return;
    events.push({ at: first, list, item, add: true }, { at: last, list, item, add: false });
  }
  function input(edges, nch, privateBuffer = false) {
    if (!edges.length) return () => privateBuffer ? [] : silent[nch];
    if (!privateBuffer && edges.length === 1 && edges[0].src._outChannels(edges[0].port) === nch) {
      const {src, port} = edges[0];
      return () => src._ports[port];
    }
    const dst = privateBuffer ? channels(nch, size) : scratch[nch];
    const list = [];
    edges.forEach(({src, port}, index) => {
      const op = ops.get(src);
      const edge = op.fold ? op.edges[0] : {src, port};
      schedule(list, {src: edge.src, port: edge.port, gain: op.fold ? src.gain : null, index}, op);
    });
    return (len, start) => {
      for (const d of dst) d.fill(0);
      for (const {src, port, gain} of list) {
        const data = src._ports[port];
        if (gain) mixGain(dst, data, gain, start, len);
        else mixInto(dst, data, len);
      }
      return dst;
    };
  }
  // 同一时刻只执行一条指令。参数按节点内部的序号共享工作区；
  // 多路输入在消费前混入 scratch，只有传给用户处理器的输入需要隔离。
  for (const op of order) {
    const {n, edges} = op;
    op.zero = Array.from({length: Math.max(1, n.numberOfOutputs)}, (_, i) => silent[n._outChannels(i)]);
    n._ports = op.zero;
    n._params.forEach((p, i) => { p._buf = params[i] ??= new Float32Array(size); });
    if (n instanceof GainNode && edges.length === 1 && n._outputs.length === 1) {
      const dest = ops.get(n._outputs[0].dest);
      if (dest && dest.edges.length > 1 && !(dest.n instanceof AudioWorkletNode) &&
          !(dest.n instanceof DelayNode) && dest.n._channels >= n._channels &&
          edges[0].src._outChannels(edges[0].port) === n._channels) {
        op.fold = true;
        continue;
      }
    }
    // 单一读者且没有拖尾的增益链可以原地计算，生命周期与输入一致。
    if (n instanceof GainNode && edges.length === 1) {
      const {src, port} = edges[0];
      if (src._outputs.length === 1 && src._outChannels(port) === n._channels && !(src instanceof AudioWorkletNode)) {
        op.inPlace = true;
      }
    }
    if (n instanceof AudioWorkletNode) {
      const ports = Array.from({length: n.numberOfInputs}, (_, i) => {
        const group = edges.filter(e => e.input === i);
        const count = n.channelCountMode === 'explicit' ? clampNum(n.channelCount, 1, 2) :
          group.some(e => e.src._outChannels(e.port) === 2) ? 2 : 1;
        return input(group, count, true);
      });
      op.read = len => ports.map(read => read(len));
    } else op.read = input(edges, n._channels);
    schedule(active, op, op);
  }
  events.sort((a, b) => a.at - b.at || a.add - b.add);
  let batch = 0, next = 0;
  function update({list, item, add}) {
    let lo = 0, hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (list[mid].index < item.index) lo = mid + 1; else hi = mid;
    }
    if (add) list.splice(lo, 0, item); else list.splice(lo, 1);
    if (list !== active) return;
    const {n, zero} = item;
    if (item.inPlace) n._ports = add ? [item.read()] : zero;
    else if (add) n._ports = zero.map(z => pool[z.length].pop() || channels(z.length, size));
    else {
      for (const port of n._ports) pool[port.length].push(port);
      n._ports = zero;
    }
  }
  return {
    size,
    run(start, len) {
      while (next < events.length && events[next].at === batch) update(events[next++]);
      batch++;
      for (const op of active) {
        const n = op.n;
        n._process(start, len, op.split ? null : op.read(len, start), n._ports[0], op.feedback);
      }
      for (const op of writes) op.n._write(start, len, op.read(len, start));
      return ctx.destination._ports[0];
    },
    release(at) {
      for (const {n, from, inputEnd} of order) {
        if (n._tail && from < at) n._tailUntil = Math.max(n._tailUntil, Math.min(at, inputEnd) + Math.ceil(n._tail * sr));
        n._ports = null;
        for (const p of n._params) p._buf = p._mods = null;
      }
    },
  };
}

class OfflineAudioContext {
  #analysers;
  #channels;
  #curBlock;
  #rendered;
  #resumeWait;
  #running;
  #suspends;
  constructor(a, b, c) {
    let numberOfChannels, length, sampleRate, opts = {};
    if (a !== null && typeof a === 'object') {
      opts = a;
      numberOfChannels = a.numberOfChannels;
      length = a.length;
      sampleRate = a.sampleRate;
    } else {
      numberOfChannels = a;
      length = b;
      sampleRate = c;
    }
    this.sampleRate = Number(sampleRate) > 0 ? Number(sampleRate) : 44100;
    this.length = Math.max(1, Math.floor(Number(length) || 1));
    this.#channels = Math.min(32, Math.max(1, Math.floor(Number(numberOfChannels) || 1)));
    this.destination = new AudioDestinationNode(this, this.#channels);
    this.currentTime = 0;
    this.state = 'suspended';
    this.oncomplete = null;
    this.baseLatency = 0;
    this.audioWorklet = new AudioWorklet(this);
    // 调试开关：关掉"按时间窗剪枝"，用来验证剪枝没有改变任何采样
    this._prune = opts.prune !== false;
    this.#rendered = null;
    this._nodes = [];
    this.#analysers = [];        // 作为"旁路根"单独调度（不连 destination 也能取数据）
    this.#suspends = [];         // 按 q（采样位置）排序的挂起点
    this.#resumeWait = null;     // 挂起时等 resume() 的 resolver
    this.#running = false;
    this.#curBlock = -1;
  }

  /* ------------------------------------------------------------- 节点工厂 */
  #mk(node) { this._nodes.push(node); return node; }
  createGain() { return this.#mk(new GainNode(this)); }
  createOscillator() { return this.#mk(new OscillatorNode(this)); }
  createBufferSource() { return this.#mk(new AudioBufferSourceNode(this)); }
  createConstantSource() { return this.#mk(new ConstantSourceNode(this)); }
  createBiquadFilter() { return this.#mk(new BiquadFilterNode(this)); }
  createDelay(maxDelayTime = 1) { return this.#mk(new DelayNode(this, maxDelayTime)); }
  createStereoPanner() { return this.#mk(new StereoPannerNode(this)); }
  createWaveShaper() { return this.#mk(new WaveShaperNode(this)); }
  createDynamicsCompressor() { return this.#mk(new DynamicsCompressorNode(this)); }
  createConvolver() { return this.#mk(new ConvolverNode(this)); }
  createBuffer(numberOfChannels, length, sampleRate) {
    return new AudioBuffer(numberOfChannels, length, sampleRate || this.sampleRate);
  }
  createPeriodicWave(real, imag) {
    return { real: Float32Array.from(real ?? [0, 0]), imag: Float32Array.from(imag ?? [0, 1]) };
  }
  createAnalyser() {
    const a = this.#mk(new AnalyserNode(this));
    this.#analysers.push(a);
    return a;
  }
  createChannelSplitter() { throw new Error('未实现 ChannelSplitterNode'); }
  createChannelMerger() { throw new Error('未实现 ChannelMergerNode'); }
  createPanner() { throw new Error('未实现 PannerNode；请用 createStereoPanner()'); }
  createScriptProcessor(bufferSize = 0, numberOfInputChannels = 2, numberOfOutputChannels = 2) {
    return this.#mk(new ScriptProcessorNode(this, bufferSize, numberOfInputChannels, numberOfOutputChannels));
  }
  /**
   * decodeAudioData(audioData[, successCallback[, errorCallback]])
   *   audioData 是 ArrayBuffer / TypedArray。
   *   内置 WAV（零依赖）；其它格式首次调用时懒加载 audio-decode（见文件后段说明）。
   *   按 context.sampleRate 线性重采样，成功回调 + Promise 两种用法都行。
   */
  decodeAudioData(audioData, successCallback, errorCallback) {
    const sr = this.sampleRate;
    const p = Promise.resolve().then(async () => {
      const bytes = audioDataToBytes(audioData);
      const res = await decodeAny(bytes);
      return decodedToAudioBuffer(res, sr);
    });
    p.then(
      (buf) => { if (typeof successCallback === 'function') successCallback(buf); },
      (err) => { if (typeof errorCallback === 'function') errorCallback(err); },
    );
    return p;
  }
  /**
   * 在指定时间挂起渲染（时间按 128 采样渲染块量化，与规范一致）。
   * 渲染跑到那一刻时 state 变 'suspended'、本 Promise 兑现；调 resume() 继续。
   * 注意：排了挂起就必须对应一次 resume()，否则 startRendering() 的 Promise
   * 永远不会兑现（离线引擎没有超时兜底）。
   */
  suspend(when = 0) {
    return new Promise((resolve, reject) => {
      if (this.#rendered || this.state === 'closed') { reject(new Error('suspend(): 上下文已关闭')); return; }
      const sr = this.sampleRate;
      let q = Math.round((Number(when) || 0) * sr / Q) * Q;
      if (!(q >= 0)) q = 0;
      if (q >= this.length) { reject(new Error('suspend(): 时间不能大于等于总时长')); return; }
      if (this.#running && q <= this.#curBlock) { reject(new Error('suspend(): 该时刻已经渲染过了')); return; }
      for (const s of this.#suspends) if (s.q === q) { reject(new Error('suspend(): 该时刻已排了一个挂起')); return; }
      let i = this.#suspends.length;
      while (i > 0 && this.#suspends[i - 1].q > q) i--;
      this.#suspends.splice(i, 0, { q, resolve, reject });
    });
  }

  resume() {
    return new Promise((resolve, reject) => {
      if (this.state !== 'suspended' || !this.#resumeWait) { reject(new Error('resume(): 当前没有挂起的渲染')); return; }
      const r = this.#resumeWait;
      this.#resumeWait = null;
      this.state = 'running';
      r();
      resolve();
    });
  }

  async startRendering() {
    if (this.#rendered || this.#running) throw new Error('startRendering() 只能调用一次');
    this.#running = true;
    const ch = this.#channels, len = this.length, sr = this.sampleRate;
    const buf = new AudioBuffer(ch, len, sr);
    const data = [];
    for (let c = 0; c < ch; c++) data.push(buf.getChannelData(c));
    this.state = 'running';
    const end = Math.ceil(len / Q) * Q;
    let start = 0;
    while (start < end) {
      this.currentTime = start / sr;
      this.#curBlock = start;
      if (this.#suspends[0]?.q === start) {
        this.state = 'suspended';
        this.#suspends.shift().resolve(this);
        await new Promise(resolve => { this.#resumeWait = resolve; });
      }
      // 无输出的处理器和旁路分析器也需要执行，即使没有连向 destination。
      const sinks = this._nodes.filter(n => n.numberOfOutputs === 0);
      const plan = compileGraph(this, [this.destination, ...this.#analysers, ...sinks], start, end);
      while (start < end && start < (this.#suspends[0]?.q ?? end)) {
        this.currentTime = start / sr;
        this.#curBlock = start;
        const size = Math.min(plan.size, (this.#suspends[0]?.q ?? end) - start);
        const out = plan.run(start, size), n = Math.min(size, len - start);
        for (let c = 0; c < ch; c++) data[c].set(n === plan.size ? out[c] : out[c].subarray(0, n), start);
        start += size;
      }
      plan.release(start);
    }
    this.currentTime = len / sr;
    this.state = 'closed';
    this.#rendered = buf;
    if (typeof this.oncomplete === 'function') {
      const f = this.oncomplete;
      this.oncomplete = null;
      f({ renderedBuffer: buf, target: this });
    }
    return buf;
  }

  /** 供调试/统计：当前渲染用了多少节点 */
  get nodeCount() { return this._nodes.length; }
}

export { AudioBuffer, AudioParam, OfflineAudioContext, AudioNode, GainNode, OscillatorNode,
  BiquadFilterNode, DelayNode, ConvolverNode, StereoPannerNode, DynamicsCompressorNode,
  AnalyserNode, AudioWorkletNode, AudioWorkletProcessor, ScriptProcessorNode, AudioProcessingEvent };
export default OfflineAudioContext;
