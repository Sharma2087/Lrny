// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Tests for the pure keyframe selection in src/core/media/keyframes.ts, on synthetic scans built from drawn gray frames.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeScan, selectKeyframes } from '../src/core/media/keyframes.ts';
import { measureFrame, REGIONS, SCAN_COLS, SCAN_FPS, SCAN_HEIGHT, SCAN_ROWS, SCAN_VERSION, SCAN_WIDTH } from '../src/core/media/scan.ts';
import type { ScanResult } from '../src/core/media/scan.ts';
import type { ClickEvent, Keyframe } from '../src/core/schemas.ts';

type Img = Uint8Array;

function rect(img: Img, x: number, y: number, w: number, h: number, v: number): void {
  for (let yy = Math.max(0, y); yy < Math.min(SCAN_HEIGHT, y + h); yy++) {
    for (let xx = Math.max(0, x); xx < Math.min(SCAN_WIDTH, x + w); xx++) img[yy * SCAN_WIDTH + xx] = v;
  }
}

/** Deterministic "webcam": every pixel in the box gets a new pseudo-random level each sample. */
function noise(img: Img, x: number, y: number, w: number, h: number, seed: number): void {
  let s = (seed * 2654435761) >>> 0;
  for (let yy = y; yy < y + h; yy++) {
    for (let xx = x; xx < x + w; xx++) {
      s = (s * 1664525 + 1013904223) >>> 0;
      img[yy * SCAN_WIDTH + xx] = 40 + (s >>> 24) * 0.7;
    }
  }
}

/** Builds a scan of `seconds` at 2 fps; draw(i, t, img) paints sample i onto a fresh mid-gray screen. */
function buildScan(seconds: number, draw: (i: number, t: number, img: Img) => void): ScanResult {
  const n = Math.round(seconds * SCAN_FPS);
  const diff = new Float32Array(n * REGIONS);
  const moved = new Float32Array(n * REGIONS);
  const bright = new Float32Array(n * REGIONS);
  let prev: Img | null = null;
  for (let i = 0; i < n; i++) {
    const img = new Uint8Array(SCAN_WIDTH * SCAN_HEIGHT).fill(180);
    rect(img, 0, 0, 160, 8, 60); // a header bar so the screen is not uniform
    draw(i, i / SCAN_FPS, img);
    measureFrame(img, prev, i, diff, moved, bright);
    prev = img;
  }
  return { version: SCAN_VERSION, fps: SCAN_FPS, cols: SCAN_COLS, rows: SCAN_ROWS, frames: n, diff, moved, bright };
}

function click(id: string, t: number, nx = 0.5, ny = 0.5): ClickEvent {
  return { type: 'click', t, id, button: 'left', x: nx * 1440, y: ny * 900, nx, ny, count: 1, app: 'App', window: 'Win', url: null, control: { role: 'button', name: 'Save', value: null } };
}

const kinds = (kfs: Keyframe[]) => kfs.map((k) => `${k.kind}@${k.t}`);
const near = (kfs: Keyframe[], kind: Keyframe['kind'], lo: number, hi: number) => kfs.filter((k) => k.kind === kind && k.t >= lo && k.t <= hi);

test('a settled CI result survives deduplication when only small status labels change', () => {
  // Same dashboard as before the rerun. A narrow line of low-contrast
  // letters changes in six cells. Each mean moves by only four levels.
  const scan = buildScan(32, (_i, t, img) => {
    if (t >= 6 && t < 15) rect(img, 30, 20, 108, 42, 216);
    if (t >= 15) rect(img, 20, 31, 60, 1, 140);
    if (t >= 19) rect(img, 99, 72, 2, 2, 82);
  });
  const frames = selectKeyframes(scan, [click('rerun', 5.5)], { durationSec: 32 });
  assert.deepEqual(near(frames, 'change', 14, 16).map(f => f.t), [15]);
  assert.equal(frames.filter(f => f.t >= 19).length, 0, 'moving the pointer is still a duplicate');
});

test('a static screen: the opening frame, then coverage only once the last kept frame is over 60 s old', () => {
  const scan = buildScan(100, () => {});
  const kfs = selectKeyframes(scan, [], { durationSec: 100 });
  assert.deepEqual(kinds(kfs), ['open@0', 'coverage@80']);
  assert.equal(kfs[0]?.id, 'f001');
});

