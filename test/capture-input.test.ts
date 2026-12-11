// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// InputCapture with fakes: clicks with delayed window/control lookups, budgets, own windows, keys, typing, scrolls, focus.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DisplayInfo, RawTimelineEvent } from '../src/core/schemas.ts';
import { FakeClock, FakeControlProbe, FakeInputHook, FakeWindowProbe } from '../src/main/capture/fakes.ts';
import { InputCapture, type InputCaptureOptions } from '../src/main/capture/input.ts';
import { keyAction, keycodeOf, MODIFIER_KEYCODES } from '../src/main/capture/keys.ts';
import { CaptureError, type CaptureWarning, type WindowInfo } from '../src/main/capture/types.ts';

const DISPLAY: DisplayInfo = { id: '1', name: 'Built-in', width: 1000, height: 500, scaleFactor: 2, x: 0, y: 0 };
const CHAT: WindowInfo = { app: 'Teamspace', title: 'General', url: null, pid: 500 };
const CI: WindowInfo = { app: 'BuildBoard', title: 'Build #42', url: 'https://ci.example/42', pid: 600 };
const OWN_PID = 42;

function setup(options: Partial<InputCaptureOptions> = {}) {
  const clock = new FakeClock();
  const hook = new FakeInputHook();
  const windows = new FakeWindowProbe(CHAT);
  const controls = new FakeControlProbe({ role: 'button', name: 'Save', value: null });
  const events: RawTimelineEvent[] = [];
  const warnings: CaptureWarning[] = [];
  const capture = new InputCapture(
    { hook, windows, controls, clock },
    { clicks: true, controls: true, fieldText: false, display: DISPLAY, platform: 'darwin', ownPids: [OWN_PID], ...options },
    { onEvent: (e) => events.push(e), onWarning: (w) => warnings.push(w) },
  );
  const of = <T extends RawTimelineEvent['type']>(type: T) => events.filter((e): e is Extract<RawTimelineEvent, { type: T }> => e.type === type);
  return { clock, hook, windows, controls, events, warnings, capture, of };
}

test('a click records the window ~80 ms later and the control under the pointer', async () => {
  const s = setup();
  s.capture.start();
  await s.clock.advance(0);
  const pollCalls = s.windows.calls;
  const pressedAt = s.clock.now();
  s.hook.click(250, 100);
  assert.deepEqual(s.controls.calls, [{ x: 250, y: 100, fieldText: false }]);
  await s.clock.advance(50);
  s.windows.current = CI; // the click brought BuildBoard to the front
  await s.clock.advance(29);
  assert.equal(s.windows.calls, pollCalls, 'window not read before 80 ms');
  await s.clock.advance(1);
  assert.equal(s.windows.calls, pollCalls + 1);
  assert.equal(s.of('click').length, 0, 'held until a double-click could no longer follow');
  await s.clock.advance(500);
  const [click] = s.of('click');
  assert.deepEqual(click, {
    type: 'click', at: pressedAt, id: 'c1', button: 'left', x: 250, y: 100, nx: 0.25, ny: 0.2, count: 1,
    app: 'BuildBoard', window: 'Build #42', url: 'https://ci.example/42', control: { role: 'button', name: 'Save', value: null },
  });
  assert.equal(s.capture.stats.clicks, 1);
  await s.capture.stop();
});

test('the presses of a double-click fold into one click with count 2; ids stay sequential', async () => {
  const s = setup();
  s.capture.start();
  s.hook.click(10, 10, { clicks: 1 });
  await s.clock.advance(150);
  s.hook.click(11, 10, { clicks: 2 });
  await s.clock.advance(1000);
  s.hook.click(400, 300, { button: 'right' });
  await s.clock.advance(1000);
  const clicks = s.of('click');
  assert.deepEqual(clicks.map((c) => [c.id, c.count, c.button]), [['c1', 2, 'left'], ['c2', 1, 'right']]);
  assert.equal(s.controls.calls.length, 2, 'no second hit test for the second press');
  await s.capture.stop();
});

test('a control probe that hangs never holds a click back beyond its budget', async () => {
  const s = setup();
  s.controls.timing = { hang: true };
  s.capture.start();
  s.hook.click(100, 100);
  await s.clock.advance(299);
  assert.equal(s.of('click').length, 0);
  await s.clock.advance(300);
  const [click] = s.of('click');
  assert.ok(click);
  assert.equal(click.control, null);
  assert.equal(click.app, 'Teamspace');
  assert.equal(s.capture.stats.controlTimeouts, 1);
  assert.deepEqual(s.warnings, []);
  await s.capture.stop();
});

