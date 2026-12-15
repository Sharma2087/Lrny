// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Raw timeline → video clock, the live append-only writer, and finishing recordings after a crash.
import { legacyAudio, inspectSavedMedia } from '../src/core/media/inspect.ts';
import { runFfmpeg } from '../src/core/media/ffmpeg.ts';
import { encodeFixture } from '../scripts/fixture/encoder.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRecording, readSession, readTimeline, updateSession } from '../src/core/library.ts';
import { rec } from '../src/core/paths.ts';
import type { RawTimelineEvent } from '../src/core/schemas.ts';
import {
  finishInterruptedRecordings,
  INTERRUPTED_WARNING,
  NO_VIDEO_WARNING,
  parseRawTimeline,
  RawTimelineWriter,
  rebaseTimeline,
  readRawTimeline,
} from '../src/core/timeline.ts';
import { parseJsonl } from '../src/core/util/fs.ts';

const T0 = 1_700_000_000_000;
const click = (at: number, id: string): RawTimelineEvent => ({
  type: 'click', at, id, button: 'left', x: 10, y: 20, nx: 0.01, ny: 0.04, count: 1, app: 'Teamspace', window: 'General', url: null, control: null,
});
const focus = (at: number, app: string): RawTimelineEvent => ({ type: 'focus', at, app, title: null, url: null });
const marker = (at: number, label: string): RawTimelineEvent => ({ type: 'marker', at, label });

test('rebase: video-clock seconds, dropped outside the media, stable order, click ids kept', () => {
  const raw = [focus(T0 - 900, 'Finder'), focus(T0 - 400, 'Teamspace'), click(T0 - 100, 'c1'), click(T0 + 2500, 'c3'), click(T0 + 1234, 'c2'), marker(T0 + 2500, 'm'), click(T0 + 9000, 'c4')];
  const out = rebaseTimeline(raw, T0, 5);
  assert.deepEqual(out.map((e) => [e.type, e.t, e.type === 'click' ? e.id : null]), [
    ['focus', 0, null], // the focus in effect when the video started
    ['click', 1.234, 'c2'],
    ['click', 2.5, 'c3'],
    ['marker', 2.5, null], // equal times keep the recorded order
  ]);
  assert.equal(out[0]?.type === 'focus' && out[0].app, 'Teamspace');
  assert.ok(out.every((e) => !('at' in e)));
  assert.equal(rebaseTimeline(raw, T0, null).length, 5);
});

test('rebase: an opening focus is not duplicated by a focus at t = 0, and survives an empty timeline', () => {
  assert.deepEqual(rebaseTimeline([focus(T0 - 10, 'A'), focus(T0, 'B')], T0, null).map((e) => e.type === 'focus' && e.app), ['B']);
  assert.deepEqual(rebaseTimeline([focus(T0 - 10, 'A')], T0, 10).map((e) => [e.t, e.type === 'focus' && e.app]), [[0, 'A']]);
  assert.deepEqual(rebaseTimeline([], T0, null), []);
});

test('parseRawTimeline skips torn and foreign rows', () => {
  const text = [JSON.stringify(click(T0, 'c1')), '{"type":"click","at":', JSON.stringify({ type: 'nope', at: T0 }), JSON.stringify({ ...marker(T0, 'x'), at: 'soon' }), JSON.stringify({ ...marker(T0 + 1, 'ok'), extra: 1 })].join('\n');
  const events = parseRawTimeline(parseJsonl(text));
  assert.deepEqual(events.map((e) => e.type), ['click', 'marker']);
  assert.deepEqual(events[1], { type: 'marker', at: T0 + 1, label: 'ok' });
});

