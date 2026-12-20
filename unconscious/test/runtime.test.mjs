import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

// Only supply import-time browser globals. These tests do not emulate DOM rendering.
globalThis.Element = class { remove() {} };
globalThis.HTMLElement = class extends Element {};
globalThis.customElements = { define() {} };
globalThis.UC_VERSION = 'test';
const url = new URL('../runtime.js', import.meta.url).href;
const hooks = registerHooks({
  load(id, context, next) {
    const result = next(id, context);
    if (id !== url) return result;
    return { ...result, source: result.source.toString().replaceAll('import.meta.env.DEV', 'false') };
  }
});
const { $state, $computed, $watch, $unwatch, $effect, $asyncState, hasListener } = await import(url);
hooks.deregister();
const flush = () => new Promise(resolve => setImmediate(resolve));

test('watch: coalesce writes and ignore equal values', async () => {
  const x = $state(0), seen = [];
  $watch(x, () => { seen.push(x.value); });
  x.value = 1;
  x.value = 2;
  await flush();
  x.value = 2;
  await flush();
  assert.deepEqual(seen, [0, 2]);
});

test('watch: array mutations notify a deferred subscriber', async () => {
  const items = $state([]), seen = [];
  $watch(items, () => { seen.push(items.length); }, false);
  items.push(1, 2);
  items.pop();
  await flush();
  assert.deepEqual(seen, [1]);
});

test('unwatch: cancel queued callback', async () => {
  const x = $state(0);
  let runs = 0;
  const fn = () => { runs++; };
  $watch(x, fn, false);
  x.value++;
  $unwatch(x, fn);
  await flush();
  assert.equal(runs, 0);
});

test('computed: switch dependencies and detach the old branch', async () => {
  const flag = $state(true), a = $state(1), b = $state(2);
  const result = $computed(() => flag.value ? a.value : b.value);
  assert.equal(result.value, 1);
  flag.value = false;
  await flush();
  assert.equal(result.value, 2);
  assert.equal(hasListener(a), false);
  b.value = 3;
  await flush();
  assert.equal(result.value, 3);
});

test('asyncState: late rejection cannot overwrite newer success', async () => {
  const key = $state(0), old = Promise.withResolvers();
  const result = $asyncState(k => k ? Promise.resolve('new') : old.promise, key);
  assert.equal(result.loading, true);
  key.value++;
  await flush();
  old.reject(new Error('old'));
  await flush();
  assert.equal(result.value, 'new');
  assert.equal(result.loading, false);
  assert.equal(result.error, false);
});

test('effect: run once on creation and once per update', async () => {
  const x = $state(0), seen = [];
  $effect(() => { seen.push(x.value); });
  x.value++;
  await flush();
  assert.deepEqual(seen, [0, 1]);
});

test('watch: one cleanup per run even with two writes', async () => {
  const x = $state(0);
  let cleaned = 0;
  $watch(x, () => () => { cleaned++; });
  x.value++;
  x.value++;
  await flush();
  assert.equal(cleaned, 1);
});

test('unwatch: keep pending updates from other subscribed sources', async () => {
  const a = $state(0), b = $state(0);
  let runs = 0;
  const fn = () => { runs++; };
  $watch([a, b], fn, false);
  b.value++;
  $unwatch(a, fn);
  await flush();
  assert.equal(runs, 1);
});

test('effect: keep the cleanup from the initial execution', async () => {
  const x = $state(0), seen = [];
  $effect(() => {
    const value = x.value;
    return () => seen.push(value);
  });
  x.value++;
  await flush();
  assert.deepEqual(seen, [0]);
});

test('unwatch: do not repeat cleanup for a queued update', async () => {
  const x = $state(0);
  let cleaned = 0;
  const fn = () => () => { cleaned++; };
  $watch(x, fn);
  x.value++;
  $unwatch(x, fn);
  await flush();
  assert.equal(cleaned, 1);
});

// Model just the parent/child operations used by $foreach. A detached subtree
// retains its children even though every node reports isConnected === false.
test('foreach: reuse rows while detached and keep siblings in place on reorder', async () => {
  const { $foreach } = await import(url);
  globalThis.Node = Element;
  globalThis.Text = class extends Element {};
  const parent = {
    childNodes: [],
    insertBefore(node, before) {
      if (node === before) return;
      const old = this.childNodes.indexOf(node);
      if (old !== -1) this.childNodes.splice(old, 1);
      this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, node);
      node.parentNode = node.parentElement = this;
    },
  };
  let connected = true;
  class Row extends Element {
    constructor(key) { super(); this.key = key; }
    get previousSibling() { return parent.childNodes[parent.childNodes.indexOf(this) - 1] ?? null; }
    get isConnected() { return connected; }
  }
  const list = $state(['a', 'b']);
  const observer = $foreach(list, key => new Row(key));
  observer.remove = () => parent.childNodes.splice(parent.childNodes.indexOf(observer), 1);
  parent.insertBefore(new Row('start'));
  parent.insertBefore(observer);
  parent.insertBefore(new Row('end'));
  observer.connectedCallback();
  const first = parent.childNodes[1];
  connected = false;
  list.push('c');
  await flush();
  assert.deepEqual(parent.childNodes.map(row => row.key), ['start', 'a', 'b', 'c', 'end']);
  assert.equal(parent.childNodes[1], first);
  connected = true;
  list.splice(0, 3, 'c', 'a', 'b');
  await flush();
  assert.deepEqual(parent.childNodes.map(row => row.key), ['start', 'c', 'a', 'b', 'end']);
});