test('a failing control probe becomes one warning, and clicks are still recorded', async () => {
  const s = setup();
  s.controls.error = new CaptureError('accessibility', 'Clicked controls need the Accessibility permission.', 'Open System Settings…');
  s.capture.start();
  s.hook.click(100, 100);
  await s.clock.advance(600);
  s.hook.click(200, 100);
  await s.clock.advance(600);
  assert.equal(s.of('click').length, 2);
  assert.ok(s.of('click').every((c) => c.control === null));
  assert.deepEqual(s.warnings.map((w) => w.code), ['accessibility']);
  assert.equal(s.warnings[0]?.fix, 'Open System Settings…');
  await s.capture.stop();
});

test('a window probe that throws or hangs never breaks the click', async () => {
  const s = setup();
  s.capture.start();
  await s.clock.advance(0);
  s.windows.error = new Error('get-windows exited with code 1');
  s.hook.click(100, 100);
  await s.clock.advance(600);
  s.windows.error = null;
  s.windows.timing = { hang: true };
  s.hook.click(120, 100);
  await s.clock.advance(2000);
  const clicks = s.of('click');
  assert.equal(clicks.length, 2);
  assert.ok(clicks.every((c) => c.app === 'Teamspace'), 'falls back to the last focused app');
  assert.deepEqual(s.warnings.map((w) => w.code), ['window-probe']);
  await s.capture.stop();
});

test('input in our own windows is ignored', async () => {
  const s = setup({ isOwnWindow: (q) => q.x !== null && q.y !== null && q.x > 900 });
  s.capture.start();
  await s.clock.advance(0);
  // a point the predicate claims: no lookups at all
  s.hook.click(950, 10);
  s.hook.wheel(950, 10, 0, 3);
  // a window owned by our pid: dropped after the lookup
  s.windows.current = { app: 'Lrny', title: 'Record', url: null, pid: OWN_PID };
  s.hook.click(300, 300);
  await s.clock.advance(1000);
  assert.equal(s.controls.calls.length, 1);
  // keys while our app is focused
  s.hook.shortcut('Cmd+S');
  s.hook.type('secret');
  await s.clock.advance(2000);
  assert.deepEqual(s.events.map((e) => e.type), ['focus']);
  // back in Teamspace: same window as before, so no new focus event, and clicks count from c1
  s.windows.current = CHAT;
  await s.clock.advance(500);
  s.hook.click(100, 100);
  await s.clock.advance(1000);
  assert.deepEqual(s.events.map((e) => e.type), ['focus', 'click']);
  assert.equal(s.of('click')[0]?.id, 'c1');
  assert.equal(s.capture.stats.ignoredOwn, 2);
  await s.capture.stop();
});

test('shortcuts become combo strings; modifiers alone and plain keys record nothing', () => {
  const k = (name: string, mods: { meta?: boolean; ctrl?: boolean; alt?: boolean; shift?: boolean } = {}) =>
    ({ keycode: keycodeOf(name), meta: false, ctrl: false, alt: false, shift: false, ...mods });
  assert.deepEqual(keyAction(k('S', { meta: true, shift: true }), 'darwin'), { kind: 'shortcut', combo: 'Cmd+Shift+S' });
  assert.deepEqual(keyAction(k('C', { ctrl: true }), 'win32'), { kind: 'shortcut', combo: 'Ctrl+C' });
  assert.deepEqual(keyAction(k('Tab', { alt: true }), 'win32'), { kind: 'shortcut', combo: 'Alt+Tab' });
  assert.deepEqual(keyAction(k('S', { meta: true, shift: true }), 'win32'), { kind: 'shortcut', combo: 'Win+Shift+S' });
  assert.deepEqual(keyAction(k('Left', { alt: true }), 'darwin'), { kind: 'shortcut', combo: 'Alt+Left' });
  assert.deepEqual(keyAction(k('F4', { alt: true }), 'win32'), { kind: 'shortcut', combo: 'Alt+F4' });
  assert.deepEqual(keyAction(k('Enter', { meta: true }), 'darwin'), { kind: 'shortcut', combo: 'Cmd+Enter' });
  assert.deepEqual(keyAction({ keycode: MODIFIER_KEYCODES.meta, meta: true, ctrl: false, alt: false, shift: false }, 'darwin'), { kind: 'ignore' });
  assert.deepEqual(keyAction(k('Enter'), 'darwin'), { kind: 'ignore' });
  assert.deepEqual(keyAction(k('F5'), 'win32'), { kind: 'ignore' });
  assert.deepEqual(keyAction(k('A', { shift: true }), 'darwin'), { kind: 'char' });
  // Option+key (macOS) and AltGr = Ctrl+Alt (Windows) type characters, so they count as typing
  assert.deepEqual(keyAction(k('E', { alt: true }), 'darwin'), { kind: 'char' });
  assert.deepEqual(keyAction(k('Q', { ctrl: true, alt: true }), 'win32'), { kind: 'char' });
});

