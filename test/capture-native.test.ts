// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Smoke tests against the real native probes on this OS. They never prompt for a permission and pass either way:
// without Accessibility the AX probe must fail with a clear 'accessibility' error, within its budget.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AxControlProbe } from '../src/main/capture/ax-mac.ts';
import { accessibilityTrusted, createControlProbe, nullControlProbe } from '../src/main/capture/control.ts';
import { createUiohookInput } from '../src/main/capture/hook.ts';
import { CaptureError } from '../src/main/capture/types.ts';
import { createUiaControlProbe, UiaControlProbe } from '../src/main/capture/uia-win.ts';

const mac = process.platform === 'darwin';
const win = process.platform === 'win32';

test('macOS AX probe: a hit test answers within its budget or reports the missing permission', { skip: !mac }, async () => {
  const probe = new AxControlProbe({ budgetMs: 1500 });
  try {
    for (let i = 0; i < 3; i++) {
      const t0 = Date.now();
      try {
        const control = await probe.hitTest(5, 5, { fieldText: false });
        assert.ok(control === null || typeof control === 'object');
        if (control) assert.equal(control.value, null, 'no field text when disabled');
      } catch (err) {
        assert.ok(err instanceof CaptureError, String(err));
        assert.equal(err.code, 'accessibility');
        assert.equal(accessibilityTrusted(), false);
        assert.match(err.fix ?? '', /Accessibility/);
      }
      assert.ok(Date.now() - t0 < 1600);
    }
  } finally {
    await probe.close();
  }
});

test('the input hook refuses to start without Accessibility instead of prompting mid-recording', { skip: !mac }, () => {
  const hook = createUiohookInput({ platform: 'darwin', trusted: () => false, load: () => assert.fail('uiohook must not load') });
  assert.throws(() => hook.start({ mouseDown() {}, mouseUp() {}, keyDown() {}, wheel() {} }), (e: unknown) => e instanceof CaptureError && e.code === 'accessibility');
});

test('UIA probe refuses to run off Windows', { skip: win }, async () => {
  assert.throws(() => createUiaControlProbe(), (e: unknown) => e instanceof CaptureError && e.code === 'control-unsupported');
  // the worker has its own guard too
  const probe = new UiaControlProbe({ budgetMs: 3000 });
  await assert.rejects(probe.hitTest(1, 1, { fieldText: false }), (e: unknown) => e instanceof CaptureError && e.code === 'control-unsupported');
  await probe.close();
});

test('createControlProbe picks the probe for this OS', () => {
  assert.equal(createControlProbe('linux'), nullControlProbe);
  assert.equal(createControlProbe(mac ? 'win32' : 'darwin'), nullControlProbe);
  assert.equal(accessibilityTrusted('win32'), true);
});
