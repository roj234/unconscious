import test from 'node:test';
import assert from 'node:assert/strict';
import Context, {AudioWorkletNode, AudioWorkletProcessor} from '../offline-audio-context.js';

const sr = 8192;
function tone(ctx, value, start = 0, end = ctx.length) {
  const n = ctx.createConstantSource();
  n.offset.value = value;
  n.start(start / sr);
  n.stop(end / sr);
  return n;
}
function check(data, at, tolerance = 1e-6) {
  for (let i = 0; i < data.length; i++) {
    const v = at(i);
    if (!(Math.abs(data[i] - v) <= tolerance)) assert.fail(`sample ${i}: ${data[i]} != ${v}`);
  }
}

test('sparse voices, shared modulation, fractional starts and a partial final quantum', async () => {
  const ctx = new Context(2, 9001, sr);
  const mod = tone(ctx, 0.25, 200, 5000);
  for (const t of [8192, 127.5, 199, 2047, 4096]) {
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, t / sr).linearRampToValueAtTime(1, (t + 512) / sr);
    mod.connect(gain.gain);
    tone(ctx, 1, t, t + 1000).connect(gain).connect(ctx.destination);
  }
  const buf = await ctx.startRendering();
  for (const c of [0, 1]) check(buf.getChannelData(c), i => [8192, 127.5, 199, 2047, 4096].reduce((sum, t) =>
    i < t || i >= t + 1000 ? sum : sum + Math.min(1, (i - t) / 512) + (i >= 200 && i < 5000 ? 0.25 : 0), 0));
});

test('suspend rebuilds fan-in, channels and automation without losing delay history', async () => {
  const ctx = new Context(2, 1300, sr), delay = ctx.createDelay(1), bus = ctx.createGain();
  delay.delayTime.value = 384 / sr;
  const src = tone(ctx, 1);
  src.connect(delay).connect(bus).connect(ctx.destination);
  const first = ctx.suspend(256 / sr), done = ctx.startRendering();
  await first;
  assert.equal(ctx.currentTime, 256 / sr);
  src.disconnect(delay);
  const pan = ctx.createStereoPanner();
  pan.pan.value = -1;
  tone(ctx, 2, 256).connect(pan).connect(bus);
  bus.gain.setValueAtTime(0.5, ctx.currentTime);
  const second = ctx.suspend(896 / sr);
  await ctx.resume();
  await second;
  pan.disconnect();
  tone(ctx, 8, 896).connect(bus);
  await ctx.resume();
  const buf = await done;
  for (const c of [0, 1]) check(buf.getChannelData(c), i => (i >= 384 && i < 640 ? 0.5 : 0) +
    (i >= 896 ? 4 : i >= 256 && !c ? 1 : 0));
});

test('recompile preserves oscillator phase, filter state, parameter curves and fan-out', async () => {
  async function render(pause) {
    const ctx = new Context(1, 8117, sr), osc = ctx.createOscillator(), lp = ctx.createBiquadFilter();
    osc.frequency.setValueAtTime(123, 0).exponentialRampToValueAtTime(830, 0.8);
    osc.detune.setValueCurveAtTime([-50, 80, 10], 0.01, 0.95);
    lp.frequency.setTargetAtTime(1450, 0.1, 0.2);
    osc.connect(lp).connect(ctx.destination);
    const analyser = ctx.createAnalyser();
    osc.connect(analyser);
    osc.start(0.015);
    if (pause) ctx.suspend(2432 / sr).then(() => ctx.resume());
    return (await ctx.startRendering()).getChannelData(0);
  }
  const ref = await render(false);
  check(await render(true), i => ref[i]);
});

test('feedback reads history once, including when gain is also tapped', async () => {
  for (const tap of [true, false]) {
    const ctx = new Context(1, 5000, sr), delay = ctx.createDelay(), g = ctx.createGain();
    delay.delayTime.value = 257 / sr;
    g.gain.value = 0.5;
    tone(ctx, 1, 0, 1).connect(delay).connect(g).connect(delay);
    delay.connect(ctx.destination);
    if (tap) g.connect(ctx.createAnalyser());
    const data = (await ctx.startRendering()).getChannelData(0);
    check(data, i => i && i % 257 === 0 ? 0.5 ** (i / 257 - 1) : 0);
  }
});

