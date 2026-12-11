// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { desktopSpot, readerLayout, readReaderPreferences, type ReaderDisplay } from '../src/shared/reader-placement.ts';

const laptop: ReaderDisplay = { id: 7, internal: true,
  bounds: { x: 0, y: 0, width: 1512, height: 982 }, workArea: { x: 60, y: 38, width: 1452, height: 944 } };
const monitor: ReaderDisplay = { id: 22, internal: false,
  bounds: { x: -1920, y: -100, width: 1920, height: 1080 }, workArea: { x: -1920, y: -76, width: 1920, height: 1056 } };
const camera = readReaderPreferences(null);

test('camera uses the built-in lens center and clears the menu bar when the editor is on another display', () => {
  const r = readerLayout(camera, [monitor, laptop], monitor, false).bounds;
  assert.equal(r.x + r.width / 2, laptop.bounds.width / 2);
  assert.equal(r.y, laptop.workArea.y);
});
test('pinned Mac panel meets the physical edge while its script clears the housing', () => {
  const { bounds, cameraInset, atCameraEdge } = readerLayout(camera, [monitor, laptop], monitor, true);
  assert.equal(atCameraEdge, true);
  assert.equal(bounds.y, laptop.bounds.y);
  assert.equal(bounds.x + bounds.width / 2, laptop.bounds.width / 2);
  assert.equal(bounds.y + cameraInset, laptop.workArea.y);
  assert.equal(bounds.height - cameraInset, 166);
});

test('camera padding follows changes to the top safe area and display arrangement', () => {
  for (const topInset of [0, 24, 38]) {
    const display = { ...laptop, bounds: { ...laptop.bounds, y: -982 },
      workArea: { ...laptop.workArea, y: -982 + topInset, height: 982 - topInset } };
    const layout = readerLayout(camera, [monitor, display], monitor, true);
    assert.equal(layout.bounds.y, -982);
    assert.equal(layout.cameraInset, topInset);
  }
});

test('desktop mode and external displays keep the menu bar usable', () => {
  const desktop = readerLayout({ placement: 'desktop', desktop: null }, [laptop], laptop, true);
  assert.equal(desktop.cameraInset, 0);
  assert.equal(desktop.atCameraEdge, false);
  assert.ok(desktop.bounds.y >= laptop.workArea.y);
  const external = readerLayout(camera, [monitor], monitor, true);
  assert.equal(external.atCameraEdge, false);
  assert.equal(external.bounds.y, monitor.workArea.y);
});

test('camera falls back to the editor display with the lid closed', () => {
  const r = readerLayout(camera, [monitor], monitor, false).bounds;
  assert.equal(r.x + r.width / 2, -960);
  assert.equal(r.y, -76);
});
test('desktop position and size follow their display across arrangement changes', () => {
  const rect = { x: -1400, y: 90, width: 690, height: 330 };
  const prefs = { placement: 'desktop' as const, desktop: desktopSpot(rect, monitor) };
  assert.deepEqual(readerLayout(prefs, [laptop, monitor], laptop, false).bounds, rect);
  const moved = { ...monitor, workArea: { ...monitor.workArea, x: 1512 } };
  assert.deepEqual(readerLayout(prefs, [moved, laptop], laptop, false).bounds, { ...rect, x: 2032 });
});
test('a missing or smaller display brings every reader control back into the available workspace', () => {
  const desktop = { displayId: 22, x: 3000, y: -500, width: 2000, height: 900 };
  const r = readerLayout({ placement: 'desktop', desktop }, [laptop], laptop, false).bounds;
  assert.deepEqual(r, { x: 60, y: 38, width: 1452, height: 900 });
});
test('only recognized positions and finite geometry are restored; other fields are discarded', () => {
  assert.deepEqual(readReaderPreferences({ placement: 'screen', desktop: { height: Infinity } }), camera);
  const desktop = desktopSpot({ x: 200, y: 200, width: 600, height: 200 }, laptop);
  assert.deepEqual(readReaderPreferences({ placement: 'desktop', desktop: { ...desktop, text: 'private' }, script: 'private' }),
    { placement: 'desktop', desktop });
});
