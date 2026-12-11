// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { encodeFixture } from '../scripts/fixture/encoder.ts';
// Real-ffmpeg tests for prepare (remux + duration) and scan (streamed 2 fps 160×90 pass, cache file round trip).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { needsRemux, parseContainer, prepareMedia, REMUX_NAME } from '../src/core/media/prepare.ts';
import { decodeScan, encodeScan, frameSignature, loadOrScan, loadScan, REGIONS, sampleAt, saveScan, scanVideo } from '../src/core/media/scan.ts';
import { CancelledError } from '../src/core/util/abort.ts';

const dir = await mkdtemp(join(tmpdir(), 'vl-media-scan-'));
test.after(() => rm(dir, { recursive: true, force: true }));

/** A MediaRecorder-like WebM: written to a pipe, so it has no duration and no cues. */
async function liveWebm(file: string, seconds: number): Promise<void> {
  const r = await encodeFixture(['-f', 'lavfi', '-i', `testsrc2=s=320x180:r=10:d=${seconds}`, '-f', 'lavfi', '-i', `sine=d=${seconds}`, '-c:v', 'libvpx', '-b:v', '300k', '-c:a', 'libopus', '-f', 'webm', 'pipe:1']);
  await writeFile(file, r.stdout);
}

test('container detection', () => {
  assert.equal(parseContainer("Input #0, matroska,webm, from 'x.webm':"), 'matroska,webm');
  assert.equal(needsRemux('matroska,webm', 'x.bin'), true);
  assert.equal(needsRemux('mov,mp4,m4a,3gp,3g2,mj2', 'x.mp4'), false);
  assert.equal(needsRemux(null, 'a.WEBM'), true);
});

test('prepare remuxes a MediaRecorder WebM, measures its duration, and reuses the remux', async () => {
  const src = join(dir, 'recording.webm');
  await liveWebm(src, 4);
  const work = join(dir, 'work1');
  const p = await prepareMedia(src, work);
  assert.equal(p.remuxed, true);
  assert.equal(p.path, join(work, REMUX_NAME));
  assert.ok(Math.abs(p.durationSec - 4) < 0.3, `duration ${p.durationSec}`);
  assert.equal(p.probe.width, 320);
  assert.equal(p.probe.hasAudio, true);
  assert.deepEqual(p.warnings, []);
  const mtime = statSync(p.path).mtimeMs;
  const again = await prepareMedia(src, work);
  assert.equal(statSync(again.path).mtimeMs, mtime, 'cached remux reused');
  assert.ok(Math.abs(again.durationSec - p.durationSec) < 0.01);
});

