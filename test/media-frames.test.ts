// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { encodeFixture } from '../scripts/fixture/encoder.ts';
// Tests for frame rendering: pure geometry and labels, plus real ffmpeg renders (JPEG sizes, red box, zoom crop, end guard).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { channelLevels, runFfmpeg, SILENCE_DB } from '../src/core/media/ffmpeg.ts';
import { focusAt, frameLabels, markerBox, outputSize, renderFrames, seekTimes, zoomCrop } from '../src/core/media/frames.ts';
import { prepareMedia } from '../src/core/media/prepare.ts';
import type { ClickEvent, FocusEvent, Keyframe } from '../src/core/schemas.ts';
import { CancelledError } from '../src/core/util/abort.ts';

const dir = await mkdtemp(join(tmpdir(), 'vl-media-frames-'));
test.after(() => rm(dir, { recursive: true, force: true }));

function jpegSize(file: string): { w: number; h: number } {
  const b = readFileSync(file);
  assert.equal(b.readUInt16BE(0), 0xffd8, 'JPEG magic');
  let i = 2;
  while (i < b.length) {
    const marker = b.readUInt16BE(i);
    const len = b.readUInt16BE(i + 2);
    if (marker >= 0xffc0 && marker <= 0xffc2) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  throw new Error('no SOF marker');
}

/** Decodes a JPEG to RGB and returns the pixel at (x, y). */
async function pixel(file: string, x: number, y: number): Promise<[number, number, number]> {
  const { w } = jpegSize(file);
  const r = await runFfmpeg(['-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
  const o = (y * w + x) * 3;
  return [r.stdout[o] as number, r.stdout[o + 1] as number, r.stdout[o + 2] as number];
}

const isRed = ([r, g, b]: [number, number, number]) => r > 180 && g < 90 && b < 90;
const isGray = ([r, g, b]: [number, number, number]) => Math.abs(r - g) < 25 && Math.abs(g - b) < 25;

function click(id: string, t: number, nx: number, ny: number, app = 'Chrome', window = 'BuildBoard'): ClickEvent {
  return { type: 'click', t, id, button: 'left', x: nx * 1920, y: ny * 1080, nx, ny, count: 1, app, window, url: null, control: { role: 'AXButton', name: 'Re-run', value: null } };
}
const focus = (t: number, app: string, title: string): FocusEvent => ({ type: 'focus', t, app, title, url: null });
const kf = (id: string, t: number, kind: Keyframe['kind'], clickId: string | null = null): Keyframe => ({ id, t, kind, clickId, score: 0 });

test('geometry: output size, marker kept inside, zoom crop clamped and shaped 768:480', () => {
  assert.deepEqual(outputSize(1920, 1080), { w: 1280, h: 720 });
  assert.deepEqual(outputSize(640, 360), { w: 640, h: 360 });
  assert.deepEqual(outputSize(1440, 900), { w: 1280, h: 800 });
  assert.deepEqual(markerBox(0.5, 0.5, 1280, 720, 50), { x: 615, y: 335, w: 50, h: 50 });
  assert.deepEqual(markerBox(1, 1, 1280, 720, 50), { x: 1230, y: 670, w: 50, h: 50 });
  assert.deepEqual(zoomCrop(0.5, 0.5, 1920, 1080), { x: 576, y: 300, w: 768, h: 480 });
  assert.deepEqual(zoomCrop(0.99, 0.01, 1920, 1080), { x: 1152, y: 0, w: 768, h: 480 });
  const small = zoomCrop(0.5, 0.5, 640, 360);
  assert.ok(small.w <= 640 && small.h <= 360 && Math.abs(small.w / small.h - 1.6) < 0.02, JSON.stringify(small));
});

test('seek times never pass duration - 0.5 s and step back', () => {
  assert.deepEqual(seekTimes(3, 10), [3, 2.5, 2, 1]);
  assert.deepEqual(seekTimes(12, 10), [9.5, 9, 8.5, 7.5]);
  assert.deepEqual(seekTimes(0.3, 10), [0.3, 0]);
  assert.deepEqual(seekTimes(1, 0.2), [0]);
});

test('labels: after frames use the app in focus, before frames the clicked app and control', () => {
  const fs = [focus(1, 'Teamspace', '#builds'), focus(5, 'Chrome', 'BuildBoard – run 42'), focus(9, 'Slack', 'general')];
  assert.equal(focusAt(fs, 0.5), null);
  assert.equal(focusAt(fs, 5)?.app, 'Chrome');
  assert.equal(focusAt(fs, 8.9)?.app, 'Chrome');
  const c = click('c1', 4.9, 0.2, 0.3, 'Teamspace', '#builds');
  const before = frameLabels(kf('f1', 4.65, 'before', 'c1'), c, fs);
  assert.equal(before.app, 'Teamspace');
  assert.equal(before.window, '#builds');
  assert.deepEqual(before.click, { x: c.x, y: c.y, nx: 0.2, ny: 0.3, label: 'Re-run' });
  // The click opened a link: the after frame shows the browser that took focus, not the app that was clicked.
  const after = frameLabels(kf('f2', 6, 'after', 'c1'), c, fs);
  assert.deepEqual(after, { app: 'Chrome', window: 'BuildBoard – run 42', click: null });
  // No focus event yet: fall back to the click's app.
  assert.deepEqual(frameLabels(kf('f3', 0.5, 'after', 'c1'), c, fs), { app: 'Teamspace', window: '#builds', click: null });
  assert.deepEqual(frameLabels(kf('f4', 9.5, 'coverage'), null, fs), { app: 'Slack', window: 'general', click: null });
  assert.deepEqual(frameLabels(kf('f5', 0.1, 'open'), null, fs), { app: null, window: null, click: null });
});

test('renderFrames: JPEGs, red box and zoom crop on before frames, end guard, labels', async () => {
  const src = join(dir, 'screen.mp4');
  await encodeFixture(['-y', '-f', 'lavfi', '-i', 'color=c=gray:s=1920x1080:r=10:d=5,drawbox=x=100:y=100:w=600:h=300:color=white:t=fill', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '20', src]);
  const work = join(dir, 'vl');
  const clicks = [click('c1', 2, 0.75, 0.6), click('c2', 3, 0.995, 0.995)];
  const keyframes = [kf('f001', 0, 'open'), kf('f002', 1.75, 'before', 'c1'), kf('f003', 2.5, 'after', 'c1'), kf('f004', 2.75, 'before', 'c2'), kf('f005', 30, 'coverage')];
  const progress: Array<[number, number]> = [];
  const res = await renderFrames(src, keyframes, { workDir: work, durationSec: 5, clicks, focus: [focus(2.2, 'Slack', 'general')], onProgress: (d, t) => progress.push([d, t]) });
  assert.deepEqual(res.warnings, []);
  assert.equal(res.frames.length, 5);
  assert.deepEqual(progress.at(-1), [5, 5]);
  for (const f of res.frames) {
    assert.ok(existsSync(join(work, f.file)), f.file);
    assert.deepEqual(jpegSize(join(work, f.file)), { w: 1280, h: 720 });
  }
  const [open, before, after, corner, late] = res.frames;
  assert.equal(open?.zoomFile, null);
  assert.equal(before?.file, 'frames/f002.jpg');
  assert.equal(before?.zoomFile, 'frames/f002-zoom.jpg');
  assert.deepEqual(jpegSize(join(work, before!.zoomFile!)), { w: 768, h: 480 });
  assert.equal(before?.app, 'Chrome');
  assert.equal(before?.click?.label, 'Re-run');
  assert.equal(after?.app, 'Slack', 'after frame labelled with the app in focus');
  assert.equal(after?.click, null);
  // The red box sits at the click point (0.75, 0.6 → 960, 432 in the 1280×720 frame); the box size is 51 px.
  const mainFile = join(work, before!.file);
  assert.ok(isRed(await pixel(mainFile, 960 - 25 + 1, 432)), 'left edge of the box is red');
  assert.ok(isGray(await pixel(mainFile, 960, 432)), 'inside the box is the screen');
  assert.ok(isGray(await pixel(mainFile, 900, 432)));
  // In the zoom (1:1 crop of 768×480 around 1440, 648) the click is at the centre.
  const zoomPath = join(work, before!.zoomFile!);
  assert.ok(isRed(await pixel(zoomPath, 384 - 36 + 1, 240)), 'zoom box left edge red');
  assert.ok(isGray(await pixel(zoomPath, 384, 240)));
  // A click in the corner: the crop is clamped inside the frame and the marker sits in the corner.
  const cornerZoom = join(work, corner!.zoomFile!);
  assert.deepEqual(jpegSize(cornerZoom), { w: 768, h: 480 });
  assert.ok(isRed(await pixel(cornerZoom, 767 - 1, 479 - 30)));
  // Coverage at 30 s in a 5 s video: rendered at duration - 0.5 s at the latest.
  assert.ok(late && late.t <= 4.5 && late.t >= 3.5, `late frame at ${late?.t}`);
});

test('renderFrames: a small video gets an upscaled zoom crop and an unscaled main frame', async () => {
  const src = join(dir, 'small.mp4');
  await encodeFixture(['-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=10:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src]);
  const work = join(dir, 'vl-small');
  const res = await renderFrames(src, [kf('f001', 1, 'before', 'c1')], { workDir: work, durationSec: 3, clicks: [click('c1', 1.25, 0.1, 0.1)] });
  assert.deepEqual(res.warnings, []);
  const f = res.frames[0]!;
  assert.deepEqual(jpegSize(join(work, f.file)), { w: 640, h: 360 });
  assert.deepEqual(jpegSize(join(work, f.zoomFile!)), { w: 768, h: 480 });
});

test('renderFrames: a frame ffmpeg cannot produce is skipped with a warning', async () => {
  const bad = join(dir, 'not-a-video.mp4');
  await writeFile(bad, 'garbage');
  const res = await renderFrames(bad, [kf('f001', 1, 'open')], { workDir: join(dir, 'vl-bad'), durationSec: 3, clicks: [], width: 640, height: 360 });
  assert.equal(res.frames.length, 0);
  assert.equal(res.warnings.length, 1);
  assert.match(res.warnings[0]!, /Skipped frame f001 at 0:01/);
});

test('renderFrames honours the abort signal', async () => {
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(renderFrames(join(dir, 'small.mp4'), [kf('f001', 1, 'open')], { workDir: join(dir, 'vl-x'), durationSec: 3, clicks: [], signal: ac.signal }), CancelledError);
});

test('renderFrames shows the state at t on a sparse variable-rate recording (latest frame at or before t)', async () => {
  // MediaRecorder only emits frames when the screen changes: here at 0 s (dark), 1 s (mid gray), 5 s (light), 7.5 s.
  const sparse = join(dir, 'sparse.webm');
  const r = await encodeFixture([
    '-f', 'lavfi', '-i', "nullsrc=s=320x180:r=10:d=8,format=gray,geq=lum='if(lt(T,1),20,if(lt(T,5),100,if(lt(T,7.5),200,240)))'",
    '-vf', "select='eq(n,0)+eq(n,10)+eq(n,50)+eq(n,75)'", '-fps_mode', 'vfr', '-c:v', 'libvpx', '-b:v', '200k', '-f', 'webm', 'pipe:1',
  ]);
  await writeFile(sparse, r.stdout);
  const work = join(dir, 'vl-sparse');
  const p = await prepareMedia(sparse, work);
  const res = await renderFrames(p.path, [kf('f001', 0.5, 'open'), kf('f002', 3, 'coverage'), kf('f003', 4.75, 'before', 'c1')], {
    workDir: work, durationSec: p.durationSec, clicks: [click('c1', 5, 0.5, 0.5)],
  });
  assert.deepEqual(res.warnings, []);
  const level = async (f: string) => (await pixel(join(work, f), 10, 10))[0];
  assert.ok(Math.abs((await level(res.frames[0]!.file)) - 20) < 15, 'at 0.5 s: the dark first frame');
  assert.ok(Math.abs((await level(res.frames[1]!.file)) - 100) < 15, 'at 3 s: the frame from 1 s, not the next one at 5 s');
  assert.ok(Math.abs((await level(res.frames[2]!.file)) - 100) < 15, 'a before frame never shows the screen after the click');
});

test('channelLevels tells a sounding channel from a silent one', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vl-levels-'));
  const file = join(dir, 'left-only.wav');
  await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-f', 'lavfi', '-i', 'anullsrc=channel_layout=mono:sample_rate=44100', '-filter_complex', '[0:a][1:a]join=inputs=2:channel_layout=stereo[a]', '-map', '[a]', '-t', '1', file]);
  const levels = await channelLevels(file);
  assert.deepEqual(levels.map((l) => l.channel), [1, 2]);
  assert.ok((levels[0]?.rmsDb ?? -Infinity) > SILENCE_DB, 'the left channel has the tone');
  assert.equal(levels[1]?.rmsDb, null, 'the right channel is digital silence');
  await rm(dir, { recursive: true, force: true });
});