test('click: before at t - 0.25 s, after at the first point that stays calm for 0.5 s', () => {
  // Click at 10 s; a dialog animates in over samples 21..23 (10.5–11.5 s) and then stays.
  const scan = buildScan(60, (i, _t, img) => {
    if (i >= 21) rect(img, 40, 20, Math.min(80, 30 + (i - 21) * 25), 40, 250);
  });
  const kfs = selectKeyframes(scan, [click('c1', 10)], { durationSec: 60 });
  const before = kfs.find((k) => k.kind === 'before');
  const after = kfs.find((k) => k.kind === 'after');
  assert.equal(before?.t, 9.75);
  assert.equal(before?.clickId, 'c1');
  assert.equal(after?.t, 11.5);
  assert.equal(after?.clickId, 'c1');
  // The dialog is explained by the click, so no change frame; coverage at 20/40 shows the same screen as the after frame.
  assert.deepEqual(kinds(kfs), ['open@0', 'before@9.75', 'after@11.5']);
  assert.deepEqual(kfs.map((k) => k.id), ['f001', 'f002', 'f003']);
});

test('click with no visible effect keeps both frames (click frames are never dropped as duplicates)', () => {
  const scan = buildScan(30, () => {});
  const kfs = selectKeyframes(scan, [click('c1', 5)], { durationSec: 30 });
  assert.deepEqual(kinds(kfs), ['open@0', 'before@4.75', 'after@5.5']);
});

test('the after search stops at the next click', () => {
  // A large area keeps animating from 10.5 s to 20 s, so it never calms down; the next click is at 12 s.
  const scan = buildScan(40, (i, t, img) => {
    if (t >= 10.5 && t < 20) rect(img, 20, 30, 40, 30, i % 2 ? 240 : 30);
  });
  const kfs = selectKeyframes(scan, [click('a', 10), click('b', 12)], { durationSec: 40 });
  const afterA = kfs.find((k) => k.kind === 'after' && k.clickId === 'a');
  assert.ok(afterA, 'click a has an after frame');
  assert.ok(afterA.t >= 10.25 && afterA.t < 12, `after a at ${afterA.t} must come before the next click`);
  const afterB = kfs.find((k) => k.kind === 'after' && k.clickId === 'b');
  assert.ok(afterB && afterB.t > 12);
});

test('rapid clicks closer than a scan sample still get an after frame between them', () => {
  const scan = buildScan(20, () => {});
  const kfs = selectKeyframes(scan, [click('a', 5.0), click('b', 5.2)], { durationSec: 20 });
  const afterA = kfs.find((k) => k.kind === 'after' && k.clickId === 'a');
  assert.ok(afterA && afterA.t > 5 && afterA.t < 5.2);
});

test('an unexplained change gets its settled frame; a burst collapses into one frame', () => {
  // Page loads in a burst over 30.0–31.0 s, then stays.
  const scan = buildScan(50, (_i, t, img) => {
    if (t >= 30) rect(img, 0, 10, 160, 30, 90);
    if (t >= 30.5) rect(img, 0, 40, 160, 30, 120);
    if (t >= 31) rect(img, 0, 70, 160, 20, 30);
  });
  const kfs = selectKeyframes(scan, [], { durationSec: 50 });
  const changes = kfs.filter((k) => k.kind === 'change');
  assert.equal(changes.length, 1);
  assert.equal(changes[0]?.t, 31);
  assert.ok((changes[0]?.score ?? 0) >= 1);
});

test('a short-lived toast keeps its own frame (stop at the next change)', () => {
  // Toast from 25.0 to 26.5 s. A small blinking area (more than calm, less than a change) keeps the screen from calming down until 28 s.
  const scan = buildScan(60, (i, t, img) => {
    if (t >= 24 && t < 28) rect(img, 150, 60, 6, 4, i % 2 ? 250 : 20);
    if (t >= 25 && t < 26.5) rect(img, 100, 75, 50, 10, 255);
  });
  const kfs = selectKeyframes(scan, [], { durationSec: 60 });
  const toast = near(kfs, 'change', 25, 26.4);
  assert.equal(toast.length, 1, `expected one toast frame, got ${kinds(kfs).join(', ')}`);
  // The screen after the toast is the opening screen again: dropped as a duplicate.
  assert.equal(near(kfs, 'change', 26.5, 60).length, 0, kinds(kfs).join(', '));
});

test('a toast that settles normally is captured at its first calm point', () => {
  const scan = buildScan(60, (_i, t, img) => {
    if (t >= 20 && t < 22) rect(img, 100, 75, 50, 10, 255);
  });
  const kfs = selectKeyframes(scan, [], { durationSec: 60 });
  assert.deepEqual(near(kfs, 'change', 0, 60).map((k) => k.t), [20]);
});