test('prepare uses an mp4 as-is', async () => {
  const src = join(dir, 'import.mp4');
  await encodeFixture(['-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=15:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src]);
  const work = join(dir, 'work2');
  const p = await prepareMedia(src, work);
  assert.equal(p.remuxed, false);
  assert.equal(p.path, src);
  assert.ok(Math.abs(p.durationSec - 3) < 0.2);
  assert.equal(existsSync(join(work, REMUX_NAME)), false);
});

test('prepare explains a missing file and honours an aborted signal', async () => {
  await assert.rejects(prepareMedia(join(dir, 'nope.webm'), join(dir, 'w')), /missing/);
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(prepareMedia(join(dir, 'recording.webm'), join(dir, 'w'), { signal: ac.signal }), CancelledError);
});

test('scan: 2 fps samples aligned to the video clock, per-region diff / moved / brightness', async () => {
  // Gray screen; a white box (left half of rows 2..5) appears at exactly 3.0 s.
  const src = join(dir, 'box.mp4');
  await encodeFixture(['-y', '-f', 'lavfi', '-i', "color=c=0x404040:s=640x360:r=10:d=6,drawbox=x=0:y=80:w=320:h=160:color=white:t=fill:enable='gte(t,3)'", '-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p', src]);
  const progress: number[] = [];
  const scan = await scanVideo(src, { durationSec: 6, onProgress: (s) => progress.push(s) });
  assert.equal(scan.frames, 12);
  assert.equal(scan.diff.length, 12 * REGIONS);
  assert.ok(progress.length >= 1);
  const region = (row: number, col: number) => row * 16 + col;
  const inBox = region(3, 3);
  const outside = region(7, 12);
  // Before 3 s nothing moves; sample 6 (3.0 s) is the first that shows the box.
  for (let i = 1; i < 6; i++) assert.ok((scan.diff[i * REGIONS + inBox] as number) < 1, `sample ${i} calm`);
  assert.ok((scan.diff[6 * REGIONS + inBox] as number) > 100);
  assert.ok((scan.moved[6 * REGIONS + inBox] as number) > 0.95);
  assert.ok((scan.diff[6 * REGIONS + outside] as number) < 1);
  assert.ok((scan.bright[5 * REGIONS + inBox] as number) < 80);
  assert.ok((scan.bright[7 * REGIONS + inBox] as number) > 230);
  assert.equal(scan.diff[inBox], 0, 'the first sample has no previous frame');
  assert.equal(sampleAt(scan, 2.99), 5);
  assert.equal(sampleAt(scan, 3), 6);
  assert.equal(frameSignature(scan, 7).length, REGIONS);
});

test('scan cache file round-trips exactly', async () => {
  const src = join(dir, 'box.mp4');
  const scan = await scanVideo(src);
  const file = join(dir, 'scan.bin');
  await saveScan(file, scan);
  const back = await loadScan(file);
  assert.equal(back.frames, scan.frames);
  assert.deepEqual(back.diff, scan.diff);
  assert.deepEqual(back.moved, scan.moved);
  assert.deepEqual(back.bright, scan.bright);
  assert.throws(() => decodeScan(encodeScan(scan).subarray(0, 40)), /truncated|scan/i);
  assert.throws(() => decodeScan(new Uint8Array(16)), /Not a Lrny scan file/);
  assert.ok(statSync(file).size < encodeScan(scan).length, 'the cache file is compressed');
  const cacheFile = join(dir, 'scan2.bin');
  const first = await loadOrScan(src, cacheFile);
  const second = await loadOrScan(src, cacheFile);
  assert.deepEqual([first.cached, second.cached], [false, true]);
  assert.deepEqual(second.scan.bright, first.scan.bright);
  await writeFile(cacheFile, 'damaged');
  assert.equal((await loadOrScan(src, cacheFile)).cached, false, 'a damaged cache is rebuilt');
});

test('scan honours the abort signal', async () => {
  const ac = new AbortController();
  const p = scanVideo(join(dir, 'box.mp4'), { signal: ac.signal });
  ac.abort();
  await assert.rejects(p, CancelledError);
});

test('import requires explicit consent before opening media or creating a library entry', async () => {
  const { importVideo } = await import('../src/core/import.ts');
  const library = join(dir, 'no-consent');
  for (const transcript of [null, 'meeting.vtt']) {
    await assert.rejects(importVideo(library, {
      video: 'meeting.mp4', transcript, title: null, notes: null, meetingConsent: false,
    }), /everyone agreed/);
  }
  assert.equal(existsSync(library), false);
});

test('an imported video is dated by its own creation time, else by the file, never by the import', async () => {
  const { utimes } = await import('node:fs/promises');
  const { importVideo } = await import('../src/core/import.ts');
  const { parseProbe } = await import('../src/core/media/ffmpeg.ts');
  assert.equal(parseProbe("Input #0, mov, from 'a.mp4':\n  Metadata:\n    creation_time   : 1904-01-01T00:00:00.000000Z\n  Stream #0:0: Video: h264").creationTime, null);
  assert.equal(parseProbe("Input #0:\n  Duration: 00:00:03.00\n  Stream #0:0: Video: h264\n    Metadata:\n      creation_time   : 2026-10-02T14:03:11.000000Z").creationTime, null, 'a stream date is not the recording date');
  const dated = join(dir, 'meeting.mp4');
  await encodeFixture(['-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=15:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-metadata', 'creation_time=2026-10-02T14:03:11Z', dated]);
  const library = join(dir, 'lib-import');
  const a = await importVideo(library, { video: dated, transcript: null, title: 'Sync', notes: null, meetingConsent: true });
  assert.equal(a.session.recordedAt, '2026-10-02T14:03:11.000Z');
  const plain = join(dir, 'plain.mp4');
  await encodeFixture(['-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=15:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', plain]);
  const sept = new Date('2026-09-01T09:00:00Z');
  await utimes(plain, sept, sept);
  const b = await importVideo(library, { video: plain, transcript: null, title: 'Older', notes: null, meetingConsent: true });
  assert.equal(b.session.recordedAt, sept.toISOString());
});