test('shortcut events carry the focused app, end a typing burst, and skip our own shortcuts', async () => {
  const s = setup({ ignoreCombos: ['Cmd+Shift+R'] });
  s.capture.start();
  await s.clock.advance(0);
  s.hook.type('ab');
  s.hook.shortcut('Cmd+V');
  s.hook.shortcut('Cmd+Shift+R');
  await s.clock.advance(2000);
  assert.deepEqual(s.events.slice(1).map((e) => (e.type === 'key' ? e.combo : e.type)), ['typing', 'Cmd+V']);
  assert.equal(s.of('key')[0]?.app, 'Teamspace');
  await s.capture.stop();
});

test('typing is stored only as a character count per burst', async () => {
  const s = setup();
  s.capture.start();
  await s.clock.advance(0);
  const startedAt = s.clock.now();
  for (const ch of 'Hello world') {
    s.hook.type(ch);
    await s.clock.advance(100);
  }
  await s.clock.advance(1300);
  assert.equal(s.of('typing').length, 0, 'burst still open before 1.5 s idle');
  await s.clock.advance(200);
  s.hook.type('Second');
  s.hook.click(10, 10); // a click ends the burst
  s.hook.type('third');
  s.windows.current = CI; // a focus change ends the burst too
  await s.clock.advance(500);
  s.hook.type('x');
  const stop = s.capture.stop(); // stop ends the last one
  await s.clock.advance(1000);
  await stop;
  const typing = s.of('typing');
  assert.deepEqual(typing.map((t) => [t.chars, t.app]), [[11, 'Teamspace'], [6, 'Teamspace'], [5, 'Teamspace'], [1, 'BuildBoard']]);
  assert.equal(typing[0]?.at, startedAt);
  assert.equal(typing[0]?.durationSec, 1);
  for (const t of typing) assert.deepEqual(Object.keys(t).sort(), ['app', 'at', 'chars', 'durationSec', 'type']);
  const json = JSON.stringify(s.events);
  for (const word of ['Hello', 'hello', 'world', 'Second', 'third', ':"x"', 'keycode']) assert.ok(!json.includes(word), `no "${word}" in the timeline`);
  assert.equal(s.of('key').length, 0);
});

test('scrolls are accumulated into at most one event per 500 ms', async () => {
  const s = setup();
  s.capture.start();
  await s.clock.advance(0);
  for (let i = 0; i < 12; i++) {
    s.hook.wheel(500, 250, 0, 2);
    await s.clock.advance(100);
  }
  await s.clock.advance(1000);
  const scrolls = s.of('scroll');
  assert.equal(scrolls.length, 3);
  assert.deepEqual(scrolls.map((e) => e.dy), [10, 10, 4]);
  for (let i = 1; i < scrolls.length; i++) assert.ok((scrolls[i]?.at ?? 0) - (scrolls[i - 1]?.at ?? 0) >= 500);
  assert.equal(scrolls[0]?.app, 'Teamspace');
  await s.capture.stop();
});

