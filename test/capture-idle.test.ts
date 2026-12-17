// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CaptureIdle, FRAME_WIDTH, FRAME_HEIGHT, hasSignal, pictureChanged } from '../src/shared/capture-idle.ts';
import { Session } from '../src/core/schemas.ts';
import { blankSession } from '../src/core/library.ts';

const minute = 60_000;
const ending = 53 * minute;
const alert = ending + 20 * minute;
const stop = alert + minute;

function still(idle: CaptureIdle, from: number, to: number) {
  for (let t = from; t <= to; t += 1000) assert.equal(idle.sample(t, 'still'), false, 'early stop at ' + t);
}

function silentEnding(auto = true) {
  const idle = new CaptureIdle(auto);
  idle.sample(ending - 1000, 'sound');
  still(idle, ending, alert - 1000);
  assert.equal(idle.notice(alert), null, 'no warning until a fresh sample');
  idle.sample(alert, 'still');
  return idle;
}

test('53 minutes of meeting, then an unchanged ending: one full minute to cancel, only stop on fresh evidence', () => {
  const idle = silentEnding();
  assert.deepEqual(idle.notice(alert), { seconds: 1200, stopIn: 60, heardSound: true });
  still(idle, alert + 1000, stop - 1000);
  assert.equal(idle.notice(stop - 1000)?.stopIn, 1);
  assert.equal(idle.sample(stop, 'still'), true);
  assert.equal(idle.tailSeconds(stop), 1260);
});

test('default is reminder only, including a 30-minute tail, and a dead input cannot arm a stop', () => {
  const idle = silentEnding(false);
  still(idle, alert + 1000, ending + 30 * minute);
  assert.deepEqual(idle.notice(ending + 30 * minute), { seconds: 1800, stopIn: null, heardSound: true });
  const noSound = new CaptureIdle(true);
  still(noSound, ending, stop + minute);
  assert.deepEqual(noSound.notice(stop + minute), { seconds: 1320, stopIn: null, heardSound: false });
});

test('a two-minute pause, a silent demo and a talk over a static slide never accumulate idle time', () => {
  const idle = new CaptureIdle(true);
  for (let t = 0; t <= 80 * minute; t += 1000) {
    const activity = t % (2 * minute) ? 'still' : t < 30 * minute ? 'sound' : 'motion';
    assert.equal(idle.sample(t, activity), false);
    assert.equal(idle.notice(t), null);
  }
});

test('new activity, monitoring failure, time jumps and sleep cancel a pending stop', () => {
  for (const activity of ['sound', 'motion', 'unknown'] as const) {
    const idle = silentEnding();
    still(idle, alert + 1000, stop - 1000);
    assert.equal(idle.sample(stop, activity), false);
    still(idle, stop + 1000, stop + minute);
    assert.equal(idle.notice(stop + minute), null);
  }
  for (const time of [stop + 9 * minute, alert - minute]) {
    const idle = silentEnding();
    assert.equal(idle.notice(time), null);
    assert.equal(idle.sample(time, 'still'), false);
    assert.equal(idle.notice(time), null);
  }
});

test('Keep recording cancels auto-stop for the rest of this recording', () => {
  const idle = silentEnding();
  idle.keep();
  still(idle, alert + 1000, stop);
  assert.equal(idle.notice(stop), null);
  idle.sample(stop + 1000, 'sound');
  still(idle, stop + 2000, stop + 22 * minute);
  assert.equal(idle.notice(stop + 22 * minute)?.stopIn, null);
});

test('the local picture check tolerates a tiny clock tick and detects a screen change', () => {
  const frame = new Uint8ClampedArray(FRAME_WIDTH * FRAME_HEIGHT * 4);
  const next = frame.slice();
  next.fill(180, 0, 8);
  assert.ok(!pictureChanged(frame, next));
  next.fill(40, 100, 180);
  assert.ok(pictureChanged(frame, next));
  assert.ok(pictureChanged(frame, new Uint8ClampedArray()));
  const samples = new Float32Array(32768);
  assert.ok(!hasSignal(samples));
  samples[191] = -0.0002;
  assert.ok(hasSignal(samples));
});

test('old recordings have no idle claim, new recordings keep the observed duration separate from full length', () => {
  const { idleEnding, ...old } = blankSession('demo','Demo');
  assert.equal(Session.parse(old).idleEnding, null);
  const saved = Session.parse({ ...old, media: { ...old.media, durationSec: 4440 }, idleEnding: { seconds: 1260, autoStopped: true } });
  assert.equal(saved.media.durationSec, 4440);
  assert.equal(saved.idleEnding?.seconds, 1260);
});

test('the recording view distinguishes missing evidence, first sound and a working auto-stop', () => {
  const idle = new CaptureIdle(true);
  assert.equal(idle.guard(0), 'unavailable');
  idle.sample(1000, 'still');
  assert.equal(idle.guard(1000), 'waiting');
  idle.sample(2000, 'sound');
  assert.equal(idle.guard(2000), 'armed');
  assert.equal(idle.guard(10000), 'unavailable');
  idle.sample(11000, 'unknown');
  assert.equal(idle.guard(11000), 'unavailable');
  idle.keep();
  assert.equal(idle.guard(11000), null);
});
