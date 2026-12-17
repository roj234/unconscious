import test from 'node:test';
import assert from 'node:assert/strict';
import {createTransformConfig, transform} from '../transform.js';

function compile(code) {
  return transform(code, {
    ...createTransformConfig({}), filename: 'view.jsx', envName: 'production'
  }).code;
}

test('JSX: event modifiers wrap the handler in source order', () => {
  const js = compile('const view = <button onClick.stop.prevent={fn}>OK</button>');
  assert.match(js, /Eclick:\s*_stop\(_prevent\(fn\)\)/);
});

test('JSX: ref receives a DOM element, not a property', () => {
  const js = compile('let el; const view = <div ref={el}/>');
  assert.match(js, /view = el = .*createElement\("div"\)/);
  assert.doesNotMatch(js, /ref:/);
});

test('JSX: encode individual class and style bindings', () => {
  const js = compile('const view = <div class:active={enabled} style:color={color}/>');
  assert.match(js, /"#active":\s*enabled/);
  assert.match(js, /Scolor:\s*color/);
});

test('JSX: capitalized tags use the component factory', () => {
  const js = compile('const view = <Panel title="Hello">body</Panel>');
  assert.match(js, /createComponent\(Panel,\s*\{\s*title: "Hello"\s*\}, "body"\)/);
});

test('HMR: inject the state ID directly after the initial value', () => {
  const { code } = transform('import {$state} from "unconscious"; export function Panel(){const a=$state(0), b=$state(0); return <div>{a}{b}</div>}', {
    ...createTransformConfig({}), filename: 'view.jsx', envName: 'development'
  });
  assert.match(code, /\$state\(0, "0_0"\)/);
  assert.match(code, /\$state\(0, "0_1"\)/);
});