test('focus is polled every 500 ms and emitted on a change of app, title or URL', async () => {
  const s = setup();
  s.capture.start();
  await s.clock.advance(0);
  await s.clock.advance(1000);
  assert.equal(s.of('focus').length, 1, 'no event while nothing changes');
  s.windows.current = { ...CHAT, title: 'Random' };
  await s.clock.advance(500);
  s.windows.current = CI;
  await s.clock.advance(500);
  s.windows.current = { ...CI, url: 'https://ci.example/42/tests' };
  await s.clock.advance(500);
  assert.deepEqual(s.of('focus').map((f) => [f.app, f.title, f.url]), [
    ['Teamspace', 'General', null],
    ['Teamspace', 'Random', null],
    ['BuildBoard', 'Build #42', 'https://ci.example/42'],
    ['BuildBoard', 'Build #42', 'https://ci.example/42/tests'],
  ]);
  assert.deepEqual([...new Set(s.controls.prepared)], [500, 600], 'the control probe is told which app came to the front');
  await s.capture.stop();
  const calls = s.windows.calls;
  await s.clock.advance(5000);
  assert.equal(s.windows.calls, calls, 'polling stops with the capture');
});

test('field text is dropped unless enabled; clicks off the recorded display are dropped', async () => {
  const s = setup({ display: { ...DISPLAY, x: 0, y: 0 } });
  s.controls.answer = { role: 'text field', name: 'Memory limit', value: '4096' };
  s.capture.start();
  s.hook.click(100, 100);
  s.hook.click(1500, 100); // another display
  await s.clock.advance(1000);
  assert.deepEqual(s.of('click').map((c) => c.control), [{ role: 'text field', name: 'Memory limit', value: null }]);
  assert.deepEqual(s.warnings.map((w) => w.code), ['off-display']);
  await s.capture.stop();

  const t = setup({ fieldText: true, offDisplay: 'keep' });
  t.controls.answer = { role: 'text field', name: 'Memory limit', value: '4096' };
  t.capture.start();
  t.hook.click(100, 100);
  t.hook.click(1500, 100);
  await t.clock.advance(1000);
  assert.deepEqual(t.of('click').map((c) => [c.nx, c.control?.value]), [[0.1, '4096'], [1, '4096']]);
  await t.capture.stop();
});

test('clicks off, no control lookup: other input is still recorded', async () => {
  const s = setup({ clicks: false });
  s.capture.start();
  await s.clock.advance(0);
  s.hook.click(100, 100);
  s.hook.shortcut('Cmd+S');
  await s.clock.advance(1000);
  assert.deepEqual(s.events.map((e) => e.type), ['focus', 'key']);
  assert.equal(s.controls.calls.length, 0);
  await s.capture.stop();
});

test('a hook that cannot start becomes a warning; focus is still recorded', async () => {
  const s = setup();
  s.hook.startError = new CaptureError('accessibility', 'Clicks and shortcuts are not being recorded: Lrny needs the Accessibility permission.', 'Open System Settings…');
  s.capture.start();
  await s.clock.advance(0);
  assert.deepEqual(s.warnings.map((w) => w.code), ['accessibility']);
  assert.equal(s.of('focus').length, 1);
  await s.capture.stop();
});

test('stop waits for pending click lookups, then emits them', async () => {
  const s = setup();
  s.controls.timing = { clock: s.clock, delayMs: 200 };
  s.capture.start();
  s.hook.click(100, 100);
  let done = false;
  const stopped = s.capture.stop().then(() => (done = true));
  await s.clock.advance(100);
  assert.equal(done, false);
  await s.clock.advance(200);
  await stopped;
  assert.equal(s.of('click').length, 1);
  assert.deepEqual(s.of('click')[0]?.control, { role: 'button', name: 'Save', value: null });
  assert.equal(s.clock.pendingTimers, 0);
  s.hook.click(100, 100);
  s.capture.addMarker('ignored after stop');
  assert.equal(s.events.filter((e) => e.type !== 'focus').length, 1);
});

test('markers and a throwing event sink', async () => {
  const s = setup();
  let fail = true;
  const warnings: CaptureWarning[] = [];
  const events: RawTimelineEvent[] = [];
  const cap = new InputCapture({ hook: s.hook, windows: null, controls: null, clock: s.clock }, { clicks: true, controls: false, fieldText: false, display: DISPLAY, platform: 'darwin' }, {
    onEvent: (e) => {
      if (fail) throw new Error('disk full');
      events.push(e);
    },
    onWarning: (w) => warnings.push(w),
  });
  cap.start();
  cap.addMarker('  Step   one ');
  fail = false;
  cap.addMarker(null);
  await cap.stop();
  assert.deepEqual(warnings.map((w) => w.code), ['timeline-write']);
  assert.deepEqual(events, [{ type: 'marker', at: s.clock.now(), label: null }]);
});