test('worklet runs once per quantum, respects ports and processor lifetime', async () => {
  const ctx = new Context(1, 600, sr), calls = [];
  class Voice extends AudioWorkletProcessor {
    static parameterDescriptors = [{ name: 'a' }, { name: 'k', automationRate: 'k-rate' }];
    process(ins, outs, {a, k}) {
      calls.push([ctx.currentTime * sr, ins[0].length, a.length, k.length]);
      outs[0][0].fill(k[0]);
      for (let i = 0; i < 128; i++) outs[1][0][i] = ins[1][0][i] * a[i];
      return calls.length < 3;
    }
  }
  await ctx.audioWorklet.addModule(Voice);
  const n = new AudioWorkletNode(ctx, 'Voice', { numberOfInputs: 2, numberOfOutputs: 2 });
  tone(ctx, 2).connect(n, 0, 1);
  tone(ctx, 3).connect(n.parameters.get('a'));
  n.parameters.get('k').setValueAtTime(1, 128 / sr);
  n.connect(ctx.destination, 1);
  n.connect(ctx.destination, 0);
  const data = (await ctx.startRendering()).getChannelData(0);
  assert.deepEqual(calls, [0, 128, 256].map(i => [i, 0, 128, 1]));
  check(data, i => i >= 384 ? 0 : i >= 128 ? 7 : 6);
});

test('ScriptProcessor keeps queued output and partially accumulated input across resume', async () => {
  const ctx = new Context(1, 768, sr), proc = ctx.createScriptProcessor(256, 1, 1), calls = [];
  const src = tone(ctx, 1);
  src.connect(proc).connect(ctx.destination);
  proc.onaudioprocess = e => {
    calls.push(e.playbackTime * sr);
    e.outputBuffer.getChannelData(0).set(e.inputBuffer.getChannelData(0));
  };
  ctx.suspend(384 / sr).then(() => { src.offset.value = 2; return ctx.resume(); });
  const data = (await ctx.startRendering()).getChannelData(0);
  assert.deepEqual(calls, [256, 512, 768]);
  check(data, i => i < 256 ? 0 : i < 640 ? 1 : 2);
});

test('a processor with no output acts as a sink, and can schedule a suspension', async () => {
  const ctx = new Context(1, 513, sr), seen = [];
  let paused;
  class Tap extends AudioWorkletProcessor {
    process([[input]], outputs) {
      seen.push([input[0], outputs.length]);
      if (!paused) paused = ctx.suspend(256 / sr);
      return true;
    }
  }
  await ctx.audioWorklet.addModule(Tap);
  const sink = new AudioWorkletNode(ctx, 'Tap', { numberOfOutputs: 0 });
  const src = tone(ctx, 1);
  src.connect(sink);
  const done = ctx.startRendering();
  await paused;
  assert.equal(ctx.currentTime * sr, 256);
  src.disconnect(sink);
  tone(ctx, 3, 256).connect(sink);
  await ctx.resume();
  await done;
  assert.deepEqual(seen, [[1, 0], [1, 0], [3, 0], [3, 0], [3, 0]]);
});

test('non-looping buffer and convolution tail survive removal of the input', async () => {
  const ctx = new Context(1, 5100, sr), src = ctx.createBufferSource(), conv = ctx.createConvolver();
  src.buffer = ctx.createBuffer(1, 1, sr);
  src.buffer.getChannelData(0)[0] = 1;
  conv.normalize = false;
  const impulse = ctx.createBuffer(1, 4567, sr);
  const ir = impulse.getChannelData(0);
  ir[0] = 0.25; ir[800] = 0.5; ir[4566] = 1;
  conv.buffer = impulse;
  src.connect(conv).connect(ctx.destination);
  src.start(181 / sr);
  ctx.suspend(512 / sr).then(() => { src.disconnect(); return ctx.resume(); });
  check((await ctx.startRendering()).getChannelData(0), i => ir[i - 181] || 0);
});

test('deep in-place chain does not overwrite a shared source or leak recycled samples', async () => {
  const ctx = new Context(1, 6000, sr), src = tone(ctx, 1, 50, 2000);
  src.connect(ctx.destination);
  let node = src;
  for (let i = 0; i < 5000; i++) node = node.connect(ctx.createGain());
  node.gain.value = 2;
  node.connect(ctx.destination);
  tone(ctx, -1, 4097, 4500).connect(ctx.destination);
  check((await ctx.startRendering()).getChannelData(0), i => i >= 50 && i < 2000 ? 3 : i >= 4097 && i < 4500 ? -1 : 0);
});
