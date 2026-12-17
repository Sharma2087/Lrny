// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_TRANSPARENCY, glassCaption, glassTransparency, windowGlass } from '../src/shared/glass.ts';

function setup(platform: string, release = '', fail?: string) {
  const calls: string[] = [];
  const log = (s: string) => {
    calls.push(s);
    if (s === fail) throw Error('Unsupported material');
  };
  const apply = windowGlass({
    setVibrancy: v => log(v ?? 'off'),
    setBackgroundMaterial: v => log(v),
    setBackgroundColor: v => log(v),
  }, platform, release);
  return { calls, apply };
}

test('macOS glass is opt-in, idempotent, and yields to system accessibility settings', () => {
  const { apply, calls } = setup('darwin');
  assert.equal(apply(false, false), 'solid');
  assert.equal(apply('false' as unknown as boolean, false), 'solid');
  assert.equal(apply(true, true), 'reduced');
  assert.deepEqual(calls, []);
  assert.equal(apply(true, false), 'native');
  assert.equal(apply(true, false), 'native');
  assert.deepEqual(calls, ['sidebar', '#00000000']);
  assert.equal(apply(true, true), 'reduced');
  assert.deepEqual(calls.slice(-2), ['off', '#000000']);
  assert.equal(apply(true, false), 'native');
  assert.equal(apply(false, false), 'solid');
  assert.deepEqual(calls.slice(-2), ['off', '#000000']);
});

test('only supported Windows builds request Acrylic and disable it when switching back', () => {
  const { apply, calls } = setup('win32', '10.0.22621');
  assert.equal(apply(true, false), 'native');
  assert.equal(apply(false, false), 'solid');
  assert.deepEqual(calls, ['acrylic', '#00000000', 'none', '#000000']);
  for (const older of [setup('win32', '10.0.22000'), setup('win32'), setup('linux')]) {
    assert.equal(older.apply(true, false), 'frosted');
    assert.equal(older.apply(true, true), 'reduced');
    assert.deepEqual(older.calls, []);
  }
});

test('failed and partially applied native effects restore an opaque backing', () => {
  for (const fail of ['sidebar', '#00000000']) {
    const { apply, calls } = setup('darwin', '', fail);
    assert.equal(apply(true, false), 'frosted');
    assert.deepEqual(calls.slice(-2), ['off', '#000000']);
    assert.equal(apply(false, false), 'solid');
  }
});

test('transparency restores a bounded value including the least transparent setting', () => {
  assert.equal(glassTransparency('0'), 0);
  assert.equal(glassTransparency('35'), 35);
  assert.equal(glassTransparency('999'), 100);
  for (const stored of [null, '', 'NaN', '-1', '80%', 'url(test)']) {
    assert.equal(glassTransparency(stored), DEFAULT_TRANSPARENCY);
  }
});

test('the Glass switch explains tint-only fallback, system constraints and zero intensity', () => {
  assert.equal(glassCaption('native', 80, false), 'System blur');
  assert.equal(glassCaption('native', 80, true), 'Extra tint for contrast');
  assert.equal(glassCaption('native', 0, false), 'Opaque at 0%');
  assert.equal(glassCaption('frosted', 80, false), 'Tint only');
  assert.equal(glassCaption('reduced', 80, true), 'Paused by system');
  assert.equal(glassCaption('solid', 80, false), '');
});
