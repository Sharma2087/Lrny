// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// The recording pill's state: what it shows for each kind of recording.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { LinkPage, RecordingState } from '../src/shared/api.ts';
import { clock, hudStateFrom, isHudAction } from '../src/shared/hud.ts';

const idle: RecordingState = { active: false, kind: null, id: null, startedAt: null, elapsedSec: 0, clicks: 0, markers: 0, warnings: [], media: null, surface: null, silent: null };
const page: LinkPage = { open: true, visible: false, url: 'https://example.com/v', title: 'Planning', loading: false, canGoBack: false, media: null, silent: true, problem: null };

test('no pill when nothing records, and none for a whole screen (it would be in the picture)', () => {
  assert.equal(hudStateFrom(idle, null), null);
  assert.equal(hudStateFrom({ ...idle, active: true, kind: 'screen', surface: 'screen', elapsedSec: 12 }, null), null);
});

test('a window recording shows time and markers, and no sound switch', () => {
  const s = hudStateFrom({ ...idle, active: true, kind: 'screen', surface: 'window', elapsedSec: 75.8, markers: 2, warnings: ['first', 'latest'] }, null);
  assert.deepEqual(s, { kind: 'window', elapsedSec: 75, markers: 2, silent: null, media: null, playerVisible: null, warning: 'latest' });
});

test('a link recording shows the video position, the sound switch and whether the player is on screen', () => {
  const rec: RecordingState = { ...idle, active: true, kind: 'link', surface: 'page', elapsedSec: 31, silent: false, media: { positionSec: 30.2, durationSec: 1800, paused: false, ended: false } };
  assert.deepEqual(hudStateFrom(rec, { ...page, visible: true }), {
    kind: 'link',
    elapsedSec: 31,
    markers: 0,
    silent: false,
    media: { positionSec: 30.2, durationSec: 1800, paused: false },
    playerVisible: true,
    warning: null,
  });
  // Silent unless told otherwise; a video at its end is not "paused".
  const ended = hudStateFrom({ ...rec, silent: null, media: { positionSec: 1800, durationSec: 1800, paused: true, ended: true } }, page);
  assert.equal(ended?.silent, true);
  assert.equal(ended?.media?.paused, false);
});

test('only the listed actions are accepted from the pill, and the clock reads like a clock', () => {
  assert.ok(isHudAction('stop') && isHudAction('listen') && isHudAction('show-player'));
  assert.ok(!isHudAction('quit') && !isHudAction(3) && !isHudAction(null));
  assert.equal(clock(0), '0:00');
  assert.equal(clock(75), '1:15');
  assert.equal(clock(3723.9), '1:02:03');
});

test('a silent app recording keeps its audio state while the file is checked', () => {
  const s = hudStateFrom({ ...idle, active: true, kind: 'screen', surface: 'window', silent: true, phase: 'saving', audioSignal: 'detected' }, null);
  assert.equal(s?.silent, true);
  assert.equal(s?.phase, 'saving');
  assert.equal(s?.audioSignal, 'detected');
  assert.equal(s?.playerVisible, null);
});

test('the pill offers Keep during an idle warning and stays out of a full screen capture', () => {
  const rec: RecordingState = { ...idle, kind: 'screen', surface: 'window', active: true, idle: { seconds: 1204, stopIn: 56, heardSound: true } };
  assert.deepEqual(hudStateFrom(rec, null)?.idle, rec.idle);
  assert.ok(isHudAction('keep'));
  assert.equal(hudStateFrom({ ...rec, surface: 'screen' }, null), null);
});