test('a webcam tile (constant motion) is ignored: no change frames, comparable regions still dedupe coverage', () => {
  const scan = buildScan(120, (i, _t, img) => noise(img, 120, 60, 30, 20, i + 1));
  const a = analyzeScan(scan);
  const r = 6 * SCAN_COLS + 12; // a region inside the tile
  assert.equal(a.video[100 * REGIONS + r], 1);
  assert.equal(a.video[100 * REGIONS + 0], 0);
  const kfs = selectKeyframes(scan, [], { durationSec: 120 });
  assert.deepEqual(kinds(kfs), ['open@0', 'coverage@80']);
});

test('a real change next to a webcam tile is still detected', () => {
  const scan = buildScan(120, (i, t, img) => {
    noise(img, 120, 60, 30, 20, i + 1);
    if (t >= 50) rect(img, 10, 20, 60, 30, 250);
  });
  const kfs = selectKeyframes(scan, [], { durationSec: 120 });
  assert.deepEqual(near(kfs, 'change', 49, 52).map((k) => k.t), [50]);
  assert.equal(kfs.filter((k) => k.kind === 'change').length, 1);
});

test('webcam gallery: 3× the change is required and coverage comes only every 60 s', () => {
  // Gallery covers rows 0..7, columns 1..15 (120 of 144 regions) from 60 s to 240 s.
  const scan = buildScan(300, (i, t, img) => {
    if (t >= 60 && t < 240) noise(img, 10, 0, 150, 80, i + 7);
    // A small change across two static regions (area ≈ 0.69 %): a change normally, not in the gallery.
    if (t >= 120) rect(img, 0, 80, 20, 5, 250);
    // A big change in the static strip (area ≈ 2.8 %): enough even in the gallery.
    if (t >= 180) rect(img, 0, 0, 10, 40, 250);
    // The same small change again after the gallery.
    if (t >= 270) rect(img, 40, 85, 20, 5, 250);
  });
  const a = analyzeScan(scan);
  assert.equal(a.gallery[240], 1, 'gallery mode at 120 s');
  assert.equal(a.gallery[20], 0);
  const kfs = selectKeyframes(scan, [], { durationSec: 300 });
  assert.equal(near(kfs, 'change', 119, 125).length, 0, `small change ignored in gallery: ${kinds(kfs).join(', ')}`);
  assert.equal(near(kfs, 'change', 179, 185).length, 1, `big change kept in gallery: ${kinds(kfs).join(', ')}`);
  assert.equal(near(kfs, 'change', 269, 275).length, 1, `small change kept after gallery: ${kinds(kfs).join(', ')}`);
  const cov = kfs.filter((k) => k.kind === 'coverage' && k.t > 62 && k.t < 238).map((k) => k.t);
  assert.ok(cov.length >= 2, `gallery coverage frames: ${cov.join(', ')}`);
  for (let j = 1; j < cov.length; j++) assert.ok((cov[j] as number) - (cov[j - 1] as number) >= 59, `coverage spaced 60 s: ${cov.join(', ')}`);
});

test('coverage: the opening screen plus a frame every 20 s', () => {
  // A slow drift (calm every sample, never a change) so coverage frames are not duplicates of each other.
  const scan = buildScan(100, (i, _t, img) => rect(img, 0, 10, 160, 80, 40 + Math.floor(i * 0.9)));
  const kfs = selectKeyframes(scan, [], { durationSec: 100 });
  assert.deepEqual(kinds(kfs), ['open@0', 'coverage@20', 'coverage@40', 'coverage@60', 'coverage@80']);
});

test('duplicates: a non-click frame showing the same screen as a frame kept in the last 60 s is dropped', () => {
  // Screen A, B from 10 s, A again from 30 s, B again from 100 s.
  const scan = buildScan(110, (_i, t, img) => {
    const b = (t >= 10 && t < 30) || t >= 100;
    if (b) rect(img, 20, 20, 120, 50, 250);
  });
  const kfs = selectKeyframes(scan, [], { durationSec: 110 });
  assert.deepEqual(kinds(kfs), ['open@0', 'change@10', 'coverage@80', 'change@100']);
});

/** Many distinct pages: each sample of page k paints every region with its own level. */
function pages(seconds: number, every: number): ScanResult {
  return buildScan(seconds, (_i, t, img) => {
    const k = Math.floor(t / every);
    for (let r = 0; r < REGIONS; r++) {
      const v = 30 + ((k * 37 + r * 11 + ((k * r) % 5)) % 9) * 25;
      rect(img, (r % SCAN_COLS) * 10, Math.floor(r / SCAN_COLS) * 10, 10, 10, v);
    }
  });
}

