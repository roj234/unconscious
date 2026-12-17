import test from 'node:test';
import assert from 'node:assert/strict';
import {NestedMap} from '../common/NestedMap.js';

test('has distinguishes missing keys from stored undefined', () => {
  const map = new NestedMap([['present', undefined]]);
  assert.equal(map.has('missing'), false);
  assert.equal(map.has('present'), true);
});

test('empty key path participates in iteration and subtree deletion', () => {
  const map = new NestedMap([[[], 1], [['a', 'b'], 2]]);
  assert.deepEqual([...map], [[[], 1], [['a', 'b'], 2]]);
  assert.equal(map.delete([], true), true);
  assert.equal(map.size, 0);
  assert.deepEqual([...map], []);
});

test('deleting a prefix preserves children unless requested', () => {
  const map = new NestedMap([['a', 1], [['a', 'b'], 2], ['c', 3]]);
  map.delete('a');
  assert.equal(map.get(['a', 'b']), 2);
  map.delete('a', true);
  assert.equal(map.size, 1);
  assert.equal(map.get('c'), 3);
});