test('RawTimelineWriter appends in order, flushes within its interval, and flushSync works', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vl-timeline-'));
  try {
    const file = join(dir, 'nested', 'timeline.raw.jsonl');
    const errors: Error[] = [];
    const w = new RawTimelineWriter(file, { flushMs: 50, onError: (e) => errors.push(e) });
    for (let i = 0; i < 100; i++) w.write(marker(T0 + i, `m${i}`));
    // Waits for the timer's own flush; the deadline only allows for a busy machine (the full suite runs in parallel).
    let rows: RawTimelineEvent[] = [];
    for (const deadline = Date.now() + 2000; rows.length < 100 && Date.now() < deadline; ) {
      await new Promise((r) => setTimeout(r, 25));
      rows = existsSync(file) ? parseJsonl<RawTimelineEvent>(await readFile(file, 'utf8')) : [];
    }
    assert.equal(rows.length, 100, 'on disk without an explicit flush');
    w.append(marker(T0 + 100, 'm100'));
    w.flushSync();
    w.write(marker(T0 + 101, 'm101'));
    await w.close();
    w.write(marker(T0 + 102, 'after close'));
    await w.flush();
    rows = parseJsonl<RawTimelineEvent>(await readFile(file, 'utf8'));
    assert.deepEqual(rows.map((r) => (r.type === 'marker' ? r.label : null)), Array.from({ length: 102 }, (_, i) => `m${i}`));
    assert.equal(w.written, 102);
    assert.deepEqual(errors, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('finishInterruptedRecordings rebases crashed recordings and marks them recorded', async () => {
  const library = await mkdtemp(join(tmpdir(), 'vl-library-'));
  try {
    const crashed = await createRecording(library, 'Crashed', { status: 'recording', audioLayout: 'stereo-me-them',
      capture: { systemAudio: true, microphone: false, clicks: true, controls: false, fieldText: false } });
    await updateSession(crashed.dir, (s) => {
      s.media.mediaStartedAt = T0;
    });
    await encodeFixture(['-f', 'lavfi', '-i', 'color=size=64x64:duration=3:rate=2', '-f', 'lavfi', '-i', 'sine=duration=3',
      '-af', 'pan=stereo|c0=0*c0|c1=c0', '-c:v', 'libvpx', '-c:a', 'libopus', rec.video(crashed.dir)]);
    const damaged = await createRecording(library, 'Damaged', { status: 'recording' });
    await updateSession(damaged.dir, s => { s.media.mediaStartedAt = T0; });
    await writeFile(rec.video(damaged.dir), Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
    const lines = [focus(T0 - 50, 'Teamspace'), click(T0 + 1500, 'c1'), marker(T0 + 2000, 'Save')].map((e) => JSON.stringify(e)).join('\n');
    await writeFile(rec.rawTimeline(crashed.dir), lines + '\n{"type":"click","at":17000'); // torn last line

    const noVideo = await createRecording(library, 'No video', { status: 'recording' });
    const live = await createRecording(library, 'Live', { status: 'recording' });
    const done = await createRecording(library, 'Done', { status: 'recorded' });
    await appendFile(rec.rawTimeline(done.dir), JSON.stringify(click(T0, 'c1')) + '\n');

    const finished = await finishInterruptedRecordings(library, { exclude: [live.id] });
    assert.deepEqual(finished.map((f) => [f.id, f.status, f.events]).sort(), [[crashed.id, 'recorded', 3], [noVideo.id, 'failed', 0], [damaged.id, 'failed', 0]].sort());

    const s = await readSession(crashed.dir);
    assert.equal(s.status, 'recorded');
    assert.equal(s.media.hasAudio, true);
    assert.equal(s.audioCheck, 'signal');
    assert.equal((await inspectSavedMedia(rec.video(crashed.dir), s)).sourceSignal, true);
    const legacy = { ...s, status:'processed' as const, audioCheck:null, media:{...s.media, hasAudio:false} };
    assert.equal(await legacyAudio(rec.video(crashed.dir),legacy),'signal');
    assert.equal(legacy.media.hasAudio,false,'read-only check leaves prior approvals and metadata alone');
    await assert.rejects(runFfmpeg(['-i', rec.video(crashed.dir), '-map','0:a:0','-f','f32le','pipe:1'],
      {onStdout:() => {throw new Error('Synthetic disk full');}}),/Synthetic disk full/);
    assert.ok(existsSync(rec.video(damaged.dir)));
    assert.deepEqual(s.warnings, [INTERRUPTED_WARNING]);
    assert.deepEqual((await readTimeline(crashed.dir)).map((e) => [e.type, e.t]), [['focus', 0], ['click', 1.5], ['marker', 2]]);
    assert.equal((await readRawTimeline(crashed.dir)).length, 3, 'the raw file is kept');

    assert.equal((await readSession(noVideo.dir)).status, 'failed');
    assert.deepEqual((await readSession(noVideo.dir)).warnings, [NO_VIDEO_WARNING]);
    assert.equal((await readSession(live.dir)).status, 'recording');
    assert.equal((await readSession(done.dir)).status, 'recorded');
    assert.deepEqual(await readTimeline(done.dir), [], 'finished recordings are left alone');

    // idempotent: a second launch finds nothing to do and adds no duplicate warning
    assert.deepEqual(await finishInterruptedRecordings(library, { exclude: [live.id] }), []);
    await updateSession(crashed.dir, (x) => {
      x.status = 'interrupted';
      x.media.mediaStartedAt = null; // startup write lost, but actual video survived
    });
    await finishInterruptedRecordings(library, { exclude: [live.id] });
    assert.equal((await readSession(crashed.dir)).status,'recorded');
    assert.deepEqual((await readSession(crashed.dir)).warnings, [INTERRUPTED_WARNING]);
  } finally {
    await rm(library, { recursive: true, force: true });
  }
});