function buckets(kfs: Keyframe[], seconds: number, size: number): number[] {
  const out = new Array<number>(Math.ceil(seconds / size)).fill(0);
  for (const k of kfs) out[Math.min(out.length - 1, Math.floor(k.t / size))]! += 1;
  return out;
}

test('cap: click frames first, the rest time-stratified so the end of a long recording keeps frames', () => {
  const seconds = 40 * 60;
  const scan = pages(seconds, 6); // 400 page changes
  const clicks = Array.from({ length: 30 }, (_, j) => click(`c${j}`, 3 + j * 20)); // all in the first 10 minutes
  const kfs = selectKeyframes(scan, clicks, { durationSec: seconds, maxFrames: 160 });
  assert.equal(kfs.length, 160);
  assert.equal(kfs.filter((k) => k.clickId != null).length, 60, 'every click frame kept');
  const b = buckets(kfs, seconds, 300);
  assert.ok(b.every((x) => x > 0), `frames in every 5 minutes: ${b.join(',')}`);
  assert.ok((b.at(-1) ?? 0) >= 8, `the last 5 minutes keep frames: ${b.join(',')}`);
  assert.ok(Math.max(...kfs.map((k) => k.t)) > seconds - 30);
  for (let j = 1; j < kfs.length; j++) assert.ok((kfs[j] as Keyframe).t >= (kfs[j - 1] as Keyframe).t);
});

test('cap: when click frames alone exceed it, whole clicks are kept, spread evenly', () => {
  const seconds = 30 * 60;
  const scan = buildScan(seconds, () => {});
  const clicks = Array.from({ length: 300 }, (_, j) => click(`c${j}`, 2 + j * 6));
  const kfs = selectKeyframes(scan, clicks, { durationSec: seconds, maxFrames: 160 });
  assert.equal(kfs.length, 160);
  const ids = new Map<string, string[]>();
  for (const k of kfs) {
    assert.ok(k.clickId, `only click frames: ${k.kind}`);
    ids.set(k.clickId, [...(ids.get(k.clickId) ?? []), k.kind]);
  }
  assert.equal(ids.size, 80);
  for (const [id, ks] of ids) assert.deepEqual(ks.sort(), ['after', 'before'], `click ${id} kept whole`);
  const idx = [...ids.keys()].map((id) => Number(id.slice(1)));
  assert.ok(Math.min(...idx) <= 3 && Math.max(...idx) >= 296, `spread over all clicks: ${Math.min(...idx)}..${Math.max(...idx)}`);
  const b = buckets(kfs, seconds, 300);
  assert.ok(b.every((x) => x >= 20), `even spread: ${b.join(',')}`);
});

test('cap: without clicks a 40-minute recording spreads to its end, never earliest-first', () => {
  const seconds = 40 * 60;
  const kfs = selectKeyframes(pages(seconds, 5), [], { durationSec: seconds, maxFrames: 100 });
  assert.equal(kfs.length, 100);
  assert.equal(kfs[0]?.kind, 'open');
  const b = buckets(kfs, seconds, 300);
  assert.ok(Math.min(...b) >= 10 && Math.max(...b) <= 15, `even spread: ${b.join(',')}`);
});

test('clicks outside the recording are ignored', () => {
  const scan = buildScan(20, () => {});
  const kfs = selectKeyframes(scan, [click('neg', -3), click('late', 99)], { durationSec: 20 });
  assert.deepEqual(kinds(kfs), ['open@0']);
});

test('a confirmed stationary ending spends no extra coverage budget and a late change remains visible', () => {
  const seconds = 22 * 60;
  const still = buildScan(seconds, () => {});
  const opts = { durationSec: seconds, maxFrames: 160 };
  const regular = selectKeyframes(still, [], opts);
  const reduced = selectKeyframes(still, [], { ...opts, quietAfterSec: 53 });
  assert.ok(regular.length > 10);
  assert.ok(reduced.length < 4);
  assert.ok(reduced.every(f => f.t < 120));
  assert.deepEqual(selectKeyframes(still, [], { ...opts, quietAfterSec: seconds - 120 }), regular);
  const changed = buildScan(seconds, (_i, t, pixels) => { if (t > seconds - 19) pixels.fill(20); });
  const late = selectKeyframes(changed, [click('late', seconds - 5)], { ...opts, quietAfterSec: 53 });
  assert.ok(late.some(f => f.kind === 'change' && f.t > seconds - 20));
  assert.ok(late.some(f => f.clickId === 'late'));
  assert.ok(late.length > 10);
});
