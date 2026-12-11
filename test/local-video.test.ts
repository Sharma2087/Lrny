// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { localVideoResponse, videoContentType } from '../src/main/local-video.ts';

test('local video supports seeking, suffix ranges, full metadata and cancellation', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'vl-cited-video-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'recording.WEBM');
  const readFile = (path: string) => localVideoResponse(path, 'video/webm', new Request('vl-file://lib/example.webm'));
  assert.equal((await readFile(file)).status, 404);
  await writeFile(file, 'abcdefghij');
  if (process.platform !== 'win32' && constants.O_NOFOLLOW) {
    const linked = join(dir, 'replaced.webm');
    await symlink(file, linked);
    assert.equal((await readFile(linked)).status, 403);
  }
  assert.equal(videoContentType(file), 'video/webm');
  assert.equal(videoContentType('image.png'), undefined);
  const request = (range?: string, method = 'GET') => localVideoResponse(file, 'video/webm', new Request('vl-file://lib/example.webm', { method, headers: range ? { Range: range } : {} }));
  for (const [range, contentRange, body] of [
    ['bytes=0-', 'bytes 0-9/10', 'abcdefghij'], ['bytes=4-6', 'bytes 4-6/10', 'efg'],
    ['bytes=-2', 'bytes 8-9/10', 'ij'], ['bytes=8-100', 'bytes 8-9/10', 'ij'],
  ] as const) {
    const res = await request(range);
    assert.equal(res.status, 206);
    assert.equal(res.headers.get('content-range'), contentRange);
    assert.equal(res.headers.get('content-length'), String(body.length));
    assert.equal(await res.text(), body);
  }
  const head = await request(undefined, 'HEAD');
  assert.equal(head.headers.get('content-length'), '10');
  assert.equal(head.headers.get('accept-ranges'), 'bytes');
  assert.equal(await head.text(), '');
  const full = await request();
  assert.equal(full.status, 200);
  assert.equal(await full.text(), 'abcdefghij');
  const multiple = await request('bytes=1-2,5-6');
  assert.equal(multiple.status, 200);
  await multiple.body!.cancel();
  for (const range of ['bytes=10-', 'bytes=-0', 'bytes=3-1']) {
    const res = await request(range);
    assert.equal(res.status, 416);
    assert.equal(res.headers.get('content-range'), 'bytes */10');
  }
  assert.equal((await request(undefined, 'POST')).status, 405);
  await writeFile(file, '');
  const empty = await request();
  assert.equal(empty.headers.get('content-length'), '0');
  assert.equal(await empty.text(), '');
  assert.equal((await request('bytes=0-')).status, 416);
});
